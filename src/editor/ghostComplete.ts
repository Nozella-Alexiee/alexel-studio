// CodeMirror 6 AI Ghost-Text (FIM) inline autocomplete extension.
// Renders muted italic inline + multi-line block ghost suggestions with smart 180ms debounce,
// local 64-entry LRU cache, instant stale-request cancellation, and high-priority keybindings
// (Tab = accept all, Mod-ArrowRight = accept next word, Escape = dismiss) active only while visible.

import { completionStatus } from "@codemirror/autocomplete";
import {
  Annotation,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

export interface GhostContext {
  filePath?: string;
  language?: string;
  diagnostics?: string[];
}

export interface GhostCompletionRequest {
  requestId: string;
  prefix: string;
  suffix: string;
  filePath?: string;
  language?: string;
  diagnostics?: string[];
}

export interface GhostCompleteOptions {
  /** Dynamic toggle check (e.g. () => getState().settings.ghostAutocomplete). */
  isEnabled: () => boolean;
  /** Returns current document path, language id, and optional active-line diagnostics. */
  getContext: () => GhostContext;
  /** Requests a FIM completion from backend IPC (e.g. api.agentComplete). */
  requestCompletion: (req: GhostCompletionRequest, signal: AbortSignal) => Promise<string | null>;
  /** Optional hook to cancel an in-flight backend request (e.g. api.agentCompleteCancel). */
  cancelCompletion?: (requestId: string) => void;
  /** Debounce delay in milliseconds (default 180). */
  debounceMs?: number;
  /** Maximum LRU cache entries (default 64). */
  cacheSize?: number;
  /** Optional listener notified when ghost suggestion visibility changes. */
  onStateChange?: (active: boolean) => void;
}

export interface GhostState {
  pos: number;
  text: string;
}

const DEFAULT_DEBOUNCE_MS = 180;
const DEFAULT_CACHE_SIZE = 64;
const PREFIX_WINDOW = 4000;
const SUFFIX_WINDOW = 1500;
const CACHE_PREFIX_TAIL = 240;
const CACHE_SUFFIX_HEAD = 120;

export const ghostAcceptAnnotation = Annotation.define<boolean>();
export const setGhostEffect = StateEffect.define<GhostState | null>();
export const clearGhostEffect = StateEffect.define<null>();

// ---------------- Pure helpers (cache, word boundary, key) ----------------

export class GhostLruCache {
  private map = new Map<string, string>();
  constructor(private readonly maxSize = DEFAULT_CACHE_SIZE) {}

  get size(): number {
    return this.map.size;
  }

  get(key: string): string | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: string): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export function makeGhostCacheKey(filePath: string | undefined, prefix: string, suffix: string): string {
  const tail = prefix.slice(-CACHE_PREFIX_TAIL);
  const head = suffix.slice(0, CACHE_SUFFIX_HEAD);
  return `${filePath ?? ""}\0${tail}\0${head}`;
}

/** Splits off the next logical word/token (or newline + indent) for Mod-ArrowRight partial acceptance. */
export function takeNextWord(text: string): { accepted: string; rest: string } {
  if (!text) return { accepted: "", rest: "" };
  const m = /^(?:\n[ \t]*|[ \t]*(?:[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]))/.exec(text);
  if (m && m[0].length > 0) {
    return { accepted: m[0], rest: text.slice(m[0].length) };
  }
  return { accepted: text, rest: "" };
}

// ---------------- Widgets & Decorations ----------------

class InlineGhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: InlineGhostWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-ghost-text";
    span.textContent = this.text;
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class BlockGhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: BlockGhostWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const div = document.createElement("div");
    div.className = "cm-ghost-block";
    div.textContent = this.text;
    div.setAttribute("aria-hidden", "true");
    return div;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

function buildGhostDecorations(state: EditorState, ghost: GhostState | null): DecorationSet {
  if (!ghost || !ghost.text) return Decoration.none;
  const pos = Math.max(0, Math.min(ghost.pos, state.doc.length));
  const lines = ghost.text.split("\n");
  const firstLine = lines[0];
  const restLines = lines.slice(1).join("\n");
  const decos = [];
  if (firstLine) {
    decos.push(Decoration.widget({ widget: new InlineGhostWidget(firstLine), side: 1 }).range(pos));
  }
  if (lines.length > 1) {
    const lineEnd = state.doc.lineAt(pos).to;
    decos.push(Decoration.widget({ widget: new BlockGhostWidget(restLines), side: 1, block: true }).range(lineEnd));
  }
  return decos.length ? Decoration.set(decos, true) : Decoration.none;
}

// ---------------- StateField & Commands ----------------

export const ghostField = StateField.define<GhostState | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    if (tr.docChanged || tr.selection) {
      next = null;
    }
    for (const e of tr.effects) {
      if (e.is(setGhostEffect)) next = e.value;
      else if (e.is(clearGhostEffect)) next = null;
    }
    return next;
  },
});

// Separate decoration provider that has access to full EditorState (for lineEnd block placement).
const ghostDecorations = EditorView.decorations.compute([ghostField], (state) =>
  buildGhostDecorations(state, state.field(ghostField))
);

/** Builds the TransactionSpec for accepting the entire active ghost suggestion, or null if inactive. */
export function buildAcceptAllTx(state: EditorState): TransactionSpec | null {
  const ghost = state.field(ghostField, false);
  if (!ghost || !ghost.text) return null;
  const pos = Math.max(0, Math.min(ghost.pos, state.doc.length));
  const endPos = pos + ghost.text.length;
  return {
    changes: { from: pos, to: pos, insert: ghost.text },
    selection: { anchor: endPos },
    effects: clearGhostEffect.of(null),
    annotations: ghostAcceptAnnotation.of(true),
  };
}

/** Builds the TransactionSpec for accepting only the next word of the active ghost suggestion. */
export function buildAcceptWordTx(state: EditorState): TransactionSpec | null {
  const ghost = state.field(ghostField, false);
  if (!ghost || !ghost.text) return null;
  const { accepted, rest } = takeNextWord(ghost.text);
  if (!accepted) return null;
  const pos = Math.max(0, Math.min(ghost.pos, state.doc.length));
  const nextPos = pos + accepted.length;
  return {
    changes: { from: pos, to: pos, insert: accepted },
    selection: { anchor: nextPos },
    effects: rest ? setGhostEffect.of({ pos: nextPos, text: rest }) : clearGhostEffect.of(null),
    annotations: ghostAcceptAnnotation.of(true),
  };
}

export function acceptGhostAll(view: EditorView): boolean {
  const spec = buildAcceptAllTx(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

export function acceptGhostWord(view: EditorView): boolean {
  const spec = buildAcceptWordTx(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

export function dismissGhost(view: EditorView): boolean {
  const ghost = view.state.field(ghostField, false);
  if (!ghost) return false;
  view.dispatch({ effects: clearGhostEffect.of(null) });
  return true;
}

// ---------------- Theme & Extension ----------------

const ghostBaseTheme = EditorView.baseTheme({
  ".cm-ghost-text": {
    color: "var(--fg-subtle, #888)",
    opacity: "0.62",
    fontStyle: "italic",
    pointerEvents: "none",
    userSelect: "none",
    whiteSpace: "pre",
  },
  ".cm-ghost-block": {
    color: "var(--fg-subtle, #888)",
    opacity: "0.62",
    fontStyle: "italic",
    pointerEvents: "none",
    userSelect: "none",
    whiteSpace: "pre",
    fontFamily: "inherit",
    lineHeight: "inherit",
  },
});

const ghostKeymap = Prec.high(
  keymap.of([
    { key: "Tab", run: acceptGhostAll },
    { key: "Mod-ArrowRight", run: acceptGhostWord },
    { key: "Escape", run: dismissGhost },
  ])
);

let globalReqSeq = 0;

export function ghostCompleteExtension(options: GhostCompleteOptions): Extension {
  const debounceMs = Math.max(20, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  const cache = new GhostLruCache(Math.max(8, options.cacheSize ?? DEFAULT_CACHE_SIZE));

  const plugin = ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | null = null;
      private abort: AbortController | null = null;
      private inFlightId: string | null = null;
      private lastActive = false;
      private destroyed = false;
      private cacheSeq = 0;

      constructor(private readonly view: EditorView) {}

      private cancelInFlight() {
        this.cacheSeq++;
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (this.abort) {
          this.abort.abort();
          this.abort = null;
        }
        if (this.inFlightId) {
          options.cancelCompletion?.(this.inFlightId);
          this.inFlightId = null;
        }
      }

      private notifyVisibility(state: EditorState) {
        const active = !!state.field(ghostField, false);
        if (active !== this.lastActive) {
          this.lastActive = active;
          options.onStateChange?.(active);
        }
      }

      update(update: ViewUpdate) {
        this.notifyVisibility(update.state);

        if (!update.docChanged && !update.selectionSet) return;

        // Always cancel stale pending/in-flight requests on any edit or cursor move
        this.cancelInFlight();

        if (!options.isEnabled()) return;
        if (!update.docChanged) return;
        if (update.transactions.some((tr) => tr.annotation(ghostAcceptAnnotation))) return;
        if (completionStatus(update.state) === "active") return;

        const sel = update.state.selection;
        if (sel.ranges.length !== 1 || !sel.main.empty) return;
        const pos = sel.main.head;
        const doc = update.state.doc;
        if (doc.length === 0) return;

        const ctx = options.getContext();
        const prefix = doc.sliceString(Math.max(0, pos - PREFIX_WINDOW), pos);
        const suffix = doc.sliceString(pos, Math.min(doc.length, pos + SUFFIX_WINDOW));
        if (!prefix.trim()) return;

        const expectedDoc = doc;
        const cacheKey = makeGhostCacheKey(ctx.filePath, prefix, suffix);
        const cached = cache.get(cacheKey);
        if (cached) {
          const seq = ++this.cacheSeq;
          queueMicrotask(() => {
            if (this.destroyed || this.cacheSeq !== seq) return;
            if (!options.isEnabled()) return;
            const now = this.view.state;
            if (now.doc !== expectedDoc || now.selection.main.head !== pos || !now.selection.main.empty) return;
            if (completionStatus(now) === "active") return;
            this.view.dispatch({ effects: setGhostEffect.of({ pos, text: cached }) });
          });
          return;
        }

        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.destroyed || !options.isEnabled()) return;
          const cur = this.view.state;
          if (cur.doc !== expectedDoc || cur.selection.main.head !== pos || !cur.selection.main.empty) return;
          if (completionStatus(cur) === "active") return;

          const reqId = `ghost-${Date.now().toString(36)}-${++globalReqSeq}`;
          const ctrl = new AbortController();
          this.abort = ctrl;
          this.inFlightId = reqId;

          const freshCtx = options.getContext();
          void options
            .requestCompletion(
              {
                requestId: reqId,
                prefix,
                suffix,
                filePath: freshCtx.filePath,
                language: freshCtx.language,
                diagnostics: freshCtx.diagnostics,
              },
              ctrl.signal
            )
            .then((text) => {
              if (this.inFlightId === reqId) {
                this.inFlightId = null;
                this.abort = null;
              }
              if (this.destroyed || ctrl.signal.aborted || !text) return;
              const now = this.view.state;
              if (now.doc !== expectedDoc || now.selection.main.head !== pos || !now.selection.main.empty) return;
              if (!options.isEnabled() || completionStatus(now) === "active") return;
              cache.set(cacheKey, text);
              this.view.dispatch({ effects: setGhostEffect.of({ pos, text }) });
            })
            .catch(() => {
              if (this.inFlightId === reqId) {
                this.inFlightId = null;
                this.abort = null;
              }
            });
        }, debounceMs);
      }

      destroy() {
        this.destroyed = true;
        this.cancelInFlight();
        if (this.lastActive) {
          this.lastActive = false;
          options.onStateChange?.(false);
        }
      }
    }
  );

  return [ghostField, ghostDecorations, ghostBaseTheme, ghostKeymap, plugin];
}
