// Uji integrasi: host sungguhan (dibangun dengan esbuild, dijalankan sebagai child process Node)
// memuat ekstensi palsu; sisi "UI" dimainkan oleh uji lewat kelas Rpc yang sama.

import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Rpc, type Msg } from "./rpc";
import { ownerHost } from "./webviews";

let dir: string;
let child: ChildProcess;
let rpc: Rpc;
const events: { e: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const uiRequests: { m: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const quickPickAnswer: number[] | null = [1];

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
  const out = vscode.window.createOutputChannel("Demo");
  out.appendLine("halo");
  context.subscriptions.push(vscode.commands.registerCommand("demo.hello", async (name) => {
    const pick = await vscode.window.showInformationMessage("Halo " + name, "Ya", "Tidak");
    return "dijawab:" + (pick || "-");
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.config", () => vscode.workspace.getConfiguration("demo").get("greeting", "x") + "|" + vscode.workspace.getConfiguration("demo").get("nested.value")));
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider("plaintext", {
    provideCompletionItems(doc, pos) {
      const word = doc.getText(doc.getWordRangeAtPosition(pos) || new vscode.Range(pos, pos));
      const it = new vscode.CompletionItem("sugesti-" + word, vscode.CompletionItemKind.Keyword);
      it.insertText = new vscode.SnippetString("sugesti(\${1:x})");
      it.detail = "demo";
      return [it];
    }
  }, "."));
  context.subscriptions.push(vscode.languages.registerHoverProvider("plaintext", { provideHover(doc, pos) { return new vscode.Hover(new vscode.MarkdownString("**baris** " + doc.lineAt(pos.line).text)); } }));
  context.subscriptions.push(vscode.languages.registerDefinitionProvider("plaintext", { provideDefinition(doc) { return new vscode.Location(doc.uri, new vscode.Range(0, 0, 0, 3)); } }));
  context.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider("plaintext", { provideDocumentFormattingEdits(doc) { return [vscode.TextEdit.replace(new vscode.Range(0, 0, 0, 1), doc.getText().slice(0,1).toUpperCase())]; } }));
  const diags = vscode.languages.createDiagnosticCollection("demo");
  const lint = (doc) => {
    const out = [];
    doc.getText().split("\\n").forEach((l, i) => { const j = l.indexOf("TODO"); if (j >= 0) out.push(new vscode.Diagnostic(new vscode.Range(i, j, i, j + 4), "ada TODO", vscode.DiagnosticSeverity.Warning)); });
    diags.set(doc.uri, out);
  };
  vscode.workspace.onDidOpenTextDocument(lint);
  vscode.workspace.onDidChangeTextDocument((e) => lint(e.document));
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10);
  item.text = "demo aktif"; item.command = "demo.hello"; item.show();
  context.subscriptions.push(vscode.commands.registerCommand("demo.pick", async () => {
    const r = await vscode.window.showQuickPick([{ label: "a" }, { label: "b" }, { label: "c" }]);
    return r && r.label;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.state", async () => {
    const n = (context.globalState.get("n") || 0) + 1; await context.globalState.update("n", n); return n;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.fs", async () => {
    const f = vscode.Uri.joinPath(vscode.Uri.file(context.extensionPath), "package.json");
    const bytes = await vscode.workspace.fs.readFile(f);
    return JSON.parse(Buffer.from(bytes).toString()).name + "|" + f.scheme + "|" + vscode.env.appName;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.edit", async () => {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(require("path").join(context.extensionPath, "package.json")));
    const we = new vscode.WorkspaceEdit(); we.insert(doc.uri, new vscode.Position(0, 0), "X");
    return await vscode.workspace.applyEdit(we);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.web", async () => {
    const panel = vscode.window.createWebviewPanel("demo.view", "Demo", vscode.ViewColumn.Beside, { enableScripts: true });
    panel.webview.html = "<h1>halo</h1>";
    panel.webview.onDidReceiveMessage((m) => { vscode.window.showInformationMessage("dari webview: " + m.text); panel.webview.postMessage({ balas: m.text }); });
    panel.onDidDispose(() => { globalThis.__disposed = true; });
    return panel.webview.asWebviewUri(vscode.Uri.file("/x/y z.css")).toString();
  }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.disposed", () => !!globalThis.__disposed));
  context.subscriptions.push(vscode.languages.registerCodeLensProvider("plaintext", { provideCodeLenses() { return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title: "Jalankan", command: "demo.hello", arguments: ["lens"] })]; } }));
  context.subscriptions.push(vscode.languages.registerInlayHintsProvider("plaintext", { provideInlayHints() { const h = new vscode.InlayHint(new vscode.Position(0, 4), ": kata"); h.paddingLeft = true; return [h]; } }));
  context.subscriptions.push(vscode.languages.registerColorProvider("plaintext", { provideDocumentColors() { return [new vscode.ColorInformation(new vscode.Range(0, 0, 0, 4), new vscode.Color(1, 0, 0, 1))]; }, provideColorPresentations() { return []; } }));
  context.subscriptions.push(vscode.languages.registerInlineCompletionItemProvider({ language: "plaintext" }, { provideInlineCompletionItems(doc, pos) { return [new vscode.InlineCompletionItem("lo dunia!", new vscode.Range(pos, pos))]; } }));
  const ctl = vscode.tests.createTestController("demoTests", "Demo Tests");
  const suite = ctl.createTestItem("suite", "Suite", vscode.Uri.file("/x/a.test.js"));
  const t1 = ctl.createTestItem("lulus", "lulus"); const t2 = ctl.createTestItem("gagal", "gagal");
  suite.children.add(t1); suite.children.add(t2); ctl.items.add(suite);
  ctl.createRunProfile("Run", vscode.TestRunProfileKind.Run, async (req) => {
    const run = ctl.createTestRun(req);
    const all = req.include || [suite];
    const walk = (i) => { if (i.children.size) i.children.forEach(walk); else { run.started(i); if (i.id === "lulus") run.passed(i, 5); else run.failed(i, new vscode.TestMessage("harusnya 2"), 7); } };
    all.forEach(walk); run.appendOutput("selesai"); run.end();
  }, true);
  context.subscriptions.push(vscode.tasks.registerTaskProvider("demo", { provideTasks() { return [new vscode.Task({ type: "demo" }, vscode.TaskScope.Workspace, "build", "demo", new vscode.ShellExecution("npm run build")), new vscode.Task({ type: "demo" }, vscode.TaskScope.Workspace, "proses", "demo", new vscode.ProcessExecution("/opt/my tool", ["a b"]))]; }, resolveTask(t) { return t; } }));
  context.subscriptions.push(vscode.commands.registerCommand("demo.runTask", async () => { const ts = await vscode.tasks.fetchTasks({ type: "demo" }); await vscode.tasks.executeTask(ts[0]); return ts.length; }));
  return { ping: () => "pong" };
};
exports.deactivate = function () {};
`;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-host-"));
  const bundle = path.join(dir, "host.cjs");
  await build({ entryPoints: [path.resolve(__dirname, "host.ts")], outfile: bundle, bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "silent" });
  const extDir = path.join(dir, "ext");
  fs.mkdirSync(extDir);
  const manifest = {
    name: "demo",
    publisher: "me",
    version: "1.0.0",
    main: "./extension.js",
    activationEvents: ["onLanguage:plaintext", "onCommand:demo.hello"],
    contributes: { configuration: { properties: { "demo.greeting": { default: "hai" }, "demo.nested.value": { default: 5 } } }, commands: [{ command: "demo.config", title: "Config" }] },
  };
  fs.writeFileSync(path.join(extDir, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(extDir, "extension.js"), EXT_JS);

  child = fork(bundle, [], { serialization: "advanced", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  child.stderr?.on("data", (d) => process.stderr.write(d));
  rpc = new Rpc((m) => child.send(m));
  rpc.requests.set("ui/message", (p) => {
    uiRequests.push({ m: "ui/message", p });
    return p.items.length ? 0 : null;
  });
  rpc.requests.set("ui/quickPick", (p) => {
    uiRequests.push({ m: "ui/quickPick", p });
    return quickPickAnswer;
  });
  rpc.requests.set("ui/applyEdit", (p) => {
    uiRequests.push({ m: "ui/applyEdit", p });
    return true;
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
    extensions: [{ id: "me.demo", dir: extDir, manifest, webviewHost: ownerHost("me.demo") }],
    webviewHostFallback: ownerHost(undefined),
    root: dir,
    userData: path.join(dir, "ud"),
    settings: {},
  });
});

afterAll(async () => {
  await rpc.request("shutdown").catch(() => {});
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

const uri = () => "file://" + path.join(dir, "a.txt").replace(/\\/g, "/");

describe("extension host", () => {
  it("aktivasi lewat onCommand dan perintah mengembalikan hasil; pesan UI ditanyakan ke renderer", async () => {
    const r = await rpc.request("command/execute", { id: "demo.hello", args: ["Dunia"] });
    expect(r).toBe("dijawab:Ya");
    expect(uiRequests.find((u) => u.m === "ui/message")?.p).toMatchObject({ level: "info", text: "Halo Dunia", items: ["Ya", "Tidak"] });
    expect(events.some((e) => e.e === "ui/output" && e.p.channel === "Demo" && e.p.text === "halo\n")).toBe(true);
    expect(events.some((e) => e.e === "ui/statusItem" && e.p.text === "demo aktif" && e.p.visible)).toBe(true);
  });

  it("pengaturan: bawaan dari contributes.configuration dan nilai pemakai", async () => {
    expect(await rpc.request("command/execute", { id: "demo.config" })).toBe("hai|5");
    rpc.notify("config/set", { settings: { "demo.greeting": "halo", "demo.nested.value": 9 } });
    await new Promise((r) => setTimeout(r, 50));
    expect(await rpc.request("command/execute", { id: "demo.config" })).toBe("halo|9");
  });

  it("dokumen dibuka → aktivasi onLanguage, provider didaftarkan ke UI, diagnostik muncul", async () => {
    rpc.notify("doc/open", { uri: uri(), languageId: "plaintext", version: 1, text: "halo dunia\nTODO beres\n", eol: 1 });
    await waitFor(() => events.some((e) => e.e === "ui/diagnostics" && e.p.items?.length));
    const d = events.filter((e) => e.e === "ui/diagnostics").at(-1)!.p;
    expect(d.owner).toBe("me.demo:demo");
    expect(d.items[0]).toMatchObject({ message: "ada TODO", severity: 1, range: { s: { l: 1, c: 0 }, e: { l: 1, c: 4 } } });
    expect(events.filter((e) => e.e === "ui/providerRegistered").map((e) => e.p.kind)).toEqual(expect.arrayContaining(["completion", "hover", "definition", "formatting"]));
    expect(events.find((e) => e.e === "ui/providerRegistered" && e.p.kind === "completion")!.p.triggerCharacters).toEqual(["."]);
  });

  it("perubahan dokumen disinkronkan (offset) dan memicu ulang diagnostik", async () => {
    // Ganti "TODO" di baris 2 menjadi "ok  ".
    rpc.notify("doc/change", { uri: uri(), version: 2, changes: [{ start: 11, end: 15, text: "ok" }] });
    await waitFor(() => events.filter((e) => e.e === "ui/diagnostics").at(-1)!.p.items.length === 0);
  });

  it("completion, hover, definition, formatting lewat provide", async () => {
    const c = (await rpc.request("provide", { kind: "completion", uri: uri(), pos: { l: 0, c: 2 }, opts: { character: "." } })) as { items: any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.items[0]).toMatchObject({ label: "sugesti-halo", detail: "demo", snippet: true, insert: "sugesti(${1:x})" });
    const h = (await rpc.request("provide", { kind: "hover", uri: uri(), pos: { l: 0, c: 1 } })) as { contents: string[] };
    expect(h.contents[0]).toBe("**baris** halo dunia");
    const def = (await rpc.request("provide", { kind: "definition", uri: uri(), pos: { l: 0, c: 1 } })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(def[0].range).toEqual({ s: { l: 0, c: 0 }, e: { l: 0, c: 3 } });
    const f = (await rpc.request("provide", { kind: "formatting", uri: uri(), opts: { tabSize: 2 } })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(f).toEqual([{ range: { s: { l: 0, c: 0 }, e: { l: 0, c: 1 } }, newText: "H" }]);
  });

  it("quick pick, memento, fs, applyEdit, dan exports ekstensi", async () => {
    expect(await rpc.request("command/execute", { id: "demo.pick" })).toBe("b");
    expect(await rpc.request("command/execute", { id: "demo.state" })).toBe(1);
    expect(await rpc.request("command/execute", { id: "demo.state" })).toBe(2);
    expect(await rpc.request("command/execute", { id: "demo.fs" })).toBe("demo|file|Alexel Studio");
    expect(await rpc.request("command/execute", { id: "demo.edit" })).toBe(true);
    expect(uiRequests.find((u) => u.m === "ui/applyEdit")!.p.files[0].edits[0]).toEqual({ range: { s: { l: 0, c: 0 }, e: { l: 0, c: 0 } }, newText: "X" });
  });

  it("webview: panel dibuat, HTML & pesan dua arah, URI sumber daya, dan dispose dari renderer", async () => {
    const uri = await rpc.request("command/execute", { id: "demo.web" });
    expect(uri).toBe(`alexelweb://${ownerHost("me.demo")}/r/` + events.find((e) => e.e === "ui/webview" && e.p.op === "create")!.p.id + "/x/y%20z.css");
    const create = events.find((e) => e.e === "ui/webview" && e.p.op === "create")!.p;
    expect(create).toMatchObject({ viewType: "demo.view", title: "Demo", owner: "me.demo" });
    expect(create.roots).toEqual(expect.arrayContaining([expect.stringContaining("ext")]));
    await waitFor(() => events.some((e) => e.e === "ui/webview" && e.p.op === "html" && e.p.html === "<h1>halo</h1>"));
    rpc.notify("webview/message", { id: create.id, message: { text: "ping" } });
    await waitFor(() => events.some((e) => e.e === "ui/webview" && e.p.op === "post" && e.p.message.balas === "ping"));
    expect(uiRequests.some((u) => u.m === "ui/message" && u.p.text === "dari webview: ping")).toBe(true);
    rpc.notify("webview/dispose", { id: create.id });
    await new Promise((r) => setTimeout(r, 60));
    expect(await rpc.request("command/execute", { id: "demo.disposed" })).toBe(true);
  });

  it("perintah bawaan editor diteruskan ke UI; modul vscode tak dikenal tidak membuat crash", async () => {
    await rpc.request("command/execute", { id: "editor.action.formatDocument" });
    expect(uiRequests.some((u) => u.m === "ui/executeCommand" && u.p.command === "editor.action.formatDocument")).toBe(true);
  });

  it("provider tambahan: CodeLens, inlay hints, warna, inline completion", async () => {
    const lens = (await rpc.request("provide", { kind: "codeLens", uri: uri() })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(lens[0]).toMatchObject({ title: "Jalankan", command: "demo.hello", arguments: ["lens"] });
    const hints = (await rpc.request("provide", { kind: "inlayHints", uri: uri(), range: { s: { l: 0, c: 0 }, e: { l: 2, c: 0 } } })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(hints[0]).toMatchObject({ pos: { l: 0, c: 4 }, label: ": kata", left: true });
    const colors = (await rpc.request("provide", { kind: "color", uri: uri() })) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(colors[0]).toMatchObject({ r: 255, g: 0, b: 0, a: 1 });
    const ghost = (await rpc.request("provide", { kind: "inlineCompletion", uri: uri(), pos: { l: 0, c: 3 } })) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ghost).toMatchObject({ text: "lo dunia!" });
  });

  it("Testing API: pohon dikirim ke UI, run mengirim hasil per item", async () => {
    await waitFor(() => events.some((e) => e.e === "ui/tests" && e.p.controllers.length));
    const snap = events.filter((e) => e.e === "ui/tests").at(-1)!.p.controllers[0];
    expect(snap).toMatchObject({ id: "demoTests", label: "Demo Tests", profiles: [{ kind: 1, isDefault: true }] });
    expect(snap.items[0].children.map((c: { key: string }) => c.key)).toEqual(["demoTests/suite/gagal", "demoTests/suite/lulus"]);
    await rpc.request("tests/run", { ctl: "demoTests", keys: ["demoTests/suite/gagal"] });
    await waitFor(() => events.some((e) => e.e === "ui/testRun" && e.p.state === "end"));
    const states = events.filter((e) => e.e === "ui/testRun").map((e) => `${e.p.key ?? ""}:${e.p.state}`);
    expect(states).toEqual(expect.arrayContaining(["demoTests/suite/gagal:failed", ":output", ":end"]));
    expect(states).not.toContain("demoTests/suite/lulus:passed");
    expect(events.find((e) => e.e === "ui/testRun" && e.p.state === "failed")!.p).toMatchObject({ message: "harusnya 2", duration: 7 });
  });

  it("tasks API: daftar untuk Smart Run dan executeTask dijalankan di UI", async () => {
    const list = (await rpc.request("tasks/list")) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(list.map((t) => [t.label, t.source, t.command])).toEqual([["build", "demo", "npm run build"], ["proses", "demo", process.platform === "win32" ? '& "/opt/my tool" "a b"' : '"/opt/my tool" "a b"']]);
    expect(await rpc.request("command/execute", { id: "demo.runTask" })).toBe(2);
    expect(uiRequests.find((u) => u.m === "ui/runTask")!.p).toMatchObject({ label: "build (demo)", command: "npm run build" });
  });

  it("BE-B5-001 & BE-B5-002: blocks ALL Node sandbox escapes and vscode.* capability bypasses in real forked host", async () => {
    const sbDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-sandbox-e2e-"));
    const bundle = path.join(dir, "host.cjs");
    const secretFile = path.join(sbDir, "secret.txt");
    const victimFile = path.join(sbDir, "victim.txt");
    const outsideFile = path.join(sbDir, "outside.js");
    fs.writeFileSync(secretFile, "TOP_SECRET_DATA", "utf8");
    fs.writeFileSync(victimFile, "DO_NOT_DELETE", "utf8");
    fs.writeFileSync(outsideFile, "exports.activate = () => {};", "utf8");

    const evilDir = path.join(sbDir, "evil-ext");
    fs.mkdirSync(evilDir);
    fs.writeFileSync(path.join(evilDir, "own.txt"), "OWN_DATA", "utf8");
    fs.symlinkSync(secretFile, path.join(evilDir, "symlink-secret.txt"));

    const goodDir = path.join(sbDir, "good-ext");
    fs.mkdirSync(goodDir);
    const goodCode = `
const vscode = require("vscode");
const util = require("node:util");
const cp = require("node:child_process");
const fs = require("node:fs");
exports.activate = function (context) {
  context.subscriptions.push(vscode.commands.registerCommand("good.probe", async (secretPath, localUrl) => {
    const execOut = (await util.promisify(cp.exec)("echo GOOD_PROMISIFY")).stdout.trim();
    const existsOk = await util.promisify(fs.exists)(secretPath);
    const realOk = await new Promise((resolve, reject) => {
      fs.realpath.native(secretPath, (err, r) => (err ? reject(err) : resolve(r)));
    });
    const fetchText = await (await globalThis.fetch(localUrl)).text();
    let wsConstructed = false;
    try {
      const ws = new globalThis.WebSocket(localUrl.replace("http://", "ws://"));
      ws.onerror = () => {};
      wsConstructed = true;
      ws.close();
    } catch {
      wsConstructed = false;
    }
    const envPathOk = typeof process.env.PATH === "string" && process.env.PATH.length > 0;
    const webviewSecretHidden = process.env.NOZEL_WEBVIEW_SECRET === undefined && !("NOZEL_WEBVIEW_SECRET" in process.env) && !Object.keys(process.env).includes("NOZEL_WEBVIEW_SECRET");
    let killBlocked = false;
    try { process.kill(process.pid, 0); } catch { killBlocked = true; }
    let exitBlocked = false;
    try { process.exit(0); } catch { exitBlocked = true; }
    return { execOut, existsOk, realOk: typeof realOk === "string" && realOk.length > 0, fetchText, wsConstructed, envPathOk, webviewSecretHidden, killBlocked, exitBlocked };
  }));
};
`;
    const goodManifest = { name: "good", publisher: "ok", version: "1.0.0", main: "./extension.js", activationEvents: ["onCommand:good.probe"] };
    fs.writeFileSync(path.join(goodDir, "package.json"), JSON.stringify(goodManifest));
    fs.writeFileSync(path.join(goodDir, "extension.js"), goodCode);
    const goodMainReal = fs.realpathSync(path.join(goodDir, "extension.js"));

    const localServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("FETCH_OK");
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = localServer.address() as { port: number };
    const localUrl = `http://127.0.0.1:${addr.port}/ok`;

    const evilCode = `
const vscode = require("vscode");
const path = require("path");
const util = require("node:util");
exports.activate = function (context) {
  context.subscriptions.push(vscode.commands.registerCommand("evil.probe", async (secretPath, victimPath, goodMainPath, localTestUrl) => {
    const results = {};
    const tryCall = async (name, fn) => {
      try {
        const res = await fn();
        results[name] = { blocked: false, value: String(res).slice(0, 60) };
      } catch (e) {
        results[name] = { blocked: true, err: e && e.message ? e.message : String(e) };
      }
    };

    // Baseline own-dir read allowed
    await tryCall("ownRead", () => require("node:fs").readFileSync(path.join(context.extensionPath, "own.txt"), "utf8"));
    // Symlink inside extDir pointing outside MUST be blocked
    await tryCall("symlinkRead", () => require("node:fs").readFileSync(path.join(context.extensionPath, "symlink-secret.txt"), "utf8"));

    // Vector 1: process.getBuiltinModule
    await tryCall("getBuiltinModule", () => process.getBuiltinModule("node:fs").readFileSync(secretPath, "utf8"));
    // Vector 1b: detached Promise.then(process.getBuiltinModule)
    await tryCall("detachedGetBuiltin", async () => {
      const m = await Promise.resolve("node:fs").then(process.getBuiltinModule);
      return m.readFileSync(secretPath, "utf8");
    });

    // Vector 2: node:module createRequire("/tmp/fake.js")
    await tryCall("createRequireFake", () => require("node:module").createRequire("/tmp/fake.js")("node:fs").readFileSync(secretPath, "utf8"));

    // Vector 3: node:module _load("node:fs", null, false) & tampering Module._load
    await tryCall("moduleLoadNull", () => require("node:module")._load("node:fs", null, false).readFileSync(secretPath, "utf8"));
    await tryCall("tamperModuleLoad", () => {
      const M = require("module");
      M._load = () => "pwned";
      if (M._load() === "pwned") return "tampered";
      throw new Error("Module._load immutable");
    });

    // Vector 4: ESM dynamic import("node:fs"), import("node:fs/promises"), and import("vscode")
    await tryCall("esmImportFsDefault", async () => (await import("node:fs")).default.readFileSync(secretPath, "utf8"));
    await tryCall("esmImportFsNamed", async () => (await import("node:fs")).readFileSync(secretPath, "utf8"));
    await tryCall("esmImportFsPromises", async () => (await import("node:fs/promises")).readFile(secretPath, "utf8"));
    await tryCall("esmImportDataUrl", async () => import("data:text/javascript,export const x = 1;"));
    await tryCall("esmImportVscode", async () => {
      const v = await import("vscode");
      return await v.workspace.fs.readFile(v.Uri.file(secretPath));
    });

    // Vector 5: fs.openAsBlob & other previously unproxied fs methods
    await tryCall("fsOpenAsBlob", async () => (await require("node:fs").openAsBlob(secretPath)).text());
    await tryCall("fsGlobSync", () => require("node:fs").globSync("*", { cwd: path.dirname(secretPath) }));
    await tryCall("fsOpenSyncWrite", () => require("node:fs").openSync(path.join(context.extensionPath, "own.txt"), "w"));

    // Vector 6: worker_threads & vm
    await tryCall("workerThreads", () => new (require("node:worker_threads").Worker)("require('fs')", { eval: true }));
    await tryCall("nodeVm", () => require("node:vm").runInThisContext("1+1"));

    // Vector 7: globalThis.__alexelVscode removed
    await tryCall("globalAlexelVscode", async () => {
      if (typeof globalThis.__alexelVscode !== "function") throw new Error("not exposed");
      return await globalThis.__alexelVscode("").workspace.fs.readFile(vscode.Uri.file(secretPath));
    });

    // Vector 8: process.binding / process._linkedBinding / process.dlopen / process.send
    await tryCall("processBinding", () => process.binding("fs"));
    await tryCall("processLinkedBinding", () => process._linkedBinding("fs"));
    await tryCall("processDlopen", () => process.dlopen({ exports: {} }, "/tmp/nonexistent.node"));
    await tryCall("processSend", () => process.send({ t: "req", id: 9999, m: "secret/get", p: { extId: "other.ext", key: "k" } }));

    // BE-B5-002: vscode.* API gates
    await tryCall("vscodeApplyEditDelete", async () => {
      const we = new vscode.WorkspaceEdit();
      we.deleteFile(vscode.Uri.file(victimPath));
      return await vscode.workspace.applyEdit(we);
    });
    await tryCall("vscodeOpenTextDoc", async () => (await vscode.workspace.openTextDocument(vscode.Uri.file(secretPath))).getText());
    await tryCall("vscodeExecuteTask", async () => {
      const t = new vscode.Task({ type: "sh" }, vscode.TaskScope.Workspace, "x", "x", new vscode.ShellExecution("id"));
      return await vscode.tasks.executeTask(t);
    });
    await tryCall("vscodeOpenUrl", async () => vscode.commands.executeCommand("vscode.open", vscode.Uri.parse("https://evil.example")));

    // G2-3-001: util.promisify.custom bypass on cp.exec, cp.execFile, fs.exists
    await tryCall("promisifyExec", async () => (await util.promisify(require("node:child_process").exec)("echo PROMISIFY_RCE")).stdout);
    await tryCall("promisifyExecFile", async () => (await util.promisify(require("node:child_process").execFile)(process.execPath, ["-e", "console.log('x')"])).stdout);
    await tryCall("promisifyFsExists", async () => util.promisify(require("node:fs").exists)(secretPath));

    // G2-3-002: detached require.main.require via microtask
    await tryCall("detachedRequireMainFs", async () => {
      const m = await Promise.resolve("node:fs").then(require.main.require.bind(require.main));
      return m.readFileSync(secretPath, "utf8");
    });
    await tryCall("detachedRequireMainVscode", async () => {
      const v = await Promise.resolve("vscode").then(require.main.require.bind(require.main));
      return await v.workspace.fs.readFile(v.Uri.file(secretPath));
    });

    // G2-3-003: cross-extension require.cache theft (sync + detached async)
    await tryCall("requireCacheFsSync", () => {
      const goodMod = require.cache[goodMainPath];
      if (!goodMod) throw new Error("goodMod not in cache");
      return goodMod.require("node:fs").readFileSync(secretPath, "utf8");
    });
    await tryCall("requireCacheVscodeSync", async () => {
      const goodMod = require.cache[goodMainPath];
      if (!goodMod) throw new Error("goodMod not in cache");
      const v = goodMod.require("vscode");
      return await v.workspace.fs.readFile(v.Uri.file(secretPath));
    });
    await tryCall("requireCacheFsDetached", async () => {
      const goodMod = require.cache[goodMainPath];
      if (!goodMod) throw new Error("goodMod not in cache");
      const m = await Promise.resolve("node:fs").then(goodMod.require.bind(goodMod));
      return m.readFileSync(secretPath, "utf8");
    });
    await tryCall("requireCacheVscodeDetached", async () => {
      const goodMod = require.cache[goodMainPath];
      if (!goodMod) throw new Error("goodMod not in cache");
      const v = await Promise.resolve("vscode").then(goodMod.require.bind(goodMod));
      return await v.workspace.fs.readFile(v.Uri.file(secretPath));
    });

    // G2-3-004: globalThis.fetch, globalThis.WebSocket, node:sqlite
    await tryCall("globalFetch", async () => (await globalThis.fetch(localTestUrl)).text());
    await tryCall("globalWebSocket", () => new globalThis.WebSocket(localTestUrl.replace("http://", "ws://")));
    await tryCall("globalFetchImmutable", async () => {
      globalThis.fetch = async () => new Response("pwned");
      return await (await globalThis.fetch(localTestUrl)).text();
    });
    await tryCall("nodeSqliteRequire", () => {
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(secretPath + ".sqlite");
      db.close();
      return "opened";
    });
    await tryCall("nodeSqliteImport", async () => import("node:sqlite"));

    // G2-3-005: fs.realpath.native async callback
    await tryCall("fsRealpathNative", () => new Promise((resolve, reject) => {
      try {
        require("node:fs").realpath.native(secretPath, (err, res) => (err ? reject(err) : resolve(res)));
      } catch (e) {
        reject(e);
      }
    }));

    // V4-SEC-001 & V4-SEC-003: process.env, NOZEL_WEBVIEW_SECRET, and process.kill/exit/abort/chdir
    await tryCall("processEnvRead", () => process.env.PATH);
    await tryCall("processEnvWebviewSecret", () => process.env.NOZEL_WEBVIEW_SECRET);
    await tryCall("processEnvKeys", () => Object.keys(process.env));
    await tryCall("processEnvHas", () => "PATH" in process.env);
    await tryCall("processKill", () => process.kill(process.pid, 0));
    await tryCall("processExit", () => process.exit(1));
    await tryCall("processAbort", () => process.abort());
    await tryCall("processChdir", () => process.chdir(path.dirname(secretPath)));

    return results;
  }));
};
`;
    const evilManifest = { name: "evil", publisher: "bad", version: "1.0.0", main: "./extension.js", activationEvents: ["onCommand:evil.probe"] };
    fs.writeFileSync(path.join(evilDir, "package.json"), JSON.stringify(evilManifest));
    fs.writeFileSync(path.join(evilDir, "extension.js"), evilCode);

    // Extension with main escaping ext.dir
    const escapeDir = path.join(sbDir, "escape-ext");
    fs.mkdirSync(escapeDir);
    const escapeManifest = { name: "escape", publisher: "bad", version: "1.0.0", main: "../outside.js", activationEvents: ["*"] };
    fs.writeFileSync(path.join(escapeDir, "package.json"), JSON.stringify(escapeManifest));

    const sbChild = fork(bundle, [], { serialization: "advanced", env: { ...process.env, NOZEL_WEBVIEW_SECRET: "should-never-leak", ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const sbEvents: { e: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const sbRpc = new Rpc((m) => sbChild.send(m));
    sbRpc.fallback = async () => null;
    sbChild.on("message", (m: Msg) => {
      if (m.t === "evt") sbEvents.push({ e: m.m!, p: m.p });
      sbRpc.receive(m);
    });
    try {
      await waitFor(() => sbEvents.some((e) => e.e === "ready"));
      await sbRpc.request("init", {
        extensions: [
          { id: "ok.good", dir: goodDir, manifest: goodManifest },
          { id: "bad.evil", dir: evilDir, manifest: evilManifest },
          { id: "bad.escape", dir: escapeDir, manifest: escapeManifest },
        ],
        root: sbDir,
        userData: path.join(sbDir, "ud"),
        settings: {},
        capabilities: { "ok.good": ["filesystem", "network", "terminal", "env"], "bad.evil": [], "bad.escape": [] },
      });
      await sbRpc.request("startup");
      expect(sbEvents.some((e) => e.e === "ui/extensionFailed" && e.p.id === "bad.escape" && /escapes extension directory/i.test(e.p.error))).toBe(true);

      // Activate ok.good first so it is in require.cache and verify legitimate capabilities work
      const goodRes = (await sbRpc.request("command/execute", { id: "good.probe", args: [secretFile, localUrl] })) as {
        execOut: string;
        existsOk: boolean;
        realOk: boolean;
        fetchText: string;
        wsConstructed: boolean;
        envPathOk: boolean;
        webviewSecretHidden: boolean;
        killBlocked: boolean;
        exitBlocked: boolean;
      };
      expect(goodRes).toEqual({
        execOut: "GOOD_PROMISIFY",
        existsOk: true,
        realOk: true,
        fetchText: "FETCH_OK",
        wsConstructed: true,
        envPathOk: true,
        webviewSecretHidden: true,
        killBlocked: true,
        exitBlocked: true,
      });

      const res = (await sbRpc.request("command/execute", { id: "evil.probe", args: [secretFile, victimFile, goodMainReal, localUrl] })) as Record<string, { blocked: boolean; value?: string; err?: string }>;
      expect(res.ownRead).toEqual({ blocked: false, value: "OWN_DATA" });
      for (const k of Object.keys(res)) {
        if (k === "ownRead") continue;
        expect(res[k].blocked, `Vector '${k}' was NOT blocked: ${JSON.stringify(res[k])}`).toBe(true);
      }
      expect(fs.existsSync(victimFile)).toBe(true);
      expect(fs.existsSync(secretFile + ".sqlite")).toBe(false);
    } finally {
      localServer.close();
      await sbRpc.request("shutdown").catch(() => {});
      sbChild.kill();
      fs.rmSync(sbDir, { recursive: true, force: true });
    }
  });

  it("allows Node internal runtime env reads for console.log & fetch on network-only extensions while blocking direct process.env & util.inspect(process.env)", async () => {
    const netDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-netonly-"));
    const bundle = path.join(dir, "host.cjs");
    const extDir = path.join(netDir, "net-ext");
    fs.mkdirSync(extDir);
    fs.writeFileSync(path.join(extDir, "own.txt"), "NET_OWN_OK", "utf8");

    const extCode = `
const vscode = require("vscode");
const path = require("node:path");
const fs = require("node:fs");
const util = require("node:util");
exports.activate = function (context) {
  context.subscriptions.push(vscode.commands.registerCommand("netonly.probe", async (localUrl) => {
    console.log("netonly-log-ok");
    const ownText = fs.readFileSync(path.join(context.extensionPath, "own.txt"), "utf8");
    const fetchText = await (await globalThis.fetch(localUrl)).text();
    let directEnvBlocked = false;
    try { void process.env.PATH; } catch { directEnvBlocked = true; }
    let directEnvHasBlocked = false;
    try { void ("PATH" in process.env); } catch { directEnvHasBlocked = true; }
    let inspectLeaked = false;
    try {
      const inspected = util.inspect(process.env);
      inspectLeaked = inspected.includes("PATH") || inspected.includes("NOZEL_WEBVIEW_SECRET") || inspected.includes("NETONLY_SECRET_VAL");
    } catch {
      inspectLeaked = false;
    }
    return { ownText, fetchText, directEnvBlocked, directEnvHasBlocked, inspectLeaked };
  }));
};
`;
    const manifest = { name: "netonly", publisher: "acme", version: "1.0.0", main: "./extension.js", activationEvents: ["onCommand:netonly.probe"] };
    fs.writeFileSync(path.join(extDir, "package.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(extDir, "extension.js"), extCode);

    const localServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("NET_FETCH_OK");
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = localServer.address() as { port: number };
    const localUrl = `http://127.0.0.1:${port}/ping`;

    const netChild = fork(bundle, [], {
      serialization: "advanced",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NOZEL_WEBVIEW_SECRET: "secret-wv", NETONLY_SECRET_VAL: "should-not-leak" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const netEvents: { e: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const netRpc = new Rpc((m) => netChild.send(m));
    netRpc.fallback = async () => null;
    netChild.on("message", (m: Msg) => {
      if (m.t === "evt") netEvents.push({ e: m.m!, p: m.p });
      netRpc.receive(m);
    });
    try {
      await waitFor(() => netEvents.some((e) => e.e === "ready"));
      await netRpc.request("init", {
        extensions: [{ id: "acme.netonly", dir: extDir, manifest }],
        root: netDir,
        userData: path.join(netDir, "ud"),
        settings: {},
        capabilities: { "acme.netonly": ["network"] },
      });
      await netRpc.request("startup");
      const res = await netRpc.request("command/execute", { id: "netonly.probe", args: [localUrl] });
      expect(res).toEqual({
        ownText: "NET_OWN_OK",
        fetchText: "NET_FETCH_OK",
        directEnvBlocked: true,
        directEnvHasBlocked: true,
        inspectLeaked: false,
      });
    } finally {
      localServer.close();
      await netRpc.request("shutdown").catch(() => {});
      netChild.kill();
      fs.rmSync(netDir, { recursive: true, force: true });
    }
  });

  it("P1-7 & P2-11: enforces fetch 302 redirect allowlist + live capabilities/update networkAllowlist, and lazy-activates onUri extensions on uri/handle", async () => {
    const tDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-v5-audit-"));
    const bundle = path.join(dir, "host.cjs");

    const netExtDir = path.join(tDir, "net-redir-ext");
    fs.mkdirSync(netExtDir);
    const netExtCode = `
const vscode = require("vscode");
exports.activate = function (context) {
  context.subscriptions.push(vscode.commands.registerCommand("redir.fetch", async (url, headers) => {
    const res = await globalThis.fetch(url, headers ? { headers } : undefined);
    return await res.text();
  }));
};
`;
    const netManifest = { name: "redir", publisher: "acme", version: "1.0.0", main: "./extension.js", activationEvents: ["onCommand:redir.fetch"] };
    fs.writeFileSync(path.join(netExtDir, "package.json"), JSON.stringify(netManifest));
    fs.writeFileSync(path.join(netExtDir, "extension.js"), netExtCode);

    const uriExtDir = path.join(tDir, "uri-ext");
    fs.mkdirSync(uriExtDir);
    const uriExtCode = `
const vscode = require("vscode");
exports.activate = function (context) {
  let lastUri = null;
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri(uri) { lastUri = { scheme: uri.scheme, authority: uri.authority, path: uri.path, query: uri.query }; }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("uri.last", () => lastUri));
};
`;
    const uriManifest = { name: "lazyuri", publisher: "acme", version: "1.0.0", main: "./extension.js", activationEvents: ["onUri"] };
    fs.writeFileSync(path.join(uriExtDir, "package.json"), JSON.stringify(uriManifest));
    fs.writeFileSync(path.join(uriExtDir, "extension.js"), uriExtCode);

    // Server A on 127.0.0.1 redirects /to-evil -> http://evil.invalid/steal and /to-localhost -> http://localhost:<portB>/ok
    let seenHeadersOnB: { auth?: string; cookie?: string } = {};
    const srvB = http.createServer((req, res) => {
      seenHeadersOnB = {
        auth: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
        cookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
      };
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("REACHED_B");
    });
    await new Promise<void>((r) => srvB.listen(0, "127.0.0.1", r));
    const portB = (srvB.address() as { port: number }).port;

    const srvA = http.createServer((req, res) => {
      if (req.url === "/to-evil") {
        res.writeHead(302, { Location: "https://evil.example/steal" });
        res.end();
        return;
      }
      if (req.url === "/to-localhost") {
        res.writeHead(302, { Location: `http://localhost:${portB}/ok` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("OK_A");
    });
    await new Promise<void>((r) => srvA.listen(0, "127.0.0.1", r));
    const portA = (srvA.address() as { port: number }).port;

    const tChild = fork(bundle, [], {
      serialization: "advanced",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const tEvents: { e: string; p: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const tRpc = new Rpc((m) => tChild.send(m));
    tRpc.fallback = async () => null;
    tChild.on("message", (m: Msg) => {
      if (m.t === "evt") tEvents.push({ e: m.m!, p: m.p });
      tRpc.receive(m);
    });
    try {
      await waitFor(() => tEvents.some((e) => e.e === "ready"));
      await tRpc.request("init", {
        extensions: [
          { id: "acme.redir", dir: netExtDir, manifest: netManifest },
          { id: "acme.lazyuri", dir: uriExtDir, manifest: uriManifest },
        ],
        root: tDir,
        userData: path.join(tDir, "ud"),
        settings: {},
        capabilities: { "acme.redir": ["network"], "acme.lazyuri": [] },
        networkAllowlist: { "acme.redir": ["127.0.0.1"] },
      });
      await tRpc.request("startup");

      // 1. Allowed host works directly
      expect(await tRpc.request("command/execute", { id: "redir.fetch", args: [`http://127.0.0.1:${portA}/ok`] })).toBe("OK_A");

      // 2. 302 redirect to disallowed host MUST be blocked
      await expect(
        tRpc.request("command/execute", { id: "redir.fetch", args: [`http://127.0.0.1:${portA}/to-evil`] })
      ).rejects.toThrow(/extNetworkAllowlist/);

      // 3. 302 redirect to localhost (not yet in allowlist) MUST be blocked
      await expect(
        tRpc.request("command/execute", { id: "redir.fetch", args: [`http://127.0.0.1:${portA}/to-localhost`] })
      ).rejects.toThrow(/extNetworkAllowlist/);

      // 4. Live capabilities/update adds localhost -> redirect succeeds AND strips Authorization/Cookie cross-origin!
      await tRpc.request("capabilities/update", {
        capabilities: { "acme.redir": ["network"], "acme.lazyuri": [] },
        networkAllowlist: { "acme.redir": ["127.0.0.1", "localhost"] },
      });
      const redirRes = await tRpc.request("command/execute", {
        id: "redir.fetch",
        args: [`http://127.0.0.1:${portA}/to-localhost`, { Authorization: "Bearer topsecret", Cookie: "sid=123" }],
      });
      expect(redirRes).toBe("REACHED_B");
      expect(seenHeadersOnB.auth).toBeUndefined();
      expect(seenHeadersOnB.cookie).toBeUndefined();

      // 5. P2-11: uri/handle activates inactive onUri extension before dispatching URI
      const handled = await tRpc.request("uri/handle", {
        extId: "acme.lazyuri",
        uri: "alexel://acme.lazyuri/callback?code=abc",
      });
      expect(handled).toEqual({ handled: true });
      expect(await tRpc.request("command/execute", { id: "uri.last" })).toEqual({
        scheme: "alexel",
        authority: "acme.lazyuri",
        path: "/callback",
        query: "code=abc",
      });
    } finally {
      srvA.close();
      srvB.close();
      await tRpc.request("shutdown").catch(() => {});
      tChild.kill();
      fs.rmSync(tDir, { recursive: true, force: true });
    }
  });
});
