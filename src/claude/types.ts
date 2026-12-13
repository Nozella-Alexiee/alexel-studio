import { agentAccent, agentAccentRgb, agentInfo, type AgentInfo, type AgentMode, type ByokBrand } from "../agents/registry";
import { tl } from "../i18n";
import type { ClaudeModel } from "../lib/types";
import type { ChatMessage, ChatUsage } from "../state/store";
import type { ActiveAgentId, WorktreeInfo } from "./agentIpc";

export type { ActiveAgentId, WorktreeInfo };

export const BYOK_MODES: AgentMode[] = [
  { id: "default", label: tl("Tanya dulu"), hint: tl("Agen meminta izin di panel sebelum mengedit berkas atau menjalankan perintah.") },
  { id: "acceptEdits", label: tl("Edit otomatis"), hint: tl("Edit berkas langsung diterapkan. Perintah shell tetap ditanyakan dulu.") },
  { id: "plan", label: tl("Rencana"), hint: tl("Agen hanya membaca dan menyusun rencana, tanpa mengubah apa pun.") },
  { id: "auto", label: tl("Otomatis"), hint: tl("Edit dan perintah workspace aman berjalan otomatis.") },
];

export function agentMeta(id: string, byokProfileName?: string | null, byokBrand?: ByokBrand): AgentInfo {
  if (id === "byok") {
    const base = agentInfo("byok");
    return {
      ...base,
      id: "byok",
      name: byokProfileName ? `BYOK · ${byokProfileName}` : "BYOK / Local LLM",
      short: byokProfileName || "BYOK",
      vendor: "API / Local",
      accent: agentAccent("byok", byokBrand),
      accentRgb: agentAccentRgb("byok", byokBrand),
      description: tl("Gunakan Ollama, LM Studio, OpenAI, Anthropic, atau Gemini dengan API key sendiri."),
      caps: { models: true, effort: false, modes: BYOK_MODES, history: true, images: true },
    };
  }
  return agentInfo(id);
}

export interface ComposerImage {
  media_type: string;
  data: string;
  url: string;
  name: string;
}

export interface QueuedPrompt {
  id: string;
  text: string;
  includeFile: boolean;
  includeSelection: boolean;
  images: ComposerImage[];
}

export interface AgentSessionTab {
  key: string;
  /** Kunci sesi sebelumnya pada tab ini setelah rotasi force-cancel, agar checkpoint & restoreTurn tetap menemukan worktree/tab. */
  previousKeys?: string[];
  title: string;
  agent: ActiveAgentId;
  byokProfileId?: string | null;
  worktree: WorktreeInfo | null;
  mode?: string;
  model?: string;
  effort?: string;
  draftText: string;
  draftImages: ComposerImage[];
  queue: QueuedPrompt[];
  chat: ChatMessage[];
  chatRunning: boolean;
  chatSession: string | null;
  chatHistoryOpen: boolean;
  chatTouched: Record<string, { path: string; created: boolean }[]>;
  chatUsage: ChatUsage | null;
  claudeModels: ClaudeModel[];
  claudeUltracodeAvailable: boolean;
  claudeFastInfo: { state: string; reason?: string } | null;
  claudeActiveModel: string | null;
  claudeCommands: { name: string; description: string }[];
  agentModes: { id: string; label: string; hint: string }[];
  pendingNote: string | null;
  unread: boolean;
  hasPendingPerm: boolean;
  createdAt: number;
}
