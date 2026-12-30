// Extension Host editor features on Monaco: autocomplete, hover (isTrusted: false),
// diagnostics (markers), sanitized decorations, and command forwarding.

import type * as Monaco from "monaco-editor";
import * as A from "../app/actions";
import * as docs from "../editor/documents";
import { fileUri, uriToPath } from "../editor/lsp";
import { convertSnippetBody } from "../extensions/registry";
import { globMatch } from "../lib/glob";
import { hostCall } from "./client";
import { registerExtHostExtrasProviders } from "./editorExtras";
import { hostDiagRaw } from "./handlers";
import { vscodeLanguageId } from "./lang";
import { useExtHost, type HostProvider } from "./state";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface JPos {
  l: number;
  c: number;
}
interface JRange {
  s: JPos;
  e: JPos;
}
interface DecItem {
  range: JRange;
  hover?: string;
  render?: Any;
}

let monacoRef: typeof Monaco | null = null;

// ---- provider matching -------------------------------------------------------------------

function selectorMatches(p: HostProvider, path: string, langId: string): boolean {
  if (!p.selector.length) return true;
  return p.selector.some((f) => {
    if (f.language && f.language !== "*" && f.language !== langId) return false;
    if (f.scheme && f.scheme !== "file") return false;
    if (f.pattern) {
      const pat = typeof f.pattern === "string" ? f.pattern : f.pattern.pattern;
      const p2 = path.startsWith("/") ? path.slice(1) : path;
      if (!globMatch(pat.includes("/") ? pat : `**/${pat}`, p2)) return false;
    }
    return true;
  });
}

/** Return active Extension Host providers of `kind` matching `path`. */
export function hostProviders(kind: string, path: string): HostProvider[] {
  const st = useExtHost.getState();
  if (!st.running) return [];
  const d = docs.getDoc(path);
  const langId = d ? vscodeLanguageId(path, d.langId) : "plaintext";
  return Object.values(st.providers).filter((p) => p.kind === kind && selectorMatches(p, path, langId));
}

function modelFilePath(model: Monaco.editor.ITextModel): string {
  return model.uri.scheme === "file" ? uriToPath(model.uri.toString()) : "";
}

function toRange(r: JRange): Monaco.IRange {
  return {
    startLineNumber: Math.max(1, r.s.l + 1),
    startColumn: Math.max(1, r.s.c + 1),
    endLineNumber: Math.max(1, r.e.l + 1),
    endColumn: Math.max(1, r.e.c + 1),
  };
}

// ---- completion kind mapping -------------------------------------------------------------

// VS Code CompletionItemKind (0..24) -> Monaco CompletionItemKind numeric values.
const KIND_MAP: Record<number, number> = {
  0: 18, // Text
  1: 0, // Method
  2: 1, // Function
  3: 2, // Constructor
  4: 3, // Field
  5: 4, // Variable
  6: 5, // Class
  7: 7, // Interface
  8: 8, // Module
  9: 9, // Property
  10: 12, // Unit
  11: 13, // Value
  12: 15, // Enum
  13: 17, // Keyword
  14: 27, // Snippet
  15: 19, // Color
  16: 20, // File
  17: 21, // Reference
  18: 23, // Folder
  19: 16, // EnumMember
  20: 14, // Constant
  21: 6, // Struct
  22: 10, // Event
  23: 11, // Operator
  24: 24, // TypeParameter
};

// ---- diagnostics -------------------------------------------------------------------------

/** Push Extension Host diagnostics for `path` onto its Monaco model as markers. */
export function refreshHostDiagnostics(path: string): void {
  const api = monacoRef;
  const model = docs.getDoc(path)?.model;
  if (!api || !model || model.isDisposed()) return;
  const lineCount = model.getLineCount();
  const markers: Monaco.editor.IMarkerData[] = [];
  for (const [k, items] of hostDiagRaw) {
    if (!k.endsWith(`|${path}`)) continue;
    for (const d of items) {
      const startLineNumber = Math.min(Math.max(1, d.range.s.l + 1), lineCount);
      const endLineNumber = Math.min(Math.max(startLineNumber, d.range.e.l + 1), lineCount);
      const startColumn = Math.min(Math.max(1, d.range.s.c + 1), model.getLineMaxColumn(startLineNumber));
      const rawEndCol = Math.min(Math.max(1, d.range.e.c + 1), model.getLineMaxColumn(endLineNumber));
      const endColumn = endLineNumber === startLineNumber && rawEndCol <= startColumn ? Math.min(startColumn + 1, model.getLineMaxColumn(endLineNumber)) : rawEndCol;
      const severity = d.severity === 0 ? api.MarkerSeverity.Error : d.severity === 1 ? api.MarkerSeverity.Warning : d.severity === 2 ? api.MarkerSeverity.Info : api.MarkerSeverity.Hint;
      markers.push({
        startLineNumber,
        startColumn,
        endLineNumber,
        endColumn,
        severity,
        message: String(d.message),
        source: d.source,
      });
    }
  }
  api.editor.setModelMarkers(model, "exthost", markers);
}

// ---- decorations -------------------------------------------------------------------------

const decTypes = new Map<number, Any>();
const decByPath = new Map<string, Map<number, DecItem[]>>();
const editorCollections = new WeakMap<Monaco.editor.IStandaloneCodeEditor, Monaco.editor.IEditorDecorationsCollection>();
let styleEl: HTMLStyleElement | null = null;

/** Sanitize untrusted extension CSS values to prevent stylesheet breakout or external fetches. */
export function sanitizeCssValue(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const raw = String(value).trim();
  if (!raw || raw.length > 200) return "";
  if (/[;<>{}\r\n\\]/.test(raw)) return "";
  if (/url\s*\(|expression\s*\(|@import|javascript:|data:/i.test(raw)) return "";
  return raw;
}

function themeVar(id: string): string {
  const k = id.toLowerCase();
  if (/error|danger|invalid/.test(k)) return "var(--danger)";
  if (/warn/.test(k)) return "var(--warning)";
  if (/info|hint/.test(k)) return "var(--accent)";
  if (/success|added|ok|passed/.test(k)) return "var(--success)";
  if (/foreground|text/.test(k)) return "var(--fg-muted)";
  if (/selection|highlight|find|match/.test(k)) return "var(--accent)";
  return "var(--fg-muted)";
}

function colorOf(v: Any, background: boolean): string {
  if (v && typeof v === "object" && v.id) {
    const c = themeVar(String(v.id));
    return background ? `color-mix(in srgb, ${c} 16%, transparent)` : c;
  }
  return sanitizeCssValue(v);
}

const CSS_PROP_MAP: Record<string, string> = {
  backgroundColor: "background-color",
  color: "color",
  border: "border",
  borderRadius: "border-radius",
  fontWeight: "font-weight",
  fontStyle: "font-style",
  textDecoration: "text-decoration",
  opacity: "opacity",
  outline: "outline",
  letterSpacing: "letter-spacing",
  cursor: "cursor",
};

function cssRuleBody(o: Any): string {
  if (!o || typeof o !== "object") return "";
  const parts: string[] = [];
  for (const [key, prop] of Object.entries(CSS_PROP_MAP)) {
    const raw = o[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const val = key === "color" || key === "backgroundColor" || key === "border" || key === "outline" ? colorOf(raw, key === "backgroundColor") : sanitizeCssValue(raw);
    if (val) parts.push(`${prop}:${val}`);
  }
  return parts.join(";");
}

function syncDecorationStyles(): void {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return;
  if (!styleEl || !styleEl.isConnected) {
    styleEl = document.getElementById("alexel-exthost-decos") as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "alexel-exthost-decos";
      document.head?.appendChild(styleEl);
    }
  }
  const dark = document.documentElement?.dataset?.scheme !== "light";
  const rules: string[] = [];
  for (const [key, opt] of decTypes) {
    const themed = { ...opt, ...(dark ? opt?.dark : opt?.light) };
    const body = cssRuleBody(themed);
    if (body) rules.push(`.alexel-exthost-dec-${key}{${body}}`);
  }
  styleEl.textContent = rules.join("\n");
}

/** Build Monaco decoration descriptors for all host decorations attached to `path`. */
export function buildHostMonacoDecorations(path: string, lineCount: number): Monaco.editor.IModelDeltaDecoration[] {
  const m = decByPath.get(path);
  if (!m || lineCount < 1) return [];
  const dark = typeof document !== "undefined" ? document.documentElement?.dataset?.scheme !== "light" : true;
  const out: Monaco.editor.IModelDeltaDecoration[] = [];
  for (const [type, items] of m) {
    const opt = decTypes.get(type) ?? {};
    const themed = { ...opt, ...(dark ? opt.dark : opt.light) };
    const cls = `alexel-exthost-dec-${type}`;
    for (const it of items) {
      const startLineNumber = Math.min(Math.max(1, it.range.s.l + 1), lineCount);
      const endLineNumber = Math.min(Math.max(startLineNumber, it.range.e.l + 1), lineCount);
      const startColumn = Math.max(1, it.range.s.c + 1);
      const endColumn = Math.max(endLineNumber === startLineNumber ? startColumn : 1, it.range.e.c + 1);
      const r = it.render ? { ...themed, ...(dark ? it.render.dark : it.render.light), ...it.render } : themed;
      const before = r.before ?? themed.before;
      const after = r.after ?? themed.after;
      const options: Monaco.editor.IModelDecorationOptions = {
        isWholeLine: !!themed.isWholeLine,
        ...(themed.isWholeLine ? { className: cls } : { inlineClassName: cls }),
        ...(it.hover ? { hoverMessage: { value: String(it.hover), isTrusted: false } } : {}),
        ...(before?.contentText ? { before: { content: String(before.contentText) } } : {}),
        ...(after?.contentText ? { after: { content: String(after.contentText) } } : {}),
      };
      out.push({ range: { startLineNumber, startColumn, endLineNumber, endColumn }, options });
    }
  }
  return out;
}

function applyDecorationsToEditor(editor: Monaco.editor.IStandaloneCodeEditor): void {
  const model = editor.getModel();
  let col = editorCollections.get(editor);
  if (!col && typeof editor.createDecorationsCollection === "function") {
    col = editor.createDecorationsCollection([]);
    editorCollections.set(editor, col);
  }
  if (!col) return;
  if (!model || model.isDisposed() || model.uri.scheme !== "file") {
    col.set([]);
    return;
  }
  const path = uriToPath(model.uri.toString());
  col.set(buildHostMonacoDecorations(path, model.getLineCount()));
}

function notifyHostDecorations(path: string): void {
  for (const v of docs.viewsShowing(path)) {
    applyDecorationsToEditor(v);
  }
}

export function defineDecorationType(key: number, options: Any): void {
  decTypes.set(key, options);
  syncDecorationStyles();
}

export function removeDecorationType(key: number): void {
  decTypes.delete(key);
  syncDecorationStyles();
  for (const [path, m] of decByPath) {
    if (m.delete(key)) notifyHostDecorations(path);
  }
}

/** Remove all Extension Host decoration types and ranges (on host stop/restart). */
export function clearHostDecorations(): void {
  const paths = [...decByPath.keys()];
  decTypes.clear();
  decByPath.clear();
  syncDecorationStyles();
  for (const path of paths) notifyHostDecorations(path);
}

export function applyHostDecorations(path: string, type: number, items: DecItem[]): void {
  let m = decByPath.get(path);
  if (!m) decByPath.set(path, (m = new Map()));
  if (items.length) m.set(type, items);
  else m.delete(type);
  notifyHostDecorations(path);
}

/** Attach live Extension Host decoration rendering to a Monaco editor instance. */
export function attachHostDecorations(editor: Monaco.editor.IStandaloneCodeEditor): () => void {
  syncDecorationStyles();
  applyDecorationsToEditor(editor);
  const modelSub = editor.onDidChangeModel(() => applyDecorationsToEditor(editor));
  const onTheme = () => {
    syncDecorationStyles();
    applyDecorationsToEditor(editor);
  };
  if (typeof window !== "undefined") window.addEventListener("alexel:theme", onTheme);
  return () => {
    modelSub.dispose();
    if (typeof window !== "undefined") window.removeEventListener("alexel:theme", onTheme);
    editorCollections.get(editor)?.clear();
    editorCollections.delete(editor);
  };
}

// ---- Monaco provider registration --------------------------------------------------------

/** Register Extension Host completion, hover, and extra providers on Monaco (idempotent). */
export function registerExtHostMonacoProviders(monacoApi: typeof Monaco): void {
  monacoRef = monacoApi;
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelExtHostProviders) return;
  g.__alexelExtHostProviders = true;

  registerExtHostExtrasProviders(monacoApi);

  docs.onDocEvent((ev) => {
    if (ev.type === "open") refreshHostDiagnostics(ev.doc.path);
  });

  const langs = monacoApi.languages;
  if (!langs) return;

  if (typeof langs.registerCompletionItemProvider === "function") {
    langs.registerCompletionItemProvider("*", {
      async provideCompletionItems(model, position, context) {
        const path = modelFilePath(model);
        if (!path) return { suggestions: [] };
        const providers = hostProviders("completion", path);
        if (!providers.length) return { suggestions: [] };
        const word = model.getWordUntilPosition(position);
        const triggers = new Set(providers.flatMap((p) => p.triggerCharacters ?? []));
        const byTrigger = !!context.triggerCharacter && triggers.has(context.triggerCharacter);
        try {
          const r = await hostCall<{ items: Any[]; incomplete: boolean }>("provide", {
            kind: "completion",
            uri: fileUri(path),
            pos: { l: position.lineNumber - 1, c: position.column - 1 },
            opts: byTrigger ? { character: context.triggerCharacter } : {},
          });
          if (!r?.items?.length) return { suggestions: [] };
          const defaultRange: Monaco.IRange = {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn: byTrigger ? position.column : word.startColumn,
            endColumn: word.endColumn,
          };
          const suggestions: Monaco.languages.CompletionItem[] = r.items.map((it) => {
            const insertText = String(it.insert ?? it.label);
            const isSnippet = !!it.snippet;
            return {
              label: String(it.label),
              detail: it.detail ? String(it.detail) : undefined,
              documentation: it.doc ? { value: String(it.doc), isTrusted: false } : undefined,
              kind: (KIND_MAP[it.kind] ?? langs.CompletionItemKind.Text) as Monaco.languages.CompletionItemKind,
              insertText: isSnippet ? convertSnippetBody(insertText) : insertText,
              insertTextRules: isSnippet ? langs.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              preselect: !!it.preselect,
              range: it.range ? toRange(it.range) : defaultRange,
              additionalTextEdits: Array.isArray(it.additional)
                ? (it.additional as { range: JRange; newText: string }[]).map((e) => ({
                    range: toRange(e.range),
                    text: e.newText,
                  }))
                : undefined,
              command: it.command?.command
                ? {
                    id: "alexel.exthost.command",
                    title: "",
                    arguments: [it.command.command, it.command.arguments ?? []],
                  }
                : undefined,
            };
          });
          return { suggestions, incomplete: !!r.incomplete };
        } catch {
          return { suggestions: [] };
        }
      },
    });
  }

  if (typeof langs.registerHoverProvider === "function") {
    langs.registerHoverProvider("*", {
      async provideHover(model, position) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("hover", path).length) return null;
        try {
          const r = await hostCall<{ contents: string[]; range: JRange | null } | null>("provide", {
            kind: "hover",
            uri: fileUri(path),
            pos: { l: position.lineNumber - 1, c: position.column - 1 },
          });
          if (!r?.contents?.length) return null;
          return {
            range: r.range ? toRange(r.range) : undefined,
            // Zero-Trust: never trust raw extension hover Markdown for command: links.
            contents: r.contents.map((c) => ({ value: String(c), isTrusted: false })),
          };
        } catch {
          return null;
        }
      },
    });
  }
}

// ---- editor command forwarding -----------------------------------------------------------

type Loc = { uri: string; range: JRange; selection?: JRange };

async function openLocation(l: Loc) {
  const r = l.selection ?? l.range;
  await A.openFile(uriToPath(l.uri), { line: r.s.l + 1, col: r.s.c + 1 });
}

function activePos0(path: string): JPos {
  const sel = docs.selectionOf(path);
  if (sel) return { l: sel.end.line, c: sel.end.character };
  const g = [0, 1].find((i) => docs.shownPath(i) === path);
  const p = docs.cursorPosition(g ?? 0);
  return { l: Math.max(0, p.line - 1), c: Math.max(0, p.col - 1) };
}

export async function hostDefinition(path: string, _view: unknown, kind: "definition" | "typeDefinition" | "implementation" | "declaration" = "definition"): Promise<boolean> {
  if (!hostProviders(kind, path).length) return false;
  const r = await hostCall<Loc[]>("provide", { kind, uri: fileUri(path), pos: activePos0(path) }).catch(() => []);
  if (!r?.length) return true;
  await openLocation(r[0]);
  return true;
}

export async function hostReferences(path: string, _view: unknown): Promise<Loc[] | null> {
  if (!hostProviders("references", path).length) return null;
  return hostCall<Loc[]>("provide", { kind: "references", uri: fileUri(path), pos: activePos0(path) }).catch(() => []);
}

export async function hostFormat(path: string, _view: unknown, tabSize: number): Promise<boolean> {
  const sel = docs.selectionOf(path);
  const useRange = !!sel && !sel.isEmpty && hostProviders("rangeFormatting", path).length > 0;
  const kind = useRange ? "rangeFormatting" : "formatting";
  if (!hostProviders(kind, path).length) return false;
  const edits = await hostCall<{ range: JRange; newText: string }[]>("provide", {
    kind,
    uri: fileUri(path),
    range: useRange && sel ? { s: { l: sel.start.line, c: sel.start.character }, e: { l: sel.end.line, c: sel.end.character } } : undefined,
    opts: { tabSize, insertSpaces: true },
  }).catch(() => []);
  if (!edits?.length) return true;
  await docs.applyTextEdits(path, edits);
  return true;
}

export async function hostRename(path: string, _view: unknown, newName: string): Promise<{ files: { uri: string; edits: docs.WireEdit[] }[]; error?: string } | null> {
  if (!hostProviders("rename", path).length) return null;
  return hostCall("provide", { kind: "rename", uri: fileUri(path), pos: activePos0(path), opts: { newName } }).catch((e) => ({ files: [], error: String(e) })) as Promise<{ files: { uri: string; edits: docs.WireEdit[] }[]; error?: string }>;
}
