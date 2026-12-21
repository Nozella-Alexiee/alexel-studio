// Protokol alexelpreview:// untuk pratinjau HTML. Hanya berkas di dalam folder project jendela terkait
// yang dilayani; isi yang belum disimpan bisa ditimpa supaya pratinjau ikut ketikan.

import fs from "node:fs";
import path from "node:path";
import { isPathWithin, isSensitiveFilePath, resolveRealPath } from "./util";

interface PreviewScope {
  root: string | null;
  extraRoots: string[];
  overrides: Map<string, string>;
}

const scopes = new Map<number, PreviewScope>();

function scopeOf(winId: number, create = false): PreviewScope | undefined {
  let s = scopes.get(winId);
  if (!s && create) scopes.set(winId, (s = { root: null, extraRoots: [], overrides: new Map() }));
  return s;
}

export function setRoot(r: string | null, winId = 0, extraRoots: string[] = []) {
  if (!r) {
    scopes.delete(winId);
    return;
  }
  const s = scopeOf(winId, true)!;
  s.root = resolveRealPath(r);
  s.extraRoots = extraRoots.filter((x): x is string => typeof x === "string" && x.length > 0).map((x) => resolveRealPath(x));
  s.overrides.clear();
}

export function setExtraRoots(extraRoots: string[], winId = 0) {
  const s = scopeOf(winId);
  if (!s) return;
  s.extraRoots = extraRoots.filter((x): x is string => typeof x === "string" && x.length > 0).map((x) => resolveRealPath(x));
}

export function clearPreview(winId: number) {
  scopes.delete(winId);
}

export function setOverride(p: string, content: string | null, winId = 0) {
  const s = scopeOf(winId, content !== null);
  if (!s) return;
  const k = resolveRealPath(p);
  if (content === null) s.overrides.delete(k);
  else s.overrides.set(k, content);
}

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  wasm: "application/wasm",
  txt: "text/plain; charset=utf-8",
  pdf: "application/pdf",
  md: "text/plain; charset=utf-8",
};

export interface PreviewResponse {
  status: number;
  mime: string;
  body: Buffer | string;
}

const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;

export async function resolvePreview(urlPath: string, winId = 0, opts?: { pdfMode?: boolean }): Promise<PreviewResponse> {
  let p: string;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return { status: 400, mime: "text/plain", body: "URL tidak valid." };
  }
  if (p.includes("\0")) return { status: 400, mime: "text/plain", body: "Path tidak valid." };
  // Reject UNC prefixes (//host/share, \\host\share, /\\host\share) before any filesystem stat/realpath call.
  if (/^(?:\/\/|\\\\|\/\\\\)/.test(p)) return { status: 403, mime: "text/plain", body: "Path UNC ditolak." };
  if (process.platform === "win32") p = p.replace(/^\/([A-Za-z]:)/, "$1");
  const s = scopeOf(winId);
  if (!s?.root) return { status: 403, mime: "text/plain", body: "Belum ada project terbuka." };
  let canon = resolveRealPath(p);
  const allowedRoots = [s.root, ...s.extraRoots];
  if (!allowedRoots.some((root) => isPathWithin(canon, root, true))) return { status: 403, mime: "text/plain", body: "Di luar folder project." };

  let st = await fs.promises.stat(canon).catch(() => null);
  if (st?.isDirectory()) {
    canon = resolveRealPath(path.join(canon, "index.html"));
    if (!allowedRoots.some((root) => isPathWithin(canon, root, true))) return { status: 403, mime: "text/plain", body: "Di luar folder project." };
    st = await fs.promises.stat(canon).catch(() => null);
  }
  if (isSensitiveFilePath(canon) || canon.split(/[\\/]/).includes(".git")) {
    return { status: 403, mime: "text/plain", body: "Akses berkas sensitif ditolak." };
  }
  const ext = path.extname(canon).slice(1).toLowerCase();
  let mime = MIME[ext] ?? "application/octet-stream";
  const o = s.overrides.get(canon);
  if (o !== undefined) {
    if (ext === "pdf") mime = "application/octet-stream";
    return { status: 200, mime, body: o };
  }
  if (!st || !st.isFile()) return { status: 404, mime: "text/plain", body: "Tidak ditemukan." };
  if (st.size > MAX_PREVIEW_BYTES) return { status: 413, mime: "text/plain", body: "Berkas terlalu besar untuk pratinjau." };
  try {
    const body = await fs.promises.readFile(canon);
    if (ext === "pdf") {
      const isRealPdf = body.subarray(0, 5).equals(Buffer.from("%PDF-"));
      if (!opts?.pdfMode || !isRealPdf) mime = "application/octet-stream";
    }
    return { status: 200, mime, body };
  } catch {
    return { status: 404, mime: "text/plain", body: "Tidak ditemukan." };
  }
}
