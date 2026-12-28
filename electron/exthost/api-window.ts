// vscode.window: pesan, quick pick, input, output channel, status bar, progress, editor, dekorasi, terminal.

import path from "node:path";
import { buildNotebookEditor } from "./api-parity";
import { requireCapability, type HostCtx, type HostTerminalObj, type LoadedExt, type TabGroupSnapshot, type TabSnapshot } from "./context";
import { edits as jEdits, range as jRange, toRange } from "./convert";
import type { HostDocument } from "./document";
import { launchVirtualPty, type PseudoterminalLike } from "./tasks";
import {
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  Position,
  QuickInputButtons,
  Range,
  Selection,
  StatusBarAlignment,
  TabInputCustom,
  TabInputNotebook,
  TabInputText,
  TabInputTextDiff,
  TabInputWebview,
  TerminalExitReason,
  TextEdit,
  ThemeColor,
  ViewColumn,
} from "./types";
import { Uri } from "./uri";

let seq = 0;
const nextId = () => ++seq;
/** Satu peta editor per host: semua ekstensi melihat objek TextEditor yang sama (seleksi ikut kursor). */
const sharedEditors = new WeakMap<object, Map<string, unknown>>();

/** Hapus editor yang sudah ditutup agar tidak menahan HostDocument basi atau bocor memori. */
export function clearSharedEditor(hc: object, uri?: string): void {
  const m = sharedEditors.get(hc);
  if (!m) return;
  if (uri) m.delete(uri);
  else m.clear();
}

type Thenable<T> = PromiseLike<T>;
type MessageItem = string | { title: string; isCloseAffordance?: boolean; [k: string]: unknown };

type QuickInputButtonLike = { iconPath?: unknown; tooltip?: string };

function serializeQuickButtons(buttons: readonly QuickInputButtonLike[]) {
  return buttons.map((b, idx) => {
    const isBack = b === QuickInputButtons.Back;
    const icon =
      isBack
        ? "arrow-left"
        : b?.iconPath && typeof b.iconPath === "object" && "id" in (b.iconPath as Record<string, unknown>)
          ? String((b.iconPath as { id: unknown }).id)
          : undefined;
    return { idx, tooltip: b?.tooltip ?? (isBack ? "Back" : ""), icon, isBack };
  });
}

function serializeValidation(v: unknown): { message?: string; severity?: number } {
  if (typeof v === "string") return v ? { message: v, severity: 3 } : {};
  if (v && typeof v === "object" && "message" in (v as Record<string, unknown>)) {
    const o = v as { message?: unknown; severity?: unknown };
    const msg = String(o.message ?? "");
    return msg ? { message: msg, severity: typeof o.severity === "number" ? o.severity : 3 } : {};
  }
  return {};
}

export function buildTabObject(tab: TabSnapshot, group: Record<string, unknown>) {
  let input: unknown;
  if (tab.kind === "compare" && tab.originalUri && tab.modifiedUri) {
    input = new TabInputTextDiff(Uri.parse(tab.originalUri), Uri.parse(tab.modifiedUri));
  } else if (tab.uri) {
    const u = Uri.parse(tab.uri);
    if (tab.kind === "notebook" || /\.ipynb$/i.test(u.path)) input = new TabInputNotebook(u, "jupyter-notebook");
    else if (tab.kind === "webview") input = new TabInputWebview(tab.viewType ?? "webview");
    else if (tab.kind === "custom" && tab.viewType) input = new TabInputCustom(u, tab.viewType);
    else input = new TabInputText(u);
  } else if (tab.kind === "webview") {
    input = new TabInputWebview(tab.viewType ?? "webview");
  }
  return {
    id: tab.id,
    label: tab.label,
    group,
    input,
    isActive: tab.isActive,
    isDirty: tab.isDirty,
    isPinned: tab.isPinned,
    isPreview: false,
  };
}

export function buildTabGroups(snapshots: TabGroupSnapshot[] = []) {
  return snapshots.map((g) => {
    const groupObj: Record<string, unknown> = {
      isActive: g.isActive,
      viewColumn: g.viewColumn,
      tabs: [] as unknown[],
      activeTab: undefined as unknown,
    };
    const tabs = g.tabs.map((t) => buildTabObject(t, groupObj));
    groupObj.tabs = tabs;
    groupObj.activeTab = tabs.find((t) => t.isActive);
    return groupObj as { isActive: boolean; viewColumn: number; tabs: ReturnType<typeof buildTabObject>[]; activeTab: ReturnType<typeof buildTabObject> | undefined };
  });
}

export function makeHostTerminalObj(
  hc: HostCtx,
  init: { key: string; name: string; id?: number; pid?: number; exitCode?: number; ready?: Promise<unknown>; creationOptions?: Record<string, unknown> }
): HostTerminalObj {
  let resolvePid!: (pid: number | undefined) => void;
  const processId = new Promise<number | undefined>((resolve) => {
    resolvePid = resolve;
  });
  const obj: HostTerminalObj & { creationOptions: Record<string, unknown> } = {
    key: init.key,
    ...(init.id !== undefined ? { id: init.id } : {}),
    name: init.name || "Terminal",
    pid: init.pid,
    creationOptions: init.creationOptions ?? { name: init.name || "Terminal" },
    state: { isInteractedWith: false },
    shellIntegration: undefined,
    exitStatus: init.exitCode !== undefined ? { code: init.exitCode, reason: TerminalExitReason.Process } : undefined,
    processId,
    _pidResolved: false,
    resolveProcessId: (pid: number | undefined) => {
      if (obj._pidResolved) return;
      obj._pidResolved = true;
      obj.pid = pid;
      resolvePid(pid);
    },
    sendText: (text: string, addNewLine = true) => {
      const send = () => hc.rpc.notify("ui/terminalSend", { ...(obj.id !== undefined ? { id: obj.id } : {}), ...(obj.key ? { key: obj.key } : {}), text, newline: addNewLine });
      if (init.ready) void init.ready.then(send).catch(() => {});
      else send();
    },
    show: (preserveFocus?: boolean) => {
      const doShow = () => hc.rpc.notify("ui/terminalShow", { ...(obj.id !== undefined ? { id: obj.id } : {}), ...(obj.key ? { key: obj.key } : {}), ...(preserveFocus !== undefined ? { preserveFocus } : {}) });
      if (init.ready) void init.ready.then(doShow).catch(() => {});
      else doShow();
    },
    hide: () => {},
    dispose: () => {
      const doDispose = () => hc.rpc.notify("ui/terminalDispose", { ...(obj.id !== undefined ? { id: obj.id } : {}), ...(obj.key ? { key: obj.key } : {}) });
      if (init.ready && !obj.key) void init.ready.then(doDispose).catch(() => {});
      else doDispose();
    },
  };
  if (typeof init.pid === "number" && init.pid > 0) {
    obj.resolveProcessId(init.pid);
  }
  return obj;
}

const createTerminalFallback = (hc: HostCtx, ext: LoadedExt | null, a?: string | { name?: string; shellPath?: string; shellArgs?: string[] | string; cwd?: string | Uri; env?: Record<string, string | null>; pty?: PseudoterminalLike }, shellPath?: string, shellArgs?: string[] | string) => {
  const o = typeof a === "object" && a !== null ? a : { name: a, shellPath, shellArgs };
  if ("pty" in o && o.pty) {
    let closePty: (() => void) | null = null;
    const launched = launchVirtualPty(hc, ext, o.name ?? "Terminal", o.pty).then((h) => {
      closePty = h.close;
      return h.id;
    });
    void launched.catch(() => {});
    return {
      name: o.name ?? "Terminal",
      processId: Promise.resolve(undefined),
      exitStatus: undefined,
      sendText: (text: string, addNewLine = true) => o.pty!.handleInput?.(text + (addNewLine ? "\r" : "")),
      show: () => void launched.then((vid) => hc.rpc.notify("ui/ptyVirtualShow", { id: vid })),
      hide: () => {},
      dispose: () => closePty?.(),
    };
  }
  const id = nextId();
  const created = hc.rpc.request<{ key?: string; pid?: number | null } | null>("ui/terminalCreate", { id, name: o.name, shellPath: o.shellPath, shellArgs: o.shellArgs, cwd: o.cwd instanceof Uri ? o.cwd.fsPath : o.cwd, env: o.env });
  const term = makeHostTerminalObj(hc, { key: "", name: o.name ?? "Terminal", id, ready: created, creationOptions: o as Record<string, unknown> });
  void created.then(
    (res) => {
      if (!hc.terminals) hc.terminals = new Map();
      const key = typeof res?.key === "string" && res.key ? res.key : "";
      const pid = typeof res?.pid === "number" && res.pid > 0 ? res.pid : undefined;
      if (key) {
        term.key = key;
        const existing = hc.terminals.get(key);
        if (!existing) {
          hc.terminals.set(key, term);
          hc.events.openTerminal.fire(term);
        } else if (existing !== term) {
          // Reconcile object identity: replace auto-synced placeholder with returned `term`.
          if (existing.exitStatus && !term.exitStatus) term.exitStatus = existing.exitStatus;
          if (existing.pid !== undefined && pid === undefined) term.resolveProcessId(existing.pid);
          hc.terminals.set(key, term);
          if (hc.activeTerminalKey === key) hc.events.activeTerminal.fire(term);
        }
      }
      term.resolveProcessId(pid ?? term.pid);
    },
    () => {
      term.resolveProcessId(undefined);
    }
  );
  return term;
};

export function windowApi(hc: HostCtx, ext: LoadedExt | null) {
  const rpc = hc.rpc;

  const message = (level: "info" | "warn" | "error") => async (text: string, ...rest: unknown[]) => {
    const items = rest.filter((x) => typeof x === "string" || (x && typeof x === "object" && "title" in (x as object))) as MessageItem[];
    const options = rest.find((x) => x && typeof x === "object" && !("title" in (x as object)) && !Array.isArray(x)) as { modal?: boolean } | undefined;
    const labels = items.map((i) => (typeof i === "string" ? i : i.title));
    // Tanpa batas waktu: pemakai boleh menjawab kapan saja (default RPC 120 dtk akan menolak janji ekstensi).
    const picked = await rpc.request<number | null>("ui/message", { level, text: String(text), detail: options && "detail" in options ? String((options as { detail?: unknown }).detail ?? "") : undefined, items: labels, modal: !!options?.modal, source: ext?.manifest.displayName ?? ext?.id }, 0);
    return picked == null || picked < 0 ? undefined : items[picked];
  };

  const editors = ((): Map<string, TextEditorImpl> => {
    let m = sharedEditors.get(hc);
    if (!m) sharedEditors.set(hc, (m = new Map()));
    return m as Map<string, TextEditorImpl>;
  })();
  class TextEditorImpl {
    selections: Selection[];
    visibleRanges: Range[] = [];
    options: { tabSize: number; insertSpaces: boolean; cursorStyle?: number; lineNumbers?: number };
    viewColumn = ViewColumn.One;
    constructor(readonly document: HostDocument, info?: import("./context").EditorInfo) {
      this.selections = info ? info.selections.map((s) => new Selection(new Position(s.anchor.l, s.anchor.c), new Position(s.active.l, s.active.c))) : [new Selection(new Position(0, 0), new Position(0, 0))];
      this.options = info?.options ?? { tabSize: 2, insertSpaces: true };
      if (info?.visible) this.visibleRanges = info.visible.map(toRange);
    }
    get selection() {
      return this.selections[0];
    }
    set selection(s: Selection) {
      this.selections = [s];
      void rpc.request("ui/setSelections", { uri: this.document.uri.toString(), selections: [{ anchor: { l: s.anchor.line, c: s.anchor.character }, active: { l: s.active.line, c: s.active.character } }] }).catch(() => {});
    }
    async edit(cb: (b: { replace(r: Range | Position | Selection, t: string): void; insert(p: Position, t: string): void; delete(r: Range | Selection): void; setEndOfLine(): void }) => void): Promise<boolean> {
      const list: TextEdit[] = [];
      cb({
        replace: (r, t) => list.push(new TextEdit(r instanceof Position ? new Range(r, r) : r, t)),
        insert: (p, t) => list.push(TextEdit.insert(p, t)),
        delete: (r) => list.push(TextEdit.delete(r)),
        setEndOfLine: () => {},
      });
      return !!(await rpc.request<boolean>("ui/applyEdit", { files: [{ uri: this.document.uri.toString(), edits: jEdits(list) }] }));
    }
    async insertSnippet(snippet: { value: string }, location?: Position | Range) {
      const r = location instanceof Position ? new Range(location, location) : location;
      return !!(await rpc.request<boolean>("ui/insertSnippet", { uri: this.document.uri.toString(), snippet: snippet.value, range: r ? jRange(r) : null }));
    }
    setDecorations(type: { key: number }, ranges: (Range | { range: Range; hoverMessage?: unknown; renderOptions?: unknown })[]) {
      rpc.notify("ui/decorations", {
        type: type.key,
        uri: this.document.uri.toString(),
        items: ranges.map((r) => (r instanceof Range ? { range: jRange(r) } : { range: jRange(r.range), hover: r.hoverMessage ? String((r.hoverMessage as { value?: string }).value ?? r.hoverMessage) : undefined, render: r.renderOptions })),
      });
    }
    revealRange(range: Range, _type?: number) {
      rpc.notify("ui/reveal", { uri: this.document.uri.toString(), range: jRange(range) });
    }
    show() {}
    hide() {}
  }

  const editorFor = (doc: HostDocument): TextEditorImpl => {
    const k = doc.uri.toString();
    let e = editors.get(k);
    if (!e || e.document !== doc || e.document.isClosed) {
      e = new TextEditorImpl(doc, hc.activeEditor?.uri === k ? hc.activeEditor : undefined);
      editors.set(k, e);
    }
    return e;
  };

  const channels = new Set<string>();
  const createOutputChannel = (name: string, opts?: string | { log?: boolean }) => {
    const id = `${ext?.id ?? "host"}:${name}`;
    channels.add(id);
    const send = (text: string, clear = false) => rpc.notify("ui/output", { channel: name, source: ext?.id, text, clear });
    const ch = {
      name,
      append: (v: string) => send(String(v)),
      appendLine: (v: string) => send(String(v) + "\n"),
      replace: (v: string) => send(String(v), true),
      clear: () => send("", true),
      show: (_c?: unknown, preserve?: boolean) => rpc.notify("ui/outputShow", { channel: name, preserveFocus: Boolean(preserve) }),
      hide: () => {},
      dispose: () => {
        channels.delete(id);
      },
    };
    if (opts && typeof opts === "object" && opts.log) {
      let curLevel = 2;
      const lvlEv = new EventEmitter<number>();
      const fmt = (x: unknown) => {
        if (x instanceof Error) return x.stack ?? x.message;
        if (typeof x === "string") return x;
        try { return JSON.stringify(x); } catch { return String(x); }
      };
      const lvl = (l: string, n: number) => (v: unknown, ...a: unknown[]) => {
        if (n < curLevel) return;
        send(`[${l}] ${[v, ...a].map(fmt).join(" ")}\n`);
      };
      return Object.assign(ch, {
        get logLevel() { return curLevel; },
        set logLevel(v: number) { curLevel = v; lvlEv.fire(v); },
        onDidChangeLogLevel: lvlEv.event,
        trace: lvl("trace", 1),
        debug: lvl("debug", 2),
        info: lvl("info", 3),
        warn: lvl("warn", 4),
        error: lvl("error", 5),
      });
    }
    return ch;
  };

  const statusItems = new Map<number, Record<string, unknown>>();
  const createStatusBarItem = (a?: string | StatusBarAlignment | { id?: string; alignment?: number; priority?: number }, b?: number | StatusBarAlignment, c?: number) => {
    const id = nextId();
    const isOpts = a && typeof a === "object";
    // Tiga bentuk: (alignment, priority) · (id, alignment, priority) · ({ id, alignment, priority }).
    const alignment = isOpts ? (a as { alignment?: number }).alignment : typeof a === "number" ? a : (b as number | undefined);
    const priority = isOpts ? (a as { priority?: number }).priority : typeof a === "number" ? (b as number | undefined) : c;
    const state: Record<string, unknown> = { id, owner: ext?.id, alignment: alignment ?? StatusBarAlignment.Left, priority: priority ?? 0, visible: false };
    statusItems.set(id, state);
    let pending = false;
    const push = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        rpc.notify("ui/statusItem", { ...state, command: typeof state.command === "string" ? state.command : (state.command as { command?: string } | undefined)?.command, args: (state.command as { arguments?: unknown[] } | undefined)?.arguments, color: state.color instanceof ThemeColor ? state.color.id : state.color, backgroundColor: state.backgroundColor instanceof ThemeColor ? state.backgroundColor.id : state.backgroundColor, tooltip: typeof state.tooltip === "string" ? state.tooltip : (state.tooltip as { value?: string } | undefined)?.value });
      });
    };
    const item = new Proxy(
      {
        id: typeof a === "string" ? a : undefined,
        alignment: state.alignment,
        priority: state.priority,
        show() {
          state.visible = true;
          push();
        },
        hide() {
          state.visible = false;
          push();
        },
        dispose() {
          rpc.notify("ui/statusItem", { id, removed: true });
          statusItems.delete(id);
        },
      } as Record<string, unknown>,
      {
        set(t, k: string, v) {
          t[k] = v;
          state[k] = v;
          push();
          return true;
        },
      }
    );
    return item;
  };

  const showQuickPick = async (items: unknown, options?: { canPickMany?: boolean; placeHolder?: string; matchOnDescription?: boolean; matchOnDetail?: boolean; title?: string }, token?: { isCancellationRequested: boolean }) => {
    const list = (await items) as (string | { label: string; description?: string; detail?: string; picked?: boolean; kind?: number })[];
    const wire = list.map((i) => (typeof i === "string" ? { label: i } : { label: i.label, description: i.description, detail: i.detail, picked: i.picked, separator: i.kind === -1 }));
    if (token?.isCancellationRequested) return undefined;
    const r = await rpc.request<number[] | null>("ui/quickPick", { items: wire, canPickMany: !!options?.canPickMany, placeHolder: options?.placeHolder, title: options?.title }, 0);
    if (!r) return undefined;
    const picked = r.map((i) => list[i]);
    return options?.canPickMany ? picked : picked[0];
  };

  const showInputBox = async (options?: { value?: string; prompt?: string; placeHolder?: string; password?: boolean; title?: string; validateInput?: (v: string) => string | undefined | null | Promise<string | undefined | null> }, _token?: unknown) => {
    let validate: string | null = null;
    for (;;) {
      const r: string | null | undefined = await rpc.request<string | null>("ui/inputBox", { value: options?.value, prompt: options?.prompt, placeHolder: options?.placeHolder, password: !!options?.password, title: options?.title, error: validate }, 0);
      if (r === null || r === undefined) return undefined;
      const raw: unknown = options?.validateInput ? await options.validateInput(r) : undefined;
      // InputBoxValidationMessage { message, severity }: hanya severity Error (3) yang menolak masukan.
      const err = raw && typeof raw === "object" ? ((raw as { severity?: number }).severity === 3 ? (raw as { message?: string }).message : undefined) : (raw as string | null | undefined);
      if (!err) return r;
      validate = String(err);
      options = { ...options, value: r };
    }
  };

  const createInputBox = () => {
    hc.inputBoxSessions ??= new Map();
    const id = nextId();
    const onDidChangeValue = new EventEmitter<string>();
    const onDidAccept = new EventEmitter<void>();
    const onDidTriggerButton = new EventEmitter<QuickInputButtonLike>();
    const onDidHide = new EventEmitter<void>();

    let title: string | undefined;
    let step: number | undefined;
    let totalSteps: number | undefined;
    let enabled = true;
    let busy = false;
    let ignoreFocusOut = false;
    let buttons: readonly QuickInputButtonLike[] = [];
    let value = "";
    let valueSelection: readonly [number, number] | undefined;
    let placeholder: string | undefined;
    let password = false;
    let prompt: string | undefined;
    let validationMessage: string | { message: string; severity?: number } | undefined;
    let visible = false;
    let created = false;
    let disposed = false;

    const snapshot = () => {
      const val = serializeValidation(validationMessage);
      return {
        title,
        step,
        totalSteps,
        enabled,
        busy,
        ignoreFocusOut,
        buttons: serializeQuickButtons(buttons),
        value,
        valueSelection: valueSelection ? [valueSelection[0], valueSelection[1]] : undefined,
        placeHolder: placeholder,
        password,
        prompt,
        validationMessage: val.message,
        validationSeverity: val.severity,
        visible,
      };
    };

    const push = (op: "create" | "update" = "update") => {
      if (disposed) return;
      if (op === "update" && !created) return;
      rpc.notify("ui/inputBoxSession", { op, id, owner: ext?.id, state: snapshot() });
    };

    hc.inputBoxSessions.set(id, {
      handleEvent: (ev) => {
        if (disposed) return;
        const kind = String(ev.type ?? "");
        if (kind === "value") {
          const next = String(ev.value ?? "");
          if (next !== value) {
            value = next;
            onDidChangeValue.fire(value);
          }
        } else if (kind === "accept") {
          if (typeof ev.value === "string" && ev.value !== value) {
            value = ev.value;
            onDidChangeValue.fire(value);
          }
          onDidAccept.fire();
        } else if (kind === "button") {
          const idx = Number(ev.buttonIndex);
          const btn = Number.isInteger(idx) ? buttons[idx] : undefined;
          if (btn) onDidTriggerButton.fire(btn);
        } else if (kind === "hide") {
          if (visible) {
            visible = false;
            onDidHide.fire();
          }
        }
      },
    });

    return {
      get title() { return title; },
      set title(v: string | undefined) { title = v; push(); },
      get step() { return step; },
      set step(v: number | undefined) { step = v; push(); },
      get totalSteps() { return totalSteps; },
      set totalSteps(v: number | undefined) { totalSteps = v; push(); },
      get enabled() { return enabled; },
      set enabled(v: boolean) { enabled = !!v; push(); },
      get busy() { return busy; },
      set busy(v: boolean) { busy = !!v; push(); },
      get ignoreFocusOut() { return ignoreFocusOut; },
      set ignoreFocusOut(v: boolean) { ignoreFocusOut = !!v; push(); },
      get buttons() { return buttons; },
      set buttons(v: readonly QuickInputButtonLike[]) { buttons = Array.isArray(v) ? [...v] : []; push(); },
      get value() { return value; },
      set value(v: string) { value = String(v ?? ""); push(); },
      get valueSelection() { return valueSelection; },
      set valueSelection(v: readonly [number, number] | undefined) { valueSelection = v; push(); },
      get placeholder() { return placeholder; },
      set placeholder(v: string | undefined) { placeholder = v; push(); },
      get placeHolder() { return placeholder; },
      set placeHolder(v: string | undefined) { placeholder = v; push(); },
      get password() { return password; },
      set password(v: boolean) { password = !!v; push(); },
      get prompt() { return prompt; },
      set prompt(v: string | undefined) { prompt = v; push(); },
      get validationMessage() { return validationMessage; },
      set validationMessage(v: string | { message: string; severity?: number } | undefined) { validationMessage = v; push(); },
      onDidChangeValue: onDidChangeValue.event,
      onDidAccept: onDidAccept.event,
      onDidTriggerButton: onDidTriggerButton.event,
      onDidHide: onDidHide.event,
      show() {
        if (disposed) return;
        visible = true;
        if (!created) {
          created = true;
          push("create");
        } else {
          push("update");
        }
      },
      hide() {
        if (disposed || !visible) return;
        visible = false;
        push("update");
        onDidHide.fire();
      },
      dispose() {
        if (disposed) return;
        const wasVisible = visible;
        visible = false;
        disposed = true;
        hc.inputBoxSessions?.delete(id);
        rpc.notify("ui/inputBoxSession", { op: "dispose", id });
        if (wasVisible) onDidHide.fire();
        onDidChangeValue.dispose();
        onDidAccept.dispose();
        onDidTriggerButton.dispose();
        onDidHide.dispose();
      },
    };
  };

  type QuickPickItemLike = { label: string; description?: string; detail?: string; picked?: boolean; kind?: number; alwaysShow?: boolean; buttons?: readonly QuickInputButtonLike[] };

  const createQuickPick = <I extends QuickPickItemLike = QuickPickItemLike>() => {
    hc.quickPickSessions ??= new Map();
    const id = nextId();
    const onDidChangeValue = new EventEmitter<string>();
    const onDidAccept = new EventEmitter<void>();
    const onDidTriggerButton = new EventEmitter<QuickInputButtonLike>();
    const onDidTriggerItemButton = new EventEmitter<{ item: I; button: QuickInputButtonLike }>();
    const onDidChangeActive = new EventEmitter<readonly I[]>();
    const onDidChangeSelection = new EventEmitter<readonly I[]>();
    const onDidHide = new EventEmitter<void>();

    let title: string | undefined;
    let step: number | undefined;
    let totalSteps: number | undefined;
    let enabled = true;
    let busy = false;
    let ignoreFocusOut = false;
    let buttons: readonly QuickInputButtonLike[] = [];
    let value = "";
    let placeholder: string | undefined;
    let items: readonly I[] = [];
    let canSelectMany = false;
    let matchOnDescription = false;
    let matchOnDetail = false;
    let keepScrollPosition = false;
    let activeItems: readonly I[] = [];
    let selectedItems: readonly I[] = [];
    let visible = false;
    let created = false;
    let disposed = false;

    const indicesOf = (subset: readonly I[]) =>
      subset.map((it) => items.indexOf(it)).filter((idx) => idx >= 0);

    const snapshot = () => ({
      title,
      step,
      totalSteps,
      enabled,
      busy,
      ignoreFocusOut,
      buttons: serializeQuickButtons(buttons),
      value,
      placeHolder: placeholder,
      canSelectMany,
      matchOnDescription,
      matchOnDetail,
      keepScrollPosition,
      items: items.map((it) => ({
        label: String(it.label ?? ""),
        description: it.description,
        detail: it.detail,
        picked: it.picked,
        separator: it.kind === -1,
        alwaysShow: !!it.alwaysShow,
        buttons: Array.isArray(it.buttons) && it.buttons.length ? serializeQuickButtons(it.buttons) : undefined,
      })),
      activeIndices: indicesOf(activeItems),
      selectedIndices: indicesOf(selectedItems),
      visible,
    });

    const push = (op: "create" | "update" = "update") => {
      if (disposed) return;
      if (op === "update" && !created) return;
      rpc.notify("ui/quickPickSession", { op, id, owner: ext?.id, state: snapshot() });
    };

    hc.quickPickSessions.set(id, {
      handleEvent: (ev) => {
        if (disposed) return;
        const kind = String(ev.type ?? "");
        if (kind === "value") {
          const next = String(ev.value ?? "");
          if (next !== value) {
            value = next;
            onDidChangeValue.fire(value);
          }
        } else if (kind === "active") {
          const idxs = Array.isArray(ev.indices) ? (ev.indices as number[]) : [];
          activeItems = idxs.map((i) => items[i]).filter((x): x is I => Boolean(x));
          onDidChangeActive.fire(activeItems);
        } else if (kind === "selection") {
          const idxs = Array.isArray(ev.indices) ? (ev.indices as number[]) : [];
          selectedItems = idxs.map((i) => items[i]).filter((x): x is I => Boolean(x));
          onDidChangeSelection.fire(selectedItems);
        } else if (kind === "accept") {
          if (Array.isArray(ev.indices)) {
            const nextSel = (ev.indices as number[]).map((i) => items[i]).filter((x): x is I => Boolean(x));
            const curIndices = indicesOf(selectedItems);
            const nextIndices = indicesOf(nextSel);
            const changed =
              nextIndices.length !== curIndices.length ||
              nextIndices.some((idx, pos) => idx !== curIndices[pos]);
            selectedItems = nextSel;
            if (changed) onDidChangeSelection.fire(selectedItems);
          }
          onDidAccept.fire();
        } else if (kind === "button") {
          const idx = Number(ev.buttonIndex);
          const btn = Number.isInteger(idx) ? buttons[idx] : undefined;
          if (btn) onDidTriggerButton.fire(btn);
        } else if (kind === "itemButton") {
          const itemIdx = Number(ev.itemIndex);
          const btnIdx = Number(ev.buttonIndex);
          const item = Number.isInteger(itemIdx) ? items[itemIdx] : undefined;
          const button = item && Array.isArray(item.buttons) && Number.isInteger(btnIdx) ? item.buttons[btnIdx] : undefined;
          if (item && button) onDidTriggerItemButton.fire({ item, button });
        } else if (kind === "hide") {
          if (visible) {
            visible = false;
            onDidHide.fire();
          }
        }
      },
    });

    return {
      get title() { return title; },
      set title(v: string | undefined) { title = v; push(); },
      get step() { return step; },
      set step(v: number | undefined) { step = v; push(); },
      get totalSteps() { return totalSteps; },
      set totalSteps(v: number | undefined) { totalSteps = v; push(); },
      get enabled() { return enabled; },
      set enabled(v: boolean) { enabled = !!v; push(); },
      get busy() { return busy; },
      set busy(v: boolean) { busy = !!v; push(); },
      get ignoreFocusOut() { return ignoreFocusOut; },
      set ignoreFocusOut(v: boolean) { ignoreFocusOut = !!v; push(); },
      get buttons() { return buttons; },
      set buttons(v: readonly QuickInputButtonLike[]) { buttons = Array.isArray(v) ? [...v] : []; push(); },
      get value() { return value; },
      set value(v: string) { value = String(v ?? ""); push(); },
      get placeholder() { return placeholder; },
      set placeholder(v: string | undefined) { placeholder = v; push(); },
      get placeHolder() { return placeholder; },
      set placeHolder(v: string | undefined) { placeholder = v; push(); },
      get items() { return items; },
      set items(v: readonly I[]) {
        items = Array.isArray(v) ? [...v] : [];
        activeItems = activeItems.filter((it) => items.includes(it));
        selectedItems = selectedItems.filter((it) => items.includes(it));
        push();
      },
      get canSelectMany() { return canSelectMany; },
      set canSelectMany(v: boolean) { canSelectMany = !!v; push(); },
      get matchOnDescription() { return matchOnDescription; },
      set matchOnDescription(v: boolean) { matchOnDescription = !!v; push(); },
      get matchOnDetail() { return matchOnDetail; },
      set matchOnDetail(v: boolean) { matchOnDetail = !!v; push(); },
      get keepScrollPosition() { return keepScrollPosition; },
      set keepScrollPosition(v: boolean) { keepScrollPosition = !!v; push(); },
      get activeItems() { return activeItems; },
      set activeItems(v: readonly I[]) { activeItems = Array.isArray(v) ? [...v] : []; push(); },
      get selectedItems() { return selectedItems; },
      set selectedItems(v: readonly I[]) { selectedItems = Array.isArray(v) ? [...v] : []; push(); },
      onDidChangeValue: onDidChangeValue.event,
      onDidAccept: onDidAccept.event,
      onDidTriggerButton: onDidTriggerButton.event,
      onDidTriggerItemButton: onDidTriggerItemButton.event,
      onDidChangeActive: onDidChangeActive.event,
      onDidChangeSelection: onDidChangeSelection.event,
      onDidHide: onDidHide.event,
      show() {
        if (disposed) return;
        visible = true;
        if (!created) {
          created = true;
          push("create");
        } else {
          push("update");
        }
      },
      hide() {
        if (disposed || !visible) return;
        visible = false;
        push("update");
        onDidHide.fire();
      },
      dispose() {
        if (disposed) return;
        const wasVisible = visible;
        visible = false;
        disposed = true;
        hc.quickPickSessions?.delete(id);
        rpc.notify("ui/quickPickSession", { op: "dispose", id });
        if (wasVisible) onDidHide.fire();
        onDidChangeValue.dispose();
        onDidAccept.dispose();
        onDidTriggerButton.dispose();
        onDidTriggerItemButton.dispose();
        onDidChangeActive.dispose();
        onDidChangeSelection.dispose();
        onDidHide.dispose();
      },
    };
  };

  const withProgress = async <T>(opts: { location: number | { viewId: string }; title?: string; cancellable?: boolean }, task: (progress: { report(v: { message?: string; increment?: number }): void }, token: unknown) => Thenable<T> | T): Promise<T> => {
    const id = nextId();
    const cts = new CancellationTokenSource();
    rpc.notify("ui/progress", { id, title: opts.title, location: typeof opts.location === "number" ? opts.location : 1, cancellable: !!opts.cancellable });
    let total = 0;
    try {
      return await task({ report: (v) => {
        if (v.increment) total += v.increment;
        rpc.notify("ui/progress", { id, title: opts.title, message: v.message, percent: total || undefined });
      } }, cts.token);
    } finally {
      rpc.notify("ui/progress", { id, done: true });
    }
  };

  const decTypes = new Map<number, unknown>();
  const createTextEditorDecorationType = (options: Record<string, unknown>) => {
    const key = nextId();
    decTypes.set(key, options);
    rpc.notify("ui/decorationType", { key, options });
    return { key, dispose: () => { decTypes.delete(key); rpc.notify("ui/decorationType", { key, removed: true }); } };
  };

  /** Satu webview (panel di tab editor, atau tampilan di sidebar bila `viewId` diberikan). */
  const makeWebview = (viewType: string, title: string, showOptions: unknown, options: { localResourceRoots?: Uri[]; enableScripts?: boolean; retainContextWhenHidden?: boolean } = {}, viewId?: string) => {
      const id = nextId();
      const message = new EventEmitter<unknown>();
      const disposeEv = new EventEmitter<void>();
      const stateEv = new EventEmitter<{ webviewPanel: unknown }>();
      // Honor explicit localResourceRoots (including empty array []) per VS Code contract.
      const resolveRoots = (opts: { localResourceRoots?: Uri[] }) =>
        Array.isArray(opts.localResourceRoots)
          ? opts.localResourceRoots.map((u) => u.fsPath).filter((x): x is string => !!x)
          : [ext?.dir, hc.root, ...hc.extraFolders].filter((x): x is string => !!x);
      let currentOptions: { localResourceRoots?: Uri[]; enableScripts?: boolean; retainContextWhenHidden?: boolean } = { ...options };
      const roots = resolveRoots(currentOptions);
      let html = "";
      let curTitle = title;
      let icon: unknown;
      let isDisposed = false;
      const column = typeof showOptions === "number" ? showOptions : (showOptions as { viewColumn?: number } | undefined)?.viewColumn ?? ViewColumn.Beside;
      rpc.notify("ui/webview", { op: "create", id, viewType, viewId, title, roots, owner: ext?.id, column, isSidebarView: Boolean(viewId), retainContextWhenHidden: Boolean(currentOptions.retainContextWhenHidden), preserveFocus: !!(showOptions as { preserveFocus?: boolean } | undefined)?.preserveFocus });
      const panel: Record<string, unknown> = {
        __id: id,
        viewType,
        options,
        active: true,
        visible: true,
        viewColumn: column,
        onDidDispose: disposeEv.event,
        onDidChangeViewState: stateEv.event,
        get title() {
          return curTitle;
        },
        set title(t: string) {
          curTitle = t;
          rpc.notify("ui/webview", { op: "title", id, title: t });
        },
        get iconPath() {
          return icon;
        },
        // Ikon tab: berkas di dalam paket ekstensi disajikan alexelext://icons/<id>/ext/<path>.
        set iconPath(v: unknown) {
          icon = v;
          const pick = (x: unknown): string | undefined => (x && typeof x === "object" && "fsPath" in x ? (x as { fsPath: string }).fsPath : undefined);
          const toUrl = (fsPath: string | undefined) => {
            const rel = fsPath && ext ? path.relative(ext.dir, fsPath) : "";
            return rel && !rel.startsWith("..") && !path.isAbsolute(rel) && /\.(svg|png)$/i.test(rel) ? `alexelext://icons/${encodeURIComponent(ext!.id)}/ext/${rel.split(path.sep).map(encodeURIComponent).join("/")}` : null;
          };
          const o = v as { dark?: unknown; light?: unknown } | undefined;
          const dark = toUrl(pick(v) ?? pick(o?.dark) ?? pick(o?.light));
          const light = toUrl(pick(v) ?? pick(o?.light) ?? pick(o?.dark));
          rpc.notify("ui/webview", { op: "icon", id, icon: dark, iconLight: light });
        },
        webview: {
          get options() {
            return currentOptions;
          },
          set options(next: { localResourceRoots?: Uri[]; enableScripts?: boolean; retainContextWhenHidden?: boolean }) {
            currentOptions = next && typeof next === "object" ? { ...next } : {};
            const nextRoots = resolveRoots(currentOptions);
            rpc.notify("ui/webview", { op: "options", id, roots: nextRoots });
          },
          cspSource: "alexelweb:",
          get html() {
            return html;
          },
          set html(v: string) {
            html = v;
            rpc.notify("ui/webview", { op: "html", id, html: v });
          },
          onDidReceiveMessage: message.event,
          postMessage: async (m: unknown) => {
            if (isDisposed) return false;
            rpc.notify("ui/webview", { op: "post", id, message: m });
            return true;
          },
          // alexelweb://r/<id>/<path absolut tanpa "/" awal>; tiap segmen di-encode oleh Uri.toString().
          asWebviewUri: (u: Uri) =>
            Uri.from({
              scheme: "alexelweb",
              authority: ext?.webviewHost ?? hc.webviewHostFallback ?? "webview",
              path: `/r/${id}/${u.fsPath.replace(/\\/g, "/").replace(/^\//, "")}`,
              query: u.query,
              fragment: u.fragment,
            }),
        },
        reveal: () => rpc.notify("ui/webview", { op: "reveal", id }),
        dispose: () => {
          if (isDisposed) return;
          isDisposed = true;
          hc.webviews.delete(id);
          rpc.notify("ui/webview", { op: "dispose", id });
          disposeEv.fire();
        },
      };
      hc.webviews.set(id, {
        message: (m) => message.fire(m),
        disposed: () => {
          if (isDisposed) return;
          isDisposed = true;
          hc.webviews.delete(id);
          disposeEv.fire();
        },
        state: (s) => {
          panel.active = s.active;
          panel.visible = s.visible;
          stateEv.fire({ webviewPanel: panel });
        },
      });
      return panel;
    };

  const registerTreeDataProvider = (viewId: string, provider: { getChildren(e?: unknown): unknown; getTreeItem(e: unknown): unknown; onDidChangeTreeData?: (l: (e: unknown) => void) => { dispose(): void } }) => {
    hc.treeProviders.set(viewId, { provider, ext });
    const sub = provider.onDidChangeTreeData?.(() => rpc.notify("ui/treeChanged", { viewId }));
    rpc.notify("ui/treeRegistered", { viewId, owner: ext?.id });
    return new Disposable(() => {
      hc.treeProviders.delete(viewId);
      sub?.dispose();
      rpc.notify("ui/treeRegistered", { viewId, removed: true });
    });
  };

  return {
    showInformationMessage: message("info"),
    showWarningMessage: message("warn"),
    showErrorMessage: message("error"),
    showQuickPick,
    showInputBox,
    showWorkspaceFolderPick: async () => (hc.root ? { uri: Uri.file(hc.root), name: hc.root.split(/[\\/]/).pop() ?? "", index: 0 } : undefined),
    async showOpenDialog(o?: Record<string, unknown>) {
      const r = await rpc.request<string[] | null>("ui/openDialog", o ?? {}, 0);
      return r ? r.map((p) => Uri.file(p)) : undefined;
    },
    async showSaveDialog(o?: Record<string, unknown>) {
      const r = await rpc.request<string | null>("ui/saveDialog", o ?? {}, 0);
      return r ? Uri.file(r) : undefined;
    },
    createOutputChannel,
    createStatusBarItem,
    setStatusBarMessage(text: string, hideAfter?: number | Thenable<unknown>) {
      const item = createStatusBarItem(StatusBarAlignment.Left, -1000) as { text?: string; show(): void; dispose(): void };
      item.text = text;
      item.show();
      if (typeof hideAfter === "number") setTimeout(() => item.dispose(), hideAfter);
      else if (hideAfter) void Promise.resolve(hideAfter).finally(() => item.dispose());
      return new Disposable(() => item.dispose());
    },
    withProgress,
    get activeTextEditor() {
      const a = hc.activeEditor ? hc.docs.get(hc.activeEditor.uri) : undefined;
      return a ? editorFor(a) : undefined;
    },
    get visibleTextEditors() {
      if (hc.visibleEditorUris?.length) {
        const list: TextEditorImpl[] = [];
        for (const item of hc.visibleEditorUris) {
          const doc = hc.docs.get(item.uri);
          if (!doc || doc.isClosed) continue;
          const ed = editorFor(doc);
          ed.viewColumn = item.viewColumn;
          list.push(ed);
        }
        return list;
      }
      return hc.activeEditor ? [this.activeTextEditor].filter(Boolean) : [];
    },
    onDidChangeActiveTextEditor: hc.events.activeEditor.event,
    onDidChangeVisibleTextEditors: hc.events.visibleEditors.event,
    onDidChangeTextEditorSelection: hc.events.selection.event,
    onDidChangeTextEditorVisibleRanges: new EventEmitter<unknown>().event,
    onDidChangeTextEditorOptions: new EventEmitter<unknown>().event,
    async showTextDocument(arg: HostDocument | Uri, opts?: { selection?: Range; preview?: boolean; preserveFocus?: boolean; viewColumn?: number }) {
      const uri = arg instanceof Uri ? arg : arg.uri;
      await rpc.request("ui/showDocument", { uri: uri.toString(), selection: opts?.selection ? jRange(opts.selection) : null, preserveFocus: !!opts?.preserveFocus });
      const doc = hc.docs.get(uri.toString()) ?? (await (await import("./api-workspace")).workspaceApi(hc, ext).openTextDocument(uri));
      const ed = editorFor(doc);
      if (opts?.selection) ed.selections = [new Selection(opts.selection.start, opts.selection.end)];
      if (!opts?.preserveFocus) {
        hc.activeEditor = {
          uri: doc.uri.toString(),
          selections: ed.selections.map((s) => ({ anchor: { l: s.anchor.line, c: s.anchor.character }, active: { l: s.active.line, c: s.active.character } })),
          options: ed.options,
        };
      }
      return ed;
    },
    createTextEditorDecorationType,
    createTerminal: (a?: string | { name?: string; shellPath?: string; shellArgs?: string[] | string; cwd?: string | Uri; env?: Record<string, string | null>; pty?: PseudoterminalLike }, shellPath?: string, shellArgs?: string[] | string) => {
      requireCapability(hc, ext, "terminal");
      return createTerminalFallback(hc, ext, a, shellPath, shellArgs);
    },
    get terminals() {
      return [...(hc.terminals?.values() ?? [])];
    },
    get activeTerminal() {
      return hc.activeTerminalKey ? hc.terminals?.get(hc.activeTerminalKey) : undefined;
    },
    onDidOpenTerminal: hc.events.openTerminal.event,
    onDidCloseTerminal: hc.events.closeTerminal.event,
    onDidChangeActiveTerminal: hc.events.activeTerminal.event,
    registerTreeDataProvider,
    createTreeView: (viewId: string, o: { treeDataProvider: Parameters<typeof registerTreeDataProvider>[1] }) => {
      const d = registerTreeDataProvider(viewId, o.treeDataProvider);
      const onDidChangeSelection = new EventEmitter<unknown>();
      const onDidExpandElement = new EventEmitter<unknown>();
      const onDidCollapseElement = new EventEmitter<unknown>();
      const onDidChangeVisibility = new EventEmitter<unknown>();
      const onDidChangeCheckboxState = new EventEmitter<unknown>();
      const base: Record<string, unknown> = {
        visible: true,
        selection: [],
        reveal: async () => rpc.notify("ui/revealView", { viewId }),
        dispose: () => d.dispose(),
        message: undefined,
        title: undefined,
        description: undefined,
        badge: undefined,
        onDidChangeSelection: onDidChangeSelection.event,
        onDidExpandElement: onDidExpandElement.event,
        onDidCollapseElement: onDidCollapseElement.event,
        onDidChangeVisibility: onDidChangeVisibility.event,
        onDidChangeCheckboxState: onDidChangeCheckboxState.event,
      };
      return new Proxy(base, {
        get: (t, p: string) => (p in t ? t[p] : /^on[A-Z]/.test(p) ? new EventEmitter<unknown>().event : undefined),
        set: (t, p: string, v) => {
          t[p] = v;
          if (p === "title" || p === "description" || p === "message" || p === "badge") {
            rpc.notify("ui/treeViewMeta", { viewId, [p]: v ?? null });
          }
          return true;
        },
      });
    },
    createWebviewPanel: (viewType: string, title: string, showOptions: unknown, options: { localResourceRoots?: Uri[]; enableScripts?: boolean; retainContextWhenHidden?: boolean } = {}) => makeWebview(viewType, title, showOptions, options),
    registerWebviewViewProvider: (viewId: string, provider: { resolveWebviewView(view: unknown, ctx: unknown, token: unknown): unknown }, options?: { webviewOptions?: { retainContextWhenHidden?: boolean } }) => {
      const retainContextWhenHidden = Boolean(options?.webviewOptions?.retainContextWhenHidden);
      hc.webviewViews.set(viewId, { provider, ext, make: (title: string) => makeWebview(viewId, title, -1, { retainContextWhenHidden }, viewId) });
      rpc.notify("ui/webviewViewRegistered", { viewId, owner: ext?.id, retainContextWhenHidden });
      return new Disposable(() => {
        hc.webviewViews.delete(viewId);
        rpc.notify("ui/webviewViewRegistered", { viewId, removed: true });
      });
    },
    registerWebviewPanelSerializer: (viewType: string, serializer: { deserializeWebviewPanel(panel: unknown, state: unknown): unknown }) => {
      hc.webviewSerializers ??= new Map();
      hc.webviewSerializers.set(viewType, { serializer, ext });
      return new Disposable(() => {
        if (hc.webviewSerializers?.get(viewType)?.serializer === serializer) {
          hc.webviewSerializers.delete(viewType);
        }
      });
    },
    registerCustomEditorProvider: (viewType: string, provider: Record<string, unknown>, _options?: unknown) => {
      hc.customEditors.set(viewType, { provider, ext, make: (title: string, column: unknown) => makeWebview(viewType, title, column) });
      return new Disposable(() => hc.customEditors.delete(viewType));
    },
    registerFileDecorationProvider: (provider: { provideFileDecoration?: (uri: Uri, token: unknown) => unknown; onDidChangeFileDecorations?: unknown }) => {
      const id = nextId();
      if (!hc.fileDecorationProviders) hc.fileDecorationProviders = new Map();
      hc.fileDecorationProviders.set(id, { provider, ext });
      rpc.notify("ui/fileDecorationsChanged", { id });
      return new Disposable(() => {
        hc.fileDecorationProviders?.delete(id);
        rpc.notify("ui/fileDecorationsChanged", { id });
      });
    },
    registerUriHandler: (handler: { handleUri(uri: Uri): unknown }) => {
      if (!ext) throw new Error("window.registerUriHandler requires an extension context");
      hc.uriHandlers ??= new Map();
      const key = ext.id.toLowerCase();
      if (hc.uriHandlers.has(key)) {
        throw new Error(`URI handler already registered for extension '${ext.id}'`);
      }
      hc.uriHandlers.set(key, { handler, ext });
      rpc.notify("ui/uriHandlerRegistered", { extId: ext.id });
      return new Disposable(() => {
        if (hc.uriHandlers?.get(key)?.handler === handler) {
          hc.uriHandlers.delete(key);
          rpc.notify("ui/uriHandlerRegistered", { extId: ext.id, removed: true });
        }
      });
    },
    registerTerminalLinkProvider: () => new Disposable(() => {}),
    registerTerminalProfileProvider: () => new Disposable(() => {}),
    createInputBox,
    createQuickPick,
    state: { focused: true, active: true },
    onDidChangeWindowState: new EventEmitter<unknown>().event,
    // 1 = terang, 2 = gelap (ColorThemeKind); dikirim renderer sebagai pengaturan inti.
    get activeColorTheme() {
      return { kind: hc.core["workbench.colorThemeKind"] === 1 ? 1 : 2 };
    },
    onDidChangeActiveColorTheme: themeChanged(hc),
    get activeNotebookEditor() {
      return hc.activeNotebookUri ? buildNotebookEditor(hc, hc.activeNotebookUri) : undefined;
    },
    get visibleNotebookEditors() {
      const uris = hc.visibleNotebookUris?.length ? hc.visibleNotebookUris : hc.activeNotebookUri ? [hc.activeNotebookUri] : [];
      return uris.map((u) => buildNotebookEditor(hc, u)).filter(Boolean);
    },
    onDidChangeActiveNotebookEditor: hc.events.activeNotebookEditor.event,
    onDidChangeVisibleNotebookEditors: hc.events.visibleNotebookEditors.event,
    async showNotebookDocument(doc: { uri: Uri }, opts?: { viewColumn?: number; preserveFocus?: boolean }) {
      const uriStr = doc.uri.toString();
      await rpc.request("ui/showNotebookDocument", { uri: uriStr, viewColumn: opts?.viewColumn, preserveFocus: !!opts?.preserveFocus }).catch(() => {});
      hc.activeNotebookUri = uriStr;
      if (!hc.visibleNotebookUris?.includes(uriStr)) {
        hc.visibleNotebookUris = [...(hc.visibleNotebookUris ?? []), uriStr];
      }
      const ed = buildNotebookEditor(hc, uriStr);
      hc.events.activeNotebookEditor.fire(ed);
      hc.events.visibleNotebookEditors.fire(this.visibleNotebookEditors);
      return ed;
    },
    tabGroups: {
      get all() {
        const groups = buildTabGroups(hc.tabGroups ?? []);
        return groups.length > 0 ? groups : [{ isActive: true, viewColumn: ViewColumn.One, tabs: [], activeTab: undefined }];
      },
      get activeTabGroup() {
        const groups = buildTabGroups(hc.tabGroups ?? []);
        return groups.find((g) => g.isActive) ?? groups[0] ?? { isActive: true, viewColumn: ViewColumn.One, tabs: [], activeTab: undefined };
      },
      onDidChangeTabs: hc.events.tabsChanged.event,
      onDidChangeTabGroups: hc.events.tabGroupsChanged.event,
      async close(tabOrGroup: { id?: string; tabs?: { id?: string }[] }) {
        const ids = Array.isArray(tabOrGroup?.tabs) ? tabOrGroup.tabs.map((t) => t.id).filter(Boolean) : tabOrGroup?.id ? [tabOrGroup.id] : [];
        if (!ids.length) return false;
        return !!(await rpc.request("ui/closeTabs", { ids }).catch(() => false));
      },
    },
    __editorFor: editorFor,
  };
}

const themeEmitters = new WeakMap<HostCtx, EventEmitter<unknown>>();
/** Satu emitter per host: dipicu bila jenis tema (terang/gelap) dari renderer berubah. */
function themeChanged(hc: HostCtx) {
  let em = themeEmitters.get(hc);
  if (!em) {
    const e = new EventEmitter<unknown>();
    em = e;
    themeEmitters.set(hc, e);
    hc.events.config.event((c: { affectsConfiguration(s: string): boolean }) => {
      if (c.affectsConfiguration("workbench.colorThemeKind")) e.fire({ kind: hc.core["workbench.colorThemeKind"] === 1 ? 1 : 2 });
    });
  }
  return em.event;
}

