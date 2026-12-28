// Objek `vscode` per ekstensi: menggabungkan namespace + kelas. Yang belum ada tidak membuat ekstensi
// crash saat aktivasi: dicatat sekali ke Output, lalu mengembalikan fungsi kosong.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { languagesApi } from "./api-languages";
import { authenticationApi, chatApi, commentsApi, createEnvVariableCollection, debugApi, lmApi, notebooksApi, scmApi } from "./api-parity";
import { windowApi } from "./api-window";
import { workspaceApi } from "./api-workspace";
import { requireCapability, type HostCtx, type LoadedExt } from "./context";
import { Memento } from "./memento";
import { createTestController } from "./tests";
import { tasksApi } from "./tasks";
import { THEME_DEFAULTS_ID, themeDefaults } from "./themeDefaults";
import * as T from "./types";
import { Uri } from "./uri";

export const VSCODE_VERSION = "1.106.0";

function commandsApi(hc: HostCtx, ext: LoadedExt | null) {
  const set = (id: string, fn: (...a: unknown[]) => unknown, thisArg?: unknown, editor = false) => {
    if (hc.commands.has(id)) throw new Error(`command '${id}' already exists`);
    hc.commands.set(id, { fn, thisArg, ext, editor });
    hc.rpc.notify("ui/commandRegistered", { id, owner: ext?.id });
    return new T.Disposable(() => {
      if (hc.commands.get(id)?.fn === fn) hc.commands.delete(id);
    });
  };
  return {
    registerCommand: (id: string, fn: (...a: unknown[]) => unknown, thisArg?: unknown) => set(id, fn, thisArg),
    registerTextEditorCommand: (id: string, fn: (...a: unknown[]) => unknown, thisArg?: unknown) => set(id, fn, thisArg, true),
    async executeCommand<R = unknown>(id: string, ...args: unknown[]): Promise<R> {
      return runCommand(hc, id, args, ext) as Promise<R>;
    },
    async getCommands(filterInternal?: boolean) {
      const builtins = [
        "vscode.open",
        "vscode.openWith",
        "vscode.diff",
        "setContext",
        "vscode.executeDocumentSymbolProvider",
        "vscode.executeDefinitionProvider",
        "vscode.executeReferenceProvider",
        "vscode.executeHoverProvider",
        "vscode.executeCompletionItemProvider",
        "vscode.executeCodeActionProvider",
        "vscode.executeFormatDocumentProvider",
      ];
      const own = [...new Set([...hc.commands.keys(), ...builtins])];
      return filterInternal ? own.filter((c) => !c.startsWith("_")) : own;
    },
  };
}

/** Jalankan perintah: milik ekstensi (aktifkan dulu bila perlu) atau bawaan editor (diteruskan ke UI). */
export async function runCommand(hc: HostCtx, id: string, args: unknown[], callerExt: LoadedExt | null = null): Promise<unknown> {
  if (id === "vscode.open" || id === "vscode.openWith") {
    const first = args[0];
    const rawTarget =
      first instanceof Uri
        ? first.toString()
        : first && typeof first === "object" && "$uri" in (first as Record<string, unknown>)
          ? String((first as { $uri: unknown }).$uri ?? "")
          : typeof first === "string"
            ? first
            : "";
    if (/^(https?:|mailto:)/i.test(rawTarget)) {
      requireCapability(hc, callerExt, "network");
    } else if (rawTarget && !/^untitled:/i.test(rawTarget)) {
      requireCapability(hc, callerExt, "filesystem");
    }
  } else if (id === "vscode.openFolder") {
    requireCapability(hc, callerExt, "filesystem");
  }
  if (!hc.commands.has(id)) await hc.activateByEvent(`onCommand:${id}`);
  const c = hc.commands.get(id);
  if (c) {
    if (c.editor) {
      const win = buildApi(hc, null).window as { activeTextEditor?: { edit(cb: (b: unknown) => void): Promise<boolean> } };
      const ed = win.activeTextEditor;
      if (!ed) return undefined; // seperti VS Code: tanpa editor aktif, perintah editor tidak berjalan
      let result: unknown;
      // Pembangun edit sungguhan (replace/insert/delete) diterapkan setelah fungsi ekstensi selesai.
      await ed.edit((b) => {
        result = c.fn.call(c.thisArg, ed, b, ...args);
      });
      return result;
    }
    return c.fn.apply(c.thisArg, args);
  }
  // VS Code mendaftarkan `<idTampilan>.focus` untuk setiap tampilan: buka sidebar tampilan ekstensi.
  if (id.endsWith(".focus") && (hc.treeProviders.has(id.slice(0, -6)) || [...hc.extensions.values()].some((e) => JSON.stringify(e.manifest.contributes?.views ?? {}).includes(`"${id.slice(0, -6)}"`)))) {
    hc.rpc.notify("ui/revealView", { viewId: id.slice(0, -6) });
    return undefined;
  }
  if (id === "vscode.openWith") {
    const editor = hc.customEditors.get(String(args[1]));
    if (editor) {
      const uri = Uri.revive(args[0]);
      const opts = (args[2] ?? {}) as { viewColumn?: number };
      const doc = editor.provider.openCustomDocument ? await editor.provider.openCustomDocument(uri, { backupId: undefined }, T.CancellationToken.None) : { uri, dispose() {} };
      const panel = editor.make(uri.path.split("/").pop() || String(args[1]), opts.viewColumn ?? T.ViewColumn.Active);
      if (editor.provider.resolveCustomEditor) await editor.provider.resolveCustomEditor(doc, panel, T.CancellationToken.None);
      else if (editor.provider.resolveCustomTextEditor) await editor.provider.resolveCustomTextEditor(await (buildApi(hc, editor.ext).workspace as { openTextDocument(u: Uri): Promise<unknown> }).openTextDocument(uri), panel, T.CancellationToken.None);
      return undefined;
    }
  }
  if (id === "vscode.diff") {
    const reviveUri = (raw: unknown): Uri | null => {
      if (raw instanceof Uri) return raw;
      if (typeof raw === "string") return Uri.parse(raw);
      if (raw && typeof raw === "object") {
        const o = raw as { scheme?: string; path?: string; $uri?: string };
        if (typeof o.$uri === "string") return Uri.parse(o.$uri);
        if (typeof o.scheme === "string" || typeof o.path === "string") return Uri.revive(raw);
      }
      return null;
    };
    const left = reviveUri(args[0]);
    const right = reviveUri(args[1]);
    if (!left || !right) return undefined;
    const title = typeof args[2] === "string" ? args[2] : undefined;
    const readSide = async (u: Uri): Promise<string> => {
      const doc = hc.docs.get(u.toString());
      if (doc) return doc.getText();
      const cp = hc.docContentProviders?.get(u.scheme);
      if (cp?.provider?.provideTextDocumentContent) {
        const provided = await cp.provider.provideTextDocumentContent(u, T.CancellationToken.None);
        return typeof provided === "string" ? provided : "";
      }
      const fp = u.scheme !== "file" ? hc.fsProviders?.get(u.scheme) : undefined;
      if (fp?.provider?.readFile) {
        const bytes = (await fp.provider.readFile(u)) as Uint8Array;
        return Buffer.from(bytes).toString("utf8");
      }
      if (u.scheme === "file") {
        requireCapability(hc, callerExt, "filesystem");
        return fs.existsSync(u.fsPath) ? fs.readFileSync(u.fsPath, "utf8") : "";
      }
      return "";
    };
    const labelOf = (u: Uri): string => path.basename(u.path || u.fsPath || u.toString()) || u.toString();
    const [leftText, rightText] = await Promise.all([readSide(left), readSide(right)]);
    return hc.rpc.request("ui/executeCommand", {
      command: "vscode.diff",
      args: [
        { $uri: left.toString(), fsPath: left.fsPath, text: leftText, label: labelOf(left) },
        { $uri: right.toString(), fsPath: right.fsPath, text: rightText, label: labelOf(right) },
        title,
      ],
    });
  }
  if (id === "setContext") {
    hc.rpc.notify("ui/setContext", { key: args[0], value: args[1] });
    return undefined;
  }
  const BUILTIN_PROVIDER_CMDS: Record<string, string> = {
    "vscode.executeDocumentSymbolProvider": "symbols",
    "vscode.executeDefinitionProvider": "definition",
    "vscode.executeReferenceProvider": "references",
    "vscode.executeHoverProvider": "hover",
    "vscode.executeCompletionItemProvider": "completions",
    "vscode.executeCodeActionProvider": "codeActions",
    "vscode.executeFormatDocumentProvider": "format",
  };
  if (id in BUILTIN_PROVIDER_CMDS) {
    const rawUri = args[0] instanceof Uri ? args[0].toString() : typeof args[0] === "string" ? args[0] : (args[0] as { $uri?: string } | undefined)?.$uri;
    if (!rawUri) return [];
    const pos = args[1] && typeof args[1] === "object" && "line" in (args[1] as object) ? { l: (args[1] as { line: number }).line, c: (args[1] as { character: number }).character } : undefined;
    const range = args[1] && typeof args[1] === "object" && "start" in (args[1] as object) ? { s: { l: (args[1] as { start: { line: number; character: number } }).start.line, c: (args[1] as { start: { line: number; character: number } }).start.character }, e: { l: (args[1] as { end: { line: number; character: number } }).end.line, c: (args[1] as { end: { line: number; character: number } }).end.character } } : undefined;
    return hc.rpc.request("ui/executeCommand", { command: id, args: [{ $uri: rawUri }, pos, range].filter((x) => x !== undefined) }).catch(() => []);
  }
  return hc.rpc.request("ui/executeCommand", { command: id, args: args.map((a) => (a instanceof Uri ? { $uri: a.toString() } : a)) });
}

/**
 * Beberapa ekstensi (Todo Tree, pencarian) mencari ripgrep di `appRoot/node_modules/@vscode/ripgrep/bin/rg`.
 * Alexel Studio membundel ripgrep (ALEXEL_RIPGREP); bila tidak ada, dipakai `rg` di PATH. Tautan dibuat di folder palsu ini.
 */
export function appRoot(hc: Pick<HostCtx, "userData">): string {
  const root = path.join(hc.userData, "exthost", "app");
  try {
    const found = process.env.ALEXEL_RIPGREP || findInPath(process.platform === "win32" ? "rg.exe" : "rg");
    if (found) {
      for (const base of ["node_modules", "node_modules.asar.unpacked"]) {
        const dir = path.join(root, base, "@vscode", "ripgrep", "bin");
        const link = path.join(dir, path.basename(found));
        fs.mkdirSync(dir, { recursive: true });
        try {
          fs.rmSync(link, { force: true });
          fs.symlinkSync(found, link);
        } catch {
          fs.copyFileSync(found, link);
        }
      }
    }
  } catch {
    /* tanpa ripgrep */
  }
  // node-pty bawaan aplikasi (modul native untuk Electron ini), seperti VS Code yang menyediakannya di
  // appRoot/node_modules; dipakai ekstensi yang membuat terminal sendiri (mis. Gemini Code Assist).
  const pty = process.env.ALEXEL_NODE_PTY;
  if (pty) {
    for (const base of ["node_modules", "node_modules.asar.unpacked"]) {
      const link = path.join(root, base, "node-pty");
      try {
        fs.mkdirSync(path.dirname(link), { recursive: true });
        if (fs.realpathSync.native(link) === fs.realpathSync.native(pty)) continue;
      } catch {
        /* belum ada */
      }
      try {
        fs.rmSync(link, { recursive: true, force: true });
        fs.symlinkSync(pty, link, "junction");
      } catch {
        /* tanpa node-pty */
      }
    }
  }
  return root;
}

function findInPath(name: string): string | null {
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(d, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* lanjut */
    }
  }
  return null;
}

function envApi(hc: HostCtx, ext: LoadedExt | null) {
  return {
    appName: "Alexel Studio",
    appRoot: appRoot(hc),
    appHost: "desktop",
    uriScheme: "alexel",
    language: "en",
    machineId: "alexel-" + os.hostname().replace(/\W/g, "").slice(0, 12),
    sessionId: String(process.pid),
    isNewAppInstall: false,
    isTelemetryEnabled: false,
    onDidChangeTelemetryEnabled: new T.EventEmitter<boolean>().event,
    remoteName: undefined,
    shell: process.env.SHELL ?? (process.platform === "win32" ? "powershell.exe" : "/bin/sh"),
    onDidChangeShell: new T.EventEmitter<string>().event,
    uiKind: T.UIKind.Desktop,
    logLevel: 2,
    onDidChangeLogLevel: new T.EventEmitter<number>().event,
    clipboard: {
      readText: () => {
        requireCapability(hc, ext, "env");
        return hc.rpc.request<string>("ui/clipboardRead");
      },
      writeText: (t: string) => {
        requireCapability(hc, ext, "env");
        return hc.rpc.request<void>("ui/clipboardWrite", { text: t });
      },
    },
    openExternal: async (uri: Uri) => {
      requireCapability(hc, ext, "network");
      return !!(await hc.rpc.request("ui/openExternal", { url: uri.toString() }));
    },
    asExternalUri: async (uri: Uri) => {
      requireCapability(hc, ext, "network");
      return uri;
    },
    createTelemetryLogger: () => ({ logUsage() {}, logError() {}, dispose() {}, onDidChangeEnableStates: new T.EventEmitter<unknown>().event, isUsageEnabled: false, isErrorsEnabled: false }),
  };
}

/** Objek vscode.Extension lengkap (dipakai extensions.getExtension/all dan context.extension). */
export function extensionObject(hc: HostCtx, e: LoadedExt) {
  return {
    id: e.id,
    extensionUri: Uri.file(e.dir),
    extensionPath: e.dir,
    get isActive() {
      return e.active;
    },
    packageJSON: e.manifest,
    extensionKind: 1,
    get exports() {
      return e.exports;
    },
    activate: async () => {
      await hc.activate(e.id, "api");
      return e.exports;
    },
  };
}

function extensionsApi(hc: HostCtx) {
  const wrap = (e: LoadedExt) => extensionObject(hc, e);
  return {
    getExtension: (id: string) => {
      const e = [...hc.extensions.values()].find((x) => x.id.toLowerCase() === id.toLowerCase());
      if (!e && id.toLowerCase() === THEME_DEFAULTS_ID) return extensionsApi(hc).all.find((x) => x.id === THEME_DEFAULTS_ID);
      return e ? wrap(e) : undefined;
    },
    get all() {
      // Plus tema bawaan VS Code (dicari ekstensi yang mewarnai kode di panelnya sendiri).
      const td = themeDefaults(appRoot(hc));
      const builtin = { id: THEME_DEFAULTS_ID, extensionUri: Uri.file(td.dir), extensionPath: td.dir, isActive: true, packageJSON: td.manifest, extensionKind: 1, exports: undefined, activate: async () => undefined };
      return [...[...hc.extensions.values()].map(wrap), builtin];
    },
    onDidChange: new T.EventEmitter<void>().event,
  };
}

/** Controller pengujian tanpa UI: koleksi item sungguhan, run profile dan run kosong. */
const warned = new Set<string>();
/** Namespace yang belum diimplementasikan: setiap anggota fungsi kosong; peringatan dicatat sekali. */
function lenient<O extends object>(hc: HostCtx, ext: LoadedExt | null, name: string, impl: O): O {
  return new Proxy(impl, {
    get(t, p: string | symbol) {
      if (p in t || typeof p === "symbol") return (t as Record<string | symbol, unknown>)[p];
      if (/^on[A-Z]/.test(p)) return new T.EventEmitter<unknown>().event;
      const key = `${name}.${p}`;
      return (..._a: unknown[]) => {
        if (!warned.has(key)) {
          warned.add(key);
          hc.log(ext, `vscode.${key} belum didukung (diabaikan)`);
        }
        return new T.Disposable(() => {});
      };
    },
  });
}

const apisByHost = new WeakMap<HostCtx, Map<string, Record<string, unknown>>>();

/** Clear cached per-extension `vscode` API objects for a host (called on re-`init` to avoid stale closures). */
export function clearHostApis(hc: HostCtx): void {
  apisByHost.delete(hc);
}

export function buildApi(hc: HostCtx, ext: LoadedExt | null): Record<string, unknown> {
  let apis = apisByHost.get(hc);
  if (!apis) {
    apis = new Map();
    apisByHost.set(hc, apis);
  }
  const key = ext?.id ?? "<host>";
  const cached = apis.get(key);
  if (cached) return cached;
  const api: Record<string, unknown> = {
    version: VSCODE_VERSION,
    ...T,
    Uri,
    commands: commandsApi(hc, ext),
    window: lenient(hc, ext, "window", windowApi(hc, ext)),
    workspace: lenient(hc, ext, "workspace", workspaceApi(hc, ext)),
    languages: lenient(hc, ext, "languages", languagesApi(hc, ext)),
    env: envApi(hc, ext),
    extensions: extensionsApi(hc),
    tasks: lenient(hc, ext, "tasks", tasksApi(hc, ext)),
    debug: lenient(hc, ext, "debug", debugApi(hc, ext)),
    scm: lenient(hc, ext, "scm", scmApi(hc, ext)),
    authentication: lenient(hc, ext, "authentication", authenticationApi(hc, ext)),
    comments: lenient(hc, ext, "comments", commentsApi(hc, ext)),
    notebooks: lenient(hc, ext, "notebooks", notebooksApi(hc, ext)),
    tests: lenient(hc, ext, "tests", {
      testResults: [] as readonly unknown[],
      onDidChangeTestResults: new T.EventEmitter<void>().event,
      createTestController: (id: string, label: string) => createTestController(hc, id, label),
    }),
    chat: lenient(hc, ext, "chat", chatApi(hc, ext)),
    lm: lenient(hc, ext, "lm", lmApi(hc, ext)),
    l10n: { t: (m: string | { message: string }, ...a: unknown[]) => String(typeof m === "string" ? m : m.message).replace(/\{(\d+)\}/g, (_m, i) => String(a[Number(i)] ?? "")), bundle: undefined, uri: undefined },
  };
  const out = new Proxy(api, {
    get: (t, p: string | symbol) => {
      if (typeof p === "symbol" || p in t) return (t as Record<string | symbol, unknown>)[p];
      // Anggota yang tidak ada: dicatat sekali supaya celah API mudah ditemukan (lihat Output → Extension Host).
      const k = `<top>.${p}`;
      if (!warned.has(k) && p !== "then" && p !== "default" && p !== "__esModule") {
        warned.add(k);
        hc.log(ext, `vscode.${p} tidak ada`);
      }
      return undefined;
    },
  });
  apis.set(key, out);
  return out;
}

/** ExtensionContext untuk `activate(context)`. */
export function buildContext(hc: HostCtx, ext: LoadedExt): Record<string, unknown> {
  const base = path.join(hc.userData, "exthost", ext.id);
  // Hash seluruh path project: memotong base64 cuma memakai 18 byte pertama (project saudara berbagi state).
  const wsKey = createHash("sha1").update(hc.root ?? "none").digest("hex").slice(0, 16);
  // Folder induk harus ada: ekstensi sering memanggil mkdir (tidak rekursif) pada globalStoragePath.
  try {
    fs.mkdirSync(path.join(base, "global"), { recursive: true });
    fs.mkdirSync(path.join(base, "log"), { recursive: true });
    if (hc.root) fs.mkdirSync(path.join(base, `ws-${wsKey}`), { recursive: true });
  } catch {
    /* diabaikan */
  }
  const wsStorage = hc.root ? path.join(base, `ws-${wsKey}`) : undefined;
  const globalState = new Memento(path.join(base, "global.json"));
  const workspaceState = new Memento(path.join(base, `ws-${wsKey}.json`));
  ext.mementos = [globalState, workspaceState];
  const secrets = new Map<string, string>();
  const secretEmitter = new T.EventEmitter<{ key: string }>();
  return {
    subscriptions: ext.subscriptions,
    extensionPath: ext.dir,
    extensionUri: Uri.file(ext.dir),
    storagePath: wsStorage,
    globalStoragePath: path.join(base, "global"),
    storageUri: wsStorage ? Uri.file(wsStorage) : undefined,
    globalStorageUri: Uri.file(path.join(base, "global")),
    logPath: path.join(base, "log"),
    logUri: Uri.file(path.join(base, "log")),
    extensionMode: T.ExtensionMode.Production,
    environmentVariableCollection: createEnvVariableCollection(hc, ext),
    asAbsolutePath: (rel: string) => path.join(ext.dir, rel),
    globalState,
    workspaceState,
    secrets: {
      keys: async () => [...secrets.keys()],
      get: async (k: string) => {
        try {
          const v = await hc.rpc.request<string | null>("secret/get", { extId: ext.id, key: String(k) });
          return typeof v === "string" ? v : undefined;
        } catch {
          return secrets.get(k);
        }
      },
      store: async (k: string, v: string) => {
        secrets.set(k, v);
        try {
          await hc.rpc.request("secret/store", { extId: ext.id, key: String(k), value: String(v) });
        } catch {
          /* fallback memori bila dijalankan tanpa main handler */
        }
        secretEmitter.fire({ key: k });
      },
      delete: async (k: string) => {
        secrets.delete(k);
        try {
          await hc.rpc.request("secret/delete", { extId: ext.id, key: String(k) });
        } catch {
          /* fallback memori bila dijalankan tanpa main handler */
        }
        secretEmitter.fire({ key: k });
      },
      onDidChange: secretEmitter.event,
    },
    extension: extensionObject(hc, ext),
    languageModelAccessInformation: { onDidChange: new T.EventEmitter<void>().event, canSendRequest: () => undefined },
  };
}
