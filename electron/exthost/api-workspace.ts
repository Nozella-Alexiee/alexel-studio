// vscode.workspace: dokumen, konfigurasi, berkas (langsung lewat fs Node), edit, watcher.

import fs from "node:fs";
import path from "node:path";
import { buildNotebookDocument, parseIpynbJson } from "./api-parity";
import { HostDocument } from "./document";
import { globMatch } from "./glob";
import { requireCapability, type HostCtx, type LoadedExt, type NotebookCellSnapshot, type NotebookDocState } from "./context";
import { edits as jEdits } from "./convert";
import { tasksApi } from "./tasks";
import { CancellationToken, Disposable, EventEmitter, FileSystemError, FileType, Position, Range, RelativePattern, TextEdit, WorkspaceEdit, type NotebookData } from "./types";
import { Uri } from "./uri";

/** `p` ada di dalam (atau sama dengan) folder `dir`; "/proj" tidak cocok dengan "/proj2". */
const normWin = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
const within = (dir: string, p: string) => {
  const a = normWin(path.resolve(p));
  const b = normWin(path.resolve(dir).replace(/[\\/]+$/, ""));
  return a === b || a.startsWith(b + path.sep);
};

let untitledSeq = 0;
const PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const deepClone = <T>(v: T): T => {
  if (v === undefined || v === null || typeof v !== "object") return v;
  try {
    return JSON.parse(JSON.stringify(v)) as T;
  } catch {
    return v;
  }
};

export function configurationApi(hc: HostCtx, _ext: LoadedExt | null) {
  const allLayers = () => [hc.defaults, hc.core, hc.settings] as const;
  const keysUnder = (prefix: string): string[] => {
    const all = new Set<string>([...hc.defaults.keys(), ...Object.keys(hc.core), ...Object.keys(hc.settings)]);
    if (!prefix) return [...all];
    return [...all].filter((k) => k === prefix || k.startsWith(prefix + "."));
  };
  const hasProtoSegment = (key: string) => key.split(".").some((p) => PROTO_KEYS.has(p));
  const lookupNested = (obj: Record<string, unknown>, full: string): unknown => {
    if (!full || hasProtoSegment(full)) return undefined;
    if (hasOwn(obj, full)) return obj[full];
    const parts = full.split(".");
    let cur: unknown = obj;
    for (const part of parts) {
      if (PROTO_KEYS.has(part) || !cur || typeof cur !== "object" || Array.isArray(cur) || !hasOwn(cur, part)) return undefined;
      cur = (cur as Record<string, unknown>)[part];
    }
    return cur;
  };
  const lookup = (key: string): unknown => {
    if (!key || hasProtoSegment(key)) return undefined;
    const fromSettings = lookupNested(hc.settings, key);
    if (fromSettings !== undefined) return fromSettings;
    const fromCore = lookupNested(hc.core, key);
    if (fromCore !== undefined) return fromCore;
    if (hc.defaults.has(key)) return hc.defaults.get(key);
    const parts = key.split(".");
    for (let i = parts.length - 1; i > 0; i--) {
      const parentKey = parts.slice(0, i).join(".");
      const parentVal = hc.defaults.get(parentKey);
      if (parentVal && typeof parentVal === "object" && !Array.isArray(parentVal)) {
        const sub = lookupNested(parentVal as Record<string, unknown>, parts.slice(i).join("."));
        if (sub !== undefined) return sub;
      }
    }
    return undefined;
  };
  const deepMerge = (base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(override)) {
      if (PROTO_KEYS.has(k)) continue;
      if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
        out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
      } else {
        out[k] = deepClone(v);
      }
    }
    return out;
  };
  void allLayers;

  const get = (section: string | undefined, key: string): unknown => {
    const full = section ? (key ? `${section}.${key}` : section) : key;
    if (!full || hasProtoSegment(full)) return undefined;
    const direct = lookup(full);
    const children = keysUnder(full).filter((k) => k !== full && !hasProtoSegment(k));
    if (direct !== undefined && (!direct || typeof direct !== "object" || Array.isArray(direct) || !children.length)) {
      return deepClone(direct);
    }
    if (!children.length && direct === undefined) return undefined;
    const out: Record<string, unknown> = direct && typeof direct === "object" && !Array.isArray(direct) ? (deepClone(direct) as Record<string, unknown>) : {};
    for (const k of children) {
      const parts = k.slice(full.length + 1).split(".");
      if (parts.some((p) => PROTO_KEYS.has(p))) continue;
      const val = deepClone(lookup(k));
      if (val === undefined) continue;
      let cur = out;
      parts.forEach((p, i) => {
        if (i === parts.length - 1) {
          cur[p] = val && typeof val === "object" && !Array.isArray(val) && cur[p] && typeof cur[p] === "object" && !Array.isArray(cur[p])
            ? deepMerge(cur[p] as Record<string, unknown>, val as Record<string, unknown>)
            : val;
        } else {
          cur = (cur[p] = (cur[p] && typeof cur[p] === "object" && !Array.isArray(cur[p]) ? cur[p] : {}) as Record<string, unknown>);
        }
      });
    }
    return out;
  };

  return (section?: string, _scope?: unknown) => {
    const cfg = {
      get<T>(key: string, def?: T): T | undefined {
        const v = get(section, key);
        return (v === undefined ? def : v) as T | undefined;
      },
      has(key: string) {
        return get(section, key) !== undefined;
      },
      inspect<T>(key: string) {
        const full = section ? (key ? `${section}.${key}` : section) : key;
        if (!full || hasProtoSegment(full)) {
          return {
            key: full,
            defaultValue: undefined,
            globalValue: undefined,
            workspaceValue: undefined,
            workspaceFolderValue: undefined,
          };
        }
        const gVal = lookupNested(hc.settings, full) ?? lookupNested(hc.core, full);
        const dVal = hc.defaults.get(full);
        return {
          key: full,
          defaultValue: deepClone(dVal) as T | undefined,
          globalValue: deepClone(gVal) as T | undefined,
          workspaceValue: undefined,
          workspaceFolderValue: undefined,
        };
      },
      async update(key: string, value: unknown, _target?: unknown) {
        const full = section ? (key ? `${section}.${key}` : section) : key;
        if (!full || hasProtoSegment(full)) return;
        if (value === undefined) delete hc.settings[full];
        else hc.settings[full] = value;
        await hc.rpc.request("ui/configUpdate", { key: full, value: value === undefined ? null : value }).catch(() => {});
        hc.events.config.fire({ affectsConfiguration: (s: string) => full === s || full.startsWith(s + ".") || s.startsWith(full + ".") });
      },
    };
    // Akses properti langsung (config.someKey) seperti objek konfigurasi VS Code.
    return new Proxy(cfg, { get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : typeof p === "string" ? get(section, p) : undefined) });
  };
}

function readDocFromDisk(hc: HostCtx, uri: Uri): HostDocument {
  const text = fs.readFileSync(uri.fsPath, "utf8");
  const doc = new HostDocument(uri, languageFromPath(uri.fsPath), 1, text, text.includes("\r\n") ? 2 : 1);
  hc.docs.set(uri.toString(), doc);
  return doc;
}

const EXT_LANG: Record<string, string> = { ts: "typescript", tsx: "typescriptreact", js: "javascript", jsx: "javascriptreact", json: "json", md: "markdown", py: "python", css: "css", scss: "scss", html: "html", yaml: "yaml", yml: "yaml", rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp", sh: "shellscript", php: "php", rb: "ruby", sql: "sql", xml: "xml", txt: "plaintext" };
export const languageFromPath = (p: string) => EXT_LANG[path.extname(p).slice(1).toLowerCase()] ?? "plaintext";

const DEFAULT_EXCLUDE = ["**/node_modules/**", "**/.git/**", "**/.DS_Store"];

function walk(root: string, include: string, exclude: string[], max: number, cancelled: () => boolean): Uri[] {
  const out: Uri[] = [];
  const rec = (dir: string, rel: string) => {
    if (out.length >= max || cancelled()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= max) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (exclude.some((g) => globMatch(g, r) || (e.isDirectory() && globMatch(g, r + "/x")))) continue;
      if (e.isDirectory()) rec(path.join(dir, e.name), r);
      else if (e.isFile() && globMatch(include, r)) out.push(Uri.file(path.join(dir, e.name)));
    }
  };
  rec(root, "");
  return out;
}

export function workspaceApi(hc: HostCtx, ext: LoadedExt | null) {
  const folders = () => (hc.root ? [hc.root, ...hc.extraFolders].map((f, index) => ({ uri: Uri.file(f), name: path.basename(f), index })) : undefined);
  const toStat = (st: fs.Stats) => ({ type: st.isDirectory() ? FileType.Directory : st.isSymbolicLink() ? FileType.SymbolicLink : FileType.File, ctime: st.ctimeMs, mtime: st.mtimeMs, size: st.size });
  const wrapFs = async <T>(uri: Uri, fn: () => T): Promise<T> => {
    try {
      return fn();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw FileSystemError.FileNotFound(uri);
      if (code === "EEXIST") throw FileSystemError.FileExists(uri);
      if (code === "EACCES" || code === "EPERM") throw FileSystemError.NoPermissions(uri);
      if (code === "ENOTDIR") throw FileSystemError.FileNotADirectory(uri);
      if (code === "EISDIR") throw FileSystemError.FileIsADirectory(uri);
      throw e;
    }
  };

  const fsProviderOf = (u: Uri) => (u.scheme !== "file" ? hc.fsProviders?.get(u.scheme)?.provider : undefined);

  const fsApi = {
    stat: async (u: Uri) => {
      const fp = fsProviderOf(u);
      if (fp?.stat) return fp.stat(u);
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        return toStat(fs.statSync(u.fsPath));
      });
    },
    readFile: async (u: Uri) => {
      const fp = fsProviderOf(u);
      if (fp?.readFile) return fp.readFile(u);
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        return new Uint8Array(fs.readFileSync(u.fsPath));
      });
    },
    writeFile: async (u: Uri, content: Uint8Array) => {
      const fp = fsProviderOf(u);
      if (fp?.writeFile) return fp.writeFile(u, content, { create: true, overwrite: true });
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        fs.mkdirSync(path.dirname(u.fsPath), { recursive: true });
        fs.writeFileSync(u.fsPath, content);
      });
    },
    readDirectory: async (u: Uri) => {
      const fp = fsProviderOf(u);
      if (fp?.readDirectory) return fp.readDirectory(u);
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        return fs.readdirSync(u.fsPath, { withFileTypes: true }).map((d) => [d.name, d.isDirectory() ? FileType.Directory : d.isSymbolicLink() ? FileType.SymbolicLink : FileType.File] as [string, FileType]);
      });
    },
    createDirectory: async (u: Uri) => {
      const fp = fsProviderOf(u);
      if (fp?.createDirectory) return fp.createDirectory(u);
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        fs.mkdirSync(u.fsPath, { recursive: true });
      });
    },
    delete: async (u: Uri, o?: { recursive?: boolean; useTrash?: boolean }) => {
      const fp = fsProviderOf(u);
      if (fp?.delete) return fp.delete(u, { recursive: !!o?.recursive });
      return wrapFs(u, () => {
        requireCapability(hc, ext, "filesystem");
        fs.rmSync(u.fsPath, { recursive: !!o?.recursive, force: false });
      });
    },
    rename: async (a: Uri, b: Uri, o?: { overwrite?: boolean }) => {
      const fp = fsProviderOf(a);
      if (fp?.rename) return fp.rename(a, b, { overwrite: !!o?.overwrite });
      return wrapFs(a, () => {
        requireCapability(hc, ext, "filesystem");
        if (!o?.overwrite && fs.existsSync(b.fsPath)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
        fs.renameSync(a.fsPath, b.fsPath);
      });
    },
    copy: async (a: Uri, b: Uri, o?: { overwrite?: boolean }) => {
      const fp = fsProviderOf(a);
      if (fp?.copy) return fp.copy(a, b, { overwrite: !!o?.overwrite });
      return wrapFs(a, () => {
        requireCapability(hc, ext, "filesystem");
        if (!o?.overwrite && fs.existsSync(b.fsPath)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
        fs.cpSync(a.fsPath, b.fsPath, { recursive: true });
      });
    },
    isWritableFileSystem: (scheme?: string) => {
      if (!scheme || scheme === "file") return true;
      const entry = hc.fsProviders?.get(scheme);
      return entry ? !entry.options?.isReadonly : undefined;
    },
  };

  return {
    get workspaceFolders() {
      return folders();
    },
    get name() {
      return hc.root ? path.basename(hc.root) : undefined;
    },
    get rootPath() {
      return hc.root ?? undefined;
    },
    workspaceFile: undefined,
    get isTrusted() {
      return hc.isTrusted !== false;
    },
    get textDocuments() {
      return [...hc.docs.values()].filter((d) => !d.isClosed && d.isOpenInEditor);
    },
    get notebookDocuments() {
      return [...(hc.notebooks?.values() ?? [])].filter((n) => !n.isClosed).map((n) => n.doc);
    },
    fs: fsApi,
    getConfiguration: configurationApi(hc, ext),
    onDidChangeConfiguration: hc.events.config.event,
    onDidOpenTextDocument: hc.events.openDoc.event,
    onDidCloseTextDocument: hc.events.closeDoc.event,
    onDidChangeTextDocument: hc.events.changeDoc.event,
    onDidSaveTextDocument: hc.events.saveDoc.event,
    onDidOpenNotebookDocument: hc.events.openNotebook.event,
    onDidCloseNotebookDocument: hc.events.closeNotebook.event,
    onDidChangeNotebookDocument: hc.events.changeNotebook.event,
    onDidSaveNotebookDocument: new EventEmitter<unknown>().event,
    onWillSaveTextDocument: new EventEmitter<unknown>().event,
    onDidChangeWorkspaceFolders: hc.events.folders.event,
    onDidGrantWorkspaceTrust: new EventEmitter<void>().event,
    onDidCreateFiles: new EventEmitter<unknown>().event,
    onDidDeleteFiles: new EventEmitter<unknown>().event,
    onDidRenameFiles: new EventEmitter<unknown>().event,
    onWillCreateFiles: new EventEmitter<unknown>().event,
    onWillDeleteFiles: new EventEmitter<unknown>().event,
    onWillRenameFiles: new EventEmitter<unknown>().event,
    getWorkspaceFolder: (uri: Uri) => folders()?.find((f) => within(f.uri.fsPath, uri.fsPath)),
    asRelativePath(p: string | Uri, includeFolder?: boolean) {
      const fsPath = typeof p === "string" ? p : p.fsPath;
      const all = hc.root ? [hc.root, ...hc.extraFolders] : [];
      const base = all.find((f) => within(f, fsPath));
      if (!base) return fsPath;
      const rel = path.relative(base, fsPath).replace(/\\/g, "/");
      // Seperti VS Code: nama folder disertakan bawaan bila workspace punya lebih dari satu folder.
      return includeFolder ?? all.length > 1 ? `${path.basename(base)}/${rel}` : rel;
    },
    async openTextDocument(arg?: Uri | string | { language?: string; content?: string }) {
      if (arg === undefined || (arg && typeof arg === "object" && !(arg instanceof Uri) && ("content" in arg || "language" in arg))) {
        const o = (arg ?? {}) as { language?: string; content?: string };
        const uri = Uri.from({ scheme: "untitled", path: `Untitled-${++untitledSeq}` });
        const doc = new HostDocument(uri, o.language ?? "plaintext", 1, o.content ?? "");
        hc.docs.set(uri.toString(), doc);
        return doc;
      }
      const rawUri = typeof arg === "string" ? Uri.file(arg) : (arg as Uri);
      const uri = Uri.parse(rawUri.toString());
      const open = hc.docs.get(uri.toString());
      if (open && !open.isClosed) return open;
      const contentProvider = hc.docContentProviders?.get(uri.scheme);
      if (contentProvider) {
        const provided = await contentProvider.provider.provideTextDocumentContent?.(uri, CancellationToken.None);
        if (provided === null || provided === undefined) throw FileSystemError.FileNotFound(uri);
        const text = String(provided);
        const doc = new HostDocument(uri, languageFromPath(uri.path), 1, text, text.includes("\r\n") ? 2 : 1);
        hc.docs.set(uri.toString(), doc);
        hc.events.openDoc.fire(doc);
        return doc;
      }
      const fsProvider = uri.scheme !== "file" ? hc.fsProviders?.get(uri.scheme) : undefined;
      if (fsProvider?.provider?.readFile) {
        const bytes = (await fsProvider.provider.readFile(uri)) as Uint8Array;
        const text = Buffer.from(bytes).toString("utf8");
        const doc = new HostDocument(uri, languageFromPath(uri.path), 1, text, text.includes("\r\n") ? 2 : 1);
        hc.docs.set(uri.toString(), doc);
        hc.events.openDoc.fire(doc);
        return doc;
      }
      requireCapability(hc, ext, "filesystem");
      return readDocFromDisk(hc, uri);
    },
    async applyEdit(edit: WorkspaceEdit): Promise<boolean> {
      // Operasi berkas (buat/hapus/ganti nama) dijalankan langsung di host; gagal = seluruh edit dianggap gagal.
      if (edit.fileOps.length) requireCapability(hc, ext, "filesystem");
      for (const o of edit.fileOps) {
        try {
          if (o.op === "create") {
            if (fs.existsSync(o.uri.fsPath)) {
              if (o.ignoreIfExists) continue;
              if (!o.overwrite) return false;
            }
            fs.mkdirSync(path.dirname(o.uri.fsPath), { recursive: true });
            fs.writeFileSync(o.uri.fsPath, o.contents ?? "");
          } else if (o.op === "delete") {
            if (!fs.existsSync(o.uri.fsPath) && o.ignoreIfNotExists) continue;
            fs.rmSync(o.uri.fsPath, { recursive: !!o.recursive, force: !!o.ignoreIfNotExists });
          }
          else if (o.op === "rename" && o.to) {
            if (fs.existsSync(o.to.fsPath) && !o.overwrite) {
              if (o.ignoreIfExists) continue;
              return false;
            }
            fs.mkdirSync(path.dirname(o.to.fsPath), { recursive: true });
            fs.renameSync(o.uri.fsPath, o.to.fsPath);
          }
        } catch {
          return false;
        }
      }
      const files = edit.entries().map(([u, e]) => ({ uri: u.toString(), edits: jEdits(e) }));
      return !!(await hc.rpc.request<boolean>("ui/applyEdit", { files }));
    },
    async saveAll() {
      await hc.rpc.request("ui/saveAll").catch(() => {});
      return true;
    },
    async findFiles(include: string | RelativePattern, exclude?: string | RelativePattern | null, maxResults = 20_000, token?: { isCancellationRequested: boolean }) {
      requireCapability(hc, ext, "filesystem");
      const bases = include instanceof RelativePattern ? [include.baseUri.fsPath] : hc.root ? [hc.root, ...hc.extraFolders] : [];
      if (!bases.length) return [];
      const inc = include instanceof RelativePattern ? include.pattern : include;
      const exc = exclude === null ? [] : exclude === undefined ? DEFAULT_EXCLUDE : [exclude instanceof RelativePattern ? exclude.pattern : exclude];
      const out: Uri[] = [];
      for (const base of bases) out.push(...(await walk(base, inc, exc, maxResults - out.length, () => !!token?.isCancellationRequested)));
      return out;
    },
    createFileSystemWatcher(glob: string | RelativePattern, ignoreCreate?: boolean, ignoreChange?: boolean, ignoreDelete?: boolean) {
      const create = new EventEmitter<Uri>();
      const change = new EventEmitter<Uri>();
      const del = new EventEmitter<Uri>();
      const matches = (u: Uri) => {
        if (glob instanceof RelativePattern) return within(glob.baseUri.fsPath, u.fsPath) && globMatch(glob.pattern, path.relative(glob.baseUri.fsPath, u.fsPath).replace(/\\/g, "/"));
        const allRoots = hc.root ? [hc.root, ...(hc.extraFolders ?? [])] : [];
        const base = allRoots.find((r) => within(r, u.fsPath));
        const rel = base ? path.relative(base, u.fsPath).replace(/\\/g, "/") : u.fsPath.replace(/\\/g, "/");
        return globMatch(glob, rel);
      };
      const sub = hc.events.fsChanged.event((e) => {
        if (!matches(e.uri)) return;
        if (e.kind === "create" && !ignoreCreate) create.fire(e.uri);
        else if (e.kind === "change" && !ignoreChange) change.fire(e.uri);
        else if (e.kind === "delete" && !ignoreDelete) del.fire(e.uri);
      });
      return Object.assign(Disposable.from({ dispose: () => sub.dispose() }), {
        ignoreCreateEvents: !!ignoreCreate,
        ignoreChangeEvents: !!ignoreChange,
        ignoreDeleteEvents: !!ignoreDelete,
        onDidCreate: create.event,
        onDidChange: change.event,
        onDidDelete: del.event,
      });
    },
    registerTextDocumentContentProvider(
      scheme: string,
      provider: {
        provideTextDocumentContent(uri: Uri, token: unknown): string | null | undefined | Promise<string | null | undefined>;
        onDidChange?: (listener: (uri: Uri) => unknown) => { dispose(): void };
      }
    ) {
      hc.docContentProviders ??= new Map();
      hc.docContentProviders.set(scheme, { scheme, provider, ext });
      const sub =
        typeof provider.onDidChange === "function"
          ? provider.onDidChange((uri: Uri) => {
              const target = uri instanceof Uri ? uri : Uri.parse(String(uri));
              const existing = hc.docs.get(target.toString());
              if (!existing || existing.isClosed) return;
              void Promise.resolve(provider.provideTextDocumentContent(target, CancellationToken.None))
                .then((next) => {
                  if (typeof next !== "string") return;
                  const oldText = existing.getText();
                  if (oldText === next) return;
                  const endPos = existing.positionAt(oldText.length);
                  existing.setText(next, existing.version + 1);
                  hc.events.changeDoc.fire({
                    document: existing,
                    contentChanges: [{ range: new Range(new Position(0, 0), endPos), rangeOffset: 0, rangeLength: oldText.length, text: next }],
                    reason: undefined,
                  });
                })
                .catch((e) => hc.log(ext, `TextDocumentContentProvider(${scheme}) refresh failed: ${e instanceof Error ? e.message : String(e)}`));
            })
          : null;
      return new Disposable(() => {
        sub?.dispose();
        if (hc.docContentProviders?.get(scheme)?.provider === provider) hc.docContentProviders.delete(scheme);
      });
    },
    registerFileSystemProvider(scheme: string, provider: Record<string, unknown>, options?: { isCaseSensitive?: boolean; isReadonly?: boolean }) {
      hc.fsProviders ??= new Map();
      hc.fsProviders.set(scheme, { scheme, provider, options, ext });
      return new Disposable(() => {
        if (hc.fsProviders?.get(scheme)?.provider === provider) {
          hc.fsProviders.delete(scheme);
        }
      });
    },
    registerTaskProvider(type: string, provider: Parameters<ReturnType<typeof tasksApi>["registerTaskProvider"]>[1]) {
      return tasksApi(hc, ext).registerTaskProvider(type, provider);
    },
    registerNotebookSerializer(
      notebookType: string,
      serializer: {
        deserializeNotebook(content: Uint8Array, token: unknown): NotebookData | Promise<NotebookData>;
        serializeNotebook(data: NotebookData, token: unknown): Uint8Array | Promise<Uint8Array>;
      },
      _options?: unknown
    ) {
      hc.notebookSerializers ??= new Map();
      hc.notebookSerializers.set(notebookType, { notebookType, serializer, ext });
      hc.rpc.notify("ui/notebookSerializerRegistered", { notebookType, owner: ext?.id });
      return new Disposable(() => {
        if (hc.notebookSerializers?.get(notebookType)?.serializer === serializer) {
          hc.notebookSerializers.delete(notebookType);
          hc.rpc.notify("ui/notebookSerializerRegistered", { notebookType, removed: true });
        }
      });
    },
    updateWorkspaceFolders() {
      return false;
    },
    async openNotebookDocument(uriOrType: Uri | string, content?: NotebookData) {
      hc.notebooks ??= new Map();
      if (typeof uriOrType === "string") {
        const uri = Uri.from({ scheme: "untitled", path: `Untitled-${++untitledSeq}.ipynb` });
        const cells: NotebookCellSnapshot[] = (content?.cells ?? []).map((c, idx) => ({
          id: `cell-${idx}`,
          kind: c.kind === 1 ? 1 : 2,
          value: c.value,
          languageId: c.languageId,
          metadata: {},
          outputs: [],
        }));
        const state: NotebookDocState = {
          uri,
          notebookType: uriOrType,
          version: 1,
          isDirty: true,
          isUntitled: true,
          isClosed: false,
          metadata: content?.metadata ?? {},
          cells,
          doc: {},
        };
        const doc = buildNotebookDocument(state);
        hc.notebooks.set(uri.toString(), state);
        hc.events.openNotebook.fire(doc);
        return doc;
      }
      const uri = uriOrType instanceof Uri ? uriOrType : Uri.parse(String(uriOrType));
      const key = uri.toString();
      const existing = hc.notebooks.get(key);
      if (existing && !existing.isClosed) return existing.doc;

      requireCapability(hc, ext, "filesystem");
      const rawBytes = new Uint8Array(fs.readFileSync(uri.fsPath));
      const notebookType = /\.ipynb$/i.test(uri.fsPath) ? "jupyter-notebook" : "custom-notebook";
      const ser = hc.notebookSerializers?.get(notebookType) ?? [...(hc.notebookSerializers?.values() ?? [])][0];
      let cells: NotebookCellSnapshot[];
      let metadata: Record<string, unknown>;
      if (ser?.serializer?.deserializeNotebook) {
        const data = (await ser.serializer.deserializeNotebook(rawBytes, CancellationToken.None)) as NotebookData;
        cells = (data?.cells ?? []).map((c, idx) => ({
          id: `cell-${idx}`,
          kind: c.kind === 1 ? 1 : 2,
          value: c.value,
          languageId: c.languageId,
          metadata: {},
          outputs: [],
        }));
        metadata = data?.metadata ?? {};
      } else {
        const parsed = parseIpynbJson(Buffer.from(rawBytes).toString("utf8"));
        cells = parsed.cells;
        metadata = parsed.metadata;
      }
      const state: NotebookDocState = {
        uri,
        notebookType: ser?.notebookType ?? notebookType,
        version: 1,
        isDirty: false,
        isUntitled: false,
        isClosed: false,
        metadata,
        cells,
        doc: {},
      };
      const doc = buildNotebookDocument(state);
      hc.notebooks.set(key, state);
      hc.events.openNotebook.fire(doc);
      return doc;
    },
    textEditsFrom: (list: TextEdit[]) => list,
  };
}

export { Position, Range };
