// Hardened Monaco Editor singleton: editor-only worker isolation, built-in language workers disabled
// (in favor of Alexel Studio's real LSP servers), and Zero-Trust external link opener.

import "./monacoPolyfill";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker.js?worker";
import { registerBuiltinExtraLanguages } from "./monacoLanguages";
import { openExternal } from "../lib/ipc";

const ALLOWED_LINK_SCHEMES = new Set(["http", "https"]);

export function isAllowedEditorLinkScheme(scheme: string): boolean {
  return ALLOWED_LINK_SCHEMES.has(scheme.trim().toLowerCase());
}

const g = globalThis as Record<string, unknown>;
if (!g.MonacoEnvironment) {
  g.MonacoEnvironment = {
    getWorker: () => {
      if (typeof Worker !== "undefined") {
        return new editorWorker();
      }
      return {
        postMessage() {},
        terminate() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
        onmessage: null,
        onmessageerror: null,
        onerror: null,
      } as unknown as Worker;
    },
  };
}

// Disable Monaco's built-in worker-backed language providers so Monaco never spawns
// ts/json/css/html workers or clashes with Alexel Studio's real LSP servers.
const DISABLED_MODE_CONFIG = {
  completionItems: false,
  hovers: false,
  documentSymbols: false,
  definitions: false,
  references: false,
  documentHighlights: false,
  rename: false,
  diagnostics: false,
  documentRangeFormattingEdits: false,
  documentFormattingEdits: false,
  signatureHelp: false,
  onTypeFormattingEdits: false,
  codeActions: false,
  inlayHints: false,
  semanticTokens: false,
  colors: false,
  foldingRanges: false,
  selectionRanges: false,
};

const DISABLED_DIAG_CONFIG = {
  noSemanticValidation: true,
  noSyntaxValidation: true,
  noSuggestionDiagnostics: true,
  validate: false,
  enableSchemaRequest: false,
};

// monaco-editor 0.58+ exposes language defaults at top-level (monaco.typescript/json/css/html);
// check both top-level and legacy monaco.languages namespaces safely.
const rootNs = monaco as unknown as Record<string, Record<string, { setDiagnosticsOptions?: (o: unknown) => void; setModeConfiguration?: (o: unknown) => void }> | undefined>;
const langsNs = monaco.languages as unknown as Record<string, Record<string, { setDiagnosticsOptions?: (o: unknown) => void; setModeConfiguration?: (o: unknown) => void }> | undefined>;
for (const [ns, defaultsKeys] of [
  ["typescript", ["typescriptDefaults", "javascriptDefaults"]],
  ["json", ["jsonDefaults"]],
  ["css", ["cssDefaults", "scssDefaults", "lessDefaults"]],
  ["html", ["htmlDefaults"]],
] as const) {
  for (const container of [rootNs, langsNs]) {
    const mod = container[ns];
    if (!mod) continue;
    for (const key of defaultsKeys) {
      const target = mod[key];
      if (!target) continue;
      try {
        target.setDiagnosticsOptions?.(DISABLED_DIAG_CONFIG);
        // Keep JSON's synchronous main-thread tokenizer enabled (json.worker remains disabled/stubbed).
        target.setModeConfiguration?.(ns === "json" ? { ...DISABLED_MODE_CONFIG, tokens: true } : DISABLED_MODE_CONFIG);
      } catch {
        /* ignore version-specific readonly defaults */
      }
    }
  }
}

registerBuiltinExtraLanguages(monaco);

if (!g.__alexelMonacoLinkOpener && typeof monaco.editor?.registerLinkOpener === "function") {
  g.__alexelMonacoLinkOpener = true;
  monaco.editor.registerLinkOpener({
    open(resource) {
      if (isAllowedEditorLinkScheme(resource.scheme)) {
        void openExternal(resource.toString(true));
      }
      // Always return true so Monaco never falls back to window.open for disallowed schemes.
      return true;
    },
  });
}

export { monaco };
