// Kotak pesan Claude: @-mention berkas, slash command, lampiran gambar, chip konteks,
// serta pemilih mode izin, model, dan effort (seperti ekstensi Claude Code di VS Code).

import {
  ArrowUp,
  AtSign,
  Brain,
  Check,
  ChevronDown,
  FileCode2,
  Folder,
  Gauge,
  ImagePlus,
  ListChecks,
  ListPlus,
  Pencil,
  Play,
  Pause,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Square,
  TextCursorInput,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCursorSelector } from "../editor/cursorStore";
import * as docs from "../editor/documents";
import { FileIcon } from "../components/FileIcon";
import { fuzzyFilter } from "../lib/fuzzy";
import { prettyKeys } from "../lib/keys";
import { api } from "../lib/ipc";
import { basename, relative } from "../lib/paths";
import { projectFiles } from "../lib/projectFiles";
import { MENTIONS } from "./mentions";
import { activeTab, promptDialog, toast, useStore } from "../state/store";
import { useExtHost } from "../exthost/state";
import { errMsg } from "../lib/ipc";
import {
  agentChoice,
  agentMeta,
  cancelClaude,
  clearQueuedPrompts,
  compactConversation,
  cycleClaudeMode,
  editQueuedPrompt,
  enqueuePrompt,
  hydrateWorkspaceQueue,
  newConversation,
  refreshAgentModels,
  removeQueuedPrompt,
  sendToClaude,
  setClaudeEffort,
  setClaudeMode,
  setClaudeModel,
  setClaudeUltracode,
  setClaudeFast,
  setClaudeThinking,
  setTabDraft,
  toggleQueuePause,
  modesAvailable,
  NATIVE_CLI_SLASH_CMDS,
  NATIVE_SLASH_AGENTS,
  useAgentSessions,
  type ComposerImage,
} from "./claude";
import { effortLabel, effortLevelsFor, EFFORTS, modelChoices, selectedModel } from "./options";
import { tl } from "../i18n";

type Img = ComposerImage;

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function formatMentionToken(word: string): string {
  return /\s/.test(word) ? `"${word}"` : word;
}

function readImage(file: File): Promise<Img | null> {
  return new Promise((resolve) => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return resolve(null);
    if (file.size > MAX_IMAGE_BYTES) {
      toast(tl("{name} lebih dari 5 MB.", { name: file.name || tl("Gambar") }), "error");
      return resolve(null);
    }
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve({
        media_type: file.type,
        data: url.slice(url.indexOf(",") + 1),
        url,
        name: file.name || "gambar",
      });
    };
    r.onerror = () => resolve(null);
    r.readAsDataURL(file);
  });
}

// ---------------- Popover pilihan ----------------

interface Choice<T extends string> {
  id: T;
  label: string;
  hint?: string;
}

function Picker<T extends string>({
  label,
  icon,
  value,
  choices,
  onPick,
  onOpen,
  headerAction,
  className = "",
  title,
}: {
  label: string;
  icon: React.ReactNode;
  value: T;
  choices: Choice<T>[];
  onPick: (v: T) => void;
  onOpen?: () => void;
  headerAction?: React.ReactNode;
  className?: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  const cur = choices.find((c) => c.id === value);
  return (
    <div className={`cz-picker ${className}`} ref={ref}>
      <button
        type="button"
        className="cz-pick-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title}
        onClick={() =>
          setOpen((v) => {
            if (!v) onOpen?.();
            return !v;
          })
        }
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
      >
        {icon}
        <span>{cur?.label ?? label}</span>
        <ChevronDown size={11} aria-hidden />
      </button>
      {open && (
        <div className="cz-pop" role="listbox" aria-label={label}>
          <div className="cz-pop-title" style={headerAction ? { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 } : undefined}>
            <span>{label}</span>
            {headerAction}
          </div>
          {choices.map((c) => (
            <button
              key={c.id}
              role="option"
              aria-selected={c.id === value}
              className={`cz-pop-item ${c.id === value ? "is-on" : ""}`}
              onClick={() => {
                onPick(c.id);
                setOpen(false);
              }}
            >
              <span className="cz-pop-check">
                {c.id === value && <Check size={12} />}
              </span>
              <span className="cz-pop-text">
                <strong>{c.label}</strong>
                {c.hint && <span>{c.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const MODE_ICON: Record<string, React.ReactNode> = {
  default: <ShieldQuestion size={12} aria-hidden />,
  untrusted: <ShieldQuestion size={12} aria-hidden />,
  acceptEdits: <Pencil size={12} aria-hidden />,
  "on-request": <Pencil size={12} aria-hidden />,
  plan: <ListChecks size={12} aria-hidden />,
  "read-only": <ListChecks size={12} aria-hidden />,
  auto: <ShieldCheck size={12} aria-hidden />,
  bypassPermissions: <ShieldAlert size={12} aria-hidden />,
};

// ---------------- Saran @ dan / ----------------

type SlashBadge = "CLI" | "Skill" | "MCP" | "Ext" | "IDE";

interface Suggest {
  kind: "file" | "cmd";
  items: { id: string; label: string; detail?: string; badge?: SlashBadge; ctx?: boolean; folder?: boolean; run: () => void }[];
}

interface DiscoveredMcpPrompt {
  serverId: string;
  serverName: string;
  prompt: { name: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] };
}

function uniqueFolders(paths: string[]): string[] {
  const seen = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      seen.add(acc);
    }
  }
  return [...seen].sort();
}

type CustomSkill = {
  id: string;
  name: string;
  kind: "skill" | "command";
  scope: "global" | "project";
  description: string;
  argumentHint?: string;
  body: string;
  filePath: string;
};

function expandSkillArgs(body: string, argsRaw: string): string {
  const trimmed = argsRaw.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  return body
    .replace(/\{\{\s*args\s*\}\}/gi, trimmed)
    .replace(/\$ARGUMENTS\b/g, trimmed)
    .replace(/\$([1-9])\b/g, (_m, idx) => parts[Number(idx) - 1] ?? "")
    .trim();
}
const LOCAL_CMDS = [
  { name: "compact", description: tl("Ringkas konteks percakapan panjang") },
  { name: "model", description: tl("Ganti model") },
  { name: "effort", description: tl("Ganti tingkat effort") },
  { name: "mode", description: tl("Ganti mode izin") },
  { name: "clear", description: tl("Mulai percakapan baru") },
  { name: "resume", description: tl("Lanjutkan percakapan sebelumnya") },
  { name: "ultracode", description: tl("Nyalakan atau matikan Ultracode") },
];

export function Composer({ onShowHistory }: { onShowHistory: () => void }) {
  const running = useStore((s) => s.chatRunning);
  const storeRoot = useStore((s) => s.root);
  const storeAgent = useStore((s) => s.settings.agent);
  const activeTabKey = useAgentSessions((s) => s.activeTabKey);
  const activeTabSession = useAgentSessions((s) => s.tabs.find((t) => t.key === s.activeTabKey));
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const root = activeTabSession?.worktree?.path ?? storeRoot;
  const includeDefault = useStore((s) => s.settings.claudeIncludeFile);
  const agent = activeTabSession?.agent ?? storeAgent;
  const dynModes = useStore((s) => s.agentModes);
  const meta = agentMeta(agent, byokName);
  const baseCaps = meta.caps;
  // Pilihan per tab & per agen.
  const tabChoiceKey = `${activeTabKey}|${activeTabSession?.mode ?? ""}|${activeTabSession?.model ?? ""}|${activeTabSession?.effort ?? ""}`;
  const choice = useStore((s) => (agent === "claude" ? `${s.settings.claudeModel}|${s.settings.claudeEffort}|${s.settings.claudeMode}` : JSON.stringify(s.settings.agentPrefs[agent] ?? {})));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { model, effort, mode } = useMemo(() => agentChoice(agent, activeTabKey), [agent, choice, tabChoiceKey, activeTabKey]);
  const models = useStore((s) => s.claudeModels);
  const modelsRefreshing = useAgentSessions((s) => s.modelsRefreshing);
  const claudeInfo = useStore((s) => s.claude);
  const agentInfoStatus = useStore((s) => s.agentStatus[agent] ?? (agent === "claude" ? s.claude : undefined));
  const allowDangerous = useStore((s) => s.settings.allowDangerousModes);
  const ultracodeOn = useStore((s) => s.settings.claudeUltracode);
  const fastOn = useStore((s) => s.settings.claudeFast);
  const thinkingOn = useStore((s) => s.settings.claudeThinking);
  const fastInfo = useStore((s) => s.claudeFastInfo);
  const ultracodeAvail = useStore((s) => s.claudeUltracodeAvailable);
  const caps = useMemo(() => ({ ...baseCaps, modes: modesAvailable(agent) }), [agent, baseCaps, dynModes, claudeInfo, models, allowDangerous, tabChoiceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const cliCommands = useStore((s) => s.claudeCommands);
  const extChatParticipants = useExtHost((s) => s.chatParticipants);
  const usage = useStore((s) => s.chatUsage);
  const tab = useStore((s) => activeTab(s));
  const selKey = useCursorSelector((c) => (c.sel > 0 ? `${c.line}:${c.col}:${c.sel}` : ""));
  const focusedGroup = useStore((s) => s.focusedGroup);

  const text = activeTabSession?.draftText ?? "";
  const images = activeTabSession?.draftImages ?? [];
  const queue = activeTabSession?.queue ?? [];
  const queuePaused = useAgentSessions((s) => s.queuePaused);
  const setText = (next: string | ((prev: string) => string)) => {
    const cur = useAgentSessions.getState().tabs.find((t) => t.key === activeTabKey)?.draftText ?? "";
    const val = typeof next === "function" ? next(cur) : next;
    setTabDraft(activeTabKey, { draftText: val });
  };
  const setImages = (next: Img[] | ((prev: Img[]) => Img[])) => {
    const cur = useAgentSessions.getState().tabs.find((t) => t.key === activeTabKey)?.draftImages ?? [];
    const val = typeof next === "function" ? next(cur) : next;
    setTabDraft(activeTabKey, { draftImages: val });
  };
  const [includeFile, setIncludeFile] = useState(includeDefault ?? false);
  const [useSel, setUseSel] = useState(true);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [sel, setSel] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);
  const [mcpPrompts, setMcpPrompts] = useState<DiscoveredMcpPrompt[]>([]);
  const mcpPromptsLoadedRef = useRef<string | null | undefined>(undefined);
  const [skillPreview, setSkillPreview] = useState<{ skill: CustomSkill; expanded: string } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const files = useRef<string[]>([]);

  useEffect(() => {
    setSuggest(null);
    setSkillPreview(null);
  }, [activeTabKey]);

  useEffect(() => {
    let alive = true;
    void api
      .agentSkillsList(root)
      .then((res) => {
        if (alive) setCustomSkills(res.items ?? []);
      })
      .catch(() => {
        if (alive) setCustomSkills([]);
      });
    return () => {
      alive = false;
    };
  }, [root]);

  useEffect(() => setIncludeFile(includeDefault ?? false), [includeDefault]);
  useEffect(() => {
    mcpPromptsLoadedRef.current = undefined;
    setMcpPrompts([]);
  }, [root]);
  useEffect(() => {
    if (suggest?.kind === "cmd" && text.startsWith("/")) {
      const selPos = area.current?.selectionStart;
      refreshSuggest(text, selPos && selPos > 0 ? selPos : text.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpPrompts, customSkills, cliCommands, extChatParticipants]);
  useEffect(() => {
    if (root) {
      void projectFiles(root).then((f) => (files.current = f));
    }
  }, [root]);
  useEffect(() => {
    if (root) {
      void hydrateWorkspaceQueue(root, activeTabKey);
    }
  }, [root, activeTabKey]);

  const selection = useMemo(
    () =>
      tab?.kind === "text" && selKey
        ? docs.selectionInfo(focusedGroup)
        : null,
    [tab, selKey, focusedGroup],
  );
  useEffect(() => setUseSel(true), [selection?.from, selection?.to]);
  const fileName = tab?.kind === "text" ? tab.name : null;
  const relTab =
    tab?.kind === "text" && root ? relative(root, tab.id) : fileName;

  const modelList = agent === "claude" ? modelChoices(models) : [{ value: "default", displayName: tl("Bawaan"), description: tl("Model bawaan agen") }, ...models.filter((m) => m.value !== "default")];
  const modelValue = modelList.some((m) => m.value === model)
    ? model
    : "default";
  const modelObj = selectedModel(models, modelValue);
  // Semua agen: daftar effort mengikuti kemampuan model aktif (atau CLI); null = sembunyikan kontrol Effort.
  const effortLevels = effortLevelsFor(agent, modelObj, agentInfoStatus?.efforts);
  const showEffort = caps.effort && effortLevels !== null;
  const effortChoices = effortLevels ? [EFFORTS[0], ...effortLevels.map((id) => ({ id, label: effortLabel(id) }))] : [EFFORTS[0]];
  const showUltracode = agent === "claude" && ultracodeAvail && effortLevels !== null;

  // ---- saran ----
  const refreshSuggest = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    if (at) {
      const q = at[2];
      // Dismiss @-suggest if user immediately typed a leading slash (e.g. "@/").
      if (q.startsWith("/")) {
        setSuggest(null);
        return;
      }
      // Baru mengetik "@": muat ulang daftar berkas (berkas baru, termasuk buatan agen).
      if (!q && root) void projectFiles(root).then((f) => (files.current = f));
      const start = caret - q.length - 1;
      const hits = root ? fuzzyFilter(q, files.current, (f) => f, 8) : [];
      const insert = (word: string) => {
        const formatted = formatMentionToken(word);
        const next = value.slice(0, start) + "@" + formatted + " " + value.slice(caret);
        setText(next);
        setSuggest(null);
        requestAnimationFrame(() => {
          const pos = start + formatted.length + 2;
          area.current?.setSelectionRange(pos, pos);
          area.current?.focus();
        });
      };
      const ctxHits = MENTIONS.filter((m) => m.id.startsWith(q.toLowerCase()));
      const folderHits = root && q ? fuzzyFilter(q, uniqueFolders(files.current), (f) => f, 4) : [];
      const items = [
        ...ctxHits.map((m) => ({ id: m.label, label: m.label, detail: m.hint, ctx: true, run: () => insert(m.id) })),
        ...folderHits.map((h) => ({ id: `dir:${h.item}`, label: `${h.item}/`, detail: tl("Folder"), folder: true, run: () => insert(`${h.item}/`) })),
        ...hits.map((h) => ({ id: h.item, label: basename(h.item), detail: h.item, run: () => insert(h.item) })),
      ];
      setSuggest(items.length ? { kind: "file", items } : null);
      setSel(0);
      return;
    }
    const slash = /^\/([\w:.-]*)$/.exec(before);
    if (slash) {
      const q = slash[1].toLowerCase();
      // Muat daftar MCP Prompts secara on-demand hanya saat pengguna mengetik `/` (nol fetch latar saat mount).
      if (mcpPromptsLoadedRef.current !== root) {
        mcpPromptsLoadedRef.current = root;
        void api
          .mcpPrompts(root)
          .then((res) => setMcpPrompts(res.prompts ?? []))
          .catch(() => setMcpPrompts([]));
      }
      const canCompact = agent === "byok" || agent === "claude" || agent === "antigravity" || agent === "codex" || agent === "acp";
      const ideEntries = LOCAL_CMDS.filter((c) =>
        c.name === "compact"
          ? canCompact
          : c.name === "ultracode"
            ? agent === "claude" && ultracodeAvail
            : c.name === "resume"
              ? caps.history
              : c.name === "effort"
                ? showEffort
                : c.name === "mode"
                  ? caps.modes.length > 0
                  : c.name === "model"
                    ? caps.models
                    : true
      ).map((c) => ({ name: c.name, description: c.description, badge: "IDE" as SlashBadge, local: true }));

      const seenNames = new Set(ideEntries.map((c) => c.name.toLowerCase()));
      const cliEntries = cliCommands
        .filter((c) => c.name && !seenNames.has(c.name.toLowerCase()))
        .map((c) => {
          seenNames.add(c.name.toLowerCase());
          return { name: c.name, description: c.description || tl("Perintah CLI {name}", { name: meta.short }), badge: "CLI" as SlashBadge, local: false };
        });

      const skillEntries = customSkills
        .filter((s) => s.name && !seenNames.has(s.name.toLowerCase()))
        .map((s) => {
          seenNames.add(s.name.toLowerCase());
          return {
            name: s.name,
            description: `${s.description || s.kind}${s.argumentHint ? ` (${s.argumentHint})` : ""}`,
            badge: "Skill" as SlashBadge,
            local: false,
          };
        });

      const mcpEntries = mcpPrompts.map((p) => ({
        name: `mcp:${p.serverId}:${p.prompt.name}`,
        description: p.prompt.description ? `${p.serverName} — ${p.prompt.description}` : p.serverName,
        badge: "MCP" as SlashBadge,
        local: false,
      }));

      const extEntries: { name: string; description: string; badge: SlashBadge; local: boolean }[] = [];
      for (const p of Object.values(extChatParticipants)) {
        const pid = p.id || p.name;
        if (!pid) continue;
        extEntries.push({
          name: `ext:${pid}`,
          description: p.description || p.fullName || p.owner || tl("ExtHost Chat Participant"),
          badge: "Ext",
          local: false,
        });
        for (const sub of p.commands ?? []) {
          if (!sub.name) continue;
          extEntries.push({
            name: `ext:${pid}:${sub.name}`,
            description: sub.description || p.fullName || pid,
            badge: "Ext",
            local: false,
          });
        }
      }

      const all = [...cliEntries, ...skillEntries, ...mcpEntries, ...extEntries, ...ideEntries];
      const matches = all.filter((c) => {
        if (!q) return true;
        return c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
      });
      matches.sort((a, b) => {
        const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (ap !== bp) return ap - bp;
        return 0;
      });
      const items = matches.slice(0, 40).map((c) => ({
        id: `${c.badge}:${c.name}`,
        label: `/${c.name}`,
        detail: c.description,
        badge: c.badge,
        run: () => runSlash(c.name, c.local),
      }));
      setSuggest(items.length ? { kind: "cmd", items } : null);
      setSel(0);
      return;
    }
    setSuggest(null);
  };

  const runSlash = (name: string, local: boolean) => {
    setSuggest(null);
    if (!local) {
      setText(`/${name} `);
      area.current?.focus();
      return;
    }
    setText("");
    if (name === "compact") void compactConversation(activeTabKey);
    else if (name === "clear") newConversation();
    else if (name === "resume") onShowHistory();
    else if (name === "mode") cycleClaudeMode();
    else if (name === "ultracode") void setClaudeUltracode(!ultracodeOn);
    else
      (
        document.querySelector(
          `.cz-picker.pick-${name} .cz-pick-btn`,
        ) as HTMLButtonElement | null
      )?.click();
  };

  const send = async () => {
    const prompt = text.trim();
    if (!prompt && !images.length) return;
    const withSel = !!selection && useSel;
    const mcpSlash = /^\/mcp:([^:\s]+):([^\s]+)(?:\s+([\s\S]*))?$/.exec(prompt);
    if (mcpSlash && !running) {
      const [, serverId, promptName, rawArgs = ""] = mcpSlash;
      const found = mcpPrompts.find((p) => p.serverId === serverId && p.prompt.name === promptName);
      const args: Record<string, string> = {};
      const argList = found?.prompt.arguments ?? [];
      if (argList.length === 1 && rawArgs.trim()) {
        args[argList[0].name] = rawArgs.trim();
      } else {
        for (const a of argList) {
          const val = await promptDialog(`${promptName}: ${a.name}`, {
            message: a.description,
            placeholder: a.name,
            validate: (v) => (a.required && !v.trim() ? tl("{label} wajib diisi.", { label: a.name }) : null),
          });
          if (val === null) return;
          if (val.trim()) args[a.name] = val.trim();
        }
      }
      try {
        const res = await api.mcpGetPrompt(serverId, promptName, Object.keys(args).length ? args : undefined, root);
        const expanded = res.messages.map((m) => m.content.text ?? "").filter(Boolean).join("\n\n");
        if (!expanded.trim()) {
          toast(tl("Prompt MCP tidak mengembalikan teks."), "info");
          return;
        }
        const ok = await sendToClaude(expanded, {
          includeFile: includeFile && !withSel,
          includeSelection: withSel,
          images: images.map(({ media_type, data }) => ({ media_type, data })),
        });
        if (ok) {
          setText("");
          setImages([]);
        }
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return;
    }
    const slashMatch = /^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(prompt);
    if (slashMatch && !running) {
      const slashCmd = slashMatch[1].toLowerCase();
      const isNativeCliCmd =
        NATIVE_SLASH_AGENTS.has(agent) &&
        (NATIVE_CLI_SLASH_CMDS.has(slashCmd) ||
          cliCommands.some(
            (c) => c.name.toLowerCase() === slashCmd && (c as { source?: string }).source === "cli"
          ));
      if (!isNativeCliCmd) {
        const matchedSkill = customSkills.find((s) => s.name.toLowerCase() === slashCmd);
        if (matchedSkill) {
          const expanded = expandSkillArgs(matchedSkill.body, slashMatch[2] ?? "");
          setSkillPreview({ skill: matchedSkill, expanded });
          setSuggest(null);
          return;
        }
      }
    }
    if (running) {
      enqueuePrompt(activeTabKey, {
        text: prompt,
        includeFile: includeFile && !withSel,
        includeSelection: withSel,
        images: [...images],
      });
      setText("");
      setImages([]);
      setSuggest(null);
      return;
    }
    if (/^\/compact$/i.test(prompt) && (agent === "byok" || agent === "claude" || agent === "antigravity" || agent === "codex" || agent === "acp")) {
      setText("");
      setSuggest(null);
      await compactConversation(activeTabKey);
      return;
    }
    const ok = await sendToClaude(prompt, {
      includeFile: includeFile && !withSel,
      includeSelection: withSel,
      images: images.map(({ media_type, data }) => ({ media_type, data })),
    });
    if (ok) {
      setText("");
      setImages([]);
    }
  };

  const addFiles = async (list: FileList | File[]) => {
    if (!caps.images) {
      toast(tl("Agen ini belum menerima gambar."), "info");
      return;
    }
    const got = (await Promise.all([...list].map(readImage))).filter(
      Boolean,
    ) as Img[];
    if (got.length) setImages((cur) => [...cur, ...got].slice(0, 8));
  };

  const ctxPct =
    usage && usage.window
      ? Math.min(100, Math.round((usage.context / usage.window) * 100))
      : null;

  return (
    <div
      className={`claude-composer ${dragOver ? "is-drop" : ""}`}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes("Files") ||
          e.dataTransfer.types.includes("text/x-alexel-path") ||
          e.dataTransfer.types.includes("text/x-alexel-tab")
        ) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        const internal =
          e.dataTransfer.getData("text/x-alexel-path") ||
          e.dataTransfer.getData("text/x-alexel-tab");
        if (internal) {
          e.preventDefault();
          const rel = root ? relative(root, internal) : internal;
          setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${formatMentionToken(rel)} `);
          return;
        }
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void addFiles(e.dataTransfer.files);
        }
      }}
    >
      {skillPreview && (
        <div className="cz-queue" role="region" aria-label={tl("Pratinjau skill sebelum kirim")}>
          <div className="cz-queue-head">
            <ListChecks size={12} aria-hidden />
            <span>
              /{skillPreview.skill.name} ({skillPreview.skill.scope}/{skillPreview.skill.kind})
            </span>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setText(skillPreview.expanded);
                setSkillPreview(null);
                area.current?.focus();
              }}
            >
              {tl("Edit")}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-claude"
              onClick={() => {
                const body = skillPreview.expanded;
                const withSel = !!selection && useSel;
                setSkillPreview(null);
                void sendToClaude(body, {
                  includeFile: includeFile && !withSel,
                  includeSelection: withSel,
                  images: images.map(({ media_type, data }) => ({ media_type, data })),
                }).then((ok) => {
                  if (ok) {
                    setText("");
                    setImages([]);
                  }
                });
              }}
            >
              {tl("Kirim")}
            </button>
            <button type="button" className="cz-queue-btn" aria-label={tl("Tutup")} onClick={() => setSkillPreview(null)}>
              <X size={11} />
            </button>
          </div>
          <pre className="hint" style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", maxHeight: 120, overflow: "auto" }}>
            {skillPreview.expanded}
          </pre>
        </div>
      )}
      {queue.length > 0 && (
        <div className="cz-queue" aria-label={tl("Antrean pesan")}>
          <div className="cz-queue-head">
            <ListPlus size={12} aria-hidden />
            <span>
              {queuePaused
                ? tl("Antrean dijeda ({n})", { n: queue.length })
                : tl("Antrean ({n}) — dikirim otomatis setelah selesai", { n: queue.length })}
            </span>
            <span className="spacer" />
            <button
              type="button"
              className="cz-queue-btn"
              title={queuePaused ? tl("Lanjutkan antrean") : tl("Jeda antrean")}
              aria-label={queuePaused ? tl("Lanjutkan antrean") : tl("Jeda antrean")}
              onClick={() => toggleQueuePause(activeTabKey)}
            >
              {queuePaused ? <Play size={11} /> : <Pause size={11} />}
            </button>
            <button
              type="button"
              className="cz-queue-btn"
              title={tl("Bersihkan antrean")}
              aria-label={tl("Bersihkan antrean")}
              onClick={() => clearQueuedPrompts(activeTabKey)}
            >
              <X size={11} />
            </button>
          </div>
          <ul className="cz-queue-list">
            {queue.map((q) => (
              <li key={q.id} className="cz-queue-item">
                <span className="cz-queue-text" title={q.text}>
                  {q.text || tl("({n} gambar)", { n: q.images.length })}
                </span>
                <button
                  type="button"
                  className="cz-queue-btn"
                  title={tl("Edit pesan antrean")}
                  aria-label={tl("Edit pesan antrean")}
                  onClick={() => {
                    editQueuedPrompt(activeTabKey, q.id);
                    area.current?.focus();
                  }}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  className="cz-queue-btn"
                  title={tl("Batalkan dari antrean")}
                  aria-label={tl("Batalkan dari antrean")}
                  onClick={() => removeQueuedPrompt(activeTabKey, q.id)}
                >
                  <X size={11} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="cz-box">
        <div className="cz-chips">
          {selection && relTab ? (
            <button
              className={`chip ${useSel ? "is-on" : ""}`}
              onClick={() => setUseSel((v) => !v)}
              aria-pressed={useSel}
              title={tl("Seleksi di editor ikut dikirim")}
            >
              <TextCursorInput size={12} aria-hidden /> {basename(relTab)}:
              {selection.from}
              {selection.to !== selection.from ? `-${selection.to}` : ""}
            </button>
          ) : (
            <button
              className={`chip ${includeFile ? "is-on" : ""}`}
              onClick={() => setIncludeFile((v) => !v)}
              disabled={!fileName}
              aria-pressed={includeFile}
              title={includeFile ? tl("Isi berkas aktif ikut dikirim (klik untuk lepas)") : tl("Lampirkan isi berkas aktif (opsional)")}
            >
              <FileCode2 size={12} aria-hidden />{" "}
              {fileName ?? tl("tidak ada berkas")}
            </button>
          )}
          {images.map((im, i) => (
            <span key={i} className="cz-thumb" title={im.name}>
              <img src={im.url} alt={im.name} />
              <button
                aria-label={tl("Hapus {name}", { name: im.name })}
                onClick={() =>
                  setImages((cur) => cur.filter((_, j) => j !== i))
                }
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>

        {suggest && suggest.items.length > 0 && (
          <div
            className="cz-suggest"
            role="listbox"
            aria-label={suggest.kind === "file" ? tl("Berkas") : tl("Perintah")}
          >
            {suggest.items.map((it, i) => (
              <button
                key={it.id}
                role="option"
                aria-selected={i === sel}
                className={`cz-sug ${i === sel ? "is-sel" : ""}`}
                onMouseMove={() => setSel(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={it.run}
              >
                {it.ctx ? (
                  <AtSign size={13} className="cz-ctx-icon" aria-hidden />
                ) : it.folder ? (
                  <Folder size={14} className="cz-ctx-icon" aria-hidden />
                ) : suggest.kind === "file" ? (
                  <FileIcon filename={it.label} size={14} />
                ) : (
                  <span className="cz-slash">/</span>
                )}
                <span className="cz-sug-label">
                  {suggest.kind === "file" ? it.label : it.label.slice(1)}
                </span>
                {it.badge && (
                  <span className={`cz-sug-badge is-${it.badge.toLowerCase()}`}>{it.badge}</span>
                )}
                {it.detail && (
                  <span className="cz-sug-detail">{it.detail}</span>
                )}
              </button>
            ))}
          </div>
        )}

        <textarea
          id="claude-input"
          ref={area}
          className="cz-input"
          placeholder={
            running
              ? tl("Ketik pesan berikutnya untuk diantrekan saat {name} selesai…", { name: meta.short })
              : tl("Tanya {name}, @ untuk berkas, / untuk perintah", { name: meta.short })
          }
          value={text}
          rows={2}
          onChange={(e) => {
            setText(e.target.value);
            refreshSuggest(e.target.value, e.target.selectionStart);
          }}
          onPaste={(e) => {
            const imgs = [...e.clipboardData.files].filter((f) =>
              f.type.startsWith("image/"),
            );
            if (imgs.length) {
              e.preventDefault();
              void addFiles(imgs);
            }
          }}
          onKeyDown={(e) => {
            if (suggest?.items.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = suggest.items.length;
                setSel((v) => (v + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                suggest.items[sel]?.run();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSuggest(null);
                return;
              }
            }
            if (e.key === "Tab" && e.shiftKey) {
              e.preventDefault();
              cycleClaudeMode();
              return;
            }
            // Enter kirim, Shift+Enter baris baru (seperti VS Code); Mod+Enter juga mengirim.
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void send();
            }
          }}
          aria-label={tl("Pesan untuk agen AI")}
        />

        <div className="cz-bar">
          <div className="cz-pickers">
            {caps.modes.length > 0 && (
            <Picker
              className="pick-mode"
              label={tl("Mode izin")}
              title={tl("Mode izin ({keys} untuk ganti)", { keys: prettyKeys("Shift+Tab") })}
              icon={MODE_ICON[mode]}
              value={mode}
              choices={caps.modes.map((m) => ({
                id: m.id,
                label: m.label,
                hint: m.hint,
              }))}
              onOpen={() => setSuggest(null)}
              onPick={(v) => void setClaudeMode(v)}
            />
            )}
            <Picker
              className="pick-model"
              label="Model"
              title="Model"
              icon={<span className="cz-model-dot" aria-hidden />}
              value={modelValue}
              choices={modelList.map((m) => ({
                id: m.value,
                label: m.displayName,
                hint: m.description,
              }))}
              headerAction={
                <button
                  type="button"
                  className="cz-icon-btn"
                  style={{ width: 20, height: 20 }}
                  disabled={modelsRefreshing || !!running}
                  title={tl("Segarkan daftar model")}
                  aria-label={tl("Segarkan daftar model")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void refreshAgentModels();
                  }}
                >
                  <RefreshCw size={11} className={modelsRefreshing ? "spin" : undefined} aria-hidden />
                </button>
              }
              onOpen={() => setSuggest(null)}
              onPick={(v) => void setClaudeModel(v)}
            />
            {showEffort && (
            <Picker
              className="pick-effort"
              label="Effort"
              title={
                modelObj?.defaultEffort
                  ? `${tl("Effort: seberapa lama agen berpikir. Berlaku mulai pesan berikutnya.")} (${tl("Bawaan model")}: ${effortLabel(modelObj.defaultEffort)})`
                  : tl("Effort: seberapa lama agen berpikir. Berlaku mulai pesan berikutnya.")
              }
              icon={<Brain size={12} aria-hidden />}
              value={
                effortChoices.some((e) => e.id === effort) ? effort : "auto"
              }
              choices={effortChoices.map((e) => ({
                id: e.id,
                label: effortLabel(e.id),
                hint:
                  e.id === "auto"
                    ? modelObj?.defaultEffort
                      ? `${tl("Bawaan model")} (${effortLabel(modelObj.defaultEffort)})`
                      : tl("Bawaan model")
                    : undefined,
              }))}
              onOpen={() => setSuggest(null)}
              onPick={(v) => void setClaudeEffort(v)}
            />
            )}
            {agent === "claude" && fastInfo && (fastInfo.reason === undefined || fastInfo.reason === "sdk_opt_in_required" || fastOn) && (
              <button type="button" role="switch" aria-checked={fastOn} className={`cz-toggle ${fastOn ? "is-on" : ""}`} title={fastOn && fastInfo?.state !== "on" && fastInfo?.reason && fastInfo.reason !== "sdk_opt_in_required" ? tl("Mode cepat diminta, tapi tidak aktif untuk akun/model ini ({reason}).", { reason: fastInfo.reason }) : tl("Mode cepat: respons lebih cepat dengan biaya lebih tinggi (bila akun dan model mendukung). Berlaku langsung.")} onClick={() => void setClaudeFast(!fastOn)}>
                <Gauge size={12} aria-hidden /> {tl("Cepat")}
              </button>
            )}
            {agent === "claude" && (
              <button type="button" role="switch" aria-checked={thinkingOn} className={`cz-toggle ${thinkingOn ? "is-on" : ""}`} title={tl("Thinking: Claude berpikir dulu sebelum menjawab. Matikan untuk respons lebih singkat. Berlaku langsung.")} onClick={() => void setClaudeThinking(!thinkingOn)}>
                <Brain size={12} aria-hidden /> {tl("Berpikir")}
              </button>
            )}
            {showUltracode && (
              <button
                type="button"
                role="switch"
                aria-checked={ultracodeOn}
                className={`cz-toggle ${ultracodeOn ? "is-on" : ""}`}
                title={tl("Ultracode: Claude bekerja lebih lama dan teliti pada tugas besar (mengerahkan banyak agen). Berlaku langsung.")}
                onClick={() => void setClaudeUltracode(!ultracodeOn)}
              >
                <Zap size={12} aria-hidden /> Ultracode
              </button>
            )}
          </div>
          <div className="cz-actions">
            {caps.images && (
            <label className="cz-icon-btn" title={tl("Lampirkan gambar")}>
              <ImagePlus size={14} aria-hidden />
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                onChange={(e) =>
                  e.target.files && void addFiles(e.target.files)
                }
                aria-label={tl("Lampirkan gambar")}
              />
            </label>
            )}
            <button
              className="cz-icon-btn"
              title={tl("Sebut berkas (@)")}
              aria-label={tl("Sebut berkas")}
              onClick={() => {
                const next = `${text}${text && !text.endsWith(" ") ? " " : ""}@`;
                setText(next);
                area.current?.focus();
                refreshSuggest(next, next.length);
              }}
            >
              <AtSign size={14} aria-hidden />
            </button>
            {running ? (
              <>
                {(text.trim() || images.length > 0) && (
                  <button
                    className="cz-send"
                    onClick={() => void send()}
                    aria-label={tl("Antrekan pesan")}
                    title={tl("Antrekan pesan berikutnya (Enter)")}
                  >
                    <ListPlus size={14} />
                  </button>
                )}
                <button
                  className="cz-send is-stop"
                  onClick={() => void cancelClaude()}
                  aria-label={tl("Hentikan")}
                  title={tl("Hentikan")}
                >
                  <Square size={12} />
                </button>
              </>
            ) : (
              <button
                className="cz-send"
                onClick={() => void send()}
                disabled={!text.trim() && !images.length}
                aria-label={tl("Kirim")}
                title={`${tl("Kirim")} (Enter)`}
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="cz-foot">
        <span>{tl("Shift+Enter baris baru · @ berkas · / perintah")}</span>
        <span className="spacer" />
        {ctxPct != null && (
          <span
            title={tl("{used} dari {total} token konteks · setara ${cost} harga API", { used: usage!.context.toLocaleString(), total: usage!.window.toLocaleString(), cost: usage!.cost.toFixed(3) })}
          >
            {tl("{pct}% konteks", { pct: ctxPct })}
          </span>
        )}
      </div>
    </div>
  );
}

/** Fokus ke kotak pesan agen (dipakai perintah "Tanya agen AI"). */
export function focusComposer() {
  (
    document.getElementById("claude-input") as HTMLTextAreaElement | null
  )?.focus();
}
