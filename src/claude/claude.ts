// Percakapan & manajemen multi-tab sesi agen AI (Claude Code, Codex, Gemini, Antigravity, ACP, BYOK).
// Setiap tab memiliki kunci sesi (`chatKey`), riwayat pesan, checkpoint, dan opsi isolasi Git Worktree
// yang bisa berjalan paralel di latar belakang.

import { create } from "zustand";
import * as A from "../app/actions";
import { runInTerminal, shellExe } from "../app/run";
import * as docs from "../editor/documents";
import { tl } from "../i18n";
import { api, errMsg, on } from "../lib/ipc";
import { basename, join, relative, uiPath } from "../lib/paths";
import type { ClaudeContent, ClaudeModel, ClaudePermMode } from "../lib/types";
import { activeTab, ask, confirmDialog, getState, newChatKey, setLayout, setState, toast, useStore, type ChatMessage, type ChatTool, type Problem } from "../state/store";
import { byokCompact, byokGetConfig, exthostChatInvoke, worktreeCreate, worktreeDiff, worktreeRemove, type ActiveAgentId, type WorktreeInfo } from "./agentIpc";
import { claudeModesAvailable, effortLevelsFor, selectedModel } from "./options";
import { agentMeta, BYOK_MODES, type AgentSessionTab, type ComposerImage, type QueuedPrompt } from "./types";

export { agentMeta, BYOK_MODES };
export type { ActiveAgentId, AgentSessionTab, ComposerImage, QueuedPrompt, WorktreeInfo };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- batas protokol eksternal, divalidasi di tempat
type Wire = any;

// ---------------- Multi-Tab Session Store ----------------

let tabCounter = 1;

function globalChoiceFor(agent: ActiveAgentId): { model: string; effort: string; mode: string } {
  const st = getState()?.settings;
  if (!st) return { model: "default", effort: "auto", mode: "default" };
  if (agent === "claude") return { model: st.claudeModel, effort: st.claudeEffort, mode: st.claudeMode };
  const p = st.agentPrefs?.[agent] ?? {};
  return { model: p.model ?? "default", effort: p.effort ?? "auto", mode: p.mode ?? agentMeta(agent).caps.modes[0]?.id ?? "default" };
}

let sessionsReady = false;

function cachedModelsFor(agent: ActiveAgentId): ClaudeModel[] {
  return sessionsReady ? (useAgentSessions.getState().modelsByAgent[agent] ?? []) : [];
}

function cachedModesFor(agent: ActiveAgentId): { id: string; label: string; hint: string }[] {
  return sessionsReady ? (useAgentSessions.getState().modesByAgent[agent] ?? []) : [];
}

function cachedCommandsFor(agent: ActiveAgentId): { name: string; description: string; source?: string }[] {
  return sessionsReady ? (useAgentSessions.getState().commandsByAgent[agent] ?? []) : [];
}

function agentInfoEfforts(agent: ActiveAgentId): string[] | undefined {
  const s = getState();
  return agent === "claude" ? (s.claude?.efforts ?? s.agentStatus.claude?.efforts) : s.agentStatus[agent]?.efforts;
}

function makeTab(opts: { key?: string; title?: string; agent?: ActiveAgentId; worktree?: WorktreeInfo | null; byokProfileId?: string | null; mode?: string; model?: string; effort?: string } = {}): AgentSessionTab {
  const key = opts.key || newChatKey();
  const agent = opts.agent ?? (getState().settings.agent as ActiveAgentId);
  const def = globalChoiceFor(agent);
  return {
    key,
    title: opts.title?.trim() || tl("Sesi {n}", { n: tabCounter++ }),
    agent,
    byokProfileId: opts.byokProfileId ?? null,
    worktree: opts.worktree ?? null,
    mode: opts.mode ?? def.mode,
    model: opts.model ?? def.model,
    effort: opts.effort ?? def.effort,
    draftText: "",
    draftImages: [],
    queue: [],
    chat: [],
    chatRunning: false,
    chatSession: null,
    chatHistoryOpen: false,
    chatTouched: {},
    chatUsage: null,
    claudeModels: cachedModelsFor(agent),
    claudeUltracodeAvailable: false,
    claudeFastInfo: null,
    claudeActiveModel: null,
    claudeCommands: cachedCommandsFor(agent),
    agentModes: cachedModesFor(agent),
    pendingNote: null,
    unread: false,
    hasPendingPerm: false,
    createdAt: Date.now(),
  };
}

interface AgentSessionsStore {
  tabs: AgentSessionTab[];
  activeTabKey: string;
  byokProfileId: string | null;
  byokProfileName: string | null;
  byokProvider: string | null;
  byokBaseUrl: string | null;
  modelsByAgent: Partial<Record<ActiveAgentId, ClaudeModel[]>>;
  modesByAgent: Partial<Record<ActiveAgentId, { id: string; label: string; hint: string }[]>>;
  commandsByAgent: Partial<Record<ActiveAgentId, { name: string; description: string; source?: string }[]>>;
  modelsRefreshing: boolean;
  queuePaused: boolean;
}

const initialKey = getState()?.chatKey ?? "c0";
export const useAgentSessions = create<AgentSessionsStore>(() => ({
  tabs: [makeTab({ key: initialKey, agent: (getState()?.settings?.agent ?? "claude") as ActiveAgentId })],
  activeTabKey: initialKey,
  byokProfileId: null,
  byokProfileName: null,
  byokProvider: null,
  byokBaseUrl: null,
  modelsByAgent: {},
  modesByAgent: {},
  commandsByAgent: {},
  modelsRefreshing: false,
  queuePaused: false,
}));
sessionsReady = true;

let syncingStore = false;
let lastObservedRoot = getState()?.root ?? null;
let lastObservedAgent: string = getState()?.settings?.agent ?? "claude";

const keyAliases = new Map<string, string>();
const drainingTabs = new Set<string>();

function resolveTabKey(key: string): string {
  let cur = key;
  const seen = new Set<string>();
  while (keyAliases.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    cur = keyAliases.get(cur)!;
  }
  return cur;
}

function findTab(key: string): AgentSessionTab | undefined {
  const resolved = resolveTabKey(key);
  return useAgentSessions.getState().tabs.find((t) => t.key === resolved);
}

export function activeSessionTab(): AgentSessionTab {
  const st = useAgentSessions.getState();
  return st.tabs.find((t) => t.key === st.activeTabKey) ?? st.tabs[0];
}

function syncMainStoreFromTab(tab: AgentSessionTab) {
  syncingStore = true;
  try {
    setState((s) => ({
      chat: tab.chat,
      chatKey: tab.key,
      chatRunning: tab.chatRunning ? tab.key : null,
      chatSession: tab.chatSession,
      chatHistoryOpen: tab.chatHistoryOpen,
      chatTouched: tab.chatTouched,
      chatUsage: tab.chatUsage,
      claudeModels: tab.claudeModels,
      claudeUltracodeAvailable: tab.claudeUltracodeAvailable,
      claudeFastInfo: tab.claudeFastInfo,
      claudeActiveModel: tab.claudeActiveModel,
      claudeCommands: tab.claudeCommands,
      agentModes: tab.agentModes,
      settings: tab.agent !== s.settings.agent ? { ...s.settings, agent: tab.agent as typeof s.settings.agent } : s.settings,
    }));
    lastObservedAgent = tab.agent;
  } finally {
    syncingStore = false;
  }
}

function patchTab(key: string, patch: Partial<AgentSessionTab> | ((t: AgentSessionTab) => Partial<AgentSessionTab>)) {
  let updated: AgentSessionTab | null = null;
  useAgentSessions.setState((st) => ({
    tabs: st.tabs.map((t) => {
      if (t.key !== key) return t;
      const p = typeof patch === "function" ? patch(t) : patch;
      updated = { ...t, ...p };
      return updated;
    }),
  }));
  if (updated && useAgentSessions.getState().activeTabKey === key) {
    const tab = updated as AgentSessionTab;
    syncingStore = true;
    try {
      setState({
        chat: tab.chat,
        chatKey: tab.key,
        chatRunning: tab.chatRunning ? tab.key : null,
        chatSession: tab.chatSession,
        chatHistoryOpen: tab.chatHistoryOpen,
        chatTouched: tab.chatTouched,
        chatUsage: tab.chatUsage,
        claudeModels: tab.claudeModels,
        claudeUltracodeAvailable: tab.claudeUltracodeAvailable,
        claudeFastInfo: tab.claudeFastInfo,
        claudeActiveModel: tab.claudeActiveModel,
        claudeCommands: tab.claudeCommands,
        agentModes: tab.agentModes,
      });
    } finally {
      syncingStore = false;
    }
  }
}

// Pantau perubahan project (`root`) atau pergantian agen eksternal dari Pengaturan/Ekstensi.
useStore.subscribe((s) => {
  if (syncingStore) return;
  if (s.root !== lastObservedRoot) {
    lastObservedRoot = s.root;
    lastObservedAgent = s.settings.agent;
    const prevTabs = useAgentSessions.getState().tabs;
    for (const t of prevTabs) {
      const c = convs.get(t.key);
      if (c) c.closing = true;
      void api.agentClose(t.agent, t.key).catch(() => {});
      convs.delete(t.key);
      warmed.delete(t.key);
    }
    tabCounter = 1;
    const fresh = makeTab({ key: s.chatKey, agent: s.settings.agent as ActiveAgentId });
    useAgentSessions.setState({ tabs: [fresh], activeTabKey: fresh.key });
    return;
  }
  if (s.settings.agent !== lastObservedAgent) {
    lastObservedAgent = s.settings.agent;
    const cur = activeSessionTab();
    const nextAgent = s.settings.agent as ActiveAgentId;
    if (cur && cur.agent !== nextAgent) {
      const def = globalChoiceFor(nextAgent);
      warmed.delete(cur.key);
      patchTab(cur.key, {
        agent: nextAgent,
        mode: def.mode,
        model: def.model,
        effort: def.effort,
        claudeModels: cachedModelsFor(nextAgent),
        claudeCommands: cachedCommandsFor(nextAgent),
        claudeActiveModel: null,
        agentModes: cachedModesFor(nextAgent),
        chatSession: null,
      });
      void warmClaude({ tabKey: cur.key });
    }
  }
});

export function effectiveCwd(key?: string): string {
  const tab = key ? findTab(key) : activeSessionTab();
  return tab?.worktree?.path || getState().root || "";
}

export async function refreshByokMeta() {
  try {
    const pub = await byokGetConfig();
    const prof = pub.profiles.find((p) => p.id === pub.activeProfileId) ?? pub.profiles[0] ?? null;
    useAgentSessions.setState({
      byokProfileId: prof?.id ?? null,
      byokProfileName: prof?.name ?? null,
      byokProvider: prof?.provider ?? null,
      byokBaseUrl: prof?.baseUrl || null,
    });
  } catch {
    /* abaikan bila backend belum siap */
  }
}

export function switchAgentTab(key: string) {
  const tab = findTab(key);
  if (!tab) return;
  useAgentSessions.setState((st) => ({
    activeTabKey: key,
    tabs: st.tabs.map((t) => (t.key === key ? { ...t, unread: false } : t)),
  }));
  syncMainStoreFromTab({ ...tab, unread: false });
  if (!getState().agentStatus[tab.agent]) void detectAgent(tab.agent);
  void warmClaude();
}

export function createAgentTab(opts: { agent?: ActiveAgentId; title?: string; worktree?: WorktreeInfo | null; byokProfileId?: string | null } = {}): string {
  const cur = activeSessionTab();
  const tab = makeTab({
    agent: opts.agent ?? cur?.agent ?? (getState().settings.agent as ActiveAgentId),
    title: opts.title,
    worktree: opts.worktree ?? null,
    byokProfileId: opts.byokProfileId ?? null,
  });
  useAgentSessions.setState((st) => ({ tabs: [...st.tabs, tab], activeTabKey: tab.key }));
  syncMainStoreFromTab(tab);
  void warmClaude();
  return tab.key;
}

export async function createWorktreeTab(label?: string): Promise<string | null> {
  const root = getState().root;
  if (!root) {
    toast(tl("Buka folder project dulu."), "info");
    return null;
  }
  try {
    const wt = await worktreeCreate(root, label);
    const title = label?.trim() || wt.branch.replace(/^alexel\//, "").slice(0, 24);
    const key = createAgentTab({ title, worktree: wt });
    toast(tl("Worktree siap: {branch}", { branch: wt.branch }), "success");
    return key;
  } catch (e) {
    toast(errMsg(e), "error");
    return null;
  }
}

export function updateTabWorktree(key: string, worktree: WorktreeInfo | null) {
  patchTab(key, { worktree });
}

export function renameAgentTab(key: string, title: string) {
  const clean = title.trim().slice(0, 40);
  if (clean) patchTab(key, { title: clean });
}

export function setTabDraft(key: string, patch: { draftText?: string; draftImages?: ComposerImage[] }) {
  patchTab(key, patch);
}

export function insertIntoComposer(snippet: string) {
  const tab = activeSessionTab();
  if (!tab) return;
  const cur = tab.draftText ?? "";
  const trimmed = snippet.trim();
  if (!trimmed) return;
  const next = cur.includes(trimmed) ? cur : `${cur}${cur && !cur.endsWith(" ") ? " " : ""}${snippet}`;
  patchTab(tab.key, { draftText: next });
}

export function enqueuePrompt(key: string, item: Omit<QueuedPrompt, "id">): string {
  const id = `q${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  patchTab(key, (t) => ({ queue: [...t.queue, { ...item, id }] }));
  const ws = effectiveCwd(key);
  const tab = findTab(key);
  if (ws) {
    void api
      .agentQueueEnqueue({
        id,
        workspace: ws,
        tabKey: key,
        agent: tab?.agent ?? getState().settings.agent,
        prompt: item.text,
        includeFile: item.includeFile,
        includeSelection: item.includeSelection,
      })
      .catch(() => {});
  }
  return id;
}

export function removeQueuedPrompt(key: string, id: string): QueuedPrompt | null {
  const tab = findTab(key);
  const hit = tab?.queue.find((q) => q.id === id) ?? null;
  if (hit) {
    patchTab(key, (t) => ({ queue: t.queue.filter((q) => q.id !== id) }));
    const ws = effectiveCwd(key);
    if (ws) void api.agentQueueRemove(ws, id).catch(() => {});
  }
  return hit;
}

export function toggleQueuePause(key?: string) {
  const next = !useAgentSessions.getState().queuePaused;
  useAgentSessions.setState({ queuePaused: next });
  const ws = effectiveCwd(key ?? activeSessionTab().key);
  if (ws) void api.agentQueuePause(ws, next).catch(() => {});
  if (!next) scheduleQueueDrain(key ?? activeSessionTab().key);
}

export function clearQueuedPrompts(key: string) {
  patchTab(key, { queue: [] });
  const ws = effectiveCwd(key);
  if (ws) void api.agentQueueClear(ws, { includeActive: true, tabKey: resolveTabKey(key) }).catch(() => {});
}

export async function hydrateWorkspaceQueue(workspace: string, targetTabKey?: string) {
  if (!workspace) return;
  try {
    const res = await api.agentQueueList(workspace);
    useAgentSessions.setState({ queuePaused: !!res.paused });
    const pending = res.tasks.filter((t) => t.status === "queued" || t.status === "paused");
    if (!pending.length) return;
    const target = (targetTabKey ? findTab(targetTabKey) : null) ?? activeSessionTab();
    if (!target) return;
    const existingIds = new Set(target.queue.map((q) => q.id));
    const restored: QueuedPrompt[] = pending
      .filter((t) => !existingIds.has(t.id) && (!t.tabKey || !targetTabKey || t.tabKey === target.key || !findTab(t.tabKey)))
      .map((t) => ({
        id: t.id,
        text: t.prompt,
        includeFile: !!t.includeFile,
        includeSelection: !!t.includeSelection,
        images: [],
      }));
    if (restored.length) patchTab(target.key, (t) => ({ queue: [...t.queue, ...restored] }));
  } catch {
    /* abaikan */
  }
}

export function editQueuedPrompt(key: string, id: string) {
  const hit = removeQueuedPrompt(key, id);
  if (!hit) return;
  patchTab(key, (t) => ({
    draftText: t.draftText.trim() ? `${t.draftText}\n${hit.text}` : hit.text,
    draftImages: [...t.draftImages, ...hit.images].slice(0, 8),
  }));
}

export async function closeAgentTabWithPrompt(key: string) {
  const tab = findTab(key);
  if (!tab) return;
  if (tab.worktree) {
    const wt = tab.worktree;
    let hasChanges = false;
    try {
      const d = await worktreeDiff(wt.path, wt.baseBranch);
      hasChanges = d.hasChanges;
    } catch {
      /* abaikan */
    }
    const shouldRemove = await confirmDialog(
      tl("Bersihkan worktree {branch} saat menutup tab?", { branch: wt.branch }),
      hasChanges
        ? tl("Worktree ini masih memiliki perubahan yang belum digabung. Pilih 'Hapus Worktree' untuk membersihkan permanen, atau 'Batal' untuk menutup tab tanpa menghapus folder worktree.")
        : tl("Folder worktree dan branch sementara akan dibersihkan saat tab ditutup. Pilih 'Batal' untuk tetap menyimpan worktree di disk."),
      tl("Hapus Worktree"),
      hasChanges
    );
    if (shouldRemove) {
      try {
        await worktreeRemove(wt.repoRoot, wt.path, wt.branch, hasChanges);
        toast(tl("Worktree dihapus."), "info");
      } catch (e) {
        toast(errMsg(e), "error");
      }
    }
  }
  closeAgentTab(key);
}

export function closeAgentTab(key: string) {
  const st = useAgentSessions.getState();
  const idx = st.tabs.findIndex((t) => t.key === key);
  if (idx < 0) return;
  const target = st.tabs[idx];
  const c = convs.get(key);
  if (c) c.closing = true;
  void api.agentClose(target.agent, key).catch(() => {});
  convs.delete(key);
  warmed.delete(key);

  if (st.tabs.length <= 1) {
    const fresh = makeTab({ agent: target.agent });
    useAgentSessions.setState({ tabs: [fresh], activeTabKey: fresh.key });
    syncMainStoreFromTab(fresh);
    return;
  }
  const remaining = st.tabs.filter((t) => t.key !== key);
  const nextActive = st.activeTabKey === key ? remaining[Math.min(idx, remaining.length - 1)] : remaining.find((t) => t.key === st.activeTabKey) ?? remaining[0];
  useAgentSessions.setState({ tabs: remaining, activeTabKey: nextActive.key });
  if (st.activeTabKey === key) syncMainStoreFromTab(nextActive);
}

// ---------------- Pesan & State Per-Tab ----------------

let listening = false;
let msgId = 0;
const nid = () => `m${Date.now()}-${++msgId}`;

function tabChat(key: string): ChatMessage[] {
  return findTab(key)?.chat ?? getState().chat;
}

function pushTo(key: string, m: Omit<ChatMessage, "id" | "time">): string {
  const id = nid();
  const msg: ChatMessage = { ...m, id, time: Date.now() };
  const isBg = useAgentSessions.getState().activeTabKey !== key;
  patchTab(key, (t) => ({
    chat: [...t.chat, msg],
    unread: isBg && (m.role === "assistant" || m.role === "error" || m.role === "permission") ? true : t.unread,
    hasPendingPerm: m.role === "permission" && m.perm?.state === "pending" ? true : t.hasPendingPerm,
  }));
  return id;
}

function updateIn(key: string, id: string, patch: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>)) {
  patchTab(key, (t) => {
    const nextChat = t.chat.map((m) => (m.id === id ? { ...m, ...(typeof patch === "function" ? patch(m) : patch) } : m));
    return {
      chat: nextChat,
      hasPendingPerm: nextChat.some((m) => m.perm?.state === "pending"),
    };
  });
}

const findMsgIn = (key: string, id: string) => tabChat(key).find((m) => m.id === id);

/** Keadaan satu giliran jawaban. */
interface Turn {
  started: number;
  streamed: Map<string, string[]>;
  blocks: Map<number, string>;
  texts: Map<string, string>;
  curMsg: string | null;
  seen: Map<string, number>;
  lastBubble: string | null;
  errored: boolean;
  context: number;
  id: string;
}

/** Keadaan per proses percakapan (kunci = chatKey). */
interface Conv {
  turn: Turn | null;
  tools: Map<string, string>;
  costBase: number;
  lastCost: number;
  closing: boolean;
  cancelTimer?: ReturnType<typeof setTimeout>;
}
const convs = new Map<string, Conv>();

function conv(key: string): Conv {
  let c = convs.get(key);
  if (!c) {
    const prev = findTab(key)?.chatUsage?.cost ?? 0;
    c = { turn: null, tools: new Map(), costBase: prev, lastCost: 0, closing: false };
    convs.set(key, c);
  }
  return c;
}

const newTurn = (): Turn => ({ id: `t${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, started: Date.now(), streamed: new Map(), blocks: new Map(), texts: new Map(), curMsg: null, seen: new Map(), lastBubble: null, errored: false, context: 0 });

// ---------------- Teks alat ----------------

export function toolTarget(name: string, input: Record<string, unknown> | undefined, cwd?: string): string {
  const root = cwd ?? effectiveCwd();
  const raw = (input?.file_path ?? input?.notebook_path ?? input?.path ?? input?.pattern ?? input?.url ?? input?.query ?? "") as string;
  if (name === "Bash") return String(input?.command ?? "");
  const f = typeof raw === "string" ? uiPath(raw) : "";
  return f ? (f.startsWith("/") || /^[A-Za-z]:/.test(f) ? relative(root, f) : f) : "";
}

export function describeTool(name: string, input: Record<string, unknown> | undefined, cwd?: string): string {
  const verbs: Record<string, string> = {
    Read: tl("Membaca"), Grep: tl("Mencari"), Glob: tl("Mencari berkas"), Bash: tl("Menjalankan"), Edit: tl("Mengedit"), MultiEdit: tl("Mengedit"), Write: tl("Menulis"),
    NotebookEdit: tl("Mengedit notebook"), WebFetch: tl("Membuka"), WebSearch: tl("Mencari di web"), Task: tl("Menjalankan sub-agen"), Agent: tl("Menjalankan sub-agen"),
    TodoWrite: tl("Mencatat rencana"), ExitPlanMode: tl("Menyerahkan rencana"), AskUserQuestion: tl("Bertanya"), ApplyPatch: tl("Mengubah"), MCP: tl("Memakai alat"),
  };
  const target = name === "Bash" ? "" : toolTarget(name, input, cwd);
  return `${verbs[name] ?? tl("Memakai {name}", { name })}${target ? ` ${target}` : ""}`;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: { text?: string }) => c?.text ?? "").join("\n");
  return "";
}

const stripTags = (t: string) => t.replace(/<\/?local-command-std(out|err)>/g, "").trim();

// ---------------- Event dari CLI / Driver ----------------

function handleLine(key: string, line: string) {
  if (!findTab(key)) return;
  let ev: Wire;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  const c = conv(key);
  switch (ev.type) {
    case "control_response":
      return onControlResponse(key, ev.response);
    case "control_request":
      return onControlRequest(key, ev);
    case "control_cancel_request":
      for (const m of tabChat(key)) {
        const p = m.perm;
        if (p && p.requestId === ev.request_id && p.state === "pending") updateIn(key, m.id, { perm: { ...p, state: "expired" } });
      }
      return;
    case "system":
      if (ev.subtype === "init") {
        patchTab(key, (t) => ({
          chatSession: ev.session_id ?? t.chatSession,
          claudeActiveModel: ev.model ?? null,
          claudeFastInfo: typeof ev.fast_mode_state === "string" ? { state: ev.fast_mode_state, reason: ev.fast_mode_disabled_reason } : null,
        }));
      }
      return;
    case "stream_event":
      if (!ev.parent_tool_use_id && c.turn) onStream(key, c.turn, ev.event);
      return;
    case "assistant":
      if (!ev.parent_tool_use_id) onAssistant(key, c, ev.message);
      return;
    case "user":
      if (!ev.parent_tool_use_id) onUser(key, c, ev.message);
      return;
    case "todo_update":
      upsertTodo(key, ev);
      return;
    case "result":
      return onResult(key, c, ev);
  }
}

function onControlResponse(key: string, r: Wire) {
  if (!r) return;
  const tab = findTab(key);
  if (!tab) return;
  if (r.request_id === `init-${key}`) {
    const res = r.response ?? {};
    const models: ClaudeModel[] = Array.isArray(res.models) ? res.models.filter((m: Wire) => typeof m?.value === "string" && typeof m?.displayName === "string") : [];
    const commands = Array.isArray(res.commands)
      ? res.commands
          .filter((x: Wire) => typeof x?.name === "string")
          .map((x: Wire) => ({
            name: x.name,
            description: String(x.description ?? ""),
            ...(typeof x.source === "string" ? { source: x.source } : {}),
          }))
      : [];
    const modes = Array.isArray(res.modes) ? res.modes.filter((m: Wire) => typeof m?.id === "string").map((m: Wire) => ({ id: m.id, label: String(m.label ?? m.id), hint: String(m.hint ?? "") })) : [];

    clearRefreshTimer();
    useAgentSessions.setState((st) => ({
      modelsRefreshing: false,
      modelsByAgent: models.length ? { ...st.modelsByAgent, [tab.agent]: models } : st.modelsByAgent,
      modesByAgent: modes.length ? { ...st.modesByAgent, [tab.agent]: modes } : st.modesByAgent,
      commandsByAgent: commands.length ? { ...st.commandsByAgent, [tab.agent]: commands } : st.commandsByAgent,
    }));

    const curChoice = agentChoice(tab.agent, key);
    let nextModel = curChoice.model;
    let nextEffort = curChoice.effort;
    let modelChanged = false;
    let effortChanged = false;

    if (models.length && nextModel && nextModel !== "default" && !models.some((m) => m.value === nextModel)) {
      const suffixMatch = /^(.+)-(low|medium|high|xhigh|max|minimal|none)$/i.exec(nextModel);
      const baseModel = suffixMatch ? models.find((m) => m.value === suffixMatch[1]) : undefined;
      if (baseModel && suffixMatch) {
        const suffixEffort = suffixMatch[2].toLowerCase();
        nextModel = baseModel.value;
        modelChanged = true;
        const baseLevels = effortLevelsFor(tab.agent, baseModel, agentInfoEfforts(tab.agent));
        nextEffort = baseLevels && baseLevels.includes(suffixEffort) ? suffixEffort : "auto";
        effortChanged = nextEffort !== curChoice.effort;
      } else {
        nextModel = "default";
        modelChanged = true;
      }
    }

    const effectiveModels = models.length ? models : tab.claudeModels;
    const resolvedModel = selectedModel(effectiveModels, nextModel);
    const levels = effortLevelsFor(tab.agent, resolvedModel, agentInfoEfforts(tab.agent));
    if (nextEffort && nextEffort !== "auto" && (levels === null || !levels.includes(nextEffort))) {
      nextEffort = "auto";
      effortChanged = true;
    }

    patchTab(key, {
      claudeModels: models.length ? models : tab.claudeModels,
      claudeCommands: commands.length ? commands : tab.claudeCommands,
      agentModes: modes.length ? modes : tab.agentModes,
      ...(modelChanged ? { model: nextModel } : {}),
      ...(effortChanged ? { effort: nextEffort } : {}),
    });

    if (modelChanged) void savePref("model", nextModel, tab.agent);
    if (effortChanged) void savePref("effort", nextEffort, tab.agent);

    const c = conv(key);
    c.costBase += c.lastCost;
    c.lastCost = 0;
    return;
  }
  if (r.request_id === `cmds-${key}`) {
    const commands = Array.isArray(r.response?.commands)
      ? r.response.commands
          .filter((x: Wire) => typeof x?.name === "string")
          .map((x: Wire) => ({
            name: x.name,
            description: String(x.description ?? ""),
            ...(typeof x.source === "string" ? { source: x.source } : {}),
          }))
      : [];
    useAgentSessions.setState((st) => ({
      commandsByAgent: { ...st.commandsByAgent, [tab.agent]: commands },
    }));
    patchTab(key, { claudeCommands: commands });
    return;
  }
  if (r.request_id === `settings-${key}`) {
    patchTab(key, { claudeUltracodeAvailable: r.response?.applied?.ultracodeAvailable === true });
    return;
  }
  if (r.subtype === "error") {
    const name = agentMeta(tab.agent, useAgentSessions.getState().byokProfileName).short;
    toast(`${name}: ${r.error ?? tl("permintaan ditolak")}`, "error");
    void import("../app/output").then((m) => m.logOutput("Agen AI", tl("Kontrol ditolak: {error}", { error: r.error ?? "?" })));
  }
}

function onControlRequest(key: string, ev: Wire) {
  const req = ev.request ?? {};
  const tab = findTab(key);
  const agent = tab?.agent ?? agentNow();
  if (req.subtype !== "can_use_tool") {
    void api.agentControl(agent, key, { type: "control_response", response: { subtype: "error", request_id: ev.request_id, error: "Not supported by Alexel Studio." } }).catch(() => {});
    return;
  }
  const c = conv(key);
  const toolMsg = req.tool_use_id ? c.tools.get(req.tool_use_id) : undefined;
  if (toolMsg) updateIn(key, toolMsg, (m) => ({ tool: m.tool ? { ...m.tool, status: "running" } : m.tool, meta: tl("menunggu izin") }));
  pushTo(key, {
    role: "permission",
    text: describeTool(req.tool_name, req.input, effectiveCwd(key)),
    perm: { requestId: ev.request_id, toolName: req.tool_name, input: req.input ?? {}, suggestions: req.permission_suggestions, state: "pending" },
  });
  if (c.turn) c.turn.lastBubble = null;
}

function onStream(key: string, t: Turn, e: Wire) {
  if (!e) return;
  if (e.type === "message_start") {
    t.curMsg = e.message?.id ?? null;
    t.blocks.clear();
    const u = e.message?.usage;
    if (u) t.context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  } else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && t.curMsg) {
    let id = t.blocks.get(e.index);
    if (!id) {
      id = pushTo(key, { role: "assistant", text: "" });
      t.blocks.set(e.index, id);
      const list = t.streamed.get(t.curMsg) ?? [];
      list.push(id);
      t.streamed.set(t.curMsg, list);
    }
    const text = (t.texts.get(id) ?? "") + e.delta.text;
    t.texts.set(id, text);
    t.lastBubble = id;
    updateIn(key, id, { text });
  }
}

function onAssistant(key: string, c: Conv, message: Wire) {
  const t = c.turn;
  const apiId: string = message?.id ?? "";
  const cwd = effectiveCwd(key);
  for (const part of message?.content ?? []) {
    if (part.type === "text" && part.text) {
      const n = t?.seen.get(apiId) ?? 0;
      t?.seen.set(apiId, n + 1);
      const bubble = t?.streamed.get(apiId)?.[n];
      if (bubble) updateIn(key, bubble, { text: part.text });
      else {
        const id = pushTo(key, { role: "assistant", text: part.text });
        if (t) t.lastBubble = id;
      }
    } else if (part.type === "tool_use") {
      if (part.name === "TodoWrite") {
        upsertTodo(key, part.input);
        continue;
      }
      if (part.id && c.tools.has(part.id)) continue;
      const tool: ChatTool = { useId: part.id, name: part.name, input: part.input ?? {}, status: "running" };
      const id = pushTo(key, { role: "tool", text: describeTool(part.name, part.input, cwd), tool });
      if (part.id) c.tools.set(part.id, id);
      if (t) t.lastBubble = null;
    }
  }
}

function upsertTodo(key: string, input: Wire) {
  const todos = Array.isArray(input?.todos) ? input.todos : [];
  const text = JSON.stringify(
    todos.map((x: Wire) => ({
      content: String(x?.content ?? ""),
      status: String(x?.status ?? "pending"),
      ...(x?.activeForm ? { activeForm: String(x.activeForm) } : {}),
    }))
  );
  const chat = tabChat(key);
  const last = [...chat].reverse().find((m) => m.role === "todo");
  if (last && chat.indexOf(last) >= chat.length - 12) updateIn(key, last.id, { text });
  else pushTo(key, { role: "todo", text });
}

const DENIED = /permission|denied|rejected|not allowed|user (said no|doesn't want|declined)|menolak|ditolak/i;

function onUser(key: string, c: Conv, message: Wire) {
  const content = message?.content;
  if (typeof content === "string") {
    if (/<local-command-std(out|err)>/.test(content)) pushTo(key, { role: "info", text: stripTags(content) });
    return;
  }
  for (const part of content ?? []) {
    if (part.type !== "tool_result") continue;
    const msg = c.tools.get(part.tool_use_id);
    if (!msg) continue;
    const raw = resultText(part.content);
    const status: ChatTool["status"] = part.is_error ? (DENIED.test(raw) ? "denied" : "error") : "ok";
    updateIn(key, msg, (m) => ({ tool: m.tool ? { ...m.tool, status, result: raw.slice(0, 4000) } : m.tool, meta: status === "denied" ? tl("ditolak") : status === "error" ? raw.slice(0, 200) : undefined }));
  }
}

/** Turn/proses selesai: izin yang belum dijawab kedaluwarsa, alat yang belum selesai ditutup. */
function settleCards(key: string, ok = false) {
  for (const m of tabChat(key)) if (m.perm?.state === "pending") updateIn(key, m.id, { perm: { ...m.perm, state: "expired" } });
  for (const m of tabChat(key)) if (m.tool?.status === "running") updateIn(key, m.id, ok ? { tool: { ...m.tool, status: "ok" } } : { tool: { ...m.tool, status: "error" }, meta: tl("terhenti") });
}

/** Giliran selesai: kartu "berkas berubah" (tinjau / pulihkan) bila agen mengubah berkas. */
function pushChanges(key: string, turnId: string | undefined) {
  const tab = findTab(key);
  if (!turnId || !tab) return;
  const files = tab.chatTouched[turnId];
  if (!files?.length || tab.chat.some((m) => m.changes?.turnId === turnId)) return;
  pushTo(key, { role: "changes", text: "", changes: { turnId, key, files } });
  if (useAgentSessions.getState().activeTabKey === key) {
    void import("../editor/agentReview").then((m) => m.reviewOpenFiles(files, key, effectiveCwd(key)));
  }
}

function onResult(key: string, c: Conv, ev: Wire) {
  const tab = findTab(key);
  if (!tab) return;
  const t = c.turn;
  c.turn = null;
  pushChanges(key, t?.id);
  const errored = !!(ev.is_error || String(ev.subtype ?? "").startsWith("error"));
  settleCards(key, !errored);
  if (c.cancelTimer) clearTimeout(c.cancelTimer);
  if (typeof ev.total_cost_usd === "number") c.lastCost = ev.total_cost_usd;
  const model = tab.claudeActiveModel;
  const mu = ev.modelUsage
    ? (model && ev.modelUsage[model]) ?? (Object.values(ev.modelUsage)[0] as { contextWindow?: number } | undefined) ?? null
    : null;
  const window = mu?.contextWindow ?? tab.chatUsage?.window ?? 200_000;
  patchTab(key, (cur) => ({
    chatRunning: false,
    chatSession: ev.session_id || cur.chatSession,
    chatUsage: { cost: c.costBase + c.lastCost, context: t?.context || cur.chatUsage?.context || 0, window },
  }));
  const secs = ((ev.duration_ms ?? Date.now() - (t?.started ?? Date.now())) / 1000).toFixed(1);
  const meta = `${tl("{n} dtk", { n: secs })}${ev.num_turns ? ` · ${tl("{n} langkah", { n: ev.num_turns })}` : ""}`;
  const info = agentMeta(tab.agent, useAgentSessions.getState().byokProfileName);
  if (errored) {
    if (ev.subtype === "error_during_execution" && /interrupt/i.test(String(ev.result ?? ""))) {
      pushTo(key, { role: "info", text: tl("Dihentikan.") });
      return;
    }
    const text = ev.result || (ev.subtype === "error_max_turns" ? tl("{name} berhenti: batas langkah tercapai.", { name: info.short }) : tl("{name} berhenti dengan error.", { name: info.short }));
    const needLogin = isAuthError(text);
    const hint = needLogin ? "\n\n" + tl("Kamu perlu masuk ke {name} dulu. Klik **Masuk** di atas panel.", { name: info.name }) : "";
    if (needLogin) void detectAgent(tab.agent);
    pushTo(key, { role: "error", text: text + hint, meta });
    void import("../components/PenguinMascot").then((m) => m.flashPenguin("error", 6000));
    return;
  }
  const bubble = t?.lastBubble ?? [...tabChat(key)].reverse().find((m) => m.role === "assistant")?.id;
  if (bubble && findMsgIn(key, bubble)?.role === "assistant") updateIn(key, bubble, { meta });
  else if (ev.result) pushTo(key, { role: "assistant", text: ev.result, meta });
  void import("../components/PenguinMascot").then((m) => m.flashPenguin("sukses", 4000));
  scheduleQueueDrain(key);
}

function scheduleQueueDrain(key: string) {
  const rk = resolveTabKey(key);
  if (drainingTabs.has(rk)) return;
  setTimeout(() => {
    if (drainingTabs.has(rk) || useAgentSessions.getState().queuePaused) return;
    const tab = findTab(rk);
    if (!tab || tab.chatRunning || !tab.queue.length) return;
    drainingTabs.add(rk);
    const [next, ...rest] = tab.queue;
    patchTab(rk, { queue: rest });
    const ws = effectiveCwd(rk);
    if (ws) void api.agentQueueUpdate(ws, next.id, { status: "running", startedAt: Date.now() }).catch(() => {});
    void sendToClaude(next.text, {
      tabKey: rk,
      includeFile: next.includeFile,
      includeSelection: next.includeSelection,
      images: next.images.map(({ media_type, data }) => ({ media_type, data })),
    })
      .then((ok) => {
        if (ws) void api.agentQueueUpdate(ws, next.id, { status: ok ? "done" : "failed", finishedAt: Date.now() }).catch(() => {});
        void api.agentQueueNotify(
          ok ? tl("Tugas antrean selesai") : tl("Tugas antrean gagal"),
          next.text.slice(0, 120)
        ).catch(() => {});
        if (!ok) toast(tl("Tugas antrean gagal dijalankan."), "error");
      })
      .finally(() => {
        drainingTabs.delete(rk);
      });
  }, 60);
}

function ensureListeners() {
  if (listening) return;
  listening = true;
  void on<{ run_id: string; line: string }>("agent-event", ({ run_id, line }) => handleLine(run_id, line));
  void on<{ chat_key?: string; turn_id: string; path: string; created: boolean }>("checkpoint-touched", ({ chat_key, turn_id, path, created }) => {
    const key = chat_key && findTab(chat_key) ? chat_key : useAgentSessions.getState().activeTabKey;
    const tab = findTab(key);
    if (!tab) return;
    const nextList = [...(tab.chatTouched[turn_id] ?? []).filter((f) => f.path !== path), { path, created }];
    patchTab(key, (t) => ({ chatTouched: { ...t.chatTouched, [turn_id]: nextList } }));
    // Jika shadow snapshot Git selesai setelah event `result`, perbarui atau tambahkan kartu perubahan.
    const c = convs.get(key);
    if (!c?.turn) {
      const existingCard = tabChat(key).find((m) => m.changes?.turnId === turn_id);
      if (existingCard) {
        updateIn(key, existingCard.id, (m) => ({ changes: m.changes ? { ...m.changes, files: nextList } : m.changes }));
      } else if (tabChat(key).some((m) => m.turn?.id === turn_id)) {
        pushTo(key, { role: "changes", text: "", changes: { turnId: turn_id, key, files: nextList } });
      }
      if (useAgentSessions.getState().activeTabKey === key) {
        void import("../editor/agentReview").then((m) => m.reviewOpenFiles([{ path: uiPath(path) }], key, effectiveCwd(key)));
      }
    }
  });
  void on<{ run_id: string; code: number | null; stderr: string; replaced?: boolean }>("agent-done", ({ run_id, code, stderr, replaced }) => {
    if (replaced) return;
    const c = convs.get(run_id);
    if (c?.cancelTimer) clearTimeout(c.cancelTimer);
    if (c?.turn) pushChanges(run_id, c.turn.id);
    void import("../app/output").then((m) => m.logOutput("Agen AI", `${tl("Proses selesai (kode {code}).", { code: String(code) })}${stderr.trim() ? `\n${stderr.trim()}` : ""}`));
    if (c) {
      c.costBase += c.lastCost;
      c.lastCost = 0;
    }
    const tab = findTab(run_id);
    if (!tab) {
      convs.delete(run_id);
      return;
    }
    settleCards(run_id);
    const wasRunning = tab.chatRunning;
    if (wasRunning) patchTab(run_id, { chatRunning: false });
    if (c?.closing) return;
    if (code === 130) {
      if (wasRunning) pushTo(run_id, { role: "info", text: tl("Dihentikan.") });
    } else if (code === 0 && wasRunning) {
      scheduleQueueDrain(run_id);
    } else if (code !== 0 && wasRunning && !c?.turn?.errored) {
      const name = agentMeta(tab.agent, useAgentSessions.getState().byokProfileName).name;
      const needLogin = isAuthError(stderr);
      const hint = needLogin ? ` ${tl("Kamu perlu masuk ke {name} dulu.", { name })}` : "";
      if (needLogin) void detectAgent(tab.agent);
      pushTo(run_id, { role: "error", text: `${tl("{name} berhenti (kode {code}).", { name, code: String(code) })}${hint}\n\n${stderr.trim()}`.trim() });
    }
  });
}

// ---------------- Deteksi & login ----------------

/** Teks error yang berarti "belum masuk / kredensial salah" (bukan sekadar kata "auth" di mana saja). */
export const isAuthError = (t: string) =>
  /not authenticated|authentication (required|expired|failed)|not logged in|log(?:ged)? ?in (required|first)|please (log ?in|sign ?in)|invalid api key|api key (is )?(missing|invalid|not set)|\b401\b|unauthori[sz]ed|oauth|authorization code|no controlling terminal|interactive login|silent auth failed|credential/i.test(t);

export async function detectClaude() {
  try {
    setState({ claude: await api.claudeDetect() });
  } catch (e) {
    setState({ claude: { installed: false, error: errMsg(e) } });
  }
}

/** Periksa status agen (terpasang, versi, login). Claude juga mengisi state.claude. */
export async function detectAgent(agent: ActiveAgentId = agentNow()) {
  try {
    const cfg = agent === "acp" ? { command: getState().settings.acpCommand } : agent === "byok" ? { profileId: activeSessionTab().byokProfileId ?? useAgentSessions.getState().byokProfileId ?? undefined } : undefined;
    const st = await api.agentStatus(agent, cfg);
    if (agent === "claude") setState({ claude: st });
    if (agent === "byok" && st.plan) useAgentSessions.setState({ byokProfileName: st.plan });
    setState((s) => ({ agentStatus: { ...s.agentStatus, [agent]: st } }));
  } catch (e) {
    setState((s) => ({ agentStatus: { ...s.agentStatus, [agent]: { installed: false, error: errMsg(e) } } }));
  }
}

/** Ganti agen di tab aktif. Percakapan berjalan ditutup; tab memulai percakapan kosong dengan agen baru. */
export async function selectAgent(agent: ActiveAgentId) {
  const tab = activeSessionTab();
  if (agent === tab.agent && agent === agentNow()) return;
  closeCurrent();
  const nextKey = newChatKey();
  const nextTab: AgentSessionTab = {
    ...makeTab({ key: nextKey, title: tab.title, agent, worktree: tab.worktree }),
  };
  useAgentSessions.setState((st) => ({
    activeTabKey: nextKey,
    tabs: st.tabs.map((t) => (t.key === tab.key ? nextTab : t)),
  }));
  syncMainStoreFromTab(nextTab);
  lastObservedAgent = agent;
  if (agent !== "byok") {
    A.updateSettings({ agent }, { agentSwitched: true });
  }
  await detectAgent(agent);
  if (agent === "byok") {
    await refreshByokMeta();
  }
  await warmClaude();
}

/** Segarkan metadata, status login/key, dan daftar model BYOK (termasuk saat tab aktif sudah memakai BYOK). */
export async function refreshByokSession(opts: { profileId?: string; resetModel?: boolean } = {}) {
  await refreshByokMeta();
  const profileId = opts.profileId ?? useAgentSessions.getState().byokProfileId;
  const tab = activeSessionTab();
  if (opts.resetModel) {
    const prefs = getState().settings.agentPrefs;
    if (prefs.byok?.model && prefs.byok.model !== "default") {
      A.updateSettings({ agentPrefs: { ...prefs, byok: { ...prefs.byok, model: "default" } } });
    }
    useAgentSessions.setState((st) => ({ modelsByAgent: { ...st.modelsByAgent, byok: [] } }));
  }
  if (tab?.agent === "byok") {
    patchTab(tab.key, {
      byokProfileId: profileId ?? null,
      ...(opts.resetModel ? { model: "default", claudeModels: [], claudeActiveModel: null } : {}),
    });
    warmed.delete(tab.key);
  }
  await detectAgent("byok");
  if (tab?.agent === "byok") await warmClaude();
}

/** Perintah pemasangan resmi Claude Code untuk OS ini. */
export function installCommand(): string {
  const p = (window as unknown as { alexel?: { platform?: string } }).alexel?.platform;
  return p === "win32" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";
}

const LOGIN_ARGS: Record<ActiveAgentId, string> = { claude: "auth login", codex: "login", antigravity: "", acp: "", byok: "" };

export async function loginClaude() {
  const agent = agentNow();
  if (agent === "acp") {
    toast(tl("Browser akan terbuka untuk masuk. Selesaikan di sana lalu kembali ke sini."), "info");
    try {
      const how = await api.agentLogin(agent, { command: getState().settings.acpCommand });
      toast(tl("Berhasil masuk ({how}).", { how }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
    await detectAgent(agent);
    return;
  }
  const meta = agentMeta(agent, useAgentSessions.getState().byokProfileName);
  const info = getState().agentStatus[agent] ?? (agent === "claude" ? getState().claude : null);
  if (!info?.path) return toast(tl("{name} belum terpasang.", { name: meta.name }));
  const key = await runInTerminal(`${shellExe(info.path)} ${LOGIN_ARGS[agent]}`.trim(), tl("Masuk ke {name}", { name: meta.short }));
  const unsub = useStore.subscribe((s) => {
    const t = s.terminals.find((x) => x.key === key);
    if (!t || t.status === "exited") {
      unsub();
      void detectAgent(agent);
    }
  });
  toast(
    agent === "antigravity"
      ? tl("Di terminal, pilih \"Continue with Google\" dan selesaikan di browser. Setelah itu tekan Ctrl+D dua kali untuk keluar.")
      : tl("Ikuti langkah masuk di terminal. Setelah selesai, klik Periksa ulang."),
    "info"
  );
}

export async function installClaude() {
  await runInTerminal(installCommand(), tl("Pasang Claude Code"));
}

/** Keluar dari akun agen AI (Codex, Claude Code, Antigravity, BYOK, atau ACP). */
export async function logoutAgent(targetAgent?: ActiveAgentId): Promise<boolean> {
  const agent = targetAgent ?? agentNow();
  const meta = agentMeta(agent, useAgentSessions.getState().byokProfileName);
  const ok = await confirmDialog(
    tl("Keluar dari {name}?", { name: meta.name }),
    agent === "byok"
      ? tl("API key untuk profil {name} akan dihapus dari OS Keychain.", { name: meta.name })
      : tl("Sesi aktif {name} akan dihentikan dan akun akan dikeluarkan.", { name: meta.name }),
    tl("Keluar"),
    true
  );
  if (!ok) return false;

  const tabsForAgent = useAgentSessions.getState().tabs.filter((t) => t.agent === agent);
  for (const t of tabsForAgent) {
    warmed.delete(t.key);
    if (t.chatRunning) {
      try {
        await api.agentClose(agent, t.key);
      } catch {
        /* abaikan */
      }
    }
  }

  try {
    const byokProfileId = activeSessionTab()?.byokProfileId ?? useAgentSessions.getState().byokProfileId;
    const cfg: Record<string, unknown> =
      agent === "acp"
        ? { command: getState().settings.acpCommand }
        : agent === "byok" && byokProfileId
          ? { profileId: byokProfileId }
          : {};
    const res = await api.agentLogout(agent, cfg);
    useAgentSessions.setState((st) => ({
      tabs: st.tabs.map((t) =>
        t.agent === agent ? { ...t, chatRunning: false, chatSession: null, claudeModels: [] } : t
      ),
      modelsByAgent: { ...st.modelsByAgent, [agent]: [] },
    }));
    if (res.ok) {
      setState((s) => {
        const prev = s.agentStatus[agent];
        return {
          agentStatus: prev ? { ...s.agentStatus, [agent]: { ...prev, loggedIn: false } } : s.agentStatus,
          ...(agent === "claude" && s.claude ? { claude: { ...s.claude, loggedIn: false } } : {}),
        };
      });
    }
    await detectAgent(agent);
    if (agent === "byok") await refreshByokMeta();
    if (!res.ok && res.fallbackTerminal) {
      toast(res.message, "info");
      const key = await runInTerminal(shellExe(res.fallbackTerminal), tl("Keluar dari {name}", { name: meta.short }));
      const unsub = useStore.subscribe((s) => {
        const t = s.terminals.find((x) => x.key === key);
        if (!t || t.status === "exited") {
          unsub();
          void detectAgent(agent);
        }
      });
      return false;
    }
    toast(res.message || tl("Berhasil keluar dari {name}.", { name: meta.name }), res.ok ? "success" : "error");
    return res.ok;
  } catch (e) {
    toast(errMsg(e), "error");
    return false;
  }
}

// ---------------- Kirim ----------------

export interface SendOptions {
  tabKey?: string;
  includeFile?: boolean;
  includeSelection?: boolean;
  extraContext?: { label: string; body: string };
  /** Konteks tambahan (mis. @problems, @terminal); disusun sebelum permintaan. */
  extraContexts?: { label: string; body: string }[];
  images?: { media_type: string; data: string }[];
}

const MAX_FILE_CHARS = 60_000;

/** Bangun teks persis yang akan dikirim ke CLI. */
export function buildPayload(prompt: string, o: SendOptions): { payload: string; summary: string } {
  const s = getState();
  const cwd = effectiveCwd();
  const parts: string[] = [];
  const summary: string[] = [];
  const tab = activeTab();
  for (const x of [...(o.extraContext ? [o.extraContext] : []), ...(o.extraContexts ?? [])]) {
    parts.push(`### ${x.label}\n${x.body}`);
    summary.push(x.label);
  }
  if (tab?.kind === "text") {
    const rel = cwd ? relative(cwd, tab.id) : tab.id;
    const sel = docs.selectionInfo(s.focusedGroup);
    if (o.includeSelection && sel?.text.trim()) {
      parts.push(`### ${tl("Seleksi dari {file} (baris {from}–{to})", { file: rel, from: sel.from, to: sel.to })}\n\`\`\`\n${sel.text}\n\`\`\``);
      summary.push(`${rel}:${sel.from}-${sel.to}`);
    } else if (o.includeFile) {
      const text = docs.currentText(tab.id) ?? "";
      const cut = text.length > MAX_FILE_CHARS;
      parts.push(`### ${tl("Berkas {file}", { file: rel })}${tab.dirty ? ` ${tl("(belum disimpan)")}` : ""}\n\`\`\`\n${cut ? text.slice(0, MAX_FILE_CHARS) + `\n…${tl("(dipotong)")}` : text}\n\`\`\``);
      summary.push(`${rel}${cut ? ` ${tl("(dipotong)")}` : ""}`);
    }
  }
  if (o.images?.length) summary.push(tl("{n} gambar", { n: o.images.length }));
  const payload = parts.length ? `${parts.join("\n\n")}\n\n### ${tl("Permintaan")}\n${prompt}` : prompt;
  return { payload, summary: summary.join(", ") };
}

/** Agen percakapan yang sedang aktif pada tab aktif. */
export const agentNow = (): ActiveAgentId => activeSessionTab()?.agent ?? (getState().settings.agent as ActiveAgentId);

/** Model / effort / mode yang dipilih untuk agen aktif (dengan isolasi per tab). */
export function agentChoice(agent = agentNow(), tabKey?: string): { model: string; effort: string; mode: string } {
  const tab = tabKey ? findTab(tabKey) : activeSessionTab();
  const base = globalChoiceFor(agent);
  if (tab && tab.agent === agent) {
    return {
      model: tab.model ?? base.model,
      effort: tab.effort ?? base.effort,
      mode: tab.mode ?? base.mode,
    };
  }
  return base;
}

/** Pilihan Claude yang valid untuk model & CLI saat ini. */
export function effectiveClaudeChoice(tabKey?: string) {
  const s = getState();
  const tab = tabKey ? findTab(tabKey) : activeSessionTab();
  const c = agentChoice("claude", tab?.key);
  const models = tab?.claudeModels.length ? tab.claudeModels : s.claudeModels;
  const modelValid = c.model === "default" || !models.length || models.some((m) => m.value === c.model);
  const m = selectedModel(models, modelValid ? c.model : "default");
  const levels = effortLevelsFor("claude", m, agentInfoEfforts("claude"));
  const effort = c.effort !== "auto" && levels && levels.includes(c.effort) ? c.effort : null;
  const allowed = claudeModesAvailable(s.claude, m, s.settings.allowDangerousModes).map((x) => x.id as string);
  const mode = allowed.includes(c.mode) ? c.mode : "default";
  const ultracode = s.settings.claudeUltracode && (tab?.claudeUltracodeAvailable ?? s.claudeUltracodeAvailable) && levels !== null;
  return { effort, mode, ultracode };
}

const cfgNow = (key?: string) => {
  const s = getState();
  const tab = key ? findTab(key) : activeSessionTab();
  const agent = tab?.agent ?? agentNow();
  const c = agentChoice(agent, tab?.key);
  const claude = agent === "claude" ? effectiveClaudeChoice(tab?.key) : null;
  const cwd = tab?.worktree?.path || s.root || "";
  const extraRoots = tab?.worktree ? [] : s.extraRoots;
  const models = tab?.claudeModels.length ? tab.claudeModels : cachedModelsFor(agent);
  const modelValid = c.model === "default" || !models.length || models.some((m) => m.value === c.model);
  const effectiveModel = c.model === "default" || !modelValid ? null : c.model;
  const resolvedModel = selectedModel(models, effectiveModel ?? "default");
  const levels = effortLevelsFor(agent, resolvedModel, agentInfoEfforts(agent));
  const effectiveEffort = claude
    ? claude.effort
    : c.effort !== "auto" && levels !== null && levels.includes(c.effort)
      ? c.effort
      : null;
  return {
    cwd,
    extraRoots,
    model: effectiveModel,
    effort: effectiveEffort,
    mode: claude ? claude.mode : c.mode,
    resume: tab?.chatSession ?? null,
    command: agent === "acp" ? s.settings.acpCommand : undefined,
    ...(agent === "byok" ? { profileId: tab?.byokProfileId ?? useAgentSessions.getState().byokProfileId ?? undefined } : {}),
    ...(claude ? { ultracode: claude.ultracode, allowDangerous: s.settings.allowDangerousModes, fast: s.settings.claudeFast, thinking: s.settings.claudeThinking ? undefined : false } : {}),
  };
};

const warmed = new Set<string>();
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function clearRefreshTimer() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

/** Siapkan proses/daftar model agen sebelum pesan pertama untuk semua agen terpasang. */
export async function warmClaude(opts: { tabKey?: string; force?: boolean } = {}) {
  const tab = opts.tabKey ? findTab(opts.tabKey) : activeSessionTab();
  if (!tab) return;
  const key = tab.key;
  const agent = tab.agent;
  if ((!opts.force && warmed.has(key)) || tab.chatRunning) return;
  const st = getState().agentStatus[agent] ?? (agent === "claude" ? getState().claude : null);
  if (!opts.force && (!st?.installed || st.loggedIn === false)) return;
  warmed.add(key);
  ensureListeners();
  try {
    await api.agentWarm(agent, key, { ...cfgNow(key), ...(opts.force ? { force: true } : {}) });
  } catch {
    warmed.delete(key);
  }
}

/** Segarkan daftar model secara langsung dari CLI/server agen aktif. */
export async function refreshAgentModels(tabKey?: string): Promise<void> {
  const tab = tabKey ? findTab(tabKey) : activeSessionTab();
  if (!tab || tab.chatRunning) return;
  const key = tab.key;
  warmed.delete(key);
  clearRefreshTimer();
  useAgentSessions.setState({ modelsRefreshing: true });
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    useAgentSessions.setState({ modelsRefreshing: false });
  }, 12_000);
  ensureListeners();
  try {
    warmed.add(key);
    await api.agentWarm(tab.agent, key, { ...cfgNow(key), force: true });
  } catch (e) {
    warmed.delete(key);
    clearRefreshTimer();
    useAgentSessions.setState({ modelsRefreshing: false });
    toast(errMsg(e), "error");
  }
}

export async function ensureConsent(): Promise<boolean> {
  if (getState().settings.claudeConsent) return true;
  const ok = await ask({
    kind: "confirm",
    title: tl("Pakai agen AI di Alexel Studio?"),
    message: tl(
      "Pesanmu, berkas yang kamu lampirkan, dan berkas yang dibaca agen dikirim ke penyedia agen yang kamu pilih (mis. Anthropic, OpenAI, Google) dengan akunmu sendiri. Di mode Tanya dulu, agen meminta izin di panel ini sebelum mengubah berkas atau menjalankan perintah. Persetujuan ini cukup sekali."
    ),
    okLabel: tl("Setuju"),
  });
  if (ok !== true) return false;
  A.updateSettings({ claudeConsent: true });
  return true;
}

export const NATIVE_SLASH_AGENTS = new Set<ActiveAgentId>(["antigravity", "codex", "claude", "acp"]);
export const NATIVE_CLI_SLASH_CMDS = new Set([
  "plan",
  "compact",
  "grill-me",
  "teamwork",
  "browser",
  "review",
  "goal",
  "schedule",
  "learn",
  "boost",
  "help",
  "status",
  "cost",
  "init",
  "doctor",
  "config",
  "memory",
  "mcp",
  "permissions",
  "agents",
  "hooks",
  "skills",
  "diff",
  "undo",
  "fork",
]);

export async function compactConversation(key?: string): Promise<boolean> {
  const tab = key ? findTab(key) : activeSessionTab();
  if (!tab) return false;
  if (tab.chatRunning) {
    toast(tl("Tunggu agen selesai sebelum meringkas konteks."), "info");
    return false;
  }
  if (tab.agent === "byok") {
    try {
      const res = await byokCompact(tab.key, effectiveCwd(tab.key));
      if (!res.ok) {
        toast(res.error || tl("Gagal meringkas konteks percakapan."), "error");
        return false;
      }
      pushTo(tab.key, {
        role: "info",
        text: res.summary ? `${tl("Konteks diringkas:")} ${res.summary}` : tl("Konteks percakapan berhasil diringkas."),
      });
      return true;
    } catch (e) {
      toast(errMsg(e), "error");
      return false;
    }
  }
  if (NATIVE_SLASH_AGENTS.has(tab.agent)) {
    return await sendToClaude("/compact", { tabKey: tab.key, includeFile: false, includeSelection: false });
  }
  toast(tl("Perintah /compact tidak didukung untuk agen ini."), "info");
  return false;
}

export async function sendToClaude(prompt: string, o: SendOptions = {}): Promise<boolean> {
  const tab = o.tabKey ? findTab(o.tabKey) : activeSessionTab();
  if (!tab) return false;
  const key = tab.key;
  const agent = tab.agent;
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt && !o.images?.length) return false;
  if (/^\/compact\b/i.test(trimmedPrompt) && agent === "byok") {
    return await compactConversation(key);
  }
  // ExtHost Chat Participant invocation: /ext:<participantId>[:<command>] <prompt>
  const extChatMatch = /^\/ext:([A-Za-z0-9._-]+)(?::([A-Za-z0-9._-]+))?(?:\s+([\s\S]*))?$/.exec(trimmedPrompt);
  if (extChatMatch) {
    const [, participantId, cmdName, rest = ""] = extChatMatch;
    if (!o.tabKey) setLayout({ right: true, rightView: "claude" });
    pushTo(key, { role: "user", text: trimmedPrompt });
    try {
      const res = await exthostChatInvoke(participantId, rest.trim(), cmdName);
      if (res.error) {
        pushTo(key, { role: "error", text: res.error });
        return false;
      }
      pushTo(key, { role: "assistant", text: res.markdown || res.text || tl("(tidak ada respons dari chat participant)") });
      return true;
    } catch (e) {
      pushTo(key, { role: "error", text: errMsg(e) });
      return false;
    }
  }
  const meta = agentMeta(agent, useAgentSessions.getState().byokProfileName);
  if (tab.chatRunning) {
    toast(tl("{name} masih menjawab. Tunggu atau hentikan dulu.", { name: meta.short }));
    return false;
  }
  if (!o.tabKey) setLayout({ right: true, rightView: "claude" });
  const name = meta.name;
  if (!getState().agentStatus[agent]?.installed) {
    await detectAgent(agent);
    if (!getState().agentStatus[agent]?.installed) {
      pushTo(key, { role: "error", text: tl("{name} belum terpasang. Pasang dari panel Ekstensi → Agen AI.", { name }) });
      return false;
    }
  }
  if (getState().agentStatus[agent]?.loggedIn === false) {
    pushTo(key, { role: "error", text: agent === "byok" ? tl("API key untuk {name} belum diatur. Buka pengaturan BYOK di panel ini.", { name }) : tl("Kamu belum masuk ke {name}. Klik **Masuk** di panel.", { name }) });
    return false;
  }
  if (!(await ensureConsent())) return false;
  const slashName = /^\/([A-Za-z][\w:.-]*)(?:\s|$)/.exec(trimmedPrompt)?.[1];
  const slashLower = slashName?.toLowerCase() ?? "";
  const cliSlash =
    NATIVE_SLASH_AGENTS.has(agent) &&
    !!slashLower &&
    !slashLower.startsWith("ext:") &&
    !slashLower.startsWith("mcp:");
  const cwd = effectiveCwd(key);
  if (!cliSlash) {
    const { resolveMentions } = await import("./mentions");
    const mentioned = await resolveMentions(prompt, { cwd });
    if (mentioned.length) {
      const mentionImages = mentioned.flatMap((m) => m.images ?? []);
      o = {
        ...o,
        extraContexts: [...(o.extraContexts ?? []), ...mentioned.map(({ label, body }) => ({ label, body }))],
        ...(mentionImages.length ? { images: [...(o.images ?? []), ...mentionImages].slice(0, 10) } : {}),
      };
    }
    if (tab.pendingNote) o = { ...o, extraContexts: [...(o.extraContexts ?? []), { label: tl("Catatan dari editor"), body: tab.pendingNote }] };
    const autoMemEnabled = Boolean(cwd && getState().settings.memoryAutoInject?.[cwd] === true);
    const hasMemoryMention = /(^|\s)@memory(?=$|[\s.,;:!?)])/.test(prompt);
    if (autoMemEnabled && !hasMemoryMention) {
      const memCtx = await api.agentMemoryContext(cwd, { maxChars: 6000 }).catch(() => "");
      if (memCtx) o = { ...o, extraContexts: [...(o.extraContexts ?? []), { label: tl("Memori Proyek"), body: memCtx }] };
    }
  }
  const { payload, summary } = cliSlash ? { payload: trimmedPrompt, summary: "" } : buildPayload(prompt, o);
  if (getState().settings.claudeConfirm) {
    const ok = await ask({
      kind: "confirm",
      title: tl("Kirim ke {name}?", { name }),
      message: summary ? tl("Ikut dikirim: {summary}. Isi lengkapnya ada di bawah.", { summary }) : tl("Hanya pesanmu yang dikirim."),
      detail: payload,
      okLabel: tl("Kirim"),
    });
    if (ok !== true) return false;
  }
  ensureListeners();
  const c = conv(key);
  c.turn = newTurn();
  const isDefaultTitle = /^(Sesi|Session) \d+$/.test(tab.title);
  if (isDefaultTitle && prompt.trim()) {
    const snippet = prompt.trim().replace(/\s+/g, " ").slice(0, 28);
    patchTab(key, { title: snippet });
  }
  pushTo(key, { role: "user", text: prompt, context: summary || undefined, images: o.images?.length || undefined, turn: { id: c.turn.id, key } });
  patchTab(key, { chatRunning: true });
  const content: ClaudeContent[] = [
    ...(o.images ?? []).map((im) => ({ type: "image" as const, source: { type: "base64" as const, media_type: im.media_type, data: im.data } })),
    { type: "text", text: payload || "(lihat gambar)" },
  ];
  try {
    await api.agentSend(agent, key, { ...cfgNow(key), turnId: c.turn.id }, content);
    patchTab(key, { pendingNote: null });
    return true;
  } catch (e) {
    c.turn = null;
    patchTab(key, { chatRunning: false });
    pushTo(key, { role: "error", text: errMsg(e) });
    return false;
  }
}

/** Kembalikan berkas ke keadaan sebelum giliran ini (dan semua giliran sesudahnya). */
export async function restoreTurn(turn: { id: string; key: string }, paths?: string[]) {
  const root = effectiveCwd(turn.key);
  if (!root) return;
  const tab = findTab(turn.key);
  if (tab?.chatRunning || getState().chatRunning === turn.key) return toast(tl("Tunggu agen selesai dulu."));
  const list = await api.checkpointList(root, turn.key).catch(() => []);
  const from = list.findIndex((t) => t.turnId === turn.id);
  if (from < 0) return toast(tl("Tidak ada berkas yang diubah sejak pesan ini."));
  const files = [...new Set(list.slice(from).flatMap((t) => t.files.map((f) => f.path)))].filter((p) => !paths || paths.includes(p));
  const rel = (p: string) => relative(root, uiPath(p));
  const ok = await ask({
    kind: "confirm",
    title: tl("Pulihkan {n} berkas?", { n: files.length }),
    message: tl("Berkas dikembalikan ke keadaan sebelum pesan ini. Berkas buatan agen dipindah ke Trash. Isi sekarang tetap tersimpan di panel Riwayat."),
    detail: files.map(rel).join("\n"),
    okLabel: tl("Pulihkan"),
    danger: true,
  });
  if (ok !== true) return;
  try {
    const r = await api.checkpointRestore(root, turn.key, turn.id, paths);
    for (const p of [...r.restored, ...r.removed]) await docs.reloadFromDisk(uiPath(p)).catch(() => {});
    void import("../editor/agentReview").then((m) => [...r.restored, ...r.removed].forEach((p) => m.stopReview(uiPath(p))));
    const tabKey = resolveTabKey(turn.key);
    patchTab(tabKey, (t) => ({
      chat: t.chat.map((m) => (m.changes && list.slice(from).some((x) => x.turnId === m.changes!.turnId) ? { ...m, changes: { ...m.changes, restored: true } } : m)),
      pendingNote: tl("Catatan: pengguna memulihkan {files} ke keadaan sebelum salah satu pesan sebelumnya. Baca ulang berkas itu sebelum mengubahnya.", { files: files.map(rel).join(", ") }),
    }));
    const n = r.restored.length + r.removed.length;
    pushTo(tabKey, { role: "info", text: tl("{n} berkas dipulihkan ke sebelum pesan ini.", { n }) + (r.failed.length ? ` ${tl("Gagal: {list}", { list: r.failed.map(rel).join(", ") })}` : "") });
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

/** Tinjau perubahan agen di editor (diff per bagian). */
export async function reviewTurn(files: { path: string; created: boolean }[], key: string) {
  const { reviewFile } = await import("../editor/agentReview");
  const cwd = effectiveCwd(key);
  let any = false;
  for (const f of files) if (await reviewFile(uiPath(f.path), { chatKey: key, root: cwd, quiet: files.length > 1 })) any = true;
  if (!any && files.length > 1) toast(tl("Tidak ada perubahan agen yang bisa ditinjau."));
}

/** Hentikan jawaban yang sedang berjalan (interrupt; bila macet, proses ditutup). */
export async function cancelClaude() {
  const tab = activeSessionTab();
  if (!tab.chatRunning) return;
  const key = tab.key;
  const agent = tab.agent;
  const c = conv(key);
  const ok = await api.agentControl(agent, key, { type: "control_request", request: { subtype: "interrupt" } }).catch(() => false);
  if (c.cancelTimer) clearTimeout(c.cancelTimer);
  c.cancelTimer = setTimeout(() => {
    if (!findTab(key)?.chatRunning) return;
    c.closing = true;
    void api.agentClose(agent, key).catch(() => {});
    convs.delete(key);
    const freshKey = newChatKey();
    keyAliases.set(key, freshKey);
    useAgentSessions.setState((st) => ({
      activeTabKey: st.activeTabKey === key ? freshKey : st.activeTabKey,
      tabs: st.tabs.map((t) => (t.key === key ? { ...t, key: freshKey, chatRunning: false } : t)),
    }));
    if (useAgentSessions.getState().activeTabKey === freshKey) syncMainStoreFromTab(findTab(freshKey)!);
    pushTo(freshKey, { role: "info", text: tl("Dihentikan.") });
  }, ok ? 5000 : 0);
}

// ---------------- Izin ----------------

export type PermDecision = "allow" | "always" | "deny";

export async function answerPermission(
  id: string,
  decision: PermDecision,
  opts: { tabKey?: string; reason?: string; updatedInput?: Record<string, unknown>; mode?: ClaudePermMode } = {}
) {
  const tabs = useAgentSessions.getState().tabs;
  const tab = (opts.tabKey ? findTab(opts.tabKey) : undefined) ?? tabs.find((t) => t.chat.some((m) => m.id === id)) ?? activeSessionTab();
  if (!tab) return;
  const key = tab.key;
  const agent = tab.agent;
  const m = findMsgIn(key, id);
  if (!m?.perm || m.perm.state !== "pending") return;
  const p = m.perm;
  let response: Record<string, unknown>;
  if (decision === "deny") response = { behavior: "deny", message: opts.reason?.trim() || "The user denied this request." };
  else {
    response = { behavior: "allow", updatedInput: opts.updatedInput ?? p.input };
    if (opts.mode) response.updatedPermissions = [{ type: "setMode", mode: opts.mode, destination: "session" }];
    else if (decision === "always" && Array.isArray(p.suggestions) && p.suggestions.length) response.updatedPermissions = p.suggestions;
  }
  const sent = await api.agentControl(agent, key, { type: "control_response", response: { subtype: "success", request_id: p.requestId, response } }).catch((e: unknown) => {
    toast(errMsg(e), "error");
    return false;
  });
  if (!sent) {
    updateIn(key, id, { perm: { ...p, state: "expired" } });
    return;
  }
  updateIn(key, id, { perm: { ...p, state: decision === "deny" ? "denied" : decision === "always" ? "always" : "allowed", reason: opts.reason } });
  const nextMode = opts.mode ?? (decision === "always" && (p.suggestions ?? []).some((x: Wire) => x?.type === "setMode" && x.mode === "acceptEdits") ? ("acceptEdits" as ClaudePermMode) : null);
  if (nextMode) {
    patchTab(key, { mode: nextMode });
    if (agent === "claude") {
      A.updateSettings({ claudeMode: nextMode });
    } else {
      const prefs = getState().settings.agentPrefs;
      A.updateSettings({ agentPrefs: { ...prefs, [agent]: { ...prefs[agent], mode: nextMode } } });
    }
  }
}

export async function proposedEdit(input: Record<string, unknown>, toolName: string, cwd?: string): Promise<{ path: string; before: string; after: string } | null> {
  const raw = uiPath(String(input.file_path ?? ""));
  if (!raw) return null;
  const base = cwd ?? effectiveCwd();
  const path = raw.startsWith("/") || /^[A-Za-z]:/.test(raw) ? raw : base ? join(base, raw) : raw;
  let before = docs.currentText(path);
  if (before == null) {
    try {
      before = (await api.readText(path)).content;
    } catch {
      before = "";
    }
  }
  if (toolName === "Write") return { path, before, after: String(input.content ?? "") };
  const edits: { old_string?: string; new_string?: string; replace_all?: boolean }[] =
    toolName === "MultiEdit" && Array.isArray(input.edits) ? (input.edits as never[]) : [{ old_string: input.old_string as string, new_string: input.new_string as string, replace_all: input.replace_all as boolean }];
  let after = before;
  for (const e of edits) {
    const from = String(e.old_string ?? "");
    const to = String(e.new_string ?? "");
    if (!from) after = to + after;
    else after = e.replace_all ? after.split(from).join(to) : after.replace(from, () => to);
  }
  return { path, before, after };
}

// ---------------- Model, mode, effort ----------------

async function savePref(key: "model" | "effort" | "mode", value: string, agent: ActiveAgentId = agentNow()) {
  if (agent === "claude") A.updateSettings(key === "model" ? { claudeModel: value } : key === "effort" ? { claudeEffort: value } : { claudeMode: value as ClaudePermMode });
  else {
    const prefs = getState().settings.agentPrefs;
    A.updateSettings({ agentPrefs: { ...prefs, [agent]: { ...prefs[agent], [key]: value } } });
  }
}

export async function setClaudeMode(mode: string) {
  const tab = activeSessionTab();
  patchTab(tab.key, { mode });
  await savePref("mode", mode, tab.agent);
  await api.agentControl(tab.agent, tab.key, { type: "control_request", request: { subtype: "set_permission_mode", mode } }).catch(() => false);
}

export async function setClaudeModel(model: string) {
  const tab = activeSessionTab();
  const curEffort = agentChoice(tab.agent, tab.key).effort;
  const levels = effortLevelsFor(tab.agent, selectedModel(tab.claudeModels, model), agentInfoEfforts(tab.agent));
  const resetEffort = !!curEffort && curEffort !== "auto" && (levels === null || !levels.includes(curEffort));
  patchTab(tab.key, { model, ...(resetEffort ? { effort: "auto" } : {}) });
  await savePref("model", model, tab.agent);
  if (resetEffort) await savePref("effort", "auto", tab.agent);
  await api.agentControl(tab.agent, tab.key, { type: "control_request", request: { subtype: "set_model", model } }).catch(() => false);
  if (resetEffort && tab.agent === "claude") {
    await api.agentControl("claude", tab.key, { type: "control_request", request: { subtype: "apply_flag_settings", settings: { effortLevel: null } } }).catch(() => false);
  }
}

export async function setClaudeEffort(effort: string) {
  const tab = activeSessionTab();
  patchTab(tab.key, { effort });
  await savePref("effort", effort, tab.agent);
  if (tab.agent !== "claude") return;
  const next = effectiveClaudeChoice(tab.key).effort;
  await api.agentControl("claude", tab.key, { type: "control_request", request: { subtype: "apply_flag_settings", settings: { effortLevel: next } } }).catch(() => false);
}

export async function setClaudeUltracode(on: boolean) {
  A.updateSettings({ claudeUltracode: on });
  await api.agentControl("claude", activeSessionTab().key, { type: "control_request", request: { subtype: "apply_flag_settings", settings: { ultracode: on ? true : null } } }).catch(() => false);
}

export async function setClaudeFast(on: boolean) {
  A.updateSettings({ claudeFast: on });
  await api.agentControl("claude", activeSessionTab().key, { type: "control_request", request: { subtype: "apply_flag_settings", settings: { fastMode: on ? true : null } } }).catch(() => false);
}

export async function setClaudeThinking(on: boolean) {
  A.updateSettings({ claudeThinking: on });
  await api.agentControl("claude", activeSessionTab().key, { type: "control_request", request: { subtype: "apply_flag_settings", settings: { alwaysThinkingEnabled: on ? null : false } } }).catch(() => false);
}

export function modesAvailable(agent: string = agentNow()) {
  const s = getState();
  const tab = activeSessionTab();
  if (agent === "claude") return claudeModesAvailable(s.claude, selectedModel(tab.claudeModels, agentChoice("claude", tab.key).model), s.settings.allowDangerousModes);
  const base = agentMeta(agent).caps.modes;
  const modes = base.length ? base : tab.agentModes;
  return s.settings.allowDangerousModes ? modes : modes.filter((m) => !/yolo|bypass|danger|full-?access/i.test(m.id));
}

export function cycleClaudeMode() {
  const order = modesAvailable().map((m) => m.id).filter((id) => id !== "bypassPermissions");
  if (!order.length) return;
  const cur = agentChoice().mode;
  void setClaudeMode(order[(order.indexOf(cur) + 1) % order.length]);
}

// ---------------- Percakapan & riwayat ----------------

function closeCurrent() {
  const tab = activeSessionTab();
  const key = tab.key;
  const c = convs.get(key);
  if (c) c.closing = true;
  void api.agentClose(tab.agent, key).catch(() => {});
}

export function newConversation() {
  closeCurrent();
  const tab = activeSessionTab();
  const freshKey = newChatKey();
  const nextTab: AgentSessionTab = {
    ...makeTab({
      key: freshKey,
      title: tab.worktree ? tab.title : undefined,
      agent: tab.agent,
      worktree: tab.worktree,
      byokProfileId: tab.byokProfileId,
      mode: tab.mode,
      model: tab.model,
      effort: tab.effort,
    }),
  };
  useAgentSessions.setState((st) => ({
    activeTabKey: freshKey,
    tabs: st.tabs.map((t) => (t.key === tab.key ? nextTab : t)),
  }));
  syncMainStoreFromTab(nextTab);
}

/** Lanjutkan sesi lama pada tab aktif. */
export async function resumeSession(id: string) {
  const tab = activeSessionTab();
  const cwd = effectiveCwd(tab.key);
  let lines: string[];
  try {
    lines = await api.agentSessionLoad(tab.agent, cwd, id);
  } catch (e) {
    toast(errMsg(e), "error");
    return;
  }
  closeCurrent();
  const key = newChatKey();
  const nextTab: AgentSessionTab = {
    ...makeTab({ key, title: tab.title, agent: tab.agent, worktree: tab.worktree, byokProfileId: tab.byokProfileId }),
    chatSession: id,
  };
  useAgentSessions.setState((st) => ({
    activeTabKey: key,
    tabs: st.tabs.map((t) => (t.key === tab.key ? nextTab : t)),
  }));
  syncMainStoreFromTab(nextTab);
  const c = conv(key);
  for (const line of lines) {
    let ev: Wire;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === "assistant") onAssistant(key, c, ev.message);
    else if (ev.type === "user") {
      const content = ev.message?.content;
      const texts = typeof content === "string" ? [content] : Array.isArray(content) ? content.filter((p: Wire) => p?.type === "text").map((p: Wire) => String(p.text ?? "")) : [];
      const images = Array.isArray(content) ? content.filter((p: Wire) => p?.type === "image").length : 0;
      if (texts.length && !/^<(command|local-command|system)/.test(texts[0].trim())) {
        const text = texts[texts.length - 1];
        const m = /### (?:Permintaan|Request)\n(?![\s\S]*### (?:Permintaan|Request)\n)/.exec(text);
        pushTo(key, { role: "user", text: m ? text.slice(m.index + m[0].length) : text, context: m ? tl("konteks") : undefined, images: images || undefined });
      }
      if (Array.isArray(content) && content.some((p: Wire) => p?.type === "tool_result")) onUser(key, c, ev.message);
    }
  }
  for (const m of tabChat(key)) if (m.tool?.status === "running") updateIn(key, m.id, { tool: { ...m.tool, status: "ok" } });
  pushTo(key, { role: "info", text: tl("Percakapan dilanjutkan. Pesan berikutnya meneruskan sesi ini.") });
}

// ---------------- Pintasan dari bagian lain aplikasi ----------------

function excerpt(text: string, line: number, radius = 25): string {
  const lines = text.split("\n");
  const from = Math.max(0, line - 1 - radius);
  const to = Math.min(lines.length, line + radius);
  const w = String(to).length;
  return lines
    .slice(from, to)
    .map((l, i) => `${String(from + i + 1).padStart(w)}${from + i + 1 === line ? " >" : "  "} ${l}`)
    .join("\n");
}

export async function explainProblem(path: string, p: Problem) {
  const root = effectiveCwd();
  const text = docs.currentText(path) ?? "";
  const rel = relative(root, path);
  await sendToClaude(`${tl("Jelaskan kenapa error ini muncul dan beri perbaikan yang tepat.")}\n\n${tl("Error di {loc}", { loc: `${rel}:${p.line}:${p.col}` })} — ${p.message}`, {
    extraContext: { label: tl("Potongan {file} sekitar baris {line}", { file: rel, line: p.line }), body: "```\n" + excerpt(text, p.line) + "\n```" },
  });
}

export async function fixProblemWithAgent(path: string, p: Problem) {
  const root = effectiveCwd();
  const text = docs.currentText(path) ?? "";
  const rel = relative(root, path);
  const what = p.message ? `${tl("Error di {loc}", { loc: `${rel}:${p.line}:${p.col}` })} — ${p.message}` : `${rel}:${p.line}`;
  await sendToClaude(`${tl("Perbaiki masalah ini langsung di berkasnya. Ubah seperlunya saja, lalu jelaskan singkat apa yang diubah.")}\n\n${what}`, {
    extraContext: { label: tl("Potongan {file} sekitar baris {line}", { file: rel, line: p.line }), body: "```\n" + excerpt(text, p.line) + "\n```" },
    includeFile: false,
  });
}

export async function explainTerminal(key: string) {
  const { recentOutput } = await import("../terminal/terminals");
  const sess = getState().terminals.find((t) => t.key === key);
  const out = recentOutput(key, 6000);
  if (!out) return toast(tl("Belum ada output untuk dijelaskan."));
  await sendToClaude(tl("Jelaskan error di output terminal ini dan cara memperbaikinya."), {
    extraContext: {
      label: `${tl("Output terminal")}${sess?.command ? ` ${tl("dari {cmd}", { cmd: `\`${sess.command}\`` })}` : ""}${sess?.exitCode != null ? ` ${tl("(kode keluar {code})", { code: sess.exitCode })}` : ""}`,
      body: "```\n" + out + "\n```",
    },
    includeFile: false,
  });
}

export function explainSelection() {
  const tab = activeTab();
  if (!tab) return;
  void sendToClaude(tl("Jelaskan kode ini secara singkat dan beri saran perbaikan kalau ada."), { includeSelection: true, includeFile: true });
}

export async function applyCodeToActive(code: string) {
  const tab = activeTab();
  if (!tab || tab.kind !== "text") return toast(tl("Buka berkas tujuan dulu."));
  const { openCompare } = await import("../panels/compare");
  openCompare({
    title: tl("Terapkan kode agen ke {file}?", { file: basename(tab.id) }),
    leftLabel: tl("Sekarang"),
    rightLabel: tl("Usulan agen"),
    left: docs.currentText(tab.id) ?? "",
    right: code,
    acceptLabel: tl("Terapkan"),
    onAccept: () => docs.setDocumentText(tab.id, code),
  });
}
