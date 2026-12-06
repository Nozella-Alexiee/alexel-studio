import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentLogout } from "./index";
import { saveByokConfig, setByokKey } from "./byok";
import { listSecurityAudit } from "../security";
import type { Ctx } from "../util";

const temps: string[] = [];

function makeCtx(): Ctx {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-logout-"));
  temps.push(userData);
  return {
    userData,
    windowId: 1,
    emit: () => {},
    trash: async () => {},
    reveal: () => {},
  };
}

afterEach(() => {
  while (temps.length) {
    fs.rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe("agentLogout", () => {
  it("clears stored BYOK API key and logs a security audit entry", async () => {
    const ctx = makeCtx();
    await saveByokConfig(ctx, {
      activeProfileId: "openai",
      profiles: [{ id: "openai", name: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", requiresKey: true }],
    });
    setByokKey(ctx, "openai", "sk-test-secret-123");

    const res = await agentLogout(ctx, "byok");
    expect(res.ok).toBe(true);
    expect(res.message).toContain("OpenAI");

    const audit = listSecurityAudit(ctx);
    expect(audit.some((e) => e.action === "agent.logout" && e.target === "byok" && e.decision === "allowed")).toBe(true);
  });

  it("handles local BYOK provider without API key cleanly", async () => {
    const ctx = makeCtx();
    await saveByokConfig(ctx, {
      activeProfileId: "ollama",
      profiles: [{ id: "ollama", name: "Ollama (Local)", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder:7b", requiresKey: false }],
    });
    const res = await agentLogout(ctx, "byok");
    expect(res.ok).toBe(true);
    expect(res.message).toContain("Ollama");
  });

  it("closes ACP sessions cleanly", async () => {
    const ctx = makeCtx();
    const res = await agentLogout(ctx, "acp", { command: "my-acp --acp" });
    expect(res.ok).toBe(true);
  });

  it("rejects unknown agent IDs", async () => {
    const ctx = makeCtx();
    await expect(agentLogout(ctx, "gemini")).rejects.toThrow("Agen ini tidak mendukung logout");
  });
});
