import { useEffect, useRef } from "react";
import { attachHostDecorations, registerExtHostMonacoProviders } from "../exthost/features";
import { errMsg } from "../lib/ipc";
import { setState, toast } from "../state/store";
import * as docs from "./documents";
import { attachMonacoDecorations } from "./monacoDecorations";
import { registerMonacoEmmet } from "./monacoEmmet";
import { attachMonacoJsonLint } from "./monacoJsonLint";
import { monaco } from "./monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme } from "./monacoTheme";
import { registerMonacoSnippets } from "./snippets";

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
