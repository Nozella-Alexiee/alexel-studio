import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setSafeStorage } from "../secrets";
import type { Ctx } from "../util";
import { saveByokConfig, setByokKey } from "./byok";
import { cleanFimCompletion, fimCancel, fimComplete } from "./fim";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-fim-${name}-`)));

function makeCtx(): Ctx {
  const userData = tmp("ud");
  return {
    userData,
    windowId: 1,
    emit: () => {},
    trash: async () => {},
    reveal: () => {},
  };
}

afterEach(() => {
  fimCancel();
  setSafeStorage(null);
});

describe("cleanFimCompletion", () => {
  it("strips markdown code fences and wrapper tags", () => {
    expect(cleanFimCompletion("```ts\nreturn a + b;\n```", "function add(a: number, b: number) {\n  ", "\n}")).toBe("return a + b;");
    expect(cleanFimCompletion("<COMPLETION>x * 2</COMPLETION>", "const y = ", ";")).toBe("x * 2");
  });

  it("removes duplicated prefix tail and overlapping suffix head", () => {
    expect(cleanFimCompletion("const result = compute(a, b);", "const result = ", ");\n")).toBe("compute(a, b");
    expect(cleanFimCompletion("foo(bar)", "const x = ", ")")).toBe("foo(bar");
  });

  it("returns empty for blank single-line whitespace", () => {
    expect(cleanFimCompletion("   ", "const a = 1;", "")).toBe("");
  });
});

describe("fimComplete multi-provider & cancellation", () => {
  it("uses native Ollama /api/generate prompt+suffix FIM", async () => {
    const ctx = makeCtx();
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const srv = http.createServer((req, res) => {
      seenUrl = req.url ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ response: "a + b;\n}" }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;

    try {
      await saveByokConfig(ctx, {
        activeProfileId: "ollama",
        profiles: [
          {
            id: "ollama",
            name: "Ollama (Local)",
            provider: "openai",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: "qwen2.5-coder:7b",
            requiresKey: false,
          },
        ],
      });

      const out = await fimComplete(ctx, {
        prefix: "function sum(a: number, b: number) {\n  return ",
        suffix: "\n}",
        filePath: "math.ts",
        language: "typescript",
      });
      expect(seenUrl).toBe("/api/generate");
      expect(seenBody.prompt).toContain("return ");
      expect(seenBody.suffix).toBe("\n}");
      expect(seenBody.stream).toBe(false);
      expect(seenBody.raw).toBe(false);
      expect(out.provider).toBe("ollama");
      expect(out.text).toBe("a + b;\n}");
    } finally {
      srv.close();
    }
  });

  it("supports OpenAI-compatible, Gemini (excluding thought parts), and Anthropic Haiku", async () => {
    const ctx = makeCtx();

    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/v1/chat/completions") {
          expect(body.stream).toBe(false);
          expect(body.temperature).toBe(0.1);
          return res.end(JSON.stringify({ choices: [{ message: { content: "```ts\n42\n```" } }] }));
        }
        if (req.url?.includes(":generateContent")) {
          expect(req.headers["x-goog-api-key"]).toBe("gem-key");
          return res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { thought: true, text: "thinking internal stuff" },
                      { text: "helloWorld()" },
                    ],
                  },
                },
              ],
            })
          );
        }
        if (req.url === "/v1/messages") {
          expect(req.headers["x-api-key"]).toBe("ant-key");
          expect(body.stop_sequences).toContain("```");
          return res.end(JSON.stringify({ content: [{ type: "text", text: "return true;" }] }));
        }
        res.statusCode = 404;
        res.end("not found");
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;

    try {
      await saveByokConfig(ctx, {
        activeProfileId: "oa",
        profiles: [
          { id: "oa", name: "OpenAI", provider: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "gpt-4o-mini", requiresKey: false },
          { id: "gem", name: "Gemini", provider: "gemini", baseUrl: `http://127.0.0.1:${port}/v1beta`, model: "gemini-2.5-flash-lite", requiresKey: true },
          { id: "ant", name: "Anthropic", provider: "anthropic", baseUrl: `http://127.0.0.1:${port}`, model: "claude-3-5-haiku-20241022", requiresKey: true },
        ],
      });
      setByokKey(ctx, "gem", "gem-key");
      setByokKey(ctx, "ant", "ant-key");

      const r1 = await fimComplete(ctx, { profileId: "oa", prefix: "const answer = ", suffix: ";" });
      expect(r1.text).toBe("42");

      const r2 = await fimComplete(ctx, { profileId: "gem", prefix: "const fn = () => ", suffix: ";" });
      expect(r2.text).toBe("helloWorld()");
      expect(r2.text).not.toContain("thinking");

      const r3 = await fimComplete(ctx, { profileId: "ant", prefix: "function ok() {\n  ", suffix: "\n}" });
      expect(r3.text).toBe("return true;");
    } finally {
      srv.close();
    }
  });

  it("cancels in-flight request cleanly via fimCancel and strict timeout", async () => {
    const ctx = makeCtx();
    const srv = http.createServer((_req, res) => {
      // Intentionally hang until aborted
      const t = setTimeout(() => {
        if (!res.writableEnded) res.end(JSON.stringify({ response: "late" }));
      }, 5000);
      res.on("close", () => clearTimeout(t));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;

    try {
      await saveByokConfig(ctx, {
        activeProfileId: "ollama",
        profiles: [
          { id: "ollama", name: "Ollama", provider: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "qwen2.5-coder:7b", requiresKey: false },
        ],
      });

      const p = fimComplete(ctx, { requestId: "req-cancel-1", prefix: "const a = ", suffix: "", timeoutMs: 4000 });
      await new Promise((r) => setTimeout(r, 40));
      expect(fimCancel("req-cancel-1")).toBe(true);
      expect(fimCancel("req-cancel-1")).toBe(false);
      const res1 = await p;
      expect(res1.cancelled).toBe(true);
      expect(res1.text).toBe("");

      // Timeout test
      const res2 = await fimComplete(ctx, { requestId: "req-timeout", prefix: "const b = ", suffix: "", timeoutMs: 300 });
      expect(res2.cancelled).toBe(true);
      expect(res2.text).toBe("");
    } finally {
      srv.close();
    }
  });

  it("blocks FIM when a non-sensitive symlink points to .env", async () => {
    const ctx = makeCtx();
    const ws = tmp("ws");
    const envFile = path.join(ws, ".env");
    const linkFile = path.join(ws, "notes.txt");
    fs.writeFileSync(envFile, "SECRET=123\n", "utf8");
    fs.symlinkSync(envFile, linkFile);
    let called = false;
    const srv = http.createServer((_req, res) => {
      called = true;
      res.end(JSON.stringify({ response: "leaked" }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await saveByokConfig(ctx, {
        activeProfileId: "ollama",
        profiles: [
          { id: "ollama", name: "Ollama", provider: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "qwen", requiresKey: false },
        ],
      });
      const out = await fimComplete(ctx, { prefix: "SECRET=", suffix: "", filePath: linkFile });
      expect(out.text).toBe("");
      expect(called).toBe(false);
    } finally {
      srv.close();
    }
  });
});
