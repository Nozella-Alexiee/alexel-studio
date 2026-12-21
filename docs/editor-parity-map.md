# Peta Paritas Editor CodeMirror vs Monaco (Alexel Studio)

Status diperbarui 21 Desember 2026. Status yang dipakai: `NOT_STARTED`, `DESIGNED`, `IMPLEMENTED`, `INTEGRATION_TESTED`, `ACCEPTED`.

| Fitur Monaco / Beyond | Status | Bukti |
|---|---|---|
| Autocomplete / suggest | IMPLEMENTED (CodeMirror + LSP) | `src/editor/documents.ts`, `src/editor/lsp.ts` |
| Signature help | INTEGRATION_TESTED (LSP client + TS asli) + `Mod+Shift+Space` | `src/test/editorParity.test.tsx` |
| Hover tooltip (LSP + lokal) | IMPLEMENTED (LSP + fallback JSDoc/signature lokal) | `src/editor/lsp.ts`, `src/editor/localSymbols.ts` |
| Quick Fix / Code Actions | INTEGRATION_TESTED (`Mod+.`, palette, menu, diagnostik lokal + LSP) | `src/editor/codeActions.ts`, `src/test/editorParity.test.tsx` |
| Organize imports | INTEGRATION_TESTED (`source.organizeImports`) | `src/test/editorParity.test.tsx` |
| Occurrences highlight | INTEGRATION_TESTED (lokal viewport-bounded non-blocking + LSP `documentHighlight`) | `src/editor/occurrences.ts`, `src/test/editorParity.test.tsx` |
| Inlay hints (LSP) | INTEGRATION_TESTED (viewport-scoped + mapping edit posisi + toggle global) | `src/editor/inlayHints.ts`, `src/test/editorParity.test.tsx` |
| Rename preview | INTEGRATION_TESTED (`F2` + palette, pratinjau semua berkas) | `src/editor/renamePreview.ts`, `src/test/editorParity.test.tsx` |
| Fold gutter + fold/unfold all + a11y | INTEGRATION_TESTED + `aria-label` aksesibel | `src/editor/documents.ts`, `src/test/editorParity.test.tsx` |
| Render whitespace | INTEGRATION_TESTED + toggle | `src/editor/documents.ts`, `src/test/editorParity.test.tsx` |
| Semantic tokens | INTEGRATION_TESTED (mapping edit posisi + toggle global) | `src/editor/semanticTokens.ts`, `src/test/editorParity.test.tsx` |
| CodeLens (LSP) | INTEGRATION_TESTED (mapping edit posisi + toggle global) | `src/editor/codeLens.ts`, `src/test/editorParity.test.tsx` |
| Peek definition (multi-lokasi + Esc + lokal) | INTEGRATION_TESTED + multi-location picker + `Esc` + post-await guard + local fallback | `src/editor/peekDefinition.ts`, `src/test/editorUpgrades.test.ts` |
| Multi-cursor penuh | IMPLEMENTED (`Mod+D`, `Mod+Shift+L`, `Mod+Alt+Up/Down`, `Esc` collapse, configurable `Alt`/`Cmd/Ctrl+Click`) | `src/editor/multiCursor.ts`, `src/test/editorUpgrades.test.ts` |
| Call hierarchy | IMPLEMENTED | `src/panels/CallHierarchyView.tsx` |
| Linked editing tag HTML/JSX/XML/Vue | IMPLEMENTED (transaksi atomik 1x undo) | `src/editor/linkedEditing.ts`, `src/test/editorUpgrades.test.ts` |
| Lampu aksi cepat visual (Lightbulb) | IMPLEMENTED (ikon klikabel di baris kursor saat ada diagnostik/code action) | `src/editor/lightbulb.ts`, `src/test/editorUpgrades.test.ts` |
| Type hierarchy (LSP + lokal) | IMPLEMENTED (`prepareTypeHierarchy` + supertypes/subtypes + fallback lokal) | `src/editor/typeHierarchy.ts`, `src/panels/TypeHierarchyView.tsx` |
| Snippet Manager UI | IMPLEMENTED (CRUD, filter bahasa, impor/ekspor JSON, live merge) | `src/editor/snippets.ts`, `src/panels/SnippetManagerModal.tsx` |
| Mode pembaca layar (Screen Reader) | IMPLEMENTED (`aria-live="polite"` + toggle + `aria-label` fold gutter) | `src/editor/screenReader.ts`, `src/test/editorUpgrades.test.ts` |
| **Beyond:** AST Sticky Scroll | IMPLEMENTED (Lezer `syntaxTree` + fallback indentasi + update teks header live) | `src/editor/stickyScroll.ts`, `src/test/editorUpgrades.test.ts` |
| **Beyond:** AST Smart Expand/Shrink Selection | IMPLEMENTED (`Shift+Alt+Right/Left` + tumpukan riwayat seleksi) | `src/editor/smartSelection.ts`, `src/test/editorUpgrades.test.ts` |
| **Beyond:** Active Scope Indent Guide | IMPLEMENTED (sorotan garis aksen untuk scope blok kursor aktif) | `src/editor/indentGuides.ts`, `src/test/editorUpgrades.test.ts` |
| **Beyond:** Virtual-Scroll Minimap + Draggable Slider | IMPLEMENTED (cache CSS var, virtual scroll file besar, slider viewport grab-offset, penanda kursor) | `src/editor/minimap.ts`, `src/test/editorUpgrades.test.ts` |
| **Beyond:** Status Bar Encoding/Indent/EOL Interaktif | IMPLEMENTED (`Spasi/Tab: N` + konversi, `UTF-8`, `LF/CRLF` di semua shell) | `src/shells/common.tsx`, `src/editor/documents.ts` |
| **Beyond:** Editor Column Rulers | IMPLEMENTED (zero-DOM CSS gradient, preset Off / 80 / 80,120) | `src/editor/rulers.ts`, `src/test/editorUpgrades.test.ts` |
