import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRemoteDaemonTransport,
  connectRemoteServer,
  disconnectRemoteServer,
  listRemoteServers,
  onRemoteServerNotification,
  remoteChannelKill,
  remoteChannelWrite,
  remoteDaemonCall,
  remoteSpawnChannel,
  remoteWatchStart,
  remoteWatchStop,
  stopAllRemoteServers,
  stopWindowRemoteServers,
} from "./remoteServer";
import type { Ctx } from "./util";

const temps: string[] = [];

function makeTemp(prefix = "alexel-rserver-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeCtx(userData: string): Ctx {
  return {
    userData,
    windowId: 1,
    emit: () => {},
    trash: async () => {},
    reveal: () => {},
  };
}

afterEach(async () => {
  stopAllRemoteServers();
  if (process.platform === "win32") await new Promise((r) => setTimeout(r, 150));
  while (temps.length) {
    const dir = temps.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 });
    } catch {
      /* ignore Windows handle release race in temp dir */
    }
  }
});

describe("Phase 4: True Remote Server Architecture (SSH / WSL / Devcontainer v4)", () => {
  it("builds safe injection-free daemon transport commands for SSH, WSL, and Docker", () => {
    const ssh = buildRemoteDaemonTransport({ kind: "ssh", target: "dev@[2001:db8::1]:2222" });
    expect(ssh.args).toContain("-p");
    expect(ssh.args).toContain("2222");
    expect(ssh.args).toContain("dev@2001:db8::1");

    const wsl = buildRemoteDaemonTransport({ kind: "wsl", distro: "Ubuntu-24.04" });
    expect(wsl.cmd).toBe("wsl.exe");
    expect(wsl.args.slice(0, 3)).toEqual(["-d", "Ubuntu-24.04", "--"]);

    const docker = buildRemoteDaemonTransport({ kind: "docker", containerId: "alexel_dev_1" });
    expect(docker.args.slice(0, 3)).toEqual(["exec", "-i", "alexel_dev_1"]);

    expect(() => buildRemoteDaemonTransport({ kind: "ssh", target: "-oProxyCommand=evil" })).toThrow();
    expect(() => buildRemoteDaemonTransport({ kind: "wsl", distro: "Ubuntu;rm -rf /" })).toThrow();
    expect(() => buildRemoteDaemonTransport({ kind: "docker", containerId: "--privileged" })).toThrow();
  });

  it("multiplexes remote FS, file watcher, and concurrent LSP/DAP/ExtHost/Agent channels over a single daemon stdio stream", async () => {
    const ws = makeTemp();
    const ud = makeTemp();
    const ctx = makeCtx(ud);

    const session = await connectRemoteServer(ctx, { kind: "local", cwd: ws });
    expect(session.info.version).toBe("4.0.0");
    expect(session.info.capabilities).toEqual(expect.arrayContaining(["fs", "watch", "lsp", "dap", "exthost", "agent"]));
    expect(listRemoteServers()).toHaveLength(1);

    // 1. Remote FS write / read / list
    const targetFile = path.join(ws, "hello.ts");
    await remoteDaemonCall(session.sessionId, "fs.write", { path: targetFile, content: "export const v = 4;\n" });
    const readRes = await remoteDaemonCall<{ content: string }>(session.sessionId, "fs.read", { path: targetFile });
    expect(readRes.content).toBe("export const v = 4;\n");
    const entries = await remoteDaemonCall<{ name: string; dir: boolean }[]>(session.sessionId, "fs.list", { dir: ws });
    expect(entries.some((e) => e.name === "hello.ts")).toBe(true);

    // 2. Remote File Watcher live notification
    const watchEvents: string[] = [];
    const offNotif = onRemoteServerNotification(session.sessionId, (method, params) => {
      if (method === "watch.event" && Array.isArray(params.paths)) {
        watchEvents.push(...(params.paths as string[]));
      }
    });
    const w = await remoteWatchStart(session.sessionId, ws);
    const watchedPath = path.join(ws, "watched.txt");
    await new Promise((r) => setTimeout(r, 150));
    fs.writeFileSync(watchedPath, "changed\n", "utf8");
    const deadline = Date.now() + 5000;
    let nudged = false;
    while (Date.now() < deadline && !watchEvents.some((p) => p.endsWith("watched.txt"))) {
      if (!nudged && Date.now() > deadline - 3500) {
        nudged = true;
        fs.writeFileSync(watchedPath, "changed-2\n", "utf8");
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    await remoteWatchStop(session.sessionId, w.watchId);
    expect(watchEvents.some((p) => p.endsWith("watched.txt"))).toBe(true);

    // 3. Concurrent multiplexed LSP + Agent channels over the SAME daemon connection
    const outputs: Record<string, string> = {};
    const offProc = onRemoteServerNotification(session.sessionId, (method, params) => {
      if (method === "proc.stdout") {
        const cid = String(params.channelId ?? "");
        outputs[cid] = (outputs[cid] ?? "") + String(params.data ?? "");
      }
    });

    const echoScript = `process.stdin.on("data", (d) => process.stdout.write("ECHO:" + d.toString()));`;
    const lspCh = await remoteSpawnChannel(session.sessionId, {
      kind: "lsp",
      command: process.execPath,
      args: ["-e", echoScript],
      cwd: ws,
    });
    const agentCh = await remoteSpawnChannel(session.sessionId, {
      kind: "agent",
      command: process.execPath,
      args: ["-e", echoScript],
      cwd: ws,
    });

    await remoteChannelWrite(session.sessionId, lspCh.channelId, "textDocument/hover");
    await remoteChannelWrite(session.sessionId, agentCh.channelId, "fix-bug");

    const chDeadline = Date.now() + 2500;
    while (
      Date.now() < chDeadline &&
      (!(outputs[lspCh.channelId] ?? "").includes("ECHO:textDocument/hover") ||
        !(outputs[agentCh.channelId] ?? "").includes("ECHO:fix-bug"))
    ) {
      await new Promise((r) => setTimeout(r, 30));
    }

    expect(outputs[lspCh.channelId]).toContain("ECHO:textDocument/hover");
    expect(outputs[agentCh.channelId]).toContain("ECHO:fix-bug");

    await remoteChannelKill(session.sessionId, lspCh.channelId);
    await remoteChannelKill(session.sessionId, agentCh.channelId);
    offNotif();
    offProc();
    expect(disconnectRemoteServer(session.sessionId)).toBe(true);
    expect(listRemoteServers()).toHaveLength(0);
  });

  it("[BE-B3-007] guards fs.rm, enforces fs.read size cap, supports atomic fs.write expectedMtime, and stops per-window sessions", async () => {
    const ws = makeTemp();
    const ud = makeTemp();
    const ctx1 = { ...makeCtx(ud), windowId: 101 };
    const ctx2 = { ...makeCtx(ud), windowId: 202 };

    const s1 = await connectRemoteServer(ctx1, { kind: "local", cwd: ws });
    const s2 = await connectRemoteServer(ctx2, { kind: "local", cwd: ws });

    // Unsafe fs.rm paths rejected
    await expect(remoteDaemonCall(s1.sessionId, "fs.rm", { path: "" })).rejects.toThrow(/unsafe|empty/i);
    await expect(remoteDaemonCall(s1.sessionId, "fs.rm", { path: "." })).rejects.toThrow(/unsafe|empty/i);
    await expect(remoteDaemonCall(s1.sessionId, "fs.rm", { path: "/" })).rejects.toThrow(/root/i);
    await expect(remoteDaemonCall(s1.sessionId, "fs.rm", { path: os.homedir() })).rejects.toThrow(/home/i);
    await expect(remoteDaemonCall(s1.sessionId, "fs.rm", { path: "relative/file.txt" })).rejects.toThrow(/relative/i);

    // Safe fs.write + expectedMtime conflict check + safe fs.rm
    const f = path.join(ws, "conflict.txt");
    const w1 = await remoteDaemonCall<{ mtimeMs: number; size: number }>(s1.sessionId, "fs.write", { path: f, content: "v1" });
    await expect(
      remoteDaemonCall(s1.sessionId, "fs.write", { path: f, content: "v2", expectedMtime: w1.mtimeMs - 5000 })
    ).rejects.toThrow(/conflict/i);
    const w2 = await remoteDaemonCall<{ mtimeMs: number; size: number }>(s1.sessionId, "fs.write", { path: f, content: "v2", expectedMtime: w1.mtimeMs });
    expect(w2.size).toBe(2);
    expect((await remoteDaemonCall<{ content: string }>(s1.sessionId, "fs.read", { path: f })).content).toBe("v2");
    await remoteDaemonCall(s1.sessionId, "fs.rm", { path: f });
    expect(fs.existsSync(f)).toBe(false);

    // Oversized fs.read (> 20 MiB) rejected
    const big = path.join(ws, "big.bin");
    fs.writeFileSync(big, Buffer.alloc(20 * 1024 * 1024 + 16));
    await expect(remoteDaemonCall(s1.sessionId, "fs.read", { path: big })).rejects.toThrow(/20 MiB/i);
    fs.unlinkSync(big);

    // stopWindowRemoteServers stops only sessions belonging to that windowId
    expect(listRemoteServers()).toHaveLength(2);
    stopWindowRemoteServers(101);
    expect(listRemoteServers().map((s) => s.sessionId)).toEqual([s2.sessionId]);
    stopWindowRemoteServers(202);
    expect(listRemoteServers()).toHaveLength(0);
  });
});
