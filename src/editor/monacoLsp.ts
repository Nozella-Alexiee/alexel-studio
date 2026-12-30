// Native Monaco JSON-RPC 2.0 LSP bridge over Alexel Studio's Electron IPC.
// Preserves case-sensitive URIs, real rootUri, initializationOptions, workspace/didChangeConfiguration,
// and scopes document synchronization strictly to open workspace models (never diff buffers).

import type * as Monaco from "monaco-editor";
import { call, isNative, on } from "../lib/ipc";
import { getState, setProblemsFrom, type Problem } from "../state/store";
import { fileUri, languageIdFor, rootForPath, serverStatus, uriToPath, type WorkspaceSymbol } from "./lsp";
import { answerServerRequest } from "./lspShim";
import { monaco } from "./monacoSetup";
import { SEMANTIC_TOKEN_TYPES } from "./semanticTokens";

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

interface LspTextEdit {
  range: LspRange;
  newText: string;
}

interface LspLocation {
  uri: string;
  range: LspRange;
}

interface LspLocationLink {
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange?: LspRange;
}

interface LspMarkupContent {
  kind?: string;
  value: string;
}

type LspMarkedString = string | { language: string; value: string };

interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | LspMarkupContent;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { range?: LspRange; insert?: LspRange; newText: string };
  additionalTextEdits?: LspTextEdit[];
  preselect?: boolean;
}

interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

interface LspCodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  isPreferred?: boolean;
  edit?: LspWorkspaceEdit;
  data?: unknown;
}

interface LspCodeLens {
  range: LspRange;
  command?: { title: string; command: string; arguments?: unknown[] };
  data?: unknown;
}

interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: { textDocument?: { uri: string }; edits?: LspTextEdit[] }[];
}

interface LspSemanticTokensLegend {
  tokenTypes?: string[];
  tokenModifiers?: string[];
}

export interface LspTransport {
  send(message: string): void;
  onMessage(handler: (message: string) => void): () => void;
  stop?(): void;
}

const DEFAULT_TOKEN_MODIFIERS = [
  "declaration",
  "definition",
  "readonly",
  "static",
  "deprecated",
  "abstract",
  "async",
  "modification",
  "documentation",
  "defaultLibrary",
  "local",
];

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
    synchronization: { dynamicRegistration: false, didSave: true },
    completion: {
      dynamicRegistration: false,
      completionItem: {
        snippetSupport: true,
        documentationFormat: ["markdown", "plaintext"],
        insertReplaceSupport: true,
      },
    },
    hover: { dynamicRegistration: false, contentFormat: ["markdown", "plaintext"] },
    signatureHelp: {
      dynamicRegistration: false,
      signatureInformation: {
        documentationFormat: ["markdown", "plaintext"],
        parameterInformation: { labelOffsetSupport: true },
      },
    },
    definition: { dynamicRegistration: false, linkSupport: true },
    references: { dynamicRegistration: false },
    documentHighlight: { dynamicRegistration: false },
    rename: { dynamicRegistration: false, prepareSupport: true },
    codeLens: { dynamicRegistration: false },
    inlayHint: { dynamicRegistration: false },
    typeHierarchy: { dynamicRegistration: false },
    formatting: { dynamicRegistration: false },
    semanticTokens: {
      dynamicRegistration: false,
      requests: { full: true, range: false },
      tokenTypes: [...SEMANTIC_TOKEN_TYPES],
      tokenModifiers: DEFAULT_TOKEN_MODIFIERS,
      formats: ["relative"],
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    codeAction: {
      dynamicRegistration: false,
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            "quickfix",
            "refactor",
            "refactor.extract",
            "refactor.inline",
            "refactor.rewrite",
            "source",
            "source.organizeImports",
            "source.fixAll",
          ],
        },
      },
      isPreferredSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ["edit"] },
    },
  },
};

const LSP_SEVERITY_TO_PROBLEM: Record<number, Problem["severity"]> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "info",
};

const LSP_SEVERITY_TO_MARKER: Record<number, Monaco.MarkerSeverity> = {
  1: monaco.MarkerSeverity.Error,
  2: monaco.MarkerSeverity.Warning,
  3: monaco.MarkerSeverity.Info,
  4: monaco.MarkerSeverity.Hint,
};

const SYMBOL_KINDS: Record<number, string> = {
  2: "modul",
  3: "namespace",
  5: "kelas",
  6: "method",
  7: "properti",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "fungsi",
  13: "variabel",
  14: "konstanta",
  23: "struct",
  26: "tipe",
};

function toMonacoRange(r: LspRange): Monaco.IRange {
  return {
    startLineNumber: Math.max(1, r.start.line + 1),
    startColumn: Math.max(1, r.start.character + 1),
    endLineNumber: Math.max(1, r.end.line + 1),
    endColumn: Math.max(1, r.end.character + 1),
  };
}

function toLspPosition(p: Monaco.IPosition): LspPosition {
  return { line: Math.max(0, p.lineNumber - 1), character: Math.max(0, p.column - 1) };
}

function toLspRange(r: Monaco.IRange): LspRange {
  return {
    start: { line: Math.max(0, r.startLineNumber - 1), character: Math.max(0, r.startColumn - 1) },
    end: { line: Math.max(0, r.endLineNumber - 1), character: Math.max(0, r.endColumn - 1) },
  };
}

function markdownText(raw: string | LspMarkupContent | LspMarkedString | LspMarkedString[] | undefined): string {
  if (!raw) return "";
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((x) => markdownText(x)).filter(Boolean).join("\n\n");
  if ("language" in raw && typeof raw.language === "string") {
    return `\`\`\`${raw.language}\n${raw.value}\n\`\`\``;
  }
  return typeof raw.value === "string" ? raw.value : "";
}

function toUntrustedMarkdown(value: string): Monaco.IMarkdownString {
  return { value, isTrusted: false };
}

function mapCompletionKind(lspKind?: number): Monaco.languages.CompletionItemKind {
  const K = monaco.languages.CompletionItemKind;
  switch (lspKind) {
    case 1: return K.Text;
    case 2: return K.Method;
    case 3: return K.Function;
    case 4: return K.Constructor;
    case 5: return K.Field;
    case 6: return K.Variable;
    case 7: return K.Class;
    case 8: return K.Interface;
    case 9: return K.Module;
    case 10: return K.Property;
    case 11: return K.Unit;
    case 12: return K.Value;
    case 13: return K.Enum;
    case 14: return K.Keyword;
    case 15: return K.Snippet;
    case 16: return K.Color;
    case 17: return K.File;
    case 18: return K.Reference;
    case 19: return K.Folder;
    case 20: return K.EnumMember;
    case 21: return K.Constant;
    case 22: return K.Struct;
    case 23: return K.Event;
    case 24: return K.Operator;
    case 25: return K.TypeParameter;
    default: return K.Text;
  }
}

function mapWorkspaceEdit(edit: LspWorkspaceEdit | null | undefined): Monaco.languages.WorkspaceEdit {
  const edits: Monaco.languages.IWorkspaceTextEdit[] = [];
  if (!edit) return { edits };
  if (edit.changes) {
    for (const [uri, list] of Object.entries(edit.changes)) {
      const resource = monaco.Uri.parse(uri);
      for (const e of list) {
        edits.push({
          resource,
          versionId: undefined,
          textEdit: { range: toMonacoRange(e.range), text: e.newText },
        });
      }
    }
  }
  if (Array.isArray(edit.documentChanges)) {
    for (const dc of edit.documentChanges) {
      if (!dc.textDocument?.uri || !Array.isArray(dc.edits)) continue;
      const resource = monaco.Uri.parse(dc.textDocument.uri);
      for (const e of dc.edits) {
        edits.push({
          resource,
          versionId: undefined,
          textEdit: { range: toMonacoRange(e.range), text: e.newText },
        });
      }
    }
  }
  return { edits };
}

function mapLocations(res: LspLocation | LspLocation[] | LspLocationLink[] | null | undefined): Monaco.languages.Location[] {
  if (!res) return [];
  const arr = Array.isArray(res) ? res : [res];
  const out: Monaco.languages.Location[] = [];
  for (const item of arr) {
    if ("targetUri" in item) {
      out.push({
        uri: monaco.Uri.parse(item.targetUri),
        range: toMonacoRange(item.targetSelectionRange ?? item.targetRange),
      });
    } else if ("uri" in item) {
      out.push({
        uri: monaco.Uri.parse(item.uri),
        range: toMonacoRange(item.range),
      });
    }
  }
  return out;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface OpenDocEntry {
  path: string;
  uri: string;
  languageId: string;
  version: number;
  model: Monaco.editor.ITextModel;
  session: MonacoLspSession;
  disposable: Monaco.IDisposable;
}

export class MonacoLspSession {
  readonly serverId: string;
  readonly root: string;
  readonly rootUri: string;
  readonly rootName: string;
  readonly markerOwner: string;
  readonly ready: Promise<void>;
  serverCapabilities: Record<string, unknown> = {};
  semanticLegend: { tokenTypes: string[]; tokenModifiers: string[] } = {
    tokenTypes: [...SEMANTIC_TOKEN_TYPES],
    tokenModifiers: DEFAULT_TOKEN_MODIFIERS,
  };

  private nextId = 1;
  private disposed = false;
  private pending = new Map<number, PendingRpc>();
  private offMessage: () => void;
  private transport: LspTransport;
  private settings: Record<string, unknown> | null;
  private openEntries = new Map<string, OpenDocEntry>();

  constructor(opts: {
    serverId: string;
    root: string;
    transport: LspTransport;
    initializationOptions?: unknown;
    settings?: Record<string, unknown> | null;
  }) {
    this.serverId = opts.serverId;
    this.root = opts.root;
    this.rootUri = fileUri(opts.root);
    this.rootName = opts.root.split(/[\\/]/).pop() || opts.root;
    this.markerOwner = `lsp:${opts.serverId}`;
    this.transport = opts.transport;
    this.settings = opts.settings ?? null;
    this.offMessage = this.transport.onMessage((raw) => this.handleMessage(raw));
    this.ready = this.initialize(opts.initializationOptions);
  }

  private async initialize(initializationOptions?: unknown): Promise<void> {
    const res = (await this.request<{ capabilities?: Record<string, unknown> }>("initialize", {
      processId: null,
      rootUri: this.rootUri,
      workspaceFolders: [{ uri: this.rootUri, name: this.rootName }],
      initializationOptions: initializationOptions ?? null,
      capabilities: EXTRA_CLIENT_CAPABILITIES,
    }, 15_000)) ?? {};
    this.serverCapabilities = res.capabilities ?? {};
    const semProv = this.serverCapabilities.semanticTokensProvider as { legend?: LspSemanticTokensLegend } | undefined;
    if (semProv?.legend?.tokenTypes?.length) {
      this.semanticLegend = {
        tokenTypes: semProv.legend.tokenTypes,
        tokenModifiers: semProv.legend.tokenModifiers ?? DEFAULT_TOKEN_MODIFIERS,
      };
    }
    this.notify("initialized", {});
    if (this.settings) {
      this.notify("workspace/didChangeConfiguration", { settings: this.settings });
    }
  }

  private handleMessage(raw: string) {
    if (this.disposed) return;
    const reply = answerServerRequest(raw, {
      settings: this.settings,
      rootUri: this.rootUri,
      rootName: this.rootName,
    });
    if (reply) {
      this.transport.send(reply);
      return;
    }
    let msg: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id !== undefined && !msg.method) {
      const idNum = Number(msg.id);
      const pend = this.pending.get(idNum);
      if (!pend) return;
      this.pending.delete(idNum);
      clearTimeout(pend.timer);
      if (msg.error) pend.reject(new Error(msg.error.message || "LSP request failed"));
      else pend.resolve(msg.result);
      return;
    }
    if (msg.method === "textDocument/publishDiagnostics" && msg.params && typeof msg.params === "object") {
      this.handleDiagnostics(msg.params as { uri?: string; diagnostics?: LspDiagnostic[] });
    }
  }

  private handleDiagnostics(params: { uri?: string; diagnostics?: LspDiagnostic[] }) {
    if (!params.uri || !Array.isArray(params.diagnostics)) return;
    const filePath = uriToPath(params.uri);
    const diags = params.diagnostics;
    setProblemsFrom(
      "lsp",
      filePath,
      diags.map((d) => ({
        line: d.range.start.line + 1,
        col: d.range.start.character + 1,
        message: d.message,
        severity: LSP_SEVERITY_TO_PROBLEM[d.severity ?? 1] ?? "error",
        source: d.source ?? this.serverId,
      }))
    );
    const entry = this.openEntries.get(params.uri) ?? openByPath.get(filePath);
    if (entry && !entry.model.isDisposed()) {
      const markers: Monaco.editor.IMarkerData[] = diags.map((d) => ({
        ...toMonacoRange(d.range),
        message: d.message,
        severity: LSP_SEVERITY_TO_MARKER[d.severity ?? 1] ?? monaco.MarkerSeverity.Error,
        source: d.source ?? this.serverId,
        code: d.code !== undefined ? String(d.code) : undefined,
      }));
      monaco.editor.setModelMarkers(entry.model, this.markerOwner, markers);
    }
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 8000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error("LSP session disposed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.transport.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params: unknown): void {
    if (this.disposed) return;
    try {
      this.transport.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
    } catch {
      /* ignore closed transport */
    }
  }

  attachModel(path: string, model: Monaco.editor.ITextModel, languageId: string): OpenDocEntry {
    const uri = fileUri(path);
    const prev = openByPath.get(path);
    if (prev && prev.session === this && prev.model === model) return prev;
    if (prev) detachLspForPath(path);

    const entry: OpenDocEntry = {
      path,
      uri,
      languageId,
      version: 1,
      model,
      session: this,
      disposable: { dispose() {} },
    };
    entry.disposable = model.onDidChangeContent((ev) => {
      entry.version++;
      this.notify("textDocument/didChange", {
        textDocument: { uri: entry.uri, version: entry.version },
        contentChanges: ev.changes.map((c) => ({
          range: toLspRange(c.range),
          rangeLength: c.rangeLength,
          text: c.text,
        })),
      });
    });

    this.openEntries.set(uri, entry);
    openByUri.set(uri, entry);
    openByUri.set(model.uri.toString(true), entry);
    openByPath.set(path, entry);

    this.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId,
        version: entry.version,
        text: model.getValue(),
      },
    });
    return entry;
  }

  detachModel(path: string): void {
    const entry = openByPath.get(path);
    if (!entry || entry.session !== this) return;
    entry.disposable.dispose();
    if (!entry.model.isDisposed()) {
      monaco.editor.setModelMarkers(entry.model, this.markerOwner, []);
    }
    this.openEntries.delete(entry.uri);
    openByUri.delete(entry.uri);
    openByUri.delete(entry.model.uri.toString(true));
    openByPath.delete(path);
    this.notify("textDocument/didClose", { textDocument: { uri: entry.uri } });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const p of [...this.openEntries.values()].map((e) => e.path)) {
      this.detachModel(p);
    }
    this.offMessage();
    for (const pend of this.pending.values()) {
      clearTimeout(pend.timer);
      pend.reject(new Error("LSP session stopped"));
    }
    this.pending.clear();
    this.transport.stop?.();
  }
}

const sessions = new Map<string, Promise<MonacoLspSession | null>>();
const idByKey = new Map<string, string>();
const keyById = new Map<string, string>();
const msgHandlers = new Map<string, Set<(msg: string) => void>>();
const openByUri = new Map<string, OpenDocEntry>();
const openByPath = new Map<string, OpenDocEntry>();
const registeredLangs = new Set<string>();
const codeActionRaw = new WeakMap<Monaco.languages.CodeAction, LspCodeAction>();
const codeLensRaw = new WeakMap<Monaco.languages.CodeLens, LspCodeLens>();
let ipcListenerReady = false;
let stopEpoch = 0;

function ensureIpcListener() {
  if (ipcListenerReady) return;
  ipcListenerReady = true;
  void on<{ key: string; message: string }>("lsp-message", ({ key, message }) => {
    msgHandlers.get(key)?.forEach((fn) => fn(message));
  });
  void on<{ key: string; text: string }>("lsp-log", ({ key, text }) => {
    void import("../app/output").then((m) => m.logOutput("Server bahasa", `${key.split("::")[0]}: ${text}`));
  });
  void on<{ key: string }>("lsp-exit", ({ key }) => {
    const id = idByKey.get(key) ?? key;
    idByKey.delete(key);
    keyById.delete(id);
    msgHandlers.delete(key);
    const p = sessions.get(id);
    sessions.delete(id);
    void p?.then((s) => s?.dispose()).catch(() => {});
  });
}

function entryForModel(model: Monaco.editor.ITextModel): OpenDocEntry | undefined {
  const key = model.uri.toString(true);
  return openByUri.get(key) ?? (model.uri.scheme === "file" ? openByPath.get(uriToPath(key)) : undefined);
}

function ensureEditorOpener() {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelMonacoEditorOpener || typeof monaco.editor?.registerEditorOpener !== "function") return;
  g.__alexelMonacoEditorOpener = true;
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      if (resource.scheme !== "file") return false;
      const targetPath = uriToPath(resource.toString(true));
      let line = 1;
      let col = 1;
      if (selectionOrPosition) {
        if ("startLineNumber" in selectionOrPosition) {
          line = selectionOrPosition.startLineNumber;
          col = selectionOrPosition.startColumn;
        } else {
          line = selectionOrPosition.lineNumber;
          col = selectionOrPosition.column;
        }
      }
      void import("../app/actions").then((A) => A.openFile(targetPath, { line, col }));
      return true;
    },
  });
}

export function registerMonacoLspProviders(monacoLangId: string): void {
  ensureEditorOpener();
  if (!monacoLangId || registeredLangs.has(monacoLangId)) return;
  registeredLangs.add(monacoLangId);

  monaco.languages.registerCompletionItemProvider(monacoLangId, {
    triggerCharacters: [".", ":", "<", '"', "'", "/", "@", "#"],
    async provideCompletionItems(model, position, context) {
      const entry = entryForModel(model);
      if (!entry) return null;
      await entry.session.ready.catch(() => {});
      const res = await entry.session
        .request<{ items?: LspCompletionItem[]; isIncomplete?: boolean } | LspCompletionItem[] | null>("textDocument/completion", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
          context: {
            triggerKind: context.triggerKind + 1,
            ...(context.triggerCharacter ? { triggerCharacter: context.triggerCharacter } : {}),
          },
        })
        .catch(() => null);
      if (!res || model.isDisposed()) return null;
      const list = Array.isArray(res) ? res : res.items ?? [];
      const word = model.getWordUntilPosition(position);
      const defaultRange: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endLineNumber: position.lineNumber,
        endColumn: word.endColumn,
      };
      return {
        incomplete: !Array.isArray(res) && Boolean(res.isIncomplete),
        suggestions: list.map((it): Monaco.languages.CompletionItem => {
          const range = it.textEdit?.range ? toMonacoRange(it.textEdit.range) : it.textEdit?.insert ? toMonacoRange(it.textEdit.insert) : defaultRange;
          const insertText = it.textEdit?.newText ?? it.insertText ?? it.label;
          const docStr = markdownText(it.documentation);
          return {
            label: it.label,
            kind: mapCompletionKind(it.kind),
            detail: it.detail,
            documentation: docStr ? toUntrustedMarkdown(docStr) : undefined,
            sortText: it.sortText,
            filterText: it.filterText,
            insertText,
            insertTextRules: it.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range,
            preselect: it.preselect,
            additionalTextEdits: it.additionalTextEdits?.map((e) => ({ range: toMonacoRange(e.range), text: e.newText })),
          };
        }),
      };
    },
  });

  monaco.languages.registerHoverProvider(monacoLangId, {
    async provideHover(model, position) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<{ contents?: string | LspMarkupContent | LspMarkedString | LspMarkedString[]; range?: LspRange } | null>("textDocument/hover", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
        })
        .catch(() => null);
      if (!res) return null;
      const text = markdownText(res.contents);
      if (!text) return null;
      return {
        contents: [toUntrustedMarkdown(text)],
        range: res.range ? toMonacoRange(res.range) : undefined,
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(monacoLangId, {
    signatureHelpTriggerCharacters: ["(", ","],
    async provideSignatureHelp(model, position) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<{
          signatures?: { label: string; documentation?: string | LspMarkupContent; parameters?: { label: string | [number, number]; documentation?: string | LspMarkupContent }[] }[];
          activeSignature?: number;
          activeParameter?: number;
        } | null>("textDocument/signatureHelp", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
        })
        .catch(() => null);
      if (!res?.signatures?.length) return null;
      return {
        value: {
          activeSignature: res.activeSignature ?? 0,
          activeParameter: res.activeParameter ?? 0,
          signatures: res.signatures.map((sig) => ({
            label: sig.label,
            documentation: sig.documentation ? toUntrustedMarkdown(markdownText(sig.documentation)) : undefined,
            parameters: (sig.parameters ?? []).map((p) => ({
              label: p.label,
              documentation: p.documentation ? toUntrustedMarkdown(markdownText(p.documentation)) : undefined,
            })),
          })),
        },
        dispose() {},
      };
    },
  });

  monaco.languages.registerDefinitionProvider(monacoLangId, {
    async provideDefinition(model, position) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspLocation | LspLocation[] | LspLocationLink[] | null>("textDocument/definition", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
        })
        .catch(() => null);
      return mapLocations(res);
    },
  });

  monaco.languages.registerReferenceProvider(monacoLangId, {
    async provideReferences(model, position, context) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspLocation[] | null>("textDocument/references", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
          context: { includeDeclaration: context.includeDeclaration },
        })
        .catch(() => null);
      return mapLocations(res);
    },
  });

  monaco.languages.registerDocumentHighlightProvider(monacoLangId, {
    async provideDocumentHighlights(model, position) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<{ range: LspRange; kind?: number }[] | null>("textDocument/documentHighlight", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
        })
        .catch(() => null);
      if (!res?.length) return null;
      return res.map((h) => ({
        range: toMonacoRange(h.range),
        kind:
          h.kind === 3
            ? monaco.languages.DocumentHighlightKind.Write
            : h.kind === 2
              ? monaco.languages.DocumentHighlightKind.Read
              : monaco.languages.DocumentHighlightKind.Text,
      }));
    },
  });

  monaco.languages.registerRenameProvider(monacoLangId, {
    async provideRenameEdits(model, position, newName) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspWorkspaceEdit | null>("textDocument/rename", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
          newName,
        })
        .catch(() => null);
      return mapWorkspaceEdit(res);
    },
    async resolveRenameLocation(model, position) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspRange | { range: LspRange; placeholder?: string } | null>("textDocument/prepareRename", {
          textDocument: { uri: entry.uri },
          position: toLspPosition(position),
        })
        .catch(() => null);
      if (!res) {
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        return {
          range: { startLineNumber: position.lineNumber, startColumn: word.startColumn, endLineNumber: position.lineNumber, endColumn: word.endColumn },
          text: word.word,
        };
      }
      const range = "range" in res ? toMonacoRange(res.range) : toMonacoRange(res);
      const text = ("placeholder" in res && res.placeholder) || model.getValueInRange(range);
      return { range, text };
    },
  });

  monaco.languages.registerCodeActionProvider(monacoLangId, {
    async provideCodeActions(model, range, context) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<(LspCodeAction | { command: string; title: string })[] | null>("textDocument/codeAction", {
          textDocument: { uri: entry.uri },
          range: toLspRange(range),
          context: {
            diagnostics: context.markers.map((m) => ({
              range: toLspRange(m),
              message: m.message,
              severity: m.severity === monaco.MarkerSeverity.Error ? 1 : m.severity === monaco.MarkerSeverity.Warning ? 2 : 3,
              source: m.source,
            })),
            ...(context.only ? { only: [context.only] } : {}),
          },
        })
        .catch(() => null);
      if (!res?.length) return null;
      const actions: Monaco.languages.CodeAction[] = [];
      for (const raw of res) {
        if (!raw || typeof raw.title !== "string") continue;
        const lspAction = raw as LspCodeAction;
        if (!lspAction.edit && lspAction.data === undefined) continue;
        const action: Monaco.languages.CodeAction = {
          title: lspAction.title,
          kind: lspAction.kind,
          isPreferred: lspAction.isPreferred,
          edit: lspAction.edit ? mapWorkspaceEdit(lspAction.edit) : undefined,
        };
        codeActionRaw.set(action, lspAction);
        actions.push(action);
      }
      return { actions, dispose() {} };
    },
    async resolveCodeAction(codeAction) {
      const raw = codeActionRaw.get(codeAction);
      if (!raw || codeAction.edit || raw.data === undefined) return codeAction;
      const activeEntry = [...openByPath.values()][0];
      if (!activeEntry) return codeAction;
      const resolved = await activeEntry.session.request<LspCodeAction | null>("codeAction/resolve", raw).catch(() => null);
      if (resolved?.edit) {
        codeAction.edit = mapWorkspaceEdit(resolved.edit);
      }
      return codeAction;
    },
  });

  monaco.languages.registerInlayHintsProvider(monacoLangId, {
    async provideInlayHints(model, range) {
      if (getState().settings.inlayHints === false) return null;
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<{ position: LspPosition; label: string | { value: string }[]; kind?: number; paddingLeft?: boolean; paddingRight?: boolean }[] | null>(
          "textDocument/inlayHint",
          { textDocument: { uri: entry.uri }, range: toLspRange(range) }
        )
        .catch(() => null);
      if (!res?.length) return null;
      return {
        hints: res.map((h) => ({
          position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
          label: typeof h.label === "string" ? h.label : h.label.map((p) => p.value).join(""),
          kind: h.kind === 2 ? monaco.languages.InlayHintKind.Parameter : monaco.languages.InlayHintKind.Type,
          paddingLeft: h.paddingLeft,
          paddingRight: h.paddingRight,
        })),
        dispose() {},
      };
    },
  });

  monaco.languages.registerDocumentSemanticTokensProvider(monacoLangId, {
    getLegend() {
      return { tokenTypes: [...SEMANTIC_TOKEN_TYPES], tokenModifiers: DEFAULT_TOKEN_MODIFIERS };
    },
    async provideDocumentSemanticTokens(model) {
      if (getState().settings.semanticHighlighting === false) return null;
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<{ data?: number[]; resultId?: string } | null>("textDocument/semanticTokens/full", {
          textDocument: { uri: entry.uri },
        })
        .catch(() => null);
      if (!res?.data?.length) return null;
      return { resultId: res.resultId, data: new Uint32Array(res.data) };
    },
    releaseDocumentSemanticTokens() {},
  });

  monaco.languages.registerCodeLensProvider(monacoLangId, {
    async provideCodeLenses(model) {
      if (getState().settings.codeLens === false) return null;
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspCodeLens[] | null>("textDocument/codeLens", { textDocument: { uri: entry.uri } })
        .catch(() => null);
      if (!res?.length) return null;
      return {
        lenses: res.map((l) => {
          const lens: Monaco.languages.CodeLens = {
            range: toMonacoRange(l.range),
            command: l.command ? { id: l.command.command, title: l.command.title, arguments: l.command.arguments } : undefined,
          };
          codeLensRaw.set(lens, l);
          return lens;
        }),
        dispose() {},
      };
    },
    async resolveCodeLens(model, codeLens) {
      const raw = codeLensRaw.get(codeLens);
      const entry = entryForModel(model);
      if (!raw || !entry || codeLens.command?.title) return codeLens;
      const resolved = await entry.session.request<LspCodeLens | null>("codeLens/resolve", raw).catch(() => null);
      if (resolved?.command) {
        codeLens.command = { id: resolved.command.command, title: resolved.command.title, arguments: resolved.command.arguments };
      }
      return codeLens;
    },
  });

  monaco.languages.registerDocumentFormattingEditProvider(monacoLangId, {
    async provideDocumentFormattingEdits(model, options) {
      const entry = entryForModel(model);
      if (!entry) return null;
      const res = await entry.session
        .request<LspTextEdit[] | null>("textDocument/formatting", {
          textDocument: { uri: entry.uri },
          options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
        })
        .catch(() => null);
      return res?.map((e) => ({ range: toMonacoRange(e.range), text: e.newText })) ?? null;
    },
  });
}

async function getSession(serverId: string, root: string): Promise<MonacoLspSession | null> {
  const id = `${serverId}::${root}`;
  let p = sessions.get(id);
  if (!p) {
    const epoch = stopEpoch;
    p = (async () => {
      ensureIpcListener();
      try {
        const { key, initializationOptions, settings } = await call<{
          key: string;
          initializationOptions: unknown;
          settings: Record<string, unknown> | null;
        }>("lsp_start", { serverId, root });
        if (epoch !== stopEpoch) {
          void call("lsp_stop", { key }).catch(() => {});
          return null;
        }
        idByKey.set(key, id);
        keyById.set(id, key);
        const subs = new Set<(m: string) => void>();
        msgHandlers.set(key, subs);
        const transport: LspTransport = {
          send: (message) => void call("lsp_send", { key, message }).catch(() => {}),
          onMessage: (handler) => {
            subs.add(handler);
            return () => subs.delete(handler);
          },
          stop: () => void call("lsp_stop", { key }).catch(() => {}),
        };
        const session = new MonacoLspSession({ serverId, root, transport, initializationOptions, settings });
        await session.ready;
        return session;
      } catch (e) {
        console.warn("Monaco LSP gagal dimulai", serverId, e);
        void import("../app/output").then((m) =>
          m.logOutput("Server bahasa", `${serverId} gagal dimulai: ${e instanceof Error ? e.message : String(e)}`)
        );
        return null;
      }
    })();
    sessions.set(id, p);
    void p.then((s) => {
      if (!s && sessions.get(id) === p) sessions.delete(id);
    });
  }
  return p;
}

export async function attachLspForDoc(doc: {
  path: string;
  langId: string;
  monacoLangId: string;
  model: Monaco.editor.ITextModel | null;
  lsp: unknown | null;
  lspName?: string;
}): Promise<void> {
  if (!isNative || !doc.model || doc.model.isDisposed()) return;
  const s = getState();
  const root = rootForPath(doc.path, s.root, s.extraRoots);
  if (!root) return;
  const server = (await serverStatus()).find((sv) => sv.available && sv.langs.includes(doc.langId));
  if (!server) return;
  registerMonacoLspProviders(doc.monacoLangId);
  const session = await getSession(server.id, root);
  if (!session || !doc.model || doc.model.isDisposed()) return;
  doc.lsp = session;
  doc.lspName = server.name;
  session.attachModel(doc.path, doc.model, languageIdFor(doc.path, doc.langId));
}

export function detachLspForPath(path: string): void {
  const entry = openByPath.get(path);
  if (!entry) return;
  entry.session.detachModel(path);
}

export function notifyLspSave(path: string): void {
  const entry = openByPath.get(path);
  if (!entry) return;
  entry.session.notify("textDocument/didSave", { textDocument: { uri: entry.uri } });
}

export async function reattachAllLsp(): Promise<void> {
  const docs = await import("./documents");
  for (const d of docs.openDocs()) {
    if (!d.lsp) void attachLspForDoc(d);
  }
}

export async function lspRequestForPath<T = unknown>(path: string, method: string, params: unknown): Promise<T | null> {
  const entry = openByPath.get(path);
  if (!entry) return null;
  try {
    return await entry.session.request<T>(method, params);
  } catch {
    return null;
  }
}

export async function monacoWorkspaceSymbols(query: string): Promise<WorkspaceSymbol[]> {
  const out: WorkspaceSymbol[] = [];
  for (const p of sessions.values()) {
    const s = await p.catch(() => null);
    if (!s) continue;
    try {
      const res = await s.request<{ name: string; kind: number; containerName?: string; location: { uri: string; range?: LspRange } }[] | null>(
        "workspace/symbol",
        { query }
      );
      for (const item of res ?? []) {
        if (!item.location?.uri?.startsWith("file:")) continue;
        out.push({
          name: item.name,
          kind: SYMBOL_KINDS[item.kind] ?? "simbol",
          container: item.containerName || undefined,
          path: uriToPath(item.location.uri),
          line: (item.location.range?.start.line ?? 0) + 1,
          col: (item.location.range?.start.character ?? 0) + 1,
        });
      }
    } catch {
      /* server does not support workspace/symbol */
    }
  }
  return out.slice(0, 200);
}

export async function stopAllMonacoLsp(): Promise<void> {
  stopEpoch++;
  const entries = [...sessions.entries()];
  sessions.clear();
  for (const [id] of entries) {
    const key = keyById.get(id);
    if (key) {
      keyById.delete(id);
      idByKey.delete(key);
      msgHandlers.delete(key);
    }
  }
  await Promise.all(
    entries.map(async ([, p]) => {
      const s = await p.catch(() => null);
      s?.dispose();
    })
  );
}

/** Injectable session factory for deterministic unit tests without Electron IPC. */
export function _createSessionWithTransport(opts: {
  serverId: string;
  root: string;
  transport: LspTransport;
  initializationOptions?: unknown;
  settings?: Record<string, unknown> | null;
}): MonacoLspSession {
  return new MonacoLspSession(opts);
}
