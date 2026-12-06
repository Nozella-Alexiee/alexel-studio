// Daftar agen AI yang bisa dipakai di panel "Agen AI". Setiap agen dipasang seperti ekstensi
// (lihat panel Ekstensi → Agen AI) dan berbicara lewat protokolnya sendiri:
// Claude Code (stream-json), Codex (app-server JSON-RPC), Gemini & agen lain (ACP).

import type { ClaudePermMode } from "../lib/types";
import { tl } from "../i18n";

export type AgentId = "claude" | "codex" | "antigravity" | "acp" | "byok";

export interface AgentMode {
  id: string;
  label: string;
  hint: string;
}

export type ByokBrand = "ollama" | "lmstudio" | "openrouter" | "openai" | "anthropic" | "gemini" | "custom";

export interface AgentInfo {
  id: AgentId;
  /** Nama tampilan, mis. "Claude Code". */
  name: string;
  /** Nama pendek untuk status bar & tombol. */
  short: string;
  vendor: string;
  /** Warna aksen utama brand agen (hex). */
  accent: string;
  /** Nilai RGB untuk rgba(var(--agent-accent-rgb), alpha). */
  accentRgb: string;
  /** Nama biner CLI interaktif (jika tersedia untuk dibuka di terminal). */
  cliCmd?: string;
  /** Ekstensi Open VSX asal biner agen (bila ada). */
  openVsx?: { namespace: string; name: string };
  description: string;
  caps: {
    models: boolean;
    effort: boolean;
    modes: AgentMode[];
    history: boolean;
    images: boolean;
  };
}

export const CLAUDE_MODES: { id: ClaudePermMode; label: string; hint: string }[] = [
  { id: "default", label: tl("Tanya dulu"), hint: tl("Agen meminta izin di panel sebelum mengedit berkas atau menjalankan perintah.") },
  { id: "acceptEdits", label: tl("Edit otomatis"), hint: tl("Edit berkas langsung diterapkan. Perintah shell tetap ditanyakan dulu.") },
  { id: "plan", label: tl("Rencana"), hint: tl("Agen hanya membaca dan menyusun rencana, tanpa mengubah apa pun.") },
  { id: "auto", label: tl("Otomatis"), hint: tl("Claude memutuskan sendiri mana yang aman dijalankan tanpa bertanya; yang berisiko tetap ditanyakan.") },
];

/** Hanya muncul bila pengguna menyalakannya di Pengaturan → Izinkan mode berbahaya. */
export const CLAUDE_BYPASS_MODE: { id: ClaudePermMode; label: string; hint: string } = {
  id: "bypassPermissions",
  label: tl("Lewati semua izin"),
  hint: tl("Semua edit dan perintah langsung dijalankan tanpa bertanya. Hanya untuk sandbox tanpa data penting."),
};

export const CODEX_MODES: AgentMode[] = [
  { id: "untrusted", label: tl("Tanya dulu"), hint: tl("Codex meminta izin sebelum menjalankan perintah atau mengubah berkas.") },
  { id: "on-request", label: tl("Otomatis di folder ini"), hint: tl("Codex boleh mengedit dan menjalankan perintah di folder project; di luar itu tetap bertanya.") },
  { id: "read-only", label: tl("Hanya baca"), hint: tl("Codex hanya membaca dan menjawab, tanpa mengubah apa pun.") },
];

export const ANTIGRAVITY_MODES: AgentMode[] = [
  { id: "accept-edits", label: tl("Edit otomatis"), hint: tl("Antigravity boleh mengedit berkas. Mode headless tidak bisa bertanya; aksi lain yang butuh izin ditolak.") },
  { id: "auto", label: tl("Otomatis"), hint: tl("Antigravity memutuskan sendiri aksi mana yang aman; yang butuh izin tetap ditolak di mode headless.") },
  { id: "plan", label: tl("Rencana"), hint: tl("Antigravity hanya membaca dan menyusun rencana.") },
  { id: "strict", label: tl("Ketat"), hint: tl("Semua aksi yang butuh izin ditolak otomatis.") },
];

export const AGENTS: AgentInfo[] = [
  {
    id: "claude",
    name: "Claude Code",
    short: "Claude",
    vendor: "Anthropic",
    accent: "#d97757",
    accentRgb: "217, 119, 87",
    cliCmd: "claude",
    openVsx: { namespace: "anthropic", name: "claude-code" },
    description: tl("Agen coding dari Anthropic. Masuk dengan akun Claude Pro atau Max."),
    caps: { models: true, effort: true, modes: CLAUDE_MODES, history: true, images: true },
  },
  {
    id: "codex",
    name: "Codex",
    short: "Codex",
    vendor: "OpenAI",
    accent: "#10a37f",
    accentRgb: "16, 163, 127",
    cliCmd: "codex",
    openVsx: { namespace: "openai", name: "chatgpt" },
    description: tl("Agen coding dari OpenAI. Masuk dengan akun ChatGPT atau API key OpenAI."),
    caps: { models: true, effort: true, modes: CODEX_MODES, history: true, images: true },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    short: "Antigravity",
    vendor: "Google",
    accent: "#3b82f6",
    accentRgb: "59, 130, 246",
    cliCmd: "agy",
    description: tl("Agen dari Google Antigravity (CLI agy). Bisa memakai model Gemini, Claude, dan GPT-OSS."),
    caps: { models: true, effort: true, modes: ANTIGRAVITY_MODES, history: false, images: false },
  },
  {
    id: "acp",
    name: tl("Agen ACP"),
    short: "ACP",
    vendor: "Agent Client Protocol",
    accent: "#94a3b8",
    accentRgb: "148, 163, 184",
    description: tl("Agen lain yang mendukung Agent Client Protocol. Atur perintahnya di Pengaturan."),
    caps: { models: true, effort: false, modes: [], history: false, images: false },
  },
  {
    id: "byok",
    name: tl("BYOK / Local LLM"),
    short: "BYOK",
    vendor: "OpenAI / Anthropic / Gemini / Ollama",
    accent: "#8b5cf6",
    accentRgb: "139, 92, 246",
    description: tl("Gunakan API key sendiri (OpenRouter, DeepSeek, OpenAI, Anthropic, Gemini) atau model lokal (Ollama / LM Studio)."),
    caps: { models: true, effort: false, modes: CLAUDE_MODES, history: true, images: true },
  },
];

const BYOK_BRAND_COLORS: Record<ByokBrand, { hex: string; rgb: string }> = {
  ollama: { hex: "#e4e4e7", rgb: "228, 228, 231" },
  lmstudio: { hex: "#6366f1", rgb: "99, 102, 241" },
  openrouter: { hex: "#a855f7", rgb: "168, 85, 247" },
  openai: { hex: "#10a37f", rgb: "16, 163, 127" },
  anthropic: { hex: "#d97757", rgb: "217, 119, 87" },
  gemini: { hex: "#4285f4", rgb: "66, 133, 244" },
  custom: { hex: "#8b5cf6", rgb: "139, 92, 246" },
};

export const PRIMARY_AGENT_IDS: AgentId[] = ["claude", "codex", "antigravity", "byok"];

export interface AcpPreset {
  id: string;
  label: string;
  command: string;
  hint: string;
}

export const ACP_PRESETS: AcpPreset[] = [
  {
    id: "custom",
    label: tl("ACP Kustom"),
    command: "",
    hint: tl("Perintah CLI agen apa pun yang mendukung Agent Client Protocol."),
  },
];

export const agentInfo = (id: string): AgentInfo => AGENTS.find((a) => a.id === id) ?? AGENTS[0];

/** Daftar agen utama di switcher panel AI. */
export const PRIMARY_AGENTS: AgentInfo[] = AGENTS.filter((a) => PRIMARY_AGENT_IDS.includes(a.id));

/** Daftar agen yang ditampilkan di tab switcher panel AI sesuai konfigurasi pengguna. */
export function visibleAgents(acpCommand?: string | null, current?: AgentId): AgentInfo[] {
  const showAcp = Boolean(acpCommand?.trim()) || current === "acp";
  return AGENTS.filter((a) => {
    if (PRIMARY_AGENT_IDS.includes(a.id)) return true;
    if (a.id === "acp" && showAcp) return true;
    return false;
  });
}

/** Apakah ID ekstensi Open VSX (mis. `anthropic.claude-code`) sudah memiliki driver native di panel AI. */
export function isNativeBackedExtension(extId?: string | null): boolean {
  if (!extId) return false;
  const norm = extId.trim().toLowerCase();
  return AGENTS.some((a) => a.openVsx && `${a.openVsx.namespace}.${a.openVsx.name}`.toLowerCase() === norm);
}

/** Deteksi sub-brand provider BYOK dari tipe provider, nama profil, atau baseUrl. */
export function resolveByokBrand(provider?: string | null, profileName?: string | null, baseUrl?: string | null): ByokBrand {
  const hay = `${provider ?? ""} ${profileName ?? ""} ${baseUrl ?? ""}`.toLowerCase();
  if (hay.includes("ollama") || hay.includes("11434")) return "ollama";
  if (hay.includes("lm studio") || hay.includes("lmstudio") || hay.includes("1234")) return "lmstudio";
  if (hay.includes("openrouter")) return "openrouter";
  if (hay.includes("anthropic") || hay.includes("claude")) return "anthropic";
  if (hay.includes("gemini") || hay.includes("generativelanguage.googleapis")) return "gemini";
  if (hay.includes("openai") || hay.includes("api.openai.com")) return "openai";
  return "custom";
}

export function agentAccent(id: string, byokBrand?: ByokBrand): string {
  if (id === "byok" && byokBrand) return BYOK_BRAND_COLORS[byokBrand].hex;
  return agentInfo(id).accent;
}

export function agentAccentRgb(id: string, byokBrand?: ByokBrand): string {
  if (id === "byok" && byokBrand) return BYOK_BRAND_COLORS[byokBrand].rgb;
  return agentInfo(id).accentRgb;
}
