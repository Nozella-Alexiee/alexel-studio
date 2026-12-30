// TextMate grammars (from extensions) mapped to Monaco tokenizers and language configurations.
// The Oniguruma WASM engine loads lazily only when a TextMate grammar is first needed.

import type * as Monaco from "monaco-editor";
import type { IGrammar, StateStack } from "vscode-textmate";
import onigUrl from "vscode-oniguruma/release/onig.wasm?url";
import { loadBuiltinGrammar } from "../editor/builtinGrammars";

type Reader = (scopeName: string) => Promise<{ content: string; path: string } | null>;

let registryP: Promise<import("vscode-textmate").Registry> | null = null;
let reader: Reader = async () => null;
let injections: (scopeName: string) => string[] = () => [];
const registeredDisposables = new Map<string, Monaco.IDisposable[]>();
const registeredScopes = new Map<string, string>();

export function setGrammarReader(r: Reader, inj?: (scopeName: string) => string[]) {
  reader = r;
  if (inj) injections = inj;
}

/** Drop cached TextMate registry and registered token providers after extension changes. */
export function resetGrammarRegistry() {
  registryP = null;
  registeredScopes.clear();
  for (const list of registeredDisposables.values()) {
    for (const d of list) {
      try {
        d.dispose();
      } catch {
        /* ignore */
      }
    }
  }
  registeredDisposables.clear();
}

async function registry() {
  if (!registryP) {
    registryP = (async () => {
      const [tm, onig] = await Promise.all([import("vscode-textmate"), import("vscode-oniguruma")]);
      const wasm: ArrayBuffer = await (await fetch(onigUrl)).arrayBuffer();
      await onig.loadWASM({ data: wasm });
      return new tm.Registry({
        onigLib: Promise.resolve({ createOnigScanner: (p: string[]) => new onig.OnigScanner(p), createOnigString: (s: string) => new onig.OnigString(s) }),
        getInjections: (scope) => injections(scope),
        loadGrammar: async (scope) => {
          // User extensions override bundled MIT grammars seamlessly.
          const g = (await reader(scope)) ?? (await loadBuiltinGrammar(scope));
          return g ? tm.parseRawGrammar(g.content, g.path) : null;
        },
      });
    })();
  }
  return registryP;
}

/** Most specific TextMate scope → legacy style name (kept for compatibility & unit tests). */
export function styleFor(scopes: string[]): string | null {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (s.startsWith("comment")) return "comment";
    if (s.startsWith("string.regexp")) return "string-2";
    if (s.startsWith("string")) return "string";
    if (s.startsWith("constant.numeric")) return "number";
    if (s.startsWith("constant.language") || s.startsWith("constant.character")) return "atom";
    if (s.startsWith("constant")) return "atom";
    if (s.startsWith("keyword.operator")) return "operator";
    if (s.startsWith("keyword") || s.startsWith("storage")) return "keyword";
    if (s.startsWith("entity.name.function") || s.startsWith("support.function")) return "def";
    if (s.startsWith("entity.name.type") || s.startsWith("entity.name.class") || s.startsWith("support.type") || s.startsWith("support.class")) return "type";
    if (s.startsWith("entity.name.tag")) return "tag";
    if (s.startsWith("entity.other.attribute-name")) return "attribute";
    if (s.startsWith("variable.other.property") || s.startsWith("support.type.property-name") || s.startsWith("meta.object-literal.key")) return "property";
    if (s.startsWith("variable.language")) return "builtin";
    if (s.startsWith("variable")) return "variable";
    if (s.startsWith("markup.heading") || s.startsWith("entity.name.section")) return "header";
    if (s.startsWith("markup.underline.link")) return "link";
    if (s.startsWith("markup.bold")) return "strong";
    if (s.startsWith("markup.italic")) return "em";
    if (s.startsWith("invalid")) return "error";
    if (s.startsWith("punctuation")) {
      const outer = scopes.slice(0, i).reverse().find((x) => x.startsWith("comment") || x.startsWith("string"));
      if (outer) return outer.startsWith("comment") ? "comment" : outer.startsWith("string.regexp") ? "string-2" : "string";
      return "bracket";
    }
    if (s.startsWith("entity.name")) return "def";
  }
  return null;
}

/** Most specific TextMate scope → Monaco theme token name (aligned with VS Code Dark Modern scopes). */
export function monacoTokenFor(scopes: string[]): string {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (s.startsWith("comment")) return "comment";
    if (s.startsWith("string.regexp")) return "regexp";
    if (s.startsWith("constant.character.escape")) return "string.escape";
    if (s.startsWith("string")) return "string";
    if (s.startsWith("constant.numeric")) return "number";
    if (s.startsWith("constant.language")) return "constant.language";
    if (s.startsWith("constant") || s.startsWith("variable.other.constant")) return "constant";
    if (s.startsWith("keyword.operator.new") || s.startsWith("keyword.operator.expression") || s.startsWith("storage")) return "storage";
    if (s.startsWith("keyword.operator")) return "operator";
    if (s.startsWith("keyword.control")) return "keyword.control";
    if (s.startsWith("keyword")) return "keyword";
    if (s.startsWith("entity.name.function") || s.startsWith("support.function")) return "function";
    if (
      s.startsWith("support.class.component") ||
      s.startsWith("entity.name.type") ||
      s.startsWith("entity.name.class") ||
      s.startsWith("support.type") ||
      s.startsWith("support.class")
    ) {
      return "type";
    }
    if (s.startsWith("entity.name.tag")) return "tag";
    if (s.startsWith("entity.other.attribute-name")) return "attribute.name";
    if (s.startsWith("variable.language")) return "variable.language";
    if (s.startsWith("variable.parameter")) return "variable.parameter";
    if (s.startsWith("variable.other.property") || s.startsWith("support.type.property-name") || s.startsWith("meta.object-literal.key")) return "property";
    if (s.startsWith("variable")) return "variable";
    if (s.startsWith("markup.heading") || s.startsWith("entity.name.section")) return "markup.heading";
    if (s.startsWith("markup.underline.link")) return "string.link";
    if (s.startsWith("invalid")) return "invalid";
    if (s.startsWith("punctuation.definition.tag")) return "delimiter.tag";
    if (s.startsWith("punctuation.section.embedded")) return "tag";
    if (s.startsWith("punctuation")) {
      const outer = scopes.slice(0, i).reverse().find((x) => x.startsWith("comment") || x.startsWith("string"));
      if (outer) return outer.startsWith("comment") ? "comment" : outer.startsWith("string.regexp") ? "regexp" : "string";
      return "delimiter";
    }
    if (s.startsWith("entity.name")) return "function";
  }
  return "";
}

/** VS Code language-configuration.json subset mapped to editor metadata. */
export interface LanguageConfig {
  comments?: { lineComment?: string | { comment?: string }; blockComment?: [string, string] };
  brackets?: [string, string][];
  autoClosingPairs?: ([string, string] | { open: string; close: string })[];
  wordPattern?: string;
}

export function languageDataFrom(cfg: LanguageConfig | null | undefined): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (!cfg) return data;
  const line = typeof cfg.comments?.lineComment === "string" ? cfg.comments.lineComment : cfg.comments?.lineComment?.comment;
  const block = Array.isArray(cfg.comments?.blockComment) && cfg.comments.blockComment.length === 2 ? { open: cfg.comments.blockComment[0], close: cfg.comments.blockComment[1] } : undefined;
  if (line || block) data.commentTokens = { ...(line ? { line } : {}), ...(block ? { block } : {}) };
  const pairs = (cfg.autoClosingPairs ?? cfg.brackets ?? []).map((p) => (Array.isArray(p) ? p : [p.open, p.close])).filter((p) => typeof p[0] === "string" && typeof p[1] === "string" && p[0].length === 1 && p[1].length === 1);
  if (pairs.length) data.closeBrackets = { brackets: [...new Set(pairs.map((p) => p[0]))] };
  return data;
}

export function toMonacoLanguageConfiguration(cfg: LanguageConfig | null | undefined): Monaco.languages.LanguageConfiguration {
  const out: Monaco.languages.LanguageConfiguration = {};
  if (!cfg) return out;
  const line = typeof cfg.comments?.lineComment === "string" ? cfg.comments.lineComment : cfg.comments?.lineComment?.comment;
  const block = Array.isArray(cfg.comments?.blockComment) && cfg.comments.blockComment.length === 2 ? cfg.comments.blockComment : undefined;
  if (line || block) {
    out.comments = { ...(line ? { lineComment: line } : {}), ...(block ? { blockComment: block } : {}) };
  }
  if (Array.isArray(cfg.brackets)) {
    const valid = cfg.brackets.filter((b): b is [string, string] => Array.isArray(b) && b.length === 2 && typeof b[0] === "string" && typeof b[1] === "string");
    if (valid.length) out.brackets = valid;
  }
  if (Array.isArray(cfg.autoClosingPairs)) {
    const pairs = cfg.autoClosingPairs
      .map((p) => (Array.isArray(p) ? { open: p[0], close: p[1] } : p))
      .filter((p): p is { open: string; close: string } => !!p && typeof p.open === "string" && typeof p.close === "string");
    if (pairs.length) out.autoClosingPairs = pairs;
  }
  return out;
}

class TmTokenState implements Monaco.languages.IState {
  constructor(readonly ruleStack: StateStack) {}
  clone(): Monaco.languages.IState {
    return new TmTokenState(this.ruleStack);
  }
  equals(other: Monaco.languages.IState): boolean {
    return other instanceof TmTokenState && this.ruleStack.equals(other.ruleStack);
  }
}

function createTokensProvider(grammar: IGrammar, initial: StateStack): Monaco.languages.TokensProvider {
  return {
    getInitialState: () => new TmTokenState(initial),
    tokenize(line: string, state: Monaco.languages.IState): Monaco.languages.ILineTokens {
      const stack = state instanceof TmTokenState ? state.ruleStack : initial;
      // Skip tokenization on very long lines to keep the editor responsive.
      if (line.length > 5000) {
        return { tokens: [], endState: new TmTokenState(stack) };
      }
      const res = grammar.tokenizeLine(line, stack, 50);
      const tokens: Monaco.languages.IToken[] = res.tokens.map((t) => ({
        startIndex: t.startIndex,
        scopes: monacoTokenFor(t.scopes),
      }));
      return { tokens, endState: new TmTokenState(res.ruleStack) };
    },
  };
}

/** Register an extension or built-in TextMate grammar (and optional language configuration) with Monaco. */
export async function registerTextmateLanguage(
  monacoApi: typeof Monaco,
  langId: string,
  scopeName: string,
  config?: LanguageConfig | null
): Promise<boolean> {
  if (registeredScopes.get(langId) === scopeName && monacoApi.languages.getLanguages().some((l) => l.id === langId)) {
    return true;
  }
  const reg = await registry();
  const grammar = await reg.loadGrammar(scopeName);
  if (!grammar) return false;
  const { INITIAL } = await import("vscode-textmate");
  const langs = monacoApi.languages;
  if (!langs.getLanguages().some((l) => l.id === langId)) {
    langs.register({ id: langId });
  }
  const prev = registeredDisposables.get(langId);
  if (prev) {
    for (const d of prev) {
      try {
        d.dispose();
      } catch {
        /* ignore */
      }
    }
  }
  const next: Monaco.IDisposable[] = [];
  // Never overwrite Monaco's built-in language configuration with an empty object.
  if (config) {
    const mc = toMonacoLanguageConfiguration(config);
    if (Object.keys(mc).length > 0) {
      next.push(langs.setLanguageConfiguration(langId, mc));
    }
  }
  next.push(langs.setTokensProvider(langId, createTokensProvider(grammar, INITIAL)));
  registeredDisposables.set(langId, next);
  registeredScopes.set(langId, scopeName);
  return true;
}
