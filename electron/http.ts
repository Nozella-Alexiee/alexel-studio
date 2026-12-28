// Klien HTTP untuk berkas .http dan panel API. Request dikirim dari main process (fetch Node) supaya
// tidak terkena CORS renderer; ada batas waktu, pembatalan, dan batas ukuran respons 20 MB.
// Placeholder {{$secret NAMA}} dan {{$dotenv NAMA}} baru diisi di sini: nilainya tidak pernah
// melewati renderer, riwayat, atau agen AI.

import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { getSecret, setSecret } from "./secrets";
import { storeLoad } from "./store";
import { isWithin, resolveRealPath, type Ctx } from "./util";
import { parseEnv } from "./db/detect";
import type { HttpRequest, HttpResponse } from "./httpTypes";

export type { HttpRequest, HttpResponse };

export const MAX_BODY = 20 * 1024 * 1024;
const TEXT_TYPE = /^(text\/|application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|ld\+json|problem\+json))/i;

const secretKey = (name: string) => `http:${name}`;
const validName = (n: string) => /^[\w.-]{1,80}$/.test(n);

export function setHttpSecret(ctx: Ctx, name: string, value: string | null) {
  if (!validName(name)) throw new Error("Nama rahasia hanya huruf, angka, titik, garis bawah, atau strip.");
  setSecret(ctx, secretKey(name), value);
  const list = new Set(listHttpSecrets(ctx));
  if (value === null) list.delete(name);
  else list.add(name);
  fs.mkdirSync(ctx.userData, { recursive: true });
  fs.writeFileSync(path.join(ctx.userData, "http-secrets.json"), JSON.stringify([...list].sort()));
}

/** Nama rahasia yang tersimpan (nilainya tidak pernah dikembalikan). */
export function listHttpSecrets(ctx: Ctx): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ctx.userData, "http-secrets.json"), "utf8"));
    return Array.isArray(j) ? j.filter((x): x is string => typeof x === "string" && validName(x)) : [];
  } catch {
    return [];
  }
}

function resolveOrReal(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function isTrustedWorkspace(ctx: Ctx, root: string): boolean {
  try {
    const raw = storeLoad(ctx, "settings");
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { trustedFolders?: unknown };
    if (!Array.isArray(parsed?.trustedFolders)) return false;
    const realRoot = resolveOrReal(root);
    return parsed.trustedFolders.some((t) => typeof t === "string" && t.length > 0 && isWithin(resolveOrReal(t), realRoot, true));
  } catch {
    return false;
  }
}

function resolveBodyFile(ctx: Ctx, req: HttpRequest & { trusted?: boolean }): string {
  if (req.trusted === false) throw new Error("Workspace belum dipercaya: pengiriman berkas lokal diblokir.");
  if (typeof req.root !== "string" || !req.root.trim() || !isTrustedWorkspace(ctx, req.root)) {
    throw new Error("Workspace belum dipercaya: pengiriman berkas lokal diblokir di mode terbatas.");
  }
  const boundaryRaw = req.root;
  let realBoundary: string;
  try {
    realBoundary = fs.realpathSync(boundaryRaw);
  } catch {
    throw new Error("Folder project tidak ditemukan.");
  }
  let realBase: string | undefined;
  if (req.baseDir) {
    try {
      realBase = fs.realpathSync(req.baseDir);
    } catch {
      throw new Error("Folder berkas tidak ditemukan.");
    }
    if (!isWithin(realBoundary, realBase, true)) {
      throw new Error("Akses ditolak: folder asal berkas berada di luar folder project.");
    }
  }
  const candidate = path.resolve(realBase ?? realBoundary, req.bodyFile!);
  if (!isWithin(realBoundary, resolveRealPath(candidate), false)) {
    throw new Error("Akses ditolak: berkas body berada di luar folder project.");
  }
  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    throw new Error("Berkas body tidak ditemukan.");
  }
  if (!isWithin(realBoundary, realTarget, false)) {
    throw new Error("Akses ditolak: berkas body berada di luar folder project.");
  }
  const st = fs.statSync(realTarget);
  if (!st.isFile()) throw new Error("Berkas body harus berupa berkas biasa.");
  if (st.size > MAX_BODY) throw new Error("Berkas body lebih dari 20 MB.");
  return realTarget;
}

function dotenv(root: string | null | undefined): Record<string, string> {
  if (!root) return {};
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const n of [".env", ".env.local"]) {
    try {
      const p = fs.realpathSync(path.join(realRoot, n));
      if (!isWithin(realRoot, p, false)) continue;
      Object.assign(out, parseEnv(fs.readFileSync(p, "utf8")));
    } catch {
      /* tidak ada */
    }
  }
  return out;
}

/** Isi {{$secret X}} dan {{$dotenv X}}; placeholder yang tidak ditemukan menggagalkan request. */
export function fillPrivate(
  ctx: Ctx,
  s: string,
  env: () => Record<string, string>,
  opts?: { allowPrivate?: boolean }
): string {
  const re = /\{\{\s*\$(secret|dotenv)\s+([\w.-]+)\s*\}\}/g;
  if (opts?.allowPrivate === false && re.test(s)) {
    throw new Error("Workspace belum dipercaya: akses .env dan {{$secret}} diblokir di mode terbatas.");
  }
  re.lastIndex = 0;
  return s.replace(re, (_m, kind: string, name: string) => {
    const v = kind === "secret" ? getSecret(ctx, secretKey(name)) : env()[name];
    if (v === null || v === undefined) throw new Error(kind === "secret" ? `Rahasia "${name}" belum disimpan (panel API → Rahasia).` : `${name} tidak ada di .env project.`);
    return v;
  });
}

const PRIVATE_PLACEHOLDER_RE = /\{\{\s*\$(secret|dotenv)\s+[\w.-]+\s*\}\}/;
const SENSITIVE_REDIRECT_HEADERS = ["authorization", "proxy-authorization", "cookie", "x-api-key", "api-key"];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;

function isPrivateIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (net.isIPv4(clean)) {
    const [a, b] = clean.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === "::" || clean === "::1") return true;
    if (/^fe[89ab][0-9a-f]?:/i.test(clean)) return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(clean)) return true;
    const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(clean);
    if (mappedDotted) return isPrivateIp(mappedDotted[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(clean);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
    return false;
  }
  return false;
}

/** True if hostname is loopback, link-local metadata, or RFC1918/ULA private IP. */
export function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "metadata.google.internal" || h === "metadata.goog") return true;
  return isPrivateIp(h);
}

async function isPrivateRedirectTarget(hostname: string): Promise<boolean> {
  if (isPrivateOrLocalHost(hostname)) return true;
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return false;
  try {
    const addrs = await dns.lookup(bare, { all: true });
    return addrs.some((a) => isPrivateIp(a.address));
  } catch {
    // Fail-closed: if DNS resolution fails on a cross-origin redirect target, block it.
    return true;
  }
}

const running = new Map<string, AbortController>();

export function cancelHttp(id: string) {
  running.get(id)?.abort();
}

export async function sendHttp(ctx: Ctx, id: string, req: HttpRequest & { trusted?: boolean }): Promise<HttpResponse> {
  const allowPrivate =
    req.trusted !== false &&
    typeof req.root === "string" &&
    req.root.trim().length > 0 &&
    isTrustedWorkspace(ctx, req.root);
  let envCache: Record<string, string> | null = null;
  const env = () => {
    if (!allowPrivate) throw new Error("Workspace belum dipercaya: pembacaan .env diblokir di mode terbatas.");
    return (envCache ??= dotenv(req.root));
  };
  const redactedSet = new Set<string>();
  const trackSecret = (v: string) => {
    if (!v || v.length < 3) return;
    redactedSet.add(v);
    const enc = encodeURIComponent(v);
    if (enc.length >= 3) redactedSet.add(enc);
    const jsonEsc = JSON.stringify(v).slice(1, -1);
    if (jsonEsc !== v && jsonEsc.length >= 3) redactedSet.add(jsonEsc);
  };
  const fill = (s: string) => {
    const res = fillPrivate(ctx, s, env, { allowPrivate });
    if (PRIVATE_PLACEHOLDER_RE.test(s) && res !== s) {
      // Track resolved secret values (and encoded forms) to prevent reflection in returned URL/headers/body/errors.
      const matches = s.matchAll(/\{\{\s*\$(secret|dotenv)\s+([\w.-]+)\s*\}\}/g);
      for (const m of matches) {
        const v = m[1] === "secret" ? getSecret(ctx, secretKey(m[2])) : env()[m[2]];
        if (v) trackSecret(v);
      }
    }
    return res;
  };
  const redact = (text: string) => {
    if (!redactedSet.size || !text) return text;
    let out = text;
    const sorted = [...redactedSet].sort((a, b) => b.length - a.length);
    for (const v of sorted) out = out.split(v).join("***");
    return out;
  };
  if (typeof req?.url !== "string" || !req.url.trim()) throw new Error("URL tidak valid.");
  const url = fill(req.url.trim());
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`URL tidak valid: ${req.url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Hanya URL http:// atau https://.");
  const method = (req.method || "GET").toUpperCase();
  if (!/^[A-Z]{3,10}$/.test(method)) throw new Error(`Method tidak valid: ${method}`);
  const headers = new Headers();
  const secretHeaders = new Set<string>();
  for (const [k, v] of Array.isArray(req.headers) ? req.headers : []) {
    const name = k.trim();
    if (!name) continue;
    if (PRIVATE_PLACEHOLDER_RE.test(v)) secretHeaders.add(name.toLowerCase());
    headers.append(name, fill(v));
  }
  if (!headers.has("user-agent")) headers.set("user-agent", "AlexelStudio-HTTP/1.0");
  let body: RequestInit["body"];
  const usedSensitiveBody = !!req.bodyFile || (typeof req.body === "string" && PRIVATE_PLACEHOLDER_RE.test(req.body));
  if (req.bodyFile) {
    const p = resolveBodyFile(ctx, req);
    body = new Uint8Array(fs.readFileSync(p));
  } else if (req.body !== undefined && req.body !== null && req.body !== "") body = fill(req.body);
  if (body !== undefined && (method === "GET" || method === "HEAD")) body = undefined;

  const prev = running.get(id);
  if (prev) prev.abort();
  const ac = new AbortController();
  running.set(id, ac);
  const timeout = Math.max(1000, Math.min(req.timeoutMs ?? 60_000, 600_000));
  const timer = setTimeout(() => ac.abort(new Error("timeout")), timeout);
  const t0 = performance.now();
  try {
    let currentUrl = parsed;
    const initialIsPrivate = isPrivateOrLocalHost(parsed.hostname);
    let currentMethod = method;
    const currentHeaders = new Headers(headers);
    let currentBody = body;
    let redirected = false;
    let res: Response;
    for (let hops = 0; ; hops++) {
      res = await fetch(currentUrl, { method: currentMethod, headers: currentHeaders, body: currentBody, signal: ac.signal, redirect: "manual" });
      const loc = req.followRedirects !== false && REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;
      if (!loc) break;
      if (hops >= MAX_REDIRECTS) {
        await res.body?.cancel().catch(() => {});
        throw new Error("Terlalu banyak pengalihan (redirect).");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        await res.body?.cancel().catch(() => {});
        throw new Error(`URL redirect tidak valid: ${loc}`);
      }
      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        await res.body?.cancel().catch(() => {});
        throw new Error("Pengalihan ke protokol selain http/https diblokir.");
      }
      await res.body?.cancel().catch(() => {});
      if (nextUrl.origin !== currentUrl.origin) {
        if (!initialIsPrivate && (await isPrivateRedirectTarget(nextUrl.hostname))) {
          throw new Error("Pengalihan lintas-origin ke alamat lokal atau jaringan privat diblokir.");
        }
        for (const h of SENSITIVE_REDIRECT_HEADERS) currentHeaders.delete(h);
        for (const h of secretHeaders) currentHeaders.delete(h);
        if (usedSensitiveBody && currentBody !== undefined) {
          currentBody = undefined;
          currentHeaders.delete("content-type");
          currentHeaders.delete("content-length");
        }
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === "POST")) {
        currentMethod = "GET";
        currentBody = undefined;
        currentHeaders.delete("content-type");
        currentHeaders.delete("content-length");
      }
      currentUrl = nextUrl;
      redirected = true;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) {
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
      }
    }
    const ms = Math.round(performance.now() - t0);
    const buf = Buffer.concat(chunks);
    const contentType = res.headers.get("content-type") ?? "";
    const isText = TEXT_TYPE.test(contentType) || (!contentType && !buf.subarray(0, 512).includes(0));
    const redactBuf = (raw: Buffer): Buffer => {
      if (!redactedSet.size || !raw.length) return raw;
      const out = Buffer.from(raw);
      const sorted = [...redactedSet].sort((a, b) => b.length - a.length);
      for (const secret of sorted) {
        const needle = Buffer.from(secret, "utf8");
        if (!needle.length) continue;
        let idx = out.indexOf(needle);
        while (idx !== -1) {
          out.fill(0x2a, idx, idx + needle.length);
          idx = out.indexOf(needle, idx + needle.length);
        }
      }
      return out;
    };
    return {
      status: res.status,
      statusText: redact(res.statusText),
      headers: [...res.headers.entries()].map(([k, v]) => [k, redact(v)] as [string, string]),
      text: isText ? redact(buf.toString("utf8")) : null,
      base64: isText ? null : redactBuf(buf).toString("base64"),
      contentType,
      size,
      truncated,
      ms,
      url: redact(currentUrl.toString()),
      redirected,
    };
  } catch (e) {
    if (ac.signal.aborted) throw new Error(ac.signal.reason instanceof Error && ac.signal.reason.message === "timeout" ? `Tidak ada respons dalam ${Math.round(timeout / 1000)} detik.` : "Request dibatalkan.", { cause: e });
    const err = e as Error & { cause?: { code?: string; message?: string } };
    throw new Error(redact(err.cause?.code ? `${err.cause.code}: ${err.cause.message ?? err.message}` : err.message), { cause: e });
  } finally {
    clearTimeout(timer);
    if (running.get(id) === ac) running.delete(id);
  }
}
