// Editor query kecil (konsol database): CodeMirror dengan riwayat, autocomplete, dan Mod+Enter = jalankan.

import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder as ph } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { alexelEditorTheme } from "../editor/theme";

export interface MiniEditorApi {
  view: EditorView;
}

export function MiniEditor({ initial, language, onRun, onRunNext, onChange, onFocus, placeholder, apiRef, autoFocus = true, numbers = true, className = "db-mini-editor" }: { initial: string; language: Extension; onRun: (view: EditorView) => void; onRunNext?: (view: EditorView) => void; onChange?: (text: string) => void; onFocus?: () => void; placeholder?: string; apiRef?: React.MutableRefObject<MiniEditorApi | null>; autoFocus?: boolean; numbers?: boolean; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const run = useRef(onRun);
  run.current = onRun;
  const change = useRef(onChange);
  change.current = onChange;
  const next = useRef(onRunNext);
  next.current = onRunNext;
  const focus = useRef(onFocus);
  focus.current = onFocus;

  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial,
        extensions: [
          numbers ? lineNumbers() : [],
          history(),
          bracketMatching(),
          closeBrackets(),
          autocompletion({ icons: true }),
          Prec.highest(keymap.of([{ key: "Mod-Enter", run: (x) => (run.current(x), true) }, { key: "Shift-Enter", run: (x) => ((next.current ?? run.current)(x), true) }])),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, { key: "Tab", run: acceptCompletion }, ...completionKeymap, indentWithTab]),
          alexelEditorTheme,
          EditorView.lineWrapping,
          ph(placeholder ?? ""),
          lang.current.of(language),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) change.current?.(u.state.doc.toString());
            if (u.focusChanged && u.view.hasFocus) focus.current?.();
          }),
        ],
      }),
    });
    view.current = v;
    if (apiRef) apiRef.current = { view: v };
    if (autoFocus) v.focus();
    return () => {
      v.destroy();
      view.current = null;
      if (apiRef) apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const lastInitial = useRef(initial);
  useEffect(() => {
    if (initial === lastInitial.current) return;
    lastInitial.current = initial;
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur !== initial) {
      v.dispatch({ changes: { from: 0, to: cur.length, insert: initial } });
    }
  }, [initial]);
  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(language) });
  }, [language]);
  return <div className={className} ref={host} />;
}
