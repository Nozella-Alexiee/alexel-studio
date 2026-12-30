// True Node-level Capability Sandboxing for Extension Host (v3.0.0 Phase 5).
// Wraps Node built-in modules (`fs`, `fs/promises`, `child_process`, `net`, `tls`, `http`, `https`,
// `http2`, `dgram`, `dns`, `os`, `module`, `async_hooks`) per extension ID and blocks escape modules
// (`worker_threads`, `vm`, `inspector`, `v8`, `cluster`, `repl`, `diagnostics_channel`, `trace_events`, `wasi`)
// so extensions cannot bypass `vscode.*` capability gates (`filesystem`, `network`, `terminal`, `env`).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireCapability, requireNetworkDomain, type HostCtx, type LoadedExt } from "./context";

type Capability = "filesystem" | "network" | "terminal" | "env";

const IS_WIN = process.platform === "win32";
export const SANDBOX_FILE_PATH = __filename;

export function tagSandboxWrapper(fn: object, tag: string, register?: (name: string) => void): void {
  const unique = `__alexel_sb_${tag}`;
  try {
    Object.defineProperty(fn, "name", { value: unique, configurable: true });
  } catch {
    /* ignore */
  }
  register?.(unique);
}

/** Built-in modules completely blocked for extension code (escape / cross-realm / native inspection). */
const BLOCKED_MODULES = new Set([
  "worker_threads",
  "vm",
  "inspector",
  "inspector/promises",
  "v8",
  "cluster",
  "repl",
  "diagnostics_channel",
  "trace_events",
  "wasi",
  "sqlite",
]);

/** Non-I/O constructors / pure helpers on `fs` that do not touch the filesystem by themselves. */
const FS_SAFE_NON_IO = new Set(["Dir", "Dirent", "Stats", "_toUnixTimestamp"]);

/** Read-only path-based `fs` / `fs/promises` methods: allowed within extension's own dir, gated elsewhere. */
const FS_READ_ONLY_PROPS = new Set([
  "readFile",
  "readFileSync",
  "stat",
  "statSync",
  "lstat",
  "lstatSync",
  "readdir",
  "readdirSync",
  "exists",
  "existsSync",
  "access",
  "accessSync",
  "realpath",
  "realpathSync",
  "readlink",
  "readlinkSync",
  "opendir",
  "opendirSync",
  "openAsBlob",
  "statfs",
  "statfsSync",
  "createReadStream",
  "ReadStream",
  "FileReadStream",
]);

/** Open methods: read-only only if flags don't request write/create/truncate/append AND target is in own dir. */
const FS_OPEN_PROPS = new Set(["open", "openSync"]);

/** Mutating, FD-based, glob, or watcher `fs` methods: always require `'filesystem'` capability. */
const FS_MUTATING_OR_GATED_PROPS = new Set([
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "mkdir",
  "mkdirSync",
  "mkdtemp",
  "mkdtempSync",
  "mkdtempDisposable",
  "mkdtempDisposableSync",
  "rm",
  "rmSync",
  "rmdir",
  "rmdirSync",
  "unlink",
  "unlinkSync",
  "rename",
  "renameSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "chmod",
  "chmodSync",
  "lchmod",
  "lchmodSync",
  "fchmod",
  "fchmodSync",
  "chown",
  "chownSync",
  "lchown",
  "lchownSync",
  "fchown",
  "fchownSync",
  "fdatasync",
  "fdatasyncSync",
  "fstat",
  "fstatSync",
  "fsync",
  "fsyncSync",
  "ftruncate",
  "ftruncateSync",
  "futimes",
  "futimesSync",
  "utimes",
  "utimesSync",
  "lutimes",
  "lutimesSync",
  "symlink",
  "symlinkSync",
  "link",
  "linkSync",
  "truncate",
  "truncateSync",
  "createWriteStream",
  "WriteStream",
  "FileWriteStream",
  "Utf8Stream",
  "watch",
  "watchFile",
  "unwatchFile",
  "glob",
  "globSync",
  "read",
  "readSync",
  "readv",
  "readvSync",
  "write",
  "writeSync",
  "writev",
  "writevSync",
  "close",
  "closeSync",
]);

const CHILD_PROCESS_PROPS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
  "ChildProcess",
]);

const NETWORK_MODULES = new Set(["net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises"]);

const OS_SENSITIVE_PROPS = new Set(["userInfo", "networkInterfaces"]);

const ASYNC_HOOKS_BLOCKED_PROPS = new Set(["createHook", "executionAsyncResource"]);

/** Built-in modules exempt from unconditional block only when an extension holds all 4 capabilities and no network allowlist. */
const FULL_CAP_EXEMPT_MODULES = new Set([
  "worker_threads",
  "vm",
  "diagnostics_channel",
  "v8",
  "sqlite",
  "wasi",
]);

const MODULE_BLOCKED_PROPS = new Set([
  "_load",
  "register",
  "registerHooks",
  "syncBuiltinESMExports",
  "runMain",
  "_initPaths",
  "_nodeModulePaths",
  "_resolveLookupPaths",
  "_findPath",
  "_preloadModules",
  "enableCompileCache",
  "flushCompileCache",
]);

const MODULE_HIDDEN_INTERNALS = new Set(["_cache", "_pathCache", "_extensions", "globalPaths"]);

export function normalizeBuiltin(request: string): string {
  const clean = request.split(/[?#]/)[0];
  return clean.startsWith("node:") ? clean.slice(5) : clean;
}

export function hasFullUnrestrictedCaps(hc: HostCtx, ext: LoadedExt | null): boolean {
  if (!ext) return true;
  if (ext.id === "<unattributed>") return false;
  const allowlist = hc.networkAllowlist?.get(ext.id.toLowerCase());
  if (allowlist && allowlist.length > 0) return false;
  if (!hc.capabilities) return true;
  const caps = hc.capabilities.get(ext.id.toLowerCase());
  if (!caps) return false;
  return caps.has("filesystem") && caps.has("network") && caps.has("terminal") && caps.has("env");
}

/**
 * Extensions with all four capabilities and no network allowlist restriction already hold
 * full process/network/fs/env access, so allowing `node:worker_threads`, `node:vm`,
 * `node:v8`, `node:diagnostics_channel`, and `node:sqlite` introduces no privilege escalation
 * while unblocking official AI extensions (Claude Code, Cline, pino/thread-stream, LSP workers).
 * Restricted, untrusted, or allowlist-constrained extensions remain strictly blocked.
 */
export function canLoadWorkerThreads(hc: HostCtx, ext: LoadedExt | null): boolean {
  return hasFullUnrestrictedCaps(hc, ext);
}

export function isBlockedBuiltin(request: string, hc?: HostCtx, ext?: LoadedExt | null): boolean {
  const norm = normalizeBuiltin(request);
  if (FULL_CAP_EXEMPT_MODULES.has(norm) && hc && ext && hasFullUnrestrictedCaps(hc, ext)) {
    return false;
  }
  return BLOCKED_MODULES.has(norm);
}

export function isGatedBuiltin(request: string): boolean {
  const norm = normalizeBuiltin(request);
  return norm === "fs" || norm === "fs/promises" || norm === "child_process" || NETWORK_MODULES.has(norm) || norm === "os" || norm === "module" || norm === "async_hooks";
}

function normCase(p: string): string {
  return IS_WIN ? p.toLowerCase() : p;
}

function resolveRealWithAncestor(p: string): string | null {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    let cur = abs;
    const tail: string[] = [];
    for (let i = 0; i < 64; i++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {
        /* continue walking up */
      }
    }
    return abs;
  }
}

export function isPathInsideDir(dir: string, targetPath: string): boolean {
  if (!dir) return false;
  const realDir = resolveRealWithAncestor(dir);
  const realTarget = resolveRealWithAncestor(targetPath);
  if (!realDir || !realTarget) return false;
  const a = normCase(realTarget);
  const b = normCase(realDir);
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

export function isWithinOwnExtensionDirs(hc: HostCtx, ext: LoadedExt, rawTarget: unknown, allowWorkspace = false): boolean {
  let target: string;
  if (typeof rawTarget === "string") {
    if (rawTarget.startsWith("file:")) {
      try {
        target = fileURLToPath(rawTarget);
      } catch {
        return false;
      }
    } else {
      target = rawTarget;
    }
  } else if (rawTarget instanceof URL) {
    if (rawTarget.protocol !== "file:") return false;
    try {
      target = fileURLToPath(rawTarget);
    } catch {
      return false;
    }
  } else {
    return false;
  }
  const allowedRoots: string[] = [];
  if (ext.dir) allowedRoots.push(ext.dir);
  if (hc.userData && ext.id && ext.id !== "<unattributed>") {
    allowedRoots.push(path.join(hc.userData, "exthost", ext.id));
  }
  if (allowWorkspace && (!hc.capabilities || hc.capabilities.get(ext.id.toLowerCase())?.has("filesystem"))) {
    if (hc.root) allowedRoots.push(hc.root);
    for (const f of hc.extraFolders ?? []) allowedRoots.push(f);
  }
  return allowedRoots.some((root) => isPathInsideDir(root, target));
}

function isReadOnlyOpenFlag(flags: unknown): boolean {
  if (flags === undefined || flags === null) return true;
  if (typeof flags === "string") return flags === "r" || flags === "rs" || flags === "sr";
  if (typeof flags === "number") {
    const writeBits = (fs.constants.O_WRONLY ?? 1) | (fs.constants.O_RDWR ?? 2) | (fs.constants.O_CREAT ?? 0) | (fs.constants.O_TRUNC ?? 0) | (fs.constants.O_APPEND ?? 0);
    return (flags & writeBits) === 0;
  }
  return false;
}

function enforce(hc: HostCtx, ext: LoadedExt, cap: Capability, modName: string, prop: string): void {
  try {
    requireCapability(hc, ext, cap);
  } catch {
    throw new Error(`Permission denied: extension '${ext.id}' lacks '${cap}' capability (blocked at Node module '${modName}.${prop}').`);
  }
}

const PROMISIFY_CUSTOM = Symbol.for("nodejs.util.promisify.custom");

function wrapCallable<F extends (...args: unknown[]) => unknown>(
  fn: F,
  guard: (args: unknown[]) => void,
  asyncReject = false,
  wrapPromisify = true
): F {
  const rawCustom = wrapPromisify ? (fn as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] : undefined;
  const hasCustom = typeof rawCustom === "function";
  const wrappedCustom = hasCustom
    ? wrapCallable(rawCustom as (...a: unknown[]) => unknown, guard, true, false)
    : null;
  // Fresh target avoids JS Proxy invariant errors when `util.promisify.custom` is non-configurable on `fn`.
  const proxyTarget = hasCustom
    ? (Object.defineProperty(
        function (this: unknown, ...args: unknown[]) {
          return Reflect.apply(fn, this, args);
        },
        "name",
        { value: fn.name, configurable: true }
      ) as unknown as F)
    : fn;

  return new Proxy(proxyTarget, {
    get(target, prop, receiver) {
      if (prop === PROMISIFY_CUSTOM && wrappedCustom) return wrappedCustom;
      if (hasCustom) {
        const v = Reflect.get(fn, prop, fn);
        return typeof v === "function" ? v.bind(fn) : v;
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      return Reflect.has(hasCustom ? fn : target, prop);
    },
    apply(_target, thisArg, argArray) {
      if (asyncReject) {
        try {
          guard(argArray);
        } catch (e) {
          return Promise.reject(e);
        }
        return Reflect.apply(fn, thisArg, argArray);
      }
      guard(argArray);
      return Reflect.apply(fn, thisArg, argArray);
    },
    construct(_target, argArray, newTarget) {
      guard(argArray);
      return Reflect.construct(fn as unknown as new (...a: unknown[]) => object, argArray, newTarget === proxyTarget ? fn : newTarget);
    },
  });
}

function wrapFsModule<T extends object>(hc: HostCtx, ext: LoadedExt, modName: string, rawMod: T): T {
  const isAsyncMod = modName === "fs/promises";
  const fnCache = new Map<string, unknown>();
  let wrappedPromises: unknown = null;
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      if (prop === "promises" && "promises" in target) {
        if (!wrappedPromises) {
          const inner = Reflect.get(target, prop, receiver);
          if (inner && typeof inner === "object") {
            wrappedPromises = wrapFsModule(hc, ext, "fs/promises", inner as object);
          }
        }
        return wrappedPromises ?? Reflect.get(target, prop, receiver);
      }
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof val !== "function") return val;
      if (FS_SAFE_NON_IO.has(prop)) return val;

      const cached = fnCache.get(prop);
      if (cached) return cached;

      const asyncProp = isAsyncMod || prop === "openAsBlob";
      let wrapped: unknown;
      if (FS_OPEN_PROPS.has(prop)) {
        wrapped = wrapCallable(
          val as (...a: unknown[]) => unknown,
          (args) => {
            if (!isReadOnlyOpenFlag(args[1]) || !isWithinOwnExtensionDirs(hc, ext, args[0])) {
              enforce(hc, ext, "filesystem", modName, prop);
            }
          },
          asyncProp
        );
      } else if (FS_READ_ONLY_PROPS.has(prop)) {
        const base = wrapCallable(
          val as (...a: unknown[]) => unknown,
          (args) => {
            if (!isWithinOwnExtensionDirs(hc, ext, args[0])) {
              enforce(hc, ext, "filesystem", modName, prop);
            }
          },
          asyncProp
        );
        if ((prop === "realpathSync" || prop === "realpath") && typeof (val as unknown as { native?: unknown }).native === "function") {
          const nativeFn = wrapCallable(
            (val as unknown as { native: (...a: unknown[]) => unknown }).native,
            (args) => {
              if (!isWithinOwnExtensionDirs(hc, ext, args[0])) {
                enforce(hc, ext, "filesystem", modName, `${prop}.native`);
              }
            },
            asyncProp
          );
          wrapped = new Proxy(base, {
            get(t, p, r) {
              if (p === "native") return nativeFn;
              return Reflect.get(t, p, r);
            },
          });
        } else {
          wrapped = base;
        }
      } else if (FS_MUTATING_OR_GATED_PROPS.has(prop) || typeof val === "function") {
        // Default-gate any unknown future `fs` function with `'filesystem'`
        wrapped = wrapCallable(
          val as (...a: unknown[]) => unknown,
          () => {
            enforce(hc, ext, "filesystem", modName, prop);
          },
          asyncProp
        );
      } else {
        wrapped = val;
      }

      fnCache.set(prop, wrapped);
      return wrapped;
    },
  });
}

const NETWORK_OUTBOUND_METHODS: Record<string, Set<string>> = {
  http: new Set(["request", "get", "ClientRequest"]),
  https: new Set(["request", "get", "ClientRequest"]),
  http2: new Set(["connect"]),
  net: new Set(["connect", "createConnection"]),
  tls: new Set(["connect", "createConnection"]),
  dns: new Set(["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTlsa", "resolveTxt", "reverse"]),
  "dns/promises": new Set(["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTlsa", "resolveTxt", "reverse"]),
};

function enforceNetworkAllowlistForCall(hc: HostCtx, ext: LoadedExt, modName: string, prop: string, args: unknown[]): void {
  const patterns = hc.networkAllowlist?.get(ext.id.toLowerCase());
  if (!patterns || patterns.length === 0) return;
  const methods = NETWORK_OUTBOUND_METHODS[modName];
  if (!methods || !methods.has(prop)) return;

  if (modName === "http" || modName === "https") {
    const a0 = args[0];
    const a1 = args[1];
    requireNetworkDomain(hc, ext, a0, `${modName}.${prop}`);
    if (a1 && typeof a1 === "object" && !Array.isArray(a1) && ("hostname" in a1 || "host" in a1)) {
      requireNetworkDomain(hc, ext, a1, `${modName}.${prop}`);
    }
    return;
  }
  if (modName === "http2") {
    requireNetworkDomain(hc, ext, args[0], `${modName}.${prop}`);
    return;
  }
  if (modName === "net" || modName === "tls") {
    if (typeof args[0] === "number") {
      const host = typeof args[1] === "string" ? args[1] : "localhost";
      requireNetworkDomain(hc, ext, host, `${modName}.${prop}`);
    } else {
      const a0 = args[0];
      if (a0 && typeof a0 === "object" && !("hostname" in a0) && !("host" in a0) && !("servername" in a0) && "port" in a0) {
        requireNetworkDomain(hc, ext, "localhost", `${modName}.${prop}`);
      } else {
        requireNetworkDomain(hc, ext, a0, `${modName}.${prop}`);
        if (a0 && typeof a0 === "object" && "servername" in a0 && typeof (a0 as { servername?: unknown }).servername === "string") {
          requireNetworkDomain(hc, ext, (a0 as { servername: string }).servername, `${modName}.${prop}`);
        }
      }
    }
    return;
  }
  if (modName === "dns" || modName === "dns/promises") {
    requireNetworkDomain(hc, ext, args[0], `${modName}.${prop}`);
  }
}

function wrapDgramSocket(hc: HostCtx, ext: LoadedExt, sock: unknown): unknown {
  if (!sock || typeof sock !== "object") return sock;
  const s = sock as {
    send?: (...a: unknown[]) => unknown;
    connect?: (...a: unknown[]) => unknown;
    disconnect?: (...a: unknown[]) => unknown;
  };
  let connectedHost: string | null = null;
  if (typeof s.connect === "function") {
    const origConnect = s.connect.bind(s);
    s.connect = (...cArgs: unknown[]) => {
      enforce(hc, ext, "network", "dgram", "Socket.connect");
      const host = typeof cArgs[1] === "string" && cArgs[1].trim() ? cArgs[1] : "localhost";
      requireNetworkDomain(hc, ext, host, "dgram.Socket.connect");
      connectedHost = host;
      return origConnect(...cArgs);
    };
  }
  if (typeof s.disconnect === "function") {
    const origDisconnect = s.disconnect.bind(s);
    s.disconnect = (...dArgs: unknown[]) => {
      connectedHost = null;
      return origDisconnect(...dArgs);
    };
  }
  if (typeof s.send === "function") {
    const origSend = s.send.bind(s);
    s.send = (...sArgs: unknown[]) => {
      enforce(hc, ext, "network", "dgram", "Socket.send");
      let targetHost: string | null;
      if (typeof sArgs[1] === "number" && typeof sArgs[2] === "number") {
        if (typeof sArgs[3] === "number") {
          targetHost = typeof sArgs[4] === "string" && sArgs[4].trim() ? sArgs[4] : "localhost";
        } else {
          targetHost = connectedHost;
        }
      } else if (typeof sArgs[1] === "number") {
        targetHost = typeof sArgs[2] === "string" && sArgs[2].trim() ? sArgs[2] : "localhost";
      } else {
        targetHost = connectedHost;
      }
      requireNetworkDomain(hc, ext, targetHost, "dgram.Socket.send");
      return origSend(...sArgs);
    };
  }
  return sock;
}

function wrapNetworkModule<T extends object>(hc: HostCtx, ext: LoadedExt, modName: string, rawMod: T): T {
  const isAsyncMod = modName === "dns/promises";
  const fnCache = new Map<string, unknown>();
  let wrappedPromises: unknown = null;
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      if (modName === "dns" && prop === "promises" && "promises" in target) {
        if (!wrappedPromises) {
          const inner = Reflect.get(target, prop, receiver);
          if (inner && typeof inner === "object") {
            wrappedPromises = wrapNetworkModule(hc, ext, "dns/promises", inner as object);
          }
        }
        return wrappedPromises ?? Reflect.get(target, prop, receiver);
      }
      const val = Reflect.get(target, prop, receiver);
      if ((modName === "http" || modName === "https") && prop === "globalAgent" && val && typeof val === "object") {
        const cachedAgent = fnCache.get(prop);
        if (cachedAgent) return cachedAgent;
        const netMod = modName === "https" ? "tls" : "net";
        const wrappedGlobalAgent = new Proxy(val as object, {
          get(aTarget, aProp, aReceiver) {
            const aVal = Reflect.get(aTarget, aProp, aReceiver);
            if (aProp === "createConnection" && typeof aVal === "function") {
              return (...cArgs: unknown[]) => {
                enforce(hc, ext, "network", modName, "globalAgent.createConnection");
                enforceNetworkAllowlistForCall(hc, ext, netMod, "createConnection", cArgs);
                return (aVal as (...a: unknown[]) => unknown).apply(aTarget, cArgs);
              };
            }
            if (aProp === "addRequest" && typeof aVal === "function") {
              return (req: unknown, options: unknown, ...rest: unknown[]) => {
                enforce(hc, ext, "network", modName, "globalAgent.addRequest");
                if (options && typeof options === "object") {
                  enforceNetworkAllowlistForCall(hc, ext, netMod, "createConnection", [options]);
                }
                return (aVal as (...a: unknown[]) => unknown).apply(aTarget, [req, options, ...rest]);
              };
            }
            return typeof aVal === "function" ? (aVal as (...a: unknown[]) => unknown).bind(aTarget) : aVal;
          },
        });
        fnCache.set(prop, wrappedGlobalAgent);
        return wrappedGlobalAgent;
      }
      if (typeof prop !== "string" || typeof val !== "function") return val;
      const cached = fnCache.get(prop);
      if (cached) return cached;

      if ((modName === "net" || modName === "tls") && (prop === "Socket" || prop === "TLSSocket")) {
        const SocketCtor = val as new (...a: unknown[]) => { connect?: (...a: unknown[]) => unknown };
        const wrappedCtor: typeof SocketCtor = new Proxy(SocketCtor, {
          construct(t, argArray, newTarget): InstanceType<typeof SocketCtor> {
            enforce(hc, ext, "network", modName, prop);
            const sock = Reflect.construct(t, argArray, newTarget === wrappedCtor ? t : newTarget) as InstanceType<typeof SocketCtor>;
            if (sock && typeof sock.connect === "function") {
              const origConnect = sock.connect.bind(sock);
              sock.connect = (...cArgs: unknown[]) => {
                enforce(hc, ext, "network", modName, `${prop}.connect`);
                enforceNetworkAllowlistForCall(hc, ext, modName, "connect", cArgs);
                return origConnect(...cArgs);
              };
            }
            return sock;
          },
          apply(t, thisArg, argArray) {
            enforce(hc, ext, "network", modName, prop);
            return Reflect.apply(t as unknown as (...a: unknown[]) => unknown, thisArg, argArray);
          },
          get(t, p, r) {
            if (p === "prototype") {
              const proto = Reflect.get(t, p, r) as object;
              return new Proxy(proto, {
                get(pt, pp, pr) {
                  const pv = Reflect.get(pt, pp, pr);
                  if (pp === "connect" && typeof pv === "function") {
                    return function (this: unknown, ...cArgs: unknown[]) {
                      enforce(hc, ext, "network", modName, `${prop}.prototype.connect`);
                      enforceNetworkAllowlistForCall(hc, ext, modName, "connect", cArgs);
                      return (pv as (...a: unknown[]) => unknown).apply(this, cArgs);
                    };
                  }
                  return pv;
                },
              });
            }
            return Reflect.get(t, p, r);
          },
        });
        fnCache.set(prop, wrappedCtor);
        return wrappedCtor;
      }

      if ((modName === "http" || modName === "https") && prop === "Agent") {
        const AgentCtor = val as new (...a: unknown[]) => { createConnection?: (...a: unknown[]) => unknown };
        const netMod = modName === "https" ? "tls" : "net";
        const wrappedCtor: typeof AgentCtor = new Proxy(AgentCtor, {
          construct(t, argArray, newTarget): InstanceType<typeof AgentCtor> {
            enforce(hc, ext, "network", modName, prop);
            const agent = Reflect.construct(t, argArray, newTarget === wrappedCtor ? t : newTarget) as InstanceType<typeof AgentCtor>;
            if (agent && typeof agent.createConnection === "function") {
              const origCreateConn = agent.createConnection.bind(agent);
              agent.createConnection = (...cArgs: unknown[]) => {
                enforce(hc, ext, "network", modName, "Agent.createConnection");
                enforceNetworkAllowlistForCall(hc, ext, netMod, "createConnection", cArgs);
                return origCreateConn(...cArgs);
              };
            }
            return agent;
          },
          apply(t, thisArg, argArray) {
            enforce(hc, ext, "network", modName, prop);
            return Reflect.apply(t as unknown as (...a: unknown[]) => unknown, thisArg, argArray);
          },
          get(t, p, r) {
            if (p === "prototype") {
              const proto = Reflect.get(t, p, r) as object;
              return new Proxy(proto, {
                get(pt, pp, pr) {
                  const pv = Reflect.get(pt, pp, pr);
                  if ((pp === "createConnection" || pp === "addRequest") && typeof pv === "function") {
                    return function (this: unknown, ...cArgs: unknown[]) {
                      enforce(hc, ext, "network", modName, `Agent.prototype.${String(pp)}`);
                      if (pp === "createConnection") enforceNetworkAllowlistForCall(hc, ext, netMod, "createConnection", cArgs);
                      return (pv as (...a: unknown[]) => unknown).apply(this, cArgs);
                    };
                  }
                  return pv;
                },
              });
            }
            return Reflect.get(t, p, r);
          },
        });
        fnCache.set(prop, wrappedCtor);
        return wrappedCtor;
      }

      if (modName === "dgram" && prop === "createSocket") {
        const origCreateSocket = val as (...a: unknown[]) => unknown;
        const wrappedCreate = (...args: unknown[]) => {
          enforce(hc, ext, "network", "dgram", "createSocket");
          const sock = origCreateSocket.apply(target, args);
          return wrapDgramSocket(hc, ext, sock);
        };
        fnCache.set(prop, wrappedCreate);
        return wrappedCreate;
      }

      if (modName === "dgram" && prop === "Socket") {
        const DgramCtor = val as new (...a: unknown[]) => object;
        const wrappedCtor: typeof DgramCtor = new Proxy(DgramCtor, {
          construct(t, argArray, newTarget): InstanceType<typeof DgramCtor> {
            enforce(hc, ext, "network", "dgram", "Socket");
            const sock = Reflect.construct(t, argArray, newTarget === wrappedCtor ? t : newTarget);
            return wrapDgramSocket(hc, ext, sock) as InstanceType<typeof DgramCtor>;
          },
          apply(t, thisArg, argArray) {
            enforce(hc, ext, "network", "dgram", "Socket");
            return wrapDgramSocket(hc, ext, Reflect.apply(t as unknown as (...a: unknown[]) => unknown, thisArg, argArray));
          },
        });
        fnCache.set(prop, wrappedCtor);
        return wrappedCtor;
      }

      if ((modName === "dns" || modName === "dns/promises") && prop === "Resolver") {
        const ResolverCtor = val as new (...a: unknown[]) => Record<string, unknown>;
        const wrappedCtor: typeof ResolverCtor = new Proxy(ResolverCtor, {
          construct(t, argArray, newTarget): InstanceType<typeof ResolverCtor> {
            enforce(hc, ext, "network", modName, "Resolver");
            const inst = Reflect.construct(t, argArray, newTarget === wrappedCtor ? t : newTarget) as Record<string, unknown>;
            const proto = Object.getPrototypeOf(inst) as Record<string, unknown> | null;
            const propNames = new Set<string>([
              ...Object.getOwnPropertyNames(inst),
              ...(proto ? Object.getOwnPropertyNames(proto) : []),
            ]);
            for (const name of propNames) {
              if (!name.startsWith("resolve") && name !== "reverse") continue;
              const origFn = inst[name];
              if (typeof origFn !== "function") continue;
              inst[name] = wrapCallable(
                (origFn as (...a: unknown[]) => unknown).bind(inst),
                (rArgs) => {
                  enforce(hc, ext, "network", modName, `Resolver.${name}`);
                  requireNetworkDomain(hc, ext, rArgs[0], `${modName}.Resolver.${name}`);
                },
                isAsyncMod
              );
            }
            return inst as InstanceType<typeof ResolverCtor>;
          },
          apply(t, thisArg, argArray) {
            enforce(hc, ext, "network", modName, "Resolver");
            return Reflect.apply(t as unknown as (...a: unknown[]) => unknown, thisArg, argArray);
          },
        });
        fnCache.set(prop, wrappedCtor);
        return wrappedCtor;
      }

      const wrapped = wrapCallable(
        val as (...a: unknown[]) => unknown,
        (args) => {
          enforce(hc, ext, "network", modName, prop);
          enforceNetworkAllowlistForCall(hc, ext, modName, prop, args);
        },
        isAsyncMod
      );
      fnCache.set(prop, wrapped);
      return wrapped;
    },
  });
}

const INITIAL_HOST_PATH = process.env.PATH || process.env.Path || "";
let cachedSystemNode: string | null | undefined;

/**
 * Locate a standalone system `node` binary (distinct from Electron's `process.execPath`)
 * so `child_process.fork()` works inside packaged Electron builds where the `RunAsNode` fuse is disabled.
 */
export function findSystemNodeBinary(pathEnv: string = INITIAL_HOST_PATH): string | null {
  const sep = IS_WIN ? ";" : ":";
  const candidates = IS_WIN ? ["node.exe"] : ["node"];
  const extraDirs = IS_WIN
    ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs")]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  const dirs = [...pathEnv.split(sep), ...extraDirs].filter(Boolean);
  const seen = new Set<string>();
  let realSelf: string;
  try {
    realSelf = fs.realpathSync(process.execPath);
  } catch {
    realSelf = process.execPath;
  }
  for (const dir of dirs) {
    const key = normCase(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const bin of candidates) {
      const full = path.join(dir, bin);
      try {
        if (!fs.statSync(full).isFile()) continue;
        if (!IS_WIN) fs.accessSync(full, fs.constants.X_OK);
        const realFull = (() => {
          try {
            return fs.realpathSync(full);
          } catch {
            return full;
          }
        })();
        if (realSelf && normCase(realFull) === normCase(realSelf)) continue;
        return full;
      } catch {
        /* continue */
      }
    }
  }
  return null;
}

/**
 * Emulate `child_process.fork()` using `spawn(nodeBin, [...execArgv, modulePath, ...args], { ...opts, stdio })`
 * with an IPC channel so extensions (e.g. ESLint / vscode-languageclient) work when Electron's `RunAsNode` fuse is off.
 */
export function forkViaSpawn(
  rawSpawn: (...a: unknown[]) => unknown,
  nodeBin: string,
  modulePath: string | URL,
  argsOrOpts?: readonly string[] | Record<string, unknown>,
  maybeOpts?: Record<string, unknown>
): unknown {
  let args: string[];
  let opts: Record<string, unknown>;
  if (Array.isArray(argsOrOpts)) {
    args = argsOrOpts.map(String);
    opts = maybeOpts && typeof maybeOpts === "object" ? { ...maybeOpts } : {};
  } else if (argsOrOpts && typeof argsOrOpts === "object") {
    args = [];
    opts = { ...argsOrOpts };
  } else {
    args = [];
    opts = {};
  }

  const resolvedModule = modulePath instanceof URL ? fileURLToPath(modulePath) : String(modulePath);
  const execArgv = Array.isArray(opts.execArgv) ? opts.execArgv.map(String) : [];
  const silent = Boolean(opts.silent);

  let stdio: unknown;
  if (opts.stdio !== undefined) {
    if (typeof opts.stdio === "string") {
      stdio = [opts.stdio, opts.stdio, opts.stdio, "ipc"];
    } else if (Array.isArray(opts.stdio)) {
      const arr = [...opts.stdio];
      if (!arr.includes("ipc")) arr.push("ipc");
      stdio = arr;
    } else {
      stdio = opts.stdio;
    }
  } else if (silent) {
    stdio = ["pipe", "pipe", "pipe", "ipc"];
  } else if ((process as { parentPort?: unknown }).parentPort) {
    stdio = ["ignore", "pipe", "pipe", "ipc"];
  } else {
    stdio = ["inherit", "inherit", "inherit", "ipc"];
  }

  const spawnOpts: Record<string, unknown> = { ...opts, stdio };
  delete spawnOpts.execPath;
  delete spawnOpts.execArgv;
  delete spawnOpts.silent;
  if (IS_WIN && spawnOpts.windowsHide === undefined) {
    spawnOpts.windowsHide = true;
  }
  if (spawnOpts.env && typeof spawnOpts.env === "object") {
    const cleanEnv: Record<string, unknown> = { ...(spawnOpts.env as Record<string, unknown>) };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;
    spawnOpts.env = cleanEnv;
  }

  return rawSpawn(nodeBin, [...execArgv, resolvedModule, ...args], spawnOpts);
}

const extChildPids = new WeakMap<LoadedExt, Set<number>>();

function trackChildProcess(ext: LoadedExt, result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const cp = result as { pid?: unknown; once?: (ev: string, cb: () => void) => unknown };
  const pid = typeof cp.pid === "number" && Number.isInteger(cp.pid) && cp.pid > 0 ? cp.pid : 0;
  if (!pid) return result;
  let set = extChildPids.get(ext);
  if (!set) {
    set = new Set();
    extChildPids.set(ext, set);
  }
  set.add(pid);
  if (typeof cp.once === "function") {
    const drop = () => set!.delete(pid);
    cp.once("exit", drop);
    cp.once("close", drop);
    cp.once("error", drop);
  }
  return result;
}

function wrapChildProcessModule<T extends object>(hc: HostCtx, ext: LoadedExt, rawMod: T): T {
  const fnCache = new Map<string, unknown>();
  const rawSpawn = Reflect.get(rawMod, "spawn") as ((...a: unknown[]) => unknown) | undefined;
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof val !== "function") return val;
      if (!CHILD_PROCESS_PROPS.has(prop)) return val;
      const cached = fnCache.get(prop);
      if (cached) return cached;
      if (prop === "ChildProcess") {
        const CpCtor = val as new (...a: unknown[]) => { spawn?: (...a: unknown[]) => unknown };
        const wrappedCp: typeof CpCtor = new Proxy(CpCtor, {
          construct(t, argArray, newTarget) {
            enforce(hc, ext, "terminal", "child_process", "ChildProcess");
            const inst = Reflect.construct(t, argArray, newTarget === wrappedCp ? t : newTarget) as InstanceType<typeof CpCtor>;
            if (inst && typeof inst.spawn === "function") {
              const origSpawn = inst.spawn.bind(inst);
              inst.spawn = (...sArgs: unknown[]) => {
                enforce(hc, ext, "terminal", "child_process", "ChildProcess.spawn");
                return trackChildProcess(ext, origSpawn(...sArgs));
              };
            }
            return inst;
          },
          get(t, p, r) {
            if (p === "prototype") {
              const proto = Reflect.get(t, p, r) as object;
              return new Proxy(proto, {
                get(pt, pp, pr) {
                  const pv = Reflect.get(pt, pp, pr);
                  if (pp === "spawn" && typeof pv === "function") {
                    return wrapCallable(pv as (...a: unknown[]) => unknown, () => {
                      enforce(hc, ext, "terminal", "child_process", "ChildProcess.prototype.spawn");
                    });
                  }
                  return pv;
                },
              });
            }
            return Reflect.get(t, p, r);
          },
        });
        fnCache.set(prop, wrappedCp);
        return wrappedCp;
      }
      if (prop === "fork" && typeof rawSpawn === "function") {
        const wrappedFork = wrapCallable(
          ((modulePath: unknown, argsOrOpts?: unknown, maybeOpts?: unknown) => {
            const opts = Array.isArray(argsOrOpts) ? (maybeOpts as Record<string, unknown> | undefined) : (argsOrOpts as Record<string, unknown> | undefined);
            const explicitExec = typeof opts?.execPath === "string" && opts.execPath ? opts.execPath : undefined;
            const isElectronDefault = Boolean(process.versions?.electron) && (!explicitExec || explicitExec === process.execPath);
            if (isElectronDefault) {
              if (!cachedSystemNode) cachedSystemNode = findSystemNodeBinary();
              if (!cachedSystemNode) {
                throw new Error("Node.js runtime ('node') was not found in PATH. Install Node.js to run extensions that use child_process.fork().");
              }
              return trackChildProcess(ext, forkViaSpawn(rawSpawn.bind(target), cachedSystemNode, modulePath as string | URL, argsOrOpts as readonly string[] | Record<string, unknown> | undefined, maybeOpts as Record<string, unknown> | undefined));
            }
            return trackChildProcess(ext, (val as (...a: unknown[]) => unknown).call(target, modulePath, argsOrOpts, maybeOpts));
          }) as (...a: unknown[]) => unknown,
          () => {
            enforce(hc, ext, "terminal", "child_process", "fork");
          }
        );
        fnCache.set(prop, wrappedFork);
        return wrappedFork;
      }
      if ((prop === "spawn" || prop === "execFile" || prop === "spawnSync" || prop === "execFileSync") && process.versions?.electron) {
        const rewriteExecArgs = (args: unknown[]): unknown[] => {
          const [command, argsOrOpts, maybeOpts] = args;
          const hasArgsArr = Array.isArray(argsOrOpts);
          const opts = (hasArgsArr ? maybeOpts : argsOrOpts) as Record<string, unknown> | undefined;
          const envObj = opts && typeof opts === "object" ? (opts.env as Record<string, unknown> | undefined) : undefined;
          const runAsNode = envObj && typeof envObj === "object" ? envObj["ELECTRON_RUN_AS_NODE"] : undefined;
          if (command === process.execPath && runAsNode && runAsNode !== "0" && runAsNode !== "false") {
            if (!cachedSystemNode) cachedSystemNode = findSystemNodeBinary();
            if (cachedSystemNode) {
              const cleanEnv = { ...envObj };
              delete cleanEnv.ELECTRON_RUN_AS_NODE;
              const nextOpts = { ...opts, env: cleanEnv };
              const tail = args.slice(hasArgsArr ? 3 : 2);
              return hasArgsArr ? [cachedSystemNode, argsOrOpts, nextOpts, ...tail] : [cachedSystemNode, nextOpts, ...tail];
            }
          }
          return args;
        };
        const innerRunAsNode = ((...args: unknown[]) => {
          const nextArgs = rewriteExecArgs(args);
          const res = (val as (...a: unknown[]) => unknown).apply(target, nextArgs);
          return prop === "spawn" || prop === "execFile" ? trackChildProcess(ext, res) : res;
        }) as (...a: unknown[]) => unknown;
        const customRun = (val as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM];
        if (typeof customRun === "function") {
          const wrappedCustomRun = (...args: unknown[]) => {
            const nextArgs = rewriteExecArgs(args);
            const p = (customRun as (...a: unknown[]) => unknown).apply(target, nextArgs);
            if (p && typeof p === "object" && "child" in p) {
              trackChildProcess(ext, (p as { child: unknown }).child);
            }
            return p;
          };
          Object.defineProperty(innerRunAsNode, PROMISIFY_CUSTOM, { value: wrappedCustomRun, configurable: true });
        }
        const wrappedRunAsNode = wrapCallable(innerRunAsNode, () => {
          enforce(hc, ext, "terminal", "child_process", prop);
        });
        fnCache.set(prop, wrappedRunAsNode);
        return wrappedRunAsNode;
      }
      const inner = ((...a: unknown[]) => {
        const res = (val as (...args: unknown[]) => unknown).apply(target, a);
        return prop.endsWith("Sync") ? res : trackChildProcess(ext, res);
      }) as (...a: unknown[]) => unknown;
      const customFn = (val as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM];
      if (typeof customFn === "function") {
        const wrappedCustom = (...args: unknown[]) => {
          const p = (customFn as (...a: unknown[]) => unknown).apply(target, args);
          if (p && typeof p === "object" && "child" in p) {
            trackChildProcess(ext, (p as { child: unknown }).child);
          }
          return p;
        };
        Object.defineProperty(inner, PROMISIFY_CUSTOM, { value: wrappedCustom, configurable: true });
      }
      const wrapped = wrapCallable(inner, () => {
        enforce(hc, ext, "terminal", "child_process", prop);
      });
      fnCache.set(prop, wrapped);
      return wrapped;
    },
  });
}

function wrapAllFunctions<T extends object>(
  hc: HostCtx,
  ext: LoadedExt,
  cap: Capability,
  modName: string,
  rawMod: T,
  filter?: Set<string>
): T {
  const fnCache = new Map<string, unknown>();
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof val !== "function") return val;
      if (filter && !filter.has(prop)) return val;
      const cached = fnCache.get(prop);
      if (cached) return cached;
      const wrapped = wrapCallable(val as (...a: unknown[]) => unknown, () => {
        enforce(hc, ext, cap, modName, prop);
      });
      fnCache.set(prop, wrapped);
      return wrapped;
    },
  });
}

function wrapBlockedProps<T extends object>(
  ext: LoadedExt,
  modName: string,
  rawMod: T,
  blockedFns: Set<string>,
  hiddenProps?: Set<string>
): T {
  const fnCache = new Map<string, unknown>();
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && hiddenProps?.has(prop)) return undefined;
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string") return val;
      if (blockedFns.has(prop) && typeof val === "function") {
        let wrapped = fnCache.get(prop);
        if (!wrapped) {
          wrapped = () => {
            throw new Error(`Permission denied: extension '${ext.id}' cannot call '${modName}.${prop}'.`);
          };
          fnCache.set(prop, wrapped);
        }
        return wrapped;
      }
      return val;
    },
  });
}

export interface SandboxHooks {
  origCreateRequire?: (filename: string | URL) => NodeRequire;
  buildVscodeApi?: (hc: HostCtx, ext: LoadedExt | null) => unknown;
  registerWrapperName?: (name: string) => void;
}

let sandboxHooks: SandboxHooks = {};
export function configureSandboxHooks(hooks: SandboxHooks): void {
  sandboxHooks = { ...sandboxHooks, ...hooks };
}

function wrapModuleBuiltin<T extends object>(hc: HostCtx, ext: LoadedExt, rawMod: T): T {
  const rawCreateRequire = sandboxHooks.origCreateRequire ?? (Reflect.get(rawMod, "createRequire") as ((filename: string | URL) => NodeRequire) | undefined);
  let wrappedCreateRequire: ((filename: string | URL) => NodeRequire) | undefined;
  if (typeof rawCreateRequire === "function") {
    function sandboxedModuleCreateRequire(filename: string | URL): NodeRequire {
      if (!ext.dir || !isWithinOwnExtensionDirs(hc, ext, filename)) {
        throw new Error(`Permission denied: extension '${ext.id}' cannot call 'module.createRequire' outside its extension directory.`);
      }
      const rawReq = rawCreateRequire!(filename);
      function sandboxedCreateRequireLoader(id: string): unknown {
        if (id === "vscode" && sandboxHooks.buildVscodeApi) {
          return sandboxHooks.buildVscodeApi(hc, ext);
        }
        if (isBlockedBuiltin(id, hc, ext)) {
          throw new Error(`Permission denied: extension '${ext.id}' cannot load restricted module '${id}'.`);
        }
        const loaded = rawReq(id);
        return wrapNodeModuleForExtension(hc, ext, id, loaded);
      }
      tagSandboxWrapper(sandboxedCreateRequireLoader, "sandboxedCreateRequireLoader", sandboxHooks.registerWrapperName);
      const wrappedReq = sandboxedCreateRequireLoader as NodeRequire;
      if (hasFullUnrestrictedCaps(hc, ext)) Object.assign(wrappedReq, rawReq);
      wrappedReq.resolve = rawReq.resolve;
      return wrappedReq;
    }
    tagSandboxWrapper(sandboxedModuleCreateRequire, "sandboxedModuleCreateRequire", sandboxHooks.registerWrapperName);
    wrappedCreateRequire = sandboxedModuleCreateRequire;
  }

  const blockedFns = new Map<string, (...args: unknown[]) => never>();
  const isFullTrust = hasFullUnrestrictedCaps(hc, ext);
  const fullTrustAllowedModProps = new Set(["_nodeModulePaths", "_findPath", "_resolveLookupPaths"]);
  // Use a clean shadow target so non-configurable read-only properties locked on Node's `Module`
  // (`createRequire`, `_load`, `register`, `registerHooks`) never trigger JS Proxy invariant TypeErrors.
  function ModuleShadow() {}
  const shadow = ModuleShadow as unknown as T;
  return new Proxy(shadow, {
    get(_target, prop, receiver) {
      if (!isFullTrust && typeof prop === "string" && MODULE_HIDDEN_INTERNALS.has(prop)) return undefined;
      if (prop === "createRequire" && wrappedCreateRequire) return wrappedCreateRequire;
      if (prop === "Module") return receiver;
      if (typeof prop === "string" && MODULE_BLOCKED_PROPS.has(prop) && !(isFullTrust && fullTrustAllowedModProps.has(prop))) {
        let stub = blockedFns.get(prop);
        if (!stub) {
          stub = () => {
            throw new Error(`Permission denied: extension '${ext.id}' cannot call 'node:module.${prop}'.`);
          };
          blockedFns.set(prop, stub);
        }
        return stub;
      }
      return Reflect.get(rawMod, prop, rawMod);
    },
    has(_target, prop) {
      if (!isFullTrust && typeof prop === "string" && MODULE_HIDDEN_INTERNALS.has(prop)) return false;
      return Reflect.has(rawMod, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(rawMod).filter((k) => isFullTrust || !(typeof k === "string" && MODULE_HIDDEN_INTERNALS.has(k)));
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (!isFullTrust && typeof prop === "string" && MODULE_HIDDEN_INTERNALS.has(prop)) return undefined;
      const desc = Reflect.getOwnPropertyDescriptor(rawMod, prop);
      if (!desc) return undefined;
      const value =
        prop === "createRequire" && wrappedCreateRequire
          ? wrappedCreateRequire
          : prop === "Module"
            ? rawMod
            : typeof prop === "string" && MODULE_BLOCKED_PROPS.has(prop) && !(isFullTrust && fullTrustAllowedModProps.has(prop))
              ? (() => {
                  let stub = blockedFns.get(prop);
                  if (!stub) {
                    stub = () => {
                      throw new Error(`Permission denied: extension '${ext.id}' cannot call 'node:module.${prop}'.`);
                    };
                    blockedFns.set(prop, stub);
                  }
                  return stub;
                })()
              : desc.value;
      return { ...desc, value, configurable: true, writable: desc.writable };
    },
    apply(_target, thisArg, argArray) {
      if (typeof rawMod === "function") return Reflect.apply(rawMod as (...a: unknown[]) => unknown, thisArg, argArray);
      throw new TypeError("Module is not callable");
    },
    construct(_target, argArray, newTarget) {
      if (typeof rawMod === "function") {
        return Reflect.construct(rawMod as new (...a: unknown[]) => object, argArray, newTarget === shadow ? (rawMod as new (...a: unknown[]) => object) : newTarget);
      }
      throw new TypeError("Module is not a constructor");
    },
  });
}

const sandboxCache = new WeakMap<LoadedExt, Map<string, unknown>>();

/**
 * Return a capability-sandboxed proxy of a Node built-in module for a specific extension.
 * If the request is not a gated built-in or the caller is the host itself (`ext === null`),
 * returns `rawMod` untouched.
 */
export function wrapNodeModuleForExtension<T>(hc: HostCtx, ext: LoadedExt | null, request: string, rawMod: T): T {
  if (!ext || !rawMod || (typeof rawMod !== "object" && typeof rawMod !== "function")) return rawMod;
  const norm = normalizeBuiltin(request);
  if (isBlockedBuiltin(request, hc, ext)) {
    throw new Error(`Permission denied: extension '${ext.id}' cannot load restricted module '${request}'.`);
  }

  let perExt = sandboxCache.get(ext);
  if (!perExt) {
    perExt = new Map();
    sandboxCache.set(ext, perExt);
  }
  if (perExt.has(norm)) return perExt.get(norm) as T;

  let wrapped: unknown;
  if (norm === "fs" || norm === "fs/promises") {
    wrapped = wrapFsModule(hc, ext, norm, rawMod as object);
  } else if (norm === "child_process") {
    wrapped = wrapChildProcessModule(hc, ext, rawMod as object);
  } else if (NETWORK_MODULES.has(norm)) {
    wrapped = wrapNetworkModule(hc, ext, norm, rawMod as object);
  } else if (norm === "os") {
    wrapped = wrapAllFunctions(hc, ext, "env", "os", rawMod as object, OS_SENSITIVE_PROPS);
  } else if (norm === "module") {
    wrapped = wrapModuleBuiltin(hc, ext, rawMod as object);
  } else if (norm === "async_hooks") {
    if (hasFullUnrestrictedCaps(hc, ext)) return rawMod;
    wrapped = wrapBlockedProps(ext, "node:async_hooks", rawMod as object, ASYNC_HOOKS_BLOCKED_PROPS);
  } else {
    return rawMod;
  }

  perExt.set(norm, wrapped);
  return wrapped as T;
}

const HIDDEN_ENV_KEYS = new Set(["ALEXEL_WEBVIEW_SECRET", "NOZEL_WEBVIEW_SECRET"]);

/** Node runtime flags safe to expose read-only to non-inspect `node:` internal frames on behalf of extensions lacking `'env'`. */
const NODE_RUNTIME_ENV_KEYS = new Set([
  "NODE_DEBUG",
  "NODE_ENV",
  "NO_COLOR",
  "FORCE_COLOR",
  "NODE_DISABLE_COLORS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_EXTRA_CA_CERTS",
  "TZ",
  "LC_ALL",
  "LANG",
  "TERM",
  "COLORTERM",
  "UV_THREADPOOL_SIZE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

export interface CallerResolution {
  ext: LoadedExt | null;
  hasHostFrame: boolean;
  isNodeInternalOnly?: boolean;
  directNodeInternal?: boolean;
}

/**
 * Wrap `process.env` with a Proxy enforcing `'env'` capability (and always hiding `ALEXEL_WEBVIEW_SECRET` / `NOZEL_WEBVIEW_SECRET`)
 * and block `process.kill`, `process.exit`, `process.abort`, `process.chdir` from extension frames.
 */
export function installProcessSandbox(
  hc: HostCtx,
  unattributedExt: LoadedExt,
  resolveCaller: () => CallerResolution,
  registerWrapperName: (name: string) => void,
  lockProp: (obj: object, prop: string, value: unknown) => void,
  targetProc: NodeJS.Process = process
): { origExit: (code?: number) => never } {
  const rawEnv = targetProc.env;
  const isHiddenEnvKey = (prop: string | symbol): boolean =>
    typeof prop === "string" && HIDDEN_ENV_KEYS.has(prop.toUpperCase());
  const hasEnvCapability = (ext: LoadedExt): boolean =>
    !hc.capabilities || (hc.capabilities.get(ext.id.toLowerCase())?.has("env") ?? false);

  function resolveEnvCaller(): { ext: LoadedExt | null; directNodeInternal: boolean } {
    const { ext, hasHostFrame, isNodeInternalOnly, directNodeInternal } = resolveCaller();
    if (ext) return { ext, directNodeInternal: !!directNodeInternal };
    if (hasHostFrame || isNodeInternalOnly) return { ext: null, directNodeInternal: !!directNodeInternal };
    return { ext: hc.extensions.size > 0 ? unattributedExt : null, directNodeInternal: !!directNodeInternal };
  }

  function envProxyGet(_target: NodeJS.ProcessEnv, prop: string | symbol) {
    const { ext: effExt, directNodeInternal } = resolveEnvCaller();
    if (effExt) {
      if (directNodeInternal && !hasEnvCapability(effExt)) {
        if (typeof prop === "string" && NODE_RUNTIME_ENV_KEYS.has(prop) && !isHiddenEnvKey(prop)) {
          return Reflect.get(rawEnv, prop, rawEnv);
        }
        return undefined;
      }
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return undefined;
    } else if (isHiddenEnvKey(prop)) {
      return undefined;
    }
    return Reflect.get(rawEnv, prop, rawEnv);
  }
  function envProxyHas(_target: NodeJS.ProcessEnv, prop: string | symbol) {
    const { ext: effExt, directNodeInternal } = resolveEnvCaller();
    if (effExt) {
      if (directNodeInternal && !hasEnvCapability(effExt)) {
        if (typeof prop === "string" && NODE_RUNTIME_ENV_KEYS.has(prop) && !isHiddenEnvKey(prop)) {
          return Reflect.has(rawEnv, prop);
        }
        return false;
      }
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return false;
    } else if (isHiddenEnvKey(prop)) {
      return false;
    }
    return Reflect.has(rawEnv, prop);
  }
  function envProxyOwnKeys() {
    const { ext: effExt, directNodeInternal } = resolveEnvCaller();
    if (effExt) {
      if (directNodeInternal && !hasEnvCapability(effExt)) {
        return Reflect.ownKeys(rawEnv).filter((k) => typeof k === "string" && (NODE_RUNTIME_ENV_KEYS.has(k) || k.toUpperCase() === "PATH") && !isHiddenEnvKey(k));
      }
      requireCapability(hc, effExt, "env");
      return Reflect.ownKeys(rawEnv).filter((k) => !isHiddenEnvKey(k));
    }
    return Reflect.ownKeys(rawEnv).filter((k) => !isHiddenEnvKey(k));
  }
  function envProxyGetOwnPropertyDescriptor(_target: NodeJS.ProcessEnv, prop: string | symbol) {
    const { ext: effExt, directNodeInternal } = resolveEnvCaller();
    if (effExt) {
      if (directNodeInternal && !hasEnvCapability(effExt)) {
        if (typeof prop !== "string" || (!NODE_RUNTIME_ENV_KEYS.has(prop) && prop.toUpperCase() !== "PATH") || isHiddenEnvKey(prop)) {
          return undefined;
        }
        const desc = Reflect.getOwnPropertyDescriptor(rawEnv, prop);
        return desc ? { ...desc, configurable: true } : undefined;
      }
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return undefined;
    } else if (isHiddenEnvKey(prop)) {
      return undefined;
    }
    const desc = Reflect.getOwnPropertyDescriptor(rawEnv, prop);
    return desc ? { ...desc, configurable: true } : undefined;
  }
  function envProxySet(_target: NodeJS.ProcessEnv, prop: string | symbol, value: unknown) {
    const { ext: effExt } = resolveEnvCaller();
    if (effExt) {
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return false;
    }
    return Reflect.set(rawEnv, prop, value, rawEnv);
  }
  function envProxyDeleteProperty(_target: NodeJS.ProcessEnv, prop: string | symbol) {
    const { ext: effExt } = resolveEnvCaller();
    if (effExt) {
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return false;
    }
    return Reflect.deleteProperty(rawEnv, prop);
  }
  function envProxyDefineProperty(_target: NodeJS.ProcessEnv, prop: string | symbol, descriptor: PropertyDescriptor) {
    const { ext: effExt } = resolveEnvCaller();
    if (effExt) {
      requireCapability(hc, effExt, "env");
      if (isHiddenEnvKey(prop)) return false;
    }
    return Reflect.defineProperty(rawEnv, prop, descriptor);
  }

  for (const [fn, tag] of [
    [resolveEnvCaller, "resolveEnvCaller"],
    [envProxyGet, "envProxyGet"],
    [envProxyHas, "envProxyHas"],
    [envProxyOwnKeys, "envProxyOwnKeys"],
    [envProxyGetOwnPropertyDescriptor, "envProxyGetOwnPropertyDescriptor"],
    [envProxySet, "envProxySet"],
    [envProxyDeleteProperty, "envProxyDeleteProperty"],
    [envProxyDefineProperty, "envProxyDefineProperty"],
  ] as const) {
    tagSandboxWrapper(fn, tag, registerWrapperName);
  }

  // Use a blank target object so Node's C++ `util.inspect` (`getProxyDetails`) cannot unwrap `rawEnv`.
  const envProxy = new Proxy({} as NodeJS.ProcessEnv, {
    get: envProxyGet,
    has: envProxyHas,
    ownKeys: envProxyOwnKeys,
    getOwnPropertyDescriptor: envProxyGetOwnPropertyDescriptor,
    set: envProxySet,
    deleteProperty: envProxyDeleteProperty,
    defineProperty: envProxyDefineProperty,
  });
  lockProp(targetProc, "env", envProxy);

  const origExit = targetProc.exit.bind(targetProc) as (code?: number) => never;

  const origKill = targetProc.kill.bind(targetProc);
  function hardenedProcessKill(pid: number, signal?: string | number): true {
    const { ext, hasHostFrame } = resolveCaller();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      const targetPid = Number(pid);
      const isDangerousTarget =
        !Number.isInteger(targetPid) ||
        targetPid === 0 ||
        targetPid === -1 ||
        Math.abs(targetPid) === process.pid ||
        Math.abs(targetPid) === process.ppid;
      const owned = ext ? extChildPids.get(ext) : undefined;
      const ownsTarget = Boolean(owned && (owned.has(targetPid) || (targetPid < 0 && owned.has(-targetPid))));
      const canKillChild =
        Boolean(ext) &&
        ext!.id !== "<unattributed>" &&
        !isDangerousTarget &&
        ownsTarget &&
        (!hc.capabilities || Boolean(hc.capabilities.get(ext!.id.toLowerCase())?.has("terminal")));
      if (!canKillChild) {
        throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process.kill'.`);
      }
    }
    return origKill(pid, signal);
  }
  tagSandboxWrapper(hardenedProcessKill, "hardenedProcessKill", registerWrapperName);
  lockProp(targetProc, "kill", hardenedProcessKill);

  function hardenedProcessExit(code?: number): never {
    const { ext, hasHostFrame } = resolveCaller();
    if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
      throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process.exit'.`);
    }
    return origExit(code);
  }
  tagSandboxWrapper(hardenedProcessExit, "hardenedProcessExit", registerWrapperName);
  lockProp(targetProc, "exit", hardenedProcessExit);

  if (typeof targetProc.abort === "function") {
    const origAbort = targetProc.abort.bind(targetProc);
    function hardenedProcessAbort(): never {
      const { ext, hasHostFrame } = resolveCaller();
      if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
        throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process.abort'.`);
      }
      return origAbort();
    }
    tagSandboxWrapper(hardenedProcessAbort, "hardenedProcessAbort", registerWrapperName);
    lockProp(targetProc, "abort", hardenedProcessAbort);
  }

  if (typeof targetProc.chdir === "function") {
    const origChdir = targetProc.chdir.bind(targetProc);
    const makeHardenedChdir = (impl: (directory: string) => void) => {
      function hardenedProcessChdir(directory: string): void {
        const { ext, hasHostFrame } = resolveCaller();
        if (ext || (hc.extensions.size > 0 && !hasHostFrame)) {
          throw new Error(`Permission denied: extension '${ext?.id ?? "<unattributed>"}' cannot call 'process.chdir'.`);
        }
        return impl.call(targetProc, directory);
      }
      tagSandboxWrapper(hardenedProcessChdir, "hardenedProcessChdir", registerWrapperName);
      return hardenedProcessChdir;
    };
    // Non-configurable accessor: still blocks every extension call to `process.chdir()`,
    // while letting libraries like `graceful-fs` wrap `process.chdir` + `Object.setPrototypeOf(process.chdir, prev)`
    // without hitting `TypeError: Cyclic __proto__ value` from a silent failed write on a frozen property.
    let currentChdir = makeHardenedChdir(origChdir);
    Object.defineProperty(targetProc, "chdir", {
      get() {
        return currentChdir;
      },
      set(next: unknown) {
        if (typeof next === "function") {
          currentChdir = makeHardenedChdir(next as (directory: string) => void);
        }
      },
      configurable: false,
      enumerable: true,
    });
  }

  return { origExit };
}
