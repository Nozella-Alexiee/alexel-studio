// Emmet abbreviation expansion provider for Monaco Editor using the installed `emmet` package.

import expand, { extract } from "emmet";
import type * as Monaco from "monaco-editor";
import { getState } from "../state/store";
import { uriToPath } from "./lsp";

export interface EmmetKind {
  type: "markup" | "stylesheet";
  syntax: string;
  /** In JSX/TSX mode, require an explicit Emmet operator (`# . > + * [ ] $`) so plain identifiers are skipped. */
  strict: boolean;
}

export function emmetKindForPath(filePath: string): EmmetKind | null {
  const base = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const ext = base.includes(".") ? base.split(".").pop()! : "";
  switch (ext) {
    case "html":
    case "htm":
    case "vue":
      return { type: "markup", syntax: "html", strict: false };
    case "xml":
    case "svg":
      return { type: "markup", syntax: "xml", strict: false };
    case "jsx":
    case "tsx":
      return { type: "markup", syntax: "jsx", strict: true };
    case "css":
    case "scss":
    case "sass":
    case "less":
      return { type: "stylesheet", syntax: ext, strict: false };
    default:
      return null;
  }
}

export function expandEmmetAt(
  lineText: string,
  col0: number,
  kind: EmmetKind
): { start: number; end: number; abbreviation: string; template: string } | null {
  try {
    const hit = extract(lineText, col0, { type: kind.type, lookAhead: false });
    if (!hit || !hit.abbreviation) return null;
    if (kind.strict && !/[#.>+*[\]$]/.test(hit.abbreviation)) return null;
    const template = expand(hit.abbreviation, {
      type: kind.type,
      syntax: kind.syntax,
      options: {
        "output.field": (i: number, p: string) => (p ? `\${${i}:${p}}` : `\${${i}}`),
      },
    });
    if (!template || template === hit.abbreviation) return null;
    return { start: hit.start, end: hit.end, abbreviation: hit.abbreviation, template };
  } catch {
    return null;
  }
}

/** Register Emmet abbreviation completion on Monaco (idempotent). */
export function registerMonacoEmmet(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelMonacoEmmet || typeof monacoApi.languages?.registerCompletionItemProvider !== "function") return;
  g.__alexelMonacoEmmet = true;
  const langs = monacoApi.languages;
  langs.registerCompletionItemProvider("*", {
    provideCompletionItems(model, position) {
      if (getState().settings.emmet === false) return { suggestions: [] };
      if (model.uri.scheme !== "file") return { suggestions: [] };
      const path = uriToPath(model.uri.toString());
      const kind = emmetKindForPath(path);
      if (!kind) return { suggestions: [] };
      const lineText = model.getLineContent(position.lineNumber);
      const hit = expandEmmetAt(lineText, position.column - 1, kind);
      if (!hit) return { suggestions: [] };
      return {
        suggestions: [
          {
            label: hit.abbreviation,
            detail: "Emmet",
            documentation: hit.template,
            kind: langs.CompletionItemKind.Snippet,
            insertText: hit.template,
            insertTextRules: langs.CompletionItemInsertTextRule.InsertAsSnippet,
            sortText: "0_emmet",
            filterText: hit.abbreviation,
            range: {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: hit.start + 1,
              endColumn: hit.end + 1,
            },
          },
        ],
      };
    },
  });
}
