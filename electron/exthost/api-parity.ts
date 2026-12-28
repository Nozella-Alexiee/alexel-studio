// VS Code Extension Host API Parity (v3.0.0 Phase 5):
// - vscode.authentication (backed by OS Keychain + GitHub login + custom extension providers)
// - vscode.scm (SourceControl + ResourceGroups + inputBox)
// - vscode.comments (CommentController + CommentThreads)
// - vscode.debug (DebugConfigurationProvider, DebugAdapterDescriptorFactory, breakpoints, sessions)
// - context.environmentVariableCollection (capability-gated terminal env mutations)

import { requireCapability, type HostCtx, type LoadedExt, type NotebookCellSnapshot, type NotebookDocState } from "./context";
import { HostDocument } from "./document";
import * as T from "./types";
import { Uri } from "./uri";

export interface AuthSession {
  id: string;
  accessToken: string;
  account: { id: string; label: string };
  scopes: readonly string[];
}

export interface AuthProviderLike {
  onDidChangeSessions?: unknown;
  getSessions(scopes?: readonly string[], options?: Record<string, unknown>): Promise<readonly AuthSession[]> | readonly AuthSession[];
  createSession(scopes: readonly string[], options?: Record<string, unknown>): Promise<AuthSession>;
  removeSession?(sessionId: string): Promise<void> | void;
}

export interface EnvMutatorEntry {
  type: 1 | 2 | 3; // 1 = Replace, 2 = Append, 3 = Prepend
  value: string;
  options?: { applyAtProcessCreation?: boolean; applyAtShellIntegration?: boolean };
}

let scmSeq = 0;
let commentSeq = 0;
let debugProviderSeq = 0;

// ---------------- vscode.authentication ----------------

export function authenticationApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.authProviders ??= new Map();
  hc.events.authSessionsChanged ??= new T.EventEmitter<{ provider: { id: string; label: string } }>();
  const onDidChangeSessions = hc.events.authSessionsChanged;
  const consentedCrossExt = new Set<string>();

  return {
    onDidChangeSessions: onDidChangeSessions.event,

    registerAuthenticationProvider(
      id: string,
      label: string,
      provider: AuthProviderLike,
      options?: { supportsMultipleAccounts?: boolean }
    ) {
      if (id === "github" || id === "github-enterprise") {
        throw new Error(`Permission denied: cannot override built-in authentication provider '${id}'.`);
      }
      const existing = hc.authProviders!.get(id);
      if (existing && existing.ext && (!ext || existing.ext.id.toLowerCase() !== ext.id.toLowerCase())) {
        throw new Error(`Permission denied: authentication provider '${id}' is already registered by another extension.`);
      }
      hc.authProviders!.set(id, { id, label, provider, options, ext });
      const sub =
        typeof (provider as { onDidChangeSessions?: (cb: () => void) => { dispose(): void } }).onDidChangeSessions === "function"
          ? (provider as { onDidChangeSessions: (cb: () => void) => { dispose(): void } }).onDidChangeSessions(() => {
              onDidChangeSessions.fire({ provider: { id, label } });
            })
          : null;
      return new T.Disposable(() => {
        sub?.dispose();
        if (hc.authProviders?.get(id)?.provider === provider) hc.authProviders.delete(id);
      });
    },

    async getAccounts(providerId: string): Promise<{ id: string; label: string }[]> {
      const reg = hc.authProviders?.get(providerId);
      if (reg) {
        if (reg.ext && ext && reg.ext.id.toLowerCase() !== ext.id.toLowerCase()) {
          requireCapability(hc, ext, "network");
          const baseKey = `${ext.id.toLowerCase()}:${providerId}`;
          const hasLocal = consentedCrossExt.has(baseKey) || [...consentedCrossExt].some((k) => k.startsWith(`${baseKey}:`));
          const hasPersisted = hasLocal
            ? true
            : (await hc.rpc.request<boolean>("auth/checkGrant", { extId: ext.id, providerId, scopes: [] }).catch(() => false)) === true;
          if (!hasPersisted) return [];
        }
        const list = await reg.provider.getSessions(undefined);
        const seen = new Map<string, { id: string; label: string }>();
        for (const s of list ?? []) seen.set(s.account.id, s.account);
        return [...seen.values()];
      }
      const session = await this.getSession(providerId, [], { silent: true });
      return session ? [session.account] : [];
    },

    async getSession(
      providerId: string,
      scopes: readonly string[],
      options?: { createIfNone?: boolean; forceNewSession?: boolean | { detail?: string }; clearSessionPreference?: boolean; silent?: boolean }
    ): Promise<AuthSession | undefined> {
      const wantScopes = Array.isArray(scopes) ? [...scopes] : [];
      const reg = hc.authProviders?.get(providerId);
      if (reg) {
        if (reg.ext && (!ext || reg.ext.id.toLowerCase() !== ext.id.toLowerCase())) {
          requireCapability(hc, ext, "network");
          const scopeKey = [...wantScopes].sort().join(",");
          const consentKey = `${ext?.id.toLowerCase() ?? ""}:${providerId}:${scopeKey}`;
          let granted = consentedCrossExt.has(consentKey);
          if (!granted && ext) {
            granted =
              (await hc.rpc
                .request<boolean>("auth/checkGrant", { extId: ext.id, providerId, scopes: wantScopes })
                .catch(() => false)) === true;
            if (granted) consentedCrossExt.add(consentKey);
          }
          if (!granted) {
            if (options?.silent || (!options?.createIfNone && !options?.forceNewSession)) return undefined;
            const scopeDetail = wantScopes.length ? ` (scopes: ${wantScopes.join(", ")})` : "";
            const picked = await hc.rpc
              .request<number | null>("ui/message", {
                level: "info",
                text: `Allow extension '${ext?.id ?? "unknown"}' to sign in using '${reg.label}'${scopeDetail}?`,
                items: ["Deny", "Allow"],
                modal: true,
              })
              .catch(() => null);
            if (picked !== 1) return undefined;
            consentedCrossExt.add(consentKey);
            if (ext) {
              await hc.rpc
                .request("auth/recordGrant", { extId: ext.id, providerId, scopes: wantScopes })
                .catch(() => {});
            }
          }
        }
        const existing = await reg.provider.getSessions(wantScopes);
        const hit = (existing ?? []).find((s: AuthSession) => wantScopes.every((sc) => s.scopes.includes(sc)));
        if (hit && !options?.forceNewSession) return hit;
        if (options?.createIfNone || options?.forceNewSession) {
          const created = await reg.provider.createSession(wantScopes, options as Record<string, unknown>);
          onDidChangeSessions.fire({ provider: { id: reg.id, label: reg.label } });
          return created;
        }
        return undefined;
      }

      // Built-in OS Keychain + GitHub authentication bridge via main process.
      if (!ext) {
        throw new Error("Permission denied: built-in authentication requires an extension context.");
      }
      requireCapability(hc, ext, "network");
      try {
        const res = await hc.rpc.request<AuthSession | null>("auth/getSession", {
          providerId,
          scopes: wantScopes,
          createIfNone: !!options?.createIfNone,
          forceNewSession: !!options?.forceNewSession,
          silent: !!options?.silent,
          extId: ext.id,
        });
        return res ?? undefined;
      } catch {
        return undefined;
      }
    },
  };
}

// ---------------- vscode.scm ----------------

export function scmApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.scmControllers ??= new Map();
  return {
    createSourceControl(id: string, label: string, rootUri?: Uri) {
      const key = `${ext?.id ?? "host"}:${id}:${++scmSeq}`;
      const groups = new Map<string, { id: string; label: string; hideWhenEmpty: boolean; resourceStates: unknown[]; dispose(): void }>();
      let inputVal = "";
      let inputPlaceholder = "";
      let inputEnabled = true;
      let inputVisible = true;
      let count: number | undefined;

      const emitScm = () => {
        hc.rpc.notify("ui/scmUpdated", {
          key,
          id,
          label,
          owner: ext?.id,
          rootUri: rootUri?.toString() ?? null,
          inputValue: inputVal,
          count: count ?? [...groups.values()].reduce((sum, g) => sum + g.resourceStates.length, 0),
          groups: [...groups.values()].map((g) => ({
            id: g.id,
            label: g.label,
            hideWhenEmpty: g.hideWhenEmpty,
            count: g.resourceStates.length,
          })),
        });
      };

      const inputBox = {
        get value() {
          return inputVal;
        },
        set value(v: string) {
          inputVal = String(v ?? "");
          emitScm();
        },
        get placeholder() {
          return inputPlaceholder;
        },
        set placeholder(v: string) {
          inputPlaceholder = String(v ?? "");
        },
        get enabled() {
          return inputEnabled;
        },
        set enabled(v: boolean) {
          inputEnabled = !!v;
        },
        get visible() {
          return inputVisible;
        },
        set visible(v: boolean) {
          inputVisible = !!v;
        },
      };

      const sc = {
        id,
        label,
        rootUri,
        inputBox,
        quickDiffProvider: undefined as unknown,
        commitTemplate: undefined as string | undefined,
        acceptInputCommand: undefined as unknown,
        statusBarCommands: undefined as unknown[] | undefined,
        get count() {
          return count;
        },
        set count(v: number | undefined) {
          count = v;
          emitScm();
        },
        createResourceGroup(groupId: string, groupLabel: string) {
          let states: unknown[] = [];
          const grp = {
            id: groupId,
            label: groupLabel,
            hideWhenEmpty: false,
            get resourceStates() {
              return states;
            },
            set resourceStates(next: unknown[]) {
              states = Array.isArray(next) ? [...next] : [];
              emitScm();
            },
            dispose() {
              groups.delete(groupId);
              emitScm();
            },
          };
          groups.set(groupId, grp);
          emitScm();
          return grp;
        },
        dispose() {
          groups.clear();
          hc.scmControllers?.delete(key);
          hc.rpc.notify("ui/scmUpdated", { key, id, removed: true });
        },
      };

      hc.scmControllers!.set(key, sc);
      emitScm();
      return sc;
    },
  };
}

// ---------------- vscode.comments ----------------

export function commentsApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.commentControllers ??= new Map();
  return {
    createCommentController(id: string, label: string) {
      const key = `${ext?.id ?? "host"}:${id}:${++commentSeq}`;
      const threads = new Map<string, Record<string, unknown>>();
      let threadSeq = 0;

      const ctrl = {
        id,
        label,
        options: undefined as Record<string, unknown> | undefined,
        commentingRangeProvider: undefined as unknown,
        reactionHandler: undefined as unknown,
        createCommentThread(uri: Uri, range: unknown, comments: unknown[]) {
          const threadId = `${key}:t${++threadSeq}`;
          let curComments = Array.isArray(comments) ? [...comments] : [];
          let curCollapsible = 1;
          let curCanReply = true;
          let curLabel: string | undefined;
          let curContextValue: string | undefined;

          const emitThread = (removed = false) => {
            hc.rpc.notify("ui/commentThreadUpdated", {
              controllerId: id,
              owner: ext?.id,
              threadId,
              uri: uri.toString(),
              removed,
              label: curLabel,
              collapsibleState: curCollapsible,
              canReply: curCanReply,
              commentsCount: curComments.length,
            });
          };

          const thread = {
            uri,
            range,
            get comments() {
              return curComments;
            },
            set comments(next: unknown[]) {
              curComments = Array.isArray(next) ? [...next] : [];
              emitThread();
            },
            get collapsibleState() {
              return curCollapsible;
            },
            set collapsibleState(v: number) {
              curCollapsible = v;
              emitThread();
            },
            get canReply() {
              return curCanReply;
            },
            set canReply(v: boolean) {
              curCanReply = !!v;
              emitThread();
            },
            get label() {
              return curLabel;
            },
            set label(v: string | undefined) {
              curLabel = v;
              emitThread();
            },
            get contextValue() {
              return curContextValue;
            },
            set contextValue(v: string | undefined) {
              curContextValue = v;
            },
            dispose() {
              threads.delete(threadId);
              emitThread(true);
            },
          };

          threads.set(threadId, thread);
          emitThread();
          return thread;
        },
        dispose() {
          for (const t of threads.values()) (t as { dispose?: () => void }).dispose?.();
          threads.clear();
          hc.commentControllers?.delete(key);
        },
      };

      hc.commentControllers!.set(key, ctrl);
      return ctrl;
    },
  };
}

// ---------------- vscode.debug ----------------

export function debugApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.debugProviders ??= new Map();
  hc.debugBreakpoints ??= [];
  hc.events.debugBreakpointsChanged ??= new T.EventEmitter<{ added: unknown[]; removed: unknown[]; changed: unknown[] }>();
  hc.events.debugSessionStarted ??= new T.EventEmitter<unknown>();
  hc.events.debugSessionTerminated ??= new T.EventEmitter<unknown>();
  hc.events.debugActiveSessionChanged ??= new T.EventEmitter<unknown>();
  hc.events.debugCustomEvent ??= new T.EventEmitter<unknown>();
  const onDidChangeBreakpoints = hc.events.debugBreakpointsChanged;
  const onDidStartDebugSession = hc.events.debugSessionStarted;
  const onDidTerminateDebugSession = hc.events.debugSessionTerminated;
  const onDidChangeActiveDebugSession = hc.events.debugActiveSessionChanged;
  const onDidReceiveDebugSessionCustomEvent = hc.events.debugCustomEvent;

  const reg = (kind: "config" | "descriptor" | "tracker", debugType: string, provider: unknown, extra?: unknown) => {
    const id = ++debugProviderSeq;
    hc.debugProviders!.set(id, { id, kind, debugType, provider, extra, ext });
    hc.rpc.notify("ui/debugProviderRegistered", { id, kind, debugType, owner: ext?.id });
    return new T.Disposable(() => {
      hc.debugProviders?.delete(id);
      hc.rpc.notify("ui/debugProviderRegistered", { id, removed: true });
    });
  };

  return {
    get activeDebugSession() {
      return hc.activeDebugSession;
    },
    get breakpoints() {
      return [...(hc.debugBreakpoints ?? [])];
    },
    activeDebugConsole: {
      append: (value: string) => hc.rpc.notify("ui/output", { channel: "Debug Console", source: ext?.id, text: value }),
      appendLine: (value: string) => hc.rpc.notify("ui/output", { channel: "Debug Console", source: ext?.id, text: `${value}\n` }),
    },
    onDidChangeBreakpoints: onDidChangeBreakpoints.event,
    onDidStartDebugSession: onDidStartDebugSession.event,
    onDidTerminateDebugSession: onDidTerminateDebugSession.event,
    onDidChangeActiveDebugSession: onDidChangeActiveDebugSession.event,
    onDidReceiveDebugSessionCustomEvent: onDidReceiveDebugSessionCustomEvent.event,

    registerDebugConfigurationProvider: (debugType: string, provider: unknown, triggerKind?: number) =>
      reg("config", debugType, provider, triggerKind),
    registerDebugAdapterDescriptorFactory: (debugType: string, factory: unknown) => reg("descriptor", debugType, factory),
    registerDebugAdapterTrackerFactory: (debugType: string, factory: unknown) => reg("tracker", debugType, factory),

    addBreakpoints(bps: readonly unknown[]) {
      const added: unknown[] = [];
      for (const b of bps ?? []) {
        if (!hc.debugBreakpoints!.includes(b)) {
          hc.debugBreakpoints!.push(b);
          added.push(b);
        }
      }
      if (added.length) onDidChangeBreakpoints.fire({ added, removed: [], changed: [] });
    },

    removeBreakpoints(bps: readonly unknown[]) {
      const removed: unknown[] = [];
      for (const b of bps ?? []) {
        const idx = hc.debugBreakpoints!.indexOf(b);
        if (idx >= 0) {
          hc.debugBreakpoints!.splice(idx, 1);
          removed.push(b);
        }
      }
      if (removed.length) onDidChangeBreakpoints.fire({ added: [], removed, changed: [] });
    },

    async startDebugging(folder: unknown, nameOrConfig: string | Record<string, unknown>, parentOrOpts?: unknown): Promise<boolean> {
      requireCapability(hc, ext, "terminal");
      let config: Record<string, unknown> = typeof nameOrConfig === "string" ? { name: nameOrConfig } : { ...nameOrConfig };
      // Resolve through registered DebugConfigurationProviders for matching debug type.
      const dbgType = typeof config.type === "string" ? config.type : "";
      if (dbgType && hc.debugProviders) {
        for (const p of hc.debugProviders.values()) {
          if (p.kind !== "config" || p.debugType !== dbgType) continue;
          const resolver = (p.provider as { resolveDebugConfiguration?: (f: unknown, c: Record<string, unknown>) => unknown }).resolveDebugConfiguration;
          if (typeof resolver === "function") {
            const next = await resolver.call(p.provider, folder, config);
            if (!next) return false;
            config = next as Record<string, unknown>;
          }
        }
      }
      const session = {
        id: `dbg-${Date.now().toString(36)}`,
        type: String(config.type ?? "unknown"),
        name: String(config.name ?? "Debug Session"),
        workspaceFolder: folder,
        configuration: config,
        customRequest: async (command: string, args?: unknown) =>
          hc.rpc.request("ui/debugCustomRequest", { command, args }),
      };
      const prevSession = hc.activeDebugSession;
      hc.activeDebugSession = session;
      try {
        const ok = await hc.rpc.request<boolean>("ui/startDebugging", { config, opts: parentOrOpts ?? null, owner: ext?.id });
        if (ok === false) {
          hc.activeDebugSession = prevSession;
          return false;
        }
        onDidStartDebugSession.fire(session);
        onDidChangeActiveDebugSession.fire(session);
        return true;
      } catch {
        hc.activeDebugSession = prevSession;
        return false;
      }
    },

    async stopDebugging(session?: Record<string, unknown>): Promise<void> {
      const target = session ?? hc.activeDebugSession;
      if (!target) return;
      if (target === hc.activeDebugSession) {
        hc.activeDebugSession = undefined;
        onDidChangeActiveDebugSession.fire(undefined);
      }
      onDidTerminateDebugSession.fire(target);
      await hc.rpc.request("ui/stopDebugging", { sessionId: target.id }).catch(() => {});
    },
  };
}

// ---------------- context.environmentVariableCollection ----------------

export function createEnvVariableCollection(hc: HostCtx, ext: LoadedExt) {
  hc.envCollections ??= new Map();
  const entries = new Map<string, EnvMutatorEntry>();
  let persistent = true;
  let description: string | undefined;

  const sync = () => {
    const snapshot = [...entries.entries()].map(([variable, mutator]) => ({ variable, ...mutator }));
    hc.envCollections!.set(ext.id, snapshot);
    hc.rpc.notify("ui/envCollectionChanged", { extId: ext.id, persistent, description, entries: snapshot });
  };

  const api = {
    get persistent() {
      return persistent;
    },
    set persistent(v: boolean) {
      persistent = !!v;
      sync();
    },
    get description() {
      return description;
    },
    set description(v: string | undefined) {
      description = v;
      sync();
    },
    replace(variable: string, value: string, options?: EnvMutatorEntry["options"]) {
      requireCapability(hc, ext, "env");
      entries.set(variable, { type: 1, value: String(value), options });
      sync();
    },
    append(variable: string, value: string, options?: EnvMutatorEntry["options"]) {
      requireCapability(hc, ext, "env");
      entries.set(variable, { type: 2, value: String(value), options });
      sync();
    },
    prepend(variable: string, value: string, options?: EnvMutatorEntry["options"]) {
      requireCapability(hc, ext, "env");
      entries.set(variable, { type: 3, value: String(value), options });
      sync();
    },
    get(variable: string) {
      return entries.get(variable);
    },
    forEach(cb: (variable: string, mutator: EnvMutatorEntry, collection: unknown) => void, thisArg?: unknown) {
      for (const [k, v] of entries) cb.call(thisArg, k, v, api);
    },
    delete(variable: string) {
      requireCapability(hc, ext, "env");
      entries.delete(variable);
      sync();
    },
    clear() {
      requireCapability(hc, ext, "env");
      entries.clear();
      sync();
    },
    getScoped() {
      return api;
    },
    [Symbol.iterator]() {
      return entries[Symbol.iterator]();
    },
  };

  return api;
}

// ---------------- vscode.lm & vscode.chat (v5.0.0 Phase 2) ----------------

export interface SerializedMcpServerDef {
  providerId: string;
  owner?: string;
  label: string;
  kind: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  version?: string;
}

export function serializeMcpServerDef(raw: unknown, providerId: string, owner?: string): SerializedMcpServerDef | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const label = typeof d.label === "string" && d.label.trim() ? d.label.trim() : providerId;
  const version = typeof d.version === "string" ? d.version : undefined;
  if (typeof d.command === "string" && d.command.trim()) {
    const args = Array.isArray(d.args) ? d.args.map(String) : [];
    const env: Record<string, string> = {};
    if (d.env && typeof d.env === "object") {
      for (const [k, v] of Object.entries(d.env as Record<string, unknown>)) {
        if (v !== null && v !== undefined) env[k] = String(v);
      }
    }
    const cwd = d.cwd instanceof Uri ? d.cwd.fsPath : typeof d.cwd === "string" ? d.cwd : undefined;
    return { providerId, owner, label, kind: "stdio", command: d.command, args, env, cwd, version };
  }
  const rawUri = d.uri ?? d.url;
  const url = rawUri instanceof Uri ? rawUri.toString() : typeof rawUri === "string" ? rawUri : "";
  if (url) {
    const headers: Record<string, string> = {};
    if (d.headers && typeof d.headers === "object") {
      for (const [k, v] of Object.entries(d.headers as Record<string, unknown>)) {
        if (v !== null && v !== undefined) headers[k] = String(v);
      }
    }
    return { providerId, owner, label, kind: "http", url, headers, version };
  }
  return null;
}

export function serializeToolResult(raw: unknown): { text: string; parts: { type: string; value: unknown }[] } {
  const parts: { type: string; value: unknown }[] = [];
  const list =
    raw && typeof raw === "object" && "content" in (raw as Record<string, unknown>) && Array.isArray((raw as { content: unknown[] }).content)
      ? (raw as { content: unknown[] }).content
      : raw !== undefined && raw !== null
        ? [raw]
        : [];
  for (const item of list) {
    if (typeof item === "string") {
      parts.push({ type: "text", value: item });
    } else if (item instanceof T.LanguageModelTextPart || (item && typeof item === "object" && typeof (item as { value?: unknown }).value === "string")) {
      parts.push({ type: "text", value: String((item as { value: unknown }).value) });
    } else {
      parts.push({ type: "json", value: item });
    }
  }
  const text = parts.map((p) => (p.type === "text" ? String(p.value) : JSON.stringify(p.value))).join("\n");
  return { text, parts };
}

export function lmApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.lmTools ??= new Map();
  hc.mcpDefProviders ??= new Map();
  hc.events.lmChatModelsChanged ??= new T.EventEmitter<void>();
  const onDidChangeChatModels = hc.events.lmChatModelsChanged;

  return {
    get tools() {
      return [...hc.lmTools!.values()].map((entry) => ({
        name: entry.name,
        description: String(entry.metadata?.description ?? entry.metadata?.modelDescription ?? ""),
        inputSchema: entry.metadata?.inputSchema,
        tags: Array.isArray(entry.metadata?.tags) ? entry.metadata!.tags : [],
      }));
    },

    onDidChangeChatModels: onDidChangeChatModels.event,

    registerTool(
      name: string,
      tool: {
        invoke(options: { input: Record<string, unknown>; toolInvocationToken?: unknown; tokenizationOptions?: unknown }, token: unknown): unknown;
        prepareInvocation?(options: { input: Record<string, unknown> }, token: unknown): unknown;
      }
    ) {
      const cleanName = String(name ?? "").trim();
      if (!cleanName) throw new Error("Tool name must not be empty");
      const contributed = Array.isArray(ext?.manifest.contributes?.languageModelTools)
        ? (ext!.manifest.contributes!.languageModelTools as Record<string, unknown>[]).find((t) => t?.name === cleanName)
        : undefined;
      const metadata: Record<string, unknown> = {
        displayName: contributed?.displayName ?? cleanName,
        description: contributed?.modelDescription ?? contributed?.userDescription ?? contributed?.description ?? "",
        inputSchema: contributed?.inputSchema ?? { type: "object", properties: {} },
        tags: Array.isArray(contributed?.tags) ? contributed!.tags : [],
      };
      hc.lmTools!.set(cleanName, { name: cleanName, tool, ext, metadata });
      hc.rpc.notify("ui/lmToolRegistered", {
        name: cleanName,
        owner: ext?.id,
        displayName: metadata.displayName,
        description: metadata.description,
        inputSchema: metadata.inputSchema,
        tags: metadata.tags,
      });
      return new T.Disposable(() => {
        if (hc.lmTools?.get(cleanName)?.tool === tool) {
          hc.lmTools.delete(cleanName);
          hc.rpc.notify("ui/lmToolDisposed", { name: cleanName, owner: ext?.id });
        }
      });
    },

    async invokeTool(
      name: string,
      options: { input?: Record<string, unknown>; toolInvocationToken?: unknown; tokenizationOptions?: unknown } = {},
      token?: unknown
    ) {
      let entry = hc.lmTools?.get(name);
      if (!entry) {
        for (const e of hc.extensions.values()) {
          if (e.active) continue;
          const list = e.manifest.contributes?.languageModelTools;
          if (Array.isArray(list) && list.some((t: { name?: string }) => t?.name === name)) {
            await hc.activate(e.id, `onLanguageModelTool:${name}`);
          }
        }
        entry = hc.lmTools?.get(name);
      }
      if (!entry) throw new Error(`Language model tool '${name}' is not registered.`);
      const res = await entry.tool.invoke(
        {
          input: (options?.input ?? {}) as Record<string, unknown>,
          toolInvocationToken: options?.toolInvocationToken,
          tokenizationOptions: options?.tokenizationOptions,
        },
        token ?? T.CancellationToken.None
      );
      if (typeof res === "string") return new T.LanguageModelToolResult([new T.LanguageModelTextPart(res)]);
      return res;
    },

    registerMcpServerDefinitionProvider(
      id: string,
      provider: {
        onDidChangeMcpServerDefinitions?: T.Event<void>;
        provideMcpServerDefinitions(token: unknown): Promise<unknown[]> | unknown[];
        resolveMcpServerDefinition?(server: unknown, token: unknown): Promise<unknown> | unknown;
      }
    ) {
      const key = String(id ?? "").trim();
      if (!key) throw new Error("MCP server definition provider id must not be empty");
      hc.mcpDefProviders!.set(key, { id: key, provider, ext });

      const syncDefs = async () => {
        try {
          const rawList = (await provider.provideMcpServerDefinitions(T.CancellationToken.None)) ?? [];
          const definitions = rawList
            .map((d) => serializeMcpServerDef(d, key, ext?.id))
            .filter((d): d is SerializedMcpServerDef => d !== null);
          hc.rpc.notify("ui/extMcpDefinitions", { id: key, owner: ext?.id, definitions });
        } catch (e) {
          hc.log(ext, `provideMcpServerDefinitions (${key}) failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      };

      const sub = typeof provider.onDidChangeMcpServerDefinitions === "function" ? provider.onDidChangeMcpServerDefinitions(() => void syncDefs()) : null;
      void syncDefs();

      return new T.Disposable(() => {
        sub?.dispose();
        if (hc.mcpDefProviders?.get(key)?.provider === provider) {
          hc.mcpDefProviders.delete(key);
          hc.rpc.notify("ui/extMcpDefinitions", { id: key, owner: ext?.id, definitions: [], removed: true });
        }
      });
    },

    async selectChatModels(selector?: { vendor?: string; family?: string; version?: string; id?: string }) {
      requireCapability(hc, ext, "network");
      const raw = await hc.rpc
        .request<
          { id: string; name: string; vendor: string; family: string; version: string; maxInputTokens?: number }[]
        >("lm/listModels", { selector: selector ?? null, extId: ext?.id })
        .catch(() => []);
      const list = Array.isArray(raw) ? raw : [];
      const filtered = selector
        ? list.filter(
            (m) =>
              (!selector.id || m.id === selector.id) &&
              (!selector.vendor || m.vendor === selector.vendor) &&
              (!selector.family || m.family === selector.family) &&
              (!selector.version || m.version === selector.version)
          )
        : list;
      return filtered.map((m) => ({
        id: m.id,
        name: m.name,
        vendor: m.vendor,
        family: m.family,
        version: m.version,
        maxInputTokens: m.maxInputTokens ?? 128_000,
        countTokens: async (textOrMsg: unknown) => {
          const str = typeof textOrMsg === "string" ? textOrMsg : JSON.stringify(textOrMsg ?? "");
          return Math.ceil(str.length / 4);
        },
        sendRequest: async (messages: unknown[], options?: Record<string, unknown>, _token?: unknown) => {
          requireCapability(hc, ext, "network");
          const wireMessages = (messages ?? []).map((msg) => {
            const o = msg as { role?: number; content?: unknown; name?: string };
            const text = Array.isArray(o.content)
              ? o.content.map((c) => (typeof c === "string" ? c : String((c as { value?: unknown })?.value ?? ""))).join("")
              : String(o.content ?? "");
            return { role: o.role === 2 ? "assistant" : "user", content: text, name: o.name };
          });
          const reply = await hc.rpc.request<{ text?: string }>("lm/sendRequest", {
            modelId: m.id,
            extId: ext?.id,
            messages: wireMessages,
            options: options ?? {},
          });
          const outText = String(reply?.text ?? "");
          async function* textGen() {
            if (outText) yield outText;
          }
          async function* streamGen() {
            if (outText) yield new T.LanguageModelTextPart(outText);
          }
          return { text: textGen(), stream: streamGen() };
        },
      }));
    },
  };
}

export function chatApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.chatParticipants ??= new Map();

  return {
    createChatParticipant(
      id: string,
      handler: (request: unknown, context: unknown, stream: unknown, token: unknown) => unknown
    ) {
      const cleanId = String(id ?? "").trim();
      if (!cleanId) throw new Error("Chat participant id must not be empty");
      const contributed = Array.isArray(ext?.manifest.contributes?.chatParticipants)
        ? (ext!.manifest.contributes!.chatParticipants as Record<string, unknown>[]).find((p) => p?.id === cleanId)
        : undefined;
      const meta: Record<string, unknown> = {
        name: String(contributed?.name ?? cleanId.split(".").pop() ?? cleanId),
        fullName: String(contributed?.fullName ?? contributed?.name ?? cleanId),
        description: String(contributed?.description ?? ""),
        commands: Array.isArray(contributed?.commands) ? contributed!.commands : [],
      };
      const feedbackEv = new T.EventEmitter<unknown>();
      const entry = { id: cleanId, handler, ext, meta };
      hc.chatParticipants!.set(cleanId, entry);
      hc.rpc.notify("ui/chatParticipantRegistered", {
        id: cleanId,
        owner: ext?.id,
        name: meta.name,
        fullName: meta.fullName,
        description: meta.description,
        commands: meta.commands,
      });

      const participant = {
        id: cleanId,
        iconPath: undefined as unknown,
        followupProvider: undefined as { provideFollowups?: (result: unknown, context: unknown, token: unknown) => unknown } | undefined,
        onDidReceiveFeedback: feedbackEv.event,
        get requestHandler() {
          return entry.handler;
        },
        set requestHandler(next: typeof handler) {
          entry.handler = next;
        },
        dispose() {
          feedbackEv.dispose();
          if (hc.chatParticipants?.get(cleanId) === entry) {
            hc.chatParticipants.delete(cleanId);
            hc.rpc.notify("ui/chatParticipantRegistered", { id: cleanId, owner: ext?.id, removed: true });
          }
        },
      };
      return participant;
    },
  };
}

// ---------------- vscode.notebooks (v5.0.0 Phase 2) ----------------

const cellDocsByNotebook = new WeakMap<NotebookDocState, Map<number, HostDocument>>();

function toVsCodeOutputs(raw: NotebookCellSnapshot["outputs"]): T.NotebookCellOutput[] {
  return (raw ?? []).map(
    (o) =>
      new T.NotebookCellOutput(
        (o.items ?? []).map((it) => new T.NotebookCellOutputItem(new TextEncoder().encode(String(it.data ?? "")), String(it.mime ?? "text/plain"))),
        o.metadata
      )
  );
}

function fromVsCodeOutputs(outputs: T.NotebookCellOutput | T.NotebookCellOutput[]): NonNullable<NotebookCellSnapshot["outputs"]> {
  const list = Array.isArray(outputs) ? outputs : [outputs];
  const dec = new TextDecoder();
  return list.map((o) => ({
    metadata: o.metadata,
    items: (o.items ?? []).map((it) => ({
      mime: it.mime,
      data: it.data instanceof Uint8Array ? dec.decode(it.data) : String(it.data ?? ""),
    })),
  }));
}

export function buildNotebookDocument(state: NotebookDocState): Record<string, unknown> {
  let cellDocs = cellDocsByNotebook.get(state);
  if (!cellDocs) {
    cellDocs = new Map();
    cellDocsByNotebook.set(state, cellDocs);
  }
  const makeCell = (index: number) => {
    const snap = state.cells[index];
    if (!snap) throw new RangeError(`Notebook cell index ${index} out of bounds`);
    let doc = cellDocs!.get(index);
    const cellUri = Uri.from({ scheme: "vscode-notebook-cell", path: state.uri.path, fragment: snap.id || `ch${index}` });
    if (!doc) {
      doc = new HostDocument(cellUri, snap.languageId || (snap.kind === 1 ? "markdown" : "python"), state.version, snap.value);
      cellDocs!.set(index, doc);
    } else if (doc.getText() !== snap.value || doc.languageId !== snap.languageId) {
      doc.languageId = snap.languageId || doc.languageId;
      doc.setText(snap.value, state.version);
    }
    return {
      index,
      notebook: state.doc,
      kind: snap.kind,
      document: doc,
      metadata: snap.metadata ?? {},
      outputs: toVsCodeOutputs(snap.outputs),
      executionSummary: snap.executionOrder != null ? { executionOrder: snap.executionOrder } : undefined,
    };
  };

  const docObj: Record<string, unknown> = {
    get uri() {
      return state.uri;
    },
    get notebookType() {
      return state.notebookType;
    },
    get version() {
      return state.version;
    },
    get isDirty() {
      return state.isDirty;
    },
    get isUntitled() {
      return state.isUntitled;
    },
    get isClosed() {
      return state.isClosed;
    },
    get metadata() {
      return state.metadata;
    },
    get cellCount() {
      return state.cells.length;
    },
    cellAt: (index: number) => makeCell(index),
    getCells: (range?: T.NotebookRange) => {
      const start = range ? Math.max(0, range.start) : 0;
      const end = range ? Math.min(state.cells.length, range.end) : state.cells.length;
      const out = [];
      for (let i = start; i < end; i++) out.push(makeCell(i));
      return out;
    },
    save: async () => true,
  };
  state.doc = docObj;
  return docObj;
}

export function buildNotebookEditor(hc: HostCtx, uriStr: string, selection?: { start: number; end: number }) {
  const state = hc.notebooks?.get(uriStr);
  if (!state || state.isClosed) return undefined;
  const selRange = selection ? new T.NotebookRange(selection.start, selection.end) : new T.NotebookRange(0, Math.min(1, state.cells.length));
  return {
    notebook: state.doc,
    selection: selRange,
    selections: [selRange],
    visibleRanges: [new T.NotebookRange(0, state.cells.length)],
    viewColumn: T.ViewColumn.One,
    revealRange: (range: T.NotebookRange, revealType?: number) => {
      hc.rpc.notify("ui/notebookReveal", { uri: state.uri.toString(), start: range.start, end: range.end, revealType });
    },
  };
}

export function parseIpynbJson(text: string): { cells: NotebookCellSnapshot[]; metadata: Record<string, unknown> } {
  const trimmed = text.trim();
  if (!trimmed) return { cells: [], metadata: {} };
  const j = JSON.parse(trimmed) as { cells?: Record<string, unknown>[]; metadata?: Record<string, unknown> };
  const lang = String(((j.metadata?.language_info as { name?: string } | undefined)?.name ?? "python"));
  const cells: NotebookCellSnapshot[] = (Array.isArray(j.cells) ? j.cells : []).map((c, idx) => {
    const kind: 1 | 2 = c.cell_type === "markdown" ? 1 : 2;
    const src = Array.isArray(c.source) ? c.source.join("") : typeof c.source === "string" ? c.source : "";
    return {
      id: typeof c.id === "string" ? c.id : `cell-${idx}`,
      kind,
      value: src,
      languageId: kind === 1 ? "markdown" : lang,
      metadata: (c.metadata as Record<string, unknown>) ?? {},
      outputs: [],
      executionOrder: typeof c.execution_count === "number" ? c.execution_count : null,
    };
  });
  return { cells, metadata: j.metadata ?? {} };
}

export function notebooksApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.notebookControllers ??= new Map();

  return {
    createNotebookController(
      id: string,
      notebookType: string,
      label: string,
      handler?: (cells: unknown[], notebook: unknown, controller: unknown) => void | Promise<void>
    ) {
      const cleanId = String(id ?? "").trim();
      if (!cleanId) throw new Error("Notebook controller id must not be empty");
      const selectedEv = new T.EventEmitter<{ notebook: unknown; selected: boolean }>();
      let curLabel = label;
      let curDescription: string | undefined;
      let curDetail: string | undefined;
      let curSupportedLanguages: string[] | undefined;
      let curSupportsOrder: boolean | undefined;
      let curHandler = handler ?? (async () => {});
      let curInterrupt: ((notebook: unknown) => void | Promise<void>) | undefined;

      const syncMeta = () => {
        hc.rpc.notify("ui/notebookControllerRegistered", {
          id: cleanId,
          notebookType,
          label: curLabel,
          description: curDescription,
          detail: curDetail,
          supportedLanguages: curSupportedLanguages,
          owner: ext?.id,
        });
      };

      const controller = {
        id: cleanId,
        notebookType,
        get label() {
          return curLabel;
        },
        set label(v: string) {
          curLabel = v;
          syncMeta();
        },
        get description() {
          return curDescription;
        },
        set description(v: string | undefined) {
          curDescription = v;
          syncMeta();
        },
        get detail() {
          return curDetail;
        },
        set detail(v: string | undefined) {
          curDetail = v;
          syncMeta();
        },
        get supportedLanguages() {
          return curSupportedLanguages;
        },
        set supportedLanguages(v: string[] | undefined) {
          curSupportedLanguages = v;
          syncMeta();
        },
        get supportsExecutionOrder() {
          return curSupportsOrder;
        },
        set supportsExecutionOrder(v: boolean | undefined) {
          curSupportsOrder = v;
        },
        get executeHandler() {
          return curHandler;
        },
        set executeHandler(fn: (cells: unknown[], notebook: unknown, controller: unknown) => void | Promise<void>) {
          curHandler = fn;
        },
        get interruptHandler() {
          return curInterrupt;
        },
        set interruptHandler(fn: ((notebook: unknown) => void | Promise<void>) | undefined) {
          curInterrupt = fn;
        },
        onDidChangeSelectedNotebooks: selectedEv.event,
        updateNotebookAffinity(_notebook: unknown, _affinity: number) {},
        createNotebookCellExecution(cell: { index: number; notebook: { uri: Uri } }) {
          const cts = new T.CancellationTokenSource();
          let executionOrder: number | undefined;
          const nbUri = cell.notebook.uri.toString();
          const updateOutputs = (op: "clear" | "replace" | "append", outputs?: T.NotebookCellOutput | T.NotebookCellOutput[]) => {
            const serialized = outputs ? fromVsCodeOutputs(outputs) : [];
            const state = hc.notebooks?.get(nbUri);
            const snap = state?.cells[cell.index];
            if (snap) {
              if (op === "clear") snap.outputs = [];
              else if (op === "replace") snap.outputs = serialized;
              else snap.outputs = [...(snap.outputs ?? []), ...serialized];
            }
            hc.rpc.notify("ui/notebookCellOutput", {
              controllerId: cleanId,
              uri: nbUri,
              cellIndex: cell.index,
              cellId: snap?.id,
              op,
              outputs: serialized,
              executionOrder,
            });
          };

          return {
            cell,
            token: cts.token,
            get executionOrder() {
              return executionOrder;
            },
            set executionOrder(v: number | undefined) {
              executionOrder = v;
              const snap = hc.notebooks?.get(nbUri)?.cells[cell.index];
              if (snap) snap.executionOrder = v ?? null;
            },
            start(startTime?: number) {
              hc.rpc.notify("ui/notebookCellOutput", {
                controllerId: cleanId,
                uri: nbUri,
                cellIndex: cell.index,
                cellId: hc.notebooks?.get(nbUri)?.cells[cell.index]?.id,
                op: "start",
                startTime: startTime ?? Date.now(),
                executionOrder,
              });
            },
            end(success: boolean | undefined, endTime?: number) {
              hc.rpc.notify("ui/notebookCellOutput", {
                controllerId: cleanId,
                uri: nbUri,
                cellIndex: cell.index,
                cellId: hc.notebooks?.get(nbUri)?.cells[cell.index]?.id,
                op: "end",
                success: success ?? true,
                endTime: endTime ?? Date.now(),
                executionOrder,
              });
              cts.dispose();
            },
            async clearOutput() {
              updateOutputs("clear");
            },
            async replaceOutput(out: T.NotebookCellOutput | T.NotebookCellOutput[]) {
              updateOutputs("replace", out);
            },
            async appendOutput(out: T.NotebookCellOutput | T.NotebookCellOutput[]) {
              updateOutputs("append", out);
            },
            async replaceOutputItems(items: T.NotebookCellOutputItem | T.NotebookCellOutputItem[], out: T.NotebookCellOutput) {
              out.items = Array.isArray(items) ? items : [items];
              updateOutputs("replace", out);
            },
            async appendOutputItems(items: T.NotebookCellOutputItem | T.NotebookCellOutputItem[], out: T.NotebookCellOutput) {
              out.items = [...out.items, ...(Array.isArray(items) ? items : [items])];
              updateOutputs("append", out);
            },
          };
        },
        dispose() {
          selectedEv.dispose();
          if (hc.notebookControllers?.get(cleanId)?.controller === controller) {
            hc.notebookControllers.delete(cleanId);
            hc.rpc.notify("ui/notebookControllerRegistered", { id: cleanId, removed: true });
          }
        },
      };

      hc.notebookControllers!.set(cleanId, { id: cleanId, notebookType, label: curLabel, controller, ext });
      syncMeta();
      return controller;
    },
    registerNotebookCellStatusBarItemProvider(_notebookType: string, _provider: unknown) {
      return new T.Disposable(() => {});
    },
    createRendererMessaging(rendererId: string) {
      const msgEv = new T.EventEmitter<{ editor: unknown; message: unknown }>();
      return {
        onDidReceiveMessage: msgEv.event,
        postMessage: async (message: unknown, editor?: { notebook?: { uri?: Uri } }) => {
          hc.rpc.notify("ui/notebookRendererMessage", { rendererId, uri: editor?.notebook?.uri?.toString(), message });
          return true;
        },
      };
    },
  };
}
