// Language detection mapping filenames to Alexel Studio IDs and Monaco language IDs.

import type * as Monaco from "monaco-editor";
import { extLanguageFor } from "../extensions/registry";
import { tl } from "../i18n";

export interface MonacoLangInfo {
  name: string;
  /** Short internal ID shared with snippets, linters, and LSP routing. */
  id: string;
  /** Built-in Monaco Editor language ID. */
  monacoId: string;
  /** Extension TextMate scope name when syntax comes from an installed VS Code extension. */
  extScope?: string;
  /** Optional language-configuration.json ref from the owning extension. */
  extConfig?: { ext: string; path: string };
}

function isJsoncName(lower: string): boolean {
  return /(^|\/)(tsconfig[^/]*|jsconfig[^/]*|\.eslintrc|settings|launch|tasks|devcontainer|extensions)\.json$/.test(lower);
}

export function monacoLanguageFor(filename: string): MonacoLangInfo {
  const lower = filename.toLowerCase();
  const base = lower.split(/[\\/]/).pop() ?? lower;
  const ext = base.includes(".") ? base.split(".").pop()! : "";

  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
      return { name: "JavaScript", id: "js", monacoId: "javascript" };
    case "jsx":
      return { name: "JavaScript (JSX)", id: "js", monacoId: "javascriptreact" };
    case "ts":
    case "mts":
    case "cts":
      return { name: "TypeScript", id: "ts", monacoId: "typescript" };
    case "tsx":
      return { name: "TypeScript (TSX)", id: "ts", monacoId: "typescriptreact" };
    case "json":
    case "jsonc":
    case "json5":
      return {
        name: ext === "json" ? "JSON" : tl("JSON dengan komentar"),
        id: ext === "json" && !isJsoncName(lower) ? "json" : "jsonc",
        monacoId: "json",
      };
    case "html":
    case "htm":
      return { name: "HTML", id: "html", monacoId: "html" };
    case "vue":
      return { name: "Vue", id: "html", monacoId: "html" };
    case "css":
      return { name: "CSS", id: "css", monacoId: "css" };
    case "scss":
    case "sass":
      return { name: "Sass", id: "css", monacoId: "scss" };
    case "less":
      return { name: "Less", id: "css", monacoId: "less" };
    case "md":
    case "markdown":
    case "mdx":
      return { name: "Markdown", id: "md", monacoId: "markdown" };
    case "py":
    case "pyw":
    case "pyi":
      return { name: "Python", id: "py", monacoId: "python" };
    case "rs":
      return { name: "Rust", id: "rs", monacoId: "rust" };
    case "php":
    case "phtml":
    case "php3":
    case "php4":
    case "php5":
    case "php7":
    case "phps":
      return { name: "PHP", id: "php", monacoId: "php" };
    case "c":
    case "h":
      return { name: "C", id: "c", monacoId: "c" };
    case "cpp":
    case "cxx":
    case "cc":
    case "hpp":
    case "hxx":
    case "hh":
      return { name: "C++", id: "cpp", monacoId: "cpp" };
    case "java":
      return { name: "Java", id: "java", monacoId: "java" };
    case "go":
      return { name: "Go", id: "go", monacoId: "go" };
    case "sql":
    case "mysql":
    case "pgsql":
    case "sqlite":
      return { name: "SQL", id: "sql", monacoId: "sql" };
    case "xml":
    case "plist":
    case "xsd":
    case "xsl":
    case "svg":
      return { name: ext === "svg" ? "SVG" : "XML", id: "xml", monacoId: "xml" };
    case "yaml":
    case "yml":
      return { name: "YAML", id: "yaml", monacoId: "yaml" };
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
      return { name: "Shell", id: ext, monacoId: "shell" };
    case "rb":
      return { name: "Ruby", id: "rb", monacoId: "ruby" };
    case "swift":
      return { name: "Swift", id: "swift", monacoId: "swift" };
    case "kt":
    case "kts":
      return { name: "Kotlin", id: "kt", monacoId: "kotlin" };
    case "dart":
      return { name: "Dart", id: "dart", monacoId: "dart" };
    case "lua":
      return { name: "Lua", id: "lua", monacoId: "lua" };
    case "cs":
      return { name: "C#", id: "cs", monacoId: "csharp" };
    case "r":
      return { name: "R", id: "r", monacoId: "r" };
    case "pl":
      return { name: "Perl", id: "pl", monacoId: "perl" };
    case "ini":
    case "toml":
      return { name: ext === "toml" ? "TOML" : "INI", id: ext, monacoId: "ini" };
    case "graphql":
    case "gql":
      return { name: "GraphQL", id: "graphql", monacoId: "graphql" };
    case "dockerfile":
      return { name: "Dockerfile", id: "dockerfile", monacoId: "dockerfile" };
    case "bat":
    case "cmd":
      return { name: "Batch", id: "bat", monacoId: "bat" };
    case "ps1":
    case "psm1":
      return { name: "PowerShell", id: "ps1", monacoId: "powershell" };
    case "scala":
      return { name: "Scala", id: "scala", monacoId: "scala" };
    case "clj":
      return { name: "Clojure", id: "clj", monacoId: "clojure" };
    case "ex":
    case "exs":
      return { name: "Elixir", id: "ex", monacoId: "elixir" };
    case "env":
      return { name: "Env", id: "env", monacoId: "ini" };
    case "http":
    case "rest":
      return { name: "HTTP", id: "http", monacoId: "http" };
    case "diff":
    case "patch":
      return { name: "Diff", id: "diff", monacoId: "plaintext" };
    case "txt":
      return { name: tl("Teks biasa"), id: "txt", monacoId: "plaintext" };
    case "log":
      return { name: "Log", id: "log", monacoId: "plaintext" };
  }

  if (base === "dockerfile") return { name: "Dockerfile", id: "dockerfile", monacoId: "dockerfile" };
  if (base === "makefile") return { name: "Makefile", id: "makefile", monacoId: "plaintext" };
  if (base.startsWith(".env")) return { name: "Env", id: "env", monacoId: "ini" };
  if (base === "cmakelists.txt") return { name: "CMake", id: "cmake", monacoId: "plaintext" };

  const extLang = extLanguageFor(filename);
  if (extLang) {
    return {
      name: extLang.name,
      id: extLang.id,
      monacoId: extLang.id,
      extScope: extLang.scopeName,
      extConfig: extLang.configuration,
    };
  }

  return { name: ext ? ext.toUpperCase() : tl("Teks biasa"), id: ext || base, monacoId: "plaintext" };
}

/** Register lightweight main-thread Monarch tokenizers for built-in Alexel languages absent in Monaco. */
export function registerBuiltinExtraLanguages(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelBuiltinExtraLangs || typeof monacoApi.languages?.register !== "function") return;
  g.__alexelBuiltinExtraLangs = true;
  if (!monacoApi.languages.getLanguages().some((l) => l.id === "http")) {
    monacoApi.languages.register({ id: "http", extensions: [".http", ".rest"] });
  }
  monacoApi.languages.setLanguageConfiguration("http", {
    comments: { lineComment: "#" },
    brackets: [
      ["{", "}"],
      ["[", "]"],
    ],
  });
  monacoApi.languages.setMonarchTokensProvider("http", {
    tokenizer: {
      root: [
        [/^###.*$/, "comment"],
        [/^\s*(?:#|\/\/).*$/, "comment"],
        [/^\s*@[A-Za-z_][\w.-]*(?=\s*=)/, "variable"],
        [/^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)(?=\s)/, "keyword"],
        [/\{\{[^}]*\}\}/, "variable"],
        [/https?:\/\/[^\s]+/, "string.link"],
        [/^[A-Za-z][\w-]*(?=\s*:)/, "attribute.name"],
        [/"(?:[^"\\]|\\.)*"/, "string"],
        [/\b(?:true|false|null)\b/, "constant.language"],
        [/-?\d+(?:\.\d+)?/, "number"],
      ],
    },
  });
}
