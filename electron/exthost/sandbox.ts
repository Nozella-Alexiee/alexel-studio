// True Node-level Capability Sandboxing for Extension Host (v3.0.0 Phase 5).
// Wraps Node built-in modules (`fs`, `fs/promises`, `child_process`, `net`, `tls`, `http`, `https`,
// `http2`, `dgram`, `dns`, `os`) per extension ID inside `Module._load` so extensions cannot bypass
// `vscode.*` capability gates (`filesystem`, `network`, `terminal`, `env`).

import path from "node:path";
import { requireCapability, type HostCtx, type LoadedExt } from "./context";

type Capability = "filesystem" | "network" | "terminal" | "env";

const FS_READ_ONLY_PROPS = new Set([
  "readFile",
  "readFileSync",
  "stat",
  "statSync",
  "lstat",
  "lstatSync",
  "readdir",
  "readdirSync",
  "existsSync",
  "access",
  "accessSync",
  "realpath",
  "realpathSync",
  "open",
  "openSync",
  "createReadStream",
]);

const FS_MUTATING_PROPS = new Set([
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "mkdir",
  "mkdirSync",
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
  "chown",
  "chownSync",
  "symlink",
  "symlinkSync",
  "link",
  "linkSync",
  "truncate",
  "truncateSync",
  "createWriteStream",
  "watch",
  "watchFile",
]);

const CHILD_PROCESS_PROPS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);

const NETWORK_MODULES = new Set(["net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises"]);

const OS_SENSITIVE_PROPS = new Set(["userInfo", "networkInterfaces"]);

function normalizeBuiltin(request: string): string {
  return request.startsWith("node:") ? request.slice(5) : request;
}

function isWithinOwnExtensionDirs(hc: HostCtx, ext: LoadedExt, rawTarget: unknown): boolean {
  if (typeof rawTarget !== "string" && !(rawTarget instanceof URL)) return false;
  let target: string;
  try {
    target = rawTarget instanceof URL ? rawTarget.pathname : rawTarget;
  } catch {
    return false;
  }
  const abs = path.resolve(target);
  const allowedRoots = [path.resolve(ext.dir)];
  if (hc.userData) allowedRoots.push(path.resolve(hc.userData, "exthost", ext.id));
  return allowedRoots.some((root) => abs === root || abs.startsWith(root + path.sep));
}

function enforce(hc: HostCtx, ext: LoadedExt, cap: Capability, modName: string, prop: string): void {
  try {
    requireCapability(hc, ext, cap);
  } catch {
    throw new Error(`Permission denied: extension '${ext.id}' lacks '${cap}' capability (blocked at Node module '${modName}.${prop}').`);
  }
}

function wrapFsModule<T extends object>(hc: HostCtx, ext: LoadedExt, modName: string, rawMod: T): T {
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      if (prop === "promises" && "promises" in target) {
        const inner = Reflect.get(target, prop, receiver);
        if (inner && typeof inner === "object") {
          return wrapFsModule(hc, ext, "fs/promises", inner as object);
        }
      }
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof val !== "function") return val;

      if (FS_MUTATING_PROPS.has(prop)) {
        return (...args: unknown[]) => {
          enforce(hc, ext, "filesystem", modName, prop);
          return (val as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      if (FS_READ_ONLY_PROPS.has(prop)) {
        return (...args: unknown[]) => {
          // Allow reading extension's own bundled files/storage; gate all external host/workspace reads.
          if (!isWithinOwnExtensionDirs(hc, ext, args[0])) {
            enforce(hc, ext, "filesystem", modName, prop);
          }
          return (val as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return val;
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
  return new Proxy(rawMod, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof val !== "function") return val;
      if (filter && !filter.has(prop)) return val;
      return (...args: unknown[]) => {
        enforce(hc, ext, cap, modName, prop);
        return (val as (...a: unknown[]) => unknown).apply(target, args);
      };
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
  if (!ext || !rawMod || typeof rawMod !== "object") return rawMod;
  const norm = normalizeBuiltin(request);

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
    wrapped = wrapAllFunctions(hc, ext, "terminal", "child_process", rawMod as object, CHILD_PROCESS_PROPS);
  } else if (NETWORK_MODULES.has(norm)) {
    wrapped = wrapAllFunctions(hc, ext, "network", norm, rawMod as object);
  } else if (norm === "os") {
    wrapped = wrapAllFunctions(hc, ext, "env", "os", rawMod as object, OS_SENSITIVE_PROPS);
  } else {
    return rawMod;
  }

  perExt.set(norm, wrapped);
  return wrapped as T;
}
