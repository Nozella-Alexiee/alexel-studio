// Focused tests for v5.6.0 Extension Host upgrades: vscode.diff (incl. virtual content providers),
// window.terminals / window.activeTerminal / open/close/active events / deferred terminal.processId,
// extCompat unblocking official AI extensions, and security.ts plugin stub.

import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyManifest } from "../extCompat";
import { getSecurityStatus } from "../security";
import { getWorkspaceDiagnostics, setWorkspaceDiagnostics } from "../workspaceDiagnostics";
import { Rpc, type Msg } from "./rpc";
import { ownerHost } from "./webviews";

let dir: string;
let child: ChildProcess;
let rpc: Rpc;
const events: { e: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const uiRequests: { m: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 15));
  }
};

const EXT_JS = `
const vscode = require("vscode");
exports.activate = function (context) {
  const opened = [];
  const closed = [];
  const actives = [];

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("mygit", {
      provideTextDocumentContent(uri) {
        return "VIRTUAL:" + uri.path + ":" + uri.query;
      },
    }),
    vscode.window.onDidOpenTerminal((t) => opened.push({ key: t.key, name: t.name })),
    vscode.window.onDidCloseTerminal((t) => closed.push({ key: t.key, name: t.name, code: t.exitStatus && t.exitStatus.code })),
    vscode.window.onDidChangeActiveTerminal((t) => actives.push(t ? t.key : null)),
    vscode.commands.registerCommand("test.diffVirtualAndFile", async (rightPath) => {
      const left = vscode.Uri.parse("mygit:/old/app.ts?rev=HEAD");
      const right = vscode.Uri.file(rightPath);
      await vscode.commands.executeCommand("vscode.diff", left, right, "HEAD ↔ Working");
      return true;
    }),
    vscode.commands.registerCommand("test.termState", async () => ({
      count: vscode.window.terminals.length,
      terminals: vscode.window.terminals.map((t) => ({ key: t.key, name: t.name, pid: t.pid })),
      activeKey: vscode.window.activeTerminal ? vscode.window.activeTerminal.key : null,
      opened,
      closed,
      actives,
    })),
    vscode.commands.registerCommand("test.createTerm", async () => {
      const t = vscode.window.createTerminal({ name: "AI Shell" });
      const pid = await t.processId;
      t.sendText("echo hi", true);
      t.show();
      t.dispose();
      return { key: t.key, name: t.name, pid };
    })
  );
};
exports.deactivate = function () {};
`;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-diff-term-"));
  const bundle = path.join(dir, "host.cjs");
  await build({ entryPoints: [path.resolve(__dirname, "host.ts")], outfile: bundle, bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "silent" });
  const extDir = path.join(dir, "ext");
  fs.mkdirSync(extDir);
  const manifest = {
    name: "diffterm",
    publisher: "acme",
    version: "1.0.0",
    main: "./extension.js",
    activationEvents: ["*"],
  };
  fs.writeFileSync(path.join(extDir, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(extDir, "extension.js"), EXT_JS);

  child = fork(bundle, [], { serialization: "advanced", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  rpc = new Rpc((m) => child.send(m));
  rpc.requests.set("ui/terminalCreate", (p) => {
    uiRequests.push({ m: "ui/terminalCreate", p });
    return { key: "term-created-99", pid: 4242 };
  });
  rpc.fallback = async (m, p) => {
    uiRequests.push({ m, p });
    return null;
  };
  child.on("message", (m: Msg) => {
    if (m.t === "evt") events.push({ e: m.m!, p: m.p });
    rpc.receive(m);
  });
  await waitFor(() => events.some((e) => e.e === "ready"));
  await rpc.request("init", {
    extensions: [{ id: "acme.diffterm", dir: extDir, manifest, webviewHost: ownerHost("acme.diffterm") }],
    root: dir,
    userData: path.join(dir, "ud"),
    settings: {},
    capabilities: { "acme.diffterm": ["filesystem", "terminal"] },
  });
  await rpc.request("startup");
});

afterAll(async () => {
  await rpc.request("shutdown").catch(() => {});
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("v5.6.0 Extension Host vscode.diff & window.terminals", () => {
  it("resolves virtual TextDocumentContentProvider and file URIs in vscode.diff", async () => {
    const rightFile = path.join(dir, "app.ts");
    fs.writeFileSync(rightFile, "export const v = 2;\n", "utf8");

    await rpc.request("command/execute", { id: "test.diffVirtualAndFile", args: [rightFile] });
    const diffReq = uiRequests.find((r) => r.m === "ui/executeCommand" && r.p.command === "vscode.diff");
    expect(diffReq).toBeDefined();
    expect(diffReq!.p.args[0]).toMatchObject({
      $uri: "mygit:/old/app.ts?rev%3DHEAD",
      text: "VIRTUAL:/old/app.ts:rev=HEAD",
      label: "app.ts",
    });
    const rightArg = diffReq!.p.args[1] as { fsPath: string; text: string; label: string };
    expect(process.platform === "win32" ? rightArg.fsPath.toLowerCase() : rightArg.fsPath).toBe(
      process.platform === "win32" ? rightFile.toLowerCase() : rightFile,
    );
    expect(rightArg).toMatchObject({
      text: "export const v = 2;\n",
      label: "app.ts",
    });
    expect(diffReq!.p.args[2]).toBe("HEAD ↔ Working");
  });

  it("tracks window.terminals, window.activeTerminal, open/close/active events, and deferred processId", async () => {
    rpc.notify("host/terminalsChanged", {
      terminals: [
        { key: "t1", name: "zsh", pid: 1001 },
        { key: "t2", name: "node" },
      ],
      activeKey: "t1",
    });
    await new Promise((r) => setTimeout(r, 60));

    const s1 = (await rpc.request("command/execute", { id: "test.termState" })) as {
      count: number;
      activeKey: string | null;
      opened: { key: string; name: string }[];
      closed: { key: string; name: string }[];
      actives: (string | null)[];
    };
    expect(s1.count).toBe(2);
    expect(s1.activeKey).toBe("t1");
    expect(s1.opened).toEqual([
      { key: "t1", name: "zsh" },
      { key: "t2", name: "node" },
    ]);
    expect(s1.actives).toEqual(["t1"]);

    // Close t2 and switch active to null
    rpc.notify("host/terminalsChanged", {
      terminals: [{ key: "t1", name: "zsh", pid: 1001 }],
      activeKey: null,
    });
    await new Promise((r) => setTimeout(r, 40));
    const s2 = (await rpc.request("command/execute", { id: "test.termState" })) as {
      count: number;
      activeKey: string | null;
      closed: { key: string; name: string }[];
      actives: (string | null)[];
    };
    expect(s2.count).toBe(1);
    expect(s2.activeKey).toBeNull();
    expect(s2.closed.map((c) => c.key)).toEqual(["t2"]);
    expect(s2.actives).toEqual(["t1", null]);

    // createTerminal awaits { key, pid } and forwards key on send/show/dispose
    const created = (await rpc.request("command/execute", { id: "test.createTerm" })) as { key: string; name: string; pid: number };
    expect(created).toEqual({ key: "term-created-99", name: "AI Shell", pid: 4242 });
    await new Promise((r) => setTimeout(r, 40));
    expect(events.some((e) => e.e === "ui/terminalSend" && e.p.key === "term-created-99" && e.p.text === "echo hi")).toBe(true);
    expect(events.some((e) => e.e === "ui/terminalShow" && e.p.key === "term-created-99")).toBe(true);
    expect(events.some((e) => e.e === "ui/terminalDispose" && e.p.key === "term-created-99")).toBe(true);
  });

  it("unblocks official AI extensions in extCompat, keeps empty plugins status in security.ts, and caches workspace diagnostics", () => {
    for (const id of [
      "github.copilot",
      "github.copilot-chat",
      "continue.continue",
      "saoudrizwan.claude-dev",
      "anthropic.claude-code",
      "openai.chatgpt",
    ]) {
      const compat = classifyManifest({ main: "./dist/ext.js" }, id);
      expect(compat.alt).toBeNull();
    }

    const ud = path.join(dir, "sec-ud");
    fs.mkdirSync(ud, { recursive: true });
    const status = getSecurityStatus({ userData: ud, emit: () => {}, trash: async () => {}, reveal: () => {} }, dir);
    expect(status.plugins).toEqual({
      count: 0,
      globalCount: 0,
      projectCount: 0,
      withScriptsCount: 0,
      withHooksCount: 0,
      items: [],
    });

    setWorkspaceDiagnostics(dir, [{ file: "src/a.ts", line: 3, severity: "error", message: "boom" }]);
    expect(getWorkspaceDiagnostics(dir, "src/a.ts")).toHaveLength(1);
  });
});
