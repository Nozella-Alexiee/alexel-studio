// Multi-registry extension provider configuration, legal ToS enforcement, and SSRF guardrails.
// Supports Open VSX public + self-hosted/air-gapped eclipse-openvsx instances while strictly
// blocking Microsoft Visual Studio Marketplace endpoints and private/metadata SSRF targets.

import { randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { getSecret } from "./secrets";
import type { Ctx } from "./util";

export type RegistryKind = "openvsx" | "openvsx-selfhosted";

export interface ExtRegistryConfig {
  id: string;
  name: string;
  kind: RegistryKind;
  apiBaseUrl: string;
  enabled: boolean;
  priority: number;
  trustLevel: "public" | "private-verified";
  requireSha256: boolean;
  authSecretKey?: string;
  federateUpstream?: boolean;
}

export const ALEXEL_USER_AGENT = "AlexelStudio/5.0.0";
export const DEFAULT_EXT_REGISTRY_ID = "openvsx-public";

export const DEFAULT_EXT_REGISTRY: ExtRegistryConfig = {
  id: DEFAULT_EXT_REGISTRY_ID,
  name: "Open VSX",
  kind: "openvsx",
  apiBaseUrl: "https://open-vsx.org/api",
  enabled: true,
  priority: 100,
  trustLevel: "public",
  requireSha256: true,
  federateUpstream: true,
};

export const MICROSOFT_MARKETPLACE_BLOCK_MSG =
  "Akses ke Microsoft Visual Studio Marketplace (marketplace.visualstudio.com / *.vsassets.io) diblokir demi kepatuhan Visual Studio Marketplace Terms of Use. Gunakan Open VSX (https://open-vsx.org/api), registry self-hosted eclipse-openvsx/openvsx, atau berkas .vsix berlisensi terbuka dari rilis resmi penerbit.";

const VALID_REG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VALID_SECRET_KEY = /^[\w.:-]{1,200}$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_HEADERS = ["authorization", "proxy-authorization", "cookie", "x-api-key", "api-key"];
export const MAX_VSIX_REDIRECT_HOPS = 5;

function normalizeHost(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

/** True if host belongs to Microsoft Visual Studio Marketplace or its CDN assets. */
export function isBlockedVsMarketplaceHost(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  return (
    h === "marketplace.visualstudio.com" ||
    h.endsWith(".marketplace.visualstudio.com") ||
    h === "vsassets.io" ||
    h.endsWith(".vsassets.io")
  );
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val;
}

function parseIpv6(raw: string): number[] | null {
  const ip = raw.split("%")[0].toLowerCase();
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Extract IPv4 string from embedded IPv6 literals:
 * - IPv4-mapped (`::ffff:a.b.c.d` / `::ffff:xxxx:yyyy` / expanded `0:0:0:0:0:ffff:...`)
 * - IPv4-compatible (`::a.b.c.d` / `::xxxx:yyyy`, excluding `::` and `::1`)
 * - NAT64 well-known prefix (`64:ff9b::/96`)
 */
function unwrapEmbeddedIpv4(g: number[]): string | null {
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && (g[6] !== 0 || g[7] > 1);
  if (!isV4Mapped && !isNat64 && !isV4Compat) return null;
  const hi = g[6];
  const lo = g[7];
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** True if host is local loopback (`localhost`, `127.0.0.0/8`, `::1`, or embedded IPv4 loopback). */
export function isLoopbackHost(host: string): boolean {
  const h = normalizeHost(host).split("%")[0];
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (net.isIPv4(h)) return Number(h.split(".")[0]) === 127;
  if (net.isIPv6(h)) {
    const g = parseIpv6(h);
    if (!g) return false;
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) return true;
    const v4 = unwrapEmbeddedIpv4(g);
    return v4 ? Number(v4.split(".")[0]) === 127 : false;
  }
  return false;
}

/** True if host/IP targets cloud metadata, link-local, multicast/reserved, or unspecified addresses (always blocked). */
export function isBlockedMetadataHost(host: string): boolean {
  const h = normalizeHost(host).split("%")[0];
  if (!h) return true;
  if (
    h === "0.0.0.0" ||
    h === "::" ||
    h === "0:0:0:0:0:0:0:0" ||
    h === "100.100.100.200" ||
    h === "fd00:ec2::254" ||
    h === "metadata" ||
    h === "metadata.google.internal" ||
    h === "metadata.goog" ||
    h === "instance-data" ||
    h.endsWith(".metadata.google.internal")
  ) {
    return true;
  }
  if (net.isIPv4(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(h)) {
    const g = parseIpv6(h);
    if (!g) return true;
    if (g.every((x) => x === 0)) return true;
    // AWS EC2 IPv6 metadata fd00:ec2::254 (any representation)
    if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x0254) {
      return true;
    }
    // Link-local fe80::/10 & multicast ff00::/8
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return true;
    const v4 = unwrapEmbeddedIpv4(g);
    return v4 ? isBlockedMetadataHost(v4) : false;
  }
  return false;
}

/** True if IP literal belongs to RFC1918, CGNAT (100.64.0.0/10), or IPv6 ULA (fc00::/7). */
export function isPrivateLanIp(host: string): boolean {
  const h = normalizeHost(host).split("%")[0];
  if (!h) return false;
  if (net.isIPv4(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(h)) {
    const g = parseIpv6(h);
    if (!g) return false;
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    const v4 = unwrapEmbeddedIpv4(g);
    return v4 ? isPrivateLanIp(v4) : false;
  }
  return false;
}

function parseStrictHttpUrl(rawUrl: string, label: string): URL {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error(`${label} tidak valid.`);
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new Error(`${label} tidak valid.`);
  }
  if (u.username || u.password) throw new Error(`${label} tidak boleh menyertakan kredensial di URL.`);
  return u;
}

/**
 * Validate an extension registry API URL.
 * - Blocks Microsoft Visual Studio Marketplace hosts (hard ToS guardrail).
 * - Requires `https://`, allowing `http://127.0.0.1` / `http://localhost` / `http://[::1]` for local dev/testing.
 * - Blocks cloud metadata & unspecified addresses.
 */
export function assertAllowedRegistryUrl(rawUrl: string): URL {
  const u = parseStrictHttpUrl(rawUrl, "URL registry ekstensi");
  if (isBlockedVsMarketplaceHost(u.hostname)) throw new Error(MICROSOFT_MARKETPLACE_BLOCK_MSG);
  const loopback = isLoopbackHost(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error("URL registry ekstensi harus memakai https:// (kecuali http://127.0.0.1 atau http://localhost untuk pengembangan lokal).");
  }
  if (isBlockedMetadataHost(u.hostname)) {
    throw new Error("URL registry ekstensi diblokir oleh kebijakan keamanan SSRF (alamat metadata/tidak valid).");
  }
  return u;
}

export type ExtDnsLookupFn = (hostname: string) => Promise<{ address: string }[]>;

export interface VsUrlGuardOpts {
  allowLoopback?: boolean;
  allowPrivateLan?: boolean;
  lookup?: ExtDnsLookupFn;
}

/**
 * Validate a direct `.vsix` download URL (or redirect hop).
 * - Blocks Microsoft Visual Studio Marketplace & *.vsassets.io.
 * - Requires `https://` (allowing `http://127.0.0.1` / `localhost` when `allowLoopback !== false`).
 * - Blocks cloud metadata and RFC1918/ULA private LAN targets (unless `allowPrivateLan: true` for a configured self-hosted registry).
 */
export function assertAllowedVsixUrl(rawUrl: string, opts: VsUrlGuardOpts = {}): URL {
  const u = parseStrictHttpUrl(rawUrl, "URL .vsix");
  if (isBlockedVsMarketplaceHost(u.hostname)) throw new Error(MICROSOFT_MARKETPLACE_BLOCK_MSG);
  const loopback = isLoopbackHost(u.hostname);
  const allowLoopback = opts.allowLoopback !== false;
  if (u.protocol !== "https:" && !(u.protocol === "http:" && allowLoopback && loopback)) {
    throw new Error("URL .vsix harus memakai https:// (kecuali http://127.0.0.1 atau http://localhost untuk pengujian lokal).");
  }
  if (!allowLoopback && loopback) {
    throw new Error("URL .vsix ke alamat loopback diblokir oleh kebijakan keamanan SSRF.");
  }
  if (isBlockedMetadataHost(u.hostname)) {
    throw new Error("URL .vsix diblokir oleh kebijakan keamanan SSRF (alamat metadata/tidak valid).");
  }
  if (!opts.allowPrivateLan && isPrivateLanIp(u.hostname)) {
    throw new Error("URL .vsix ke alamat jaringan privat (LAN) diblokir oleh kebijakan keamanan SSRF.");
  }
  return u;
}

/** Fail-closed DNS resolution guard: rejects hostnames that fail resolution or resolve to metadata, private LAN, or disallowed loopback IPs. */
export async function assertAllowedVsixDns(hostname: string, opts: VsUrlGuardOpts = {}): Promise<void> {
  const bare = normalizeHost(hostname);
  if (!bare || net.isIP(bare) || (isLoopbackHost(bare) && !opts.lookup)) return;
  let addrs: { address: string }[];
  try {
    addrs = opts.lookup ? await opts.lookup(bare) : await dns.lookup(bare, { all: true });
  } catch (e) {
    throw new Error(`URL diblokir oleh kebijakan keamanan SSRF (gagal menyelesaikan DNS untuk host '${bare}').`, { cause: e });
  }
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error(`URL diblokir oleh kebijakan keamanan SSRF (DNS tidak mengembalikan alamat untuk host '${bare}').`);
  }
  for (const a of addrs) {
    if (isBlockedMetadataHost(a.address)) {
      throw new Error("URL .vsix diblokir oleh kebijakan keamanan SSRF (DNS mengarah ke alamat metadata).");
    }
    if (opts.allowLoopback === false && isLoopbackHost(a.address)) {
      throw new Error("URL .vsix diblokir oleh kebijakan keamanan SSRF (DNS mengarah ke loopback).");
    }
    if (!opts.allowPrivateLan && isPrivateLanIp(a.address)) {
      throw new Error("URL .vsix diblokir oleh kebijakan keamanan SSRF (DNS mengarah ke jaringan privat).");
    }
  }
}

export interface SafeFetchOpts {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxHops?: number;
  allowLoopback?: boolean;
  allowPrivateLan?: boolean;
  checkDns?: boolean;
  lookup?: ExtDnsLookupFn;
}

/**
 * Fetch a registry or `.vsix` URL using manual redirect handling, validating every hop against
 * `assertAllowedRegistryUrl` + `assertAllowedVsixUrl` + DNS/CIDR SSRF checks (max 5 hops)
 * and stripping sensitive headers (`Authorization`, `Cookie`, API keys) whenever redirecting cross-origin.
 */
export async function fetchWithSafeRedirects(rawUrl: string, opts: SafeFetchOpts = {}): Promise<Response> {
  const allowLoopback = opts.allowLoopback !== false;
  const allowPrivateLan = !!opts.allowPrivateLan;
  const maxHops = Math.max(0, Math.min(opts.maxHops ?? MAX_VSIX_REDIRECT_HOPS, 10));
  assertAllowedRegistryUrl(rawUrl);
  let currentUrl = assertAllowedVsixUrl(rawUrl, { allowLoopback, allowPrivateLan });
  const initialOrigin = currentUrl.origin;
  const initialLoopback = isLoopbackHost(currentUrl.hostname);
  if (opts.checkDns !== false) {
    await assertAllowedVsixDns(currentUrl.hostname, {
      allowLoopback: initialLoopback && allowLoopback,
      allowPrivateLan,
      lookup: opts.lookup,
    });
  }

  const headers = new Headers(opts.headers ?? {});
  if (!headers.has("user-agent")) headers.set("user-agent", ALEXEL_USER_AGENT);

  for (let hops = 0; ; hops++) {
    const res = await fetch(currentUrl.toString(), {
      headers,
      signal: opts.signal,
      redirect: "manual",
    });
    const loc = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;
    if (!loc) return res;
    await res.body?.cancel().catch(() => {});
    if (hops >= maxHops) {
      throw new Error(`Terlalu banyak pengalihan (redirect) saat mengunduh .vsix (maksimal ${maxHops}).`);
    }
    let nextUrl: URL;
    try {
      nextUrl = new URL(loc, currentUrl);
    } catch {
      throw new Error("URL redirect .vsix tidak valid.");
    }
    const sameOrigin = nextUrl.origin === currentUrl.origin;
    const sameAsInitialOrigin = nextUrl.origin === initialOrigin;
    const hopOpts: VsUrlGuardOpts = {
      allowLoopback: initialLoopback && allowLoopback,
      allowPrivateLan: allowPrivateLan && sameAsInitialOrigin,
      lookup: opts.lookup,
    };
    assertAllowedRegistryUrl(nextUrl.toString());
    assertAllowedVsixUrl(nextUrl.toString(), hopOpts);
    if (opts.checkDns !== false) {
      await assertAllowedVsixDns(nextUrl.hostname, hopOpts);
    }
    if (!sameOrigin) {
      for (const h of SENSITIVE_REDIRECT_HEADERS) headers.delete(h);
    }
    currentUrl = nextUrl;
  }
}

// ---------------- Settings persistence (settings.json) ----------------

function settingsPath(ctx: Ctx): string {
  return path.join(ctx.userData, "settings.json");
}

function readSettingsObject(ctx?: Ctx): Record<string, unknown> {
  if (!ctx?.userData) return {};
  try {
    const raw = fs.readFileSync(settingsPath(ctx), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeSettingsPatch(ctx: Ctx, patch: Record<string, unknown>): void {
  if (!ctx.userData) throw new Error("userData tidak tersedia.");
  fs.mkdirSync(ctx.userData, { recursive: true });
  const merged = { ...readSettingsObject(ctx), ...patch };
  const target = settingsPath(ctx);
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function sanitizeRegistryConfig(raw: unknown): ExtRegistryConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Konfigurasi registry tidak valid.");
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!VALID_REG_ID.test(id)) throw new Error(`ID registry tidak valid: "${id}".`);
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 80) : "";
  if (!name) throw new Error(`Nama registry "${id}" tidak boleh kosong.`);
  const kind: RegistryKind = r.kind === "openvsx-selfhosted" ? "openvsx-selfhosted" : r.kind === "openvsx" ? "openvsx" : (() => { throw new Error(`Jenis registry tidak didukung: "${String(r.kind)}".`); })();
  const rawUrl = typeof r.apiBaseUrl === "string" ? r.apiBaseUrl.trim() : "";
  const parsed = assertAllowedRegistryUrl(rawUrl);
  const apiBaseUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const priorityNum = Number(r.priority);
  const priority = Number.isFinite(priorityNum) ? Math.max(0, Math.min(10_000, Math.round(priorityNum))) : 100;
  const trustLevel: "public" | "private-verified" = r.trustLevel === "private-verified" ? "private-verified" : "public";
  const enabled = r.enabled !== false;
  const requireSha256 = r.requireSha256 !== false;
  const federateUpstream = r.federateUpstream !== false;
  let authSecretKey: string | undefined;
  if (typeof r.authSecretKey === "string" && r.authSecretKey.trim()) {
    const key = r.authSecretKey.trim();
    if (!VALID_SECRET_KEY.test(key)) throw new Error(`Kunci rahasia registry "${id}" tidak valid.`);
    authSecretKey = key;
  }
  return {
    id,
    name,
    kind,
    apiBaseUrl,
    enabled,
    priority,
    trustLevel,
    requireSha256,
    ...(authSecretKey ? { authSecretKey } : {}),
    federateUpstream,
  };
}

function sortRegistries(list: ExtRegistryConfig[]): ExtRegistryConfig[] {
  return [...list].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

export function isExtOfflineMode(ctx?: Ctx): boolean {
  return readSettingsObject(ctx).extOfflineMode === true;
}

export function isExtAutoCheckUpdates(ctx?: Ctx): boolean {
  return readSettingsObject(ctx).extAutoCheckUpdates === true;
}

export function listExtRegistries(ctx?: Ctx): ExtRegistryConfig[] {
  const s = readSettingsObject(ctx);
  if (!Array.isArray(s.extRegistries) || s.extRegistries.length === 0) {
    return [{ ...DEFAULT_EXT_REGISTRY }];
  }
  const seen = new Set<string>();
  const out: ExtRegistryConfig[] = [];
  for (const item of s.extRegistries) {
    try {
      const clean = sanitizeRegistryConfig(item);
      const lower = clean.id.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(clean);
    } catch {
      /* skip corrupt or blocked persisted entry */
    }
  }
  return out.length > 0 ? sortRegistries(out) : [{ ...DEFAULT_EXT_REGISTRY }];
}

export function saveExtRegistries(ctx: Ctx, list: ExtRegistryConfig[]): ExtRegistryConfig[] {
  if (!Array.isArray(list)) throw new Error("Daftar registry harus berupa array.");
  const seen = new Set<string>();
  const clean: ExtRegistryConfig[] = [];
  for (const item of list) {
    const c = sanitizeRegistryConfig(item);
    const lower = c.id.toLowerCase();
    if (seen.has(lower)) throw new Error(`ID registry duplikat: "${c.id}".`);
    seen.add(lower);
    clean.push(c);
  }
  const final = clean.length > 0 ? sortRegistries(clean) : [{ ...DEFAULT_EXT_REGISTRY }];
  writeSettingsPatch(ctx, { extRegistries: final });
  return final;
}

/** Resolve active registries in priority order, or a specific registry by ID. */
export function resolveRegistries(ctx?: Ctx, registryId?: string | null): ExtRegistryConfig[] {
  const all = listExtRegistries(ctx);
  if (registryId && registryId !== "all") {
    const match = all.find((r) => r.id.toLowerCase() === registryId.toLowerCase());
    if (!match) throw new Error(`Registry ekstensi "${registryId}" tidak ditemukan.`);
    if (!match.enabled) throw new Error(`Registry ekstensi "${match.name}" sedang dinonaktifkan.`);
    return [match];
  }
  return all.filter((r) => r.enabled);
}

/**
 * Neutral request headers for registry API calls (no machineId, hostname, or telemetry).
 * Adds Bearer token from OS Keychain only when `reg.authSecretKey` is configured.
 */
export function registryHeaders(ctx: Ctx | undefined, reg: ExtRegistryConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": ALEXEL_USER_AGENT,
    ...(extra ?? {}),
  };
  if (ctx && reg.authSecretKey) {
    const token = getSecret(ctx, reg.authSecretKey);
    if (token && token.trim()) {
      headers.Authorization = /^Bearer\s+/i.test(token.trim()) ? token.trim() : `Bearer ${token.trim()}`;
    }
  }
  return headers;
}

/** Base URL for relative assets (images, links) inside an extension's README/changelog on a given registry. */
export function resolveExtAssetBaseUrl(reg: ExtRegistryConfig, ns: string, name: string, version: string): string {
  const base = reg.apiBaseUrl.replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/file/`;
}

/** Find the configured registry whose origin matches `rawUrl` after validating legal/protocol rules. */
export function matchRegistryForUrl(rawUrl: string, registries: ExtRegistryConfig[]): ExtRegistryConfig | null {
  const u = assertAllowedRegistryUrl(rawUrl);
  for (const reg of registries) {
    try {
      const ru = new URL(reg.apiBaseUrl);
      if (ru.origin === u.origin) return reg;
    } catch {
      /* ignore invalid */
    }
  }
  return null;
}
