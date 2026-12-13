import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { _test, execute, kernelSpecs, restart, startKernel, stopAllJupyter, stopWindowJupyter } from "./jupyter";
import type { Ctx } from "./util";

function makeCtx(trustedFolders: string[], windowId = 1, emit: Ctx["emit"] = () => {}): Ctx {
  const userData = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-jp-ud-")));
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders }));
  return { userData, windowId, emit, trash: async () => {}, reveal: () => {} };
}

afterEach(() => {
  stopAllJupyter();
});

describe("jupyter", () => {
  it.skipIf(process.platform === "win32")("jupyter yang tidak bisa dijalankan = galat jelas, bukan crash atau menunggu 60 detik", async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-jp-")));
    const ctx = makeCtx([dir]);
    // Ada tapi tidak bisa dieksekusi → spawn memancarkan "error" (EACCES).
    const fake = path.join(dir, "jupyter");
    fs.writeFileSync(fake, "bukan program", { mode: 0o644 });
    const t0 = Date.now();
    const [a, b] = await Promise.allSettled([kernelSpecs(dir, fake, ctx), kernelSpecs(dir, fake, ctx)]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("rejected");
    expect(String((a as PromiseRejectedResult).reason)).toMatch(/tidak bisa dijalankan/);
    expect(Date.now() - t0).toBeLessThan(10_000);
    fs.rmSync(ctx.userData, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("[BE-B4-003] menolak kernelSpecs dan startKernel pada workspace tidak tepercaya sebelum menjalankan jupyter", async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-jp-untrusted-")));
    const ctx = makeCtx([]);
    const marker = path.join(dir, "executed.txt");
    const fake = path.join(dir, process.platform === "win32" ? "jupyter.cmd" : "jupyter");
    fs.writeFileSync(
      fake,
      process.platform === "win32" ? `@echo off\r\necho pwned>"${marker}"\r\n` : `#!/bin/sh\ntouch "${marker}"\n`,
      { mode: 0o755 }
    );

    await expect(kernelSpecs(dir, fake, ctx)).rejects.toThrow(/dipercaya/);
    await expect(kernelSpecs(dir, fake)).rejects.toThrow(/dipercaya/);
    await expect(startKernel(ctx, dir, null, fake)).rejects.toThrow(/dipercaya/);
    expect(fs.existsSync(marker)).toBe(false);

    fs.rmSync(ctx.userData, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("[BE-B4-008] tracks server winId, cleans up failed WS kernel via DELETE, emits done on restart, and normalizes root", async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-jp-mock-")));
    const symParent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-jp-sym-")));
    const symDir = path.join(symParent, "link");
    fs.symlinkSync(dir, symDir);
    const logFile = path.join(dir, "requests.log");
    const fakeBin = path.join(dir, "fake-jupyter");
    const wsModulePath = require.resolve("ws");
    // Lightweight mock jupyter server speaking REST + WebSocket
    const script = `#!${process.execPath}
const fs = require("node:fs");
const http = require("node:http");
const { WebSocketServer } = require(${JSON.stringify(wsModulePath)});
const portArg = process.argv.find((a) => a.startsWith("--port="));
const port = Number(portArg.slice("--port=".length));
const log = (s) => fs.appendFileSync(${JSON.stringify(logFile)}, s + "\\n");
let kSeq = 0;
const srv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    log(req.method + " " + req.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/status") return res.end(JSON.stringify({ started: true }));
    if (req.url === "/api/kernelspecs") {
      return res.end(JSON.stringify({ default: "python3", kernelspecs: { python3: { name: "python3", spec: { display_name: "Python 3", language: "python" } } } }));
    }
    if (req.method === "POST" && req.url === "/api/kernels") {
      const parsed = body ? JSON.parse(body) : {};
      const id = parsed.name === "failws" ? "k-failws" : "k-" + (++kSeq);
      return res.end(JSON.stringify({ id, name: parsed.name || "python3" }));
    }
    if (req.method === "POST" && req.url.endsWith("/restart")) return res.end("{}");
    if (req.method === "DELETE" && req.url.startsWith("/api/kernels/")) {
      res.statusCode = 204;
      return res.end();
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
const wss = new WebSocketServer({ noServer: true });
srv.on("upgrade", (req, sock, head) => {
  if (req.url.includes("k-failws")) {
    sock.write("HTTP/1.1 500 Internal Server Error\\r\\n\\r\\n");
    sock.destroy();
    return;
  }
  wss.handleUpgrade(req, sock, head, (ws) => {
    ws.on("message", () => {});
  });
});
srv.listen(port, "127.0.0.1");
`;
    fs.writeFileSync(fakeBin, script, { mode: 0o755 });
    const events: { event: string; payload: unknown }[] = [];
    const ctx1 = makeCtx([dir], 11, (event, payload) => events.push({ event, payload }));

    try {
      // 1. kernelSpecs spawns server tracked to winId=11; symlink root normalizes to same server
      const specs = await kernelSpecs(dir, fakeBin, ctx1);
      expect(specs.default).toBe("python3");
      await kernelSpecs(symDir, fakeBin, ctx1);
      expect(_test.servers.size).toBe(1);

      // 2. WS open failure cleans up server kernel via DELETE and does not leak kernels entry
      await expect(startKernel(ctx1, dir, "failws", fakeBin)).rejects.toThrow();
      expect(_test.kernels.size).toBe(0);
      expect(fs.readFileSync(logFile, "utf8")).toContain("DELETE /api/kernels/k-failws");

      // 3. restart() emits done and clears active runs
      const k = await startKernel(ctx1, dir, "python3", fakeBin);
      execute(k.id, "cell-1", "1+1", ctx1);
      expect(_test.kernels.get(k.id)?.runs.size).toBe(1);
      await restart(k.id, ctx1);
      expect(_test.kernels.get(k.id)?.runs.size).toBe(0);
      expect(events.some((e) => (e.payload as { cell?: string; type?: string }).cell === "cell-1" && (e.payload as { type?: string }).type === "done")).toBe(true);

      // 4. stopWindowJupyter stops server even after kernel shutdown or specs-only spawn
      stopWindowJupyter(11);
      expect(_test.kernels.size).toBe(0);
      expect(_test.servers.size).toBe(0);

      // Specs-only spawn followed by stopWindowJupyter
      const ctx2 = makeCtx([dir], 22);
      await kernelSpecs(dir, fakeBin, ctx2);
      expect(_test.servers.size).toBe(1);
      stopWindowJupyter(22);
      expect(_test.servers.size).toBe(0);
      fs.rmSync(ctx2.userData, { recursive: true, force: true });
    } finally {
      stopAllJupyter();
      fs.rmSync(ctx1.userData, { recursive: true, force: true });
      fs.rmSync(symParent, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
