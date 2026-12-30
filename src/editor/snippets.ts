// Per-language built-in, extension, and user snippet completion provider for Monaco Editor.

import type * as Monaco from "monaco-editor";
import { extSnippetsFor, mapLang, type SnippetEntry } from "../extensions/registry";
import { getState, type UserSnippet } from "../state/store";
import * as docs from "./documents";
import { uriToPath } from "./lsp";

function snip(body: string, opts: Omit<SnippetEntry, "body">): SnippetEntry {
  return { ...opts, body };
}

const JS_TS_SNIPPETS: SnippetEntry[] = [
  // React Snippets
  snip("useState<${1:any}>(${2:initial})", {
    label: "useState",
    type: "function",
    detail: "React State Hook",
    info: "Declares a state variable and setter function",
  }),
  snip("useEffect(() => {\n\t${1}\n\treturn () => {\n\t\t${2}\n\t};\n}, [${3}]);", {
    label: "useEffect",
    type: "function",
    detail: "React Effect Hook",
    info: "Side effect hook with cleanup function",
  }),
  snip("useCallback((${1:args}) => {\n\t${2}\n}, [${3}]);", {
    label: "useCallback",
    type: "function",
    detail: "React Callback Hook",
  }),
  snip("useMemo(() => {\n\treturn ${1};\n}, [${2}]);", {
    label: "useMemo",
    type: "function",
    detail: "React Memo Hook",
  }),
  snip("useRef<${1:any}>(${2:null});", {
    label: "useRef",
    type: "function",
    detail: "React Ref Hook",
  }),
  snip("export const ${1:ComponentName}: React.FC<${2:Props}> = ({ ${3:props} }) => {\n\treturn (\n\t\t<div>\n\t\t\t${4}\n\t\t</div>\n\t);\n};", {
    label: "rfc",
    type: "snippet",
    detail: "React Functional Component",
  }),

  // JS/TS Keywords & Patterns
  snip("import { ${1:items} } from '${2:module}';", {
    label: "imp",
    type: "keyword",
    detail: "ES6 Named Import",
  }),
  snip("import ${1:defaultExport} from '${2:module}';", {
    label: "impd",
    type: "keyword",
    detail: "ES6 Default Import",
  }),
  snip("console.log('${1:label}:', ${2:value});", {
    label: "clg",
    type: "function",
    detail: "Console Log statement",
  }),
  snip("async function ${1:name}(${2:params}): Promise<${3:void}> {\n\t${4}\n}", {
    label: "afn",
    type: "function",
    detail: "Async Function declaration",
  }),
  snip("try {\n\t${1}\n} catch (err) {\n\tconsole.error(err);\n}", {
    label: "trycatch",
    type: "keyword",
    detail: "Try/Catch block",
  }),
  snip("interface ${1:Name} {\n\t${2:property}: ${3:string};\n}", {
    label: "interface",
    type: "type",
    detail: "TypeScript Interface",
  }),
  snip("type ${1:Name} = ${2:string};", {
    label: "type",
    type: "type",
    detail: "TypeScript Type Alias",
  }),
];

const HTML_SNIPPETS: SnippetEntry[] = [
  snip("<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n\t<meta charset=\"UTF-8\" />\n\t<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n\t<title>${1:Document}</title>\n</head>\n<body>\n\t${2}\n</body>\n</html>", {
    label: "html5",
    type: "snippet",
    detail: "HTML5 Boilerplate Template",
  }),
  snip("<div class=\"${1:class}\">\n\t${2}\n</div>", { label: "div", type: "snippet" }),
  snip("<button type=\"button\" class=\"${1:btn}\">${2:Click}</button>", { label: "button", type: "snippet" }),
  snip("<a href=\"${1:#}\" class=\"${2:link}\">${3:Link}</a>", { label: "a", type: "snippet" }),
  snip("<img src=\"${1:image.png}\" alt=\"${2:description}\" />", { label: "img", type: "snippet" }),
  snip("<section id=\"${1:section}\">\n\t${2}\n</section>", { label: "section", type: "snippet" }),
];

const CSS_SNIPPETS: SnippetEntry[] = [
  snip("display: flex;\njustify-content: center;\nalign-items: center;", {
    label: "flex-center",
    type: "snippet",
    detail: "Flexbox Centering snippet",
  }),
  snip("display: grid;\ngrid-template-columns: repeat(${1:3}, 1fr);\ngap: ${2:16px};", {
    label: "grid-layout",
    type: "snippet",
    detail: "CSS Grid columns",
  }),
  snip("transition: all ${1:0.2s} ease;", { label: "trans", type: "property" }),
  snip("backdrop-filter: blur(${1:20px});\n-webkit-backdrop-filter: blur(${1:20px});", {
    label: "glass",
    type: "snippet",
    detail: "Glassmorphism blur filter",
  }),
];

const PYTHON_SNIPPETS: SnippetEntry[] = [
  snip("def ${1:func_name}(${2:args}):\n\t\"\"\"${3:Docstring}\"\"\"\n\t${4:pass}", {
    label: "def",
    type: "function",
    detail: "Python function definition",
  }),
  snip("class ${1:ClassName}:\n\tdef __init__(self, ${2:args}):\n\t\tself.${3:prop} = ${4:val}", {
    label: "class",
    type: "class",
    detail: "Python Class constructor",
  }),
  snip("if __name__ == '__main__':\n\t${1:main()}", {
    label: "main",
    type: "snippet",
    detail: "Python Main entrypoint guard",
  }),
];

const RUST_SNIPPETS: SnippetEntry[] = [
  snip("fn ${1:name}(${2:args}) -> Result<${3:()}, ${4:String}> {\n\t${5:Ok(())}\n}", {
    label: "fnres",
    type: "function",
    detail: "Rust Function returning Result",
  }),
  snip("#[derive(Serialize, Deserialize, Clone, Debug)]\npub struct ${1:Name} {\n\tpub ${2:field}: ${3:String},\n}", {
    label: "struct",
    type: "type",
    detail: "Rust Public Struct with Serde derives",
  }),
  snip("match ${1:val} {\n\tOk(${2:res}) => ${3},\n\tErr(e) => ${4},\n}", {
    label: "matchok",
    type: "snippet",
    detail: "Rust Match Result pattern",
  }),
];

const PHP_SNIPPETS: SnippetEntry[] = [
  snip("<?php\n\n${1}", {
    label: "<?php",
    type: "keyword",
    detail: "PHP Open Tag",
  }),
  snip("declare(strict_types=1);\n\n${1}", {
    label: "strict",
    type: "keyword",
    detail: "Declare Strict Types",
  }),
  snip("namespace ${1:App\\Services};\n\n${2}", {
    label: "ns",
    type: "keyword",
    detail: "PHP Namespace Statement",
  }),
  snip("public function ${1:name}(${2}): ${3:void} {\n\t${4}\n}", {
    label: "pubf",
    type: "function",
    detail: "PHP Public Method",
  }),
  snip("private function ${1:name}(${2}): ${3:void} {\n\t${4}\n}", {
    label: "prif",
    type: "function",
    detail: "PHP Private Method",
  }),
  snip("class ${1:ClassName} {\n\tpublic function __construct(\n\t\t${2:private readonly string \\$name},\n\t) {}\n}", {
    label: "class",
    type: "class",
    detail: "PHP 8+ Class with Constructor Promotion",
  }),
  snip("interface ${1:InterfaceName} {\n\tpublic function ${2:methodName}(${3}): ${4:void};\n}", {
    label: "interface",
    type: "class",
    detail: "PHP Interface Declaration",
  }),
  snip("enum ${1:Status}: string {\n\tcase ${2:Active} = '${3:active}';\n\tcase ${4:Inactive} = '${5:inactive}';\n}", {
    label: "enum",
    type: "class",
    detail: "PHP 8.1 Backed Enum",
  }),
  snip("private readonly ${1:string} \\$${2:name};", {
    label: "prop",
    type: "property",
    detail: "PHP 8.1 Readonly Property",
  }),
  snip("fn(${1:\\$x}) => ${2:\\$x * 2}", {
    label: "fn",
    type: "function",
    detail: "PHP Arrow Function",
  }),
  snip("try {\n\t${1}\n} catch (\\Throwable \\$e) {\n\t${2:error_log(\\$e->getMessage());}\n}", {
    label: "trycatch",
    type: "keyword",
    detail: "PHP Try/Catch block",
  }),
  snip("foreach (\\$${1:items} as \\$${2:item}) {\n\t${3}\n}", {
    label: "foreach",
    type: "keyword",
    detail: "PHP Foreach Loop",
  }),
  snip("match (\\$${1:status}) {\n\t${2:'active'} => ${3:true},\n\tdefault => ${4:false},\n};", {
    label: "match",
    type: "keyword",
    detail: "PHP 8 Match Expression",
  }),
  snip("echo \"${1:Hello World}\";", {
    label: "echo",
    type: "function",
    detail: "PHP Echo Statement",
  }),
  snip("var_dump(\\$${1:var});", {
    label: "dump",
    type: "function",
    detail: "PHP var_dump debug helper",
  }),
];

const BY_LANG: Record<string, SnippetEntry[]> = {
  js: JS_TS_SNIPPETS,
  ts: JS_TS_SNIPPETS,
  html: HTML_SNIPPETS,
  css: CSS_SNIPPETS,
  py: PYTHON_SNIPPETS,
  rs: RUST_SNIPPETS,
  php: PHP_SNIPPETS,
};

export function snippetsFor(langId: string): SnippetEntry[] {
  return BY_LANG[langId] ?? [];
}

export function userSnippetsFor(langId: string, userSnippets: UserSnippet[] = getState().settings.userSnippets ?? [], filePath?: string): SnippetEntry[] {
  const norm = langId.toLowerCase();
  const ext = filePath ? (filePath.split(".").pop() ?? "").toLowerCase() : "";
  return userSnippets
    .filter((s) => {
      const target = s.lang.toLowerCase();
      if (target === "*" || target === norm) return true;
      if (ext && target === ext) return true;
      if (norm === "ts" && target === "js") return true;
      if (norm === "tsx" && (target === "ts" || target === "js")) return true;
      if (norm === "jsx" && target === "js") return true;
      return false;
    })
    .map((s) =>
      snip(s.body, {
        label: s.prefix,
        type: "snippet",
        detail: s.description || "User snippet",
        boost: 2,
      })
    );
}

/** Register built-in + extension + user snippets as a single Monaco CompletionItemProvider (idempotent). */
export function registerMonacoSnippets(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelMonacoSnippets || typeof monacoApi.languages?.registerCompletionItemProvider !== "function") return;
  g.__alexelMonacoSnippets = true;
  const langs = monacoApi.languages;
  langs.registerCompletionItemProvider("*", {
    provideCompletionItems(model, position) {
      const path = model.uri.scheme === "file" ? uriToPath(model.uri.toString()) : undefined;
      const doc = path ? docs.getDoc(path) : undefined;
      const langId = doc?.langId ?? mapLang(model.getLanguageId());
      const userRef = getState().settings.userSnippets;
      const list = [...userSnippetsFor(langId, userRef, path), ...snippetsFor(langId), ...extSnippetsFor(langId)];
      if (!list.length) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const suggestions: Monaco.languages.CompletionItem[] = list.map((s) => ({
        label: s.label,
        kind: langs.CompletionItemKind.Snippet,
        detail: s.detail,
        documentation: s.info,
        insertText: s.body,
        insertTextRules: langs.CompletionItemInsertTextRule.InsertAsSnippet,
        sortText: s.boost && s.boost > 0 ? `0_${s.label}` : s.boost && s.boost < 0 ? `9_${s.label}` : `5_${s.label}`,
        range,
      }));
      return { suggestions };
    },
  });
}
