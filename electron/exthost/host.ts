// Proses extension host: dijalankan sebagai child process (Node bawaan Electron) oleh main process.
// Memuat ekstensi VS Code yang dipercaya pemakai, menyediakan modul `vscode` (subset), dan
// menjembatani fitur bahasa/UI ke editor lewat RPC. Lihat SECURITY.md soal model kepercayaan.

import { randomBytes } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";

// Prefer direct IPv4 over broken NAT64/DNS64 IPv6 routes for extension HTTP/fetch calls (e.g. GitHub API).
dns.setDefaultResultOrder("ipv4first");
import Module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nodeUtil from "node:util";
import { inspect } from "node:util";
import { BUILTIN_DEFAULTS } from "./builtin";
import { buildApi, buildContext, clearHostApis, runCommand } from "./api";
import { buildNotebookDocument, buildNotebookEditor, lmApi, serializeMcpServerDef, serializeToolResult } from "./api-parity";
import { buildTabGroups, clearSharedEditor, makeHostTerminalObj } from "./api-window";
import { SANDBOX_FILE_PATH, installProcessSandbox, configureSandboxHooks, hasFullUnrestrictedCaps, isBlockedBuiltin, isGatedBuiltin, isPathInsideDir, isWithinOwnExtensionDirs, normalizeBuiltin, tagSandboxWrapper, wrapNodeModuleForExtension } from "./sandbox";
import { languageFromPath } from "./api-workspace";
import { newEvents, requireNetworkDomain, type EditorInfo, type ExtManifest, type HostCtx, type HostTerminalObj, type LoadedExt, type NotebookCellSnapshot, type NotebookDocState, type TabGroupSnapshot } from "./context";
import * as C from "./convert";
import { HostDocument } from "./document";
import { globMatch } from "./glob";
import { Rpc, type Msg } from "./rpc";
import { matchSelector, type DocumentFilter } from "./selector";
import * as T from "./types";
import * as Tests from "./tests";
import { clearTaskProviders, listTasks } from "./tasks";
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
  terminals: new Map(),
  activeTerminalKey: null,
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
      return getCallSites(64).map((c) => ({ fn: c.functionName || "", script: c.scriptName || "" }));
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
  const normSandbox = normCase(SANDBOX_FILE_PATH);
  let sawNodeInternal = false;
  let sawUnknownScript = false;
  let firstNonWrapperFrameSeen = false;
  let directNodeInternal = false;
  // Skip frames 0..2: getStackScripts -> resolveCallerExt -> immediate sandbox wrapper hook (immune to bundler renaming).
  for (let i = 3; i < frames.length; i++) {
    const frame = frames[i];
    const frameFs = frame.script ? normCase(toFsPath(frame.script)) : "";
    if ((frameFs === normSelf || frameFs === normSandbox) && SANDBOX_WRAPPER_FNS.has(frame.fn)) continue;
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
  if (callerExt && isBlockedBuiltin(request, hc, callerExt)) {
    throw new Error(`Permission denied: extension '${callerExt.id}' cannot load restricted module '${request}'.`);
  }
  const loaded = origLoad.call(this, request, parent, isMain);
  return wrapNodeModuleForExtension(hc, callerExt, request, loaded);
}
tagSandboxWrapper(hardenedLoad, "hardenedLoad", registerWrapperName);
lockProp(M, "_load", hardenedLoad);

function hardenedCreateRequire(filename: string | URL): NodeRequire {
  const { ext: callerExt, hasHostFrame } = resolveCallerExt();
  const effExt = callerExt ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
  if (effExt) {
    if (!effExt.dir || !isWithinOwnExtensionDirs(hc, effExt, filename)) {
      throw new Error(`Permission denied: extension '${effExt.id}' cannot call 'Module.createRequire' outside its extension directory.`);
    }
    const targetExt = effExt;
    const rawReq = origCreateRequire.call(M, filename);
    function hostCreateRequireLoader(id: string): unknown {
      if (id === "vscode") return buildApi(hc, targetExt);
      if (isBlockedBuiltin(id, hc, targetExt)) {
        throw new Error(`Permission denied: extension '${targetExt.id}' cannot load restricted module '${id}'.`);
      }
      return wrapNodeModuleForExtension(hc, targetExt, id, rawReq(id));
    }
    tagSandboxWrapper(hostCreateRequireLoader, "hostCreateRequireLoader", registerWrapperName);
    const wrappedReq = hostCreateRequireLoader as NodeRequire;
    if (hasFullUnrestrictedCaps(hc, targetExt)) Object.assign(wrappedReq, rawReq);
    wrappedReq.resolve = rawReq.resolve;
    return wrappedReq;
  }
  return origCreateRequire.call(M, filename);
}
tagSandboxWrapper(hardenedCreateRequire, "hardenedCreateRequire", registerWrapperName);
lockProp(M, "createRequire", hardenedCreateRequire);
configureSandboxHooks({
  origCreateRequire: (filename) => origCreateRequire.call(M, filename),
  buildVscodeApi: (ctx, e) => buildApi(ctx, e),
  registerWrapperName,
});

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
          if (isBlockedBuiltin(norm, hc, effExt)) {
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
      if (isBlockedBuiltin(id, hc, effExt)) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot load restricted module '${id}'.`);
      }
      const mod = origGetBuiltinModule(id);
      return wrapNodeModuleForExtension(hc, effExt, id, mod);
    }
    return origGetBuiltinModule(id);
  }
  tagSandboxWrapper(hardenedGetBuiltinModule, "hardenedGetBuiltinModule", registerWrapperName);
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
  tagSandboxWrapper(hardenedBinding, "hardenedBinding", registerWrapperName);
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
  tagSandboxWrapper(hardenedLinkedBinding, "hardenedLinkedBinding", registerWrapperName);
  lockProp(proc, "_linkedBinding", hardenedLinkedBinding);
}

if (typeof proc.dlopen === "function") {
  const origDlopen = proc.dlopen.bind(proc);
  function hardenedDlopen(mod: unknown, filename: string, flags?: number): unknown {
    const { ext, hasHostFrame } = resolveCallerExt();
    const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
    if (effExt) {
      const ptyDir = process.env.ALEXEL_NODE_PTY;
      const allowedPty =
        !!ptyDir &&
        isPathInsideDir(ptyDir, filename) &&
        (!hc.capabilities || !!hc.capabilities.get(effExt.id.toLowerCase())?.has("terminal"));
      const allowedOwnNative =
        Boolean(effExt.dir) &&
        isWithinOwnExtensionDirs(hc, effExt, filename) &&
        hasFullUnrestrictedCaps(hc, effExt);
      if (!allowedPty && !allowedOwnNative) {
        throw new Error(`Permission denied: extension '${effExt.id}' cannot call 'process.dlopen'.`);
      }
    }
    return origDlopen(mod, filename, flags);
  }
  tagSandboxWrapper(hardenedDlopen, "hardenedDlopen", registerWrapperName);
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
  tagSandboxWrapper(hardenedProcessSend, "hardenedProcessSend", registerWrapperName);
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
  tagSandboxWrapper(hardenedParentPost, "hardenedParentPost", registerWrapperName);
  lockProp(parentPort, "postMessage", hardenedParentPost);
}

const FETCH_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const FETCH_SENSITIVE_HEADERS = ["authorization", "proxy-authorization", "cookie", "x-api-key", "api-key"];
const MAX_FETCH_REDIRECT_HOPS = 5;

const origFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
if (origFetch) {
  async function fetchWithAllowlistRedirects(
    effExt: LoadedExt,
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ): Promise<Response> {
    const requestedRedirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined);
    if (requestedRedirect === "manual" || requestedRedirect === "error") {
      return origFetch!(input, { ...(init ?? {}), redirect: requestedRedirect });
    }
    let currentUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    }
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    let reusableBody: NonNullable<Parameters<typeof fetch>[1]>["body"] | undefined =
      init?.body !== undefined &&
      init.body !== null &&
      (typeof init.body === "string" || init.body instanceof ArrayBuffer || ArrayBuffer.isView(init.body))
        ? init.body
        : undefined;

    for (let hops = 0; ; hops++) {
      const res =
        hops === 0
          ? await origFetch!(input, { ...(init ?? {}), redirect: "manual" })
          : await origFetch!(currentUrl, {
              method,
              headers,
              ...(reusableBody !== undefined ? { body: reusableBody } : {}),
              ...(signal ? { signal } : {}),
              redirect: "manual",
            });
      const loc = FETCH_REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;
      if (!loc) return res;
      await res.body?.cancel().catch(() => {});
      if (hops >= MAX_FETCH_REDIRECT_HOPS) {
        throw new Error(`Fetch redirect limit exceeded (max ${MAX_FETCH_REDIRECT_HOPS} hops).`);
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        throw new Error("Invalid redirect URL in fetch.");
      }
      requireNetworkDomain(hc, effExt, nextUrl, "fetch:redirect");
      if (nextUrl.origin !== new URL(currentUrl).origin) {
        for (const h of FETCH_SENSITIVE_HEADERS) headers.delete(h);
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        reusableBody = undefined;
        headers.delete("content-length");
        headers.delete("content-type");
      }
      currentUrl = nextUrl.toString();
    }
  }

  function hardenedFetch(...args: Parameters<typeof fetch>): ReturnType<typeof fetch> {
    const { ext, hasHostFrame } = resolveCallerExt();
    const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
    if (effExt) {
      try {
        requireNetworkDomain(hc, effExt, args[0], "fetch");
      } catch (e) {
        return Promise.reject(e);
      }
      const patterns = hc.networkAllowlist?.get(effExt.id.toLowerCase());
      if (patterns && patterns.length > 0) {
        return fetchWithAllowlistRedirects(effExt, args[0], args[1]);
      }
    }
    return origFetch!(...args);
  }
  tagSandboxWrapper(fetchWithAllowlistRedirects, "fetchWithAllowlistRedirects", registerWrapperName);
  tagSandboxWrapper(hardenedFetch, "hardenedFetch", registerWrapperName);
  lockProp(globalThis, "fetch", hardenedFetch);
}

const OrigWebSocket = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
if (typeof OrigWebSocket === "function") {
  const HardenedWebSocket = new Proxy(OrigWebSocket, {
    construct(target, argArray, newTarget) {
      const { ext, hasHostFrame } = resolveCallerExt();
      const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
      if (effExt) {
        requireNetworkDomain(hc, effExt, argArray[0], "WebSocket");
      }
      return Reflect.construct(target, argArray, newTarget);
    },
    apply(target, thisArg, argArray) {
      const { ext, hasHostFrame } = resolveCallerExt();
      const effExt = ext ?? (hc.extensions.size > 0 && !hasHostFrame ? UNATTRIBUTED_EXT : null);
      if (effExt) {
        requireNetworkDomain(hc, effExt, argArray[0], "WebSocket");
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
      let mod: { activate?: (ctx: unknown) => unknown; deactivate?: () => unknown } | undefined;
      try {
        mod = req(mainFile) as { activate?: (ctx: unknown) => unknown; deactivate?: () => unknown } | undefined;
      } catch (reqErr) {
        const code = (reqErr as NodeJS.ErrnoException)?.code;
        if (code === "ERR_REQUIRE_ASYNC_MODULE" || code === "ERR_REQUIRE_ESM") {
          const candidates = [mainFile, `${mainFile}.js`, `${mainFile}.mjs`, `${mainFile}.cjs`, path.join(mainFile, "index.js"), path.join(mainFile, "index.mjs")];
          const resolvedMain = candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? mainFile;
          mod = (await import(pathToFileURL(resolvedMain).href)) as { activate?: (ctx: unknown) => unknown; deactivate?: () => unknown };
        } else {
          throw reqErr;
        }
      }
      ext.module = mod;
      ext.context = buildContext(hc, ext);
      ext.exports = typeof mod?.activate === "function" ? await mod.activate(ext.context) : mod;
      ext.active = true;
      hc.log(ext, `activated (${reason}) in ${Date.now() - started} ms`);
      rpc.notify("ui/extensionActivated", { id: ext.id, ms: Date.now() - started });
    } catch (e) {
      const msg = e instanceof Error ? e.stack ?? e.message : e == null ? "ekstensi membatalkan aktivasi tanpa pesan (biasanya kebutuhan eksternal, mis. program yang belum terpasang; lihat pesan kesalahan di atas)" : inspect(e, { depth: 3 });
      const shortMsg = e instanceof Error ? e.message : inspect(e, { depth: 1 }).slice(0, 300);
      hc.log(ext, `activation failed: ${msg}`);
      // Bersihkan registrasi setengah jadi dan jangan coba lagi tiap peristiwa (percobaan kedua akan bentrok "command already exists").
      ext.failed = true;
      ext.failError = shortMsg;
      for (const s of ext.subscriptions.splice(0).reverse()) try { s?.dispose?.(); } catch { /* abaikan */ }
      for (const [k, c] of [...hc.commands]) if (c.ext === ext) hc.commands.delete(k);
      for (const [k, pr] of [...hc.providers]) if (pr.ext === ext) hc.providers.delete(k);
      for (const [k, tr] of [...hc.treeProviders]) if (tr.ext === ext) hc.treeProviders.delete(k);
      for (const [k, wv] of [...hc.webviewViews]) if (wv.ext === ext) hc.webviewViews.delete(k);
      for (const [k, ce] of [...hc.customEditors]) if (ce.ext === ext) hc.customEditors.delete(k);
      hc.diagnostics.delete(ext.id);
      if (hc.fileDecorationProviders) for (const [k, fd] of [...hc.fileDecorationProviders]) if (fd.ext === ext) hc.fileDecorationProviders.delete(k);
      if (hc.authProviders) for (const [k, ap] of [...hc.authProviders]) if (ap.ext === ext) hc.authProviders.delete(k);
      if (hc.debugProviders) for (const [k, dp] of [...hc.debugProviders]) if (dp.ext === ext) hc.debugProviders.delete(k);
      if (hc.scmControllers) for (const [k, sc] of [...hc.scmControllers]) if ((sc as { __ext?: LoadedExt }).__ext === ext) hc.scmControllers.delete(k);
      if (hc.commentControllers) for (const [k, cc] of [...hc.commentControllers]) if ((cc as { __ext?: LoadedExt }).__ext === ext) hc.commentControllers.delete(k);
      if (hc.uriHandlers) for (const [k, u] of [...hc.uriHandlers]) if (u.ext === ext) hc.uriHandlers.delete(k);
      if (hc.lmTools) for (const [k, t] of [...hc.lmTools]) if (t.ext === ext) hc.lmTools.delete(k);
      if (hc.mcpDefProviders) for (const [k, m] of [...hc.mcpDefProviders]) if (m.ext === ext) hc.mcpDefProviders.delete(k);
      if (hc.chatParticipants) for (const [k, p] of [...hc.chatParticipants]) if (p.ext === ext) hc.chatParticipants.delete(k);
      if (hc.docContentProviders) for (const [k, d] of [...hc.docContentProviders]) if (d.ext === ext) hc.docContentProviders.delete(k);
      if (hc.fsProviders) for (const [k, fp] of [...hc.fsProviders]) if (fp.ext === ext) hc.fsProviders.delete(k);
      if (hc.notebookControllers) for (const [k, n] of [...hc.notebookControllers]) if (n.ext === ext) hc.notebookControllers.delete(k);
      if (hc.notebookSerializers) for (const [k, n] of [...hc.notebookSerializers]) if (n.ext === ext) hc.notebookSerializers.delete(k);
      rpc.notify("ui/extensionFailed", { id: ext.id, error: shortMsg });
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

rpc.requests.set("init", (p: { extensions: { id: string; dir: string; manifest: ExtManifest; webviewHost?: string }[]; root: string | null; folders?: string[]; isTrusted?: boolean; userData: string; settings: Record<string, unknown>; core?: Record<string, unknown>; capabilities?: Record<string, string[]>; networkAllowlist?: Record<string, string[]>; webviewHostFallback?: string }) => {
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
  hc.webviewViewMeta?.clear();
  hc.webviewSerializers?.clear();
  hc.customEditors.clear();
  hc.fileDecorationProviders?.clear();
  hc.inputBoxSessions?.clear();
  hc.quickPickSessions?.clear();
  hc.virtualPtys?.clear();
  hc.terminals?.clear();
  hc.activeTerminalKey = null;
  hc.uriHandlers?.clear();
  hc.docContentProviders?.clear();
  hc.fsProviders?.clear();
  hc.lmTools?.clear();
  hc.mcpDefProviders?.clear();
  hc.chatParticipants?.clear();
  hc.notebooks?.clear();
  hc.notebookControllers?.clear();
  hc.notebookSerializers?.clear();
  hc.tabGroups = [];
  hc.visibleEditorUris = [];
  hc.activeNotebookUri = null;
  hc.visibleNotebookUris = [];
  resolvedViews.clear();
  elementsByKey.clear();
  clearTaskProviders();

  hc.root = p.root;
  hc.extraFolders = (p.folders ?? []).filter((f) => f && f !== p.root);
  hc.isTrusted = p.isTrusted !== false;
  hc.userData = p.userData;
  hc.settings = p.settings ?? {};
  hc.core = p.core ?? {};
  hc.webviewHostFallback = typeof p.webviewHostFallback === "string" ? p.webviewHostFallback : undefined;
  if (p.capabilities) {
    hc.capabilities = new Map(Object.entries(p.capabilities).map(([k, v]) => [k.toLowerCase(), new Set(v)]));
  }
  if (p.networkAllowlist && typeof p.networkAllowlist === "object") {
    hc.networkAllowlist = new Map(
      Object.entries(p.networkAllowlist).map(([k, v]) => [
        k.toLowerCase(),
        Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : [],
      ])
    );
  } else {
    hc.networkAllowlist = undefined;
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
rpc.requests.set("capabilities/update", (p: { capabilities?: Record<string, string[]>; networkAllowlist?: Record<string, string[]> }) => {
  if (p.capabilities) {
    hc.capabilities = new Map(Object.entries(p.capabilities).map(([k, v]) => [k.toLowerCase(), new Set(v)]));
  }
  if (p.networkAllowlist && typeof p.networkAllowlist === "object") {
    hc.networkAllowlist = new Map(
      Object.entries(p.networkAllowlist).map(([k, v]) => [
        k.toLowerCase(),
        Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : [],
      ])
    );
  }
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
  const key = canon(p.uri);
  const doc = hc.docs.get(key);
  clearSharedEditor(hc, key);
  if (!doc) return;
  doc.isClosed = true;
  doc.isOpenInEditor = false;
  hc.docs.delete(key);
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

// ---- Stateful QuickInput, Virtual PTY, TabGroups, Notebooks, URI, LM, Chat (v5.0.0) -------

rpc.events.set("exthost/inputBoxEvent", (p: { id: number; type: string; value?: string; buttonIndex?: number }) => {
  hc.inputBoxSessions?.get(p.id)?.handleEvent(p as unknown as Record<string, unknown>);
});
rpc.events.set("exthost/quickPickEvent", (p: { id: number; type: string; value?: string; buttonIndex?: number; indices?: number[] }) => {
  hc.quickPickSessions?.get(p.id)?.handleEvent(p as unknown as Record<string, unknown>);
});

rpc.events.set("pty/virtualInput", (p: { id: number; data?: string }) => {
  hc.virtualPtys?.get(p.id)?.handleInput?.(String(p.data ?? ""));
});
rpc.events.set("pty/virtualResize", (p: { id: number; columns?: number; rows?: number }) => {
  hc.virtualPtys?.get(p.id)?.setDimensions?.({ columns: Number(p.columns) || 100, rows: Number(p.rows) || 24 });
});
rpc.events.set("pty/virtualClose", (p: { id: number }) => {
  const v = hc.virtualPtys?.get(p.id);
  hc.virtualPtys?.delete(p.id);
  v?.close?.();
});

rpc.events.set("host/terminalsChanged", (p: { terminals?: { key: string; name: string; pid?: number; exitCode?: number }[]; activeKey?: string | null }) => {
  if (!hc.terminals) hc.terminals = new Map();
  const prevActiveKey = hc.activeTerminalKey ?? null;
  const incoming = Array.isArray(p?.terminals) ? p.terminals : [];
  const nextKeys = new Set<string>();
  const opened: HostTerminalObj[] = [];
  const closed: HostTerminalObj[] = [];

  for (const snap of incoming) {
    if (!snap || typeof snap.key !== "string" || !snap.key) continue;
    nextKeys.add(snap.key);
    let obj = hc.terminals.get(snap.key);
    if (!obj) {
      obj = makeHostTerminalObj(hc, { key: snap.key, name: snap.name || "Terminal", pid: snap.pid, exitCode: snap.exitCode });
      hc.terminals.set(snap.key, obj);
      opened.push(obj);
    } else {
      if (snap.name) obj.name = snap.name;
      if (typeof snap.pid === "number" && snap.pid > 0) {
        obj.resolveProcessId(snap.pid);
      }
      if (snap.exitCode !== undefined && !obj.exitStatus) {
        obj.exitStatus = { code: snap.exitCode, reason: T.TerminalExitReason.Process };
      }
    }
  }

  for (const [k, obj] of [...hc.terminals.entries()]) {
    if (!nextKeys.has(k)) {
      hc.terminals.delete(k);
      if (!obj.exitStatus) {
        obj.exitStatus = { code: undefined, reason: T.TerminalExitReason.Unknown };
      }
      obj.resolveProcessId(obj.pid);
      closed.push(obj);
    }
  }

  const nextActiveKey = typeof p?.activeKey === "string" && hc.terminals.has(p.activeKey) ? p.activeKey : null;
  hc.activeTerminalKey = nextActiveKey;

  for (const t of opened) hc.events.openTerminal.fire(t);
  for (const t of closed) hc.events.closeTerminal.fire(t);
  if (nextActiveKey !== prevActiveKey) {
    hc.events.activeTerminal.fire(nextActiveKey ? hc.terminals.get(nextActiveKey) : undefined);
  }
});

rpc.events.set("host/tabsChanged", (p: { groups?: TabGroupSnapshot[]; visibleEditors?: { uri: string; viewColumn: number }[] }) => {
  const prevGroups = buildTabGroups(hc.tabGroups ?? []);
  const prevByCol = new Map(prevGroups.map((g) => [g.viewColumn, g]));
  const prevTabs = new Map<string, ReturnType<typeof buildTabGroups>[number]["tabs"][number]>();
  for (const g of prevGroups) {
    for (const t of g.tabs) prevTabs.set(`${g.viewColumn}:${t.id}`, t);
  }
  const prevVisibleKey = JSON.stringify(hc.visibleEditorUris ?? []);

  const nextSnaps: TabGroupSnapshot[] = (p.groups ?? []).map((g) => ({
    viewColumn: g.viewColumn,
    isActive: !!g.isActive,
    tabs: (g.tabs ?? []).map((t) => ({
      ...t,
      uri: t.uri ? canon(t.uri) : undefined,
    })),
  }));
  hc.tabGroups = nextSnaps;

  const nextVisible = (p.visibleEditors ?? []).map((v) => ({ uri: canon(v.uri), viewColumn: v.viewColumn }));
  hc.visibleEditorUris = nextVisible;

  const nextGroups = buildTabGroups(nextSnaps);
  const nextByCol = new Map(nextGroups.map((g) => [g.viewColumn, g]));
  const nextTabs = new Map<string, ReturnType<typeof buildTabGroups>[number]["tabs"][number]>();
  for (const g of nextGroups) {
    for (const t of g.tabs) nextTabs.set(`${g.viewColumn}:${t.id}`, t);
  }

  const openedGroups = nextGroups.filter((g) => !prevByCol.has(g.viewColumn));
  const closedGroups = prevGroups.filter((g) => !nextByCol.has(g.viewColumn));
  const changedGroups = nextGroups.filter((g) => {
    const old = prevByCol.get(g.viewColumn);
    return old && (old.isActive !== g.isActive || old.tabs.length !== g.tabs.length);
  });
  if (openedGroups.length || closedGroups.length || changedGroups.length) {
    hc.events.tabGroupsChanged.fire({ opened: openedGroups, closed: closedGroups, changed: changedGroups });
  }

  const openedTabs: unknown[] = [];
  const closedTabs: unknown[] = [];
  const changedTabs: unknown[] = [];
  for (const [k, t] of nextTabs) {
    const old = prevTabs.get(k);
    if (!old) openedTabs.push(t);
    else if (old.isActive !== t.isActive || old.isDirty !== t.isDirty || old.isPinned !== t.isPinned || old.label !== t.label) {
      changedTabs.push(t);
    }
  }
  for (const [k, t] of prevTabs) {
    if (!nextTabs.has(k)) closedTabs.push(t);
  }
  if (openedTabs.length || closedTabs.length || changedTabs.length) {
    hc.events.tabsChanged.fire({ opened: openedTabs, closed: closedTabs, changed: changedTabs });
  }

  if (JSON.stringify(nextVisible) !== prevVisibleKey) {
    const win = buildApi(hc, null).window as { visibleTextEditors: unknown[] };
    hc.events.visibleEditors.fire(win.visibleTextEditors);
  }
});

rpc.events.set("notebook/open", (p: { uri: string; notebookType?: string; cells?: NotebookCellSnapshot[]; metadata?: Record<string, unknown>; version?: number }) => {
  hc.notebooks ??= new Map();
  const key = canon(p.uri);
  const existing = hc.notebooks.get(key);
  if (existing && !existing.isClosed) {
    existing.cells = p.cells ?? existing.cells;
    existing.metadata = p.metadata ?? existing.metadata;
    existing.version = p.version ?? existing.version + 1;
    buildNotebookDocument(existing);
    return;
  }
  const state: NotebookDocState = {
    uri: Uri.parse(key),
    notebookType: p.notebookType || "jupyter-notebook",
    version: p.version ?? 1,
    isDirty: false,
    isUntitled: key.startsWith("untitled:"),
    isClosed: false,
    metadata: p.metadata ?? {},
    cells: p.cells ?? [],
    doc: {},
  };
  const doc = buildNotebookDocument(state);
  hc.notebooks.set(key, state);
  hc.events.openNotebook.fire(doc);
});

rpc.events.set("notebook/change", (p: { uri: string; cells?: NotebookCellSnapshot[]; metadata?: Record<string, unknown>; version?: number; dirty?: boolean }) => {
  const key = canon(p.uri);
  const state = hc.notebooks?.get(key);
  if (!state || state.isClosed) return;
  if (Array.isArray(p.cells)) state.cells = p.cells;
  if (p.metadata) state.metadata = p.metadata;
  if (typeof p.dirty === "boolean") state.isDirty = p.dirty;
  state.version = p.version ?? state.version + 1;
  buildNotebookDocument(state);
  hc.events.changeNotebook.fire({
    notebook: state.doc,
    metadata: p.metadata,
    contentChanges: [],
    cellChanges: [],
  });
});

rpc.events.set("notebook/close", (p: { uri: string }) => {
  const key = canon(p.uri);
  const state = hc.notebooks?.get(key);
  if (!state) return;
  state.isClosed = true;
  hc.notebooks?.delete(key);
  hc.events.closeNotebook.fire(state.doc);
  if (hc.activeNotebookUri === key) {
    hc.activeNotebookUri = null;
    hc.events.activeNotebookEditor.fire(undefined);
  }
  if (hc.visibleNotebookUris?.includes(key)) {
    hc.visibleNotebookUris = hc.visibleNotebookUris.filter((u) => u !== key);
    hc.events.visibleNotebookEditors.fire(
      hc.visibleNotebookUris.map((u) => buildNotebookEditor(hc, u)).filter(Boolean)
    );
  }
});

rpc.events.set("notebook/active", (p: { uri: string | null; visibleUris?: string[]; selection?: { start: number; end: number } }) => {
  hc.activeNotebookUri = p.uri ? canon(p.uri) : null;
  if (Array.isArray(p.visibleUris)) {
    hc.visibleNotebookUris = p.visibleUris.map(canon);
  } else if (hc.activeNotebookUri) {
    hc.visibleNotebookUris = [hc.activeNotebookUri];
  } else {
    hc.visibleNotebookUris = [];
  }
  const activeEd = hc.activeNotebookUri ? buildNotebookEditor(hc, hc.activeNotebookUri, p.selection) : undefined;
  hc.events.activeNotebookEditor.fire(activeEd);
  hc.events.visibleNotebookEditors.fire(
    (hc.visibleNotebookUris ?? []).map((u) => buildNotebookEditor(hc, u)).filter(Boolean)
  );
});

rpc.requests.set("notebook/executeCells", async (p: { controllerId: string; uri: string; cellIndices: number[] }) => {
  const ctrl = hc.notebookControllers?.get(String(p.controllerId ?? ""));
  if (!ctrl) throw new Error(`Notebook controller '${p.controllerId}' not found`);
  const state = hc.notebooks?.get(canon(p.uri));
  if (!state || state.isClosed) throw new Error(`Notebook '${p.uri}' is not open`);
  const nbDoc = state.doc as { cellAt: (i: number) => unknown };
  const cells = (p.cellIndices ?? []).filter((i) => i >= 0 && i < state.cells.length).map((i) => nbDoc.cellAt(i));
  await ctrl.controller.executeHandler?.(cells, nbDoc, ctrl.controller);
  return { ok: true, count: cells.length };
});

rpc.requests.set("uri/handle", async (p: { extId: string; uri: string }) => {
  const key = String(p?.extId ?? "").trim().toLowerCase();
  const raw = String(p?.uri ?? "").trim();
  if (!key || !raw) return { handled: false, reason: "invalid-params" };
  const ext = [...hc.extensions.values()].find((e) => e.id.toLowerCase() === key);
  if (!ext || ext.failed) return { handled: false, reason: "extension-inactive" };
  if (!ext.active && hasEvent(ext, "onUri")) {
    await activate(ext.id, "onUri");
  }
  if (!ext.active || ext.failed) return { handled: false, reason: "extension-inactive" };
  const entry = hc.uriHandlers?.get(key);
  if (!entry) return { handled: false, reason: "no-uri-handler" };
  const parsed = Uri.parse(raw);
  await entry.handler.handleUri(parsed);
  return { handled: true };
});

rpc.requests.set("lm/listTools", () => {
  return [...(hc.lmTools?.values() ?? [])].map((entry) => ({
    name: entry.name,
    owner: entry.ext?.id,
    displayName: entry.metadata?.displayName ?? entry.name,
    description: entry.metadata?.description ?? "",
    inputSchema: entry.metadata?.inputSchema ?? { type: "object", properties: {} },
    tags: entry.metadata?.tags ?? [],
  }));
});

rpc.requests.set("lm/invokeTool", async (p: { name: string; input?: Record<string, unknown> }) => {
  const res = await lmApi(hc, null).invokeTool(String(p?.name ?? ""), { input: p?.input ?? {} }, token);
  return { ok: true, ...serializeToolResult(res) };
});

rpc.requests.set("lm/getMcpDefinitions", async (p?: { id?: string }) => {
  const out = [];
  for (const entry of hc.mcpDefProviders?.values() ?? []) {
    if (p?.id && entry.id !== p.id) continue;
    try {
      const list = (await withTimeout(entry.provider.provideMcpServerDefinitions?.(token))) as unknown[] | undefined;
      for (const item of list ?? []) {
        const resolved = entry.provider.resolveMcpServerDefinition
          ? await withTimeout(entry.provider.resolveMcpServerDefinition(item, token))
          : item;
        const wire = serializeMcpServerDef(resolved ?? item, entry.id, entry.ext?.id);
        if (wire) out.push(wire);
      }
    } catch (e) {
      hc.log(entry.ext, `getMcpDefinitions (${entry.id}) failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
});

rpc.requests.set("chat/invokeParticipant", async (p: { id: string; prompt: string; command?: string; history?: unknown[]; references?: unknown[] }) => {
  const entry = hc.chatParticipants?.get(String(p?.id ?? ""));
  if (!entry) throw new Error(`Chat participant '${p?.id}' is not registered.`);
  const chunks: { type: string; value: unknown }[] = [];
  const pushChunk = (type: string, value: unknown) => {
    chunks.push({ type, value });
    rpc.notify("ui/chatParticipantChunk", { id: entry.id, type, value });
  };
  const stream = {
    markdown: (v: string | T.MarkdownString) => pushChunk("markdown", typeof v === "string" ? v : v.value),
    anchor: (v: Uri | T.Location, title?: string) => pushChunk("anchor", { uri: v instanceof Uri ? v.toString() : v.uri.toString(), title }),
    button: (cmd: { command: string; title: string; arguments?: unknown[] }) => pushChunk("button", cmd),
    progress: (v: string) => pushChunk("progress", String(v)),
    reference: (v: unknown) => pushChunk("reference", v instanceof Uri ? v.toString() : v),
    filetree: (v: unknown, baseUri: Uri) => pushChunk("filetree", { value: v, baseUri: baseUri.toString() }),
    push: (part: unknown) => {
      if (part instanceof T.ChatResponseMarkdownPart) pushChunk("markdown", part.value.value);
      else if (part instanceof T.ChatResponseProgressPart) pushChunk("progress", part.value);
      else if (part instanceof T.ChatResponseButtonPart) pushChunk("button", part.value);
      else pushChunk("part", part);
    },
  };
  const request = {
    prompt: String(p.prompt ?? ""),
    command: p.command,
    references: p.references ?? [],
    toolReferences: [],
    toolInvocationToken: undefined,
    model: undefined,
  };
  const chatContext = { history: p.history ?? [] };
  const result = await withTimeout(entry.handler(request, chatContext, stream, token), 60_000);
  const markdown = chunks.filter((c) => c.type === "markdown").map((c) => String(c.value)).join("");
  return { id: entry.id, chunks, markdown, result: result ?? {} };
});

/** Cari ekstensi pemilik sebuah viewId dari manifest contributes.views. */
function findViewOwnerExt(viewId: string): LoadedExt | undefined {
  for (const e of hc.extensions.values()) {
    const views = (e.manifest.contributes?.views ?? {}) as Record<string, { id?: string }[]>;
    for (const list of Object.values(views)) {
      if (Array.isArray(list) && list.some((v) => v?.id === viewId)) return e;
    }
  }
  return undefined;
}

/** Tampilan webview di sidebar dibuka pemakai: buat webview-nya lalu serahkan ke provider ekstensi. */
const resolvedViews = new Map<string, number>();
rpc.requests.set("webviewView/resolve", async (p: { viewId: string; title?: string }) => {
  await activateByEvent(`onView:${p.viewId}`);
  const entry = hc.webviewViews.get(p.viewId);
  if (!entry) {
    const owner = findViewOwnerExt(p.viewId);
    if (owner?.failed) {
      throw new Error(`Ekstensi ${owner.id} gagal aktif: ${owner.failError || "lihat Output → Extension Host"}`);
    }
    throw new Error(`Tampilan ${p.viewId} belum terdaftar`);
  }
  const known = resolvedViews.get(p.viewId);
  if (known !== undefined && hc.webviews.has(known)) return { id: known };
  const panel = entry.make(p.title ?? p.viewId);
  const visibility = new T.EventEmitter<void>();
  const view = {
    viewType: p.viewId,
    webview: panel.webview,
    title: p.title,
    description: undefined as string | undefined,
    badge: undefined,
    visible: true,
    onDidChangeVisibility: visibility.event,
    onDidDispose: panel.onDidDispose,
    show: (preserveFocus?: boolean) => rpc.notify("ui/revealView", { viewId: p.viewId, preserveFocus: !!preserveFocus }),
  };
  hc.webviewViewMeta ??= new Map();
  hc.webviewViewMeta.set(p.viewId, { view, onVisible: visibility });
  const id = panel.__id as number;
  resolvedViews.set(p.viewId, id);
  const origWebviewEntry = hc.webviews.get(id);
  if (origWebviewEntry) {
    hc.webviews.set(id, {
      ...origWebviewEntry,
      disposed: () => {
        if (resolvedViews.get(p.viewId) === id) resolvedViews.delete(p.viewId);
        hc.webviewViewMeta?.delete(p.viewId);
        origWebviewEntry.disposed();
      },
      state: (s) => {
        const prevVis = view.visible;
        view.visible = Boolean(s.visible);
        if (prevVis !== view.visible) visibility.fire();
        origWebviewEntry.state(s);
      },
    });
  }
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
    case "semanticTokens": {
      const lists = await collect<{ data?: Uint32Array | number[] }>("semanticTokens", doc, (pr) => pr.provideDocumentSemanticTokens?.(doc, token));
      const first = lists.find((x) => x?.data);
      return first?.data ? { data: Array.from(first.data) } : null;
    }
    case "semanticTokensRange": {
      const range = p.range ? C.toRange(p.range) : new T.Range(0, 0, doc.lineCount, 0);
      const lists = await collect<{ data?: Uint32Array | number[] }>("semanticTokensRange", doc, (pr) => pr.provideDocumentRangeSemanticTokens?.(doc, range, token));
      const first = lists.find((x) => x?.data);
      return first?.data ? { data: Array.from(first.data) } : null;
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
rpc.events.set("auth/sessionsChanged", (p: { providerId?: string; label?: string }) => {
  hc.events.authSessionsChanged?.fire({ provider: { id: p?.providerId ?? "github", label: p?.label ?? "GitHub" } });
});

// ---- TreeView (panel Ekstensi di sidebar) -------------------------------------------------

rpc.requests.set("tree/children", async (p: { viewId: string; element?: string }) => {
  // Aktivasi dulu: ekstensi baru mendaftarkan provider-nya saat aktif (activationEvents bisa kosong).
  if (!hc.treeProviders.has(p.viewId)) await activateByEvent(`onView:${p.viewId}`);
  const entry = hc.treeProviders.get(p.viewId);
  if (!entry) {
    const owner = findViewOwnerExt(p.viewId);
    if (owner?.failed) {
      throw new Error(`Ekstensi ${owner.id} gagal aktif: ${owner.failError || "lihat Output → Extension Host"}`);
    }
    return [];
  }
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
    const rawIcon = item.iconPath;
    const icon =
      typeof rawIcon === "object" && rawIcon && "id" in rawIcon
        ? (rawIcon as { id: string }).id
        : undefined;
    const iconFile =
      typeof rawIcon === "string"
        ? rawIcon
        : rawIcon instanceof Uri
          ? rawIcon.fsPath
          : typeof rawIcon === "object" && rawIcon && "dark" in rawIcon
            ? (() => {
                const pair = rawIcon as { light?: string | Uri; dark?: string | Uri };
                const d = typeof pair.dark === "string" ? pair.dark : pair.dark instanceof Uri ? pair.dark.fsPath : undefined;
                const l = typeof pair.light === "string" ? pair.light : pair.light instanceof Uri ? pair.light.fsPath : undefined;
                return { light: l ?? d, dark: d ?? l };
              })()
            : undefined;
    out.push({ key, label, description: typeof item.description === "string" ? item.description : undefined, collapsible: item.collapsibleState, command: item.command ? { command: item.command.command, arguments: item.command.arguments } : undefined, contextValue: item.contextValue, tooltip: typeof item.tooltip === "string" ? item.tooltip : (item.tooltip as { value?: string } | undefined)?.value, icon, iconFile, resource: item.resourceUri?.toString() });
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
      if (e.active) await withTimeout(e.module?.deactivate?.(), 2000).catch(() => {});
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
