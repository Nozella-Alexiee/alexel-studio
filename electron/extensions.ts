// Ekstensi dari multi-registry Open VSX & installer .vsix langsung (file lokal / URL HTTPS).
// Kontribusi data (tema warna, tema ikon, snippet, grammar TextMate, konfigurasi bahasa) berjalan
// langsung; ekstensi yang berisi kode (`main`) disalin utuh ke <id>/ext dan hanya dijalankan
// oleh extension host (exthost/) setelah pemakai mempercayainya secara eksplisit.
// (Server bahasa pilihan di managedServers.ts di-pin SHA-256.)

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { unzipSync, type UnzipFileFilter } from "fflate";
import { classifyManifest, isProprietaryMicrosoftExt, type Compatibility } from "./extCompat";
import {
  assertAllowedRegistryUrl,
  assertAllowedVsixUrl,
  DEFAULT_EXT_REGISTRY_ID,
  fetchWithSafeRedirects,
  isExtOfflineMode,
  listExtRegistries,
  matchRegistryForUrl,
  registryHeaders,
  resolveExtAssetBaseUrl,
  resolveRegistries,
  type ExtRegistryConfig,
} from "./extRegistry";
import { parseJsonc } from "./jsonc";
import { recordSecurityAudit } from "./security";
import { ensureCleanPath, isRealPathWithin, type Ctx } from "./util";
import { forkIpcWorker } from "./worker";

// Ekstensi AI resmi (Claude Code, Codex) membawa biner CLI sendiri: ratusan MB.
const MAX_VSIX = 600 * 1024 * 1024;
const DATA_EXT = /\.(json|jsonc|tmLanguage|plist|tmTheme)$/i;
/** Gambar ikon berkas; hanya yang dirujuk tema ikon yang disalin. */
const ICON_EXT = /\.(svg|png)$/i;
const MAX_ICON_FILES = 5000;
const MAX_ICON_BYTES = 40 * 1024 * 1024;
const MAX_GRAPH_NODES = 50;

const STRUCTURAL_CONTRIB_KEYS = [
  "views",
  "viewsContainers",
  "viewsWelcome",
  "menus",
  "submenus",
  "commands",
  "keybindings",
  "languages",
  "themes",
  "iconThemes",
  "customEditors",
  "chatParticipants",
  "languageModelTools",
  "mcpServerDefinitionProviders",
  "notebooks",
  "grammars",
  "snippets",
];

function pickStructuralContributes(c: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of STRUCTURAL_CONTRIB_KEYS) {
    if (k in c) out[k] = c[k];
  }
  return out;
}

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
  /** ID registry sumber ekstensi ini (mis. "openvsx-public"). */
  registryId: string;
  /** Nama tampilan registry sumber ekstensi ini (mis. "Open VSX"). */
  registryName: string;
}

export interface SearchOpts {
  query?: string;
  category?: string | null;
  sortBy?: "relevance" | "downloadCount" | "averageRating" | "timestamp";
  offset?: number;
  size?: number;
  registryId?: string | null;
}

export interface SearchResult {
  items: ExtSummary[];
  total: number;
  offset: number;
}

export type ExtSourceKind = "registry" | "vsix-url" | "vsix-file";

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
  /** Berkas ikon di folder ekstensi (png/svg), disajikan lewat alexelext://icons/<id>/<icon>. */
  icon?: string;
  /** contributes dari package.json (pengaturan, tampilan, menu, …), dipakai UI tanpa membuka paketnya. */
  contributes?: Record<string, unknown>;
  publisher?: string;
  commands?: { command: string; title: string; category?: string }[];
  keybindings?: { command: string; key: string; mac?: string; win?: string; linux?: string; when?: string; args?: unknown }[];
  activationEvents?: string[];
  /** "unavailable": sumber tidak menyediakan SHA-256 (dipasang tanpa verifikasi checksum eksternal). */
  checksum?: "verified" | "unavailable";
  /** Asal pemasangan ekstensi: registry Open VSX, URL .vsix langsung, atau berkas .vsix lokal. */
  sourceKind?: ExtSourceKind;
  /** ID registry asal (untuk sourceKind === "registry"). */
  registryId?: string;
  /** URL sumber .vsix (untuk sourceKind === "vsix-url"). */
  sourceUrl?: string;
  /** Sidik jari SHA-256 (64-hex) berkas .vsix saat dipasang. */
  sha256?: string;
}

export type VsixSource =
  | { kind: "file"; path: string }
  | { kind: "url"; url: string; expectedSha256?: string };

export interface VsixInspectPreview {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  version: string;
  publisher: string;
  description: string;
  sha256Computed: string;
  checksumStatus: "verified" | "mismatch" | "unavailable";
  compat: Compatibility;
  extensionDependencies: string[];
  extensionPack: string[];
  hasCode: boolean;
  sourceKind: "vsix-file" | "vsix-url";
  sourceUrl?: string;
  sizeBytes: number;
}

export interface ExtensionGraphNode {
  id: string;
  namespace: string;
  name: string;
  reason: "dependency" | "pack";
  requiredBy: string;
  installed: boolean;
  available: boolean;
  registryId?: string;
  hasCode?: boolean;
  version?: string;
  displayName?: string;
}

export interface ExtensionGraphResult {
  /** Missing dependencies/pack members ordered topologically (dependencies before dependents). */
  missing: ExtensionGraphNode[];
  /** Dependencies/pack members already installed. */
  installed: string[];
  /** Built-in `vscode.*` references skipped automatically. */
  skippedBuiltins: string[];
  /** Dependency cycles detected and broken safely. */
  cycles: string[];
}

const extRoot = (ctx: Ctx) => path.join(ctx.userData, "extensions");
const validId = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id) && !id.includes("..");
const isCtx = (v: unknown): v is Ctx => !!v && typeof v === "object" && "userData" in v && typeof (v as Ctx).userData === "string";

class HttpStatusError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const isTimeout = (e: unknown) => (e as { name?: string })?.name === "TimeoutError" || (e as { name?: string })?.name === "AbortError";

function isSameOriginUrl(url: string | undefined, baseUrl: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

async function getJson(url: string, headers: Record<string, string>, label = "Registry", allowPrivateLan = false): Promise<unknown> {
  assertAllowedRegistryUrl(url);
  try {
    const r = await fetchWithSafeRedirects(url, { headers, signal: AbortSignal.timeout(20_000), allowPrivateLan });
    if (!r.ok) throw new HttpStatusError(r.status, `${label} menjawab ${r.status}`);
    return await r.json();
  } catch (e) {
    if (isTimeout(e)) throw new Error(`${label} tidak merespons (batas waktu). Coba lagi.`, { cause: e });
    throw e;
  }
}

const SORTS = new Set(["relevance", "downloadCount", "averageRating", "timestamp"]);

/** package.json versi ini ada di samping vsix: `.../file/<nama>.vsix` → `.../file/package.json`. */
function manifestOf(download: unknown): string | null {
  if (typeof download !== "string") return null;
  try {
    assertAllowedRegistryUrl(download);
    return download.replace(/\/file\/[^/]+$/, "/file/package.json");
  } catch {
    return null;
  }
}

function toSummary(e: Record<string, any>, reg: ExtRegistryConfig): ExtSummary { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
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
    registryId: reg.id,
    registryName: reg.name,
  };
}

async function searchSingleRegistry(ctx: Ctx | undefined, reg: ExtRegistryConfig, opts: SearchOpts): Promise<SearchResult> {
  const u = new URL(`${reg.apiBaseUrl}/-/search`);
  u.searchParams.set("query", opts.query ?? "");
  u.searchParams.set("size", String(Math.min(Math.max(opts.size ?? 30, 1), 50)));
  u.searchParams.set("offset", String(Math.max(opts.offset ?? 0, 0)));
  const sort = opts.sortBy && SORTS.has(opts.sortBy) ? opts.sortBy : "relevance";
  u.searchParams.set("sortBy", sort);
  if (sort !== "relevance") u.searchParams.set("sortOrder", "desc");
  if (opts.category) u.searchParams.set("category", opts.category);
  const j = (await getJson(u.toString(), registryHeaders(ctx, reg), reg.name, reg.kind === "openvsx-selfhosted")) as {
    extensions?: Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    totalSize?: number;
    offset?: number;
  };
  const items = (j.extensions ?? []).filter((e) => !e.deprecated).map((e) => toSummary(e, reg));
  return { items, total: j.totalSize ?? items.length, offset: j.offset ?? 0 };
}

export async function extSearch(opts: SearchOpts): Promise<SearchResult>;
export async function extSearch(ctx: Ctx | undefined, opts: SearchOpts): Promise<SearchResult>;
export async function extSearch(ctxOrOpts: Ctx | SearchOpts | undefined, maybeOpts?: SearchOpts): Promise<SearchResult> {
  const ctx = isCtx(ctxOrOpts) ? ctxOrOpts : undefined;
  const opts = (isCtx(ctxOrOpts) ? maybeOpts : ctxOrOpts) ?? {};
  if (ctx && isExtOfflineMode(ctx)) {
    throw new Error("Mode offline ekstensi aktif. Nonaktifkan mode offline untuk menelusuri registry.");
  }
  const regs = resolveRegistries(ctx, opts.registryId);
  const offset = Math.max(opts.offset ?? 0, 0);
  if (regs.length === 0) return { items: [], total: 0, offset };
  if (regs.length === 1) return searchSingleRegistry(ctx, regs[0], opts);

  const settled = await Promise.allSettled(regs.map((reg) => searchSingleRegistry(ctx, reg, opts)));
  const fulfilled = settled.filter((s): s is PromiseFulfilledResult<SearchResult> => s.status === "fulfilled");
  if (fulfilled.length === 0) {
    const firstErr = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
    throw firstErr?.reason ?? new Error("Semua registry ekstensi gagal dihubungi.");
  }
  const seen = new Set<string>();
  const items: ExtSummary[] = [];
  let sumTotal = 0;
  let droppedDupes = 0;
  for (const res of fulfilled) {
    sumTotal += res.value.total;
    for (const item of res.value.items) {
      const key = item.id.toLowerCase();
      if (seen.has(key)) {
        droppedDupes++;
        continue;
      }
      seen.add(key);
      items.push(item);
    }
  }
  return { items, total: Math.max(items.length, sumTotal - droppedDupes), offset };
}

/** Ringkasan beberapa ekstensi sekaligus dari id `namespace.nama` (untuk rekomendasi); yang gagal dilewati. */
export async function extLookup(ids: string[], opts?: { ctx?: Ctx; registryId?: string | null }): Promise<ExtSummary[]>;
export async function extLookup(ctx: Ctx | undefined, ids: string[], registryId?: string | null): Promise<ExtSummary[]>;
export async function extLookup(
  first: Ctx | string[] | undefined,
  second?: string[] | { ctx?: Ctx; registryId?: string | null },
  third?: string | null
): Promise<ExtSummary[]> {
  let ctx: Ctx | undefined;
  let ids: string[];
  let registryId: string | null | undefined;
  if (Array.isArray(first)) {
    ids = first;
    const opts = second && !Array.isArray(second) ? second : undefined;
    ctx = opts?.ctx;
    registryId = opts?.registryId;
  } else {
    ctx = isCtx(first) ? first : undefined;
    ids = Array.isArray(second) ? second : [];
    registryId = third;
  }
  if (ctx && isExtOfflineMode(ctx)) return [];
  const regs = resolveRegistries(ctx, registryId);
  if (regs.length === 0) return [];

  const out: ExtSummary[] = [];
  await Promise.all(
    ids.slice(0, 20).map(async (id) => {
      const i = id.indexOf(".");
      const ns = id.slice(0, i);
      const name = id.slice(i + 1);
      if (i < 1 || !validId(ns) || !validId(name)) return;
      for (let idx = 0; idx < regs.length; idx++) {
        const reg = regs[idx];
        try {
          const e = (await getJson(`${reg.apiBaseUrl}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`, registryHeaders(ctx, reg), reg.name, reg.kind === "openvsx-selfhosted")) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
          if (e.deprecated) return;
          out.push(toSummary(e, reg));
          return;
        } catch (err) {
          if (err instanceof HttpStatusError && err.status === 404 && reg.federateUpstream !== false && idx < regs.length - 1) {
            continue;
          }
          return;
        }
      }
    })
  );
  // Urutan sama dengan permintaan.
  return ids.map((id) => out.find((o) => o.id.toLowerCase() === id.toLowerCase())).filter((x): x is ExtSummary => !!x);
}

const manifestCache = new Map<string, Compatibility>();

/** Cek kecocokan satu ekstensi dari package.json-nya saja (kecil), tanpa mengunduh vsix. */
export async function extInspect(namespace: string, name: string, manifestUrl: string, ctx?: Ctx, registryId?: string | null): Promise<Compatibility> {
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  if (ctx && isExtOfflineMode(ctx)) throw new Error("Mode offline ekstensi aktif.");
  const regs = resolveRegistries(ctx, registryId);
  const matched = matchRegistryForUrl(manifestUrl, regs);
  if (!matched) throw new Error("URL manifest tidak cocok dengan registry ekstensi yang dikonfigurasi.");
  const cacheKey = `${matched.id}::${manifestUrl}`;
  const hit = manifestCache.get(cacheKey);
  if (hit) return hit;
  const r = await fetchWithSafeRedirects(manifestUrl, {
    headers: registryHeaders(ctx, matched),
    signal: AbortSignal.timeout(15_000),
    allowPrivateLan: matched.kind === "openvsx-selfhosted",
  });
  if (!r.ok) throw new Error(`${matched.name} menjawab ${r.status}`);
  const text = await r.text();
  if (text.length > 2_000_000) throw new Error("Manifest terlalu besar.");
  const c = classifyManifest(JSON.parse(text), `${namespace}.${name}`);
  manifestCache.set(cacheKey, c);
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
  registryId: string;
  registryName: string;
  assetBaseUrl: string | null;
}

async function getText(url: string | undefined, headers: Record<string, string>, max = 400_000, allowPrivateLan = false): Promise<string> {
  if (!url) return "";
  try {
    assertAllowedRegistryUrl(url);
    const r = await fetchWithSafeRedirects(url, { headers, signal: AbortSignal.timeout(15_000), allowPrivateLan });
    if (!r.ok) return "";
    return (await r.text()).slice(0, max);
  } catch {
    return "";
  }
}

/** Halaman detail: README, changelog, versi, rating, dan kecocokan. */
export async function extDetails(namespace: string, name: string, opts?: { ctx?: Ctx; registryId?: string | null }): Promise<ExtDetails>;
export async function extDetails(ctx: Ctx | undefined, namespace: string, name: string, registryId?: string | null): Promise<ExtDetails>;
export async function extDetails(
  first: Ctx | string | undefined,
  second: string,
  third?: string | { ctx?: Ctx; registryId?: string | null },
  fourth?: string | null
): Promise<ExtDetails> {
  let ctx: Ctx | undefined;
  let namespace: string;
  let name: string;
  let registryId: string | null | undefined;
  if (typeof first === "string") {
    namespace = first;
    name = second;
    const opts = third && typeof third === "object" ? third : undefined;
    ctx = opts?.ctx;
    registryId = opts?.registryId;
  } else {
    ctx = isCtx(first) ? first : undefined;
    namespace = second;
    name = typeof third === "string" ? third : "";
    registryId = fourth;
  }
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  if (ctx && isExtOfflineMode(ctx)) throw new Error("Mode offline ekstensi aktif.");
  const regs = resolveRegistries(ctx, registryId);
  if (regs.length === 0) throw new Error("Tidak ada registry ekstensi yang aktif.");

  let m: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  let usedReg: ExtRegistryConfig | null = null;
  let lastErr: unknown = null;

  const target = `${process.platform}-${process.arch}`;
  for (let idx = 0; idx < regs.length; idx++) {
    const reg = regs[idx];
    const base = `${reg.apiBaseUrl}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
    const headers = registryHeaders(ctx, reg);
    const selfHosted = reg.kind === "openvsx-selfhosted";
    let regMeta: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const platMeta = (await getJson(`${base}/${target}`, headers, reg.name, selfHosted)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (platMeta.targetPlatform === target) regMeta = platMeta;
    } catch (e) {
      if (!(e instanceof HttpStatusError && e.status === 404)) throw e;
    }
    if (!regMeta) {
      try {
        regMeta = (await getJson(base, headers, reg.name, selfHosted)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      } catch (err) {
        lastErr = err;
        if (err instanceof HttpStatusError && err.status === 404 && reg.federateUpstream !== false && idx < regs.length - 1) {
          continue;
        }
        throw err;
      }
    }
    m = regMeta;
    usedReg = reg;
    break;
  }
  if (!m || !usedReg) throw lastErr ?? new Error("Ekstensi tidak ditemukan.");

  const textHeaders = registryHeaders(ctx, usedReg, { Accept: "text/plain, text/markdown, application/json" });
  const selfHosted = usedReg.kind === "openvsx-selfhosted";
  const [readme, changelog, manifest] = await Promise.all([
    getText(m.files?.readme, textHeaders, 400_000, selfHosted && isSameOriginUrl(m.files?.readme, usedReg.apiBaseUrl)),
    getText(m.files?.changelog, textHeaders, 400_000, selfHosted && isSameOriginUrl(m.files?.changelog, usedReg.apiBaseUrl)),
    getText(m.files?.manifest, textHeaders, 2_000_000, selfHosted && isSameOriginUrl(m.files?.manifest, usedReg.apiBaseUrl)),
  ]);
  let compat: Compatibility = { level: "none", data: [], code: false, needs: [], alt: null, server: null };
  let contributes: Record<string, unknown> | null = null;
  try {
    const pkg = JSON.parse(manifest.replace(/^\uFEFF/, ""));
    compat = classifyManifest(pkg, `${namespace}.${name}`);
    const c = pkg.contributes ?? null;
    contributes = c && JSON.stringify(c).length < 300_000 ? c : c ? pickStructuralContributes(c) : null;
  } catch {
    /* manifest tidak terbaca */
  }
  const versions = Object.keys(m.allVersions ?? {}).filter((v) => /^\d/.test(v));
  const assetBaseUrl = m.version ? resolveExtAssetBaseUrl(usedReg, namespace, name, m.version) : null;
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
    registryId: usedReg.id,
    registryName: usedReg.name,
    assetBaseUrl,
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
  registryId?: string;
}

/**
 * Ekstensi terpasang yang punya versi lebih baru di registry asalnya.
 * Ekstensi yang dipasang dari `.vsix` lokal atau URL `.vsix` selalu dilewati (tidak pernah
 * membocorkan ID ekstensi privat ke registry publik). Gagal jaringan = dilewati.
 */
export async function extUpdates(ctx: Ctx): Promise<ExtUpdate[]> {
  if (isExtOfflineMode(ctx)) return [];
  const regMap = new Map(listExtRegistries(ctx).map((r) => [r.id.toLowerCase(), r]));
  const list = extList(ctx).filter((e) => {
    const kind = e.sourceKind ?? "registry";
    if (kind !== "registry") return false;
    return !!(e.namespace && e.name && e.namespace !== "vscode");
  });
  const out: ExtUpdate[] = [];
  const target = `${process.platform}-${process.arch}`;
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const e = list[i++];
      const regId = (e.registryId ?? DEFAULT_EXT_REGISTRY_ID).toLowerCase();
      const reg = regMap.get(regId);
      if (!reg || !reg.enabled) continue;
      const base = `${reg.apiBaseUrl}/${encodeURIComponent(e.namespace!)}/${encodeURIComponent(e.name!)}`;
      const headers = registryHeaders(ctx, reg);
      const selfHosted = reg.kind === "openvsx-selfhosted";
      try {
        let m: { version?: string; targetPlatform?: string } | null = null;
        try {
          const plat = (await getJson(`${base}/${target}`, headers, reg.name, selfHosted)) as { version?: string; targetPlatform?: string };
          if (plat.targetPlatform === target) m = plat;
        } catch (err) {
          if (!(err instanceof HttpStatusError && err.status === 404)) throw err;
        }
        if (!m) m = (await getJson(base, headers, reg.name, selfHosted)) as { version?: string };
        if (m.version && cmpVersion(m.version, e.version) > 0) {
          out.push({ id: e.id, installed: e.version, latest: m.version, registryId: reg.id });
        }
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

function isSafeZipEntryName(name: string): boolean {
  if (!name || /^[\\/]/.test(name) || name.includes(":") || name.includes("\0") || name.includes("\\")) return false;
  return !name.split("/").some((seg) => seg === "..");
}

/** Biner (Mach-O/ELF) atau skrip shebang: zip tidak membawa bit eksekusi, jadi dikenali dari isinya. */
export function isExecutable(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const m = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  return m === 0x7f454c46 || m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe || m === 0xcafebabe || (b[0] === 0x23 && b[1] === 0x21);
}

/** Salin seluruh isi `extension/` dari vsix ke `dest` (tanpa source map); path di luar `dest` ditolak. */
export function extractCode(buf: Uint8Array, dest: string): number {
  const files = unzipSync(buf, { filter: boundedFilter((n) => n.startsWith("extension/") && !n.endsWith("/") && !n.endsWith(".map"), MAX_CODE_BYTES, 600 * 1024 * 1024) });
  const names = Object.keys(files);
  if (names.length > MAX_CODE_FILES) throw new Error("Ekstensi memuat terlalu banyak berkas.");
  let total = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const name of names) {
    if (!isSafeZipEntryName(name)) throw new Error("Paket memuat path yang tidak aman.");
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

function withInstallLock<T>(ctx: Ctx, id: string, fn: () => Promise<T>): Promise<T> {
  const lockKey = `${path.resolve(extRoot(ctx))}::${id.toLowerCase()}`;
  const prev = installLocks.get(lockKey) ?? Promise.resolve();
  const run = prev.then(fn);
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

async function atomicInstall(ctx: Ctx, id: string, writer: (tmpDir: string) => Promise<InstalledExt>): Promise<InstalledExt> {
  const root = extRoot(ctx);
  fs.mkdirSync(root, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = path.join(root, `.tmp-${id}-${suffix}`);
  const backup = path.join(root, `.tmp-bak-${id}-${suffix}`);
  fs.mkdirSync(tmp, { recursive: true });
  let hadOld = false;
  try {
    const m = await writer(tmp);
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

export interface ExtInstallOpts {
  registryId?: string | null;
  installDependencies?: boolean;
}

/** Pasang atomik & terurut per ekstensi: tulis ke folder sementara, tukar dengan cadangan (rollback bila gagal). */
export async function extInstall(ctx: Ctx, namespace: string, name: string, version?: string | null, opts?: ExtInstallOpts): Promise<InstalledExt> {
  if (!validId(namespace) || !validId(name)) throw new Error("Nama ekstensi tidak valid.");
  if (isExtOfflineMode(ctx)) throw new Error("Mode offline ekstensi aktif.");
  const id = `${namespace}.${name}`;
  if (isProprietaryMicrosoftExt(id)) {
    throw new Error(`Ekstensi proprietary Microsoft (${id}) dibatasi oleh Visual Studio Marketplace Terms of Use dan tidak dapat dipasang.`);
  }
  const installed = await withInstallLock(ctx, id, () =>
    atomicInstall(ctx, id, (tmp) => installFromRegistryInto(ctx, tmp, namespace, name, version, opts?.registryId))
  );
  if (opts?.installDependencies) {
    await installMissingDependencies(ctx, id, installed, opts.registryId);
  }
  return installed;
}

const SHA_TIMEOUT_MS = 20_000;
/** Batas unduhan vsix (sampai MAX_VSIX = 600 MB): 10 menit, termasuk membaca isinya. */
const DOWNLOAD_TIMEOUT_MS = 600_000;
export const SHA_RETRY_MSG = "Checksum SHA-256 ekstensi dari registry tidak bisa diambil, pemasangan dibatalkan. Coba lagi.";

/**
 * SHA-256 yang diharapkan (hex huruf kecil), atau null bila registry memang tidak menyediakannya.
 * Bila registry menyatakan ada checksum tetapi gagal diambil (jaringan, batas waktu, status, isi tidak valid),
 * pemasangan dibatalkan: memasang tanpa verifikasi di kasus itu membuka celah mengakali pemeriksaan.
 */
export async function expectedSha256(
  files: { sha256?: unknown } | undefined,
  timeoutMs = SHA_TIMEOUT_MS,
  headers?: Record<string, string>,
  allowPrivateLan = false
): Promise<string | null> {
  const src = files?.sha256;
  if (src === undefined || src === null || src === "") return null;
  if (typeof src !== "string") throw new Error(SHA_RETRY_MSG);
  try {
    assertAllowedRegistryUrl(src);
  } catch {
    throw new Error(SHA_RETRY_MSG);
  }
  try {
    const r = await fetchWithSafeRedirects(src, {
      ...(headers ? { headers } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      allowPrivateLan,
    });
    if (!r.ok) throw new Error(String(r.status));
    const hex = (await r.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("format");
    return hex;
  } catch {
    throw new Error(SHA_RETRY_MSG);
  }
}

export interface DownloadVsixOpts {
  headers?: Record<string, string>;
  allowLoopback?: boolean;
  allowPrivateLan?: boolean;
  maxHops?: number;
}

export async function downloadVsix(
  url: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  maxBytes = MAX_VSIX,
  opts: DownloadVsixOpts = {}
): Promise<Uint8Array> {
  try {
    const r = await fetchWithSafeRedirects(url, {
      headers: opts.headers,
      signal: AbortSignal.timeout(timeoutMs),
      allowLoopback: opts.allowLoopback,
      allowPrivateLan: opts.allowPrivateLan,
      maxHops: opts.maxHops,
    });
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

function parseExtIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    const dot = trimmed.indexOf(".");
    if (dot < 1) continue;
    const ns = trimmed.slice(0, dot);
    const name = trimmed.slice(dot + 1);
    if (!validId(ns) || !validId(name)) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

function readNlsFromMap(files: Record<string, Uint8Array>): Record<string, string | { message: string }> | null {
  try {
    const raw = files["extension/package.nls.json"];
    return raw ? (parseJsonc(new TextDecoder().decode(raw)) as Record<string, string | { message: string }> | null) : null;
  } catch {
    return null;
  }
}

function resolveNlsValue(v: unknown, nls: Record<string, string | { message: string }> | null): unknown {
  if (typeof v !== "string" || !/^%[^%]+%$/.test(v) || !nls) return v;
  const e = nls[v.slice(1, -1)];
  return typeof e === "string" ? e : e?.message ?? v;
}

/**
 * Inspeksi aman buffer `.vsix` tanpa mengeksekusi kode apa pun:
 * memvalidasi batas ukuran, path traversal, menghitung SHA-256, mengklasifikasi kompatibilitas,
 * serta mengekstrak `extensionDependencies` & `extensionPack`.
 */
export function inspectVsixBuffer(
  buf: Uint8Array,
  opts: { expectedSha256?: string; sourceKind?: "vsix-file" | "vsix-url"; sourceUrl?: string } = {}
): VsixInspectPreview {
  if (!buf || buf.byteLength === 0) throw new Error("Berkas .vsix kosong.");
  if (buf.byteLength > MAX_VSIX) throw new Error("Ekstensi terlalu besar.");

  const sha256Computed = createHash("sha256").update(buf).digest("hex");
  let checksumStatus: "verified" | "mismatch" | "unavailable" = "unavailable";
  if (opts.expectedSha256 !== undefined && opts.expectedSha256.trim() !== "") {
    const norm = opts.expectedSha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(norm)) throw new Error("Format SHA-256 tidak valid (harus 64 karakter hex).");
    checksumStatus = norm === sha256Computed ? "verified" : "mismatch";
  }

  let totalExtensionBytes = 0;
  let totalExtensionFiles = 0;
  let manifestTotal = 0;
  const files = unzipSync(buf, {
    filter: (f) => {
      if (!isSafeZipEntryName(f.name)) throw new Error("Paket memuat path yang tidak aman.");
      if (f.name.startsWith("extension/") && !f.name.endsWith("/")) {
        totalExtensionFiles++;
        if (totalExtensionFiles > MAX_CODE_FILES) throw new Error("Ekstensi memuat terlalu banyak berkas.");
        if (f.originalSize > MAX_VSIX || (totalExtensionBytes += f.originalSize) > MAX_CODE_BYTES) {
          throw new Error("Ekstensi terlalu besar (ukuran terkembang melebihi batas).");
        }
      }
      if (f.name === "extension/package.json" || f.name === "extension/package.nls.json") {
        if (f.originalSize > 5 * 1024 * 1024 || (manifestTotal += f.originalSize) > 8 * 1024 * 1024) {
          throw new Error("Manifest ekstensi terlalu besar.");
        }
        return true;
      }
      return false;
    },
  });

  const pkgRaw = files["extension/package.json"];
  if (!pkgRaw) throw new Error("Paket .vsix tidak valid (extension/package.json tidak ditemukan).");
  const pkg = JSON.parse(new TextDecoder().decode(pkgRaw)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const nls = readNlsFromMap(files);

  const publisher = typeof pkg.publisher === "string" ? pkg.publisher.trim() : "";
  const name = typeof pkg.name === "string" ? pkg.name.trim() : "";
  if (!validId(publisher) || !validId(name)) throw new Error("Paket .vsix tidak memiliki publisher/name yang valid.");
  const id = `${publisher}.${name}`;
  const version = typeof pkg.version === "string" && /^[\w.+-]+$/.test(pkg.version.trim()) ? pkg.version.trim() : "0.0.0";
  const displayName = String(resolveNlsValue(pkg.displayName, nls) || name);
  const description = String(resolveNlsValue(pkg.description, nls) || "");
  const hasCode = typeof pkg.main === "string" && !!pkg.main.trim();

  // Pemindaian statis ringan pada entry point jika kecil (<= 2 MiB) untuk akurasi host-supported vs host-partial.
  let entrySource: string | null = null;
  if (hasCode) {
    const mainNorm = path.posix.normalize(inPkg(String(pkg.main).trim()));
    const candidates = mainNorm.endsWith(".js") || mainNorm.endsWith(".cjs") || mainNorm.endsWith(".mjs") ? [mainNorm] : [mainNorm, `${mainNorm}.js`];
    if (candidates.every((c) => c.startsWith("extension/") && isSafeZipEntryName(c))) {
      try {
        const entryFiles = unzipSync(buf, {
          filter: boundedFilter((n) => candidates.includes(n), 2 * 1024 * 1024, 2 * 1024 * 1024),
        });
        const firstEntry = candidates.map((c) => entryFiles[c]).find(Boolean);
        if (firstEntry) entrySource = new TextDecoder().decode(firstEntry);
      } catch {
        /* entry besar atau non-UTF8: klasifikasi dari manifest saja */
      }
    }
  }

  const compat = classifyManifest(pkg, id, { entrySource });
  return {
    id,
    namespace: publisher,
    name,
    displayName,
    version,
    publisher,
    description,
    sha256Computed,
    checksumStatus,
    compat,
    extensionDependencies: parseExtIdList(pkg.extensionDependencies),
    extensionPack: parseExtIdList(pkg.extensionPack),
    hasCode,
    sourceKind: opts.sourceKind ?? "vsix-file",
    ...(opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {}),
    sizeBytes: buf.byteLength,
  };
}

async function loadVsixSourceBuffer(ctx: Ctx, source: VsixSource): Promise<{ buf: Uint8Array; sourceKind: "vsix-file" | "vsix-url"; sourceUrl?: string }> {
  if (source.kind === "file") {
    ensureCleanPath(source.path);
    const st = fs.statSync(source.path);
    if (!st.isFile()) throw new Error("Path bukan berkas .vsix yang valid.");
    if (st.size > MAX_VSIX) throw new Error("Ekstensi terlalu besar.");
    return { buf: new Uint8Array(fs.readFileSync(source.path)), sourceKind: "vsix-file" };
  }
  if (isExtOfflineMode(ctx)) {
    throw new Error("Mode offline ekstensi aktif. Nonaktifkan mode offline untuk mengunduh .vsix dari URL.");
  }
  assertAllowedVsixUrl(source.url);
  const buf = await downloadVsix(source.url);
  return { buf, sourceKind: "vsix-url", sourceUrl: source.url };
}

/** Pratinjau `.vsix` lokal atau URL HTTPS tanpa memasang atau menjalankan kode. */
export async function extInspectVsix(ctx: Ctx, source: VsixSource): Promise<VsixInspectPreview> {
  const { buf, sourceKind, sourceUrl } = await loadVsixSourceBuffer(ctx, source);
  return inspectVsixBuffer(buf, {
    expectedSha256: source.kind === "url" ? source.expectedSha256 : undefined,
    sourceKind,
    sourceUrl,
  });
}

export interface InstallVsixOpts {
  confirmUnverified?: boolean;
  expectedSha256?: string;
  installDependencies?: boolean;
  registryId?: string | null;
}

/** Pasang `.vsix` dari berkas lokal atau URL HTTPS dengan validasi SHA-256, SSRF, zip bomb, dan audit log. */
export async function extInstallFromVsix(ctx: Ctx, source: VsixSource, opts: InstallVsixOpts = {}): Promise<InstalledExt> {
  const { buf, sourceKind, sourceUrl } = await loadVsixSourceBuffer(ctx, source);
  const expected = opts.expectedSha256 ?? (source.kind === "url" ? source.expectedSha256 : undefined);
  const preview = inspectVsixBuffer(buf, { expectedSha256: expected, sourceKind, sourceUrl });

  if (preview.compat.proprietary) {
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "vsix.install",
      target: preview.id,
      decision: "denied",
      detail: "Blocked proprietary Microsoft extension",
    });
    throw new Error(`Ekstensi proprietary Microsoft (${preview.id}) dibatasi oleh Visual Studio Marketplace Terms of Use. ${preview.compat.alt ?? ""}`.trim());
  }

  if (preview.checksumStatus === "mismatch") {
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "vsix.install",
      target: preview.id,
      decision: "denied",
      detail: `SHA-256 mismatch (computed=${preview.sha256Computed.slice(0, 16)}...)`,
    });
    throw new Error("Checksum SHA-256 berkas .vsix tidak cocok, pemasangan dibatalkan.");
  }

  if (source.kind === "url" && preview.checksumStatus === "unavailable" && !opts.confirmUnverified) {
    throw new Error(
      `Checksum SHA-256 tidak tersedia untuk URL .vsix ini (SHA-256 terhitung: ${preview.sha256Computed}). Konfirmasi eksplisit diperlukan sebelum memasang.`
    );
  }
  if (source.kind === "file" && preview.checksumStatus === "unavailable" && opts.confirmUnverified === false) {
    throw new Error(
      `Checksum SHA-256 belum diverifikasi untuk berkas .vsix ini (SHA-256 terhitung: ${preview.sha256Computed}). Konfirmasi eksplisit diperlukan sebelum memasang.`
    );
  }

  const installed = await withInstallLock(ctx, preview.id, () =>
    atomicInstall(ctx, preview.id, (tmp) =>
      installBufferInto(tmp, buf, {
        namespace: preview.namespace,
        name: preview.name,
        fallbackVersion: preview.version,
        checksum: preview.checksumStatus === "verified" ? "verified" : "unavailable",
        sourceKind,
        sourceUrl,
        sha256: preview.sha256Computed,
      })
    )
  );

  recordSecurityAudit(ctx, {
    category: "extension",
    action: sourceKind === "vsix-url" ? "vsix.install.url" : "vsix.install.file",
    target: installed.id,
    decision: "allowed",
    detail: `v${installed.version} sha256=${preview.sha256Computed.slice(0, 16)} checksum=${installed.checksum}`,
  });

  if (opts.installDependencies) {
    await installMissingDependencies(ctx, preview.id, {
      extensionDependencies: preview.extensionDependencies,
      extensionPack: preview.extensionPack,
    }, opts.registryId);
  }

  return installed;
}

async function installMissingDependencies(
  ctx: Ctx,
  rootId: string,
  source: InstalledExt | { extensionDependencies?: string[]; extensionPack?: string[] },
  registryId?: string | null
): Promise<void> {
  let deps: string[] = [];
  let pack: string[] = [];
  if ("extensionDependencies" in source || "extensionPack" in source) {
    deps = source.extensionDependencies ?? [];
    pack = source.extensionPack ?? [];
  } else {
    try {
      const pkgPath = path.join(extRoot(ctx), rootId, "ext", "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
        deps = parseExtIdList(pkg.extensionDependencies);
        pack = parseExtIdList(pkg.extensionPack);
      }
    } catch {
      /* ignore */
    }
  }
  if (!deps.length && !pack.length) return;
  const dot = rootId.indexOf(".");
  const graph = await resolveExtensionGraph(
    ctx,
    {
      publisher: dot > 0 ? rootId.slice(0, dot) : undefined,
      name: dot > 0 ? rootId.slice(dot + 1) : rootId,
      extensionDependencies: deps,
      extensionPack: pack,
    },
    registryId
  );
  // Install topologically; installed code dependencies intentionally remain untrusted until user explicitly approves them.
  for (const node of graph.missing) {
    if (!node.available || isProprietaryMicrosoftExt(node.id)) continue;
    await extInstall(ctx, node.namespace, node.name, null, {
      registryId: node.registryId ?? registryId,
      installDependencies: false,
    });
  }
}

/**
 * Selesaikan graf `extensionDependencies` & `extensionPack` secara rekursif (cycle-safe, topologis).
 * Mengabaikan ekstensi built-in `vscode.*` dan tidak pernah mengubah status `trustedExts`.
 */
export async function resolveExtensionGraph(
  ctx: Ctx,
  pkg: { publisher?: string; name?: string; extensionDependencies?: unknown; extensionPack?: unknown },
  registryId?: string | null
): Promise<ExtensionGraphResult> {
  const installedSet = new Set(extList(ctx).map((e) => e.id.toLowerCase()));
  const rootId = pkg.publisher && pkg.name ? `${pkg.publisher}.${pkg.name}` : "<root>";
  const visited = new Set<string>([rootId.toLowerCase()]);
  const inStack = new Set<string>([rootId.toLowerCase()]);
  const missing: ExtensionGraphNode[] = [];
  const installed: string[] = [];
  const skippedBuiltins: string[] = [];
  const cycles: string[] = [];

  const offline = isExtOfflineMode(ctx);
  const regs = offline ? [] : resolveRegistries(ctx, registryId);

  const fetchDepMeta = async (ns: string, name: string): Promise<{ reg: ExtRegistryConfig; meta: Record<string, any>; manifestPkg: Record<string, any> | null } | null> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    for (let idx = 0; idx < regs.length; idx++) {
      const reg = regs[idx];
      try {
        const meta = (await getJson(`${reg.apiBaseUrl}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`, registryHeaders(ctx, reg), reg.name, reg.kind === "openvsx-selfhosted")) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        let manifestPkg: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
        const manifestUrl = typeof meta.files?.manifest === "string" ? meta.files.manifest : manifestOf(meta.files?.download);
        if (manifestUrl) {
          const text = await getText(
            manifestUrl,
            registryHeaders(ctx, reg),
            1_000_000,
            reg.kind === "openvsx-selfhosted" && isSameOriginUrl(manifestUrl, reg.apiBaseUrl)
          );
          if (text) {
            try {
              manifestPkg = JSON.parse(text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
            } catch {
              /* ignore corrupt manifest */
            }
          }
        }
        return { reg, meta, manifestPkg };
      } catch (err) {
        if (err instanceof HttpStatusError && err.status === 404 && reg.federateUpstream !== false && idx < regs.length - 1) {
          continue;
        }
        return null;
      }
    }
    return null;
  };

  const visitRefs = async (parentId: string, depIds: string[], packIds: string[]) => {
    const refs: { id: string; reason: "dependency" | "pack" }[] = [
      ...depIds.map((id) => ({ id, reason: "dependency" as const })),
      ...packIds.map((id) => ({ id, reason: "pack" as const })),
    ];
    for (const ref of refs) {
      if (missing.length >= MAX_GRAPH_NODES) return;
      const lower = ref.id.toLowerCase();
      if (lower.startsWith("vscode.")) {
        if (!skippedBuiltins.includes(ref.id)) skippedBuiltins.push(ref.id);
        continue;
      }
      if (inStack.has(lower)) {
        cycles.push(`${parentId} -> ${ref.id}`);
        continue;
      }
      if (visited.has(lower)) continue;
      visited.add(lower);
      if (installedSet.has(lower)) {
        installed.push(ref.id);
        continue;
      }
      const dot = ref.id.indexOf(".");
      const ns = ref.id.slice(0, dot);
      const name = ref.id.slice(dot + 1);
      inStack.add(lower);
      try {
        const hit = await fetchDepMeta(ns, name);
        if (hit?.manifestPkg) {
          await visitRefs(
            ref.id,
            parseExtIdList(hit.manifestPkg.extensionDependencies),
            parseExtIdList(hit.manifestPkg.extensionPack)
          );
        }
        missing.push({
          id: ref.id,
          namespace: ns,
          name,
          reason: ref.reason,
          requiredBy: parentId,
          installed: false,
          available: !!hit,
          ...(hit
            ? {
                registryId: hit.reg.id,
                version: typeof hit.meta.version === "string" ? hit.meta.version : undefined,
                displayName: typeof hit.meta.displayName === "string" ? hit.meta.displayName : name,
                hasCode: typeof hit.manifestPkg?.main === "string" && !!hit.manifestPkg.main,
              }
            : {}),
        });
      } finally {
        inStack.delete(lower);
      }
    }
  };

  await visitRefs(rootId, parseExtIdList(pkg.extensionDependencies), parseExtIdList(pkg.extensionPack));
  return { missing, installed, skippedBuiltins, cycles };
}

interface InstallMeta {
  namespace: string;
  name: string;
  fallbackVersion?: string;
  checksum: "verified" | "unavailable";
  sourceKind: ExtSourceKind;
  registryId?: string;
  sourceUrl?: string;
  sha256: string;
}

async function installFromRegistryInto(
  ctx: Ctx,
  dir: string,
  namespace: string,
  name: string,
  version?: string | null,
  registryId?: string | null
): Promise<InstalledExt> {
  if (version && !/^[\w.+-]+$/.test(version)) throw new Error("Versi tidak valid.");
  const regs = resolveRegistries(ctx, registryId);
  if (regs.length === 0) throw new Error("Tidak ada registry ekstensi yang aktif.");

  // Ekstensi yang dibangun per platform (Claude Code, Codex, …) punya vsix khusus OS/arsitektur ini;
  // kalau tidak ada, pakai paket universal.
  const target = `${process.platform}-${process.arch}`;
  const tail = version ? `/${encodeURIComponent(version)}` : "";
  let meta: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  let usedReg: ExtRegistryConfig | null = null;
  let lastErr: unknown = null;

  for (let idx = 0; idx < regs.length; idx++) {
    const reg = regs[idx];
    const base = `${reg.apiBaseUrl}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
    const headers = registryHeaders(ctx, reg);
    let regMeta: Record<string, any> | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      const platMeta = (await getJson(`${base}/${target}${tail}`, headers, reg.name, reg.kind === "openvsx-selfhosted")) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (platMeta.targetPlatform === target) regMeta = platMeta;
    } catch (e) {
      if (!(e instanceof HttpStatusError && e.status === 404)) throw e;
    }
    if (!regMeta) {
      try {
        regMeta = (await getJson(`${base}${tail}`, headers, reg.name, reg.kind === "openvsx-selfhosted")) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      } catch (e) {
        lastErr = e;
        if (e instanceof HttpStatusError && e.status === 404 && reg.federateUpstream !== false && idx < regs.length - 1) {
          continue;
        }
        throw e;
      }
    }
    meta = regMeta;
    usedReg = reg;
    break;
  }

  if (!meta || !usedReg) throw lastErr ?? new Error("Ekstensi tidak ditemukan di registry.");
  const url: string | undefined = meta.files?.download;
  if (!url) throw new Error("Berkas ekstensi tidak tersedia.");
  assertAllowedRegistryUrl(url);
  const regOrigin = new URL(usedReg.apiBaseUrl).origin;
  const dlOrigin = new URL(url).origin;
  const dlHeaders = dlOrigin === regOrigin ? registryHeaders(ctx, usedReg, { Accept: "*/*" }) : { Accept: "*/*" };
  let shaHeaders: Record<string, string> | undefined;
  let shaSameOrigin = false;
  if (typeof meta.files?.sha256 === "string") {
    try {
      if (new URL(meta.files.sha256).origin === regOrigin) {
        shaSameOrigin = true;
        shaHeaders = registryHeaders(ctx, usedReg, { Accept: "text/plain" });
      }
    } catch {
      /* expectedSha256 handles invalid sha256 URL cleanly */
    }
  }

  // Checksum diambil sebelum mengunduh (berkasnya kecil): kalau gagal, pemasangan batal tanpa membuang waktu mengunduh vsix.
  const expectSha = await expectedSha256(meta.files, SHA_TIMEOUT_MS, shaHeaders, usedReg.kind === "openvsx-selfhosted" && shaSameOrigin);
  if (!expectSha && usedReg.requireSha256) {
    throw new Error(`Registry "${usedReg.name}" mewajibkan verifikasi SHA-256, tetapi checksum tidak tersedia.`);
  }
  const buf = await downloadVsix(url, DOWNLOAD_TIMEOUT_MS, MAX_VSIX, {
    headers: dlHeaders,
    allowPrivateLan: usedReg.kind === "openvsx-selfhosted" && dlOrigin === regOrigin,
  });
  const computedSha = createHash("sha256").update(buf).digest("hex");
  if (expectSha && computedSha !== expectSha) throw new Error("Checksum ekstensi tidak cocok, pemasangan dibatalkan.");

  const installed = await installBufferInto(dir, buf, {
    namespace,
    name,
    fallbackVersion: meta.version,
    checksum: expectSha ? "verified" : "unavailable",
    sourceKind: "registry",
    registryId: usedReg.id,
    sha256: computedSha,
  });

  if (!expectSha) {
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "registry.install.unverified",
      target: installed.id,
      decision: "info",
      detail: `registry=${usedReg.id} v${installed.version} sha256=${computedSha.slice(0, 16)} (no registry checksum)`,
    });
  }

  return installed;
}

async function installBufferInto(dir: string, buf: Uint8Array, meta: InstallMeta): Promise<InstalledExt> {
  const { namespace, name } = meta;
  const files = unzipSync(buf, {
    filter: boundedFilter(
      (n) => {
        if (!isSafeZipEntryName(n)) throw new Error("Paket memuat path yang tidak aman.");
        return n === "extension/package.json" || DATA_EXT.test(n);
      },
      300 * 1024 * 1024,
      60 * 1024 * 1024
    ),
  });
  const pkgRaw = files["extension/package.json"];
  if (!pkgRaw) throw new Error("Paket ekstensi tidak valid.");
  const pkg = JSON.parse(new TextDecoder().decode(pkgRaw));
  const nls = readNlsFromMap(files);
  /** "%key%" → teks dari package.nls.json (bahasa Inggris bawaan). */
  const nl = (v: unknown): unknown => resolveNlsValue(v, nls);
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

  const themes = (c.themes ?? [])
    .filter((t: { path?: string }) => t.path && files[inPkg(t.path)])
    .map((t: { label?: string; uiTheme?: string; path: string; id?: string }) => ({ label: t.label || t.id || name, uiTheme: t.uiTheme || "vs-dark", path: t.path.replace(/^\.\//, "") }));
  // Tema ikon: salin gambar yang dirujuk iconDefinitions. Tema ikon berbasis font (fontCharacter)
  // belum didukung dan dilewati.
  const iconThemes: InstalledExt["iconThemes"] = [];
  const wantIcons = new Set<string>();
  for (const t of (c.iconThemes ?? []) as { id?: string; label?: string; path?: string }[]) {
    if (!t.path || !files[inPkg(t.path)]) continue;
    let json: { iconDefinitions?: Record<string, { iconPath?: string }> };
    try {
      const rawJson = new TextDecoder().decode(files[inPkg(t.path)]).replace(/^\uFEFF/, "");
      json = parseJsonc(rawJson) as { iconDefinitions?: Record<string, { iconPath?: string }> };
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
  const snippets = (c.snippets ?? [])
    .filter((s: { path?: string }) => s.path && files[inPkg(s.path)])
    .map((s: { language: string; path: string }) => ({ language: s.language, path: s.path.replace(/^\.\//, "") }));
  const grammars = (c.grammars ?? [])
    .filter((g: { path?: string; scopeName?: string }) => g.path && g.scopeName && files[inPkg(g.path)])
    .map((g: { language?: string; scopeName: string; path: string; embeddedLanguages?: Record<string, string>; injectTo?: string[] }) => ({
      language: g.language,
      scopeName: g.scopeName,
      path: g.path.replace(/^\.\//, ""),
      embeddedLanguages: g.embeddedLanguages,
      injectTo: Array.isArray(g.injectTo) ? g.injectTo : undefined,
    }));
  const languages = (c.languages ?? []).map((l: { id: string; aliases?: string[]; extensions?: string[]; filenames?: string[]; configuration?: string }) => ({
    id: l.id,
    aliases: l.aliases,
    extensions: l.extensions,
    filenames: l.filenames,
    configuration: typeof l.configuration === "string" && files[inPkg(l.configuration)] ? l.configuration.replace(/^\.\//, "") : undefined,
  }));
  // Ikon ekstensi (png/svg) disalin supaya tampil di daftar terpasang lewat alexelext://.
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
  const manifest: InstalledExt = {
    id,
    namespace,
    name,
    displayName: pkg.displayName || name,
    version: pkg.version || meta.fallbackVersion || "0.0.0",
    description: pkg.description || "",
    checksum: meta.checksum,
    sourceKind: meta.sourceKind,
    ...(meta.registryId ? { registryId: meta.registryId } : {}),
    ...(meta.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
    sha256: meta.sha256,
    themes,
    iconThemes,
    snippets,
    grammars,
    languages,
    installedAt: Date.now(),
    hasCode,
    icon,
    contributes: JSON.stringify(c).length < 300_000 ? c : pickStructuralContributes(c),
    publisher: pkg.publisher,
    activationEvents: pkg.activationEvents,
    commands: Array.isArray(c.commands) ? c.commands.filter((x: { command?: string; title?: unknown }) => x?.command && typeof x.title === "string") : undefined,
    keybindings: Array.isArray(c.keybindings) ? c.keybindings.filter((x: { command?: string; key?: string }) => x?.command && x?.key) : undefined,
  };
  fs.writeFileSync(path.join(dir, "alexel-manifest.json"), JSON.stringify(manifest, null, 2));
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
      return Object.fromEntries(
        Object.entries(j)
          .map(([k, v]) => [k, typeof v === "string" ? v : typeof (v as { message?: unknown })?.message === "string" ? (v as { message: string }).message : ""])
          .filter(([, v]) => v)
      );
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
      const primary = path.join(root, n, "alexel-manifest.json");
      const legacy = path.join(root, n, "nozel-manifest.json");
      const manifestPath = fs.existsSync(primary) ? primary : legacy;
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as InstalledExt;
      m.iconThemes ??= []; // manifest lama (sebelum dukungan tema ikon)
      m.sourceKind ??= "registry"; // kompatibilitas mundur manifest v4
      if (m.sourceKind === "registry") m.registryId ??= DEFAULT_EXT_REGISTRY_ID;
      out.push(m.hasCode || /%[^%]+%/.test(JSON.stringify([m.displayName, m.description, m.contributes])) ? localizedManifest(ctx, n, m, lang) : m);
    } catch {
      /* folder rusak */
    }
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function extRemove(ctx: Ctx, id: string) {
  if (!validId(id)) throw new Error("ID ekstensi tidak valid.");
  const root = extRoot(ctx);
  const target = path.join(root, id);
  if (fs.existsSync(target) && !isRealPathWithin(root, target, false)) throw new Error("Path ekstensi di luar folder ekstensi.");
  nlsCache.delete(id);
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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

/** Sajikan gambar ikon untuk protokol alexelext://icons/<id>/<path>. Hanya svg/png di folder ekstensi. */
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
