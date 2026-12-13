// VS Code Extension Host API Parity (v3.0.0 Phase 5):
// - vscode.authentication (backed by OS Keychain + GitHub login + custom extension providers)
// - vscode.scm (SourceControl + ResourceGroups + inputBox)
// - vscode.comments (CommentController + CommentThreads)
// - vscode.debug (DebugConfigurationProvider, DebugAdapterDescriptorFactory, breakpoints, sessions)
// - context.environmentVariableCollection (capability-gated terminal env mutations)

import { requireCapability, type HostCtx, type LoadedExt } from "./context";
import * as T from "./types";
import type { Uri } from "./uri";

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
  const onDidChangeSessions = new T.EventEmitter<{ provider: { id: string; label: string } }>();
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
          if (!consentedCrossExt.has(`${ext.id.toLowerCase()}:${providerId}`)) return [];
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
          const consentKey = `${ext?.id.toLowerCase() ?? ""}:${providerId}`;
          if (!consentedCrossExt.has(consentKey)) {
            if (options?.silent || (!options?.createIfNone && !options?.forceNewSession)) return undefined;
            const picked = await hc.rpc
              .request<number | null>("ui/message", {
                level: "info",
                text: `Allow extension '${ext?.id ?? "unknown"}' to sign in using '${reg.label}'?`,
                items: ["Deny", "Allow"],
                modal: true,
              })
              .catch(() => null);
            if (picked !== 1) return undefined;
            consentedCrossExt.add(consentKey);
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
          hc.rpc.notify("ui/scmUpdated", { key, removed: true });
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
  const onDidChangeBreakpoints = new T.EventEmitter<{ added: unknown[]; removed: unknown[]; changed: unknown[] }>();
  const onDidStartDebugSession = new T.EventEmitter<unknown>();
  const onDidTerminateDebugSession = new T.EventEmitter<unknown>();
  const onDidChangeActiveDebugSession = new T.EventEmitter<unknown>();
  const onDidReceiveDebugSessionCustomEvent = new T.EventEmitter<unknown>();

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
