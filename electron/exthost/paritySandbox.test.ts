import childProcess from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApi, buildContext } from "./api";
import { newEvents, type HostCtx, type LoadedExt } from "./context";
import { Rpc } from "./rpc";
import { wrapNodeModuleForExtension } from "./sandbox";
import * as T from "./types";
import { Uri } from "./uri";

const temps: string[] = [];

function makeTemp(prefix = "alexel-exthost5-"): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeHostAndExt(caps: string[]) {
  const userData = makeTemp();
  const extDir = makeTemp("alexel-extdir-");
  const notifications: { m: string; p: unknown }[] = [];
  const rpc = new Rpc((msg) => {
    const m = msg as { m?: string; p?: unknown; id?: number };
    if (m.m && m.id === undefined) notifications.push({ m: m.m, p: m.p });
    if (m.m === "auth/getSession" && typeof m.id === "number") {
      rpc.receive({ t: "res", id: m.id, r: { id: "gh-1", accessToken: "gho_test_token", account: { id: "octocat", label: "Octocat" }, scopes: ["repo"] } });
    } else if (typeof m.id === "number") {
      rpc.receive({ t: "res", id: m.id, r: true });
    }
  });

  const ext: LoadedExt = {
    id: "acme.demo-ext",
    dir: extDir,
    manifest: { name: "demo-ext", publisher: "acme", version: "1.0.0" },
    active: true,
    activating: null,
    exports: undefined,
    context: undefined,
    subscriptions: [],
  };

  const hc: HostCtx = {
    rpc,
    root: userData,
    extraFolders: [],
    userData,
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
    webviewViews: new Map(),
    customEditors: new Map(),
    webviews: new Map(),
    capabilities: new Map([[ext.id.toLowerCase(), new Set(caps)]]),
    events: newEvents(),
    activate: async () => {},
    activateByEvent: async () => {},
    log: () => {},
    positionOf: (p) => new T.Position(p.l, p.c),
  };

  return { hc, ext, extDir, userData, notifications };
}

describe("Phase 5: VS Code Extension Host Parity & Node-Level Capability Sandboxing", () => {
  it("implements vscode.authentication (custom + GitHub Keychain), scm, comments, debug, semanticTokens, and environmentVariableCollection", async () => {
    const { hc, ext, notifications } = makeHostAndExt(["filesystem", "network", "terminal", "env"]);
    const vscode = buildApi(hc, ext) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const ctx = buildContext(hc, ext) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

    // 1. vscode.authentication (built-in GitHub via RPC + custom provider)
    const ghSession = await vscode.authentication.getSession("github", ["repo"], { createIfNone: true });
    expect(ghSession?.accessToken).toBe("gho_test_token");

    const authDisp = vscode.authentication.registerAuthenticationProvider("custom-idp", "Custom IDP", {
      getSessions: async () => [],
      createSession: async (scopes: string[]) => ({
        id: "s1",
        accessToken: "tok_custom",
        account: { id: "u1", label: "Alice" },
        scopes,
      }),
    });
    const customSess = await vscode.authentication.getSession("custom-idp", ["read"], { createIfNone: true });
    expect(customSess?.accessToken).toBe("tok_custom");
    authDisp.dispose();

    // 2. vscode.scm
    const sc = vscode.scm.createSourceControl("git-ext", "Git Ext", Uri.file("/repo"));
    sc.inputBox.value = "feat: parity";
    const grp = sc.createResourceGroup("changes", "Changes");
    grp.resourceStates = [{ resourceUri: Uri.file("/repo/a.ts") }];
    expect(notifications.some((n) => n.m === "ui/scmUpdated")).toBe(true);
    grp.dispose();
    sc.dispose();

    // 3. vscode.comments
    const cc = vscode.comments.createCommentController("pr-comments", "PR Review");
    const thread = cc.createCommentThread(Uri.file("/repo/a.ts"), new T.Range(0, 0, 0, 5), [{ body: "LGTM", mode: 1, author: { name: "Alex" } }]);
    expect(thread.comments).toHaveLength(1);
    expect(notifications.some((n) => n.m === "ui/commentThreadUpdated")).toBe(true);
    thread.dispose();
    cc.dispose();

    // 4. vscode.debug
    const dbgDisp = vscode.debug.registerDebugConfigurationProvider("node", {
      resolveDebugConfiguration: (_f: unknown, c: Record<string, unknown>) => ({ ...c, resolved: true }),
    });
    vscode.debug.addBreakpoints([{ id: "bp1" }]);
    expect(vscode.debug.breakpoints).toHaveLength(1);
    const started = await vscode.debug.startDebugging(undefined, { type: "node", name: "Launch App" });
    expect(started).toBe(true);
    expect(vscode.debug.activeDebugSession?.configuration.resolved).toBe(true);
    await vscode.debug.stopDebugging();
    expect(vscode.debug.activeDebugSession).toBeUndefined();
    dbgDisp.dispose();

    // 5. Semantic tokens provider registration is bridged with legend
    const semDisp = vscode.languages.registerDocumentSemanticTokensProvider(
      { language: "typescript" },
      { provideDocumentSemanticTokens: () => ({ data: new Uint32Array([0, 0, 5, 1, 0]) }) },
      { tokenTypes: ["function", "variable"], tokenModifiers: ["declaration"] }
    );
    expect(notifications.some((n) => n.m === "ui/providerRegistered" && (n.p as { kind?: string }).kind === "semanticTokens")).toBe(true);
    semDisp.dispose();

    // 6. environmentVariableCollection
    ctx.environmentVariableCollection.replace("ALEXEL_MODE", "v3");
    ctx.environmentVariableCollection.append("PATH", ":/custom/bin");
    expect(ctx.environmentVariableCollection.get("ALEXEL_MODE")?.value).toBe("v3");
    expect(hc.envCollections?.get(ext.id)?.length).toBe(2);
    expect(notifications.some((n) => n.m === "ui/envCollectionChanged")).toBe(true);
  });

  it("enforces Node-level capability sandboxing on fs, child_process, http, and os per extension ID", () => {
    const { hc, ext, extDir, userData, notifications } = makeHostAndExt([]); // zero capabilities granted!
    const ownFile = path.join(extDir, "manifest-data.txt");
    const externalFile = path.join(userData, "secret.txt");
    fs.writeFileSync(ownFile, "bundled-ok", "utf8");
    fs.writeFileSync(externalFile, "top-secret", "utf8");

    const sFs = wrapNodeModuleForExtension(hc, ext, "node:fs", fs);
    const sCp = wrapNodeModuleForExtension(hc, ext, "child_process", childProcess);
    const sHttp = wrapNodeModuleForExtension(hc, ext, "http", http);
    const sOs = wrapNodeModuleForExtension(hc, ext, "node:os", os);

    // Extension can still read its own bundled asset inside ext.dir
    expect(sFs.readFileSync(ownFile, "utf8")).toBe("bundled-ok");

    // External FS read & write MUST be blocked
    expect(() => sFs.readFileSync(externalFile, "utf8")).toThrow(/lacks 'filesystem' capability/);
    expect(() => sFs.writeFileSync(ownFile, "tamper")).toThrow(/lacks 'filesystem' capability/);

    // child_process MUST be blocked without 'terminal'
    expect(() => sCp.execFileSync(process.execPath, ["-v"])).toThrow(/lacks 'terminal' capability/);

    // http/net MUST be blocked without 'network'
    expect(() => sHttp.request("http://example.com")).toThrow(/lacks 'network' capability/);

    // os.userInfo MUST be blocked without 'env'
    expect(() => sOs.userInfo()).toThrow(/lacks 'env' capability/);

    // Security denial notifications were emitted
    expect(notifications.filter((n) => n.m === "security/capabilityDenied").length).toBeGreaterThanOrEqual(4);
  });
});
