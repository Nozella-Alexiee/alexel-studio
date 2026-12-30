// Lightweight embedded Monaco editor (database console & notebook cells) with Mod+Enter / Shift+Enter run bindings.

import type * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { monaco } from "../editor/monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme } from "../editor/monacoTheme";
import { ensureSqlCompletionProvider } from "./sqlText";

export interface MiniEditorApi {
  editor: Monaco.editor.IStandaloneCodeEditor;
  getValue: () => string;
  setValue: (text: string) => void;
  getSelectionText: () => string;
  getCursorOffset: () => number;
  appendAndSelect: (text: string) => void;
  focus: () => void;
}

function makeApi(editor: Monaco.editor.IStandaloneCodeEditor): MiniEditorApi {
  return {
    editor,
    getValue: () => editor.getModel()?.getValue() ?? "",
    setValue: (text: string) => {
      const model = editor.getModel();
      if (!model || model.isDisposed()) return;
      const cur = model.getValue();
      if (cur === text) return;
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    },
    getSelectionText: () => {
      const model = editor.getModel();
      const sel = editor.getSelection();
      if (!model || !sel || sel.isEmpty()) return "";
      return model.getValueInRange(sel);
    },
    getCursorOffset: () => {
      const model = editor.getModel();
      const pos = editor.getPosition();
      return model && pos ? model.getOffsetAt(pos) : 0;
    },
    appendAndSelect: (q: string) => {
      const model = editor.getModel();
      if (!model || model.isDisposed()) return;
      const cur = model.getValue();
      const end = model.getPositionAt(cur.length);
      const insert = (cur.length && !cur.endsWith("\n") ? "\n\n" : cur.length ? "\n" : "") + q + "\n";
      model.pushEditOperations(
        [],
        [
          {
            range: {
              startLineNumber: end.lineNumber,
              startColumn: end.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
            text: insert,
          },
        ],
        () => null
      );
      const nextLen = model.getValueLength();
      const selStart = model.getPositionAt(Math.max(0, nextLen - 1 - q.length));
      const selEnd = model.getPositionAt(Math.max(0, nextLen - 1));
      editor.setSelection({
        startLineNumber: selStart.lineNumber,
        startColumn: selStart.column,
        endLineNumber: selEnd.lineNumber,
        endColumn: selEnd.column,
      });
      editor.revealPositionInCenter(selEnd);
      editor.focus();
    },
    focus: () => editor.focus(),
  };
}

export function MiniEditor({
  initial,
  language,
  modelUri,
  onRun,
  onRunNext,
  onChange,
  onFocus,
  placeholder,
  apiRef,
  autoFocus = true,
  numbers = true,
  autoHeight = false,
  className = "db-mini-editor",
}: {
  initial: string;
  language: string;
  modelUri?: string;
  onRun: (api: MiniEditorApi) => void;
  onRunNext?: (api: MiniEditorApi) => void;
  onChange?: (text: string) => void;
  onFocus?: () => void;
  placeholder?: string;
  apiRef?: React.MutableRefObject<MiniEditorApi | null>;
  autoFocus?: boolean;
  numbers?: boolean;
  autoHeight?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const edRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<Monaco.editor.ITextModel | null>(null);
  const [isEmpty, setIsEmpty] = useState(!initial);
  const run = useRef(onRun);
  run.current = onRun;
  const change = useRef(onChange);
  change.current = onChange;
  const next = useRef(onRunNext);
  next.current = onRunNext;
  const focus = useRef(onFocus);
  focus.current = onFocus;
  const lastInitial = useRef(initial);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    ensureSqlCompletionProvider(monaco);
    syncMonacoTheme();
    const uri = modelUri ? monaco.Uri.parse(modelUri) : undefined;
    if (uri) {
      const stale = monaco.editor.getModel(uri);
      if (stale && !stale.isDisposed()) stale.dispose();
    }
    const model = monaco.editor.createModel(initial, language || "plaintext", uri);
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    const editor = monaco.editor.create(el, {
      model,
      theme: ALEXEL_MONACO_THEME,
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbers: numbers ? "on" : "off",
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: numbers ? 8 : 4,
      lineNumbersMinChars: numbers ? 3 : 0,
      wordWrap: "on",
      scrollBeyondLastLine: false,
      overviewRulerLanes: 0,
      scrollbar: { vertical: "auto", horizontal: "hidden", alwaysConsumeMouseWheel: false },
      fontSize: 13,
      tabSize: 2,
      insertSpaces: true,
      fixedOverflowWidgets: true,
      padding: { top: 8, bottom: 8 },
    });
    const api = makeApi(editor);
    edRef.current = editor;
    modelRef.current = model;
    if (apiRef) apiRef.current = api;

    const syncHeight = () => {
      if (!autoHeight || !wrap.current) return;
      const h = Math.max(42, Math.min(480, Math.ceil(editor.getContentHeight()) + 4));
      wrap.current.style.height = `${h}px`;
      editor.layout();
    };
    syncHeight();

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => run.current(api));
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => (next.current ?? run.current)(api));

    const contentSub = model.onDidChangeContent(() => {
      const val = model.getValue();
      setIsEmpty(!val);
      change.current?.(val);
    });
    const focusSub = editor.onDidFocusEditorText(() => focus.current?.());
    const sizeSub = autoHeight ? editor.onDidContentSizeChange(syncHeight) : null;
    if (autoFocus) editor.focus();

    return () => {
      sizeSub?.dispose();
      contentSub.dispose();
      focusSub.dispose();
      editor.setModel(null);
      editor.dispose();
      if (!model.isDisposed()) model.dispose();
      edRef.current = null;
      modelRef.current = null;
      if (apiRef) apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initial === lastInitial.current) return;
    lastInitial.current = initial;
    const model = modelRef.current;
    if (!model || model.isDisposed()) return;
    if (model.getValue() !== initial) {
      model.setValue(initial);
      setIsEmpty(!initial);
    }
  }, [initial]);

  useEffect(() => {
    const model = modelRef.current;
    if (!model || model.isDisposed()) return;
    monaco.editor.setModelLanguage(model, language || "plaintext");
  }, [language]);

  return (
    <div className={`${className} mini-editor-wrap`} ref={wrap}>
      <div className="mini-editor-host" ref={host} />
      {placeholder && isEmpty && (
        <span className="mini-editor-placeholder" aria-hidden="true">
          {placeholder}
        </span>
      )}
    </div>
  );
}
