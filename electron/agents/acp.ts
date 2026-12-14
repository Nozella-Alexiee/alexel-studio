// Agent Client Protocol (ACP): standar terbuka agen ↔ editor (JSON-RPC 2.0 per baris di stdio).
// Dipakai Gemini CLI dan agen ACP kustom. Event diterjemahkan ke format chat panel (stream-json Claude).

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { childEnv, findExecutable, killTree, runCapture, spawnable, type Ctx } from "../util";
import { captureNodeWorker, spawnNodeStdioWorker, type StdioProcessLike } from "../worker";
import type { AgentStatus } from "./index";
import { installedAgent } from "./install";
import { resolveMcpServersForAcp } from "./mcp";
import { LineRpc } from "./rpc";
import { formatSkillsMetadataPrompt, listSkillsAndCommands } from "./skills";

type Agent = "gemini" | "acp";

interface Launch {
  cmd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Skrip JS paket npm yang dijalankan lewat utilityProcess tanpa ELECTRON_RUN_AS_NODE. */
  nodeScript?: string;
  /** Windows .cmd lewat cmd.exe: argumen sudah di-quote sendiri. */
  verbatim?: boolean;
  /** Perintah asli (tanpa pembungkus cmd.exe) untuk cek versi. */
  probe?: { cmd: string; args: string[] };
  source: "extension" | "system";
  display: string;
}

/** Pecah string perintah ACP kustom menjadi [executable, ...argv] dengan dukungan kutip tanpa shell:true. */
export function tokenizeAcpCommand(raw: string): string[] {
  if (!raw || /[\0\r\n]/.test(raw)) return [];
  const out: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
        cur += raw[++i];
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\" && process.platform !== "win32" && i + 1 < raw.length) {
      cur += raw[++i];
      inToken = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inToken) {
        out.push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (quote !== null) return [];
  if (inToken) out.push(cur);
  return out;
}

/** Cara menjalankan agen: Gemini dari paket npm (Node bawaan Electron) atau dari PATH; ACP dari Pengaturan. */
export function launchFor(ctx: Ctx, agent: Agent, command?: string): Launch | null {
  if (agent === "gemini") {
    const inst = installedAgent(ctx, "gemini");
    if (inst) {
      return { cmd: inst.binary, nodeScript: inst.binary, args: ["--experimental-acp"], env: childEnv(), probe: { cmd: inst.binary, args: [] }, source: "extension", display: inst.binary };
    }
    const p = findExecutable("gemini");
    if (p) {
      const sp = spawnable(p, ["--experimental-acp"]);
      return { cmd: sp.cmd, args: sp.args, verbatim: sp.verbatim, env: childEnv(), probe: { cmd: p, args: [] }, source: "system", display: p };
    }
    return null;
  }
  const c = (command ?? "").trim();
  if (!c) return null;
  const argv = tokenizeAcpCommand(c);
  if (!argv.length || !argv[0]) return null;
  const rawBin = argv[0];
  const bin = path.isAbsolute(rawBin) || rawBin.includes("/") || rawBin.includes("\\") ? rawBin : (findExecutable(rawBin) ?? rawBin);
  const args = argv.slice(1);
  const sp = spawnable(bin, args);
  return { cmd: sp.cmd, args: sp.args, verbatim: sp.verbatim, env: childEnv(), probe: { cmd: bin, args }, source: "system", display: c };
}

function geminiLoggedIn(): boolean {
  const env = process.env;
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI) return true;
  return fs.existsSync(path.join(os.homedir(), ".gemini", "oauth_creds.json"));
}

export async function acpStatus(ctx: Ctx, agent: Agent, command?: string): Promise<AgentStatus> {
  const l = launchFor(ctx, agent, command);
  if (!l) return { installed: false, error: agent === "acp" ? "Isi perintah agen ACP di Pengaturan → Agen AI." : null };
  if (agent === "acp") return { installed: true, path: l.display, version: null, loggedIn: null, source: "system", error: null };
  const probe = l.probe ?? { cmd: l.cmd, args: [] };
  const v = l.nodeScript
    ? await captureNodeWorker(l.nodeScript, ["--version"], { timeoutMs: 20_000, serviceName: "Alexel Gemini Probe" }).catch(() => null)
    : await runCapture(probe.cmd, [...probe.args, "--version"], { timeoutMs: 20_000, env: l.env }).catch(() => null);
  if (!v?.success) return { installed: false, path: l.display, source: l.source, error: `Gemini ditemukan tapi gagal jalan${v?.stderr ? `: ${v.stderr.trim().slice(0, 200)}` : "."}` };
  return { installed: true, path: l.display, version: v.stdout.trim().split("\n").pop() ?? null, loggedIn: geminiLoggedIn(), source: l.source, error: null };
}

export async function acpLogout(_agent: Agent, _command?: string): Promise<{ ok: boolean; message: string }> {
  killAllAcp();
  return { ok: true, message: "Sesi ACP ditutup. Keluar akun dikelola oleh CLI agen terkait." };
}

// ---------------- Terjemahan event ----------------

const KIND_TOOL: Record<string, string> = { edit: "ApplyPatch", delete: "ApplyPatch", move: "ApplyPatch", execute: "Bash", read: "Read", search: "Grep", fetch: "WebFetch", think: "Task" };

/** tool_call ACP → input kartu alat (perintah, berkas, diff). */
export function toolInput(tc: any): Record<string, unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const raw = (tc?.rawInput ?? {}) as Record<string, unknown>;
  const diffs = ((tc?.content ?? []) as { type: string; path?: string; oldText?: string | null; newText?: string }[]).filter((c) => c.type === "diff");
  const loc = (tc?.locations ?? [])[0]?.path as string | undefined;
  const input: Record<string, unknown> = { title: tc?.title ?? "" };
  if (tc?.kind === "execute") input.command = (raw.command as string) ?? tc?.title ?? "";
  const file = diffs[0]?.path ?? loc ?? (raw.file_path as string) ?? (raw.path as string);
  if (file) input.file_path = file;
  if (diffs.length) {
    input.before = diffs[0].oldText ?? "";
    input.after = diffs[0].newText ?? "";
    if (diffs.length > 1) input.changes = diffs.map((d) => ({ path: d.path, kind: d.oldText == null ? "add" : "update" }));
  }
  return input;
}

const toolText = (tc: any): string => // eslint-disable-line @typescript-eslint/no-explicit-any
  ((tc?.content ?? []) as { type: string; content?: { type: string; text?: string } }[])
    .map((c) => (c.type === "content" && c.content?.type === "text" ? c.content.text ?? "" : ""))
    .filter(Boolean)
    .join("\n");

export interface AcpCommand {
  name: string;
  description: string;
  source: "cli" | "skill" | "command";
}

interface AcpCatalog {
  models: { value: string; displayName: string; description: string; isDefault?: boolean }[];
  modes: { id: string; label: string; hint: string }[];
  commands: AcpCommand[];
  defaultModel: string | null;
  defaultMode: string | null;
}

interface Session {
  ctx: Ctx;
  child: StdioProcessLike;
  rpc: LineRpc;
  agent: Agent;
  cfg: { cwd: string; model: string | null; mode: string | null; command: string | null };
  ready: Promise<void>;
  sessionId: string | null;
  defaultModel: string | null;
  defaultMode: string | null;
  msgId: string | null;
  text: string;
  tools: Set<string>;
  approvals: Map<string, { rpcId: number | string; options: { optionId: string; kind: string }[] }>;
  started: number;
  stderr: string;
  seq: number;
  busy: boolean;
  skillsInjected: boolean;
  aborted?: boolean;
  silentClose?: boolean;
}

/** Merge ACP CLI slash commands with local trusted Alexel skills/commands (deduplicated). */
export function discoverAcpCommands(
  ctx: Ctx,
  cwd?: string | null,
  cliCommands: { name: string; description: string }[] = []
): AcpCommand[] {
  const out: AcpCommand[] = [];
  const seen = new Set<string>();
  const add = (cmd: AcpCommand) => {
    const cleanName = cmd.name.trim().replace(/^\/+/, "");
    if (!cleanName || !/^[\w:/-]{1,64}$/.test(cleanName)) return;
    const key = cleanName.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name: cleanName, description: cmd.description.replace(/\s+/g, " ").trim().slice(0, 200), source: cmd.source });
  };

  for (const c of cliCommands) {
    add({ name: c.name, description: c.description, source: "cli" });
  }
  const { items } = listSkillsAndCommands(ctx, cwd);
  for (const item of items) {
    add({
      name: item.name,
      description: item.description,
      source: item.kind === "skill" ? "skill" : "command",
    });
  }
  return out;
}

/**
 * Progressive Disclosure Tier 1 for ACP sessions: prepends compact skill metadata (never full SKILL.md bodies)
 * before the first non-slash user prompt, leaving raw `/` commands untouched.
 */
export function prependAcpSkillsMetadata(
  ctx: Ctx,
  cwd: string,
  prompt: Record<string, unknown>[]
): { prompt: Record<string, unknown>[]; injected: boolean } {
  const firstText = prompt.find((p) => p.type === "text" && typeof p.text === "string")?.text as string | undefined;
  if (firstText && firstText.trimStart().startsWith("/")) {
    return { prompt, injected: false };
  }
  const meta = formatSkillsMetadataPrompt(ctx, cwd);
  if (!meta) return { prompt, injected: false };
  return {
    prompt: [{ type: "text", text: `<agent-skills-metadata>\n${meta}\n</agent-skills-metadata>` }, ...prompt],
    injected: true,
  };
}

const sessions = new Map<string, Session>();
const skOf = (key: string, winId?: number) => (winId && winId > 0 ? `w${winId}:${key}` : key);
const catalogCache = new Map<string, AcpCatalog>();
const sending = new Set<string>();
const emitLine = (ctx: Ctx, key: string, obj: unknown) => ctx.emit("agent-event", { run_id: key, line: JSON.stringify(obj) });
const catalogKey = (agent: Agent, cwd: string, command?: string | null) => `${agent}:${cwd}:${agent === "acp" ? (command ?? "") : ""}`;
const emitAcpCatalog = (ctx: Ctx, key: string, cat: AcpCatalog) =>
  emitLine(ctx, key, {
    type: "control_response",
    response: { subtype: "success", request_id: `init-${key}`, response: { models: cat.models, modes: cat.modes, commands: cat.commands } },
  });

function flushText(ctx: Ctx, key: string, s: Session) {
  if (s.msgId && s.text) emitLine(ctx, key, { type: "assistant", message: { id: s.msgId, content: [{ type: "text", text: s.text }] } });
  s.msgId = null;
  s.text = "";
}

function onUpdate(ctx: Ctx, key: string, s: Session, u: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (u?.sessionUpdate) {
    case "agent_message_chunk": {
      const t = u.content?.type === "text" ? u.content.text ?? "" : "";
      if (!t) return;
      if (!s.msgId) {
        s.msgId = `acp-${Date.now()}-${++s.seq}`;
        emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id: s.msgId } } });
      }
      s.text += t;
      emitLine(ctx, key, { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } } });
      return;
    }
    case "tool_call": {
      flushText(ctx, key, s);
      const id = String(u.toolCallId ?? `tool-${++s.seq}`);
      if (!s.tools.has(id)) {
        s.tools.add(id);
        emitLine(ctx, key, { type: "assistant", message: { id: `t-${id}`, content: [{ type: "tool_use", id, name: KIND_TOOL[u.kind] ?? (u.title || "Alat"), input: toolInput(u) }] } });
      }
      if (u.status === "completed" || u.status === "failed") emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: toolText(u), is_error: u.status === "failed" }] } });
      return;
    }
    case "tool_call_update": {
      const id = String(u.toolCallId ?? "");
      if (u.status === "completed" || u.status === "failed") emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: toolText(u), is_error: u.status === "failed" }] } });
      return;
    }
    case "plan": {
      flushText(ctx, key, s);
      const todos = (u.entries ?? []).map((e: { content: string; status: string }) => ({ content: e.content, status: e.status === "in_progress" ? "in_progress" : e.status }));
      emitLine(ctx, key, { type: "assistant", message: { id: `plan-${++s.seq}`, content: [{ type: "tool_use", id: `plan-${s.sessionId}`, name: "TodoWrite", input: { todos } }] } });
      return;
    }
    case "current_mode_update":
      s.cfg.mode = u.currentModeId ?? s.cfg.mode;
      return;
    case "available_commands_update": {
      // Slash command milik agen (Gemini: /memory, /tools, …): gabungkan dengan skills/commands terpercaya.
      const cliCommands = ((u.availableCommands ?? []) as { name?: unknown; description?: unknown }[])
        .filter((c) => typeof c?.name === "string" && /^\/?[\w:-]{1,60}$/.test(c.name as string))
        .map((c) => ({ name: (c.name as string).replace(/^\/+/, ""), description: String(c.description ?? "").slice(0, 200) }));
      const commands = discoverAcpCommands(ctx, s.cfg.cwd, cliCommands);
      const cKey = catalogKey(s.agent, s.cfg.cwd, s.cfg.command);
      const cached = catalogCache.get(cKey);
      if (cached) cached.commands = commands;
      emitLine(ctx, key, { type: "control_response", response: { subtype: "success", request_id: `cmds-${key}`, response: { commands } } });
      return;
    }
  }
}

function onRequest(ctx: Ctx, key: string, s: Session, id: number | string, method: string, p: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (method === "session/request_permission") {
    flushText(ctx, key, s);
    const tc = p.toolCall ?? {};
    const reqId = `acp-${id}`;
    const options = (p.options ?? []) as { optionId: string; name: string; kind: string }[];
    s.approvals.set(reqId, { rpcId: id, options });
    const toolId = String(tc.toolCallId ?? "");
    if (toolId && !s.tools.has(toolId)) {
      s.tools.add(toolId);
      emitLine(ctx, key, { type: "assistant", message: { id: `t-${toolId}`, content: [{ type: "tool_use", id: toolId, name: KIND_TOOL[tc.kind] ?? (tc.title || "Alat"), input: toolInput(tc) }] } });
    }
    emitLine(ctx, key, {
      type: "control_request",
      request_id: reqId,
      request: { subtype: "can_use_tool", tool_name: KIND_TOOL[tc.kind] ?? (tc.title || "Alat"), tool_use_id: toolId || undefined, input: toolInput(tc), permission_suggestions: options.some((o) => o.kind === "allow_always") ? [{ type: "acp", scope: "always" }] : [] },
    });
    return;
  }
  s.rpc.respondError(id, "Tidak didukung oleh Alexel Studio.");
}

async function start(ctx: Ctx, key: string, agent: Agent, cfg: Session["cfg"], command?: string): Promise<Session> {
  const l = launchFor(ctx, agent, command);
  if (!l) throw new Error(agent === "acp" ? "Isi perintah agen ACP di Pengaturan → Agen AI." : "Gemini belum terpasang.");
  const cwd = cfg.cwd && fs.existsSync(cfg.cwd) ? cfg.cwd : os.homedir();
  const child: StdioProcessLike = l.nodeScript
    ? spawnNodeStdioWorker(l.nodeScript, l.args, { cwd, serviceName: "Alexel Gemini ACP" })
    : spawn(l.cmd, l.args, { cwd, env: l.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: l.verbatim });
  const s = { ctx, child, agent, cfg: { ...cfg, cwd }, sessionId: null, defaultModel: null, defaultMode: null, msgId: null, text: "", tools: new Set(), approvals: new Map(), started: Date.now(), stderr: "", seq: 0, busy: false, skillsInjected: false } as unknown as Session;
  s.rpc = new LineRpc(child, { onNotify: (m, p) => m === "session/update" && (!s.sessionId || p?.sessionId === s.sessionId) && onUpdate(ctx, key, s, p.update), onRequest: (id, m, p) => onRequest(ctx, key, s, id, m, p) }, true);
  const sk = skOf(key, ctx.windowId);
  sessions.set(sk, s);
  child.stderr?.on("data", (b: Buffer) => {
    if (s.stderr.length < 8000) s.stderr += b.toString("utf8");
  });
  child.on("error", (e) => (s.stderr += e.message));
  child.on("close", (code, signal) => {
    s.busy = false;
    if (sessions.get(sk) === s) sessions.delete(sk);
    if (!s.silentClose) {
      ctx.emit("agent-done", { run_id: key, code: s.aborted || signal ? 130 : code, stderr: s.stderr.slice(0, 4000), replaced: sessions.has(sk) });
    }
  });
  s.ready = (async () => {
    await s.rpc.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000);
    const mcpServers = await resolveMcpServersForAcp(ctx, cwd);
    const res = await s.rpc.request<any>("session/new", { cwd, mcpServers }, 120_000); // eslint-disable-line @typescript-eslint/no-explicit-any
    s.sessionId = res.sessionId;
    const rawModels = (res.models?.availableModels ?? []) as { modelId: string; name: string; description?: string }[];
    const rawModes = (res.modes?.availableModes ?? []) as { id: string; name: string; description?: string }[];
    s.defaultModel = res.models?.currentModelId ?? rawModels[0]?.modelId ?? null;
    s.defaultMode = res.modes?.currentModeId ?? rawModes[0]?.id ?? null;
    const catalog: AcpCatalog = {
      models: rawModels.map((m) => ({
        value: m.modelId,
        displayName: m.name,
        description: m.description ?? "",
        ...(s.defaultModel && m.modelId === s.defaultModel ? { isDefault: true } : {}),
      })),
      modes: rawModes.map((m) => ({ id: m.id, label: m.name, hint: m.description ?? "" })),
      commands: discoverAcpCommands(ctx, cwd),
      defaultModel: s.defaultModel,
      defaultMode: s.defaultMode,
    };
    catalogCache.set(catalogKey(agent, cwd, cfg.command), catalog);
    emitAcpCatalog(ctx, key, catalog);
    emitLine(ctx, key, { type: "system", subtype: "init", session_id: s.sessionId, model: res.models?.currentModelId ?? agent });
    const wantModel = s.cfg.model;
    const wantMode = s.cfg.mode;
    if (wantModel && (!rawModels.length || rawModels.some((m) => m.modelId === wantModel))) await s.rpc.request("session/set_model", { sessionId: s.sessionId, modelId: wantModel }, 30_000).catch(() => {});
    if (wantMode && (!rawModes.length || rawModes.some((m) => m.id === wantMode))) await s.rpc.request("session/set_mode", { sessionId: s.sessionId, modeId: wantMode }, 30_000).catch(() => {});
  })();
  s.ready.catch((e) => {
    s.stderr += String(e?.message ?? e);
    if (sessions.get(sk) === s) sessions.delete(sk);
    killTree(child);
  });
  return s;
}

function toPrompt(content: unknown) {
  const out: Record<string, unknown>[] = [];
  for (const b of (Array.isArray(content) ? content : [{ type: "text", text: String(content) }]) as { type: string; text?: string; source?: { media_type: string; data: string } }[]) {
    if (b.type === "text" && typeof b.text === "string") out.push({ type: "text", text: b.text });
    else if (b.type === "image" && b.source) out.push({ type: "image", mimeType: b.source.media_type, data: b.source.data });
  }
  if (!out.length) throw new Error("Pesan kosong.");
  return out;
}

export async function acpSend(ctx: Ctx, agent: Agent, key: string, raw: Record<string, unknown>, content: unknown) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) throw new Error("Sesi tidak valid.");
  const sk = skOf(key, ctx.windowId);
  if (sending.has(sk) || sessions.get(sk)?.busy) {
    throw new Error("Agen sedang memproses pesan sebelumnya. Tunggu selesai atau hentikan dulu.");
  }
  const prompt = toPrompt(content);
  const rawCmd = agent === "acp" && typeof raw.command === "string" ? raw.command.trim() || null : null;
  const rawCwd = typeof raw.cwd === "string" ? raw.cwd : "";
  const normCwd = rawCwd && fs.existsSync(rawCwd) ? rawCwd : os.homedir();
  const cfg = { cwd: normCwd, model: typeof raw.model === "string" && raw.model !== "default" ? raw.model : null, mode: typeof raw.mode === "string" && raw.mode !== "default" ? raw.mode : null, command: rawCmd };
  sending.add(sk);
  try {
    let s = sessions.get(sk);
    if (s && (s.cfg.cwd !== normCwd || (agent === "acp" && s.cfg.command !== rawCmd))) {
      acpClose(key, ctx.windowId);
      s = undefined;
    }
    const reused = !!s;
    if (!s) s = await start(ctx, key, agent, cfg, rawCmd ?? undefined);
    try {
      await s.ready;
    } catch (e) {
      if (sessions.get(sk) === s) sessions.delete(sk);
      throw new Error(authHint(e), { cause: e });
    }
    if (sessions.get(sk) !== s) throw new Error("Sesi ACP sudah ditutup.");
    if (reused) {
      if (cfg.model !== s.cfg.model) {
        const targetModel = cfg.model ?? s.defaultModel;
        if (targetModel) await s.rpc.request("session/set_model", { sessionId: s.sessionId, modelId: targetModel }, 30_000).catch(() => {});
      }
      if (cfg.mode !== s.cfg.mode) {
        const targetMode = cfg.mode ?? s.defaultMode;
        if (targetMode) await s.rpc.request("session/set_mode", { sessionId: s.sessionId, modeId: targetMode }, 30_000).catch(() => {});
      }
      s.cfg = { ...s.cfg, model: cfg.model, mode: cfg.mode };
    }
    s.busy = true;
    s.started = Date.now();
    s.tools.clear();
    const sess = s;
    let promptToSend = prompt;
    if (!sess.skillsInjected) {
      const augmented = prependAcpSkillsMetadata(ctx, sess.cfg.cwd, prompt);
      promptToSend = augmented.prompt;
      if (augmented.injected) sess.skillsInjected = true;
    }
    void sess.rpc
      .request<{ stopReason?: string }>("session/prompt", { sessionId: sess.sessionId, prompt: promptToSend })
      .then((r) => {
        flushText(ctx, key, sess);
        const cancelled = r?.stopReason === "cancelled";
        emitLine(ctx, key, { type: "result", subtype: cancelled ? "error_during_execution" : "success", is_error: cancelled, result: cancelled ? "interrupted" : "", session_id: sess.sessionId, duration_ms: Date.now() - sess.started });
      })
      .catch((e) => {
        flushText(ctx, key, sess);
        emitLine(ctx, key, { type: "result", subtype: "error_during_execution", is_error: true, result: authHint(e), session_id: sess.sessionId, duration_ms: Date.now() - sess.started });
      })
      .finally(() => {
        sess.busy = false;
      });
  } finally {
    sending.delete(sk);
  }
}

/** Siapkan katalog model & mode ACP sebelum pesan pertama tanpa memunculkan error jika belum masuk/lambat. */
export async function acpWarm(ctx: Ctx, agent: Agent, key: string, raw: Record<string, unknown> = {}): Promise<void> {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) return;
  const force = raw.force === true;
  const rawCmd = agent === "acp" && typeof raw.command === "string" ? raw.command.trim() || null : null;
  const rawCwd = typeof raw.cwd === "string" ? raw.cwd : "";
  const normCwd = rawCwd && fs.existsSync(rawCwd) ? rawCwd : os.homedir();
  const cKey = catalogKey(agent, normCwd, rawCmd);

  if (!force) {
    const cached = catalogCache.get(cKey);
    if (cached) {
      emitAcpCatalog(ctx, key, cached);
      return;
    }
  }

  if (!launchFor(ctx, agent, rawCmd ?? undefined)) return;
  if (agent === "gemini" && !force && !geminiLoggedIn()) return;

  const cfg = {
    cwd: normCwd,
    model: typeof raw.model === "string" && raw.model !== "default" ? raw.model : null,
    mode: typeof raw.mode === "string" && raw.mode !== "default" ? raw.mode : null,
    command: rawCmd,
  };

  const sk = skOf(key, ctx.windowId);
  let s = sessions.get(sk);
  if (s && (s.agent !== agent || s.cfg.cwd !== normCwd || (agent === "acp" && s.cfg.command !== rawCmd))) {
    if (s.busy) return;
    s.silentClose = true;
    acpClose(key, ctx.windowId);
    s = undefined;
  } else if (s && force) {
    if (s.busy) {
      const cached = catalogCache.get(cKey);
      if (cached) emitAcpCatalog(ctx, key, cached);
      return;
    }
    s.silentClose = true;
    acpClose(key, ctx.windowId);
    s = undefined;
  }

  let startedHere = false;
  if (!s) {
    try {
      s = await start(ctx, key, agent, cfg, rawCmd ?? undefined);
      startedHere = true;
    } catch {
      return;
    }
  }
  try {
    await s.ready;
    const cached = catalogCache.get(cKey);
    if (cached) emitAcpCatalog(ctx, key, cached);
  } catch {
    if (startedHere) {
      s.silentClose = true;
      if (sessions.get(sk) === s) sessions.delete(sk);
      killTree(s.child);
    }
  }
}

const authHint = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return /auth|login|credential|api key/i.test(m) ? `${m}\n\nKamu perlu masuk dulu. Klik **Masuk** di panel.` : m;
};

export function acpControl(key: string, msg: unknown, winId?: number): boolean {
  const sk = skOf(key, winId);
  const s = sessions.get(sk);
  if (!s) return false;
  const m = msg as { type?: string; request?: { subtype?: string; mode?: string; model?: string }; response?: { request_id?: string; response?: { behavior?: string; updatedPermissions?: unknown[] } } };
  if (m?.type === "control_response") {
    const a = s.approvals.get(String(m.response?.request_id ?? ""));
    if (!a) return false;
    s.approvals.delete(String(m.response?.request_id));
    const r = m.response?.response ?? {};
    const want = r.behavior !== "allow" ? ["reject_once", "reject_always"] : Array.isArray(r.updatedPermissions) && r.updatedPermissions.length ? ["allow_always", "allow_once"] : ["allow_once", "allow_always"];
    const opt = want.map((k) => a.options.find((o) => o.kind === k)).find(Boolean);
    s.rpc.respond(a.rpcId, opt ? { outcome: { outcome: "selected", optionId: opt.optionId } } : { outcome: { outcome: "cancelled" } });
    return true;
  }
  if (m?.type === "control_request") {
    const sub = m.request?.subtype;
    if (sub === "interrupt") {
      if (s.sessionId) s.rpc.notify("session/cancel", { sessionId: s.sessionId });
      else {
        s.aborted = true;
        s.busy = false;
        sessions.delete(sk);
        emitLine(s.ctx, key, { type: "result", subtype: "error_during_execution", is_error: true, result: "interrupted", session_id: null, duration_ms: Date.now() - s.started });
        killTree(s.child);
      }
      return true;
    }
    if (sub === "set_model" && m.request?.model) {
      s.cfg.model = m.request.model === "default" ? null : m.request.model;
      const targetModel = s.cfg.model ?? s.defaultModel;
      if (s.sessionId && targetModel) void s.rpc.request("session/set_model", { sessionId: s.sessionId, modelId: targetModel }, 30_000).catch(() => {});
      return true;
    }
    if (sub === "set_permission_mode" && m.request?.mode) {
      s.cfg.mode = m.request.mode === "default" ? null : m.request.mode;
      const targetMode = s.cfg.mode ?? s.defaultMode;
      if (s.sessionId && targetMode) void s.rpc.request("session/set_mode", { sessionId: s.sessionId, modeId: targetMode }, 30_000).catch(() => {});
      return true;
    }
    return false;
  }
  return false;
}

export function acpClose(key: string, winId?: number) {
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

export function killAllAcp() {
  for (const s of sessions.values()) killTree(s.child);
  sessions.clear();
}

/** Masuk lewat metode autentikasi ACP pertama (Gemini: login Google di browser). */
export async function acpLogin(ctx: Ctx, agent: Agent, command?: string): Promise<string> {
  const l = launchFor(ctx, agent, command);
  if (!l) throw new Error("Agen belum terpasang.");
  const child: StdioProcessLike = l.nodeScript
    ? spawnNodeStdioWorker(l.nodeScript, l.args, { cwd: os.homedir(), serviceName: "Alexel Gemini Login" })
    : spawn(l.cmd, l.args, { cwd: os.homedir(), env: l.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments: l.verbatim });
  const rpc = new LineRpc(child, { onNotify: () => {}, onRequest: (id) => rpc.respondError(id, "Tidak didukung.") }, true);
  try {
    const init = await rpc.request<{ authMethods?: { id: string; name: string }[] }>("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000);
    const method = init.authMethods?.find((m) => /oauth|google|login/i.test(`${m.id} ${m.name}`)) ?? init.authMethods?.[0];
    if (!method) throw new Error("Agen ini tidak menyediakan cara masuk.");
    await rpc.request("authenticate", { methodId: method.id }, 5 * 60_000);
    return method.name;
  } finally {
    killTree(child);
  }
}

const onceRuns = new Map<string, () => void>();

/** Satu permintaan baca saja lewat ACP (Gemini / ACP kustom), tanpa mengubah berkas. */
export async function acpOnce(ctx: Ctx, agent: Agent, runId: string, cwd: string, prompt: string, command?: string): Promise<string> {
  const l = launchFor(ctx, agent, command);
  if (!l) throw new Error(agent === "acp" ? "Isi perintah agen ACP di Pengaturan → Agen AI." : "Gemini belum terpasang.");
  const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const child: StdioProcessLike = l.nodeScript
    ? spawnNodeStdioWorker(l.nodeScript, l.args, { cwd: dir, serviceName: "Alexel Gemini ACP" })
    : spawn(l.cmd, l.args, { cwd: dir, env: l.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: l.verbatim });
  let text = "";
  let stderr = "";
  child.stderr?.on("data", (b: Buffer) => {
    if (stderr.length < 4000) stderr += b.toString("utf8");
  });
  let sessionId = "";
  const rpc = new LineRpc(
    child,
    {
      onNotify: (m, p) => {
        if (m !== "session/update") return;
        if (sessionId && p?.sessionId && p.sessionId !== sessionId) return;
        const u = p?.update;
        if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && typeof u.content.text === "string") {
          text += u.content.text;
        }
      },
      onRequest: (id, method) => {
        if (method === "session/request_permission") rpc.respond(id, { outcome: { outcome: "cancelled" } });
        else rpc.respondError(id, "Tidak didukung.");
      },
    },
    true
  );

  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortPromise = new Promise<never>((_res, rej) => {
    onceRuns.set(runId, () => {
      cancelled = true;
      killTree(child);
      rej(new Error("Dibatalkan."));
    });
    timer = setTimeout(() => {
      killTree(child);
      rej(new Error("Agen ACP tidak menjawab dalam 3 menit."));
    }, 180_000);
  });

  try {
    const work = (async () => {
      await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000);
      const res = await rpc.request<{ sessionId: string }>("session/new", { cwd: dir, mcpServers: [] }, 60_000);
      sessionId = res.sessionId;
      await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] }, 180_000);
      return text;
    })();
    work.catch(() => {});
    abortPromise.catch(() => {});
    return await Promise.race([work, abortPromise]);
  } catch (e) {
    if (cancelled) throw new Error("Dibatalkan.", { cause: e });
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(stderr.trim() && !msg.includes(stderr.trim()) ? `${msg}: ${stderr.trim().slice(0, 300)}` : authHint(e), { cause: e });
  } finally {
    clearTimeout(timer);
    onceRuns.delete(runId);
    killTree(child);
  }
}

export function acpOnceCancel(runId: string): boolean {
  const c = onceRuns.get(runId);
  c?.();
  return !!c;
}

export const _test = { sessions, catalogCache };
