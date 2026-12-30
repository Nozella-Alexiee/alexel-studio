// Shared Monaco DiffEditor wrapper for CodeDiffView, IdeDiff, and CompareModal.
// Creates ephemeral models under inmemory://alexel-diff/ URIs so diffs never collide with open workspace docs or LSP.

import { getState } from "../state/store";
import { builtinTextmateFor } from "./builtinGrammars";
import { monacoLanguageFor } from "./monacoLanguages";
import { monaco } from "./monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme } from "./monacoTheme";

export interface MonacoDiffHandle {
  diffEditor: import("monaco-editor").editor.IStandaloneDiffEditor;
  setSideBySide(sideBySide: boolean): void;
  dispose(): void;
}

let diffSeq = 0;

function fallbackDiffLang(monacoId: string): string {
  if (monaco.languages.getLanguages().some((l) => l.id === monacoId)) return monacoId;
  if (monacoId === "javascriptreact" && monaco.languages.getLanguages().some((l) => l.id === "javascript")) return "javascript";
  if (monacoId === "typescriptreact" && monaco.languages.getLanguages().some((l) => l.id === "typescript")) return "typescript";
  return "plaintext";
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
  const info = monacoLanguageFor(opts.filePath);
  const initialLang = fallbackDiffLang(info.monacoId);
  const seq = ++diffSeq;
  const origModel = monaco.editor.createModel(opts.original, initialLang, monaco.Uri.parse(`inmemory://alexel-diff/${seq}/original`));
  const modModel = monaco.editor.createModel(opts.modified, initialLang, monaco.Uri.parse(`inmemory://alexel-diff/${seq}/modified`));
  let disposed = false;

  const builtin = info.extScope ? null : builtinTextmateFor(info.monacoId);
  const scopeName = info.extScope ?? builtin?.scopeName;
  if (scopeName && typeof document !== "undefined") {
    void Promise.all([import("../extensions/textmate"), import("../extensions/registry")])
      .then(async ([tm, reg]) => {
        const cfg = info.extConfig ? await reg.languageConfig(info.extConfig) : builtin?.config ?? null;
        const ok = await tm.registerTextmateLanguage(monaco, info.monacoId, scopeName, cfg);
        if (!ok || disposed) return;
        if (!origModel.isDisposed() && origModel.getLanguageId() !== info.monacoId) {
          monaco.editor.setModelLanguage(origModel, info.monacoId);
        }
        if (!modModel.isDisposed() && modModel.getLanguageId() !== info.monacoId) {
          monaco.editor.setModelLanguage(modModel, info.monacoId);
        }
      })
      .catch(() => {});
  }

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
  const modelPair = { original: origModel, modified: modModel };
  const viewModel = typeof diffEditor.createViewModel === "function" ? diffEditor.createViewModel(modelPair) : null;
  diffEditor.setModel(viewModel ?? modelPair);
  return {
    diffEditor,
    setSideBySide(v: boolean) {
      diffEditor.updateOptions({ renderSideBySide: v });
    },
    dispose() {
      disposed = true;
      diffEditor.setModel(null);
      viewModel?.dispose();
      diffEditor.dispose();
      if (!origModel.isDisposed()) origModel.dispose();
      if (!modModel.isDisposed()) modModel.dispose();
    },
  };
}
