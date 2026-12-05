// Ikon SVG vektor khas tiap agen AI & sub-provider BYOK (Claude Code, Codex, Gemini, Antigravity,
// ACP, Ollama, LM Studio, OpenRouter, OpenAI, Anthropic, Google Gemini).
// Menggantikan maskot kepiting generik sehingga tiap agen punya identitas visual & warna aksen sendiri.

import { memo } from "react";
import { agentAccent, agentAccentRgb, agentInfo, resolveByokBrand, type AgentId, type ByokBrand } from "../agents/registry";
import { useAgentSessions } from "../claude/claude";
import { useStore } from "../state/store";

export type AgentMood = "idle" | "thinking" | "success" | "error";

export interface AgentIconProps {
  agent: AgentId | string;
  byokBrand?: ByokBrand;
  size?: number;
  /** Tampilkan di dalam lencana persegi membulat bernuansa warna aksen agen. */
  badge?: boolean;
  mood?: AgentMood;
  title?: string;
  className?: string;
}

function BrandSvg({ kind, size, color }: { kind: AgentId | ByokBrand; size: number; color: string }) {
  switch (kind) {
    case "claude":
    case "anthropic":
      // Claude 12-ray geometric starburst
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <g stroke={color} strokeWidth="2.1" strokeLinecap="round">
            <line x1="12" y1="2.5" x2="12" y2="8.2" />
            <line x1="12" y1="15.8" x2="12" y2="21.5" />
            <line x1="2.5" y1="12" x2="8.2" y2="12" />
            <line x1="15.8" y1="12" x2="21.5" y2="12" />
            <line x1="5.28" y1="5.28" x2="9.3" y2="9.3" />
            <line x1="14.7" y1="14.7" x2="18.72" y2="18.72" />
            <line x1="18.72" y1="5.28" x2="14.7" y2="9.3" />
            <line x1="9.3" y1="14.7" x2="5.28" y2="18.72" />
          </g>
          <circle cx="12" cy="12" r="2.2" fill={color} />
        </svg>
      );
    case "codex":
    case "openai":
      // OpenAI / Codex geometric hexagonal aperture knot
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path
            d="M12 3.2L18.4 6.9V14.3L12 18L5.6 14.3V6.9L12 3.2Z"
            stroke={color}
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            d="M12 6.6L16.5 9.2V14.4L12 17L7.5 14.4V9.2L12 6.6Z"
            stroke={color}
            strokeWidth="1.5"
            strokeLinejoin="round"
            opacity="0.6"
          />
          <circle cx="12" cy="11.8" r="2.1" fill={color} />
          <path d="M12 3.2V6.6M18.4 14.3L15.4 12.6M5.6 14.3L8.6 12.6" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case "gemini":
      // Gemini crisp 4-point star sparkle
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path
            d="M12 2.2C12.8 7.5 16.5 11.2 21.8 12C16.5 12.8 12.8 16.5 12 21.8C11.2 16.5 7.5 12.8 2.2 12C7.5 11.2 11.2 7.5 12 2.2Z"
            fill={color}
          />
        </svg>
      );
    case "antigravity":
      // Antigravity geometric prism + orbital arc
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path d="M12 3.2L19.5 18.8H15.8L12 10.6L8.2 18.8H4.5L12 3.2Z" fill={color} />
          <path d="M5.2 15.8C8.6 13.6 15.4 13.6 18.8 15.8" stroke={color} strokeWidth="1.8" strokeLinecap="round" opacity="0.7" />
        </svg>
      );
    case "ollama":
      // Minimalist geometric llama silhouette mark
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path
            d="M8 4.5C8 3.6 8.9 3.2 9.5 3.8L10.8 5.4H13.2L14.5 3.8C15.1 3.2 16 3.6 16 4.5V8.4C17.4 9.3 18.2 10.9 18.2 12.7C18.2 16.4 15.4 19.5 12 19.5C8.6 19.5 5.8 16.4 5.8 12.7C5.8 10.9 6.6 9.3 8 8.4V4.5Z"
            stroke={color}
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <circle cx="9.8" cy="11.8" r="1.2" fill={color} />
          <circle cx="14.2" cy="11.8" r="1.2" fill={color} />
          <path d="M10.4 15.2C11.3 15.9 12.7 15.9 13.6 15.2" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "lmstudio":
      // Modular cube mark
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z" stroke={color} strokeWidth="1.9" strokeLinejoin="round" />
          <path d="M12 12L20 7.5M12 12L4 7.5M12 12V21" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
      );
    case "openrouter":
      // Multi-route branching arrows
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <circle cx="5.5" cy="12" r="2.2" fill={color} />
          <path d="M7.7 12H11.2C13.2 12 14.2 7.2 17.5 7.2H19.5" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
          <path d="M7.7 12H11.2C13.2 12 14.2 16.8 17.5 16.8H19.5" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
          <path d="M17.2 4.9L19.8 7.2L17.2 9.5M17.2 14.5L19.8 16.8L17.2 19.1" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "acp":
      // Agent Client Protocol linked nodes
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <circle cx="6.5" cy="12" r="2.6" stroke={color} strokeWidth="1.9" />
          <circle cx="17.5" cy="6.5" r="2.6" stroke={color} strokeWidth="1.9" />
          <circle cx="17.5" cy="17.5" r="2.6" stroke={color} strokeWidth="1.9" />
          <path d="M9 10.7L15 7.8M9 13.3L15 16.2" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "byok":
    case "custom":
    default:
      // High-voltage API / Local LLM bolt
      return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <path d="M13.2 2.5L5.2 13.4H11.6L10.8 21.5L18.8 10.6H12.4L13.2 2.5Z" fill={color} />
        </svg>
      );
  }
}

export const AgentIcon = memo(function AgentIcon({
  agent,
  byokBrand,
  size = 16,
  badge = false,
  mood = "idle",
  title,
  className = "",
}: AgentIconProps) {
  const id = (agent || "claude") as AgentId;
  const kind: AgentId | ByokBrand = id === "byok" && byokBrand && byokBrand !== "custom" ? byokBrand : id;
  const color = agentAccent(id, byokBrand);
  const rgb = agentAccentRgb(id, byokBrand);
  const label = title ?? agentInfo(id).name;

  if (badge) {
    const inner = Math.max(10, Math.round(size * 0.62));
    return (
      <span
        className={`agent-icon agent-icon-badge mood-${mood} ${className}`}
        role="img"
        aria-label={label}
        title={title}
        style={{
          width: size,
          height: size,
          ["--ai-color" as string]: color,
          ["--ai-rgb" as string]: rgb,
        }}
      >
        <BrandSvg kind={kind} size={inner} color={color} />
      </span>
    );
  }

  return (
    <span
      className={`agent-icon mood-${mood} ${className}`}
      role="img"
      aria-label={label}
      title={title}
      style={{
        width: size,
        height: size,
        ["--ai-color" as string]: color,
        ["--ai-rgb" as string]: rgb,
      }}
    >
      <BrandSvg kind={kind} size={size} color={color} />
    </span>
  );
});

/** Hook untuk membaca agent aktif (prioritas tab sesi aktif, lalu global settings) + sub-provider BYOK. */
export function useActiveAgentIdentity(): {
  agent: AgentId;
  byokBrand: ByokBrand;
  accent: string;
  accentRgb: string;
  thinking: boolean;
} {
  const storeAgent = useStore((s) => s.settings.agent);
  const busy = useStore((s) => !!s.chatRunning || !!s.inlineClaudeBusy);
  const tabAgent = useAgentSessions((s) => s.tabs.find((t) => t.key === s.activeTabKey)?.agent);
  const byokProvider = useAgentSessions((s) => s.byokProvider);
  const byokProfileName = useAgentSessions((s) => s.byokProfileName);
  const byokBaseUrl = useAgentSessions((s) => s.byokBaseUrl);

  const agent = (tabAgent ?? storeAgent ?? "claude") as AgentId;
  const byokBrand = resolveByokBrand(byokProvider, byokProfileName, byokBaseUrl);
  return {
    agent,
    byokBrand,
    accent: agentAccent(agent, byokBrand),
    accentRgb: agentAccentRgb(agent, byokBrand),
    thinking: busy,
  };
}

/** Ikon agen aktif yang otomatis mengikuti pilihan agen & status thinking. */
export function ActiveAgentIcon({
  size = 18,
  badge = false,
  className = "",
  title,
}: {
  size?: number;
  badge?: boolean;
  className?: string;
  title?: string;
}) {
  const { agent, byokBrand, thinking } = useActiveAgentIdentity();
  return <AgentIcon agent={agent} byokBrand={byokBrand} size={size} badge={badge} mood={thinking ? "thinking" : "idle"} className={className} title={title} />;
}
