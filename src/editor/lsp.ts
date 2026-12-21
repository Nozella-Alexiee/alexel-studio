// Klien LSP di renderer: satu LSPClient per (server, folder project), transport lewat IPC.
// Memberi autocomplete, hover, signature help, go-to-definition (F12), rename (F2),
// format (⇧⌥F), dan diagnostik asli yang masuk ke panel Masalah.

import { LSPClient, LSPPlugin, Workspace, jumpToDefinition, languageServerExtensions, type Transport, type WorkspaceFile } from "@codemirror/lsp-client";
import { Prec, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import DOMPurify from "dompurify";
import * as A from "../app/actions";
import * as docs from "./documents";
import { call, isNative, on } from "../lib/ipc";
import { extname, isInside } from "../lib/paths";
import { getState, setProblemsFrom, type Problem } from "../state/store";
import { tl } from "../i18n";
import { answerServerRequest } from "./lspShim";
import { SEMANTIC_TOKEN_TYPES } from "./semanticTokens";

// Kapabilitas klien tambahan yang tidak dikirim @codemirror/lsp-client secara bawaan.
// Tanpa ini server seperti typescript-language-server tidak membuat provider CodeLens,
// inlay hint, document highlight, semantic tokens, atau code action.
const EXTRA_CLIENT_CAPABILITIES = {
  workspace: {
    configuration: true,
    workspaceFolders: true,
    didChangeConfiguration: { dynamicRegistration: false },
    codeLens: { refreshSupport: true },
    inlayHint: { refreshSupport: true },
    semanticTokens: { refreshSupport: true },
    workspaceEdit: { documentChanges: true },
  },
  textDocument: {
    codeLens: { dynamicRegistration: false },
    inlayHint: { dynamicRegistration: false },
    documentHighlight: { dynamicRegistration: false },
    typeHierarchy: { dynamicRegistration: false },
    semanticTokens: {
      dynamicRegistration: false,
      requests: { full: true, range: false },
      tokenTypes: [...SEMANTIC_TOKEN_TYPES],
      tokenModifiers: ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary", "local"],
      formats: ["relative"],
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    codeAction: {
      dynamicRegistration: false,
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: ["quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source", "source.organizeImports", "source.fixAll"],
        },
      },
      isPreferredSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ["edit"] },
    },
  },
};

export interface ServerStatus {
  id: string;
  name: string;
  langs: string[];
  available: boolean;
  bundled: boolean;
  install: string | null;
  /** Server terkurasi yang dipasang dari aplikasi (Pengaturan → Server bahasa). */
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

/** "/a/b.ts" → "file:///a/b.ts"; "C:/a/b.ts" → "file:///C:/a/b.ts" (titik dua drive tidak di-encode). */
export const fileUri = (path: string) => {
  const drive = /^[A-Za-z]:\//.test(path);
  const segs = path.split("/").map((seg, i) => (drive && i === 0 ? seg : encodeURIComponent(seg)));
  return "file://" + (drive ? "/" : "") + segs.join("/");
};
/** Kebalikan fileUri; server sering mengirim "file:///c%3A/..." untuk Windows. */
export const uriToPath = (uri: string) => {
  const raw = uri.replace(/^file:\/\//, "");
  let p = raw;
  try {
    p = decodeURIComponent(raw);
  } catch {
    /* URI dari server tidak ter-encode dengan benar ("%" tunggal): pakai apa adanya, jangan sampai diagnostik gagal diproses */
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

const SEVERITY: Record<number, Problem["severity"]> = { 1: "error", 2: "warning", 3: "info", 4: "info" };

class AlexelWorkspaceFile implements WorkspaceFile {
  constructor(
    public uri: string,
    public languageId: string,
    public version: number,
    public doc: Text,
    public view: EditorView | null
  ) {}
  getView() {
    return this.view;
  }
}

let docOpenChecker: ((path: string) => boolean) | null = null;
export function setDocOpenChecker(fn: ((path: string) => boolean) | null) {
  docOpenChecker = fn;
}

/** Seperti workspace bawaan, tapi: tidak error kalau berkas tampil di dua grup, tidak
 *  mengirim didClose saat berpindah tab/menutup split selama berkas masih terbuka, dan
 *  "lompat ke definisi" membuka berkas lain sebagai tab Alexel Studio. */
export class AlexelWorkspace extends Workspace {
  files: AlexelWorkspaceFile[] = [];
  private versions: Record<string, number> = Object.create(null);
  constructor(
    client: LSPClient,
    private isOpen: (path: string) => boolean = (path) => (docOpenChecker ? docOpenChecker(path) : !!getState().tabs[path])
  ) {
    super(client);
  }
  private next(uri: string) {
    return (this.versions[uri] = (this.versions[uri] ?? -1) + 1);
  }
  syncFiles() {
    const out = [];
    for (const file of this.files) {
      if (!file.view) continue;
      const plugin = LSPPlugin.get(file.view);
      if (!plugin || plugin.uri !== file.uri) continue;
      const changes = plugin.unsyncedChanges;
      if (!changes.empty) {
        out.push({ changes, file, prevDoc: file.doc });
        file.doc = file.view.state.doc;
        file.version = this.next(file.uri);
        plugin.clear();
      }
    }
    return out;
  }
  openFile(uri: string, languageId: string, view: EditorView) {
    const existing = this.files.find((x) => x.uri === uri);
    if (existing) {
      existing.view = view;
      if (!existing.doc.eq(view.state.doc)) {
        existing.doc = view.state.doc;
        existing.version = this.next(uri);
        this.client.notification("textDocument/didChange", {
          textDocument: { uri, version: existing.version },
          contentChanges: [{ text: existing.doc.toString() }],
        });
      }
      return;
    }
    const f = new AlexelWorkspaceFile(uri, languageId, this.next(uri), view.state.doc, view);
    this.files.push(f);
    this.client.didOpen(f);
  }
  closeFile(uri: string, view: EditorView) {
    const f = this.files.find((x) => x.uri === uri);
    if (!f || f.view !== view) return;
    if (this.isOpen(uriToPath(uri))) {
      // Berkas masih terbuka di tab/grup lain: cukup lepas referensi view, jangan tutup di server.
      f.view = null;
      return;
    }
    this.files = this.files.filter((x) => x !== f);
    this.client.didClose(uri);
  }
  forceCloseUri(uri: string) {
    const f = this.files.find((x) => x.uri === uri);
    if (!f) return;
    this.files = this.files.filter((x) => x !== f);
    this.client.didClose(uri);
  }
  async displayFile(uri: string): Promise<EditorView | null> {
    const path = uriToPath(uri);
    if (!(await A.openFile(path))) return null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const g = getState().focusedGroup;
      if (docs.shownPath(g) === path) return docs.viewOf(g);
    }
    return null;
  }
}

const clients = new Map<string, Promise<LSPClient | null>>();
const idByKey = new Map<string, string>();
const keyById = new Map<string, string>();
let listening = false;
let stopEpoch = 0;
const handlers = new Map<string, Set<(m: string) => void>>();
/** Penjawab request server→klien per kunci server (lihat lspShim.ts). */
const responders = new Map<string, (m: string) => boolean>();

function ensureListener() {
  if (listening) return;
  listening = true;
  void on<{ key: string; message: string }>("lsp-message", ({ key, message }) => {
    if (responders.get(key)?.(message)) return;
    handlers.get(key)?.forEach((h) => h(message));
  });
  void on<{ key: string; text: string }>("lsp-log", ({ key, text }) => void import("../app/output").then((m) => m.logOutput("Server bahasa", `${key.split("::")[0]}: ${text}`)));
  void on<{ key: string }>("lsp-exit", ({ key }) => {
    const id = idByKey.get(key) ?? key;
    idByKey.delete(key);
    keyById.delete(id);
    clients.delete(id);
    handlers.delete(key);
    responders.delete(key);
  });
}

function setProblems(path: string, list: Problem[]) {
  setProblemsFrom("lsp", path, list);
}

async function getClient(serverId: string, root: string): Promise<LSPClient | null> {
  const id = `${serverId}::${root}`;
  let p = clients.get(id);
  if (!p) {
    const epoch = stopEpoch;
    p = (async () => {
      ensureListener();
      try {
        const { key, initializationOptions, settings } = await call<{ key: string; initializationOptions: unknown; settings: Record<string, unknown> | null }>("lsp_start", { serverId, root });
        if (epoch !== stopEpoch) {
          void call("lsp_stop", { key }).catch(() => {});
          return null;
        }
        idByKey.set(key, id);
        keyById.set(id, key);
        const subs = new Set<(m: string) => void>();
        handlers.set(key, subs);
        const send = (message: string) => void call("lsp_send", { key, message }).catch(() => {});
        responders.set(key, (m) => {
          const reply = answerServerRequest(m, { settings, rootUri: fileUri(root), rootName: root.split("/").pop() || root });
          if (reply) send(reply);
          return !!reply;
        });
        const transport: Transport = {
          send,
          subscribe: (h) => subs.add(h),
          unsubscribe: (h) => subs.delete(h),
        };
        const client = new LSPClient({
          rootUri: fileUri(root),
          initializationOptions,
          timeout: 8000,
          workspace: (c) => new AlexelWorkspace(c),
          sanitizeHTML: (html) => DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "button", "iframe"], FORBID_ATTR: ["style"] }),
          extensions: [...languageServerExtensions(), { clientCapabilities: EXTRA_CLIENT_CAPABILITIES }],
          notificationHandlers: {
            "textDocument/publishDiagnostics": (_c, params: { uri: string; diagnostics: { range: { start: { line: number; character: number } }; severity?: number; message: string; source?: string }[] }) => {
              setProblems(
                uriToPath(params.uri),
                params.diagnostics.map((d) => ({ line: d.range.start.line + 1, col: d.range.start.character + 1, message: d.message, severity: SEVERITY[d.severity ?? 1] ?? "error", source: d.source ?? serverId }))
              );
              return false; // biarkan handler bawaan juga menampilkan di editor
            },
          },
        });
        client.connect(transport);
        if (settings) {
          // Kirim konfigurasi workspace setelah inisialisasi (mis. CodeLens & inlay hints TypeScript).
          void client.initializing
            .then(() => {
              try {
                client.notification("workspace/didChangeConfiguration", { settings });
              } catch {
                /* server sudah berhenti */
              }
            })
            .catch(() => {});
        }
        return client;
      } catch (e) {
        console.warn("LSP gagal dimulai", serverId, e);
        void import("../app/output").then((m) => m.logOutput("Server bahasa", tl("{name} gagal dimulai: {error}", { name: serverId, error: e instanceof Error ? e.message : String(e) })));
        return null;
      }
    })();
    clients.set(id, p);
    void p.then((client) => {
      if (!client && clients.get(id) === p) clients.delete(id);
    });
  }
  return p;
}

/** Click + definition modifier (kebalikan dari `settings.multiCursorModifier`) = lompat ke definisi. */
const cmdClickDefinition = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0) return false;
    const mod = getState().settings.multiCursorModifier ?? "alt";
    const isDefClick = mod === "ctrlCmd" ? e.altKey && !(e.metaKey || e.ctrlKey) : (e.metaKey || e.ctrlKey) && !e.altKey;
    if (!isDefClick) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos == null) return false;
    e.preventDefault();
    view.dispatch({ selection: { anchor: pos } });
    jumpToDefinition(view);
    return true;
  },
});

/** Pilih folder workspace (termasuk extraRoots multi-root) yang paling spesifik menaungi `path`. */
export function rootForPath(path: string, root: string | null, extraRoots: string[] = []): string | null {
  const roots = root ? [root, ...extraRoots] : extraRoots;
  return (
    roots
      .filter((r) => r && isInside(r, path) && path !== r)
      .sort((a, b) => b.length - a.length)[0] ?? null
  );
}

/** Ekstensi LSP untuk satu dokumen, atau null kalau tidak ada server yang tersedia. */
export async function lspFor(path: string, langId: string) {
  const s = getState();
  const matchedRoot = rootForPath(path, s.root, s.extraRoots);
  if (!isNative || !matchedRoot) return null;
  const st = (await serverStatus()).find((sv) => sv.available && sv.langs.includes(langId));
  if (!st) return null;
  const client = await getClient(st.id, matchedRoot);
  if (!client) return null;
  // F2 memakai ganti nama dengan pratinjau (menimpa renameKeymap bawaan LSP client).
  const renamePreviewKey = Prec.highest(
    keymap.of([
      {
        key: "F2",
        preventDefault: true,
        run: (view) => {
          void import("../app/editorCommands").then((m) => m.startRename(view));
          return true;
        },
      },
    ])
  );
  return { client, server: st, extension: [client.plugin(fileUri(path), languageIdFor(path, langId)), cmdClickDefinition, renamePreviewKey] };
}

/** Tutup dokumen di semua klien LSP aktif (dipanggil saat berkas benar-benar ditutup dari semua grup). */
export async function closeLspDocument(path: string) {
  const uri = fileUri(path);
  for (const p of clients.values()) {
    const c = await p;
    if (c && c.workspace instanceof AlexelWorkspace) c.workspace.forceCloseUri(uri);
  }
}

export interface WorkspaceSymbol {
  name: string;
  kind: string;
  container?: string;
  path: string;
  line: number;
  col: number;
}

const SYMBOL_KINDS: Record<number, string> = { 2: "modul", 3: "namespace", 5: "kelas", 6: "method", 7: "properti", 8: "field", 9: "constructor", 10: "enum", 11: "interface", 12: "fungsi", 13: "variabel", 14: "konstanta", 23: "struct", 26: "tipe" };

/** Cari simbol di seluruh project lewat semua server bahasa yang sedang berjalan (workspace/symbol). */
export async function workspaceSymbols(query: string): Promise<WorkspaceSymbol[]> {
  const out: WorkspaceSymbol[] = [];
  for (const p of clients.values()) {
    const c = await p;
    if (!c) continue;
    try {
      const res = (await c.request("workspace/symbol", { query })) as { name: string; kind: number; containerName?: string; location: { uri: string; range?: { start: { line: number; character: number } } } }[] | null;
      for (const s of res ?? []) {
        if (!s.location?.uri?.startsWith("file:")) continue;
        out.push({ name: s.name, kind: SYMBOL_KINDS[s.kind] ?? "simbol", container: s.containerName || undefined, path: uriToPath(s.location.uri), line: (s.location.range?.start.line ?? 0) + 1, col: (s.location.range?.start.character ?? 0) + 1 });
      }
    } catch {
      /* server tidak mendukung workspace/symbol */
    }
  }
  return out.slice(0, 200);
}

/** Matikan semua server saat ganti/tutup project. */
export async function stopAllLsp() {
  stopEpoch++;
  const entries = [...clients.entries()];
  const keys = new Map<string, string>();
  for (const [id] of entries) {
    clients.delete(id);
    const key = keyById.get(id);
    if (key) {
      keys.set(id, key);
      keyById.delete(id);
      idByKey.delete(key);
      handlers.delete(key);
      responders.delete(key);
    }
  }
  await Promise.all(
    entries.map(async ([id, p]) => {
      const c = await p.catch(() => null);
      c?.disconnect();
      const key = keys.get(id);
      if (key) await call("lsp_stop", { key }).catch(() => {});
    })
  );
}
