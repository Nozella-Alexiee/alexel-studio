import { useEffect, useRef } from "react";
import { attachHostDecorations, hostProviders, registerExtHostMonacoProviders } from "../exthost/features";
import { errMsg } from "../lib/ipc";
import { setState, toast } from "../state/store";
import * as docs from "./documents";
import { findLocalDefinitions } from "./localSymbols";
import { uriToPath } from "./lsp";
import { attachMonacoDecorations } from "./monacoDecorations";
import { registerMonacoEmmet } from "./monacoEmmet";
import { attachMonacoJsonLint } from "./monacoJsonLint";
import { monaco } from "./monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme } from "./monacoTheme";
import { registerMonacoSnippets } from "./snippets";

function registerLocalHoverFallback() {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelLocalHover || typeof monaco.languages?.registerHoverProvider !== "function") return;
  g.__alexelLocalHover = true;
  monaco.languages.registerHoverProvider("*", {
    provideHover(model, position) {
      if (model.uri.scheme !== "file") return null;
      const filePath = uriToPath(model.uri.toString(true));
      const doc = docs.getDoc(filePath);
      if (!doc || doc.lsp || hostProviders("hover", filePath).length) return null;
      const word = model.getWordAtPosition(position);
      if (!word || word.word.length < 2) return null;
      const offset = model.getOffsetAt(position);
      const defs = findLocalDefinitions(model.getValue(), offset);
      if (!defs.length) return null;
      const d = defs[0];
      const parts = [`\`\`\`${doc.monacoLangId || "text"}\n${d.signature}\n\`\`\``];
      if (d.doc) parts.push(d.doc);
      parts.push(`*${d.kind} · line ${d.line}*`);
      return {
        range: {
          startLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endLineNumber: position.lineNumber,
          endColumn: word.endColumn,
        },
        contents: [{ value: parts.join("\n\n"), isTrusted: false }],
      };
    },
  });
}

/** One standalone Monaco editor instance per editor group. Switching tabs swaps the active ITextModel. */
export function CodeEditor({ group, path, hidden }: { group: number; path: string; hidden?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<docs.EditorInstance | null>(null);
  const shownRef = useRef<string | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    docs.registerMonaco(monaco, syncMonacoTheme);
    registerExtHostMonacoProviders(monaco);
    registerMonacoSnippets(monaco);
    registerMonacoEmmet(monaco);
    attachMonacoJsonLint(monaco);
    registerLocalHoverFallback();
    syncMonacoTheme();
    const editor = monaco.editor.create(el, {
      model: null,
      theme: ALEXEL_MONACO_THEME,
      ...docs.editorOptionsFromSettings(),
    });
    viewRef.current = editor;
    docs.attachView(group, editor);
    const focusSub = editor.onDidFocusEditorText(() => setState({ focusedGroup: group }));
    const selSub = editor.onDidChangeCursorSelection(() => docs.handleViewSelectionChange(group));
    const detachDecorations = attachMonacoDecorations(editor, group);
    const detachHostDecos = attachHostDecorations(editor);
    return () => {
      docs.detachFromView(group, shownRef.current);
      detachHostDecos();
      detachDecorations();
      focusSub.dispose();
      selSub.dispose();
      docs.attachView(group, null);
      editor.setModel(null);
      editor.dispose();
      viewRef.current = null;
      shownRef.current = null;
    };
  }, [group]);

  useEffect(() => {
    let cancelled = false;
    const show = () => {
      if (cancelled || !viewRef.current || shownRef.current === path || !docs.getDoc(path)) return;
      docs.detachFromView(group, shownRef.current);
      docs.showInView(group, path);
      shownRef.current = path;
    };
    if (docs.getDoc(path)) show();
    else {
      void docs.openDocument(path).then(show, (err) => {
        if (!cancelled) toast(errMsg(err), "error");
      });
    }
    return () => {
      cancelled = true;
    };
  }, [group, path]);

  useEffect(() => {
    if (!hidden && viewRef.current) {
      requestAnimationFrame(() => viewRef.current?.layout());
    }
  }, [hidden]);

  return <div ref={host} className="code-host" hidden={hidden} />;
}
