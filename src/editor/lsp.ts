// Shared LSP metadata helpers (server status, URI conversion, root routing) delegating
// runtime LSP sessions to src/editor/monacoLsp.ts.

import { call, isNative } from "../lib/ipc";
import { extname, isInside } from "../lib/paths";

export interface ServerStatus {
  id: string;
  name: string;
  langs: string[];
  available: boolean;
  bundled: boolean;
  install: string | null;
  /** Curated server managed via Settings → Language servers. */
  managed?: boolean;
  version?: string | null;
  extensionIds?: string[];
}

let statusCache: Promise<ServerStatus[]> | null = null;
export function serverStatus(refresh = false): Promise<ServerStatus[]> {
  if (!isNative) return Promise.resolve([]);
  if (!statusCache || refresh) statusCache = call<ServerStatus[]>("lsp_status").catch(() => []);
  return statusCache;
}

/** "/a/b.ts" → "file:///a/b.ts"; "C:/a/b.ts" → "file:///C:/a/b.ts" (drive colon unencoded). */
export const fileUri = (path: string) => {
  const drive = /^[A-Za-z]:\//.test(path);
  const segs = path.split("/").map((seg, i) => (drive && i === 0 ? seg : encodeURIComponent(seg)));
  return "file://" + (drive ? "/" : "") + segs.join("/");
};

/** Inverse of fileUri; tolerates malformed percent escapes and Windows drive encodings. */
export const uriToPath = (uri: string) => {
  const raw = uri.replace(/^file:\/\//, "");
  let p = raw;
  try {
    p = decodeURIComponent(raw);
  } catch {
    /* keep raw URI when server sends unencoded '%' */
  }
  const m = /^\/([A-Za-z]):\//.exec(p);
  return m ? m[1].toUpperCase() + p.slice(2) : p;
};

export function languageIdFor(path: string, langId: string): string {
  const ext = extname(path);
  if (langId === "ts") return ext === "tsx" ? "typescriptreact" : "typescript";
  if (langId === "js") return ext === "jsx" ? "javascriptreact" : "javascript";
  return ({ py: "python", php: "php", rs: "rust", go: "go", c: "c", cpp: "cpp", css: "css" } as Record<string, string>)[langId] ?? langId;
}

/** Select the most specific workspace root (primary or extraRoots) containing `path`. */
export function rootForPath(path: string, root: string | null, extraRoots: string[] = []): string | null {
  const roots = root ? [root, ...extraRoots] : extraRoots;
  return (
    roots
      .filter((r) => r && isInside(r, path) && path !== r)
      .sort((a, b) => b.length - a.length)[0] ?? null
  );
}

export interface WorkspaceSymbol {
  name: string;
  kind: string;
  container?: string;
  path: string;
  line: number;
  col: number;
}

/** Search symbols across all running Monaco LSP servers (`workspace/symbol`). */
export async function workspaceSymbols(query: string): Promise<WorkspaceSymbol[]> {
  try {
    const { monacoWorkspaceSymbols } = await import("./monacoLsp");
    return (await monacoWorkspaceSymbols(query)).slice(0, 200);
  } catch {
    return [];
  }
}

/** Stop all running Monaco LSP servers when switching or closing a project. */
export async function stopAllLsp(): Promise<void> {
  try {
    const { stopAllMonacoLsp } = await import("./monacoLsp");
    await stopAllMonacoLsp();
  } catch {
    /* monacoLsp unavailable in headless Node tests */
  }
}
