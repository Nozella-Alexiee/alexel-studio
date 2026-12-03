import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setSafeStorage } from "../secrets";
import { beginTurn, checkpointPre, checkpointRestore, observe } from "../checkpoints";
import type { Ctx } from "../util";
import {
  byokClose,
  byokControl,
  byokOnce,
  byokOnceCancel,
  byokSend,
  byokSessionLoad,
  byokSessions,
  byokStatus,
  getByokPublicConfig,
  killAllByok,
  listByokModels,
  saveByokConfig,
  setByokKey,
} from "./byok";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-byok-${name}-`)));

function makeEnv() {
  const userData = tmp("ud");
  const root = tmp("proj");
  const events: { event: string; payload: unknown }[] = [];
  const baseCtx: Ctx = {
    userData,
    emit: (event, payload) => events.push({ event, payload }),
    trash: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    reveal: () => {},
  };
  const ctx: Ctx = {
    ...baseCtx,
    emit: (event, payload) => {
      if (event === "agent-event") {
        const p = payload as { run_id?: string; line?: string };
        if (p.run_id && p.line) observe(p.run_id, p.line);
      }
      baseCtx.emit(event, payload);
    },
  };
  return { ctx, userData, root, events };
}

function parseLines(events: { event: string; payload: unknown }[], key: string) {
  return events
    .filter((e) => e.event === "agent-event" && (e.payload as { run_id?: string }).run_id === key)
    .map((e) => JSON.parse((e.payload as { line: string }).line));
}

async function waitForResult(events: { event: string; payload: unknown }[], key: string, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const lines = parseLines(events, key);
    const res = lines.find((l) => l.type === "result");
    if (res) return { lines, res };
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timeout waiting for BYOK result");
}

afterEach(() => {
  killAllByok();
  setSafeStorage(null);
});

describe("BYOK config & safeStorage secrets", () => {
  it("menyimpan API key terenkripsi lewat safeStorage dan tidak membocorkan key ke public config", async () => {
    const { ctx } = makeEnv();
    setSafeStorage({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
      decryptString: (b) => {
        const str = b.toString("utf8");
        if (!str.startsWith("enc:")) throw new Error("bad");
        return str.slice(4);
      },
    });
    await saveByokConfig(ctx, {
      activeProfileId: "openai",
      profiles: [
        { id: "openai", name: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", requiresKey: true },
        { id: "bad", name: "Evil", provider: "openai", baseUrl: "file:///etc/passwd", model: "x", requiresKey: true },
      ],
    });
    expect((await byokStatus(ctx)).loggedIn).toBe(false);
    setByokKey(ctx, "openai", "sk-secret-123");
    const pub = getByokPublicConfig(ctx);
    expect(pub.profiles.map((p) => p.id)).toEqual(["openai"]);
    expect(pub.profiles[0].hasKey).toBe(true);
    expect(pub.persistentSecrets).toBe(true);
    expect(JSON.stringify(pub)).not.toContain("sk-secret-123");
    expect((await byokStatus(ctx)).loggedIn).toBe(true);
  });
});

describe("BYOK full tool-calling agent (OpenAI / Anthropic / Gemini)", () => {
  it("OpenAI-compatible: tool-calling Read -> Edit dengan approval diff & checkpoint restore", async () => {
    const { ctx, root, events } = makeEnv();
    const target = path.join(root, "hello.ts");
    fs.writeFileSync(target, "export const x = 1;\n");

    let reqCount = 0;
    const srv = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ data: [{ id: "qwen2.5-coder:7b" }] }));
      }
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        reqCount++;
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.setHeader("Content-Type", "text/event-stream");
        if (reqCount === 1) {
          // Turn 1: Read file
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "tc1", function: { name: "Read", arguments: '{"file_path":' } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"hello.ts"}' } }] } }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          return res.end();
        }
        if (reqCount === 2) {
          // Verify Read result was sent back
          const toolMsg = body.messages.find((m: { role: string }) => m.role === "tool");
          expect(toolMsg.content).toContain("export const x = 1;");
          // Turn 2: Edit file
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "tc2", function: { name: "Edit", arguments: JSON.stringify({ file_path: "hello.ts", old_string: "x = 1", new_string: "x = 42" }) } }] } }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          return res.end();
        }
        // Turn 3: Final text response
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Sudah diubah " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "menjadi 42." } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await saveByokConfig(ctx, {
        activeProfileId: "local",
        profiles: [{ id: "local", name: "Local", provider: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "qwen2.5-coder:7b", requiresKey: false }],
      });

      const models = await listByokModels(ctx);
      expect(models.map((m) => m.value)).toContain("qwen2.5-coder:7b");

      await beginTurn(ctx, "chat-byok-1", "turn-1", root);
      await byokSend(ctx, "chat-byok-1", { cwd: root, mode: "default" }, [{ type: "text", text: "Ubah x menjadi 42" }]);

      // Tunggu kartu izin Edit muncul lalu setujui
      let reqId = "";
      for (let i = 0; i < 100; i++) {
        const cr = parseLines(events, "chat-byok-1").find((l) => l.type === "control_request");
        if (cr) {
          reqId = cr.request_id;
          expect(cr.request.tool_name).toBe("Edit");
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(reqId).toBeTruthy();
      expect(byokControl(ctx, "chat-byok-1", { type: "control_response", response: { request_id: reqId, response: { behavior: "allow" } } })).toBe(true);

      const { lines, res } = await waitForResult(events, "chat-byok-1");
      expect(res.is_error).toBe(false);
      expect(fs.readFileSync(target, "utf8")).toBe("export const x = 42;\n");
      expect(lines.some((l) => l.type === "assistant" && l.message?.content?.[0]?.text === "Sudah diubah menjadi 42.")).toBe(true);

      // Checkpoint mencatat isi sebelum diubah dan bisa dipulihkan
      expect(checkpointPre(ctx, root, "chat-byok-1", target)?.content).toBe("export const x = 1;\n");
      await checkpointRestore(ctx, root, "chat-byok-1", "turn-1");
      expect(fs.readFileSync(target, "utf8")).toBe("export const x = 1;\n");

      // Riwayat sesi tersimpan
      const hist = byokSessions(ctx, root);
      expect(hist.length).toBeGreaterThanOrEqual(1);
      expect(byokSessionLoad(ctx, root, hist[0].id).length).toBeGreaterThanOrEqual(2);
    } finally {
      srv.close();
    }
  });

  it("menghormati penolakan izin dan mode plan", async () => {
    const { ctx, root, events } = makeEnv();
    const srv = http.createServer((req, res) => {
      if (req.method === "GET") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ data: [] }));
      }
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.setHeader("Content-Type", "application/json");
        const hasTool = body.messages.some((m: { role: string }) => m.role === "tool");
        if (!hasTool) {
          return res.end(
            JSON.stringify({
              choices: [{ message: { content: null, tool_calls: [{ id: "tc-w", function: { name: "Write", arguments: JSON.stringify({ file_path: "x.txt", content: "hack" }) } }] } }],
            })
          );
        }
        const toolOut = body.messages.find((m: { role: string }) => m.role === "tool").content;
        expect(toolOut).toContain("Ditolak");
        res.end(JSON.stringify({ choices: [{ message: { content: "Baik, tidak menulis berkas." } }] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await saveByokConfig(ctx, {
        activeProfileId: "local",
        profiles: [{ id: "local", name: "Local", provider: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m", requiresKey: false }],
      });
      await byokSend(ctx, "chat-deny", { cwd: root, mode: "default" }, "tulis x.txt");
      let reqId = "";
      for (let i = 0; i < 100; i++) {
        const cr = parseLines(events, "chat-deny").find((l) => l.type === "control_request");
        if (cr) {
          reqId = cr.request_id;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      byokControl(ctx, "chat-deny", { type: "control_response", response: { request_id: reqId, response: { behavior: "deny", message: "Jangan" } } });
      await waitForResult(events, "chat-deny");
      expect(fs.existsSync(path.join(root, "x.txt"))).toBe(false);
    } finally {
      srv.close();
    }
  });

  it("mendukung Anthropic Messages API + Gemini REST API + Glob/Grep/Bash + byokOnce", async () => {
    const { ctx, root, events } = makeEnv();
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "Gunakan bahasa Indonesia.\n");
    fs.writeFileSync(path.join(root, "app.ts"), "const MAGIC_TOKEN = 999;\n");

    // 1. Anthropic mock (Glob -> text)
    let anthTurn = 0;
    const anthSrv = http.createServer((req, res) => {
      if (req.method === "GET") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ data: [] }));
      }
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        anthTurn++;
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        expect(body.system).toContain("Gunakan bahasa Indonesia.");
        res.setHeader("Content-Type", "text/event-stream");
        if (anthTurn === 1 && body.tools?.length) {
          res.write(`data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "a1", name: "Glob" } })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"pattern":"**/*.ts"}' } })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`);
          return res.end();
        }
        res.write(`data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ditemukan app.ts" } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        res.end();
      });
    });

    // 2. Gemini mock (Grep + byokOnce)
    let gemTurn = 0;
    const gemSrv = http.createServer((req, res) => {
      if (req.method === "GET") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ models: [] }));
      }
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        gemTurn++;
        expect(req.headers["x-goog-api-key"]).toBe("gem-k");
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.setHeader("Content-Type", "application/json");
        if (gemTurn === 1 && body.tools?.length) {
          return res.end(JSON.stringify([{ candidates: [{ content: { parts: [{ functionCall: { name: "Grep", args: { pattern: "MAGIC_TOKEN" } } }] } }] }]));
        }
        res.end(JSON.stringify([{ candidates: [{ content: { parts: [{ text: "Ketemu 999" }] } }] }]));
      });
    });

    await Promise.all([
      new Promise<void>((r) => anthSrv.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => gemSrv.listen(0, "127.0.0.1", r)),
    ]);
    const anthPort = (anthSrv.address() as { port: number }).port;
    const gemPort = (gemSrv.address() as { port: number }).port;

    try {
      await saveByokConfig(ctx, {
        activeProfileId: "anth",
        profiles: [
          { id: "anth", name: "Anth", provider: "anthropic", baseUrl: `http://127.0.0.1:${anthPort}`, model: "claude-sonnet-4", requiresKey: true },
          { id: "gem", name: "Gem", provider: "gemini", baseUrl: `http://127.0.0.1:${gemPort}/v1beta`, model: "gemini-2.5-flash", requiresKey: true },
        ],
      });
      setByokKey(ctx, "anth", "ant-k");
      setByokKey(ctx, "gem", "gem-k");

      await byokSend(ctx, "chat-anth", { cwd: root, mode: "plan" }, "cari ts");
      const anthOut = await waitForResult(events, "chat-anth");
      expect(anthOut.res.is_error).toBe(false);
      expect(anthOut.lines.some((l) => l.type === "user" && l.message?.content?.[0]?.content?.includes("app.ts"))).toBe(true);

      await byokSend(ctx, "chat-gem", { cwd: root, mode: "plan", profileId: "gem" }, "cari MAGIC_TOKEN");
      const gemOut = await waitForResult(events, "chat-gem");
      expect(gemOut.res.is_error).toBe(false);
      expect(gemOut.lines.some((l) => l.type === "user" && l.message?.content?.[0]?.content?.includes("MAGIC_TOKEN = 999"))).toBe(true);

      const once = await byokOnce(ctx, "once-1", root, "ringkas", { profileId: "gem" });
      expect(once).toBe("Ketemu 999");
      expect(byokOnceCancel("missing")).toBe(false);
      byokClose("chat-anth");
      byokClose("chat-gem");
    } finally {
      anthSrv.close();
      gemSrv.close();
    }
  });
});
