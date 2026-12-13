// Ekstensi dari Open VSX — HANYA kontribusi data: tema warna, snippet, grammar TextMate,
// dan definisi bahasa. Ekstensi yang berisi kode (`main`) disalin utuh ke <id>/ext dan hanya dijalankan
// oleh extension host (exthost/) setelah pemakai mempercayainya.
// (Server bahasa pilihan di managedServers.ts di-pin SHA-256.)

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { unzipSync, type UnzipFileFilter } from "fflate";
import { parseJsonc } from "./jsonc";
import { classifyManifest, type Compatibility } from "./extCompat";
import { isRealPathWithin, type Ctx } from "./util";
import { forkIpcWorker } from "./worker";

const API = "https://open-vsx.org/api";
// Ekstensi AI resmi (Claude Code, Codex) membawa biner CLI sendiri: ratusan MB.
const MAX_VSIX = 600 * 1024 * 1024;
const DATA_EXT = /\.(json|jsonc|tmLanguage|plist|tmTheme)$/i;
/** Gambar ikon berkas; hanya yang dirujuk tema ikon yang disalin. */
const ICON_EXT = /\.(svg|png)$/i;
const MAX_ICON_FILES = 5000;
const MAX_ICON_BYTES = 40 * 1024 * 1024;

export interface ExtSummary {
  id: string;
  namespace: string;
  name: string;
  version: string;
  displayName: string;
  description: string;
  downloads: number;
  icon: string | null;
  verified: boolean;
  rating: number | null;
  reviews: number;
  /** URL package.json versi ini, untuk pemeriksaan kecocokan sebelum diunduh. */
  manifestUrl: string | null;
}

export interface SearchOpts {
  query?: string;
  category?: string | null;
  sortBy?: "relevance" | "downloadCount" | "averageRating" | "timestamp";
  offset?: number;
  size?: number;
}

export interface SearchResult {
  items: ExtSummary[];
  total: number;
  offset: number;
}

export interface InstalledExt {
  id: string;
  namespace?: string;
  name?: string;
  displayName: string;
  version: string;
  description: string;
  themes: { label: string; uiTheme: string; path: string }[];
  iconThemes: { id: string; label: string; path: string }[];
  snippets: { language: string; path: string }[];
  grammars: { language?: string; scopeName: string; path: string; embeddedLanguages?: Record<string, string>; injectTo?: string[] }[];
  languages: { id: string; aliases?: string[]; extensions?: string[]; filenames?: string[]; configuration?: string }[];
  installedAt: number;
  /** Paket kode ada di `<id>/ext` dan bisa dijalankan extension host (setelah dipercaya). */
  hasCode?: boolean;
  /** Berkas ikon di folder ekstensi (png/svg), disajikan lewat nozelext://icons/<id>/<icon>. */
  icon?: string;
  /** contributes dari package.json (pengaturan, tampilan, menu, …), dipakai UI tanpa membuka paketnya. */
  contributes?: Record<string, unknown>;
  publisher?: string;
  commands?: { command: string; title: string; category?: string }[];
  keybindings?: { command: string; key: string; mac?: string; win?: string; linux?: string; when?: string; args?: unknown }[];
  activationEvents?: string[];
  /** "unavailable": Open VSX tidak menyediakan SHA-256 untuk paket ini (dipasang tanpa verifikasi, renderer mencatat peringatan). */
  checksum?: "verified" | "unavailable";
}

const extRoot = (ctx: Ctx) => path.join(ctx.userData, "extensions");
const validId = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id) && !id.includes("..");

class HttpStatusError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function getJson(url: string) {
  try {
    const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new HttpStatusError(r.status, `Open VSX menjawab ${r.status}`);
    return await r.json();
  } catch (e) {
    if (isTimeout(e)) throw new Error("Open VSX tidak merespons (batas waktu). Coba lagi.", { cause: e });
    throw e;
  }
}

const SORTS = new Set(["relevance", "downloadCount", "averageRating", "timestamp"]);

/** package.json versi ini ada di samping vsix: `.../file/<nama>.vsix` → `.../file/package.json`. */
const manifestOf = (download: unknown): string | null => (typeof download === "string" && download.startsWith("https://") ? download.replace(/\/file\/[^/]+$/, "/file/package.json") : null);

export async function extSearch(opts: SearchOpts): Promise<SearchResult> {
  const u = new URL(`${API}/-/search`);
  u.searchParams.set("query", opts.query ?? "");
  u.searchParams.set("size", String(Math.min(Math.max(opts.size ?? 30, 1), 50)));
  u.searchParams.set("offset", String(Math.max(opts.offset ?? 0, 0)));
  const sort = opts.sortBy && SORTS.has(opts.sortBy) ? opts.sortBy : "relevance";
  u.searchParams.set("sortBy", sort);
  if (sort !== "relevance") u.searchParams.set("sortOrder", "desc");
  if (opts.category) u.searchParams.set("category", opts.category);
  const j = (await getJson(u.toString())) as { extensions?: Record<string, any>[]; totalSize?: number; offset?: number }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const items = (j.extensions ?? [])
    .filter((e) => !e.deprecated)
    .map((e) => ({
      id: `${e.namespace}.${e.name}`,
      namespace: e.namespace,
      name: e.name,
      version: e.version,
      displayName: e.displayName || e.name,
      description: e.description || "",
      downloads: e.downloadCount || 0,
      icon: e.files?.icon ?? null,
      verified: !!e.verified,
      rating: typeof e.averageRating === "number" ? e.averageRating : null,
      reviews: e.reviewCount || 0,
      manifestUrl: manifestOf(e.files?.download),
    }));
  return { items, total: j.totalSize ?? items.length, offset: j.offset ?? 0 };
}

/** Ringkasan beberapa ekstensi sekaligus dari id `namespace.nama` (untuk rekomendasi); yang gagal dilewati. */
export async function extLookup(ids: string[]): Promise<ExtSummary[]> {
  const out: ExtSummary[] = [];
  await Promise.all(
    ids.slice(0, 20).map(async (id) => {
      const i = id.indexOf(".");
      const ns = id.slice(0, i);
      const name = id.slice(i + 1);
      if (i < 1 || !validId(ns) || !validId(name)) return;
      try {
        const e = (await getJson(`${API}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (e.deprecated) return;
        out.push({ id: `${e.namespace}.${e.name}`, namespace: e.namespace, name: e.name, version: e.version, displayName: e.displayName || e.name, description: e.description || "", downloads: e.downloadCount || 0, icon: e.files?.icon ?? null, verified: !!e.verified, rating: typeof e.averageRating === "number" ? e.averageRating : null, reviews: e.reviewCount || 0, manifestUrl: manifestOf(e.files?.download) });
      } catch {
        /* tidak ada di Open VSX */
      }
    })
  );
  // Urutan sama dengan permintaan.
  return ids.map((id) => out.find((o) => o.id.toLowerCase() === id.toLowerCase())).filter((x): x is ExtSummary => !!x);
}

const manifestCache = new Map<string, Compatibility>();

/** Cek kecocokan satu ekstensi dari package.json-nya saja (kecil), tanpa mengunduh vsix. */
export async function extInspect(namespace: string, name: string, manifestUrl: string): Promise<Compatibility> {
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  if (!manifestUrl.startsWith(`${API}/`)) throw new Error("URL manifest tidak valid.");
  const hit = manifestCache.get(manifestUrl);
  if (hit) return hit;
  const r = await fetch(manifestUrl, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Open VSX menjawab ${r.status}`);
  const text = await r.text();
  if (text.length > 2_000_000) throw new Error("Manifest terlalu besar.");
  const c = classifyManifest(JSON.parse(text), `${namespace}.${name}`);
  manifestCache.set(manifestUrl, c);
  if (manifestCache.size > 500) manifestCache.delete(manifestCache.keys().next().value as string);
  return c;
}

export interface ExtDetails {
  id: string;
  displayName: string;
  description: string;
  version: string;
  versions: string[];
  rating: number | null;
  reviews: number;
  downloads: number;
  verified: boolean;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  categories: string[];
  tags: string[];
  publisher: string;
  readme: string;
  changelog: string;
  compat: Compatibility;
  icon: string | null;
  /** contributes dari package.json (untuk tab Fitur); kosong bila terlalu besar. */
  contributes: Record<string, unknown> | null;
}

async function getText(url: string | undefined, max = 400_000): Promise<string> {
  if (!url?.startsWith("https://")) return "";
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return "";
    return (await r.text()).slice(0, max);
  } catch {
    return "";
  }
}

/** Halaman detail: README, changelog, versi, rating, dan kecocokan. */
export async function extDetails(namespace: string, name: string): Promise<ExtDetails> {
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  const m = (await getJson(`${API}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const [readme, changelog, manifest] = await Promise.all([getText(m.files?.readme), getText(m.files?.changelog), getText(m.files?.manifest, 2_000_000)]);
  let compat: Compatibility = { level: "none", data: [], code: false, needs: [], alt: null, server: null };
  let contributes: Record<string, unknown> | null = null;
  try {
    const pkg = JSON.parse(manifest);
    compat = classifyManifest(pkg, `${namespace}.${name}`);
    const c = pkg.contributes ?? null;
    contributes = c && JSON.stringify(c).length < 300_000 ? c : null;
  } catch {
    /* manifest tidak terbaca */
  }
  const versions = Object.keys(m.allVersions ?? {}).filter((v) => /^\d/.test(v));
  return {
    id: `${namespace}.${name}`,
    displayName: m.displayName || name,
    description: m.description || "",
    version: m.version,
    versions,
    rating: typeof m.averageRating === "number" ? m.averageRating : null,
    reviews: m.reviewCount || 0,
    downloads: m.downloadCount || 0,
    verified: !!m.verified,
    license: m.license ?? null,
    homepage: m.homepage ?? null,
    repository: m.repository ?? null,
    categories: Array.isArray(m.categories) ? m.categories : [],
    tags: Array.isArray(m.tags) ? m.tags.slice(0, 20) : [],
    publisher: m.namespaceDisplayName || namespace,
    readme,
    changelog,
    compat,
    icon: m.files?.icon ?? null,
    contributes,
  };
}

/** Bandingkan versi semver sederhana: >0 bila a lebih baru dari b. */
export function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export interface ExtUpdate {
  id: string;
  installed: string;
  latest: string;
}

/** Ekstensi terpasang yang punya versi lebih baru di Open VSX. Gagal jaringan = dilewati. */
export async function extUpdates(ctx: Ctx): Promise<ExtUpdate[]> {
  const list = extList(ctx).filter((e) => e.namespace && e.name && e.namespace !== "vscode");
  const out: ExtUpdate[] = [];
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const e = list[i++];
      try {
        const m = (await getJson(`${API}/${encodeURIComponent(e.namespace!)}/${encodeURIComponent(e.name!)}`)) as { version?: string };
        if (m.version && cmpVersion(m.version, e.version) > 0) out.push({ id: e.id, installed: e.version, latest: m.version });
      } catch {
        /* lewati */
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

/** Normalisasi path di dalam vsix: "./themes/a.json" → "extension/themes/a.json". */
const inPkg = (p: string) => path.posix.join("extension", p.replace(/^\.\//, ""));

/**
 * Ekstrak kode di proses anak (vsix AI resmi bisa ratusan MB; unzip sinkron di main membekukan UI).
 * Tanpa skrip pengekstrak (mis. di uji), jatuh ke ekstraksi di proses ini.
 */
async function extractCodeOffThread(buf: Uint8Array, dest: string): Promise<void> {
  const script = path.join(__dirname, "extractor.cjs").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  if (buf.length < 8 * 1024 * 1024 || !fs.existsSync(script)) {
    extractCode(buf, dest);
    return;
  }
  const tmp = path.join(path.dirname(dest), `.vsix-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, buf);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = forkIpcWorker(script, [tmp, dest], { serviceName: "Alexel VSIX Extractor" });
      let done = false;
      let err = "";
      child.stderr?.on("data", (d) => (err += String(d).slice(-500)));
      child.onError((e) => !done && ((done = true), reject(e)));
      child.onMessage((raw) => {
        const m = raw as { ok: boolean; error?: string };
        done = true;
        if (m.ok) resolve();
        else reject(new Error(m.error ?? "Ekstraksi gagal."));
      });
      child.onExit(() => !done && reject(new Error(`Pengekstrak berhenti tiba-tiba. ${err}`.trim())));
    });
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Filter unzip yang membatasi ukuran SEBELUM dikembang: fflate mengembang semua entri yang lolos filter ke memori,
 * jadi vsix kecil berisi zip bomb bisa menghabiskan memori proses utama jika batas baru dicek sesudahnya.
 */
export function boundedFilter(pred: (name: string) => boolean, maxTotal: number, maxEntry = maxTotal): UnzipFileFilter {
  let total = 0;
  return (f) => {
    if (!pred(f.name)) return false;
    if (f.originalSize > maxEntry || (total += f.originalSize) > maxTotal) throw new Error("Ekstensi terlalu besar (ukuran terkembang melebihi batas).");
    return true;
  };
}

const MAX_CODE_FILES = 30_000;
const MAX_CODE_BYTES = 1200 * 1024 * 1024;

/** Salin seluruh isi `extension/` dari vsix ke `dest` (tanpa source map); path di luar `dest` ditolak. */
/** Biner (Mach-O/ELF) atau skrip shebang: zip tidak membawa bit eksekusi, jadi dikenali dari isinya. */
export function isExecutable(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const m = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  return m === 0x7f454c46 || m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe || m === 0xcafebabe || (b[0] === 0x23 && b[1] === 0x21);
}

export function extractCode(buf: Uint8Array, dest: string): number {
  const files = unzipSync(buf, { filter: boundedFilter((n) => n.startsWith("extension/") && !n.endsWith("/") && !n.endsWith(".map"), MAX_CODE_BYTES, 600 * 1024 * 1024) });
  const names = Object.keys(files);
  if (names.length > MAX_CODE_FILES) throw new Error("Ekstensi memuat terlalu banyak berkas.");
  let total = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const name of names) {
    const rel = path.posix.normalize(name.slice("extension/".length));
    const out = path.join(dest, ...rel.split("/"));
    if (rel.startsWith("..") || path.isAbsolute(rel) || !out.startsWith(dest + path.sep)) throw new Error("Paket memuat path yang tidak aman.");
    if ((total += files[name].length) > MAX_CODE_BYTES) throw new Error("Ekstensi terlalu besar.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, files[name], isExecutable(files[name]) ? { mode: 0o755 } : undefined);
  }
  return names.length;
}

const installLocks = new Map<string, Promise<unknown>>();

async function doExtInstall(ctx: Ctx, namespace: string, name: string, version?: string | null): Promise<InstalledExt> {
  const id = `${namespace}.${name}`;
  const root = extRoot(ctx);
  fs.mkdirSync(root, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = path.join(root, `.tmp-${id}-${suffix}`);
  const backup = path.join(root, `.tmp-bak-${id}-${suffix}`);
  fs.mkdirSync(tmp, { recursive: true });
  let hadOld = false;
  try {
    const m = await installInto(tmp, namespace, name, version);
    const finalDir = path.join(root, id);
    if (fs.existsSync(finalDir)) {
      fs.renameSync(finalDir, backup);
      hadOld = true;
    }
    try {
      fs.renameSync(tmp, finalDir);
    } catch (renameErr) {
      if (hadOld && fs.existsSync(backup) && !fs.existsSync(finalDir)) {
        try {
          fs.renameSync(backup, finalDir);
          hadOld = false;
        } catch {
          /* rollback terbaik */
        }
      }
      throw renameErr;
    }
    if (hadOld) {
      fs.rmSync(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    nlsCache.delete(id);
    return m;
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** Pasang atomik & terurut per ekstensi: tulis ke folder sementara, tukar dengan cadangan (rollback bila gagal). */
export async function extInstall(ctx: Ctx, namespace: string, name: string, version?: string | null): Promise<InstalledExt> {
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  const id = `${namespace}.${name}`;
  const lockKey = `${path.resolve(extRoot(ctx))}::${id.toLowerCase()}`;
  const prev = installLocks.get(lockKey) ?? Promise.resolve();
  const run = prev.then(() => doExtInstall(ctx, namespace, name, version));
  const settled = run.then(
    () => undefined,
    () => undefined
  );
  installLocks.set(lockKey, settled);
  void settled.then(() => {
    if (installLocks.get(lockKey) === settled) installLocks.delete(lockKey);
  });
  return run;
}

const SHA_TIMEOUT_MS = 20_000;
/** Batas unduhan vsix (sampai MAX_VSIX = 600 MB): 10 menit, termasuk membaca isinya. */
const DOWNLOAD_TIMEOUT_MS = 600_000;
export const SHA_RETRY_MSG = "Checksum SHA-256 ekstensi dari Open VSX tidak bisa diambil, pemasangan dibatalkan. Coba lagi.";
const isTimeout = (e: unknown) => (e as { name?: string })?.name === "TimeoutError" || (e as { name?: string })?.name === "AbortError";

/**
 * SHA-256 yang diharapkan (hex huruf kecil), atau null bila registry memang tidak menyediakannya.
 * Bila registry menyatakan ada checksum tetapi gagal diambil (jaringan, batas waktu, status, isi tidak valid),
 * pemasangan dibatalkan: memasang tanpa verifikasi di kasus itu membuka celah mengakali pemeriksaan.
 */
export async function expectedSha256(files: { sha256?: unknown } | undefined, timeoutMs = SHA_TIMEOUT_MS): Promise<string | null> {
  const src = files?.sha256;
  if (src === undefined || src === null || src === "") return null;
  if (typeof src !== "string" || !src.startsWith("https://")) throw new Error(SHA_RETRY_MSG);
  try {
    const r = await fetch(src, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(String(r.status));
    const hex = (await r.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("format");
    return hex;
  } catch {
    throw new Error(SHA_RETRY_MSG);
  }
}

export async function downloadVsix(url: string, timeoutMs = DOWNLOAD_TIMEOUT_MS, maxBytes = MAX_VSIX): Promise<Uint8Array> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`Gagal mengunduh ekstensi (${r.status}).`);
    const len = Number(r.headers.get("content-length") ?? 0);
    if (Number.isFinite(len) && len > maxBytes) throw new Error("Ekstensi terlalu besar.");
    if (!r.body) {
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.length > maxBytes) throw new Error("Ekstensi terlalu besar.");
      return buf;
    }
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("Ekstensi terlalu besar.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  } catch (e) {
    if (isTimeout(e)) throw new Error("Unduhan ekstensi melebihi batas waktu. Coba lagi.", { cause: e });
    throw e;
  }
}

async function installInto(dir: string, namespace: string, name: string, version?: string | null): Promise<InstalledExt> {
  if (version && !/^[\w.+-]+$/.test(version)) throw new Error("Versi tidak valid.");
  // Ekstensi yang dibangun per platform (Claude Code, Codex, …) punya vsix khusus OS/arsitektur ini;
  // kalau tidak ada, pakai paket universal.
  const target = `${process.platform}-${process.arch}`;
  const base = `${API}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
  const tail = version ? `/${encodeURIComponent(version)}` : "";
  let meta: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const platMeta = (await getJson(`${base}/${target}${tail}`)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (platMeta.targetPlatform === target) meta = platMeta;
  } catch (e) {
    if (!(e instanceof HttpStatusError && e.status === 404)) throw e;
  }
  if (!meta) {
    meta = (await getJson(`${base}${tail}`)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const url: string | undefined = meta.files?.download;
  if (!url?.startsWith("https://")) throw new Error("Berkas ekstensi tidak tersedia.");
  // Checksum diambil sebelum mengunduh (berkasnya kecil): kalau gagal, pemasangan batal tanpa membuang waktu mengunduh vsix.
  const expectSha = await expectedSha256(meta.files);
  const buf = await downloadVsix(url);
  if (expectSha && createHash("sha256").update(buf).digest("hex") !== expectSha) throw new Error("Checksum ekstensi tidak cocok, pemasangan dibatalkan.");
  const files = unzipSync(buf, { filter: boundedFilter((n) => n === "extension/package.json" || DATA_EXT.test(n), 300 * 1024 * 1024, 60 * 1024 * 1024) });
  const pkgRaw = files["extension/package.json"];
  if (!pkgRaw) throw new Error("Paket ekstensi tidak valid.");
  const pkg = JSON.parse(new TextDecoder().decode(pkgRaw));
  const nls = (() => {
    try {
      const raw = files["extension/package.nls.json"];
      return raw ? (parseJsonc(new TextDecoder().decode(raw)) as Record<string, string | { message: string }> | null) : null;
    } catch {
      return null;
    }
  })();
  /** "%key%" → teks dari package.nls.json (bahasa Inggris bawaan). */
  const nl = (v: unknown): unknown => {
    if (typeof v !== "string" || !/^%[^%]+%$/.test(v) || !nls) return v;
    const e = nls[v.slice(1, -1)];
    return typeof e === "string" ? e : e?.message ?? v;
  };
  pkg.displayName = nl(pkg.displayName);
  pkg.description = nl(pkg.description);
  const c = pkg.contributes ?? {};
  if (Array.isArray(c.commands))
    for (const x of c.commands)
      if (x && typeof x === "object") {
        x.title = nl(x.title);
        x.category = nl(x.category);
      }
  const id = `${namespace}.${name}`;
  const copy = (rel: string, data: Uint8Array | undefined = files[inPkg(rel)]): string | null => {
    if (!data) return null;
    const out = path.join(dir, path.posix.normalize(rel.replace(/^\.\//, "")));
    if (!out.startsWith(dir + path.sep)) return null;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    return path.relative(dir, out).split(path.sep).join("/");
  };

  // Tema bisa meng-"include" tema lain; salin semua berkas data supaya include tetap jalan.
  for (const k of Object.keys(files)) if (k.startsWith("extension/") && k !== "extension/package.json" && DATA_EXT.test(k)) copy(k.slice("extension/".length));

  const themes = (c.themes ?? []).filter((t: { path?: string }) => t.path && files[inPkg(t.path)]).map((t: { label?: string; uiTheme?: string; path: string; id?: string }) => ({ label: t.label || t.id || name, uiTheme: t.uiTheme || "vs-dark", path: t.path.replace(/^\.\//, "") }));
  // Tema ikon: salin gambar yang dirujuk iconDefinitions. Tema ikon berbasis font (fontCharacter)
  // belum didukung dan dilewati.
  const iconThemes: InstalledExt["iconThemes"] = [];
  const wantIcons = new Set<string>();
  for (const t of (c.iconThemes ?? []) as { id?: string; label?: string; path?: string }[]) {
    if (!t.path || !files[inPkg(t.path)]) continue;
    let json: { iconDefinitions?: Record<string, { iconPath?: string }> };
    try {
      json = JSON.parse(new TextDecoder().decode(files[inPkg(t.path)]));
    } catch {
      continue;
    }
    const base = path.posix.dirname(t.path.replace(/^\.\//, ""));
    let n = 0;
    for (const d of Object.values(json.iconDefinitions ?? {})) {
      if (typeof d?.iconPath !== "string" || !ICON_EXT.test(d.iconPath)) continue;
      const key = path.posix.normalize(path.posix.join("extension", base, d.iconPath));
      if (key.startsWith("extension/")) {
        wantIcons.add(key);
        n++;
      }
    }
    if (n) iconThemes.push({ id: t.id || t.label || name, label: t.label || t.id || name, path: t.path.replace(/^\.\//, "") });
  }
  if (wantIcons.size) {
    if (wantIcons.size > MAX_ICON_FILES) throw new Error("Tema ikon terlalu besar.");
    const imgs = unzipSync(buf, { filter: boundedFilter((n) => wantIcons.has(n), MAX_ICON_BYTES, 10 * 1024 * 1024) });
    let total = 0;
    for (const [k, data] of Object.entries(imgs)) {
      if ((total += data.length) > MAX_ICON_BYTES) throw new Error("Tema ikon terlalu besar.");
      copy(k.slice("extension/".length), data);
    }
  }
  const snippets = (c.snippets ?? []).filter((s: { path?: string }) => s.path && files[inPkg(s.path)]).map((s: { language: string; path: string }) => ({ language: s.language, path: s.path.replace(/^\.\//, "") }));
  const grammars = (c.grammars ?? []).filter((g: { path?: string; scopeName?: string }) => g.path && g.scopeName && files[inPkg(g.path)]).map((g: { language?: string; scopeName: string; path: string; embeddedLanguages?: Record<string, string>; injectTo?: string[] }) => ({ language: g.language, scopeName: g.scopeName, path: g.path.replace(/^\.\//, ""), embeddedLanguages: g.embeddedLanguages, injectTo: Array.isArray(g.injectTo) ? g.injectTo : undefined }));
  const languages = (c.languages ?? []).map((l: { id: string; aliases?: string[]; extensions?: string[]; filenames?: string[]; configuration?: string }) => ({
    id: l.id,
    aliases: l.aliases,
    extensions: l.extensions,
    filenames: l.filenames,
    configuration: typeof l.configuration === "string" && files[inPkg(l.configuration)] ? l.configuration.replace(/^\.\//, "") : undefined,
  }));
  // Ekstensi dengan kode (`main`): seluruh paketnya disalin ke ext/ untuk extension host. Kode hanya
  // berjalan setelah pemakai mempercayai ekstensi ini (lihat exthost/manager.ts).
  // Ikon ekstensi (png/svg) disalin supaya tampil di daftar terpasang lewat nozelext://.
  let icon: string | undefined;
  if (typeof pkg.icon === "string" && /\.(png|svg)$/i.test(pkg.icon)) {
    const iconKey = path.posix.normalize(inPkg(pkg.icon));
    if (iconKey.startsWith("extension/")) {
      try {
        const raw = unzipSync(buf, { filter: boundedFilter((n) => n === iconKey, 2_000_000, 2_000_000) })[iconKey];
        if (raw && raw.length < 2_000_000) {
          const rel = `icon${path.extname(pkg.icon).toLowerCase()}`;
          fs.writeFileSync(path.join(dir, rel), raw);
          icon = rel;
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("terlalu besar")) throw e;
        /* tanpa ikon */
      }
    }
  }
  const hasCode = typeof pkg.main === "string" && !!pkg.main;
  if (hasCode) await extractCodeOffThread(buf, path.join(dir, "ext"));
  if (!hasCode && !themes.length && !iconThemes.length && !snippets.length && !grammars.length && !languages.some((l: { configuration?: string }) => l.configuration)) {
    throw new Error("Ekstensi ini tidak berisi tema, tema ikon, snippet, grammar, konfigurasi bahasa, maupun kode yang bisa dijalankan.");
  }
  const manifest: InstalledExt = { id, namespace, name, displayName: pkg.displayName || name, version: pkg.version || meta.version, description: pkg.description || "", checksum: expectSha ? "verified" : "unavailable", themes, iconThemes, snippets, grammars, languages, installedAt: Date.now(), hasCode, icon, contributes: JSON.stringify(c).length < 300_000 ? c : undefined, publisher: pkg.publisher, activationEvents: pkg.activationEvents, commands: Array.isArray(c.commands) ? c.commands.filter((x: { command?: string; title?: unknown }) => x?.command && typeof x.title === "string") : undefined, keybindings: Array.isArray(c.keybindings) ? c.keybindings.filter((x: { command?: string; key?: string }) => x?.command && x?.key) : undefined };
  fs.writeFileSync(path.join(dir, "nozel-manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

/** Folder kode ekstensi (isi vsix `extension/`), dipakai extension host. */
export const extCodeDir = (ctx: Ctx, id: string) => path.join(extRoot(ctx), id, "ext");

/**
 * Terjemahan `%kunci%` dari package.nls.json (seperti VS Code): judul tampilan, perintah, pengaturan,
 * nama ekstensi. Bahasa UI dipakai bila ada package.nls.<lang>.json, selain itu bawaan (Inggris).
 */
const nlsCache = new Map<string, { at: number; lang: string; nls: Record<string, string> }>();
export function loadNls(extDir: string, lang = "en"): Record<string, string> {
  const read = (f: string): Record<string, string> => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(extDir, f), "utf8")) as Record<string, unknown>;
      // Nilai bisa berupa string atau { message, comment }.
      return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, typeof v === "string" ? v : typeof (v as { message?: unknown })?.message === "string" ? (v as { message: string }).message : ""]).filter(([, v]) => v));
    } catch {
      return {};
    }
  };
  return { ...read("package.nls.json"), ...(lang !== "en" ? read(`package.nls.${lang}.json`) : {}) };
}

export function localize<T>(value: T, nls: Record<string, string>): T {
  if (typeof value === "string") {
    const m = /^%([^%]+)%$/.exec(value);
    return (m && nls[m[1]] !== undefined ? nls[m[1]] : value) as T;
  }
  if (Array.isArray(value)) return value.map((v) => localize(v, nls)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, localize(v, nls)])) as T;
  return value;
}

function localizedManifest(ctx: Ctx, n: string, m: InstalledExt, lang: string): InstalledExt {
  const dir = path.join(extRoot(ctx), n, "ext");
  const hit = nlsCache.get(n);
  let nls: Record<string, string>;
  if (hit && hit.at === m.installedAt && hit.lang === lang) nls = hit.nls;
  else {
    nls = loadNls(dir, lang);
    nlsCache.set(n, { at: m.installedAt, lang, nls });
  }
  if (!Object.keys(nls).length) return m;
  return { ...m, displayName: localize(m.displayName, nls), description: localize(m.description, nls), contributes: localize(m.contributes, nls), commands: localize(m.commands, nls) };
}

export function extList(ctx: Ctx, lang = "en"): InstalledExt[] {
  const root = extRoot(ctx);
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: InstalledExt[] = [];
  for (const n of names) {
    // Sisa pemasangan yang terputus. Folder sementara yang masih baru milik pemasangan yang sedang berjalan: jangan disentuh.
    if (n.startsWith(".tmp-") || n.startsWith(".vsix-")) {
      try {
        if (Date.now() - fs.statSync(path.join(root, n)).mtimeMs > 15 * 60_000) fs.rmSync(path.join(root, n), { recursive: true, force: true });
      } catch {
        /* sudah hilang */
      }
      continue;
    }
    try {
      const m = JSON.parse(fs.readFileSync(path.join(root, n, "nozel-manifest.json"), "utf8")) as InstalledExt;
      m.iconThemes ??= []; // manifest lama (sebelum dukungan tema ikon)
      out.push(m.hasCode || /%[^%]+%/.test(JSON.stringify([m.displayName, m.description, m.contributes])) ? localizedManifest(ctx, n, m, lang) : m);
    } catch {
      /* folder rusak */
    }
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function extRemove(ctx: Ctx, id: string) {
  if (!validId(id)) throw new Error("ID ekstensi tidak valid.");
  nlsCache.delete(id);
  fs.rmSync(path.join(extRoot(ctx), id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Baca berkas data ekstensi (relatif terhadap folder ekstensi; tidak bisa keluar folder). */
export function extReadFile(ctx: Ctx, id: string, rel: string): string {
  if (!validId(id)) throw new Error("ID ekstensi tidak valid.");
  if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new Error("Path di luar folder ekstensi.");
  const dir = path.join(extRoot(ctx), id);
  const p = path.normalize(path.join(dir, rel));
  if (!p.startsWith(dir + path.sep) || !isRealPathWithin(dir, p, false)) throw new Error("Path di luar folder ekstensi.");
  return fs.readFileSync(p, "utf8");
}

const IMG_MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png" };

/** Sajikan gambar ikon untuk protokol nozelext://icons/<id>/<path>. Hanya svg/png di folder ekstensi. */
export function extAsset(ctx: Ctx, urlPath: string): { status: number; body: Buffer | string; mime: string } {
  let parts: string[];
  try {
    parts = urlPath.replace(/^\/+/, "").split("/").map((x) => decodeURIComponent(x));
  } catch {
    return { status: 400, body: "Bad request", mime: "text/plain" };
  }
  const id = parts.shift() ?? "";
  const rel = parts.join("/");
  const mime = IMG_MIME[path.extname(rel).toLowerCase()];
  if (!validId(id) || !mime || rel.includes("\0")) return { status: 403, body: "Forbidden", mime: "text/plain" };
  const dir = path.join(extRoot(ctx), id);
  const p = path.normalize(path.join(dir, rel));
  if (!p.startsWith(dir + path.sep) || !isRealPathWithin(dir, p, false)) return { status: 403, body: "Forbidden", mime: "text/plain" };
  try {
    return { status: 200, body: fs.readFileSync(p), mime };
  } catch {
    return { status: 404, body: "Not found", mime: "text/plain" };
  }
}
