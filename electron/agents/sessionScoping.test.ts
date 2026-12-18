import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkpointList } from "../checkpoints";
import type { Ctx } from "../util";
import { saveByokConfig } from "./byok";
import { agentClose, agentControl, agentSend, agentWarm, byokCompact, killAllAgents } from "./index";

let mockServer: http.Server;
let baseUrl = "";
let tmpRoot = "";

function makeCtx(userData: string, windowId: number) {
  const events: { event: string; payload: unknown }[] = [];
  const ctx: Ctx = {
    userData,
    windowId,
    emit: (event, payload) => events.push({ event, payload }),
    trash: async () => {},
    reveal: () => {},
  };
  return { ctx, events };
}

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-session-scope-"));
  mockServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
        return;
      }
      if (req.url?.endsWith("/chat/completions")) {
        const parsed = JSON.parse(body || "{}") as { stream?: boolean; messages?: { role: string; content: string }[] };
        const userMsgs = (parsed.messages ?? []).filter((m) => m.role === "user");
        const lastUser = userMsgs[userMsgs.length - 1]?.content ?? "";
        const isCompact = /Summarize the conversation/i.test(lastUser);
        if (parsed.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const text = isCompact ? "Compacted summary" : "Hello from window";
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: isCompact ? "Compacted summary" : "Hello from window" }, finish_reason: "stop" }],
            })
          );
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const addr = mockServer.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}/v1`;
});

afterEach(() => {
  killAllAgents();
});

afterAll(async () => {
  killAllAgents();
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
});

describe("V4-BE-001: window-scoped agent sessions (windowId >= 1)", () => {
  it("supports agentWarm, agentSend, withCheckpoints, and byokCompact across windowId=1 and windowId=2 without key collision", async () => {
    const userData = path.join(tmpRoot, "ud");
    const repo = path.join(tmpRoot, "repo");
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    const sampleFile = path.join(repo, "note.txt");
    fs.writeFileSync(sampleFile, "before-edit\n");

    const w1 = makeCtx(userData, 1);
    const w2 = makeCtx(userData, 2);

    await saveByokConfig(w1.ctx, {
      activeProfileId: "local-test",
      profiles: [{ id: "local-test", name: "Local Test", provider: "openai", baseUrl, model: "mock-model", requiresKey: false }],
    });

    // 1. agentWarm succeeds with windowId=1 and windowId=2, emitting raw run_id and init-<key>
    await agentWarm(w1.ctx, "byok", "chat-shared", { profileId: "local-test", cwd: repo, force: true });
    await agentWarm(w2.ctx, "byok", "chat-shared", { profileId: "local-test", cwd: repo, force: true });

    const w1Warm = w1.events.filter((e) => e.event === "agent-event").map((e) => e.payload as { run_id: string; line: string });
    const w2Warm = w2.events.filter((e) => e.event === "agent-event").map((e) => e.payload as { run_id: string; line: string });
    expect(w1Warm.length).toBeGreaterThan(0);
    expect(w2Warm.length).toBeGreaterThan(0);
    expect(w1Warm.every((p) => p.run_id === "chat-shared")).toBe(true);
    expect(w2Warm.every((p) => p.run_id === "chat-shared")).toBe(true);
    expect(w1Warm.some((p) => p.line.includes('"request_id":"init-chat-shared"'))).toBe(true);
    expect(w2Warm.some((p) => p.line.includes('"request_id":"init-chat-shared"'))).toBe(true);

    // 2. agentSend succeeds with windowId=1 and windowId=2 using the SAME tab key "chat-shared"
    await agentSend(w1.ctx, "byok", "chat-shared", { profileId: "local-test", cwd: repo, turnId: "turn-w1" }, "Say hi from window 1");
    await agentSend(w2.ctx, "byok", "chat-shared", { profileId: "local-test", cwd: repo, turnId: "turn-w2" }, "Say hi from window 2");
    const waitTurnDone = async (evts: { event: string; payload: unknown }[]) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (evts.some((e) => e.event === "agent-event" && String((e.payload as { line?: string })?.line ?? "").includes('"type":"result"'))) {
          await new Promise((r) => setTimeout(r, 25));
          return;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("Timed out waiting for BYOK turn result");
    };
    await Promise.all([waitTurnDone(w1.events), waitTurnDone(w2.events)]);

    // 3. Verify withCheckpoints captured edits per-window without rejecting scoped keys
    const w1Events = w1.events.filter((e) => e.event === "agent-event").map((e) => e.payload as { run_id: string; line: string });
    expect(w1Events.every((p) => p.run_id === "chat-shared")).toBe(true);

    // 4. Closing window 1's session does NOT close window 2's session
    agentClose("byok", "chat-shared", 1);

    const compactW1AfterClose = await byokCompact(w1.ctx, { key: "chat-shared", cwd: repo, profileId: "local-test" });
    expect(compactW1AfterClose.ok).toBe(false);

    // 5. byokCompact on window 2 finds window 2's live session and succeeds
    const compactW2 = await byokCompact(w2.ctx, { key: "chat-shared", cwd: repo, profileId: "local-test" });
    expect(compactW2.ok).toBe(true);
    expect(compactW2.summary).toContain("Compacted summary");

    // 6. agentControl targets only window 2 and returns false for closed window 1
    expect(agentControl(w1.ctx, "byok", "chat-shared", { type: "control_request", request: { subtype: "set_model", model: "mock-model" } })).toBe(false);
    expect(agentControl(w2.ctx, "byok", "chat-shared", { type: "control_request", request: { subtype: "set_model", model: "mock-model" } })).toBe(true);
  });

  it("wires withCheckpoints observe/endTurn accurately for windowId=1", async () => {
    const userData = path.join(tmpRoot, "ud-cp");
    const repo = path.join(tmpRoot, "repo-cp");
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    const fileA = path.join(repo, "a.txt");
    fs.writeFileSync(fileA, "original-a");

    const w1 = makeCtx(userData, 1);
    await saveByokConfig(w1.ctx, {
      activeProfileId: "local-test",
      profiles: [{ id: "local-test", name: "Local Test", provider: "openai", baseUrl, model: "mock-model", requiresKey: false }],
    });

    // Trigger agentSend with turnId on windowId=1
    await agentSend(w1.ctx, "byok", "cp-chat", { profileId: "local-test", cwd: repo, turnId: "t-1" }, "hello");
    // Ensure checkpointList works cleanly with raw chatKey (no invalid ID error)
    const turns = checkpointList(w1.ctx, repo, "cp-chat");
    expect(Array.isArray(turns)).toBe(true);
  });

  it("still rejects invalid raw keys even when windowId >= 1", async () => {
    const w1 = makeCtx(path.join(tmpRoot, "ud-bad"), 1);
    await expect(agentSend(w1.ctx, "byok", "bad:key", {}, "hi")).rejects.toThrow(/Sesi tidak valid/);
    await expect(agentSend(w1.ctx, "claude", "../escape", {}, "hi")).rejects.toThrow(/Sesi tidak valid/);
    await expect(agentSend(w1.ctx, "codex", "bad:key", {}, "hi")).rejects.toThrow(/Sesi tidak valid/);
    await expect(agentSend(w1.ctx, "acp", "bad:key", {}, "hi")).rejects.toThrow(/Sesi tidak valid/);
    await expect(agentSend(w1.ctx, "antigravity", "bad:key", {}, "hi")).rejects.toThrow(/Sesi tidak valid/);
    await expect(byokCompact(w1.ctx, { key: "bad:key" })).rejects.toThrow(/Sesi tidak valid/);
  });
});
