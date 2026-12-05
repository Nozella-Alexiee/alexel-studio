import { describe, expect, it } from "vitest";
import { AGENTS, agentAccent, agentAccentRgb, isNativeBackedExtension, resolveByokBrand } from "./registry";

describe("isNativeBackedExtension", () => {
  it("recognizes native-backed AI extensions regardless of case or whitespace", () => {
    expect(isNativeBackedExtension("anthropic.claude-code")).toBe(true);
    expect(isNativeBackedExtension("  ANTHROPIC.CLAUDE-CODE  ")).toBe(true);
    expect(isNativeBackedExtension("openai.chatgpt")).toBe(true);
    expect(isNativeBackedExtension("OpenAI.ChatGPT")).toBe(true);
  });

  it("returns false for third-party extensions and empty values", () => {
    expect(isNativeBackedExtension("eamodio.gitlens")).toBe(false);
    expect(isNativeBackedExtension("esbenp.prettier-vscode")).toBe(false);
    expect(isNativeBackedExtension("")).toBe(false);
    expect(isNativeBackedExtension(null)).toBe(false);
    expect(isNativeBackedExtension(undefined)).toBe(false);
  });
});

describe("resolveByokBrand", () => {
  it("detects ollama from provider, profile name, or port 11434", () => {
    expect(resolveByokBrand("ollama")).toBe("ollama");
    expect(resolveByokBrand("openai-compatible", "Local Ollama")).toBe("ollama");
    expect(resolveByokBrand("openai-compatible", "Local", "http://localhost:11434/v1")).toBe("ollama");
  });

  it("detects lmstudio from provider, profile name, or port 1234", () => {
    expect(resolveByokBrand("lmstudio")).toBe("lmstudio");
    expect(resolveByokBrand("openai-compatible", "LM Studio")).toBe("lmstudio");
    expect(resolveByokBrand("openai-compatible", "Local", "http://127.0.0.1:1234/v1")).toBe("lmstudio");
  });

  it("detects openrouter, anthropic, gemini, and openai", () => {
    expect(resolveByokBrand("openrouter")).toBe("openrouter");
    expect(resolveByokBrand("openai-compatible", "My Router", "https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(resolveByokBrand("anthropic")).toBe("anthropic");
    expect(resolveByokBrand("custom", "Claude Direct")).toBe("anthropic");
    expect(resolveByokBrand("gemini")).toBe("gemini");
    expect(resolveByokBrand("custom", "Google", "https://generativelanguage.googleapis.com/v1beta")).toBe("gemini");
    expect(resolveByokBrand("openai")).toBe("openai");
    expect(resolveByokBrand("custom", "GPT", "https://api.openai.com/v1")).toBe("openai");
  });

  it("falls back to custom for unknown or empty inputs", () => {
    expect(resolveByokBrand("deepseek", "DeepSeek", "https://api.deepseek.com/v1")).toBe("custom");
    expect(resolveByokBrand(null, undefined, "")).toBe("custom");
  });
});

describe("agentAccent & agentAccentRgb", () => {
  it("returns configured hex and rgb accents for all registered agents", () => {
    for (const a of AGENTS) {
      expect(agentAccent(a.id)).toBe(a.accent);
      expect(agentAccentRgb(a.id)).toBe(a.accentRgb);
    }
  });

  it("falls back to default agent accent for unknown agent ids", () => {
    expect(agentAccent("unknown-agent")).toBe(AGENTS[0].accent);
    expect(agentAccentRgb("unknown-agent")).toBe(AGENTS[0].accentRgb);
  });

  it("uses BYOK sub-brand colors when agent is byok and brand is supplied", () => {
    expect(agentAccent("byok", "ollama")).toBe("#e4e4e7");
    expect(agentAccentRgb("byok", "ollama")).toBe("228, 228, 231");
    expect(agentAccent("byok", "lmstudio")).toBe("#6366f1");
    expect(agentAccentRgb("byok", "lmstudio")).toBe("99, 102, 241");
    expect(agentAccent("byok", "openrouter")).toBe("#a855f7");
    expect(agentAccentRgb("byok", "openrouter")).toBe("168, 85, 247");
    expect(agentAccent("byok", "openai")).toBe("#10a37f");
    expect(agentAccentRgb("byok", "openai")).toBe("16, 163, 127");
    expect(agentAccent("byok", "anthropic")).toBe("#d97757");
    expect(agentAccentRgb("byok", "anthropic")).toBe("217, 119, 87");
    expect(agentAccent("byok", "gemini")).toBe("#4285f4");
    expect(agentAccentRgb("byok", "gemini")).toBe("66, 133, 244");
    expect(agentAccent("byok", "custom")).toBe("#8b5cf6");
    expect(agentAccentRgb("byok", "custom")).toBe("139, 92, 246");
  });

  it("ignores byokBrand override for non-byok agents", () => {
    expect(agentAccent("claude", "openai")).toBe("#d97757");
    expect(agentAccentRgb("codex", "gemini")).toBe("16, 163, 127");
  });
});
