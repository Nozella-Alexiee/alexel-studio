// Bundled MIT-licensed VS Code TextMate grammars (lazy-loaded per language via Vite code-splitting).
// Kept separate from extension grammars so user-installed extensions always take precedence.

import type { LanguageConfig } from "../extensions/textmate";

export interface BuiltinTextmateSpec {
  scopeName: string;
  /** Only supplied for language IDs Monaco lacks built-in LanguageConfiguration for (e.g. JSX/TSX). */
  config?: LanguageConfig;
}

const JS_TS_REACT_CONFIG: LanguageConfig = {
  comments: { lineComment: "//", blockComment: ["/*", "*/"] },
  brackets: [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: "`", close: "`" },
  ],
};

/** Monaco language IDs backed by bundled MIT TextMate grammars. */
export const BUILTIN_TEXTMATE_LANGS: Record<string, BuiltinTextmateSpec> = {
  javascript: { scopeName: "source.js" },
  javascriptreact: { scopeName: "source.js.jsx", config: JS_TS_REACT_CONFIG },
  typescript: { scopeName: "source.ts" },
  typescriptreact: { scopeName: "source.tsx", config: JS_TS_REACT_CONFIG },
  python: { scopeName: "source.python" },
  html: { scopeName: "text.html.basic" },
  css: { scopeName: "source.css" },
};

const GRAMMAR_LOADERS: Record<string, () => Promise<{ default: string }>> = {
  "source.js": () => import("./grammars/javascript.tmLanguage.json?raw"),
  "source.js.jsx": () => import("./grammars/javascriptreact.tmLanguage.json?raw"),
  "source.ts": () => import("./grammars/typescript.tmLanguage.json?raw"),
  "source.tsx": () => import("./grammars/typescriptreact.tmLanguage.json?raw"),
  "source.python": () => import("./grammars/python.tmLanguage.json?raw"),
  "text.html.basic": () => import("./grammars/html.tmLanguage.json?raw"),
  "source.css": () => import("./grammars/css.tmLanguage.json?raw"),
};

export const BUILTIN_GRAMMAR_SCOPES = Object.keys(GRAMMAR_LOADERS);

export function builtinTextmateFor(monacoLangId: string): BuiltinTextmateSpec | null {
  return BUILTIN_TEXTMATE_LANGS[monacoLangId] ?? null;
}

export async function loadBuiltinGrammar(scopeName: string): Promise<{ content: string; path: string } | null> {
  const loader = GRAMMAR_LOADERS[scopeName];
  if (!loader) return null;
  const mod = await loader();
  return { content: mod.default, path: `${scopeName}.tmLanguage.json` };
}
