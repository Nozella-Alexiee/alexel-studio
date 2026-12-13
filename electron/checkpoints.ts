// Checkpoint agen: isi berkas sebelum agen mengubahnya, per giliran (turn), supaya pengguna bisa
// memulihkan berkas ke keadaan sebelum pesan tertentu.
//
// Semua driver menulis event berbentuk stream-json Claude ke kanal `agent-event`; checkpoint
// membaca event itu (lihat wrapCtx di agents/index.ts) dan menyalin isi berkas secara sinkron
// begitu path-nya diketahui, sebelum agen sempat menulis:
// - Claude: `content_block_start` tool_use + `input_json_delta` (file_path datang sebelum isi),
//   cadangan: blok tool_use lengkap / permintaan izin `can_use_tool`.
// - Codex: tool_use ApplyPatch dari `item/started` (input.changes[].path).
// - ACP (Gemini): tool_use dengan input.before = isi lama persis dari agen.
// - Antigravity: tool_use saat langkah dimulai.
// - Git Shadow Snapshot (`GIT_INDEX_FILE` terpisah di luar `.git/index` utama): menangkap
//   perubahan berkas lewat perintah shell (Bash) maupun `extraRoots` di akhir giliran.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deleteEntry, writeText } from "./fsOps";
import { snapshot } from "./history";
import { gitEnv, isWin, isWithin, runCapture, spawnable, type Ctx } from "./util";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PARTIAL_JSON_BUF = 64 * 1024;
const MAX_TURNS_PER_CHAT = 60;
const ID_RE = /^[A-Za-z0-9-]{1,80}$/;
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "ApplyPatch"]);
const SHELL_TOOLS = new Set(["Bash", "execute", "RunCommand", "Terminal"]);
const SHADOW_GIT_TIMEOUT_MS = 15_000;

export interface CheckpointFile {
  path: string;
  /** Berkas sudah ada sebelum agen menyentuhnya (false = dibuat agen). */
  existed: boolean;
  /** "disk" = dibaca langsung; "agent" = isi lama dari agen (ACP); "shadow" = Git shadow snapshot. */
  source: "disk" | "agent" | "shadow";
  /** Berkas biner dari git shadow snapshot (dipulihkan ke disk, tanpa pratinjau diff teks). */
  binary?: boolean;
}

interface ShadowEntry {
  repoRoot: string;
  pathspecs: string[];
  treeSha: string;
}

interface Manifest {
  turnId: string;
  chatKey: string;
  time: number;
  root: string;
  roots?: string[];
  files: CheckpointFile[];
}

interface PendingNewFile {
  abs: string;
  source: CheckpointFile["source"];
  toolUseId?: string;
}

interface Active {
  ctx: Ctx;
  activeKey: string;
  dir: string;
  roots: string[];
  manifest: Manifest;
  seen: Set<string>;
  /** Path yang secara eksplisit disentuh sesi ini (dipakai pemisahan sesi paralel di repo sama). */
  claimedPaths: Set<string>;
  /** Berkas baru (existed: false) menunggu konfirmasi benar-benar tercipta sebelum masuk manifest. */
  pendingNew: Map<string, PendingNewFile>;
  /** Blok tool_use yang sedang mengalir (Claude partial messages): index → nama, id, & JSON parsial. */
  blocks: Map<number, { name: string; id?: string; buf: string; done: boolean }>;
  shadows: ShadowEntry[];
  ranShell: boolean;
  startedAt: number;
}

interface TurnWindow {
  chatKey: string;
  repoKeys: Set<string>;
  paths: Set<string>;
  startedAt: number;
  endedAt?: number;
}

const active = new Map<string, Active>();
const ending = new Map<string, Promise<void>>();
const activeKeyOf = (chatKey: string, winId?: number) => (winId && winId > 0 ? `w${winId}:${chatKey}` : chatKey);
const recentTurns: TurnWindow[] = [];
const MAX_RECENT_TURNS = 40;
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

/** Normalisasi path untuk perbandingan & kunci map/hash (case-insensitive di Windows). */
export function pathKey(p: string, caseInsensitive = isWin): string {
  const resolved = caseInsensitive && !isWin ? path.win32.resolve(p) : path.resolve(p);
  return caseInsensitive ? resolved.toLowerCase() : resolved;
}

export function samePath(a: string, b: string, caseInsensitive = isWin): boolean {
  return pathKey(a, caseInsensitive) === pathKey(b, caseInsensitive);
}

const chatDir = (ctx: Ctx, root: string, chatKey: string) => path.join(ctx.userData, "checkpoints", hash(pathKey(root)), chatKey);

function preFilePath(dir: string, abs: string, ext: "txt" | "bin" = "txt"): string {
  return path.join(dir, "pre", `${hash(pathKey(abs))}.${ext}`);
}

function readPreText(dir: string, abs: string): string {
  const normPath = preFilePath(dir, abs, "txt");
  if (fs.existsSync(normPath)) return fs.readFileSync(normPath, "utf8");
  // Fallback untuk checkpoint lama sebelum normalisasi huruf besar/kecil di Windows.
  return fs.readFileSync(path.join(dir, "pre", `${hash(abs)}.txt`), "utf8");
}

function readSmallText(p: string): string | null {
  try {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const buf = fs.readFileSync(p);
    if (buf.subarray(0, 8000).includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

function collectRoots(root: string, extraRoots?: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (r: unknown) => {
    if (typeof r !== "string" || !r || !fs.existsSync(r)) return;
    try {
      if (!fs.statSync(r).isDirectory()) return;
    } catch {
      return;
    }
    const abs = path.resolve(r);
    const k = pathKey(abs);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(abs);
  };
  push(root);
  if (Array.isArray(extraRoots)) for (const r of extraRoots) push(r);
  return out;
}

function resolveRealPathStrict(p: string, maxHops = 40): string | null {
  let cur = path.resolve(p);
  let hops = 0;
  while (hops <= maxHops) {
    const parts: string[] = [];
    let node = cur;
    while (true) {
      const lst = fs.lstatSync(node, { throwIfNoEntry: false });
      if (lst) {
        if (lst.isSymbolicLink()) {
          try {
            const real = fs.realpathSync(node);
            return parts.length ? path.join(real, ...parts) : real;
          } catch {
            if (++hops > maxHops) return null;
            const linkRaw = fs.readlinkSync(node);
            const linkAbs = path.resolve(path.dirname(node), linkRaw);
            cur = parts.length ? path.join(linkAbs, ...parts) : linkAbs;
            break;
          }
        }
        try {
          const real = fs.realpathSync(node);
          return parts.length ? path.join(real, ...parts) : real;
        } catch {
          return parts.length ? path.join(node, ...parts) : node;
        }
      }
      const parent = path.dirname(node);
      if (parent === node) {
        return parts.length ? path.join(node, ...parts) : node;
      }
      parts.unshift(path.basename(node));
      node = parent;
    }
  }
  return null;
}

function isWithinRoots(roots: string[], child: string): boolean {
  const realChild = resolveRealPathStrict(child);
  if (!realChild) return false;
  return roots.some((r) => {
    const absRoot = path.resolve(r);
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(absRoot);
    } catch {
      realRoot = absRoot;
    }
    const baseForRel = isWithin(absRoot, child) ? absRoot : isWithin(realRoot, child) ? realRoot : null;
    if (!baseForRel) return false;
    if (!isWithin(realRoot, realChild)) return false;
    const rel = path.relative(baseForRel, path.resolve(child));
    const segs = rel.split(path.sep).filter(Boolean);
    let cur = baseForRel;
    for (const seg of segs) {
      cur = path.join(cur, seg);
      const st = fs.lstatSync(cur, { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) return false;
    }
    return true;
  });
}

function gitCatFileBuffer(repoRoot: string, spec: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const sp = spawnable("git", ["-c", "core.autocrlf=false", "cat-file", "blob", spec]);
    let child;
    try {
      child = spawn(sp.cmd, sp.args, { cwd: repoRoot, env: gitEnv(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
    } catch {
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let overLimit = false;
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* abaikan */
      }
      resolve(null);
    }, SHADOW_GIT_TIMEOUT_MS);
    child.stdout?.on("data", (b: Buffer) => {
      total += b.length;
      if (total > MAX_FILE_BYTES) {
        overLimit = true;
        try {
          child.kill("SIGKILL");
        } catch {
          /* abaikan */
        }
        return;
      }
      chunks.push(b);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || overLimit) return resolve(null);
      resolve(Buffer.concat(chunks));
    });
  });
}

async function writeShadowTree(repoRoot: string, pathspecs: string[], idxPath: string): Promise<string | null> {
  fs.mkdirSync(path.dirname(idxPath), { recursive: true });
  fs.rmSync(idxPath, { force: true });
  const env = { ...gitEnv(), GIT_INDEX_FILE: idxPath };
  try {
    // Seed dari HEAD bila sudah ada commit supaya berkas terlacak yang masuk .gitignore tetap ikut tersalin.
    await runCapture("git", ["read-tree", "HEAD"], { cwd: repoRoot, env, timeoutMs: 8_000 }).catch(() => null);
    const add = await runCapture("git", ["-c", "core.autocrlf=false", "add", "-A", "--", ...pathspecs], {
      cwd: repoRoot,
      env,
      timeoutMs: SHADOW_GIT_TIMEOUT_MS,
    });
    if (!add.success) return null;
    const wt = await runCapture("git", ["write-tree"], { cwd: repoRoot, env, timeoutMs: 8_000 });
    const sha = wt.stdout.trim();
    return wt.success && /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(idxPath, { force: true });
  }
}

async function captureShadowSnapshots(dir: string, roots: string[]): Promise<ShadowEntry[]> {
  const byRepo = new Map<string, { repoRoot: string; pathspecs: Set<string> }>();
  for (const wRoot of roots) {
    try {
      const top = await runCapture("git", ["rev-parse", "--show-cdup"], { cwd: wRoot, env: gitEnv(), timeoutMs: 5_000 });
      if (!top.success) continue;
      const cdup = top.stdout.trim();
      const repoRoot = cdup ? path.resolve(wRoot, cdup) : wRoot;
      const rk = pathKey(repoRoot);
      let entry = byRepo.get(rk);
      if (!entry) {
        entry = { repoRoot, pathspecs: new Set() };
        byRepo.set(rk, entry);
      }
      const rel = path.relative(repoRoot, wRoot).split(path.sep).join("/");
      const spec = !rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel) ? "." : rel;
      entry.pathspecs.add(spec);
    } catch {
      /* bukan repo git atau git tidak tersedia */
    }
  }
  const shadows: ShadowEntry[] = [];
  let idx = 0;
  for (const { repoRoot, pathspecs } of byRepo.values()) {
    const specs = pathspecs.has(".") ? ["."] : [...pathspecs];
    const sha = await writeShadowTree(repoRoot, specs, path.join(dir, `shadow-start-${idx++}.idx`));
    if (sha) shadows.push({ repoRoot, pathspecs: specs, treeSha: sha });
  }
  return shadows;
}

/** Giliran baru dimulai (pengguna mengirim pesan). Menangkap Git Shadow Snapshot sebelum agen berjalan. */
export async function beginTurn(ctx: Ctx, chatKey: string, turnId: unknown, root: unknown, extraRoots?: unknown): Promise<void> {
  const ak = activeKeyOf(chatKey, ctx.windowId);
  await endTurn(chatKey, ctx.windowId);
  if (typeof turnId !== "string" || !ID_RE.test(turnId) || !ID_RE.test(chatKey) || typeof root !== "string" || !root || !fs.existsSync(root)) return;
  const resolvedRoot = path.resolve(root);
  const roots = collectRoots(resolvedRoot, extraRoots);
  if (!roots.length) return;
  const dir = path.join(chatDir(ctx, resolvedRoot, chatKey), turnId);
  const entry: Active = {
    ctx,
    activeKey: ak,
    dir,
    roots,
    manifest: { turnId, chatKey, time: Date.now(), root: resolvedRoot, ...(roots.length > 1 ? { roots } : {}), files: [] },
    seen: new Set(),
    claimedPaths: new Set(),
    pendingNew: new Map(),
    blocks: new Map(),
    shadows: [],
    ranShell: false,
    startedAt: Date.now(),
  };
  active.set(ak, entry);
  prune(ctx, resolvedRoot, chatKey);
  const shadows = await captureShadowSnapshots(dir, roots);
  if (active.get(ak) === entry) {
    entry.shadows = shadows;
    const repoKeys = new Set(shadows.map((s) => pathKey(s.repoRoot)));
    if (repoKeys.size) {
      recentTurns.push({ chatKey: ak, repoKeys, paths: entry.claimedPaths, startedAt: entry.startedAt });
      if (recentTurns.length > MAX_RECENT_TURNS) recentTurns.splice(0, recentTurns.length - MAX_RECENT_TURNS);
    }
  }
}

function commitNewFile(a: Active, item: PendingNewFile) {
  const k = pathKey(item.abs);
  if (a.manifest.files.some((f) => pathKey(f.path) === k)) return;
  try {
    fs.mkdirSync(path.join(a.dir, "pre"), { recursive: true });
    a.manifest.files.push({ path: item.abs, existed: false, source: item.source });
    fs.writeFileSync(path.join(a.dir, "manifest.json"), JSON.stringify(a.manifest));
    a.ctx.emit("checkpoint-touched", { chat_key: a.manifest.chatKey, turn_id: a.manifest.turnId, path: item.abs, created: true });
  } catch {
    /* checkpoint gagal tidak boleh mengganggu agen */
  }
}

function overlappingSessionsInRepo(a: Active, repoRoot: string): { hasParallel: boolean; siblingPaths: Set<string> } {
  const rk = pathKey(repoRoot);
  const siblingPaths = new Set<string>();
  let hasParallel = false;
  for (const [otherKey, other] of active) {
    if (otherKey === a.activeKey) continue;
    if (other.shadows.some((s) => pathKey(s.repoRoot) === rk) || other.roots.some((r) => isWithin(repoRoot, r, true))) {
      hasParallel = true;
      for (const p of other.claimedPaths) siblingPaths.add(p);
      for (const p of other.seen) siblingPaths.add(p);
    }
  }
  for (const w of recentTurns) {
    if (w.chatKey === a.activeKey || !w.repoKeys.has(rk)) continue;
    // Tumpang tindih jika giliran lain masih berjalan atau selesai setelah giliran ini mulai.
    if (w.endedAt === undefined || w.endedAt >= a.startedAt) {
      hasParallel = true;
      for (const p of w.paths) siblingPaths.add(p);
    }
  }
  return { hasParallel, siblingPaths };
}

async function finalizeTurn(a: Active): Promise<void> {
  // Promosikan berkas baru hanya jika benar-benar tercipta di disk (mencegah Write yang ditolak menghapus berkas user nanti).
  for (const [k, item] of a.pendingNew) {
    if (fs.existsSync(item.abs)) {
      commitNewFile(a, item);
    } else {
      a.seen.delete(k);
    }
  }
  a.pendingNew.clear();

  for (const f of a.manifest.files) {
    if (f.binary) continue;
    const now = readSmallText(f.path);
    if (now !== null) snapshot(a.ctx, f.path, now);
  }
  const markEnded = () => {
    const now = Date.now();
    for (let i = recentTurns.length - 1; i >= 0; i--) {
      if (recentTurns[i].chatKey === a.activeKey && recentTurns[i].endedAt === undefined) {
        recentTurns[i].endedAt = now;
        break;
      }
    }
  };
  if (!a.shadows.length) {
    markEnded();
    if (!a.manifest.files.length) fs.rmSync(a.dir, { recursive: true, force: true });
    return;
  }

  let idx = 0;
  for (const sh of a.shadows) {
    const { hasParallel, siblingPaths } = overlappingSessionsInRepo(a, sh.repoRoot);
    // Saat ada sesi paralel di repo sama dan sesi ini tidak menjalankan shell/Bash,
    // hindari menangkap perubahan repo-wide milik sesi lain (Edit/Write sudah tercatat via observe).
    if (hasParallel && !a.ranShell) continue;
    const afterTree = await writeShadowTree(sh.repoRoot, sh.pathspecs, path.join(a.dir, `shadow-end-${idx++}.idx`));
    if (!afterTree || afterTree === sh.treeSha) continue;
    const diff = await runCapture(
      "git",
      ["-c", "core.quotePath=false", "diff-tree", "--no-renames", "-r", "--raw", "-z", sh.treeSha, afterTree, "--", ...sh.pathspecs],
      { cwd: sh.repoRoot, env: gitEnv(), timeoutMs: SHADOW_GIT_TIMEOUT_MS }
    ).catch(() => null);
    if (!diff?.success || !diff.stdout) continue;
    const parts = diff.stdout.split("\0");
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const meta = parts[i];
      const rel = parts[i + 1];
      if (!meta || !rel) continue;
      const parsed = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/i.exec(meta);
      if (!parsed) continue;
      const [, oldMode, newMode, status] = parsed;
      // Lewati symlink (120000) dan submodule/gitlink (160000).
      if (oldMode === "120000" || oldMode === "160000" || newMode === "120000" || newMode === "160000") continue;
      const abs = path.resolve(sh.repoRoot, rel);
      const k = pathKey(abs);
      if (!isWithinRoots(a.roots, abs) || a.seen.has(k) || siblingPaths.has(k)) continue;
      try {
        if (status.startsWith("A")) {
          a.seen.add(k);
          a.claimedPaths.add(k);
          fs.mkdirSync(path.join(a.dir, "pre"), { recursive: true });
          a.manifest.files.push({ path: abs, existed: false, source: "shadow" });
          fs.writeFileSync(path.join(a.dir, "manifest.json"), JSON.stringify(a.manifest));
          a.ctx.emit("checkpoint-touched", { chat_key: a.manifest.chatKey, turn_id: a.manifest.turnId, path: abs, created: true });
          continue;
        }
        const buf = await gitCatFileBuffer(sh.repoRoot, `${sh.treeSha}:${rel}`);
        if (!buf) continue;
        const isBin = buf.subarray(0, 8000).includes(0);
        fs.mkdirSync(path.join(a.dir, "pre"), { recursive: true });
        fs.writeFileSync(preFilePath(a.dir, abs, isBin ? "bin" : "txt"), buf);
        a.seen.add(k);
        a.claimedPaths.add(k);
        a.manifest.files.push({ path: abs, existed: true, source: "shadow", ...(isBin ? { binary: true } : {}) });
        fs.writeFileSync(path.join(a.dir, "manifest.json"), JSON.stringify(a.manifest));
        a.ctx.emit("checkpoint-touched", { chat_key: a.manifest.chatKey, turn_id: a.manifest.turnId, path: abs, created: false });
        if (!status.startsWith("D") && !isBin) {
          const now = readSmallText(abs);
          if (now !== null) snapshot(a.ctx, abs, now);
        }
      } catch {
        /* checkpoint shadow gagal tidak boleh mengganggu aplikasi */
      }
    }
  }
  markEnded();
  if (!a.manifest.files.length) fs.rmSync(a.dir, { recursive: true, force: true });
}

/** Akhir giliran: isi sesudah perubahan dicatat di riwayat berkas & diff Git Shadow Snapshot diproses. */
export function endTurn(chatKey: string, winId?: number): Promise<void> {
  const ak = activeKeyOf(chatKey, winId);
  const a = active.get(ak);
  if (!a) return ending.get(ak) ?? Promise.resolve();
  active.delete(ak);
  const p = finalizeTurn(a).finally(() => {
    if (ending.get(ak) === p) ending.delete(ak);
  });
  ending.set(ak, p);
  return p;
}

function record(a: Active, raw: unknown, before?: unknown, kind?: unknown, toolUseId?: string) {
  if (typeof raw !== "string" || !raw) return;
  const abs = path.resolve(a.manifest.root, raw);
  const k = pathKey(abs);
  if (!isWithinRoots(a.roots, abs) || a.seen.has(k)) return;
  a.seen.add(k);
  a.claimedPaths.add(k);
  // Belum pernah dicatat di giliran sebelumnya pun tidak masalah: tiap giliran menyimpan keadaannya sendiri.
  let content: string | null = null;
  let existed = fs.existsSync(abs);
  let source: CheckpointFile["source"] = "disk";
  if (typeof before === "string") {
    // ACP mengirim isi lama persis; dipakai bila agen mungkin sudah menulis duluan.
    content = before;
    existed = kind === "add" && before === "" ? false : existed || before !== "";
    source = "agent";
  } else if (existed) {
    content = readSmallText(abs);
    if (content === null) return; // biner / terlalu besar: tidak bisa dipulihkan, lewati
  }
  // Untuk berkas baru (existed: false), tunda pencatatan ke manifest sampai eksekusi tool berhasil / berkas benar-benar ada di disk.
  if (!existed) {
    a.pendingNew.set(k, { abs, source, toolUseId });
    return;
  }
  try {
    fs.mkdirSync(path.join(a.dir, "pre"), { recursive: true });
    if (content !== null) fs.writeFileSync(preFilePath(a.dir, abs, "txt"), content);
    a.manifest.files.push({ path: abs, existed: true, source });
    fs.writeFileSync(path.join(a.dir, "manifest.json"), JSON.stringify(a.manifest));
    a.ctx.emit("checkpoint-touched", { chat_key: a.manifest.chatKey, turn_id: a.manifest.turnId, path: abs, created: false });
  } catch {
    /* checkpoint gagal tidak boleh mengganggu agen */
  }
}

const FILE_RE = /"(?:file_path|notebook_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/;

function fromInput(a: Active, name: unknown, input: any, toolUseId?: string) { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (typeof name === "string" && SHELL_TOOLS.has(name)) {
    a.ranShell = true;
    return;
  }
  if (typeof name !== "string" || !EDIT_TOOLS.has(name) || !input || typeof input !== "object") return;
  // Prioritaskan input.before dari ACP sebelum iterasi input.changes supaya diffs[0] tidak tertimpa pembacaan disk.
  const firstKind = Array.isArray(input.changes) ? input.changes[0]?.kind : undefined;
  record(a, input.file_path ?? input.notebook_path, input.before, firstKind, toolUseId);
  if (Array.isArray(input.changes)) for (const c of input.changes) record(a, c?.path, c?.before, c?.kind, toolUseId);
}

/** Satu baris event agen (format stream-json Claude). Dipanggil sebelum diteruskan ke renderer. */
export function observe(chatKey: string, line: string, winId?: number) {
  const a = active.get(activeKeyOf(chatKey, winId));
  if (!a) return;
  let ev: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (ev?.type === "stream_event") {
    const e = ev.event;
    if (e?.type === "content_block_start" && e.content_block?.type === "tool_use") {
      if (SHELL_TOOLS.has(e.content_block.name)) a.ranShell = true;
      if (EDIT_TOOLS.has(e.content_block.name)) {
        a.blocks.set(e.index, { name: e.content_block.name, id: typeof e.content_block.id === "string" ? e.content_block.id : undefined, buf: "", done: false });
      }
    } else if (e?.type === "content_block_delta" && e.delta?.type === "input_json_delta") {
      const b = a.blocks.get(e.index);
      if (!b || b.done) return;
      const chunk = typeof e.delta.partial_json === "string" ? e.delta.partial_json : "";
      if (b.buf.length < MAX_PARTIAL_JSON_BUF) {
        b.buf += chunk.slice(0, MAX_PARTIAL_JSON_BUF - b.buf.length);
      }
      const m = FILE_RE.exec(b.buf);
      if (m) {
        b.done = true;
        b.buf = "";
        try {
          record(a, JSON.parse(`"${m[1]}"`), undefined, undefined, b.id);
        } catch {
          /* string JSON rusak */
        }
      } else if (b.buf.length >= MAX_PARTIAL_JSON_BUF) {
        b.done = true;
        b.buf = "";
      }
    } else if (e?.type === "message_start") a.blocks.clear();
    return;
  }
  if (ev?.type === "assistant" && Array.isArray(ev.message?.content)) {
    for (const c of ev.message.content) {
      if (c?.type === "tool_use") fromInput(a, c.name, c.input, typeof c.id === "string" ? c.id : undefined);
    }
    return;
  }
  if (ev?.type === "user" && Array.isArray(ev.message?.content)) {
    for (const c of ev.message.content) {
      if (c?.type !== "tool_result" || typeof c.tool_use_id !== "string") continue;
      for (const [k, item] of [...a.pendingNew.entries()]) {
        if (item.toolUseId !== c.tool_use_id) continue;
        if (c.is_error) {
          a.pendingNew.delete(k);
          if (!fs.existsSync(item.abs)) a.seen.delete(k);
        } else if (fs.existsSync(item.abs)) {
          a.pendingNew.delete(k);
          commitNewFile(a, item);
        }
      }
    }
    return;
  }
  if (ev?.type === "control_request" && ev.request?.subtype === "can_use_tool") {
    fromInput(a, ev.request.tool_name, ev.request.input, typeof ev.request.tool_use_id === "string" ? ev.request.tool_use_id : undefined);
    return;
  }
  if (ev?.type === "result") void endTurn(chatKey, winId);
}

// ---------------- Daftar, isi lama, pulihkan ----------------

function manifests(ctx: Ctx, root: string, chatKey: string): (Manifest & { dir: string })[] {
  if (!ID_RE.test(chatKey)) throw new Error("Percakapan tidak valid.");
  const base = chatDir(ctx, root, chatKey);
  let names: string[];
  try {
    names = fs.readdirSync(base);
  } catch {
    return [];
  }
  const out: (Manifest & { dir: string })[] = [];
  for (const n of names) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(base, n, "manifest.json"), "utf8")) as Manifest;
      if (m.files?.length) out.push({ ...m, dir: path.join(base, n) });
    } catch {
      /* giliran tanpa perubahan berkas */
    }
  }
  return out.sort((x, y) => x.time - y.time);
}

function prune(ctx: Ctx, root: string, chatKey: string) {
  const base = chatDir(ctx, root, chatKey);
  let names: string[];
  try {
    names = fs.readdirSync(base);
  } catch {
    return;
  }
  if (names.length <= MAX_TURNS_PER_CHAT) return;
  const byTime = names
    .map((n) => {
      try {
        return { n, t: fs.statSync(path.join(base, n)).mtimeMs };
      } catch {
        return { n, t: 0 };
      }
    })
    .sort((a, b) => a.t - b.t);
  for (const x of byTime.slice(0, names.length - MAX_TURNS_PER_CHAT)) {
    try {
      fs.rmSync(path.join(base, x.n), { recursive: true, force: true });
    } catch {
      /* abaikan bila sudah dihapus bersamaan */
    }
  }
}

/** Giliran yang punya checkpoint di percakapan ini, beserta berkas yang diubah. */
export function checkpointList(ctx: Ctx, root: string, chatKey: string) {
  return manifests(ctx, root, chatKey).map((m) => ({ turnId: m.turnId, time: m.time, files: m.files.map((f) => ({ path: f.path, created: !f.existed })) }));
}

/** Isi berkas sebelum giliran terakhir yang mengubahnya (untuk review diff). null = berkas baru / biner. */
export function checkpointPre(ctx: Ctx, root: string, chatKey: string, file: string): { content: string | null; turnId: string } | null {
  const abs = path.resolve(root, file);
  const ms = manifests(ctx, root, chatKey);
  for (let i = ms.length - 1; i >= 0; i--) {
    const f = ms[i].files.find((x) => samePath(x.path, abs));
    if (!f) continue;
    if (!f.existed) return { content: null, turnId: ms[i].turnId };
    if (f.binary) return null;
    try {
      return { content: readPreText(ms[i].dir, f.path), turnId: ms[i].turnId };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Kembalikan berkas ke keadaan sebelum giliran `turnId`: untuk tiap berkas yang diubah di giliran
 * itu atau sesudahnya, isi paling awal dipakai. Berkas buatan agen dipindah ke Trash.
 * Penulisan lewat writeText, jadi isi sebelum dipulihkan tetap ada di panel Riwayat.
 */
export async function checkpointRestore(ctx: Ctx, root: string, chatKey: string, turnId: string, only?: string[] | null) {
  await (ending.get(activeKeyOf(chatKey, ctx.windowId)) ?? Promise.resolve());
  const ms = manifests(ctx, root, chatKey);
  const from = ms.findIndex((m) => m.turnId === turnId);
  if (from < 0) throw new Error("Checkpoint tidak ditemukan.");
  const filter = only?.length ? new Set(only.map((p) => pathKey(path.resolve(root, p)))) : null;
  const earliest = new Map<string, { f: CheckpointFile; dir: string }>();
  for (const m of ms.slice(from)) {
    for (const f of m.files) {
      const k = pathKey(f.path);
      if (!earliest.has(k) && (!filter || filter.has(k))) earliest.set(k, { f, dir: m.dir });
    }
  }
  const allowedRoots = [path.resolve(root), ...new Set(ms.flatMap((m) => m.roots ?? []))];
  const restored: string[] = [];
  const removed: string[] = [];
  const failed: string[] = [];
  for (const [, { f, dir }] of earliest) {
    const p = f.path;
    if (!isWithinRoots(allowedRoots, p)) {
      failed.push(p);
      continue;
    }
    try {
      const existingStat = fs.lstatSync(p, { throwIfNoEntry: false });
      if (existingStat?.isSymbolicLink()) {
        failed.push(p);
        continue;
      }
      if (f.existed) {
        if (f.binary) {
          const bin = fs.readFileSync(preFilePath(dir, p, "bin"));
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, bin);
          restored.push(p);
        } else {
          const before = readPreText(dir, p);
          const now = readSmallText(p);
          if (now !== null) snapshot(ctx, p, now);
          if (now !== before) {
            fs.mkdirSync(path.dirname(p), { recursive: true });
            await writeText(ctx, p, before);
          }
          restored.push(p);
        }
      } else if (fs.existsSync(p)) {
        await deleteEntry(ctx, p);
        removed.push(p);
      }
    } catch {
      failed.push(p);
    }
  }
  return { restored, removed, failed };
}

export const _test = { active, readSmallText, pathKey, samePath, fromInput };
