// Antigravity (Google) lewat CLI `agy` mode print + stream-json (NDJSON di stdin/stdout).
// agy headless tidak bisa meminta izin ke editor: izin diatur lewat mode (accept-edits / plan),
// dan aksi yang ditolak dilaporkan di hasil. Event diterjemahkan ke format chat panel.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { childEnv, findExecutable, isRealPathWithin, isSensitiveFilePath, killTree, runCapture, spawnable, type Ctx } from "../util";
import type { AgentStatus } from "./index";
import { hasSymlinkComponent, parseSkillFrontmatter } from "./skills";
import { isTrustedWorkspaceOrWorktree } from "./worktree";

export function findAgy(): string | null {
  const local = path.join(os.homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
  return fs.existsSync(local) ? local : findExecutable("agy");
}

/**
 * Teks yang menandakan agy belum masuk (OAuth interaktif diperlukan). Tidak ada perintah `agy status`;
 * pesan ini berasal dari mode print (stderr/stdout) saat silent auth gagal.
 */
export const AUTH_RE = /not authenticated|authentication (required|expired|failed)|not logged in|log(?:ged)? ?in (required|first)|please (log ?in|sign ?in)|interactive (oauth|login)|no controlling terminal|open the following url|enter the authorization code|verify your account|silent auth failed/i;
export const isAuthText = (t: string) => AUTH_RE.test(t);

export interface AgyModel {
  value: string;
  displayName: string;
  isDefault?: boolean;
  supportsEffort: boolean;
  supportedEffortLevels: string[];
}

export interface AgyCommand {
  name: string;
  description: string;
  source: "cli" | "skill" | "workflow";
}

const CLI_CMD_CACHE_TTL_MS = 60_000;
const cliCmdCache = new Map<string, { ts: number; commands: AgyCommand[] }>();

const AGY_FALLBACK_CLI_COMMANDS: readonly AgyCommand[] = [
  { name: "plan", description: "Plan complex work step-by-step before execution.", source: "cli" },
  { name: "compact", description: "Compact and summarize conversation context.", source: "cli" },
  { name: "goal", description: "Run a thorough long-running goal until complete.", source: "cli" },
  { name: "browser", description: "Interact with web pages or web applications.", source: "cli" },
  { name: "schedule", description: "Schedule a one-shot timer or recurring task.", source: "cli" },
  { name: "grill-me", description: "Interactive design interview to clarify requirements.", source: "cli" },
  { name: "teamwork", description: "Coordinate autonomous agents on a larger project.", source: "cli" },
  { name: "learn", description: "Persist solved setup or agent guidance for future tasks.", source: "cli" },
  { name: "boost", description: "Deep multi-perspective planning and rigorous verification.", source: "cli" },
];

/** Parse slash commands listed in `agy commands` or `agy --help` output. */
export function parseAgyCliCommands(out: string): AgyCommand[] {
  const cleaned = out.replace(ANSI_RE, "");
  const found: AgyCommand[] = [];
  const seen = new Set<string>();
  let inSlashSection = false;

  for (const rawLine of cleaned.split(/[\r\n]+/)) {
    const line = rawLine.trimEnd();
    if (/^\s*(?:slash\s+commands|built-?in\s+commands|commands)\s*:?\s*$/i.test(line)) {
      inSlashSection = true;
      continue;
    }
    if (inSlashSection && /^\S/.test(line) && !line.trim().startsWith("/") && !line.trim().startsWith("-")) {
      inSlashSection = false;
    }

    // Explicit `/cmd` notation anywhere in command/help output
    const slashMatch = /^\s*(?:[-*]\s+)?\/([a-zA-Z0-9][a-zA-Z0-9:_-]{0,48})(?:\s*[:–—-]\s*|\s{2,}|\s+)([^\r\n]+)$/.exec(line);
    if (slashMatch) {
      const name = slashMatch[1].trim();
      const desc = slashMatch[2].trim().slice(0, 200);
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ name, description: desc, source: "cli" });
      }
      continue;
    }

    // Indented command lines under a Slash Commands / Commands section
    if (inSlashSection) {
      const bareMatch = /^\s{2,}([a-z][a-z0-9:_-]{1,40})\s{2,}([^\r\n]+)$/.exec(line);
      if (bareMatch) {
        const name = bareMatch[1].trim();
        const desc = bareMatch[2].trim().slice(0, 200);
        const key = name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push({ name, description: desc, source: "cli" });
        }
      }
    }
  }
  return found;
}

function readSafeTextFile(boundary: string, filePath: string): string | null {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 128 * 1024) return null;
    if (hasSymlinkComponent(boundary, filePath) || !isRealPathWithin(boundary, filePath)) return null;
    if (isSensitiveFilePath(filePath)) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function firstSummaryLine(body: string, fallback: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim().replace(/^#+\s*/, "").trim();
    if (t) return t.slice(0, 180);
  }
  return fallback;
}

function scanAgySkillsDir(skillsDir: string, boundary: string): AgyCommand[] {
  const out: AgyCommand[] = [];
  if (!fs.existsSync(skillsDir) || hasSymlinkComponent(boundary, skillsDir) || !isRealPathWithin(boundary, skillsDir, true)) {
    return out;
  }
  try {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (!isRealPathWithin(skillsDir, dir)) continue;
      const mdPath = path.join(dir, "SKILL.md");
      const raw = readSafeTextFile(dir, mdPath);
      if (raw == null) continue;
      const parsed = parseSkillFrontmatter(raw);
      const name = (parsed.name || entry.name).trim().replace(/^\/+/, "");
      if (!name || !/^[\w:.-]{1,64}$/.test(name)) continue;
      out.push({
        name,
        description: (parsed.description || firstSummaryLine(parsed.body, "Antigravity skill")).slice(0, 200),
        source: "skill",
      });
    }
  } catch {
    /* ignore unreadable dir */
  }
  return out;
}

function scanAgyWorkflowsDir(workflowsDir: string, boundary: string): AgyCommand[] {
  const out: AgyCommand[] = [];
  if (!fs.existsSync(workflowsDir) || hasSymlinkComponent(boundary, workflowsDir) || !isRealPathWithin(boundary, workflowsDir, true)) {
    return out;
  }
  try {
    for (const entry of fs.readdirSync(workflowsDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
      const mdPath = path.join(workflowsDir, entry.name);
      const raw = readSafeTextFile(workflowsDir, mdPath);
      if (raw == null) continue;
      const parsed = parseSkillFrontmatter(raw);
      const slug = entry.name.slice(0, -3).trim();
      const name = (parsed.name || slug).trim().replace(/^\/+/, "");
      if (!name || !/^[\w:.-]{1,64}$/.test(name)) continue;
      out.push({
        name,
        description: (parsed.description || firstSummaryLine(parsed.body, "Antigravity workflow")).slice(0, 200),
        source: "workflow",
      });
    }
  } catch {
    /* ignore unreadable dir */
  }
  return out;
}

async function probeAgyCliCommands(bin: string | null): Promise<AgyCommand[]> {
  if (!bin) return [];
  const now = Date.now();
  const cached = cliCmdCache.get(bin);
  if (cached && now - cached.ts < CLI_CMD_CACHE_TTL_MS) return cached.commands;

  let discovered: AgyCommand[] = [];
  for (const args of [["commands"], ["--help"]]) {
    const r = await runCapture(bin, args, { timeoutMs: 5_000 }).catch(() => null);
    if (!r) continue;
    const parsed = parseAgyCliCommands(`${r.stdout}\n${r.stderr}`);
    if (parsed.length > 0) {
      discovered = parsed;
      break;
    }
  }
  cliCmdCache.set(bin, { ts: now, commands: discovered });
  return discovered;
}

/**
 * Discover real Antigravity slash commands, skills, and workflows dynamically (zero hardcoded `commands: []`):
 * - Global skills: `~/.gemini/antigravity/builtin/skills/<skill>/SKILL.md` & `~/.gemini/config/skills/<skill>/SKILL.md`
 * - Trusted project skills & workflows: `<cwd>/.agents/skills/<skill>/SKILL.md` & `<cwd>/.agents/workflows/<name>.md`
 * - Live CLI slash commands via `agy commands` / `agy --help` (60s TTL cache, fallback to built-in CLI commands only if help omits them).
 */
export async function discoverAgyCommands(
  ctx: Ctx,
  cwd?: string | null,
  opts?: { homeDir?: string; bin?: string | null; skipCliProbe?: boolean }
): Promise<AgyCommand[]> {
  const home = opts?.homeDir ?? os.homedir();
  const out: AgyCommand[] = [];
  const seen = new Set<string>();
  const add = (cmd: AgyCommand) => {
    const key = cmd.name.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(cmd);
  };

  // 1. Trusted workspace workflows & skills first (project overrides global)
  if (cwd && fs.existsSync(cwd) && isTrustedWorkspaceOrWorktree(ctx, cwd)) {
    const agentsDir = path.join(cwd, ".agents");
    if (fs.existsSync(agentsDir) && isRealPathWithin(cwd, agentsDir)) {
      for (const wf of scanAgyWorkflowsDir(path.join(agentsDir, "workflows"), cwd)) add(wf);
      for (const sk of scanAgySkillsDir(path.join(agentsDir, "skills"), cwd)) add(sk);
    }
  }

  // 2. Real CLI commands (60s TTL cache) with fallback when help omits slash commands
  const bin = opts?.bin !== undefined ? opts.bin : findAgy();
  const cliCmds = opts?.skipCliProbe ? [] : await probeAgyCliCommands(bin);
  if (cliCmds.length > 0) {
    for (const c of cliCmds) add(c);
  } else {
    for (const c of AGY_FALLBACK_CLI_COMMANDS) add({ ...c });
  }

  // 3. Global Antigravity skills (`~/.gemini/config/skills` & `~/.gemini/antigravity/builtin/skills`)
  const geminiRoot = path.join(home, ".gemini");
  if (fs.existsSync(geminiRoot)) {
    for (const sk of scanAgySkillsDir(path.join(geminiRoot, "config", "skills"), geminiRoot)) add(sk);
    for (const sk of scanAgySkillsDir(path.join(geminiRoot, "antigravity", "builtin", "skills"), geminiRoot)) add(sk);
  }

  return out;
}

const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/i;
const DISPLAY_EFFORT_RE = /\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI_RE = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}]*(?:${BEL}|${ESC}\\\\))`, "g");

/** Run headless terakhir gagal karena belum masuk. Dihapus saat `agy models` berhasil lagi. */
let authFailed = false;
let lastModels: AgyModel[] = [];
const modelEfforts = new Map<string, string[]>();
let inflightWarm: Promise<AgyModel[]> | null = null;

function setLastModels(models: AgyModel[]) {
  lastModels = models;
  modelEfforts.clear();
  for (const m of models) {
    modelEfforts.set(m.value, m.supportsEffort ? [...m.supportedEffortLevels] : []);
  }
}

/** Kelompokkan model `agy models` yang berakhiran `-low|-medium|-high|-xhigh|-max` per model dasar. */
export function groupAgyModels(raw: { id: string; name: string }[]): AgyModel[] {
  const orderedKeys: string[] = [];
  const grouped = new Map<string, { displayName: string; supportsEffort: boolean; efforts: Set<string> }>();

  for (const item of raw) {
    const id = item.id.trim();
    const name = item.name.trim();
    if (!id || !name) continue;
    const match = EFFORT_SUFFIX_RE.exec(id);
    if (match) {
      const baseId = match[1];
      const level = match[2].toLowerCase();
      const baseDisplay = name.replace(DISPLAY_EFFORT_RE, "").trim() || baseId;
      let entry = grouped.get(baseId);
      if (!entry) {
        entry = { displayName: baseDisplay, supportsEffort: true, efforts: new Set() };
        grouped.set(baseId, entry);
        orderedKeys.push(baseId);
      } else {
        entry.supportsEffort = true;
      }
      entry.efforts.add(level);
    } else {
      if (!grouped.has(id)) {
        grouped.set(id, { displayName: name, supportsEffort: false, efforts: new Set() });
        orderedKeys.push(id);
      }
    }
  }

  const models: AgyModel[] = orderedKeys.map((key) => {
    const entry = grouped.get(key)!;
    const levels = entry.supportsEffort ? EFFORT_ORDER.filter((l) => entry.efforts.has(l)) : [];
    return {
      value: key,
      displayName: entry.displayName,
      supportsEffort: entry.supportsEffort,
      supportedEffortLevels: levels,
    };
  });

  const def = models.find((m) => m.value === "gemini-4-hydrogen") ?? models.find((m) => m.supportsEffort) ?? models[0];
  if (def) def.isDefault = true;
  return models;
}

export function parseModels(out: string): AgyModel[] {
  const cleaned = out.replace(ANSI_RE, "");
  const raw: { id: string; name: string }[] = [];
  for (const line of cleaned.split(/[\r\n]+/)) {
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    const name = parts.slice(1).join("\t").trim();
    if (id && name && /^[\w.-]+$/.test(id)) raw.push({ id, name });
  }
  return groupAgyModels(raw);
}

/**
 * Status Antigravity tanpa pernah memicu OAuth: `agy --version`, lalu `agy models` (memakai token keyring;
 * keluaran daftar model = sudah masuk, teks auth = belum masuk, lainnya = tidak diketahui).
 */
export async function agyStatus(): Promise<AgentStatus> {
  return agyStatusFor(findAgy());
}

export async function agyStatusFor(p: string | null): Promise<AgentStatus> {
  if (!p) return { installed: false, error: null };
  const v = await runCapture(p, ["--version"], { timeoutMs: 10_000 }).catch(() => null);
  if (v && !v.success && !v.timedOut) return { installed: false, path: p, source: "system", error: `Antigravity ditemukan tapi gagal jalan${v.stderr ? `: ${v.stderr.trim().slice(0, 200)}` : "."}` };
  const version = v?.success ? v.stdout.trim().split("\n").pop() ?? null : null;
  const m = await runCapture(p, ["models"], { timeoutMs: 30_000 }).catch(() => null);
  let loggedIn: boolean | null = null;
  if (m?.success) {
    const models = parseModels(m.stdout);
    if (models.length) {
      setLastModels(models);
      authFailed = false;
      loggedIn = true;
    }
  } else if (m && !m.timedOut && (isAuthText(`${m.stdout}\n${m.stderr}`) || authFailed)) {
    loggedIn = false;
  } else if (authFailed) {
    loggedIn = false;
  }
  return { installed: true, path: p, version, loggedIn, source: "system", error: null };
}

export async function agyLogout(): Promise<{ ok: boolean; message: string; fallbackTerminal?: string }> {
  killAllAgy();
  authFailed = true;
  setLastModels([]);
  const p = findAgy();
  if (!p) return { ok: false, message: "Antigravity CLI (agy) belum terpasang." };
  for (const args of [["auth", "logout"], ["logout"]]) {
    const r = await runCapture(p, args, { timeoutMs: 15_000 }).catch(() => null);
    const out = `${r?.stdout ?? ""}\n${r?.stderr ?? ""}`.trim();
    if (r?.success || /logged out|signed out|not logged in/i.test(out)) {
      return { ok: true, message: out || "Berhasil keluar dari akun Antigravity." };
    }
  }
  return {
    ok: false,
    fallbackTerminal: p,
    message: "CLI agy tidak mendukung logout otomatis. Jalankan perintah logout di terminal.",
  };
}

/** Daftar model dari `agy models` (id<TAB>nama), sudah dikelompokkan per model dasar. */
export async function agyModels(bin?: string | null): Promise<AgyModel[]> {
  const p = bin ?? findAgy();
  if (!p) return [];
  const r = await runCapture(p, ["models"], { timeoutMs: 30_000 }).catch(() => null);
  if (!r?.success) return [];
  const models = parseModels(r.stdout);
  if (models.length) {
    setLastModels(models);
    authFailed = false;
  }
  return models;
}

const TOOL: Record<string, string> = { write_to_file: "Write", replace_file_content: "Edit", multi_replace_file_content: "Edit", run_command: "Bash", view_file: "Read", list_dir: "Glob", grep_search: "Grep", find_by_name: "Glob", read_url_content: "WebFetch", search_web: "WebSearch" };

/** Parameter alat agy → input kartu alat. */
export function agyInput(params: Record<string, unknown> | undefined): Record<string, unknown> {
  const p = params ?? {};
  const out: Record<string, unknown> = {};
  const file = p.TargetFile ?? p.AbsolutePath ?? p.File ?? p.SearchPath ?? p.DirectoryPath;
  if (typeof file === "string") out.file_path = file;
  if (typeof p.CommandLine === "string") out.command = p.CommandLine;
  if (typeof p.Query === "string") out.query = p.Query;
  if (typeof p.Url === "string") out.url = p.Url;
  if (typeof p.OldContent === "string") out.old_string = p.OldContent;
  if (typeof p.NewContent === "string") out.new_string = p.NewContent;
  return out;
}

interface Cfg {
  cwd: string;
  model: string | null;
  effort: string | null;
  mode: string;
  resume: string | null;
}

interface Session {
  child: ChildProcess;
  cfg: Cfg;
  conversation: string | null;
  stderr: string;
  /** Teks yang sedang mengalir per langkah. */
  texts: Map<string, string>;
}

const sessions = new Map<string, Session>();
const skOf = (key: string, winId?: number) => (winId && winId > 0 ? `w${winId}:${key}` : key);
/** Percakapan dari proses yang dihentikan lewat Stop; dilanjutkan pada pesan berikutnya. */
const stoppedConversations = new Map<string, string>();
const emitLine = (ctx: Ctx, key: string, obj: unknown) => ctx.emit("agent-event", { run_id: key, line: JSON.stringify(obj) });
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function sanitize(raw: Record<string, unknown>): Cfg {
  return {
    cwd: typeof raw.cwd === "string" ? raw.cwd : "",
    model: typeof raw.model === "string" && /^[\w.-]{1,80}$/.test(raw.model) && raw.model !== "default" ? raw.model : null,
    effort: typeof raw.effort === "string" && EFFORTS.includes(raw.effort) ? raw.effort : null,
    mode: raw.mode === "plan" || raw.mode === "strict" || raw.mode === "auto" ? raw.mode : "accept-edits",
    resume: typeof raw.resume === "string" && /^[A-Za-z0-9-]{1,80}$/.test(raw.resume) ? raw.resume : null,
  };
}

export function agyArgs(cfg: Cfg, catalog: readonly AgyModel[] = lastModels): string[] {
  const a = ["--input-format", "stream-json", "--output-format", "stream-json"];
  if (cfg.mode !== "strict") a.push("--mode", cfg.mode);

  const findModel = (id: string) => catalog.find((m) => m.value === id);
  const defaultModelEntry = () => catalog.find((m) => m.isDefault) ?? catalog.find((m) => m.supportsEffort) ?? catalog[0];

  let resolvedModel = cfg.model;
  let resolvedEffort = cfg.effort;

  if (resolvedModel) {
    const suffixMatch = EFFORT_SUFFIX_RE.exec(resolvedModel);
    if (suffixMatch) {
      const base = suffixMatch[1];
      const baseEntry = findModel(base);
      if (resolvedEffort) {
        if (baseEntry && baseEntry.supportsEffort && baseEntry.supportedEffortLevels.includes(resolvedEffort)) {
          resolvedModel = base;
        } else {
          resolvedEffort = null;
        }
      }
    } else {
      const entry = findModel(resolvedModel);
      if ((entry && !entry.supportsEffort) || /orchestrator/i.test(resolvedModel)) {
        resolvedEffort = null;
      } else if (resolvedEffort && entry && !entry.supportedEffortLevels.includes(resolvedEffort)) {
        resolvedEffort = null;
      }
    }
  } else if (resolvedEffort) {
    const def = defaultModelEntry();
    if (def && (!def.supportsEffort || !def.supportedEffortLevels.includes(resolvedEffort))) {
      resolvedEffort = null;
    }
  }

  if (resolvedModel) a.push("--model", resolvedModel);
  if (resolvedEffort) a.push("--effort", resolvedEffort);
  if (cfg.resume) a.push("--conversation", cfg.resume);
  // Mode print tanpa prompt awal: setiap baris stdin satu giliran.
  a.push("--print=");
  return a;
}

function onEvent(ctx: Ctx, key: string, s: Session, ev: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (ev.event === "init") {
    s.conversation = ev.conversation_id ?? s.conversation;
    emitLine(ctx, key, { type: "system", subtype: "init", session_id: s.conversation, model: s.cfg.model ?? "antigravity" });
    return;
  }
  if (ev.event === "step_update") {
    const u = ev.step_update ?? {};
    const id = `agy-${s.conversation}-${u.step_index}`;
    if (u.step_type === "agent_response") {
      // Potongan teks per langkah: alirkan, lalu kirim teks utuh saat langkah selesai.
      if (u.text_delta) {
        if (!s.texts.has(id)) {
          s.texts.set(id, "");
          emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id } } });
        }
        s.texts.set(id, s.texts.get(id) + String(u.text_delta));
        emitLine(ctx, key, { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: String(u.text_delta) } } });
      }
      if (u.state === "DONE" && s.texts.get(id)) {
        emitLine(ctx, key, { type: "assistant", message: { id, content: [{ type: "text", text: s.texts.get(id)!.replace(/\n$/, "") }] } });
        s.texts.delete(id);
      }
    } else if (u.step_type === "tool") {
      const name = TOOL[u.tool_name] ?? u.tool_name ?? "Alat";
      if (u.state === "ACTIVE") emitLine(ctx, key, { type: "assistant", message: { id: `t-${id}`, content: [{ type: "tool_use", id, name, input: agyInput(u.tool_info?.parameters) }] } });
      else if (u.state === "DONE" || u.state === "ERROR") {
        emitLine(ctx, key, { type: "assistant", message: { id: `t-${id}`, content: [{ type: "tool_use", id, name, input: agyInput(u.tool_info?.parameters) }] } });
        emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: String(u.tool_info?.error ?? u.error ?? ""), is_error: u.state === "ERROR" }] } });
      }
    }
    return;
  }
  if (ev.event === "result") {
    const r = ev.result ?? {};
    const denied = (r.denied_actions ?? []) as { action: string; display_name?: string }[];
    if (denied.length)
      emitLine(ctx, key, {
        type: "user",
        message: { content: `<local-command-stdout>Antigravity tidak bisa meminta izin dari editor, jadi aksi ini ditolak: ${denied.map((d) => d.display_name ?? d.action).join(", ")}. Pilih mode "Edit otomatis", atau izinkan di pengaturan Antigravity.</local-command-stdout>` },
      });
    // Emit usage BEFORE result so onResult() in renderer captures t.context before clearing c.turn.
    if (r.usage) {
      const inputTokens = Number(r.usage.input_tokens ?? r.usage.prompt_tokens ?? 0) || 0;
      const cacheRead = Number(r.usage.cache_read_input_tokens ?? r.usage.cached_input_tokens ?? 0) || 0;
      const cacheCreate = Number(r.usage.cache_creation_input_tokens ?? 0) || 0;
      emitLine(ctx, key, {
        type: "stream_event",
        event: {
          type: "message_start",
          message: {
            id: `u-${Date.now()}`,
            usage: {
              input_tokens: inputTokens,
              cache_read_input_tokens: cacheRead,
              cache_creation_input_tokens: cacheCreate,
            },
          },
        },
      });
    }
    const ok = r.status === "SUCCESS";
    const modelKey = s.cfg.model && s.cfg.model !== "default" ? s.cfg.model : "antigravity";
    const ctxWindow = Number(r.usage?.context_window ?? r.context_window ?? 0) || 1_000_000;
    const costUsd = typeof r.total_cost_usd === "number" ? r.total_cost_usd : typeof r.usage?.cost_usd === "number" ? r.usage.cost_usd : undefined;
    emitLine(ctx, key, {
      type: "result",
      subtype: ok ? "success" : "error_during_execution",
      is_error: !ok,
      result: ok ? "" : r.error || "Antigravity berhenti dengan error.",
      session_id: r.conversation_id ?? s.conversation,
      duration_ms: Math.round((r.duration_seconds ?? 0) * 1000),
      num_turns: r.num_turns,
      ...(costUsd !== undefined ? { total_cost_usd: costUsd } : {}),
      modelUsage: { [modelKey]: { contextWindow: ctxWindow } },
    });
  }
}

function start(ctx: Ctx, key: string, cfg: Cfg): Session {
  const bin = findAgy();
  if (!bin) throw new Error("Antigravity belum terpasang.");
  const cwd = cfg.cwd && fs.existsSync(cfg.cwd) ? cfg.cwd : os.homedir();
  const sp = spawnable(bin, agyArgs(cfg));
  const child = spawn(sp.cmd, sp.args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
  const sk = skOf(key, ctx.windowId);
  const s: Session = { child, cfg: { ...cfg, cwd }, conversation: cfg.resume, stderr: "", texts: new Map() };
  sessions.set(sk, s);
  // Belum masuk: agy mencoba OAuth interaktif yang tidak bisa selesai tanpa terminal dan menunggu selamanya.
  // Hentikan prosesnya dan laporkan error yang jelas supaya panel menampilkan tombol Masuk.
  let authReported = false;
  const authWall = (text: string) => {
    if (authReported || !isAuthText(text)) return;
    authReported = true;
    authFailed = true;
    emitLine(ctx, key, { type: "result", subtype: "error_during_execution", is_error: true, result: "Antigravity: authentication required. Masuk dulu dengan akun Google (klik Masuk di panel).", session_id: s.conversation });
    killTree(child);
  };
  readline.createInterface({ input: child.stdout! }).on("line", (line) => {
    try {
      onEvent(ctx, key, s, JSON.parse(line));
    } catch {
      authWall(line); // baris bukan JSON: log / pesan auth
    }
  });
  child.stderr?.on("data", (b: Buffer) => {
    const t = b.toString("utf8");
    if (s.stderr.length < 8000) s.stderr += t;
    authWall(t);
  });
  child.stdin?.on("error", () => {});
  child.on("error", (e) => (s.stderr += e.message));
  child.on("close", (code, signal) => {
    if (sessions.get(sk) === s) sessions.delete(sk);
    ctx.emit("agent-done", { run_id: key, code: signal ? 130 : code, stderr: s.stderr.slice(0, 4000), replaced: sessions.has(sk) });
  });
  return s;
}

export async function agySend(ctx: Ctx, key: string, raw: Record<string, unknown>, content: unknown) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) throw new Error("Sesi tidak valid.");
  const text = (Array.isArray(content) ? content : [{ type: "text", text: String(content) }])
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { text?: string }) => b.text ?? "")
    .join("\n");
  if (!text.trim()) throw new Error("Antigravity belum menerima gambar; tulis pesan teks.");
  const cfg = sanitize(raw);
  const sk = skOf(key, ctx.windowId);
  let s = sessions.get(sk);
  // Model / effort / mode / folder berubah: mulai ulang proses dan lanjutkan percakapan yang sama.
  if (s && (s.cfg.model !== cfg.model || s.cfg.effort !== cfg.effort || s.cfg.mode !== cfg.mode || s.cfg.cwd !== (cfg.cwd && fs.existsSync(cfg.cwd) ? cfg.cwd : os.homedir()))) {
    const conv = s.conversation;
    agyClose(key, ctx.windowId);
    cfg.resume = conv ?? cfg.resume;
    s = undefined;
  }
  if (!s) {
    const stopped = stoppedConversations.get(sk);
    stoppedConversations.delete(sk);
    if (!cfg.resume && stopped) cfg.resume = stopped;
    s = start(ctx, key, cfg);
    // Daftar model dari status terakhir; hanya menjalankan `agy models` lagi bila belum ada dan belum ada tanda gagal masuk.
    const emitModels = (models: AgyModel[], commands: AgyCommand[]) =>
      emitLine(ctx, key, { type: "control_response", response: { subtype: "success", request_id: `init-${key}`, response: { models, commands } } });
    const cmdsPromise = discoverAgyCommands(ctx, cfg.cwd).catch(() => []);
    if (lastModels.length) void cmdsPromise.then((commands) => emitModels(lastModels, commands));
    else if (!authFailed) void Promise.all([agyModels(findAgy()), cmdsPromise]).then(([m, commands]) => (m.length > 0 || commands.length > 0) && emitModels(m, commands));
    else void cmdsPromise.then((commands) => commands.length > 0 && emitModels([], commands));
  }
  s.child.stdin?.write(JSON.stringify({ event: "user", message: { content: text } }) + "\n");
}

/** Muat daftar model Antigravity & slash commands/skills lebih awal agar panel langsung akurat. */
export async function agyWarm(ctx: Ctx, key: string, cfg: Record<string, unknown> = {}): Promise<void> {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) return;
  const force = cfg?.force === true;
  const cwd = typeof cfg?.cwd === "string" && cfg.cwd.trim() ? cfg.cwd : undefined;
  if (force || lastModels.length === 0) {
    const bin = findAgy();
    if (bin && (force || !authFailed)) {
      if (!inflightWarm) {
        inflightWarm = agyModels(bin).finally(() => {
          inflightWarm = null;
        });
      }
      await inflightWarm.catch(() => []);
    }
  }
  const commands = await discoverAgyCommands(ctx, cwd).catch(() => []);
  if (lastModels.length > 0 || commands.length > 0) {
    emitLine(ctx, key, {
      type: "control_response",
      response: { subtype: "success", request_id: `init-${key}`, response: { models: lastModels, commands } },
    });
  }
}

export function agyControl(key: string, msg: unknown, winId?: number): boolean {
  const sk = skOf(key, winId);
  const s = sessions.get(sk);
  if (!s) return false;
  const m = msg as { type?: string; request?: { subtype?: string } };
  if (m?.type === "control_request" && m.request?.subtype === "interrupt") {
    // agy tidak punya perintah interrupt: hentikan proses; percakapan dilanjutkan di proses berikutnya.
    // Sesi langsung dilepas supaya pesan yang dikirim sebelum proses benar-benar mati tidak hilang.
    sessions.delete(sk);
    if (s.conversation) stoppedConversations.set(sk, s.conversation);
    killTree(s.child);
    return true;
  }
  return false;
}

export function agyClose(key: string, winId?: number) {
  const sk = skOf(key, winId);
  const s = sessions.get(sk);
  if (!s) return;
  sessions.delete(sk);
  try {
    s.child.stdin?.end();
  } catch {
    /* sudah tertutup */
  }
  const t = setTimeout(() => killTree(s.child), 1500);
  s.child.once("close", () => clearTimeout(t));
}

export function killAllAgy() {
  for (const s of sessions.values()) killTree(s.child);
  sessions.clear();
}

const onceRuns = new Map<string, () => void>();

/** Satu permintaan tanpa percakapan (mode plan baca saja) lewat Antigravity `agy`. */
export function agyOnce(runId: string, cwd: string, prompt: string, binOverride?: string): Promise<string> {
  const bin = binOverride ?? findAgy();
  if (!bin) throw new Error("Antigravity belum terpasang.");
  const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const args = agyArgs({ cwd: dir, model: null, effort: null, mode: "plan", resume: null });
  const sp = spawnable(bin, args);
  return new Promise((resolve, reject) => {
    const child = spawn(sp.cmd, sp.args, { cwd: dir, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
    const MAX_STEP_TEXT_CHARS = 512 * 1024;
    const MAX_STEP_ENTRIES = 64;
    let text = "";
    const stepTexts = new Map<string, string>();
    let stderr = "";
    let settled = false;
    const finish = (err: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onceRuns.delete(runId);
      killTree(child);
      if (err) reject(err);
      else resolve(value ?? "");
    };
    onceRuns.set(runId, () => finish(new Error("Dibatalkan.")));
    const timer = setTimeout(() => finish(new Error("Antigravity tidak menjawab dalam 3 menit.")), 180_000);
    readline.createInterface({ input: child.stdout! }).on("line", (line) => {
      try {
        const ev = JSON.parse(line);
        if (ev.event === "step_update") {
          const u = ev.step_update ?? {};
          if (u.step_type === "agent_response") {
            const id = String(u.step_index ?? "0");
            if (u.text_delta) {
              if (!stepTexts.has(id) && stepTexts.size >= MAX_STEP_ENTRIES) {
                const oldest = stepTexts.keys().next().value;
                if (oldest !== undefined) stepTexts.delete(oldest);
              }
              const cur = stepTexts.get(id) ?? "";
              if (cur.length < MAX_STEP_TEXT_CHARS) {
                stepTexts.set(id, cur + String(u.text_delta).slice(0, MAX_STEP_TEXT_CHARS - cur.length));
              }
            }
            if (u.state === "DONE") {
              text = stepTexts.get(id) ?? text;
              stepTexts.delete(id);
            }
          }
        } else if (ev.event === "result") {
          const r = ev.result ?? {};
          if (r.status === "SUCCESS") finish(null, (text || [...stepTexts.values()].pop() || "").replace(/\n$/, ""));
          else finish(new Error(r.error || "Antigravity berhenti dengan error."));
        }
      } catch {
        if (isAuthText(line)) {
          authFailed = true;
          finish(new Error("Antigravity: authentication required. Masuk dulu dengan akun Google (klik Masuk di panel)."));
        }
      }
    });
    child.stderr?.on("data", (b: Buffer) => {
      const t = b.toString("utf8");
      if (stderr.length < 4000) stderr += t;
      if (isAuthText(t)) {
        authFailed = true;
        finish(new Error("Antigravity: authentication required. Masuk dulu dengan akun Google (klik Masuk di panel)."));
      }
    });
    child.on("error", (e) => finish(e));
    child.on("close", (code) => {
      if (!settled) {
        if (code === 0 && (text || stepTexts.size)) finish(null, (text || [...stepTexts.values()].pop() || "").replace(/\n$/, ""));
        else finish(new Error(stderr.trim() || `Antigravity keluar dengan kode ${code}.`));
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.write(JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");
    child.stdin?.end();
  });
}

export function agyOnceCancel(runId: string): boolean {
  const c = onceRuns.get(runId);
  c?.();
  return !!c;
}

export const _test = {
  setLastModels,
  getLastModels: () => lastModels,
  getModelEfforts: () => modelEfforts,
  clearCliCommandCache: () => cliCmdCache.clear(),
};
