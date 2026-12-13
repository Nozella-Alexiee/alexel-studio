// Proses extension host: dijalankan sebagai child process (Node bawaan Electron) oleh main process.
// Memuat ekstensi VS Code yang dipercaya pemakai, menyediakan modul `vscode` (subset), dan
// menjembatani fitur bahasa/UI ke editor lewat RPC. Lihat SECURITY.md soal model kepercayaan.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nodeUtil from "node:util";
import { inspect } from "node:util";
import { BUILTIN_DEFAULTS } from "./builtin";
import { buildApi, buildContext, clearHostApis, runCommand } from "./api";
import { installProcessSandbox, isBlockedBuiltin, isGatedBuiltin, isPathInsideDir, isWithinOwnExtensionDirs, normalizeBuiltin, wrapNodeModuleForExtension } from "./sandbox";
import { languageFromPath } from "./api-workspace";
import { newEvents, requireCapability, type EditorInfo, type ExtManifest, type HostCtx, type LoadedExt } from "./context";
import * as C from "./convert";
import { HostDocument } from "./document";
import { globMatch } from "./glob";
import { Rpc, type Msg } from "./rpc";
import { matchSelector, type DocumentFilter } from "./selector";
import * as T from "./types";
import * as Tests from "./tests";
import { listTasks } from "./tasks";
import { Uri } from "./uri";

process.env.VSCODE_NLS_CONFIG = JSON.stringify({ locale: "en", availableLanguages: {}, _languagePackSupport: false });
process.env.VSCODE_PID = String(process.pid);

const parentPort = (process as NodeJS.Process & {
  parentPort?: {
    postMessage: (m: unknown) => void;
    on: (e: string, cb: (ev?: { data: unknown }) => void) => void;
    start?: () => void;
  };
}).parentPort;

const origParentPost = parentPort ? parentPort.postMessage.bind(parentPort) : null;
const origProcessSend = typeof process.send === "function" ? process.send.bind(process) : null;

const send = (m: Msg) => {
  if (origParentPost) origParentPost(m);
  else if (origProcessSend) origProcessSend(m);
};
const rpc = new Rpc(send);

const hc: HostCtx = {
  rpc,
  root: null,
  extraFolders: [],
  userData: "",
  extensions: new Map(),
  docs: new Map(),
  commands: new Map(),
  providers: new Map(),
  diagnostics: new Map(),
  settings: {},
  defaults: new Map(Object.entries(BUILTIN_DEFAULTS)),
  core: {},
  activeEditor: null,
  decorationTypes: new Map(),
  treeProviders: new Map(),
  webviews: new Map(),
  webviewViews: new Map(),
  customEditors: new Map(),
  events: newEvents(),
  activate: (id, reason) => activate(id, reason),
  activateByEvent: (event) => activateByEvent(event),
  log: (ext, line) => rpc.notify("ui/output", { channel: "Extension Host", source: ext?.id, text: `${ext ? `[${ext.id}] ` : ""}${line}\n` }),
  positionOf: (p) => new T.Position(p.l, p.c),
};

// ---- modul `vscode` & sandbox Node --------------------------------------------------------

const IS_WIN = process.platform === "win32";
const normCase = (p: string) => (IS_WIN ? p.toLowerCase() : p);

const UNATTRIBUTED_EXT: LoadedExt = {
  id: "<unattributed>",
  dir: "",
  manifest: { name: "<unattributed>", version: "0.0.0" },
  active: false,
  activating: null,
  exports: undefined,
  context: undefined,
  subscriptions: [],
};

const selfFilePath = __filename;
const selfFileUrl = pathToFileURL(selfFilePath).href;

const M = Module as unknown as {
  _load: (request: string, parent: { filename?: string } | null, isMain: boolean) => unknown;
  createRequire: (filename: string | URL) => NodeRequire;
  register?: (...args: unknown[]) => unknown;
  registerHooks?: (h: unknown) => unknown;
  isBuiltin?: (id: string) => boolean;
  builtinModules?: string[];
};
const origLoad = M._load;
const origCreateRequire = M.createRequire;
const origRegister = typeof M.register === "function" ? M.register.bind(M) : null;
const origRegisterHooks = typeof M.registerHooks === "function" ? M.registerHooks.bind(M) : null;

const toFsPath = (raw: string): string => {
  const clean = raw.split(/[?#]/)[0];
  if (clean.startsWith("file://")) {
    try {
      return fileURLToPath(clean);
    } catch {
      return clean;
    }
  }
  return clean;
};

const extByFile = (file: string | undefined): LoadedExt | null => {
  if (!file || !hc.extensions.size) return null;
  const fsPath = toFsPath(file);
  const candidates = [normCase(fsPath)];
  try {
    const real = fs.realpathSync(fsPath);
    const normReal = normCase(real);
    if (normReal !== candidates[0]) candidates.push(normReal);
  } catch {
    /* file may not exist on disk (e.g. virtual/eval) */
  }
  let best: LoadedExt | null = null;
  for (const e of hc.extensions.values()) {
    if (!e.dir) continue;
    const normDir = normCase(e.dir);
    const prefix = normDir.endsWith(path.sep) ? normDir : normDir + path.sep;
    if (candidates.some((c) => c === normDir || c.startsWith(prefix))) {
      if (!best || e.dir.length > best.dir.length) best = e;
    }
  }
  return best;
};

const SANDBOX_WRAPPER_FNS = new Set<string>();
const registerWrapperName = (name: string) => {
  if (name) SANDBOX_WRAPPER_FNS.add(name);
};

function getStackScripts(): { fn: string; script: string }[] {
  const getCallSites = (nodeUtil as { getCallSites?: (frameCount?: number) => { functionName?: string; scriptName?: string }[] }).getCallSites;
  if (typeof getCallSites === "function") {
    try {
      return getCallSites(32).map((c) => ({ fn: c.functionName || "", script: c.scriptName || "" }));
    } catch {
      /* fallback below */
    }
  }
  const origPrep = Error.prepareStackTrace;
  try {
    Error.prepareStackTrace = (_err, sites) => sites;
    const err = new Error();
    const sites = err.stack as unknown as { getFunctionName?: () => string | null; getFileName?: () => string | null }[];
    if (Array.isArray(sites)) {
      return sites.map((s) => ({ fn: s.getFunctionName?.() || "", script: s.getFileName?.() || "" }));
    }
  } catch {
    /* ignore */
  } finally {
    Error.prepareStackTrace = origPrep;
  }
  return [];
}

function resolveCallerExt(
  parentFile?: string,
  trustParentWithoutStack = false
): { ext: LoadedExt | null; hasHostFrame: boolean; stackExt: LoadedExt | null; isNodeInternalOnly: boolean; directNodeInternal: boolean } {
  const frames = getStackScripts();
  const normSelf = normCase(selfFilePath);
  let sawNodeInternal = false;
  let sawUnknownScript = false;
  let firstNonWrapperFrameSeen = false;
  let directNodeInternal = false;
  // Skip frames 0..2: getStackScripts -> resolveCallerExt -> immediate sandbox wrapper hook (immune to bundler renaming).
  for (let i = 3; i < frames.length; i++) {
    const frame = frames[i];
    if (SANDBOX_WRAPPER_FNS.has(frame.fn)) continue;
    const raw = frame.script;
    if (!firstNonWrapperFrameSeen) {
      firstNonWrapperFrameSeen = true;
      if (raw && raw.startsWith("node:") && raw !== "node:util" && !raw.startsWith("node:internal/util/inspect")) {
        directNodeInternal = true;
      }
    }
    if (!raw) {
      sawUnknownScript = true;
      continue;
    }
    if (raw.startsWith("node:")) {
      sawNodeInternal = true;
      continue;
    }
    const clean = raw.split(/[?#]/)[0];
    if (clean.startsWith("data:") || clean.startsWith("blob:")) {
      sawUnknownScript = true;
      continue;
    }
    const fsPath = toFsPath(raw);
    const matched = extByFile(fsPath);
    if (matched) return { ext: matched, hasHostFrame: false, stackExt: matched, isNodeInternalOnly: false, directNodeInternal };
    if (normCase(fsPath) === normSelf) return { ext: null, hasHostFrame: true, stackExt: null, isNodeInternalOnly: false, directNodeInternal };
  }

  if (trustParentWithoutStack) {
    const direct = extByFile(parentFile);
    if (direct) return { ext: direct, hasHostFrame: false, stackExt: null, isNodeInternalOnly: false, directNodeInternal };
  }
  return { ext: null, hasHostFrame: false, stackExt: null, isNodeInternalOnly: sawNodeInternal && !sawUnknownScript, directNodeInternal };
}

function lockProp(obj: object, prop: string, value: unknown): void {
  try {
    Object.defineProperty(obj, prop, { value, writable: false, configurable: false, enumerable: true });
  } catch {
    (obj as Record<string, unknown>)[prop] = value;
  }
}

interface EsmBridgeEntry {
  kind: "vscode" | "builtin";
  ext: LoadedExt | null;
  mod?: string;
}
const esmBridges = new Map<string, EsmBridgeEntry>();

function hardenedLoad(this: unknown, request: string, parent: { filename?: string } | null, isMain: boolean): unknown {
  if (typeof request === "string" && request.startsWith("alexel-internal-bridge:")) {
    const nonce = request.slice("alexel-internal-bridge:".length);
    const entry = esmBridges.get(nonce);
    const parentExt = extByFile(parent?.filename);
    if (!entry || parentExt) {
      throw new Error("Permission denied: invalid internal bridge request.");
    }
    esmBridges.delete(nonce);
    if (entry.kind === "vscode") return buildApi(hc, entry.ext);
    const rawMod = origLoad.call(M, entry.mod!, null, false);
    return wrapNodeModuleForExtension(hc, entry.ext, entry.mod!, rawMod);
  }

  const { ext: directOrStackExt, hasHostFrame, stackExt } = resolveCallerExt(parent?.filename, false);
  const parentExt = extByFile(parent?.filename);
  if (stackExt && parentExt && stackExt !== parentExt) {
    throw new Error(`Permission denied: extension '${stackExt.id}' cannot invoke require on behalf of '${parentExt.id}'.`);
  }
  const callerExt = directOrStackExt ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);

  if (request === "vscode") {
    if ((!callerExt || callerExt === UNATTRIBUTED_EXT) && hc.extensions.size > 0 && !hasHostFrame) {
      throw new Error("Permission denied: unattributed 'vscode' module access.");
    }
    return buildApi(hc, callerExt);
  }
  if (callerExt && isBlockedBuiltin(request)) {
    throw new Error(`Permission denied: extension '${callerExt.id}' cannot load restricted module '${request}'.`);
  }
  const loaded = origLoad.call(this, request, parent, isMain);
  return wrapNodeModuleForExtension(hc, callerExt, request, loaded);
}
registerWrapperName(hardenedLoad.name);
lockProp(M, "_load", hardenedLoad);

function hardenedCreateRequire(filename: string | URL): NodeRequire {
  const { ext: callerExt, hasHostFrame } = resolveCallerExt();
  const effExt = callerExt ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
  if (effExt) {
    if (!effExt.dir || !isWithinOwnExtensionDirs(hc, effExt, filename)) {
      throw new Error(`Permission denied: extension '${effExt.id}' cannot call 'Module.createRequire' outside its extension directory.`);
    }
    const rawReq = origCreateRequire.call(M, filename);
    const wrappedReq = ((id: string) => {
      if (id === "vscode") return buildApi(hc, effExt);
      if (isBlockedBuiltin(id)) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot load restricted module '${id}'.`);
      }
      return wrapNodeModuleForExtension(hc, effExt, id, rawReq(id));
    }) as NodeRequire;
    Object.assign(wrappedReq, rawReq);
    wrappedReq.resolve = rawReq.resolve;
    return wrappedReq;
  }
  return origCreateRequire.call(M, filename);
}
registerWrapperName(hardenedCreateRequire.name);
lockProp(M, "createRequire", hardenedCreateRequire);

if (origRegister) {
  const hardenedRegister = (...args: unknown[]) => {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'Module.register'.`);
    }
    return origRegister(...args);
  };
  lockProp(M, "register", hardenedRegister);
}

if (origRegisterHooks) {
  const hardenedRegisterHooks = (h: unknown) => {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'Module.registerHooks'.`);
    }
    return origRegisterHooks(h);
  };
  origRegisterHooks({
    resolve: function esmResolveHook(spec: string, ctx: { parentURL?: string; conditions?: string[] }, next: (s: string, c: unknown) => unknown) {
      if (spec.startsWith("alexel-bridge-mod:")) {
        const nonce = spec.slice("alexel-bridge-mod:".length);
        const entry = esmBridges.get(nonce);
        const expectedPrefix = entry?.kind === "vscode" ? `${selfFileUrl}?alexel_bridge=${nonce}` : `${selfFileUrl}?alexel_builtin=${nonce}`;
        if (!entry || ctx.parentURL !== expectedPrefix) {
          throw new Error("Permission denied: internal ESM bridge specifier.");
        }
        return { url: "node:module", format: "builtin", shortCircuit: true };
      }
      if (
        spec.startsWith("alexel-vscode:") ||
        spec.startsWith("alexel-internal-bridge:") ||
        spec.includes("?alexel_bridge=") ||
        spec.includes("?alexel_builtin=")
      ) {
        throw new Error("Permission denied: internal specifier.");
      }

      if (ctx.parentURL && (ctx.parentURL.startsWith("data:") || ctx.parentURL.startsWith("blob:")) && hc.extensions.size > 0) {
        throw new Error("Permission denied: module imports from data:/blob: URLs are blocked.");
      }

      // CJS `require()` is handled by `hardenedLoad` (`Module._load`); only rewrite ESM `import` / `import()` here.
      if (ctx.conditions?.includes("require")) {
        return next(spec, ctx);
      }

      let parentPath: string | undefined;
      if (ctx.parentURL?.startsWith("file://")) {
        try {
          parentPath = fileURLToPath(ctx.parentURL.split(/[?#]/)[0]);
        } catch {
          parentPath = undefined;
        }
      }
      const { ext: callerExt, hasHostFrame } = resolveCallerExt(parentPath, true);
      const effExt = callerExt ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);

      if ((spec.startsWith("data:") || spec.startsWith("blob:")) && effExt) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot import data:/blob: URLs.`);
      }

      if (spec === "vscode") {
        if ((!effExt || effExt === UNATTRIBUTED_EXT) && hc.extensions.size > 0 && !hasHostFrame) {
          throw new Error("Permission denied: unattributed import of 'vscode'.");
        }
        const nonce = randomBytes(16).toString("hex");
        esmBridges.set(nonce, { kind: "vscode", ext: effExt });
        return { url: `${selfFileUrl}?alexel_bridge=${nonce}`, format: "module", shortCircuit: true };
      }

      if (effExt) {
        const isNodeBuiltin =
          spec.startsWith("node:") ||
          (typeof M.isBuiltin === "function" ? M.isBuiltin(spec) : (M.builtinModules ?? []).includes(normalizeBuiltin(spec)));
        if (isNodeBuiltin) {
          const norm = normalizeBuiltin(spec);
          if (isBlockedBuiltin(norm)) {
            throw new Error(`Permission denied: extension '${effExt.id}' cannot import restricted module '${spec}'.`);
          }
          if (isGatedBuiltin(norm)) {
            const nonce = randomBytes(16).toString("hex");
            esmBridges.set(nonce, { kind: "builtin", mod: norm, ext: effExt });
            return { url: `${selfFileUrl}?alexel_builtin=${nonce}`, format: "module", shortCircuit: true };
          }
        }
      }

      return next(spec, ctx);
    },
    load: function esmLoadHook(url: string, ctx: unknown, next: (u: string, c: unknown) => unknown) {
      const bridgePrefix = `${selfFileUrl}?alexel_bridge=`;
      if (url.startsWith(bridgePrefix)) {
        const nonce = url.slice(bridgePrefix.length);
        const entry = esmBridges.get(nonce);
        if (!entry || entry.kind !== "vscode") throw new Error("Permission denied: invalid vscode bridge.");
        const names = Object.keys(buildApi(hc, entry.ext)).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default");
        return {
          format: "module",
          shortCircuit: true,
          source: `import { createRequire } from "alexel-bridge-mod:${nonce}";\nconst req = createRequire(import.meta.url);\nconst api = req("alexel-internal-bridge:${nonce}");\nexport default api;\nexport const { ${names.join(", ")} } = api;\n`,
        };
      }

      const builtinPrefix = `${selfFileUrl}?alexel_builtin=`;
      if (url.startsWith(builtinPrefix)) {
        const nonce = url.slice(builtinPrefix.length);
        const entry = esmBridges.get(nonce);
        if (!entry || entry.kind !== "builtin" || !entry.mod) throw new Error("Permission denied: invalid builtin bridge.");
        const rawMod = origLoad.call(M, entry.mod, null, false) as object;
        const names = Object.keys(rawMod).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default" && k !== "__esModule");
        const namedExportLine = names.length ? `export const { ${names.join(", ")} } = mod;\n` : "";
        return {
          format: "module",
          shortCircuit: true,
          source: `import { createRequire } from "alexel-bridge-mod:${nonce}";\nconst req = createRequire(import.meta.url);\nconst mod = req("alexel-internal-bridge:${nonce}");\nexport default mod;\n${namedExportLine}`,
        };
      }

      return next(url, ctx);
    },
  });
  lockProp(M, "registerHooks", hardenedRegisterHooks);
}

const proc = process as NodeJS.Process & {
  getBuiltinModule?: (id: string) => unknown;
  binding?: (name: string) => unknown;
  dlopen?: (mod: unknown, filename: string, flags?: number) => unknown;
  _linkedBinding?: (name: string) => unknown;
};

if (typeof proc.getBuiltinModule === "function") {
  const origGetBuiltinModule = proc.getBuiltinModule.bind(proc);
  function hardenedGetBuiltinModule(id: string): unknown {
    const { ext, hasHostFrame } = resolveCallerExt();
    const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
    if (effExt) {
      if (isBlockedBuiltin(id)) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot load restricted module '${id}'.`);
      }
      const mod = origGetBuiltinModule(id);
      return wrapNodeModuleForExtension(hc, effExt, id, mod);
    }
    return origGetBuiltinModule(id);
  }
  registerWrapperName(hardenedGetBuiltinModule.name);
  lockProp(proc, "getBuiltinModule", hardenedGetBuiltinModule);
}

if (typeof proc.binding === "function") {
  const origBinding = proc.binding.bind(proc);
  function hardenedBinding(name: string): unknown {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process.binding'.`);
    }
    return origBinding(name);
  }
  registerWrapperName(hardenedBinding.name);
  lockProp(proc, "binding", hardenedBinding);
}

if (typeof proc._linkedBinding === "function") {
  const origLinkedBinding = proc._linkedBinding.bind(proc);
  function hardenedLinkedBinding(name: string): unknown {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process._linkedBinding'.`);
    }
    return origLinkedBinding(name);
  }
  registerWrapperName(hardenedLinkedBinding.name);
  lockProp(proc, "_linkedBinding", hardenedLinkedBinding);
}

if (typeof proc.dlopen === "function") {
  const origDlopen = proc.dlopen.bind(proc);
  function hardenedDlopen(mod: unknown, filename: string, flags?: number): unknown {
    const { ext, hasHostFrame } = resolveCallerExt();
    const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
    if (effExt) {
      const ptyDir = process.env.NOZEL_NODE_PTY;
      const allowedPty =
        !!ptyDir &&
        isPathInsideDir(ptyDir, filename) &&
        (!hc.capabilities || !!hc.capabilities.get(effExt.id.toLowerCase())?.has("terminal"));
      if (!allowedPty) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot call 'process.dlopen'.`);
      }
    }
    return origDlopen(mod, filename, flags);
  }
  registerWrapperName(hardenedDlopen.name);
  lockProp(proc, "dlopen", hardenedDlopen);
}

if (origProcessSend) {
  function hardenedProcessSend(this: unknown, message: unknown, ...rest: unknown[]): boolean {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot access host IPC.`);
    }
    return (origProcessSend as (...a: unknown[]) => boolean)(message, ...rest);
  }
  registerWrapperName(hardenedProcessSend.name);
  lockProp(proc, "send", hardenedProcessSend);
}

if (parentPort && origParentPost) {
  function hardenedParentPost(message: unknown): void {
    const { ext, hasHostFrame } = resolveCallerExt();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot access host IPC.`);
    }
    origParentPost!(message);
  }
  registerWrapperName(hardenedParentPost.name);
  lockProp(parentPort, "postMessage", hardenedParentPost);
}

const origFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
if (origFetch) {
  function hardenedFetch(...args: Parameters<typeof fetch>): ReturnType<typeof fetch> {
    const { ext, hasHostFrame } = resolveCallerExt();
    const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
    if (effExt) {
      try {
        requireCapability(hc, effExt, "network");
      } catch (e) {
        return Promise.reject(e);
      }
    }
    return origFetch!(...args);
  }
  registerWrapperName(hardenedFetch.name);
  lockProp(globalThis, "fetch", hardenedFetch);
}

const OrigWebSocket = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
if (typeof OrigWebSocket === "function") {
  const HardenedWebSocket = new Proxy(OrigWebSocket, {
    construct(target, argArray, newTarget) {
      const { ext, hasHostFrame } = resolveCallerExt();
      const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
      if (effExt) {
        requireCapability(hc, effExt, "network");
      }
      return Reflect.construct(target, argArray, newTarget);
    },
    apply(target, thisArg, argArray) {
      const { ext, hasHostFrame } = resolveCallerExt();
      const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
      if (effExt) {
        requireCapability(hc, effExt, "network");
      }
      return Reflect.apply(target as unknown as (...a: unknown[]) => unknown, thisArg, argArray);
    },
  });
  lockProp(globalThis, "WebSocket", HardenedWebSocket);
}

const { origExit: origProcessExit } = installProcessSandbox(
  hc,
  UNATTRIBUTED_EXT,
  resolveCallerExt,
  registerWrapperName,
  lockProp,
  process
);

// Galat tak tertangkap dari kode ekstensi tidak boleh menjatuhkan host.
process.on("uncaughtException", (e) => hc.log(null, `uncaughtException: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
process.on("unhandledRejection", (e) => hc.log(null, `unhandledRejection: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));

/** Kunci dokumen yang sama dengan `Uri.toString()` (renderer mengirim bentuk berbeda: drive Windows, `()!'*`). */
const canon = (u: string) => Uri.parse(u).toString();

// ---- aktivasi ----------------------------------------------------------------------------

const hasEvent = (e: LoadedExt, event: string): boolean => {
  const events = e.manifest.activationEvents ?? [];
  if (events.includes(event)) return true;
  // Perintah yang dideklarasikan di contributes.commands otomatis memicu aktivasi (VS Code ≥ 1.74).
  if (event.startsWith("onCommand:")) {
    const id = event.slice("onCommand:".length);
    return (e.manifest.contributes?.commands ?? []).some((c: { command?: string }) => c.command === id);
  }
  // Aktivasi implisit lain (VS Code ≥ 1.74): tampilan, bahasa, dan custom editor yang dideklarasikan di contributes.
  const c = e.manifest.contributes ?? {};
  if (event.startsWith("onView:")) {
    const id = event.slice("onView:".length);
    return Object.values((c.views ?? {}) as Record<string, { id?: string }[]>).some((list) => Array.isArray(list) && list.some((v) => v?.id === id));
  }
  if (event.startsWith("onLanguage:")) {
    const id = event.slice("onLanguage:".length);
    return (Array.isArray(c.languages) ? c.languages : []).some((l: { id?: string }) => l?.id === id);
  }
  if (event.startsWith("onCustomEditor:")) {
    const id = event.slice("onCustomEditor:".length);
    return (Array.isArray(c.customEditors) ? c.customEditors : []).some((x: { viewType?: string }) => x?.viewType === id);
  }
  return false;
};

function resolveExtMainFile(ext: LoadedExt): string {
  if (!ext.manifest.main) throw new Error(`Extension '${ext.id}' has no main entry`);
  const mainFile = path.resolve(ext.dir, ext.manifest.main);
  if (!isPathInsideDir(ext.dir, mainFile)) {
    throw new Error(`Permission denied: extension '${ext.id}' main entry '${ext.manifest.main}' escapes extension directory.`);
  }
  return mainFile;
}

async function activate(id: string, reason = "manual", chain: string[] = []): Promise<void> {
  const ext = [...hc.extensions.values()].find((e) => e.id.toLowerCase() === id.toLowerCase());
  if (!ext || ext.active || ext.failed) return;
  // Dependensi melingkar (A↔B) tidak boleh saling menunggu selamanya.
  if (chain.includes(ext.id)) return;
  if (ext.activating) return ext.activating;
  ext.activating = (async () => {
    for (const dep of ext.manifest.extensionDependencies ?? []) await activate(dep, `dependency of ${ext.id}`, [...chain, ext.id]);
    const started = Date.now();
    try {
      if (!ext.manifest.main) {
        ext.active = true;
        return;
      }
      const mainFile = resolveExtMainFile(ext);
      const req = origCreateRequire.call(M, path.join(ext.dir, "package.json"));
      const mod = req(mainFile) as { activate?: (ctx: unknown) => unknown } | undefined;
      ext.context = buildContext(hc, ext);
      ext.exports = typeof mod?.activate === "function" ? await mod.activate(ext.context) : mod;
      ext.active = true;
      hc.log(ext, `activated (${reason}) in ${Date.now() - started} ms`);
      rpc.notify("ui/extensionActivated", { id: ext.id, ms: Date.now() - started });
    } catch (e) {
      const msg = e instanceof Error ? e.stack ?? e.message : e == null ? "ekstensi membatalkan aktivasi tanpa pesan (biasanya kebutuhan eksternal, mis. program yang belum terpasang; lihat pesan kesalahan di atas)" : inspect(e, { depth: 3 });
      hc.log(ext, `activation failed: ${msg}`);
      // Bersihkan registrasi setengah jadi dan jangan coba lagi tiap peristiwa (percobaan kedua akan bentrok "command already exists").
      ext.failed = true;
      for (const s of ext.subscriptions.splice(0).reverse()) try { s?.dispose?.(); } catch { /* abaikan */ }
      for (const [k, c] of [...hc.commands]) if (c.ext === ext) hc.commands.delete(k);
      for (const [k, pr] of [...hc.providers]) if (pr.ext === ext) hc.providers.delete(k);
      rpc.notify("ui/extensionFailed", { id: ext.id, error: e instanceof Error ? e.message : inspect(e, { depth: 1 }).slice(0, 300) });
    } finally {
      ext.activating = null;
    }
  })();
  return ext.activating;
}

async function activateByEvent(event: string): Promise<void> {
  const targets = [...hc.extensions.values()].filter((e) => !e.active && hasEvent(e, event));
  await Promise.all(targets.map((e) => activate(e.id, event)));
}

async function activateStartup() {
  await activateByEvent("*");
  await activateByEvent("onStartupFinished");
  // workspaceContains:<glob>
  if (hc.root) {
    for (const e of hc.extensions.values()) {
      if (e.active) continue;
      for (const ev of e.manifest.activationEvents ?? []) {
        if (!ev.startsWith("workspaceContains:")) continue;
        if (workspaceContains(hc.root, ev.slice("workspaceContains:".length))) {
          void activate(e.id, ev);
          break;
        }
      }
    }
  }
}

function workspaceContains(root: string, glob: string, depth = 0, rel = ""): boolean {
  if (depth > 6) return false;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (globMatch(glob, r)) return true;
    if (e.isDirectory() && glob.includes("/") && workspaceContains(root, glob, depth + 1, r)) return true;
  }
  return false;
}

// ---- dokumen -----------------------------------------------------------------------------

const docOf = (uri: string): HostDocument => {
  uri = canon(uri);
  let d = hc.docs.get(uri);
  if (!d) {
    const u = Uri.parse(uri);
    const text = fs.readFileSync(u.fsPath, "utf8");
    d = new HostDocument(u, languageFromPath(u.fsPath), 1, text, text.includes("\r\n") ? 2 : 1);
    hc.docs.set(uri, d);
  }
  return d;
};

interface WireChange {
  start: number;
  end: number;
  text: string;
}

rpc.requests.set("init", (p: { extensions: { id: string; dir: string; manifest: ExtManifest; webviewHost?: string }[]; root: string | null; folders?: string[]; userData: string; settings: Record<string, unknown>; core?: Record<string, unknown>; capabilities?: Record<string, string[]>; webviewHostFallback?: string }) => {
  // Bersihkan cache API & registrasi lama bila host di-init ulang agar tidak menahan closure basi.
  clearHostApis(hc);
  for (const prev of hc.extensions.values()) {
    for (const s of prev.subscriptions.splice(0).reverse()) {
      try {
        s?.dispose?.();
      } catch {
        /* abaikan */
      }
    }
    prev.mementos?.forEach((m) => m.flush());
  }
  hc.extensions.clear();
  hc.commands.clear();
  hc.providers.clear();
  hc.diagnostics.clear();
  hc.decorationTypes.clear();
  hc.treeProviders.clear();
  hc.webviews.clear();
  hc.webviewViews.clear();
  hc.customEditors.clear();
  hc.fileDecorationProviders?.clear();
  resolvedViews.clear();
  elementsByKey.clear();

  hc.root = p.root;
  hc.extraFolders = (p.folders ?? []).filter((f) => f && f !== p.root);
  hc.userData = p.userData;
  hc.settings = p.settings ?? {};
  hc.core = p.core ?? {};
  hc.webviewHostFallback = typeof p.webviewHostFallback === "string" ? p.webviewHostFallback : undefined;
  if (p.capabilities) {
    hc.capabilities = new Map(Object.entries(p.capabilities).map(([k, v]) => [k.toLowerCase(), new Set(v)]));
  }
  hc.defaults = new Map(Object.entries(BUILTIN_DEFAULTS));
  for (const e of p.extensions) {
    let real = e.dir;
    try {
      real = fs.realpathSync(e.dir); // require() resolve symlink (mis. /var → /private/var di macOS)
    } catch {
      /* pakai apa adanya */
    }
    hc.extensions.set(e.id, { id: e.id, dir: real, manifest: e.manifest, active: false, activating: null, exports: undefined, context: undefined, subscriptions: [], webviewHost: typeof e.webviewHost === "string" ? e.webviewHost : undefined });
    const conf = e.manifest.contributes?.configuration;
    for (const block of Array.isArray(conf) ? conf : conf ? [conf] : []) for (const [k, v] of Object.entries((block as { properties?: Record<string, { default?: unknown }> }).properties ?? {})) if (v && "default" in v) hc.defaults.set(k, v.default);
  }
  return { ok: true, count: hc.extensions.size };
});
rpc.requests.set("startup", async () => {
  await activateStartup();
  return { ok: true };
});
rpc.requests.set("capabilities/update", (p: { capabilities: Record<string, string[]> }) => {
  hc.capabilities = new Map(Object.entries(p.capabilities ?? {}).map(([k, v]) => [k.toLowerCase(), new Set(v)]));
  return { ok: true };
});
rpc.requests.set("decorations/provide", async (p: { uri: string }) => {
  const out: { badge?: string; tooltip?: string; color?: string }[] = [];
  if (!hc.fileDecorationProviders?.size) return out;
  const u = Uri.parse(p.uri);
  for (const { provider } of hc.fileDecorationProviders.values()) {
    try {
      const res = await provider.provideFileDecoration?.(u, { isCancellationRequested: false, onCancellationRequested: new T.EventEmitter<void>().event });
      if (res) out.push({ badge: res.badge, tooltip: res.tooltip, color: res.color?.id });
    } catch {
      /* abaikan error provider */
    }
  }
  return out;
});
rpc.requests.set("activate", async (p: { id: string }) => {
  await activate(p.id, "ui");
  return hc.extensions.get(p.id)?.active ?? false;
});

rpc.events.set("doc/open", async (p: { uri: string; languageId: string; version: number; text: string; eol: 1 | 2 }) => {
  const doc = new HostDocument(Uri.parse(p.uri), p.languageId, p.version, p.text, p.eol);
  doc.isOpenInEditor = true;
  hc.docs.set(canon(p.uri), doc);
  hc.events.openDoc.fire(doc);
  await activateByEvent(`onLanguage:${p.languageId}`);
});
rpc.events.set("doc/change", (p: { uri: string; version: number; changes: WireChange[]; text?: string }) => {
  const doc = hc.docs.get(canon(p.uri));
  if (!doc) return;
  const contentChanges = p.changes.map((c) => {
    const start = doc.positionAt(c.start);
    const end = doc.positionAt(c.end);
    return { range: new T.Range(start, end), rangeOffset: c.start, rangeLength: c.end - c.start, text: c.text };
  });
  if (p.text !== undefined) doc.setText(p.text, p.version);
  else doc.applyEdits(p.changes, p.version);
  doc.isDirty = true;
  hc.events.changeDoc.fire({ document: doc, contentChanges, reason: undefined });
});
rpc.events.set("doc/save", (p: { uri: string }) => {
  const doc = hc.docs.get(canon(p.uri));
  if (!doc) return;
  doc.isDirty = false;
  hc.events.saveDoc.fire(doc);
});
rpc.events.set("doc/close", (p: { uri: string }) => {
  const doc = hc.docs.get(canon(p.uri));
  if (!doc) return;
  doc.isClosed = true;
  doc.isOpenInEditor = false;
  hc.docs.delete(canon(p.uri));
  hc.events.closeDoc.fire(doc);
});
rpc.events.set("editor/active", (p: EditorInfo | null) => {
  hc.activeEditor = p ? { ...p, uri: canon(p.uri) } : null;
  const win = buildApi(hc, null).window as { activeTextEditor?: unknown };
  hc.events.activeEditor.fire(p ? win.activeTextEditor : undefined);
});
rpc.events.set("editor/selection", (p: EditorInfo) => {
  hc.activeEditor = { ...p, uri: canon(p.uri) };
  const win = buildApi(hc, null).window as { activeTextEditor?: { selections: T.Selection[] } };
  const ed = win.activeTextEditor;
  if (!ed) return;
  ed.selections = p.selections.map((s) => new T.Selection(new T.Position(s.anchor.l, s.anchor.c), new T.Position(s.active.l, s.active.c)));
  hc.events.selection.fire({ textEditor: ed, selections: ed.selections, kind: undefined });
});
rpc.events.set("config/set", (p: { settings: Record<string, unknown>; core?: Record<string, unknown> }) => {
  const before = { ...hc.core, ...hc.settings };
  hc.settings = p.settings ?? {};
  if (p.core) hc.core = p.core;
  const merged = { ...hc.core, ...hc.settings };
  const changed = new Set<string>([...Object.keys(before), ...Object.keys(merged)].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(merged[k])));
  if (changed.size) hc.events.config.fire({ affectsConfiguration: (s: string) => [...changed].some((k) => k === s || k.startsWith(s + ".") || s.startsWith(k + ".")) });
});
/** Diagnostik dari linter/server bahasa editor: terlihat lewat vscode.languages.getDiagnostics. */
rpc.events.set("diag/external", (p: { source: string; uri: string; items: { range: C.JRange; message: string; severity: number; source?: string }[] }) => {
  const owner = `alexel:${p.source}`;
  let m = hc.diagnostics.get(owner);
  if (!m) hc.diagnostics.set(owner, (m = new Map()));
  if (p.items.length) m.set(canon(p.uri), p.items.map((d) => Object.assign(new T.Diagnostic(C.toRange(d.range), d.message, d.severity), { source: d.source ?? p.source })));
  else m.delete(canon(p.uri));
  hc.events.diagnostics.fire({ uris: [Uri.parse(p.uri)] });
});
/** Perubahan berkas dari watcher editor (hanya daftar path): jenisnya diperkirakan dari keadaan disk. */
rpc.events.set("fs/changed", (p: { kind?: "create" | "change" | "delete"; path?: string; paths?: string[] }) => {
  for (const file of p.paths ?? (p.path ? [p.path] : [])) {
    let kind = p.kind;
    if (!kind) {
      try {
        const st = fs.statSync(file);
        kind = Date.now() - st.birthtimeMs < 3000 && Math.abs(st.mtimeMs - st.birthtimeMs) < 3000 ? "create" : "change";
      } catch {
        kind = "delete";
      }
    }
    const uri = Uri.file(file);
    // Dokumen yang hanya dibaca dari disk (bukan tab terbuka) jangan basi.
    const cached = hc.docs.get(uri.toString());
    if (cached && !cached.isOpenInEditor) hc.docs.delete(uri.toString());
    hc.events.fsChanged.fire({ kind, uri });
  }
});

rpc.events.set("webview/message", (p: { id: number; message: unknown }) => hc.webviews.get(p.id)?.message(p.message));
rpc.events.set("webview/dispose", (p: { id: number }) => hc.webviews.get(p.id)?.disposed());
rpc.events.set("webview/state", (p: { id: number; active: boolean; visible: boolean }) => hc.webviews.get(p.id)?.state(p));

/** Tampilan webview di sidebar dibuka pemakai: buat webview-nya lalu serahkan ke provider ekstensi. */
const resolvedViews = new Map<string, number>();
rpc.requests.set("webviewView/resolve", async (p: { viewId: string; title?: string }) => {
  await activateByEvent(`onView:${p.viewId}`);
  const entry = hc.webviewViews.get(p.viewId);
  if (!entry) throw new Error(`Tampilan ${p.viewId} belum terdaftar`);
  const known = resolvedViews.get(p.viewId);
  if (known !== undefined && hc.webviews.has(known)) return { id: known };
  const panel = entry.make(p.title ?? p.viewId);
  const visibility = new T.EventEmitter<void>();
  const view = { viewType: p.viewId, webview: panel.webview, title: p.title, description: undefined as string | undefined, badge: undefined, visible: true, onDidChangeVisibility: visibility.event, onDidDispose: panel.onDidDispose, show: () => {} };
  const id = panel.__id as number;
  resolvedViews.set(p.viewId, id);
  await entry.provider.resolveWebviewView(view, { state: undefined }, token);
  return { id };
});

rpc.requests.set("command/execute", (p: { id: string; args?: unknown[] }) => runCommand(hc, p.id, p.args ?? []));
rpc.requests.set("debug/state", () => ({ active: hc.activeEditor?.uri ?? null, docs: [...hc.docs.keys()].map((k) => k.split("/").pop()), commands: hc.commands.size }));
rpc.requests.set("commands/list", () => [...hc.commands.keys()]);

// ---- provider ----------------------------------------------------------------------------

const token = { isCancellationRequested: false, onCancellationRequested: new T.EventEmitter<unknown>().event };
const withTimeout = <R>(p: Promise<R> | R, ms = 15_000): Promise<R> => Promise.race([Promise.resolve(p), new Promise<R>((_r, rej) => setTimeout(() => rej(new Error("provider timeout")), ms))]);

function providersFor(kind: string, doc: HostDocument) {
  return [...hc.providers.values()].filter((p) => p.kind === kind && matchSelector(p.selector as DocumentFilter[], doc));
}

async function collect<R>(kind: string, doc: HostDocument, call: (provider: any) => unknown): Promise<R[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: R[] = [];
  for (const p of providersFor(kind, doc)) {
    await activateByEventOwner(p.ext);
    try {
      const r = await withTimeout(call(p.provider) as Promise<R>);
      if (r !== undefined && r !== null) out.push(r);
    } catch (e) {
      hc.log(p.ext, `${kind} provider error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}
const activateByEventOwner = async (_e: LoadedExt | null) => {};

const symbol = (s: T.DocumentSymbol | T.SymbolInformation): unknown => {
  if (s instanceof T.SymbolInformation) return { name: s.name, detail: s.containerName, kind: s.kind, range: C.range(s.location.range), selection: C.range(s.location.range), children: [] };
  return { name: s.name, detail: s.detail, kind: s.kind, range: C.range(s.range), selection: C.range(s.selectionRange), children: (s.children ?? []).map(symbol) };
};

const asEditFiles = (e: T.WorkspaceEdit | undefined | null) => (e ? e.entries().map(([u, list]) => ({ uri: u.toString(), edits: C.edits(list) })) : []);

rpc.requests.set("provide", async (p: { kind: string; uri: string; pos?: C.JPos; range?: C.JRange; opts?: Record<string, any>; text?: string }) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const doc = docOf(p.uri);
  const pos = p.pos ? C.toPos(p.pos) : new T.Position(0, 0);
  const o = p.opts ?? {};
  switch (p.kind) {
    case "completion": {
      const ctx = { triggerKind: o.character ? T.CompletionTriggerKind.TriggerCharacter : T.CompletionTriggerKind.Invoke, triggerCharacter: o.character };
      const lists = await collect<T.CompletionItem[] | T.CompletionList>("completion", doc, (pr) => pr.provideCompletionItems?.(doc, pos, token, ctx));
      const items = lists.flatMap((l) => (Array.isArray(l) ? l : l.items));
      return { items: items.slice(0, 500).map(C.completion), incomplete: lists.some((l) => !Array.isArray(l) && l.isIncomplete) };
    }
    case "hover": {
      const hs = await collect<T.Hover | T.Hover[]>("hover", doc, (pr) => pr.provideHover?.(doc, pos, token));
      const all = hs.flatMap((h) => (Array.isArray(h) ? h : [h]));
      if (!all.length) return null;
      return { contents: all.flatMap((h) => h.contents.map(C.md)).filter(Boolean), range: all[0].range ? C.range(all[0].range) : null };
    }
    case "definition":
    case "declaration":
    case "typeDefinition":
    case "implementation": {
      const fn = { definition: "provideDefinition", declaration: "provideDeclaration", typeDefinition: "provideTypeDefinition", implementation: "provideImplementation" }[p.kind]!;
      return (await collect<unknown>(p.kind, doc, (pr) => pr[fn]?.(doc, pos, token))).flatMap(C.locations);
    }
    case "references":
      return (await collect<unknown>("references", doc, (pr) => pr.provideReferences?.(doc, pos, { includeDeclaration: o.includeDeclaration !== false }, token))).flatMap(C.locations);
    case "formatting": {
      const r = await collect<T.TextEdit[]>("formatting", doc, (pr) => pr.provideDocumentFormattingEdits?.(doc, { tabSize: o.tabSize ?? 2, insertSpaces: o.insertSpaces !== false }, token));
      return r.flatMap((e) => C.edits(e));
    }
    case "rangeFormatting": {
      const range = C.toRange(p.range!);
      const r = await collect<T.TextEdit[]>("rangeFormatting", doc, (pr) => pr.provideDocumentRangeFormattingEdits?.(doc, range, { tabSize: o.tabSize ?? 2, insertSpaces: o.insertSpaces !== false }, token));
      return r.flatMap((e) => C.edits(e));
    }
    case "codeAction": {
      const range = p.range ? C.toRange(p.range) : new T.Range(pos, pos);
      const diags: T.Diagnostic[] = ((o.diagnostics ?? []) as { range: C.JRange; message: string; severity: number; source?: string; code?: string }[]).map((d) => Object.assign(new T.Diagnostic(C.toRange(d.range), d.message, d.severity), { source: d.source, code: d.code }));
      const ctx = { diagnostics: diags, only: o.only ? new T.CodeActionKind(o.only) : undefined, triggerKind: T.CodeActionTriggerKind.Invoke };
      const lists = await collect<(T.CodeAction | { command: string; title: string; arguments?: unknown[] })[]>("codeAction", doc, (pr) => pr.provideCodeActions?.(doc, range, ctx, token));
      return lists.flat().map((a) => {
        const act = a as T.CodeAction & { command?: { command: string; arguments?: unknown[]; title?: string } };
        const isCmd = typeof (a as { command?: unknown }).command === "string";
        return {
          title: act.title ?? (a as { title: string }).title,
          kind: act.kind?.value,
          preferred: !!act.isPreferred,
          files: act.edit ? asEditFiles(act.edit) : [],
          command: isCmd ? { command: (a as { command: string }).command, arguments: (a as { arguments?: unknown[] }).arguments } : act.command ? { command: act.command.command, arguments: act.command.arguments } : undefined,
        };
      });
    }
    case "documentSymbol": {
      const lists = await collect<(T.DocumentSymbol | T.SymbolInformation)[]>("documentSymbol", doc, (pr) => pr.provideDocumentSymbols?.(doc, token));
      return lists.flat().map(symbol);
    }
    case "rename": {
      for (const pr of providersFor("rename", doc)) {
        try {
          const edit = await withTimeout(pr.provider.provideRenameEdits?.(doc, pos, String(o.newName), token));
          if (edit) return { files: asEditFiles(edit as T.WorkspaceEdit) };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e), files: [] };
        }
      }
      return { files: [] };
    }
    case "prepareRename": {
      let hasPlainProvider = false;
      for (const pr of providersFor("rename", doc)) {
        if (!pr.provider.prepareRename) {
          hasPlainProvider = true;
          continue;
        }
        try {
          const r = (await withTimeout(pr.provider.prepareRename(doc, pos, token))) as T.Range | { range: T.Range; placeholder: string } | undefined;
          if (r) return r instanceof T.Range ? { range: C.range(r) } : { range: C.range(r.range), placeholder: r.placeholder };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e) };
        }
      }
      return hasPlainProvider ? { range: null } : null;
    }
    case "signatureHelp": {
      const r = await collect<{ signatures: { label: string; documentation?: unknown; parameters?: { label: string | [number, number]; documentation?: unknown }[] }[]; activeSignature?: number; activeParameter?: number }>("signatureHelp", doc, (pr) => pr.provideSignatureHelp?.(doc, pos, token, { triggerKind: 1, isRetrigger: false, triggerCharacter: o.character }));
      const h = r[0];
      if (!h) return null;
      return { signatures: h.signatures.map((s) => ({ label: s.label, doc: s.documentation ? C.md(s.documentation) : undefined, parameters: (s.parameters ?? []).map((q) => ({ label: q.label, doc: q.documentation ? C.md(q.documentation) : undefined })) })), activeSignature: h.activeSignature ?? 0, activeParameter: h.activeParameter ?? 0 };
    }
    case "codeLens": {
      const lists = await collect<T.CodeLens[]>("codeLens", doc, async (pr) => {
        const lenses = (await pr.provideCodeLenses?.(doc, token)) as T.CodeLens[] | undefined;
        if (lenses && pr.resolveCodeLens) for (const l of lenses) if (!l.command) await pr.resolveCodeLens(l, token);
        return lenses;
      });
      return lists.flat().filter((l) => l.command).map((l) => ({ range: C.range(l.range), title: l.command!.title, command: l.command!.command, arguments: l.command!.arguments }));
    }
    case "documentHighlight": {
      const lists = await collect<T.DocumentHighlight[]>("documentHighlight", doc, (pr) => pr.provideDocumentHighlights?.(doc, pos, token));
      return lists.flat().map((h) => ({ range: C.range(h.range), kind: h.kind }));
    }
    case "documentLink": {
      const lists = await collect<T.DocumentLink[]>("documentLink", doc, (pr) => pr.provideDocumentLinks?.(doc, token));
      return lists.flat().filter((l) => l.target).map((l) => ({ range: C.range(l.range), target: l.target!.toString() }));
    }
    case "foldingRange": {
      const lists = await collect<{ start: number; end: number; kind?: number }[]>("foldingRange", doc, (pr) => pr.provideFoldingRanges?.(doc, {}, token));
      return lists.flat();
    }
    case "color": {
      const lists = await collect<{ range: T.Range; color: { red: number; green: number; blue: number; alpha: number } }[]>("color", doc, (pr) => pr.provideDocumentColors?.(doc, token));
      return lists.flat().map((c) => ({ range: C.range(c.range), r: Math.round(c.color.red * 255), g: Math.round(c.color.green * 255), b: Math.round(c.color.blue * 255), a: c.color.alpha }));
    }
    case "inlineCompletion": {
      const ctx = { triggerKind: o.explicit ? 0 : 1, selectedCompletionInfo: undefined };
      const lists = await collect<unknown>("inlineCompletion", doc, (pr) => pr.provideInlineCompletionItems?.(doc, pos, ctx, token));
      for (const l of lists) {
        const items = (Array.isArray(l) ? l : (l as { items?: unknown[] })?.items ?? []) as { insertText: string | { value: string }; range?: T.Range; command?: { command: string; arguments?: unknown[] } }[];
        const it = items[0];
        if (!it) continue;
        const text = typeof it.insertText === "string" ? it.insertText : it.insertText?.value ?? "";
        if (text) return { text, range: it.range ? C.range(it.range) : null, command: it.command ? { command: it.command.command, arguments: it.command.arguments } : undefined };
      }
      return null;
    }
    case "inlayHints": {
      const range = p.range ? C.toRange(p.range) : new T.Range(0, 0, doc.lineCount, 0);
      const lists = await collect<{ position: T.Position; label: string | { value: string }[]; kind?: number; paddingLeft?: boolean; paddingRight?: boolean }[]>("inlayHints", doc, (pr) => pr.provideInlayHints?.(doc, range, token));
      return lists.flat().map((h) => ({ pos: C.pos(h.position), label: typeof h.label === "string" ? h.label : h.label.map((x) => x.value).join(""), kind: h.kind, left: !!h.paddingLeft, right: !!h.paddingRight }));
    }
    default:
      return null;
  }
});

// ---- Testing (panel Tests) ---------------------------------------------------------------

rpc.requests.set("tasks/list", () => listTasks(hc));
rpc.requests.set("tests/list", () => Tests.snapshot());
rpc.requests.set("tests/resolve", (p: { key?: string | null; ctl?: string }) => Tests.resolveTests(p.key ?? null, p.ctl));
rpc.requests.set("tests/refresh", (p: { ctl: string }) => Tests.refreshTests(p.ctl));
rpc.requests.set("tests/run", (p: { ctl: string; keys?: string[]; kind?: number }) => Tests.runTests(p.ctl, p.keys ?? [], p.kind ?? 1));
rpc.events.set("tests/cancel", () => Tests.cancelRuns());

// ---- TreeView (panel Ekstensi di sidebar) -------------------------------------------------

rpc.requests.set("tree/children", async (p: { viewId: string; element?: string }) => {
  // Aktivasi dulu: ekstensi baru mendaftarkan provider-nya saat aktif (activationEvents bisa kosong).
  if (!hc.treeProviders.has(p.viewId)) await activateByEvent(`onView:${p.viewId}`);
  const entry = hc.treeProviders.get(p.viewId);
  if (!entry) return [];
  // Saat refresh akar (!p.element), bersihkan cache elemen lama agar referensi objek tidak menumpuk.
  let elements = elementsByKey.get(p.viewId);
  if (!p.element || !elements) {
    elements = new Map<string, unknown>();
    elementsByKey.set(p.viewId, elements);
  }
  const parent = p.element ? elements.get(p.element) : undefined;
  const children = ((await withTimeout(entry.provider.getChildren(parent))) ?? []) as unknown[];
  const out = [];
  for (const el of children) {
    const item = (await withTimeout(entry.provider.getTreeItem(el))) as T.TreeItem & { id?: string; description?: string | boolean; tooltip?: unknown; command?: { command: string; arguments?: unknown[] }; contextValue?: string; iconPath?: unknown; resourceUri?: Uri };
    const label = typeof item.label === "string" ? item.label : item.label?.label ?? "";
    const key: string = item.id ?? `${p.element ?? ""}/${label}/${out.length}`;
    elements.set(key, el);
    out.push({ key, label, description: typeof item.description === "string" ? item.description : undefined, collapsible: item.collapsibleState, command: item.command ? { command: item.command.command, arguments: item.command.arguments } : undefined, contextValue: item.contextValue, tooltip: typeof item.tooltip === "string" ? item.tooltip : (item.tooltip as { value?: string } | undefined)?.value, icon: typeof item.iconPath === "object" && item.iconPath && "id" in item.iconPath ? (item.iconPath as { id: string }).id : undefined, resource: item.resourceUri?.toString() });
  }
  return out;
});
rpc.events.set("tree/clear", (p: { viewId?: string }) => {
  if (p?.viewId) elementsByKey.delete(p.viewId);
  else elementsByKey.clear();
});
const elementsByKey = new Map<string, Map<string, unknown>>();

rpc.requests.set("shutdown", async () => {
  for (const e of hc.extensions.values()) {
    try {
      const mod = (() => {
        try {
          if (!e.manifest.main) return undefined;
          const mainFile = resolveExtMainFile(e);
          return origCreateRequire.call(M, path.join(e.dir, "package.json"))(mainFile) as { deactivate?: () => unknown };
        } catch {
          return undefined;
        }
      })();
      if (e.active) await withTimeout(mod?.deactivate?.(), 2000).catch(() => {});
      for (const s of e.subscriptions.reverse()) try { s?.dispose?.(); } catch { /* abaikan */ }
      e.mementos?.forEach((m) => m.flush());
    } catch {
      /* lanjut */
    }
  }
  return true;
});

if (parentPort) {
  parentPort.on("message", (ev) => rpc.receive(ev?.data as Msg));
  parentPort.on("close", () => origProcessExit(0));
  parentPort.start?.();
} else {
  process.on("message", (m: Msg) => rpc.receive(m));
  process.on("disconnect", () => origProcessExit(0));
}
rpc.notify("ready", { pid: process.pid });
