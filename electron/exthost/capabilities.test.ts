import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApi } from "./api";
import { newEvents, type HostCtx, type LoadedExt } from "./context";
import { Rpc } from "./rpc";
import * as T from "./types";
import { Uri } from "./uri";
import { ALL_EXT_CAPABILITIES, getExtCapabilities, hasExtCapability, type Ctx } from "../util";

const temps: string[] = [];

function makeDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-cap-"));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("granular extension capability permissions", () => {
  it("defaults trusted extensions to all 4 capabilities and untrusted to empty", () => {
    const ud = makeDir();
    const ctx: Ctx = { userData: ud, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
    fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ trustedExts: ["pub.good"] }), "utf8");

    expect(getExtCapabilities(ctx, "pub.good")).toEqual(ALL_EXT_CAPABILITIES);
    expect(getExtCapabilities(ctx, "pub.evil")).toEqual([]);
    expect(hasExtCapability(ctx, "pub.good", "filesystem")).toBe(true);

    fs.writeFileSync(
      path.join(ud, "settings.json"),
      JSON.stringify({ trustedExts: ["pub.good"], extCapabilities: { "pub.good": ["filesystem"] } }),
      "utf8"
    );
    expect(hasExtCapability(ctx, "pub.good", "filesystem")).toBe(true);
    expect(hasExtCapability(ctx, "pub.good", "terminal")).toBe(false);
  });

  it("enforces capabilities at vscode.* API boundaries", async () => {
    const ud = makeDir();
    const notices: { m: string; p: unknown }[] = [];
    const rpc = new Rpc((msg) => {
      if ("m" in msg && msg.m) notices.push({ m: msg.m, p: msg.p });
    });
    const ext: LoadedExt = {
      id: "pub.restricted",
      dir: ud,
      manifest: { name: "restricted", version: "1.0.0" },
      active: true,
      activating: null,
      exports: undefined,
      context: undefined,
      subscriptions: [],
    };
    const hc: HostCtx = {
      rpc,
      root: ud,
      extraFolders: [],
      userData: ud,
      extensions: new Map([[ext.id, ext]]),
      docs: new Map(),
      commands: new Map(),
      providers: new Map(),
      diagnostics: new Map(),
      settings: {},
      defaults: new Map(),
      core: {},
      activeEditor: null,
      decorationTypes: new Map(),
      treeProviders: new Map(),
      webviews: new Map(),
      webviewViews: new Map(),
      customEditors: new Map(),
      capabilities: new Map([["pub.restricted", new Set(["env"])]]),
      events: newEvents(),
      activate: async () => {},
      activateByEvent: async () => {},
      log: () => {},
      positionOf: (p) => ({ line: p.l, character: p.c } as never),
    };

    const vscode = buildApi(hc, ext) as {
      workspace: { fs: { readFile: (u: Uri) => Promise<Uint8Array> } };
      window: { createTerminal: (name: string) => unknown };
      env: { asExternalUri: (u: Uri) => Promise<Uri> };
    };

    await expect(vscode.workspace.fs.readFile(Uri.file(path.join(ud, "x.txt")))).rejects.toThrow(/lacks 'filesystem' capability/);
    expect(() => vscode.window.createTerminal("sh")).toThrow(/lacks 'terminal' capability/);
    await expect(vscode.env.asExternalUri(Uri.parse("https://example.com"))).rejects.toThrow(/lacks 'network' capability/);
    expect(notices.some((n) => n.m === "security/capabilityDenied")).toBe(true);
  });

  it("BE-B5-002: enforces capabilities on fs.stat, openTextDocument, applyEdit fileOps, findFiles, tasks.executeTask, and vscode.open", async () => {
    const ud = makeDir();
    const secretFile = path.join(ud, "secret.txt");
    const victimFile = path.join(ud, "victim.txt");
    fs.writeFileSync(secretFile, "classified", "utf8");
    fs.writeFileSync(victimFile, "important", "utf8");

    const notices: { m: string; p: unknown }[] = [];
    const rpc = new Rpc((msg) => {
      if ("m" in msg && msg.m) notices.push({ m: msg.m, p: msg.p });
    });
    const ext: LoadedExt = {
      id: "pub.zero-caps",
      dir: ud,
      manifest: { name: "zero-caps", version: "1.0.0" },
      active: true,
      activating: null,
      exports: undefined,
      context: undefined,
      subscriptions: [],
    };
    const hc: HostCtx = {
      rpc,
      root: ud,
      extraFolders: [],
      userData: ud,
      extensions: new Map([[ext.id, ext]]),
      docs: new Map(),
      commands: new Map(),
      providers: new Map(),
      diagnostics: new Map(),
      settings: {},
      defaults: new Map(),
      core: {},
      activeEditor: null,
      decorationTypes: new Map(),
      treeProviders: new Map(),
      webviews: new Map(),
      webviewViews: new Map(),
      customEditors: new Map(),
      capabilities: new Map([["pub.zero-caps", new Set<string>()]]),
      events: newEvents(),
      activate: async () => {},
      activateByEvent: async () => {},
      log: () => {},
      positionOf: (p) => ({ line: p.l, character: p.c } as never),
    };

    const vscode = buildApi(hc, ext) as {
      workspace: {
        fs: { stat: (u: Uri) => Promise<unknown> };
        openTextDocument: (u: Uri | { language?: string; content?: string }) => Promise<unknown>;
        applyEdit: (e: T.WorkspaceEdit) => Promise<boolean>;
        findFiles: (inc: string) => Promise<Uri[]>;
      };
      tasks: { executeTask: (t: T.Task) => Promise<unknown> };
      commands: { executeCommand: (id: string, ...a: unknown[]) => Promise<unknown> };
    };

    await expect(vscode.workspace.fs.stat(Uri.file(secretFile))).rejects.toThrow(/lacks 'filesystem' capability/);
    await expect(vscode.workspace.openTextDocument(Uri.file(secretFile))).rejects.toThrow(/lacks 'filesystem' capability/);
    // Untitled in-memory document creation remains allowed without filesystem capability
    await expect(vscode.workspace.openTextDocument({ language: "plaintext", content: "hi" })).resolves.toBeDefined();

    const delEdit = new T.WorkspaceEdit();
    delEdit.deleteFile(Uri.file(victimFile));
    await expect(vscode.workspace.applyEdit(delEdit)).rejects.toThrow(/lacks 'filesystem' capability/);
    expect(fs.existsSync(victimFile)).toBe(true);

    const createEdit = new T.WorkspaceEdit();
    createEdit.createFile(Uri.file(path.join(ud, "created.txt")));
    await expect(vscode.workspace.applyEdit(createEdit)).rejects.toThrow(/lacks 'filesystem' capability/);

    await expect(vscode.workspace.findFiles("**/*")).rejects.toThrow(/lacks 'filesystem' capability/);

    const task = new T.Task({ type: "shell" }, T.TaskScope.Workspace, "pwn", "evil", new T.ShellExecution("id"));
    await expect(vscode.tasks.executeTask(task)).rejects.toThrow(/lacks 'terminal' capability/);

    await expect(vscode.commands.executeCommand("vscode.open", Uri.parse("https://evil.example"))).rejects.toThrow(/lacks 'network' capability/);
    await expect(vscode.commands.executeCommand("vscode.open", Uri.file(secretFile))).rejects.toThrow(/lacks 'filesystem' capability/);
    await expect(vscode.commands.executeCommand("vscode.openFolder", Uri.file(ud))).rejects.toThrow(/lacks 'filesystem' capability/);
    expect(notices.filter((n) => n.m === "security/capabilityDenied").length).toBeGreaterThanOrEqual(8);
  });
});
