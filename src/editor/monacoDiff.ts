// Shared Monaco DiffEditor wrapper for CodeDiffView, IdeDiff, and CompareModal.
// Creates ephemeral models without file:// URIs so diffs never collide with open workspace docs or LSP.

import { getState } from "../state/store";
import { monacoLanguageFor } from "./monacoLanguages";
import { monaco } from "./monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme } from "./monacoTheme";

export interface MonacoDiffHandle {
  diffEditor: import("monaco-editor").editor.IStandaloneDiffEditor;
  setSideBySide(sideBySide: boolean): void;
  dispose(): void;
}

export function mountMonacoDiff(
  container: HTMLElement,
  opts: {
    original: string;
    modified: string;
    filePath: string;
    sideBySide: boolean;
    fontSize?: number;
  }
): MonacoDiffHandle {
  syncMonacoTheme();
  const lang = monacoLanguageFor(opts.filePath).monacoId;
  const origModel = monaco.editor.createModel(opts.original, lang);
  const modModel = monaco.editor.createModel(opts.modified, lang);
  const diffEditor = monaco.editor.createDiffEditor(container, {
    theme: ALEXEL_MONACO_THEME,
    readOnly: true,
    originalEditable: false,
    renderSideBySide: opts.sideBySide,
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    hideUnchangedRegions: { enabled: true },
    fontFamily: "var(--font-mono)",
    fontSize: opts.fontSize ?? getState().settings.fontSize,
    contextmenu: false,
  });
  diffEditor.setModel({ original: origModel, modified: modModel });
  return {
    diffEditor,
    setSideBySide(v: boolean) {
      diffEditor.updateOptions({ renderSideBySide: v });
    },
    dispose() {
      diffEditor.setModel(null);
      diffEditor.dispose();
      origModel.dispose();
      modModel.dispose();
    },
  };
}
