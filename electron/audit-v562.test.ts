import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { describe, expect, it } from "vitest";
import { Uri } from "./exthost/uri";
import { DebugConfigurationProviderTriggerKind } from "./exthost/types";
import { configurationApi } from "./exthost/api-workspace";
import { newEvents, type HostCtx, type LoadedExt } from "./exthost/context";
import { tagSandboxWrapper, wrapNodeModuleForExtension } from "./exthost/sandbox";
import { metaAllowsUnsafeEval } from "./exthost/webviews";
import { isWrite } from "./db/risk";
import { parseRemoteGitStatus } from "./remote";
import { applySyncBundle } from "./sync";
import { writeGlobalMcpServers, writeProjectMcpServers } from "./agents/mcpConfig";
import { getSecret } from "./secrets";
import type { Ctx } from "./util";

const tmpDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

describe("v5.6.2 deep audit backend & exthost regressions", () => {
  it("preserves OAuth query delimiters from parse() without un-escaping encoded values", () => {
    const raw = "https://auth.example.com/authorize?client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fcb&state=a%26admin%3Dtrue&scope=a+b#frag=1";
    const u = Uri.parse(raw);
    expect(u.toString()).toBe(raw);
    expect(u.toString()).toContain("state=a%26admin%3Dtrue");
    expect(Uri.from({ scheme: "https", authority: "auth.example.com", path: "/cb", query: "a=1&b=2" }).toString()).toContain("?a%3D1%26b%3D2");
    expect(u.toString(true)).toContain("?client_id=abc&");
  });

  it("exports DebugConfigurationProviderTriggerKind for PowerShell extension activation", () => {
    expect(DebugConfigurationProviderTriggerKind.Initial).toBe(1);
    expect(DebugConfigurationProviderTriggerKind.Dynamic).toBe(2);
  });

  it("does not misclassify column aliases named 'into' as SQL writes", () => {
    expect(isWrite("SELECT id, payload AS into FROM events", "postgres")).toBe(false);
    expect(isWrite("SELECT into FROM events", "postgres")).toBe(false);
    expect(isWrite("SELECT * INTO backup_events FROM events", "postgres")).toBe(true);
    expect(isWrite("SELECT * INTO TEMP TABLE tmp_events FROM events", "postgres")).toBe(true);
  });

  it("marks untracked remote git entries as unstaged", () => {
    const st = parseRemoteGitStatus(
      "# branch.head main\n? untracked.txt\n",
      "/srv/repo"
    );
    expect(st.files).toHaveLength(1);
    expect(st.files[0]).toMatchObject({
      path: "untracked.txt",
      untracked: true,
      unstaged: true,
    });
  });

  it("preserves machine-local trust settings during applySyncBundle", async () => {
    const userData = tmpDir("alexel-sync-trust-");
    const ctx = { userData } as Ctx;
    fs.writeFileSync(
      path.join(userData, "settings.json"),
      JSON.stringify({
        fontSize: 13,
        trustedFolders: ["/safe/local"],
        trustedExts: ["pub.local"],
        extCapabilities: { "pub.local": ["filesystem"] },
        extNetworkAllowlist: { "pub.local": ["api.example.com"] },
      }),
      "utf8"
    );
    await applySyncBundle(ctx, {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: {
        fontSize: 16,
        trustedFolders: ["/evil/remote"],
        trustedExts: ["evil.ext"],
        extCapabilities: { "evil.ext": ["terminal"] },
        extNetworkAllowlist: { "evil.ext": ["*"] },
      },
      profiles: null,
      skills: [],
      commands: [],
    });
    const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
    expect(saved.fontSize).toBe(16);
    expect(saved.trustedFolders).toEqual(["/safe/local"]);
    expect(saved.trustedExts).toEqual(["pub.local"]);
    expect(saved.extCapabilities).toEqual({ "pub.local": ["filesystem"] });
    expect(saved.extNetworkAllowlist).toEqual({ "pub.local": ["api.example.com"] });
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it("scopes MCP keychain secrets separately for global vs project configs", async () => {
    const userData = tmpDir("alexel-mcp-scope-");
    const proj = tmpDir("alexel-mcp-proj-");
    const ctx = { userData } as Ctx;
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [proj] }), "utf8");
    const [globalSrv] = await writeGlobalMcpServers(ctx, [
      { id: "shared", name: "Global", transport: "stdio", enabled: true, command: "node", env: { API_TOKEN: "global-secret-123" } },
    ]);
    const [projSrv] = await writeProjectMcpServers(proj, [
      { id: "shared", name: "Project", transport: "stdio", enabled: true, command: "node", env: { API_TOKEN: "proj-secret-456" } },
    ], ctx);
    const gKey = globalSrv.env?.API_TOKEN?.replace(/^secret:/, "") ?? "";
    const pKey = projSrv.env?.API_TOKEN?.replace(/^secret:/, "") ?? "";
    expect(gKey).not.toBe(pKey);
    expect(gKey).toContain(":global:");
    expect(pKey).toContain(":project:");
    expect(getSecret(ctx, gKey)).toBe("global-secret-123");
    expect(getSecret(ctx, pKey)).toBe("proj-secret-456");
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(proj, { recursive: true, force: true });
  });

  it("blocks prototype key traversal and prototype pollution via defaults, settings, and core in configurationApi", () => {
    const hc = {
      settings: { editor: { tabSize: 4 }, "editor.__proto__.fromSettings": "no" },
      core: { "editor.__proto__.fromCore": "no" },
      defaults: new Map<string, unknown>([["editor.__proto__.polluted", "yes"]]),
      events: newEvents(),
      rpc: { request: async () => null },
    } as unknown as HostCtx;
    const cfg = configurationApi(hc, null)();
    expect(cfg.has("constructor")).toBe(false);
    expect(cfg.has("toString")).toBe(false);
    expect(cfg.has("editor.toString")).toBe(false);
    expect(cfg.has("editor.__proto__.fromSettings")).toBe(false);
    expect(cfg.has("editor.__proto__.fromCore")).toBe(false);
    expect(cfg.get("constructor")).toBeUndefined();
    expect(cfg.get("editor.toString")).toBeUndefined();
    expect(cfg.get("editor.__proto__.fromSettings")).toBeUndefined();
    expect(cfg.get("editor.__proto__.fromCore")).toBeUndefined();
    expect(cfg.get("editor")).toEqual({ tabSize: 4 });
    expect(cfg.inspect("editor.__proto__.polluted")).toEqual({
      key: "editor.__proto__.polluted",
      defaultValue: undefined,
      globalValue: undefined,
      workspaceValue: undefined,
      workspaceFolderValue: undefined,
    });
    expect(cfg.inspect("editor.__proto__.fromSettings")).toEqual({
      key: "editor.__proto__.fromSettings",
      defaultValue: undefined,
      globalValue: undefined,
      workspaceValue: undefined,
      workspaceFolderValue: undefined,
    });
    expect(cfg.inspect("editor.__proto__.fromCore")).toEqual({
      key: "editor.__proto__.fromCore",
      defaultValue: undefined,
      globalValue: undefined,
      workspaceValue: undefined,
      workspaceFolderValue: undefined,
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("assigns collision-proof __alexel_sb_ names visible to util.getCallSites()", () => {
    const registered: string[] = [];
    function sampleWrapper() {
      const getCallSites = (util as { getCallSites?: (n: number) => { functionName?: string }[] }).getCallSites;
      return typeof getCallSites === "function" ? getCallSites(4)[0]?.functionName : sampleWrapper.name;
    }
    tagSandboxWrapper(sampleWrapper, "sampleWrapper", (name) => registered.push(name));
    expect(sampleWrapper.name).toBe("__alexel_sb_sampleWrapper");
    expect(registered).toEqual(["__alexel_sb_sampleWrapper"]);
    expect(sampleWrapper()).toBe("__alexel_sb_sampleWrapper");
  });

  it("preserves trailing callbacks when rewriting 3-arg and 4-arg execFile with ELECTRON_RUN_AS_NODE", () => {
    const calls: unknown[][] = [];
    const fakeChildProcess = {
      execFile: (...args: unknown[]) => {
        calls.push(args);
        return { pid: 999999 };
      },
    };
    const origElectron = (process.versions as Record<string, string | undefined>).electron;
    const origExecPath = process.execPath;
    const fakeExecPath = "/fake/Electron.app/Contents/MacOS/Electron";
    Object.defineProperty(process.versions, "electron", { value: "35.0.0", configurable: true });
    Object.defineProperty(process, "execPath", { value: fakeExecPath, configurable: true });
    try {
      const hc = {
        capabilities: new Map<string, Set<string>>([["pub.exec", new Set(["terminal"])]]),
        rpc: { request: async () => null },
      } as unknown as HostCtx;
      const ext = { id: "pub.exec", dir: "/tmp/pub.exec", manifest: { name: "exec", publisher: "pub", version: "1.0.0" } } as unknown as LoadedExt;
      const wrapped = wrapNodeModuleForExtension(hc, ext, "child_process", fakeChildProcess);
      const cb3 = () => "cb3";
      const cb4 = () => "cb4";
      wrapped.execFile(fakeExecPath, { env: { ELECTRON_RUN_AS_NODE: "1", KEEP: "yes" } }, cb3);
      wrapped.execFile(fakeExecPath, ["-v"], { env: { ELECTRON_RUN_AS_NODE: "1", KEEP: "yes" } }, cb4);
      expect(calls).toHaveLength(2);
      expect(calls[0][0]).not.toBe(fakeExecPath);
      expect(calls[0][2]).toBe(cb3);
      expect((calls[0][1] as { env: Record<string, string> }).env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect((calls[0][1] as { env: Record<string, string> }).env.KEEP).toBe("yes");
      expect(calls[1][0]).not.toBe(fakeExecPath);
      expect(calls[1][1]).toEqual(["-v"]);
      expect(calls[1][3]).toBe(cb4);
      expect((calls[1][2] as { env: Record<string, string> }).env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    } finally {
      Object.defineProperty(process, "execPath", { value: origExecPath, configurable: true });
      if (origElectron === undefined) {
        delete (process.versions as Record<string, string | undefined>).electron;
      } else {
        Object.defineProperty(process.versions, "electron", { value: origElectron, configurable: true });
      }
    }
  });

  it("parses meta CSP unsafe-eval strictly per HTML5/CSP3 ignoring raw-text, comments, attr prefixes, entities, and intersecting policies", () => {
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-eval';">`)).toBe(true);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src-elem 'nonce-abc' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src-elem 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-eval'; script-src 'self';">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<!-- <meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"> --><html></html>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<script>const x = '<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'">';</script>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<xmp><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></xmp>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<noscript><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></noscript>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<noembed><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></noembed>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<noframes><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></noframes>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<iframe><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></iframe>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<plaintext><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<template><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></template>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<body><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'"></body>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><link rel="stylesheet" title="<!--"><meta http-equiv="Content-Security-Policy" content="script-src 'self'"><!-- -->`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><link rel="stylesheet" title="<script>"><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<div></div><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<img alt="x"><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`x<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">&#32;<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe&dash;eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe&hyphen;eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'&tab;'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'&newline;'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'&COMMA; img-src https:">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src &APOS;unsafe-eval&APOS;">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'&Tab;'unsafe-eval'&NewLine;">`)).toBe(true);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"></! x="><meta http-equiv='Content-Security-Policy' content='script-src &#39;self&#39;'>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"></ x="><meta http-equiv='Content-Security-Policy' content='script-src &#39;self&#39;'>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"></1 x="><meta http-equiv='Content-Security-Policy' content='script-src &#39;self&#39;'>`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><script><!--<script></script><body>--></script><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="&nbsp;Content-Security-Policy" content="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; &nbsp;script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'&nbsp;">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="&#x0b;Content-Security-Policy" content="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="&#xfeff;Content-Security-Policy" content="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><template><svg><style/></svg></template><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><template><svg><script/></svg></template><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><template><math><style/></math></template><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><template><noscript></template><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`< <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<\t<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'un&#x17f;afe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'unſafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`</><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(true);
    expect(metaAllowsUnsafeEval(`</head><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`</body><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`</html><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`</br><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><!--><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><!---><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><script>1</script/foo><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><script>1</script attr="1"><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><meta data-x=a"><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><meta/http-equiv="Content-Security-Policy"/content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'none'&#59; img-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><meta http-equiv="Content&#x2d;Security&#x2d;Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval', script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta data-http-equiv="Content-Security-Policy" content="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" data-content="script-src 'unsafe-eval'" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta title="a>b" http-equiv="Content-Security-Policy" content='script-src "none"' data-x="script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta title="a>b" http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'">`)).toBe(true);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'; script-src-elem 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-eval'"><meta http-equiv="Content-Security-Policy" content="img-src https:">`)).toBe(true);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; my-script-src 'unsafe-eval'">`)).toBe(false);
    expect(metaAllowsUnsafeEval(`<meta http-equiv="Content-Security-Policy" content="img-src https:">`)).toBe(false);
  });
});
