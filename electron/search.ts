// Pencarian seluruh project (menghormati .gitignore), Quick Open, replace, TODO, ringkasan project.

import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import ignore, { type Ignore } from "ignore";
import { snapshot } from "./history";
import { writeAtomic } from "./fsOps";
import { HEAVY_DIRS, isAppPackaged, killTree, type Ctx } from "./util";

const MAX_FILES = 60_000;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MATCHES = 3000;

interface Rules {
  base: string;
  ig: Ignore;
}

function loadIgnore(dir: string): Rules | null {
  const rules: string[] = [];
  for (const name of [".gitignore", ".ignore"]) {
    try {
      rules.push(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      /* tidak ada */
    }
  }
  if (dir.endsWith(path.sep + ".git") || !rules.length) return null;
  return { base: dir, ig: ignore().add(rules.join("\n")) };
}

function ignored(stack: Rules[], abs: string, isDir: boolean): boolean {
  for (const r of stack) {
    let rel = path.relative(r.base, abs).split(path.sep).join("/");
    if (!rel || rel.startsWith("..")) continue;
    if (isDir) rel += "/";
    if (r.ig.ignores(rel)) return true;
  }
  return false;
}

/** Semua berkas (path absolut) di project, maksimal 60 ribu. */
export async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const visit = async (dir: string, stack: Rules[]) => {
    if (out.length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const own = loadIgnore(dir);
    const s = own ? [...stack, own] : stack;
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name === ".DS_Store" || e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (HEAVY_DIRS.has(e.name) || ignored(s, abs, true)) continue;
        await visit(abs, s);
      } else if (e.isFile()) {
        if (!ignored(s, abs, false)) out.push(abs);
      }
    }
  };
  await visit(root, []);
  return out;
}

async function readTextSmall(p: string): Promise<string | null> {
  try {
    const st = await fsp.stat(p);
    if (st.size > MAX_SEARCH_FILE_BYTES) return null;
    const buf = await fsp.readFile(p);
    if (buf.subarray(0, 4096).includes(0)) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

const rel = (root: string, p: string) => path.relative(root, p).split(path.sep).join("/");

export async function listProjectFiles(root: string): Promise<string[]> {
  return (await walkFiles(root)).map((p) => rel(root, p));
}

export function buildRegex(query: string, isRegex: boolean, caseSensitive: boolean, wholeWord: boolean): RegExp {
  let pat = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (wholeWord) pat = `(?<!\\w)(?:${pat})(?!\\w)`;
  try {
    return new RegExp(pat, caseSensitive ? "gm" : "gim");
  } catch (e) {
    throw new Error(`Regex tidak valid: ${(e as Error).message}`, { cause: e });
  }
}

export interface SearchMatch {
  path: string;
  rel: string;
  line: number;
  col: number;
  len: number;
  text: string;
}

export interface SearchOptions {
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  include?: string | null;
  /** Override untuk pengujian/diagnostik; bawaan otomatis memakai biner `rg` jika tersedia. */
  useRipgrep?: boolean;
}

/** Pisahkan daftar pola glob dipisah koma tanpa memecah di dalam kurung kurawal `{a,b}`. */
export function splitGlobPatterns(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let braces = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "{") braces++;
    else if (ch === "}" && braces > 0) braces--;
    else if (ch === "," && braces === 0) {
      const t = cur.trim();
      if (t) out.push(t);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const t = cur.trim();
  if (t) out.push(t);
  return out;
}

/** Parse filter include/exclude (`*.tsx, !dist/**, .ts, src/`). */
export function parseSearchGlobs(include?: string | null): { includes: string[]; excludes: string[] } {
  const includes: string[] = [];
  const excludes: string[] = [];
  if (!include) return { includes, excludes };
  for (const tok of splitGlobPatterns(include)) {
    const isExclude = tok.startsWith("!");
    const pat = (isExclude ? tok.slice(1) : tok).trim().replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
    if (!pat) continue;
    const hasGlob = /[*?[{]/.test(pat);
    if (pat.endsWith("/")) {
      const norm = pat.slice(0, -1).includes("/") ? `${pat}**` : `**/${pat}**`;
      (isExclude ? excludes : includes).push(norm);
    } else if (pat.startsWith(".") && !hasGlob && !pat.includes("/")) {
      (isExclude ? excludes : includes).push(`*${pat}`);
    } else if (!hasGlob && !pat.includes("/")) {
      if (isExclude) {
        excludes.push(pat, `**/${pat}/**`);
      } else {
        includes.push(`*${pat}*`, `**/*${pat}*/**`);
      }
    } else {
      (isExclude ? excludes : includes).push(pat);
    }
  }
  return { includes, excludes };
}

function globToRegExp(glob: string): RegExp {
  let re = "";
  let i = 0;
  let braces = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
          continue;
        }
        re += ".*";
        i += 2;
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      braces++;
      re += "(?:";
    } else if (c === "}" && braces > 0) {
      braces--;
      re += ")";
    } else if (c === "," && braces > 0) re += "|";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        let body = glob.slice(i + 1, end);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        re += `[${body.replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else if (c === "\\") {
      re += "\\\\";
    } else re += c.replace(/[.+^$()|\\]/g, "\\$&");
    i++;
  }
  re += ")".repeat(braces);
  try {
    return new RegExp(`^${re}$`);
  } catch {
    return /(?!)/;
  }
}

const globCache = new Map<string, RegExp>();
function globMatch(glob: string, relPath: string): boolean {
  let re = globCache.get(glob);
  if (!re) {
    re = globToRegExp(glob.includes("/") ? glob : `**/${glob}`);
    globCache.set(glob, re);
    if (globCache.size > 300) globCache.delete(globCache.keys().next().value as string);
  }
  return re.test(relPath.replace(/\\/g, "/"));
}

export function matchSearchGlob(relPath: string, parsed: { includes: string[]; excludes: string[] }): boolean {
  if (parsed.includes.length && !parsed.includes.some((g) => globMatch(g, relPath))) return false;
  if (parsed.excludes.length && parsed.excludes.some((g) => globMatch(g, relPath))) return false;
  return true;
}

/** Lokasi biner `rg` bawaan (`vendor/ripgrep` saat dev/test, `resources/ripgrep` saat terpaket). */
export function findRipgrep(): string | null {
  if (!isAppPackaged() && process.env.ALEXEL_RIPGREP && fs.existsSync(process.env.ALEXEL_RIPGREP)) return process.env.ALEXEL_RIPGREP;
  const osName = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
  const exe = process.platform === "win32" ? "rg.exe" : "rg";
  const relPath = path.join("vendor", "ripgrep", `${osName}-${process.arch}`, exe);
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "ripgrep", exe) : "",
    path.resolve(__dirname, "..", relPath),
    path.resolve(__dirname, "..", "..", relPath),
    path.resolve(process.cwd(), relPath),
  ];
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* lanjut */
    }
  }
  return null;
}

// Pencocokan & penggantian dijalankan di konteks vm dengan batas waktu dan pemecah baris identik
// (menangani ^/$, CRLF \r\n, dan empty-string match secara konsisten antara scan & replace).
const scanCtx = vm.createContext({});
vm.runInContext(
  `function __splitLines(text) {
    var lines = [];
    var pos = 0;
    while (pos < text.length) {
      var nl = text.indexOf("\\n", pos);
      if (nl < 0) {
        lines.push({ text: text.slice(pos), eol: "" });
        break;
      }
      var hasCr = nl > pos && text.charCodeAt(nl - 1) === 13;
      lines.push({ text: text.slice(pos, hasCr ? nl - 1 : nl), eol: hasCr ? "\\r\\n" : "\\n" });
      pos = nl + 1;
    }
    return lines;
  }
  function __expandRepl(m, line, repl) {
    var out = "";
    for (var i = 0; i < repl.length; i++) {
      if (repl.charCodeAt(i) !== 36 || i + 1 >= repl.length) {
        out += repl[i];
        continue;
      }
      var next = repl[i + 1];
      if (next === "$") { out += "$"; i++; continue; }
      if (next === "&") { out += m[0]; i++; continue; }
      if (next === "\`") { out += line.slice(0, m.index); i++; continue; }
      if (next === "'") { out += line.slice(m.index + m[0].length); i++; continue; }
      if (next === "<") {
        var gt = repl.indexOf(">", i + 2);
        if (gt > i + 2) {
          var name = repl.slice(i + 2, gt);
          out += m.groups && Object.prototype.hasOwnProperty.call(m.groups, name) ? (m.groups[name] || "") : repl.slice(i, gt + 1);
          i = gt;
          continue;
        }
      }
      if (next >= "0" && next <= "9") {
        var d2 = i + 2 < repl.length && repl[i + 2] >= "0" && repl[i + 2] <= "9" ? repl[i + 2] : "";
        if (d2) {
          var n2 = Number(next + d2);
          if (n2 >= 1 && n2 < m.length) { out += m[n2] || ""; i += 2; continue; }
        }
        var n1 = Number(next);
        if (n1 >= 1 && n1 < m.length) { out += m[n1] || ""; i++; continue; }
      }
      out += "$";
    }
    return out;
  }
  function __scan(a) {
    var re = new RegExp(a.source, a.flags);
    var out = [];
    for (var f = 0; f < a.files.length; f++) {
      var lines = __splitLines(a.files[f]);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].text;
        re.lastIndex = 0;
        var m;
        while ((m = re.exec(line))) {
          out.push([f, i, m.index, m[0].length]);
          if (out.length >= a.max) return out;
          if (m[0].length === 0 || re.lastIndex <= m.index) {
            re.lastIndex = m.index + 1;
            if (re.lastIndex > line.length) break;
          }
        }
      }
    }
    return out;
  }
  function __replace(a) {
    var re = new RegExp(a.source, a.flags);
    var lines = __splitLines(a.text);
    var n = 0;
    var parts = a.countOnly ? null : [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].text;
      var eol = lines[i].eol;
      re.lastIndex = 0;
      var pos = 0;
      var lineOut = "";
      var m;
      while ((m = re.exec(line))) {
        n++;
        if (parts) {
          lineOut += line.slice(pos, m.index) + (a.literal ? a.replacement : __expandRepl(m, line, a.replacement));
          pos = m.index + m[0].length;
        }
        if (m[0].length === 0 || re.lastIndex <= m.index) {
          re.lastIndex = m.index + 1;
          if (re.lastIndex > line.length) break;
        }
      }
      if (parts) parts.push(lineOut + line.slice(pos) + eol);
    }
    if (!n || a.countOnly) return [n, null];
    return [n, parts.join("")];
  }`,
  scanCtx
);
const SCAN_BATCH_BYTES = 1024 * 1024;
const SCAN_TIMEOUT_MS = 4000;
const RG_TIMEOUT_MS = 30_000;

function scanBatch(files: string[], re: RegExp, max: number): [number, number, number, number][] {
  scanCtx.__args = { files, source: re.source, flags: re.flags, max };
  try {
    return vm.runInContext("__scan(__args)", scanCtx, { timeout: SCAN_TIMEOUT_MS }) as [number, number, number, number][];
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new Error("Pencarian dihentikan: regex terlalu lambat untuk berkas ini. Sederhanakan polanya.", { cause: e });
    throw e;
  } finally {
    scanCtx.__args = null;
  }
}

async function searchProjectNode(root: string, re: RegExp, globs: { includes: string[]; excludes: string[] }) {
  const matches: SearchMatch[] = [];
  let filesSearched = 0;
  let batch: { path: string; rel: string; text: string }[] = [];
  let batchBytes = 0;
  const flush = () => {
    if (!batch.length) return false;
    const hits = scanBatch(batch.map((b) => b.text), re, MAX_MATCHES - matches.length);
    const split = new Map<number, string[]>();
    for (const [f, i, col, len] of hits) {
      const b = batch[f];
      if (!split.has(f)) split.set(f, b.text.split("\n"));
      const line = (split.get(f)![i] ?? "").replace(/\r$/, "");
      const start = col + len <= 220 ? 0 : Math.max(0, col - 60);
      matches.push({ path: b.path, rel: b.rel, line: i + 1, col: col + 1, len, text: line.length > 240 ? line.slice(start, start + 240) : line });
    }
    batch = [];
    batchBytes = 0;
    return matches.length >= MAX_MATCHES;
  };
  for (const p of await walkFiles(root)) {
    const r = rel(root, p);
    if (!matchSearchGlob(r, globs)) continue;
    const text = await readTextSmall(p);
    if (text === null) continue;
    filesSearched++;
    batch.push({ path: p, rel: r, text });
    batchBytes += text.length;
    if (batchBytes >= SCAN_BATCH_BYTES && flush()) return { matches, files_searched: filesSearched, truncated: true };
  }
  if (flush()) return { matches, files_searched: filesSearched, truncated: true };
  return { matches, files_searched: filesSearched, truncated: false };
}

interface RgJsonMatch {
  type: "match";
  data: {
    path?: { text?: string; bytes?: string };
    lines?: { text?: string; bytes?: string };
    line_number?: number;
    submatches?: { start: number; end: number }[];
  };
}
interface RgJsonSummary {
  type: "summary";
  data?: { stats?: { searches?: number } };
}

function searchProjectRipgrep(
  rgBin: string,
  root: string,
  query: string,
  o: SearchOptions,
  globs: { includes: string[]; excludes: string[] }
): Promise<{ matches: SearchMatch[]; files_searched: number; truncated: boolean; fallback?: boolean }> {
  return new Promise((resolve) => {
    const args = [
      "--json",
      "--crlf",
      "--hidden",
      "--no-follow",
      "--no-config",
      "--no-require-git",
      "--max-filesize",
      String(MAX_SEARCH_FILE_BYTES),
      o.caseSensitive ? "--case-sensitive" : "--ignore-case",
    ];
    if (o.wholeWord) args.push("--word-regexp");
    if (!o.isRegex) args.push("--fixed-strings");
    else args.push("--engine=auto");

    // Urutan ripgrep: include dulu, lalu exclude agar pengecualian selalu menang.
    for (const g of globs.includes) args.push("-g", g);
    for (const g of globs.excludes) args.push("-g", `!${g}`);
    const hasSegment = (g: string, d: string) => g.split(/[\\/{},]/).includes(d);
    for (const d of HEAVY_DIRS) {
      if (d === ".git" || !globs.includes.some((g) => hasSegment(g, d))) args.push("-g", `!${d}/`);
    }
    args.push("-e", query, "--", ".");

    let child;
    try {
      child = spawn(rgBin, args, { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return resolve({ matches: [], files_searched: 0, truncated: false, fallback: true });
    }

    const matches: SearchMatch[] = [];
    const seenFiles = new Set<string>();
    let filesSearched = 0;
    let truncated = false;
    let tail = "";
    let settled = false;

    const finish = (code: number | null, errored = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (errored || (!truncated && code !== 0 && code !== 1 && matches.length === 0)) {
        return resolve({ matches: [], files_searched: 0, truncated: false, fallback: true });
      }
      resolve({ matches, files_searched: filesSearched || seenFiles.size, truncated });
    };

    const timer = setTimeout(() => {
      truncated = true;
      killTree(child, "SIGKILL");
      finish(null);
    }, RG_TIMEOUT_MS);

    const handleLine = (rawJsonLine: string) => {
      if (!rawJsonLine) return;
      let msg: RgJsonMatch | RgJsonSummary | { type: string };
      try {
        msg = JSON.parse(rawJsonLine) as RgJsonMatch | RgJsonSummary | { type: string };
      } catch {
        return;
      }
      if (msg.type === "summary") {
        const s = (msg as RgJsonSummary).data?.stats?.searches;
        if (typeof s === "number") filesSearched = s;
        return;
      }
      if (msg.type !== "match" || truncated) return;
      const d = (msg as RgJsonMatch).data;
      const relRaw = d.path?.text ?? (d.path?.bytes ? Buffer.from(d.path.bytes, "base64").toString("utf8") : "");
      if (!relRaw) return;
      const relPath = relRaw.replace(/^\.[\\/]/, "").replace(/\\/g, "/");
      seenFiles.add(relPath);
      const absPath = path.join(root, relPath);
      const lineNum = d.line_number ?? 1;
      const rawText =
        typeof d.lines?.text === "string"
          ? d.lines.text.replace(/\r?\n$/, "")
          : d.lines?.bytes
            ? Buffer.from(d.lines.bytes, "base64").toString("utf8").replace(/\r?\n$/, "")
            : null;
      if (rawText === null) return;
      const rawBuf = Buffer.from(rawText, "utf8");
      const subs = d.submatches
        ? d.submatches.length
          ? d.submatches
          : [{ start: rawBuf.length, end: rawBuf.length }]
        : [{ start: 0, end: 0 }];
      for (const sub of subs) {
        const bStart = Math.min(Math.max(0, sub.start), rawBuf.length);
        const bEnd = Math.min(Math.max(bStart, sub.end), rawBuf.length);
        const col0 = rawBuf.subarray(0, bStart).toString("utf8").length;
        const end0 = rawBuf.subarray(0, bEnd).toString("utf8").length;
        const len = Math.max(0, end0 - col0);
        const snipStart = col0 + len <= 220 ? 0 : Math.max(0, col0 - 60);
        const text = rawText.length > 240 ? rawText.slice(snipStart, snipStart + 240) : rawText;
        matches.push({ path: absPath, rel: relPath, line: lineNum, col: col0 + 1, len, text });
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          killTree(child, "SIGTERM");
          return;
        }
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      tail += chunk;
      let idx: number;
      while ((idx = tail.indexOf("\n")) >= 0) {
        const line = tail.slice(0, idx).replace(/\r$/, "");
        tail = tail.slice(idx + 1);
        handleLine(line);
      }
    });
    child.stderr.resume();
    child.on("error", () => finish(null, true));
    child.on("close", (code) => {
      if (tail) handleLine(tail.replace(/\r$/, ""));
      finish(code);
    });
  });
}

export async function searchProject(root: string, query: string, o: SearchOptions) {
  if (!query) return { matches: [], files_searched: 0, truncated: false };
  const re = buildRegex(query, o.isRegex, o.caseSensitive, o.wholeWord);
  const st = await fsp.stat(root).catch(() => null);
  if (!st?.isDirectory()) return { matches: [], files_searched: 0, truncated: false };
  const globs = parseSearchGlobs(o.include);
  const rgBin = o.useRipgrep === false ? null : findRipgrep();
  if (rgBin) {
    const res = await searchProjectRipgrep(rgBin, root, query, o, globs);
    if (!res.fallback) return { matches: res.matches, files_searched: res.files_searched, truncated: res.truncated };
  }
  return searchProjectNode(root, re, globs);
}

export const REPLACE_TIMEOUT_MSG = "Ganti dibatalkan: regex terlalu lambat untuk salah satu berkas. Tidak ada berkas yang diubah. Sederhanakan polanya.";
export const REPLACE_STOPPED_MSG = "Ganti dihentikan: regex terlalu lambat. Sebagian berkas sudah diganti; versi lamanya tersimpan di time-travel.";

function replaceOne(text: string, re: RegExp, replacement: string, literal: boolean, countOnly: boolean, timeoutMs: number): [number, string | null] {
  scanCtx.__args = { text, source: re.source, flags: re.flags, replacement, literal, countOnly };
  try {
    const [n, out] = vm.runInContext("__replace(__args)", scanCtx, { timeout: timeoutMs }) as [number, string | null];
    return [n, out];
  } finally {
    scanCtx.__args = null;
  }
}
const isTimeout = (e: unknown) => (e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT";

export async function replaceInFiles(ctx: Ctx, paths: string[], query: string, replacement: string, o: { isRegex: boolean; caseSensitive: boolean; wholeWord: boolean }, timeoutMs = SCAN_TIMEOUT_MS): Promise<number> {
  const re = buildRegex(query, o.isRegex, o.caseSensitive, o.wholeWord);
  const literal = !o.isRegex;
  // Tahap 1: cek semua berkas (hitung saja) dengan batas waktu sebelum ada yang ditulis, supaya regex
  // yang lambat membatalkan seluruh penggantian, bukan meninggalkan sebagian berkas sudah berubah.
  const todo: string[] = [];
  for (const p of paths) {
    const text = await readTextSmall(p);
    if (text === null) continue;
    try {
      if (replaceOne(text, re, replacement, literal, true, timeoutMs)[0]) todo.push(p);
    } catch (e) {
      if (isTimeout(e)) throw new Error(REPLACE_TIMEOUT_MSG, { cause: e });
      throw e;
    }
  }
  // Tahap 2: ganti & tulis per berkas (juga dengan batas waktu).
  let total = 0;
  for (const p of todo) {
    const text = await readTextSmall(p);
    if (text === null) continue;
    let n: number;
    let out: string | null;
    try {
      [n, out] = replaceOne(text, re, replacement, literal, false, timeoutMs);
    } catch (e) {
      if (isTimeout(e)) throw new Error(total ? REPLACE_STOPPED_MSG : REPLACE_TIMEOUT_MSG, { cause: e });
      throw e;
    }
    if (!n || out === null) continue;
    await writeAtomic(p, out);
    snapshot(ctx, p, out);
    total += n;
  }
  return total;
}

export interface TodoItem {
  path: string;
  rel: string;
  line: number;
  tag: string;
  text: string;
}

export const TODO_RE = /(?:^|[^A-Za-z0-9_])(TODO|FIXME|HACK|BUG|XXX|NOTE)\b[:\s(]*(.*)/;

export function parseTodoLine(line: string): { tag: string; text: string } | null {
  const m = TODO_RE.exec(line);
  if (!m) return null;
  const text = m[2]
    .trim()
    .replace(/\*\/\s*$/, "")
    .replace(/-->\s*$/, "")
    .trim()
    .replace(/^[):]+/, "")
    .trim();
  return { tag: m[1], text: text.slice(0, 200) };
}

export async function scanTodos(root: string): Promise<TodoItem[]> {
  const out: TodoItem[] = [];
  for (const p of await walkFiles(root)) {
    const text = await readTextSmall(p);
    if (text === null) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const t = parseTodoLine(lines[i]);
      if (t) {
        out.push({ path: p, rel: rel(root, p), line: i + 1, ...t });
        if (out.length >= 5000) return out;
      }
    }
  }
  return out;
}

export async function projectOverview(root: string) {
  const st = await fsp.stat(root).catch(() => null);
  if (!st?.isDirectory()) throw new Error("Folder project tidak ditemukan.");
  const files = await walkFiles(root);
  const byExt = new Map<string, { files: number; bytes: number }>();
  let total = 0;
  let newest = { t: 0, f: null as string | null };
  for (const p of files) {
    const s = await fsp.stat(p).catch(() => null);
    if (!s) continue;
    total += s.size;
    const ext = path.extname(p).slice(1).toLowerCase() || "lainnya";
    const e = byExt.get(ext) ?? { files: 0, bytes: 0 };
    e.files++;
    e.bytes += s.size;
    byExt.set(ext, e);
    if (s.mtimeMs > newest.t) newest = { t: Math.floor(s.mtimeMs), f: rel(root, p) };
  }
  const languages = [...byExt].map(([ext, v]) => ({ ext, ...v })).sort((a, b) => b.bytes - a.bytes).slice(0, 8);
  return {
    name: path.basename(root),
    file_count: files.length,
    total_bytes: total,
    languages,
    last_modified_ms: newest.t,
    last_modified_file: newest.f,
    truncated: files.length >= MAX_FILES,
  };
}
