# Roadmap — Alexel Studio Pro (`v0.3.0-beta`, Monaco Edition)

Single repository (`Nozella-Alexiee/alexel-studio`), isolated branch `pro` (`dev.alexel.studio.pro`, `alexel-pro://`, `pro-v*` release tags). Stable `main` stays untouched on CodeMirror `v5.6.2`.

## Phase 1 — `v0.3.0-beta.1` Core Monaco Foundation & Total Audit (DONE — Carbon)
- [x] Dedicated branch `pro` with isolated `Alexel Studio Pro` identity, `alexel-pro://` protocol, `userData` carry-over, and `pro-v*` auto-updater isolation.
- [x] Electron upgraded `44.12.1 -> 45.8.2`, `happy-dom` upgraded `20.0.11 -> 21.0.4`, `monaco-editor@0.58.0` installed with dual-layer DOMPurify `3.5.2` patch.
- [x] Hardened Electron `app://` scheme (`corsEnabled`, `stream`), static-asset 404 handling, and `mcpOAuth.ts` protocol compatibility.
- [x] Hardened `monacoSetup.ts` (editor-only worker, built-in language workers disabled, Zero-Trust link opener), `monacoTheme.ts` (8-design dynamic hex bridge), and `monacoLanguages.ts`.
- [x] Rewrote `src/editor/documents.ts` around shared `ITextModel` (LF invariant, zero-leak disposal, per-group `ICodeEditorViewState`, headless Node fallback) and `src/editor/CodeEditor.tsx`.
- [x] Migrated all 11 direct `viewOf` callers (`exthost/sync.ts`, `exthost/handlers.ts`, `exthost/features.ts`, `editorCommands.ts`, `commands.ts`, `editorMenu.ts`, `App.tsx`, `EditorGroup.tsx`/`mergeConflict.ts`, `HttpBar.tsx`, `SqlBar.tsx`, `SnapshotDialog.tsx`/`snapshot.ts`, `TypeHierarchyView.tsx`/`typeHierarchy.ts`, `debug.ts`).
- [x] Full audit report ([AUDIT_MONACO_ELECTRON_v0.3.0.md](file:///Users/mac/Project-Alex/alexel-studio/docs/AUDIT_MONACO_ELECTRON_v0.3.0.md)) and regression/foundation tests.

## Phase 2 — `v0.3.0-beta.2` LSP Providers, Diff Editor & Gutters (DONE — Neon)
- [x] Built custom JSON-RPC 2.0 LSP bridge (`src/editor/monacoLsp.ts`) over Electron IPC preserving case-sensitive `file://` URIs, real `rootUri`, `initializationOptions`, `workspace/didChangeConfiguration`, `lspShim`, and lazy `codeAction/resolve` + `codeLens/resolve` (intentionally bypassed `monaco.lsp.MonacoLspClient` due to hardcoded `rootUri: null` and URI lowercasing):
  - `CompletionItemProvider`, `HoverProvider` (`isTrusted: false`), `SignatureHelpProvider`
  - `DefinitionProvider` (+ `registerEditorOpener` cross-file tab jumps), `ReferenceProvider`, `DocumentHighlightProvider`
  - `RenameProvider` (`prepareRename` + multi-file `WorkspaceEdit`), `CodeActionProvider` (quick fix + lazy `codeAction/resolve`)
  - `InlayHintsProvider`, `DocumentSemanticTokensProvider`, `CodeLensProvider` (+ `codeLens/resolve`)
  - `DocumentFormattingEditProvider`, LSP-first `TypeHierarchy`, merged `workspaceSymbols`, and `didSave` / `didClose` / marker clearing
- [x] Replaced `@codemirror/merge` in `CodeDiffView.tsx`, `IdeDiff.tsx`, and `compare.tsx` with shared `mountMonacoDiff` (`src/editor/monacoDiff.ts`, ephemeral non-`file://` models).
- [x] Ported Git diff gutter + clickable hunk menu (Stage/Revert/Compare), inline blame, merge conflict highlighting + clickable CodeLens (`Accept Current | Accept Incoming | Accept Both`), and test runner gutter (`src/editor/monacoDecorations.ts`).

## Phase 3 — `v0.3.0-beta.3` ExtHost Parity, Secondary Editors & CM6 Removal (DONE — Neon)
- [x] Ported `src/exthost/features.ts` & `src/exthost/editorExtras.ts` decorations (CSS-sanitized `<style>` + `createDecorationsCollection`), providers (completion, hover `isTrusted: false`, CodeLens, inlay hints, document highlight, http/https-only links, folding, color, inline completions), and diagnostics (Monaco markers) cleanly to Monaco.
- [x] Ported `src/extensions/textmate.ts` Oniguruma grammar to Monaco `TokensProvider` + `LanguageConfiguration`, and refactored `src/extensions/registry.ts` + `src/editor/snippets.ts` to plain `SnippetEntry` + Monaco `CompletionItemProvider`.
- [x] Ported `src/db/MiniEditor.tsx`, `src/db/sqlText.ts`, `src/db/SqlBar.tsx`, `src/db/DbTab.tsx`, `src/notebook/NotebookView.tsx` cells, and `src/http/lens.ts` / `src/http/HttpBar.tsx` to Monaco.
- [x] Removed `@codemirror/state` `ChangeSet` dependency from `src/collab/liveShareClient.ts` with pure `applyChangesToContent`.
- [x] Deleted all 23 dead CM6 modules, stripped CM6 from pure utility modules (`snapshot`, `mergeConflict`, `blame`, `testGutter`, `typeHierarchy`, `lsp`, `codeActions`, `semanticTokens`, `localSymbols`), removed `vendor-codemirror` chunk from `vite.config.ts`, and uninstalled all 29 `@codemirror/*` & `@lezer/*` packages (0 references remaining).
- [x] Ported all 7 remaining `src/test/*` suites and added `src/test/monacoPhase3.test.ts`.
- [x] Final polish: restored Emmet (`src/editor/monacoEmmet.ts`), enabled native color swatches (`defaultColorDecorators: "always"`), added offline strict-JSON syntax validation (`src/editor/monacoJsonLint.ts`), stripped ~9.3 MB of unused Monaco language workers (`ts/css/html/json.worker`) via Vite `monacoStubUnusedWorkers`, updated Pro branding (`index.html`, `Dashboard.tsx`, `mock.ts`), and cleaned stale CodeMirror comments.
