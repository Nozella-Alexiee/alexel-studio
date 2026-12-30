// Keadaan bersama extension host: dokumen, editor aktif, perintah, provider, diagnostik, pengaturan.

import type { HostDocument } from "./document";
import type { Rpc } from "./rpc";
import { EventEmitter, type Diagnostic, type Position, type Selection } from "./types";
import type { Uri } from "./uri";

export interface ExtManifest {
  name: string;
  publisher?: string;
  version: string;
  displayName?: string;
  main?: string;
  activationEvents?: string[];
  contributes?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  extensionDependencies?: string[];
  extensionPack?: string[];
  engines?: { vscode?: string };
  [k: string]: unknown;
}

export interface LoadedExt {
  id: string;
  dir: string;
  manifest: ExtManifest;
  active: boolean;
  /** Aktivasi gagal: tidak dicoba lagi otomatis (registrasi setengah jadi sudah dibersihkan). */
  failed?: boolean;
  /** Ringkasan galat aktivasi terakhir untuk dilaporkan saat view/tree gagal dimuat. */
  failError?: string;
  /** Modul hasil aktivasi ekstensi (untuk `deactivate()` tanpa re-require). */
  module?: { deactivate?: () => unknown };
  activating: Promise<void> | null;
  exports: unknown;
  context: unknown;
  subscriptions: { dispose(): unknown }[];
  mementos?: { flush(): void }[];
  /** Precomputed `alexelweb://` authority host for this extension (computed only in main process). */
  webviewHost?: string;
}

export interface EditorInfo {
  uri: string;
  selections: { anchor: { l: number; c: number }; active: { l: number; c: number } }[];
  visible?: { s: { l: number; c: number }; e: { l: number; c: number } }[];
  options: { tabSize: number; insertSpaces: boolean };
}

export interface ProviderEntry {
  id: number;
  kind: string;
  selector: unknown;
  provider: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  ext: LoadedExt | null;
}

export interface TabSnapshot {
  id: string;
  label: string;
  uri?: string;
  originalUri?: string;
  modifiedUri?: string;
  kind: string;
  isActive: boolean;
  isDirty: boolean;
  isPinned: boolean;
  viewType?: string;
}

export interface TabGroupSnapshot {
  viewColumn: number;
  isActive: boolean;
  tabs: TabSnapshot[];
}

export interface NotebookCellSnapshot {
  id?: string;
  kind: 1 | 2;
  value: string;
  languageId: string;
  metadata?: Record<string, unknown>;
  outputs?: { items: { mime: string; data: string }[]; metadata?: Record<string, unknown> }[];
  executionOrder?: number | null;
}

export interface NotebookDocState {
  uri: Uri;
  notebookType: string;
  version: number;
  isDirty: boolean;
  isUntitled: boolean;
  isClosed: boolean;
  metadata: Record<string, unknown>;
  cells: NotebookCellSnapshot[];
  doc: Record<string, unknown>;
}

export interface InputSessionController {
  handleEvent: (ev: Record<string, unknown>) => void;
}

export interface VirtualPtyController {
  handleInput?: (data: string) => void;
  setDimensions?: (dims: { columns: number; rows: number }) => void;
  close?: () => void;
}

export interface HostTerminalObj {
  key: string;
  id?: number;
  name: string;
  pid?: number;
  state?: { isInteractedWith: boolean; shell?: string };
  shellIntegration?: unknown;
  exitStatus?: { code: number | undefined; reason: number };
  processId: Promise<number | undefined>;
  resolveProcessId: (pid: number | undefined) => void;
  _pidResolved?: boolean;
  sendText: (text: string, addNewLine?: boolean) => void;
  show: (preserveFocus?: boolean) => void;
  hide: () => void;
  dispose: () => void;
}

export interface HostCtx {
  rpc: Rpc;
  root: string | null;
  /** Folder workspace tambahan (multi-root) setelah `root`. */
  extraFolders: string[];
  /** Authoritative workspace trust state forwarded by main process. */
  isTrusted?: boolean;
  userData: string;
  extensions: Map<string, LoadedExt>;
  docs: Map<string, HostDocument>;
  commands: Map<string, { fn: (...a: any[]) => unknown; thisArg?: unknown; ext: LoadedExt | null; editor?: boolean }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  providers: Map<number, ProviderEntry>;
  diagnostics: Map<string, Map<string, Diagnostic[]>>;
  /** Pengaturan pemakai (kunci datar "a.b.c") dan bawaan dari contributes.configuration. */
  settings: Record<string, unknown>;
  defaults: Map<string, unknown>;
  /** Pengaturan inti dari Alexel Studio (editor.tabSize, files.autoSave, …); di bawah pengaturan pemakai. */
  core: Record<string, unknown>;
  activeEditor: EditorInfo | null;
  decorationTypes: Map<number, unknown>;
  treeProviders: Map<string, { provider: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Tampilan webview di sidebar (viewId → provider). */
  webviewViews: Map<string, { provider: { resolveWebviewView(view: unknown, ctx: unknown, token: unknown): unknown }; ext: LoadedExt | null; make: (title: string) => Record<string, unknown> }>;
  /** Editor kustom (viewType → provider), dibuka lewat vscode.openWith. */
  customEditors: Map<string, { provider: Record<string, any>; ext: LoadedExt | null; make: (title: string, column: unknown) => Record<string, unknown> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Panel webview yang hidup (id → penangan peristiwa dari renderer). */
  webviews: Map<number, { message: (m: unknown) => void; disposed: () => void; state: (s: { active: boolean; visible: boolean }) => void }>;
  /** Callback visibilitas WebviewView per viewId (untuk `onDidChangeVisibility` dan `view.visible`). */
  webviewViewMeta?: Map<string, { view: { visible: boolean }; onVisible: EventEmitter<void> }>;
  /** Fallback precomputed `alexelweb://` authority host for unowned webviews. */
  webviewHostFallback?: string;
  /** Peta kapabilitas per ekstensi (lowercase id -> set kapabilitas). */
  capabilities?: Map<string, Set<string>>;
  /** Per-extension network domain allowlist (lowercase id -> exact or `*.domain.tld` patterns). */
  networkAllowlist?: Map<string, string[]>;
  /** Provider dekorasi berkas di Explorer. */
  fileDecorationProviders?: Map<number, { provider: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Registered VS Code authentication providers (`vscode.authentication`). */
  authProviders?: Map<string, { id: string; label: string; provider: any; options?: unknown; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Active SCM controllers (`vscode.scm`). */
  scmControllers?: Map<string, unknown>;
  /** Active Comment controllers (`vscode.comments`). */
  commentControllers?: Map<string, unknown>;
  /** Registered debug providers (`vscode.debug`). */
  debugProviders?: Map<number, { id: number; kind: "config" | "descriptor" | "tracker"; debugType: string; provider: any; extra?: unknown; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Active debug breakpoints (`vscode.debug.breakpoints`). */
  debugBreakpoints?: unknown[];
  /** Active debug session shared across extensions (`vscode.debug.activeDebugSession`). */
  activeDebugSession?: Record<string, unknown>;
  /** Shared active task executions across extensions (`vscode.tasks.taskExecutions`). */
  taskExecutions?: unknown[];
  /** Per-extension environmentVariableCollection entries (`context.environmentVariableCollection`). */
  envCollections?: Map<string, { variable: string; type: 1 | 2 | 3; value: string; options?: unknown }[]>;
  /** Active stateful `window.createInputBox()` sessions. */
  inputBoxSessions?: Map<number, InputSessionController>;
  /** Active stateful `window.createQuickPick()` sessions. */
  quickPickSessions?: Map<number, InputSessionController>;
  /** Registered webview panel serializers (`window.registerWebviewPanelSerializer`). */
  webviewSerializers?: Map<string, { serializer: { deserializeWebviewPanel(panel: unknown, state: unknown): unknown }; ext: LoadedExt | null }>;
  /** Registered custom file system providers (`workspace.registerFileSystemProvider`). */
  fsProviders?: Map<string, { scheme: string; provider: any; options?: { isCaseSensitive?: boolean; isReadonly?: boolean }; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Active virtual pseudoterminals (`tasks.CustomExecution` / `ExtensionTerminalOptions`). */
  virtualPtys?: Map<number, VirtualPtyController>;
  /** Synchronized live terminals tracked by `window.terminals` / `window.activeTerminal`. */
  terminals?: Map<string, HostTerminalObj>;
  /** Currently focused terminal key from `host/terminalsChanged`. */
  activeTerminalKey?: string | null;
  /** Registered URI handlers (`window.registerUriHandler`, keyed by lowercase extId). */
  uriHandlers?: Map<string, { handler: { handleUri(uri: Uri): unknown }; ext: LoadedExt }>;
  /** Registered virtual text document content providers (`workspace.registerTextDocumentContentProvider`). */
  docContentProviders?: Map<string, { scheme: string; provider: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Synchronized split tab groups from renderer. */
  tabGroups?: TabGroupSnapshot[];
  /** Synchronized visible text editor URIs per view column. */
  visibleEditorUris?: { uri: string; viewColumn: number }[];
  /** Registered `vscode.lm` tools (`lm.registerTool`). */
  lmTools?: Map<string, { name: string; tool: any; ext: LoadedExt | null; metadata?: Record<string, unknown> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Registered `vscode.lm` MCP server definition providers. */
  mcpDefProviders?: Map<string, { id: string; provider: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Registered `vscode.chat` participants (`chat.createChatParticipant`). */
  chatParticipants?: Map<string, { id: string; handler: any; ext: LoadedExt | null; meta: Record<string, unknown> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Open notebooks synchronized with renderer or opened via `workspace.openNotebookDocument`. */
  notebooks?: Map<string, NotebookDocState>;
  /** Active notebook URI in renderer. */
  activeNotebookUri?: string | null;
  /** Visible notebook URIs in renderer. */
  visibleNotebookUris?: string[];
  /** Registered `vscode.notebooks` controllers. */
  notebookControllers?: Map<string, { id: string; notebookType: string; label: string; controller: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Registered `workspace.registerNotebookSerializer` serializers. */
  notebookSerializers?: Map<string, { notebookType: string; serializer: any; ext: LoadedExt | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  events: {
    openDoc: EventEmitter<HostDocument>;
    closeDoc: EventEmitter<HostDocument>;
    changeDoc: EventEmitter<{ document: HostDocument; contentChanges: { range: import("./types").Range; rangeOffset: number; rangeLength: number; text: string }[]; reason: undefined }>;
    saveDoc: EventEmitter<HostDocument>;
    activeEditor: EventEmitter<unknown>;
    visibleEditors: EventEmitter<unknown[]>;
    selection: EventEmitter<{ textEditor: unknown; selections: Selection[]; kind: undefined }>;
    config: EventEmitter<{ affectsConfiguration(section: string, scope?: unknown): boolean }>;
    diagnostics: EventEmitter<{ uris: Uri[] }>;
    folders: EventEmitter<{ added: unknown[]; removed: unknown[] }>;
    fsChanged: EventEmitter<{ kind: "create" | "change" | "delete"; uri: Uri }>;
    tabsChanged: EventEmitter<{ opened: unknown[]; closed: unknown[]; changed: unknown[] }>;
    tabGroupsChanged: EventEmitter<{ opened: unknown[]; closed: unknown[]; changed: unknown[] }>;
    openNotebook: EventEmitter<unknown>;
    closeNotebook: EventEmitter<unknown>;
    changeNotebook: EventEmitter<unknown>;
    activeNotebookEditor: EventEmitter<unknown>;
    visibleNotebookEditors: EventEmitter<unknown[]>;
    openTerminal: EventEmitter<HostTerminalObj>;
    closeTerminal: EventEmitter<HostTerminalObj>;
    activeTerminal: EventEmitter<HostTerminalObj | undefined>;
    authSessionsChanged?: EventEmitter<{ provider: { id: string; label: string } }>;
    debugBreakpointsChanged?: EventEmitter<{ added: unknown[]; removed: unknown[]; changed: unknown[] }>;
    debugSessionStarted?: EventEmitter<unknown>;
    debugSessionTerminated?: EventEmitter<unknown>;
    debugActiveSessionChanged?: EventEmitter<unknown>;
    debugCustomEvent?: EventEmitter<unknown>;
    lmChatModelsChanged?: EventEmitter<void>;
    taskStarted?: EventEmitter<unknown>;
    taskEnded?: EventEmitter<unknown>;
    taskProcessStarted?: EventEmitter<unknown>;
    taskProcessEnded?: EventEmitter<unknown>;
  };
  activate(id: string, reason?: string): Promise<void>;
  activateByEvent(event: string): Promise<void>;
  log(ext: LoadedExt | null, line: string): void;
  positionOf(p: { l: number; c: number }): Position;
}

const EMPTY_CAPS = new Set<string>();

export function requireCapability(hc: HostCtx, ext: LoadedExt | null, cap: "filesystem" | "network" | "terminal" | "env"): void {
  if (!ext || !hc.capabilities) return;
  const allowed = hc.capabilities.get(ext.id.toLowerCase()) ?? EMPTY_CAPS;
  if (!allowed.has(cap)) {
    hc.rpc.notify("security/capabilityDenied", { extId: ext.id, capability: cap });
    throw new Error(`Permission denied: extension '${ext.id}' lacks '${cap}' capability.`);
  }
}

function normalizeHost(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (s.startsWith("[") && s.endsWith("]")) return s.slice(1, -1);
  return s;
}

/** Exact or wildcard (`*.domain.tld`) hostname matcher for `extNetworkAllowlist`. */
export function matchesDomainPattern(hostname: string, pattern: string): boolean {
  const host = normalizeHost(hostname);
  const pat = normalizeHost(pattern);
  if (!host || !pat) return false;
  if (pat.startsWith("*.")) {
    const suffix = pat.slice(2);
    if (!suffix || suffix.includes("*")) return false;
    return host.length > suffix.length + 1 && host.endsWith(`.${suffix}`);
  }
  if (pat.includes("*")) return false;
  return host === pat;
}

function stripPortFromHost(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(1, end) : trimmed;
  }
  const idx = trimmed.lastIndexOf(":");
  if (idx > 0 && /^\d+$/.test(trimmed.slice(idx + 1)) && trimmed.indexOf(":") === idx) {
    return trimmed.slice(0, idx);
  }
  return trimmed;
}

/** Extract target hostname from URL, Request, string, or Node net/http options object. */
export function extractHostnameFromTarget(target: unknown): string | null {
  if (target === null || target === undefined) return null;
  if (target instanceof URL) return target.hostname ? normalizeHost(target.hostname) : null;
  if (typeof target === "string") {
    const s = target.trim();
    if (!s) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
      try {
        const u = new URL(s);
        return u.hostname ? normalizeHost(u.hostname) : null;
      } catch {
        return null;
      }
    }
    const bare = stripPortFromHost(s.split(/[/?#]/)[0]);
    return bare ? normalizeHost(bare) : null;
  }
  if (typeof target === "object") {
    const obj = target as Record<string, unknown>;
    if (typeof obj.url === "string") return extractHostnameFromTarget(obj.url);
    if (typeof obj.href === "string") return extractHostnameFromTarget(obj.href);
    if (typeof obj.hostname === "string" && obj.hostname.trim()) return normalizeHost(obj.hostname);
    if (typeof obj.host === "string" && obj.host.trim()) return normalizeHost(stripPortFromHost(obj.host));
    if (typeof obj.servername === "string" && obj.servername.trim()) return normalizeHost(obj.servername);
  }
  return null;
}

/**
 * Enforce both `'network'` capability and per-extension `extNetworkAllowlist` (if configured).
 * Unset or empty allowlist preserves existing `'network'` capability behavior.
 */
export function requireNetworkDomain(hc: HostCtx, ext: LoadedExt | null, target: unknown, contextLabel = "network"): void {
  requireCapability(hc, ext, "network");
  if (!ext || !hc.networkAllowlist) return;
  const patterns = hc.networkAllowlist.get(ext.id.toLowerCase());
  if (!patterns || patterns.length === 0) return;
  const hostname = extractHostnameFromTarget(target);
  if (!hostname || !patterns.some((p) => matchesDomainPattern(hostname, p))) {
    hc.rpc.notify("security/networkDenied", {
      extId: ext.id,
      host: hostname ?? "<unknown>",
      allowlist: patterns,
      context: contextLabel,
    });
    throw new Error(
      `Permission denied: extension '${ext.id}' cannot access host '${hostname ?? "<unknown>"}' (blocked by extNetworkAllowlist at ${contextLabel}).`
    );
  }
}

export function newEvents(): HostCtx["events"] {
  return {
    openDoc: new EventEmitter(),
    closeDoc: new EventEmitter(),
    changeDoc: new EventEmitter(),
    saveDoc: new EventEmitter(),
    activeEditor: new EventEmitter(),
    visibleEditors: new EventEmitter(),
    selection: new EventEmitter(),
    config: new EventEmitter(),
    diagnostics: new EventEmitter(),
    folders: new EventEmitter(),
    fsChanged: new EventEmitter(),
    tabsChanged: new EventEmitter(),
    tabGroupsChanged: new EventEmitter(),
    openNotebook: new EventEmitter(),
    closeNotebook: new EventEmitter(),
    changeNotebook: new EventEmitter(),
    activeNotebookEditor: new EventEmitter(),
    visibleNotebookEditors: new EventEmitter(),
    openTerminal: new EventEmitter(),
    closeTerminal: new EventEmitter(),
    activeTerminal: new EventEmitter(),
    authSessionsChanged: new EventEmitter(),
    debugBreakpointsChanged: new EventEmitter(),
    debugSessionStarted: new EventEmitter(),
    debugSessionTerminated: new EventEmitter(),
    debugActiveSessionChanged: new EventEmitter(),
    debugCustomEvent: new EventEmitter(),
    lmChatModelsChanged: new EventEmitter(),
    taskStarted: new EventEmitter(),
    taskEnded: new EventEmitter(),
    taskProcessStarted: new EventEmitter(),
    taskProcessEnded: new EventEmitter(),
  };
}
