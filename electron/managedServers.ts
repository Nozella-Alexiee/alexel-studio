// Server bahasa terkurasi & auto-install LSP populer.
// - MANAGED: paket VSIX ter-pin (versi + SHA-256) dari Open VSX, hanya berkas server yang diekstrak.
// - TOOL_SERVERS: LSP populer (Pyright, Ruff, gopls, rust-analyzer, Intelephense, CSS/HTML/JSON, Bash)
//   yang dapat dideteksi di sistem/userData, dipasang otomatis ke userData/servers/, dan dihapus bersih.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { unzipSync } from "fflate";
import { childEnv, findExecutable, isWithin, runCapture, type Ctx } from "./util";

export interface ManagedServer {
  id: string;
  name: string;
  /** Id bahasa (src/editor/languages.ts) yang dilayani. */
  langs: string[];
  vsix: { namespace: string; name: string; version: string; sha256: string };
  /** Awalan di dalam vsix yang diekstrak (relatif terhadap `extension/`). */
  extract: string[];
  /** Berkas utama server, relatif terhadap folder pemasangan. */
  entry: string;
  args: string[];
  /** `initializationOptions` untuk server ini, dihitung dari folder pemasangan. */
  init?: (dir: string) => unknown;
  /** Jawaban `workspace/configuration` per bagian (nama seksi → nilai). */
  settings?: Record<string, unknown>;
  /** Ekstensi Open VSX yang memakai server ini (untuk lencana di katalog). */
  extensionIds: string[];
}

export type ToolInstallMethod = "npm-bundle" | "npm" | "go" | "open-vsx-bin";

export interface ToolServer {
  id: string;
  name: string;
  langs: string[];
  method: ToolInstallMethod;
  /** Nama paket npm, path Go module (`...@latest`), atau `namespace/name` Open VSX. */
  pkg: string;
  /** Berkas entry relatif terhadap folder pemasangan (untuk paket Node). */
  entry: string;
  args: string[];
  /** Nama biner bila sudah terpasang di PATH pengguna. */
  systemBin?: string;
  /** Pola path di dalam VSIX (`extension/<...>`) untuk biner platform tertentu. */
  vsixPick?: (target: string) => string[];
  /** Path biner relatif terhadap folder pemasangan untuk metode native binary. */
  vsixBin?: (target: string) => string;
  /** Perintah manual bila pemasangan otomatis tidak tersedia / gagal. */
  manualInstall: string;
  settings?: Record<string, unknown>;
  extensionIds: string[];
}

const binExt = (target: string) => (target.startsWith("win32") ? ".exe" : "");

export const openVsxPlatform = (platform = process.platform, arch = process.arch): string =>
  `${platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux"}-${arch === "arm64" ? "arm64" : "x64"}`;

export const TOOL_SERVERS: ToolServer[] = [
  {
    id: "python",
    name: "Python (Pyright)",
    langs: ["py"],
    method: "npm-bundle",
    pkg: "pyright",
    entry: "package/langserver.index.js",
    args: ["--stdio"],
    systemBin: "pyright-langserver",
    manualInstall: "npm install -g pyright",
    extensionIds: ["ms-python.vscode-pylance", "ms-python.python"],
  },
  {
    id: "ruff",
    name: "Python (Ruff)",
    langs: ["py"],
    method: "open-vsx-bin",
    pkg: "charliermarsh/ruff",
    entry: "",
    args: ["server"],
    systemBin: "ruff",
    vsixPick: (t) => [`bundled/libs/bin/ruff${binExt(t)}`],
    vsixBin: (t) => `bundled/libs/bin/ruff${binExt(t)}`,
    manualInstall: process.platform === "darwin" ? "brew install ruff" : "pip install ruff",
    extensionIds: ["charliermarsh.ruff"],
  },
  {
    id: "php",
    name: "PHP (Intelephense)",
    langs: ["php"],
    method: "npm",
    pkg: "intelephense",
    entry: "node_modules/intelephense/lib/intelephense.js",
    args: ["--stdio"],
    systemBin: "intelephense",
    manualInstall: "npm install -g intelephense",
    extensionIds: ["bmewburn.vscode-intelephense-client"],
  },
  {
    id: "go",
    name: "Go (gopls)",
    langs: ["go"],
    method: "go",
    pkg: "golang.org/x/tools/gopls@latest",
    entry: "",
    args: [],
    systemBin: "gopls",
    vsixBin: (t) => `bin/gopls${binExt(t)}`,
    manualInstall: "go install golang.org/x/tools/gopls@latest",
    extensionIds: ["golang.go"],
  },
  {
    id: "rust",
    name: "Rust (rust-analyzer)",
    langs: ["rs"],
    method: "open-vsx-bin",
    pkg: "rust-lang/rust-analyzer",
    entry: "",
    args: [],
    systemBin: "rust-analyzer",
    vsixPick: (t) => [`server/rust-analyzer${binExt(t)}`],
    vsixBin: (t) => `server/rust-analyzer${binExt(t)}`,
    manualInstall: "rustup component add rust-analyzer",
    extensionIds: ["rust-lang.rust-analyzer"],
  },
  {
    id: "css",
    name: "CSS / SCSS / Less",
    langs: ["css"],
    method: "npm",
    pkg: "vscode-langservers-extracted",
    entry: "node_modules/vscode-langservers-extracted/bin/vscode-css-language-server",
    args: ["--stdio"],
    systemBin: "vscode-css-language-server",
    manualInstall: "npm install -g vscode-langservers-extracted",
    extensionIds: ["vscode.css-language-features"],
  },
  {
    id: "html",
    name: "HTML",
    langs: ["html"],
    method: "npm",
    pkg: "vscode-langservers-extracted",
    entry: "node_modules/vscode-langservers-extracted/bin/vscode-html-language-server",
    args: ["--stdio"],
    systemBin: "vscode-html-language-server",
    manualInstall: "npm install -g vscode-langservers-extracted",
    extensionIds: ["vscode.html-language-features"],
  },
  {
    id: "json",
    name: "JSON / JSONC",
    langs: ["json", "jsonc"],
    method: "npm",
    pkg: "vscode-langservers-extracted",
    entry: "node_modules/vscode-langservers-extracted/bin/vscode-json-language-server",
    args: ["--stdio"],
    systemBin: "vscode-json-language-server",
    manualInstall: "npm install -g vscode-langservers-extracted",
    extensionIds: ["vscode.json-language-features"],
  },
  {
    id: "bash",
    name: "Bash / Shell",
    langs: ["sh", "bash", "zsh"],
    method: "npm",
    pkg: "bash-language-server",
    entry: "node_modules/bash-language-server/out/cli.js",
    args: ["start"],
    systemBin: "bash-language-server",
    manualInstall: "npm install -g bash-language-server",
    extensionIds: ["mads-hartmann.bash-ide-vscode"],
  },
];

export const MANAGED: ManagedServer[] = [
  {
    id: "yaml",
    name: "YAML (Red Hat)",
    langs: ["yaml", "yml"],
    vsix: { namespace: "redhat", name: "vscode-yaml", version: "2.1.2026102108", sha256: "cbc517239dda7998fe0f0a41132970cc5f38c25ee5ebbe284c45db26c6a854d9" },
    // Server + dua chunk webpack-nya + l10n; extension.js (klien VS Code) sengaja tidak ikut.
    extract: ["dist/languageserver.js", "dist/397.js", "dist/vendors-node_modules_node-fetch_lib_index_mjs.js", "dist/l10n/"],
    entry: "dist/languageserver.js",
    args: ["--stdio"],
    // Server mencari terjemahan di ../../l10n (struktur vsix); di sini ada di dist/l10n.
    init: (dir) => ({ l10nPath: path.join(dir, "dist", "l10n") }),
    settings: { yaml: { validate: true, completion: true, hover: true, format: { enable: true }, schemas: {}, schemaStore: { enable: false } }, redhat: { telemetry: { enabled: false } } },
    extensionIds: ["redhat.vscode-yaml"],
  },
  {
    id: "prisma",
    name: "Prisma",
    langs: ["prisma"],
    vsix: { namespace: "Prisma", name: "prisma", version: "31.13.0", sha256: "6ab57f90c40280df753740fd78e2655f3f767fc1dd2cc5b536a764c43f742eb9" },
    extract: ["dist/language-server/"],
    entry: "dist/language-server/bin.js",
    args: ["--stdio"],
    settings: { prisma: { enableDiagnostics: true, enableCodeLens: false, scriptRunner: "npx" } },
    extensionIds: ["Prisma.prisma"],
  },
  {
    id: "dockerfile",
    name: "Dockerfile",
    langs: ["dockerfile"],
    vsix: { namespace: "docker", name: "docker", version: "0.18.0", sha256: "6b95e564bee313160f873d473830a0bf0dbd2537fb0cdc9404541661efb87660" },
    extract: ["dist/dockerfile-language-server-nodejs/"],
    entry: "dist/dockerfile-language-server-nodejs/lib/server.js",
    args: ["--stdio"],
    extensionIds: ["docker.docker", "ms-azuretools.vscode-docker"],
  },
];

const MAX_VSIX = 80 * 1024 * 1024;
const MAX_FILES = 5000;
const MAX_BYTES = 200 * 1024 * 1024;
const API = "https://open-vsx.org/api";
const NPM_API = "https://registry.npmjs.org";

const root = (ctx: Ctx) => path.join(ctx.userData, "servers");
export const managedById = (id: string) => MANAGED.find((s) => s.id === id);
export const toolById = (id: string) => TOOL_SERVERS.find((s) => s.id === id);
const dirOf = (ctx: Ctx, s: ManagedServer) => path.join(root(ctx), `${s.id}-${s.vsix.version}`);
const toolDirOf = (ctx: Ctx, t: ToolServer) => path.join(root(ctx), `tool-${t.id}`);

/** Folder pemasangan bila server VSIX terpasang dan lengkap (berkas utama ada), kalau tidak null. */
export function managedInstalled(ctx: Ctx, s: ManagedServer): { dir: string; entry: string } | null {
  const dir = dirOf(ctx, s);
  const entry = path.join(dir, s.entry);
  return fs.existsSync(path.join(dir, ".installed")) && fs.existsSync(entry) ? { dir, entry } : null;
}

export interface InstalledTool {
  dir: string;
  entry: string;
  version: string;
  runtime: "node" | "binary";
}

/** Folder pemasangan bila tool server terpasang di userData/servers/, kalau tidak null. */
export function toolInstalled(ctx: Ctx, t: ToolServer): InstalledTool | null {
  const dir = toolDirOf(ctx, t);
  const marker = path.join(dir, ".installed");
  if (!fs.existsSync(marker)) return null;
  try {
    const info = JSON.parse(fs.readFileSync(marker, "utf8")) as { version?: string; entry?: string; runtime?: "node" | "binary" };
    if (typeof info.entry !== "string" || !info.entry) return null;
    const entry = path.resolve(dir, info.entry);
    if (!isWithin(dir, entry) || !fs.existsSync(entry)) return null;
    return { dir, entry, version: String(info.version ?? "local"), runtime: info.runtime === "binary" ? "binary" : "node" };
  } catch {
    return null;
  }
}

export interface DetectedServer {
  id: string;
  installed: boolean;
  source: "managed" | "system" | null;
  version: string | null;
  entry: string | null;
  runtime: "node" | "binary" | null;
}

/** Deteksi status satu server bahasa (managed VSIX, auto-installed tool, atau biner PATH sistem). */
export function detectManagedServer(ctx: Ctx, id: string): DetectedServer | null {
  const m = managedById(id);
  if (m) {
    const inst = managedInstalled(ctx, m);
    return { id, installed: !!inst, source: inst ? "managed" : null, version: inst ? m.vsix.version : null, entry: inst?.entry ?? null, runtime: inst ? "node" : null };
  }
  const t = toolById(id);
  if (!t) return null;
  const inst = toolInstalled(ctx, t);
  if (inst) return { id, installed: true, source: "managed", version: inst.version, entry: inst.entry, runtime: inst.runtime };
  const sys = t.systemBin ? findExecutable(t.systemBin) : null;
  return { id, installed: !!sys, source: sys ? "system" : null, version: sys ? "system" : null, entry: sys, runtime: sys ? "binary" : null };
}

/** Ekstrak hanya awalan yang diizinkan; path di luar folder tujuan ditolak. Mengembalikan jumlah berkas. */
export function extractServer(buf: Uint8Array, dir: string, prefixes: string[]): number {
  const want = prefixes.map((p) => `extension/${p}`);
  let filterFiles = 0;
  let filterBytes = 0;
  const files = unzipSync(buf, {
    filter: (f) => {
      if (f.name.endsWith("/") || !want.some((p) => f.name.startsWith(p))) return false;
      if (++filterFiles > MAX_FILES || f.originalSize > MAX_BYTES || (filterBytes += f.originalSize) > MAX_BYTES) {
        throw new Error("Paket server terlalu besar.");
      }
      return true;
    },
  });
  const names = Object.keys(files);
  if (!names.length) throw new Error("Paket tidak berisi berkas server.");
  if (names.length > MAX_FILES) throw new Error("Paket server terlalu besar.");
  let total = 0;
  for (const name of names) {
    const rel = path.posix.normalize(name.slice("extension/".length));
    const out = path.join(dir, ...rel.split("/"));
    if (rel.startsWith("..") || path.isAbsolute(rel) || !out.startsWith(dir + path.sep)) throw new Error("Paket memuat path yang tidak aman.");
    if ((total += files[name].length) > MAX_BYTES) throw new Error("Paket server terlalu besar.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, files[name]);
  }
  return names.length;
}

function safeTarEntryName(n: string): boolean {
  if (!n || /^[\\/]/.test(n) || n.includes(":") || n.includes("\0")) return false;
  return !n.split(/[\\/]/).some((seg) => seg === "..");
}

/** Ekstrak arsip .tar (sudah di-gunzip) dengan filter path aman. */
export function extractServerTar(buf: Buffer, dest: string): number {
  let p = 0;
  let n = 0;
  let total = 0;
  let longName: string | null = null;
  while (p + 512 <= buf.length) {
    const h = buf.subarray(p, p + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 136).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0 || p + 512 + size > buf.length) {
      throw new Error("Entri arsip tar tidak valid.");
    }
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(345, 500);
    let name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const body = buf.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x" || type === "g") {
      const m = /\d+ path=([^\n]+)\n/.exec(body.toString("utf8"));
      if (m) longName = m[1];
      continue;
    }
    if (type !== "0" && type !== "\0") continue;
    name = name.replace(/^\.\//, "");
    if (!safeTarEntryName(name)) throw new Error("Paket memuat path yang tidak aman.");
    if (++n > MAX_FILES || (total += body.length) > MAX_BYTES) throw new Error("Paket server terlalu besar.");
    const out = path.join(dest, name);
    if (!isWithin(dest, out)) throw new Error("Paket memuat path yang tidak aman.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, body);
  }
  return n;
}

async function installTool(ctx: Ctx, t: ToolServer): Promise<{ version: string }> {
  const existing = toolInstalled(ctx, t);
  if (existing) return { version: existing.version };

  fs.mkdirSync(root(ctx), { recursive: true });
  const final = toolDirOf(ctx, t);
  const tmp = path.join(root(ctx), `.tmp-tool-${t.id}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });

  try {
    let version = "latest";
    let entryRel = t.entry;
    let runtime: "node" | "binary" = "node";

    if (t.method === "npm-bundle") {
      const metaRes = await fetch(`${NPM_API}/${t.pkg.replace("/", "%2F")}/latest`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!metaRes.ok) throw new Error(`Registry npm menjawab ${metaRes.status}.`);
      const meta = (await metaRes.json()) as { version: string; dist?: { tarball?: string; integrity?: string } };
      const tarball = meta.dist?.tarball;
      if (!tarball?.startsWith("https://registry.npmjs.org/")) throw new Error("Alamat unduhan npm tidak dikenal.");
      const integrity = /^sha512-(.+)$/.exec(meta.dist?.integrity ?? "")?.[1];
      if (!integrity) throw new Error("Checksum paket npm tidak tersedia; pemasangan dibatalkan.");
      const res = await fetch(tarball, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Gagal mengunduh paket (${res.status}).`);
      const tgz = Buffer.from(await res.arrayBuffer());
      if (tgz.length > MAX_VSIX) throw new Error("Paket server terlalu besar.");
      if (createHash("sha512").update(tgz).digest("base64") !== integrity) throw new Error("Checksum paket server tidak cocok; dibatalkan.");
      const count = extractServerTar(zlib.gunzipSync(tgz), tmp);
      if (!count || !fs.existsSync(path.join(tmp, entryRel))) throw new Error("Berkas utama server tidak ditemukan di paket.");
      version = String(meta.version || "latest");
    } else if (t.method === "open-vsx-bin") {
      const target = openVsxPlatform();
      const metaRes = await fetch(`${API}/${t.pkg}/${target}/latest`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (metaRes.status === 404) throw new Error(`Paket ${t.name} untuk ${target} belum tersedia di Open VSX. Pasang manual: ${t.manualInstall}`);
      if (!metaRes.ok) throw new Error(`Open VSX menjawab ${metaRes.status}.`);
      const meta = (await metaRes.json()) as { version?: string; files?: { download?: string; sha256?: string } };
      const url = meta.files?.download;
      if (!url?.startsWith("https://open-vsx.org/")) throw new Error("Alamat unduhan tidak dikenal.");
      let expected: string | null = null;
      if (meta.files?.sha256) {
        const h = await fetch(meta.files.sha256, { signal: AbortSignal.timeout(20_000) });
        if (h.ok) expected = (await h.text()).trim().split(/\s+/)[0].toLowerCase();
      }
      if (!expected || !/^[0-9a-f]{64}$/.test(expected)) throw new Error("Checksum paket server tidak tersedia; dibatalkan.");
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Gagal mengunduh server (${res.status}).`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > MAX_VSIX) throw new Error("Paket server terlalu besar.");
      if (createHash("sha256").update(buf).digest("hex") !== expected) throw new Error("Checksum paket server tidak cocok; dibatalkan.");
      const picks = t.vsixPick?.(target) ?? [];
      extractServer(buf, tmp, picks);
      entryRel = t.vsixBin?.(target) ?? "";
      const binPath = path.join(tmp, entryRel);
      if (!entryRel || !fs.existsSync(binPath)) throw new Error("Biner server tidak ditemukan di paket.");
      fs.chmodSync(binPath, 0o755);
      runtime = "binary";
      version = String(meta.version || "latest");
    } else if (t.method === "npm") {
      const npm = findExecutable("npm");
      if (!npm) throw new Error(`npm tidak ditemukan. Pasang Node.js atau jalankan manual: ${t.manualInstall}`);
      const r = await runCapture(npm, ["install", "--prefix", tmp, "--no-audit", "--no-fund", "--ignore-scripts", "--no-save", t.pkg], { timeoutMs: 180_000 });
      if (!r.success) throw new Error(`Gagal memasang ${t.pkg}: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
      if (!fs.existsSync(path.join(tmp, entryRel))) throw new Error("Berkas utama server tidak ditemukan setelah pemasangan npm.");
      try {
        const pkgJson = JSON.parse(fs.readFileSync(path.join(tmp, "node_modules", t.pkg, "package.json"), "utf8")) as { version?: string };
        if (pkgJson.version) version = pkgJson.version;
      } catch {
        /* pakai "latest" */
      }
    } else if (t.method === "go") {
      const go = findExecutable("go");
      if (!go) throw new Error(`Go tidak ditemukan di PATH. Pasang Go lalu jalankan: ${t.manualInstall}`);
      const gobin = path.join(tmp, "bin");
      fs.mkdirSync(gobin, { recursive: true });
      const r = await runCapture(go, ["install", t.pkg], { env: { ...childEnv(), GOBIN: gobin }, timeoutMs: 180_000 });
      if (!r.success) throw new Error(`Gagal memasang ${t.pkg}: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
      entryRel = t.vsixBin?.(openVsxPlatform()) ?? `bin/${t.systemBin ?? t.id}`;
      const binPath = path.join(tmp, entryRel);
      if (!fs.existsSync(binPath)) throw new Error("Biner gopls tidak ditemukan setelah go install.");
      fs.chmodSync(binPath, 0o755);
      runtime = "binary";
      version = "latest";
    }

    fs.writeFileSync(path.join(tmp, ".installed"), JSON.stringify({ version, entry: entryRel, runtime, at: Date.now() }));
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(tmp, final);
    return { version };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

export async function managedInstall(ctx: Ctx, id: string): Promise<{ version: string }> {
  const t = toolById(id);
  if (t) return installTool(ctx, t);

  const s = managedById(id);
  if (!s) throw new Error("Server bahasa tidak dikenal.");
  const final = dirOf(ctx, s);
  if (managedInstalled(ctx, s)) return { version: s.vsix.version };
  const { namespace, name, version, sha256 } = s.vsix;
  const metaRes = await fetch(`${API}/${namespace}/${name}/${version}`, { signal: AbortSignal.timeout(20_000) });
  if (!metaRes.ok) throw new Error(`Open VSX menjawab ${metaRes.status}.`);
  const meta = (await metaRes.json()) as { files?: { download?: string } };
  const url = meta.files?.download;
  if (!url?.startsWith("https://open-vsx.org/")) throw new Error("Paket server tidak tersedia.");
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`Gagal mengunduh server (${r.status}).`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_VSIX) throw new Error("Paket server terlalu besar.");
  // Pin: hanya biner persis yang sudah ditinjau yang dijalankan.
  if (createHash("sha256").update(buf).digest("hex") !== sha256) throw new Error("Checksum paket server tidak cocok dengan yang di-pin; dibatalkan.");
  fs.mkdirSync(root(ctx), { recursive: true });
  const tmp = path.join(root(ctx), `.tmp-${s.id}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    extractServer(buf, tmp, s.extract);
    if (!fs.existsSync(path.join(tmp, s.entry))) throw new Error("Berkas utama server tidak ditemukan di paket.");
    fs.writeFileSync(path.join(tmp, ".installed"), JSON.stringify({ version, sha256, at: Date.now() }));
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(tmp, final);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return { version };
}

export function managedRemove(ctx: Ctx, id: string) {
  const s = managedById(id);
  const t = toolById(id);
  if (!s && !t) throw new Error("Server bahasa tidak dikenal.");
  // Semua versi server ini (termasuk sisa pemasangan lama).
  let names: string[];
  try {
    names = fs.readdirSync(root(ctx));
  } catch {
    return;
  }
  for (const n of names) {
    if (n === id || n.startsWith(`${id}-`) || n.startsWith(`.tmp-${id}-`) || n === `tool-${id}` || n.startsWith(`.tmp-tool-${id}-`)) {
      fs.rmSync(path.join(root(ctx), n), { recursive: true, force: true });
    }
  }
}
