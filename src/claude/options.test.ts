import { describe, expect, it } from "vitest";
import { effortLevelsFor, modelChoices, selectedModel } from "./options";
import type { ClaudeModel } from "../lib/types";

describe("selectedModel", () => {
  const codexModels: ClaudeModel[] = [
    { value: "o4-mini", displayName: "o4-mini", supportedEffortLevels: ["low", "medium", "high"] },
    {
      value: "gpt-5.6-luna",
      displayName: "GPT-5.6 Luna",
      isDefault: true,
      defaultEffort: "medium",
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    },
  ];

  const antigravityModels: ClaudeModel[] = [
    {
      value: "gemini-4-hydrogen",
      displayName: "Gemini 4 Hydrogen",
      isDefault: true,
      defaultEffort: "medium",
      supportedEffortLevels: ["low", "medium", "high", "xhigh"],
    },
    {
      value: "gemini-pro-orchestrator",
      displayName: "Gemini Pro Orchestrator",
      supportsEffort: false,
      supportedEffortLevels: [],
    },
  ];

  it("resolves 'default' to the server default model (isDefault: true) for Codex & Antigravity", () => {
    expect(selectedModel(codexModels, "default")?.value).toBe("gpt-5.6-luna");
    expect(selectedModel(antigravityModels, "default")?.value).toBe("gemini-4-hydrogen");
  });

  it("returns exact match when a specific model is chosen", () => {
    expect(selectedModel(codexModels, "o4-mini")?.value).toBe("o4-mini");
    expect(selectedModel(antigravityModels, "gemini-pro-orchestrator")?.value).toBe("gemini-pro-orchestrator");
  });

  it("falls back to explicit 'default', then isDefault, then first model; returns undefined when empty", () => {
    expect(selectedModel([], "default")).toBeUndefined();
    const withDefault: ClaudeModel[] = [
      { value: "sonnet", displayName: "Sonnet" },
      { value: "default", displayName: "Default" },
    ];
    expect(selectedModel(withDefault, "default")?.value).toBe("default");
    expect(selectedModel(withDefault, "unknown")?.value).toBe("default");
    expect(selectedModel([{ value: "a", displayName: "A" }, { value: "b", displayName: "B" }], "default")?.value).toBe("a");
  });
});

describe("effortLevelsFor", () => {
  it("hides effort (returns null) when supportsEffort is false for any agent", () => {
    const orchestrator: ClaudeModel = {
      value: "gemini-pro-orchestrator",
      displayName: "Gemini Pro Orchestrator",
      supportsEffort: false,
      supportedEffortLevels: [],
    };
    const haiku: ClaudeModel = { value: "haiku", displayName: "Haiku", supportsEffort: false };
    expect(effortLevelsFor("antigravity", orchestrator)).toBeNull();
    expect(effortLevelsFor("claude", haiku)).toBeNull();
    expect(effortLevelsFor("codex", { value: "no-eff", displayName: "No Eff", supportsEffort: false })).toBeNull();
  });

  it("clamps to the model's supportedEffortLevels (e.g. Gemini 4 Hydrogen has no 'max')", () => {
    const hydrogen: ClaudeModel = {
      value: "gemini-4-hydrogen",
      displayName: "Gemini 4 Hydrogen",
      supportedEffortLevels: ["low", "medium", "high", "xhigh"],
    };
    const levels = effortLevelsFor("antigravity", hydrogen);
    expect(levels).toEqual(["low", "medium", "high", "xhigh"]);
    expect(levels).not.toContain("max");
  });

  it("returns null before models load for non-Claude agents when agentEfforts is absent", () => {
    expect(effortLevelsFor("codex", undefined)).toBeNull();
    expect(effortLevelsFor("antigravity", undefined, [])).toBeNull();
    expect(effortLevelsFor("codex", undefined, ["low", "medium", "high"])).toEqual(["low", "medium", "high"]);
  });

  it("handles Claude models with CLI effort filtering and default fallback", () => {
    const opus: ClaudeModel = {
      value: "opus",
      displayName: "Opus",
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    };
    expect(effortLevelsFor("claude", opus)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortLevelsFor("claude", opus, ["low", "medium", "high"])).toEqual(["low", "medium", "high"]);
    expect(effortLevelsFor("claude", undefined)).toEqual(["low", "medium", "high"]);
  });
});

describe("modelChoices", () => {
  it("preserves hyphenated and versioned Claude model IDs and places default at top", () => {
    const list = modelChoices([
      { value: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" },
      { value: "claude-opus-4-6[1m]", displayName: "Claude Opus 4.6 (1M)" },
      { value: "sonnet", displayName: "Sonnet" },
    ]);
    expect(list[0].value).toBe("default");
    expect(list.map((m) => m.value)).toEqual(["default", "claude-sonnet-4-6", "claude-opus-4-6[1m]", "sonnet"]);
  });

  it("moves an existing default entry to index 0 while preserving its metadata", () => {
    const list = modelChoices([
      { value: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" },
      { value: "default", displayName: "Default (recommended)", description: "Opus 5.5", defaultEffort: "medium" },
    ]);
    expect(list[0].value).toBe("default");
    expect(list[0].description).toBe("Opus 5.5");
    expect(list[0].defaultEffort).toBe("medium");
    expect(list[1].value).toBe("claude-sonnet-4-6");
  });
});
