# Visual Polish Plan — VS Code Dark Modern Parity (Alexel Studio Pro)

**Date**: 2026-12-30  
**Status**: Approved via `/grill-me` (Ready for execution in a fresh session — no code changes applied yet)  
**Branch**: `pro` (`v0.3.0-beta.1`, Monaco `0.58.0`, Electron `45.8.2`)  
**Companion Doc**: [BLUEPRINT_ALEXEL_STUDIO_PRO.md](./BLUEPRINT_ALEXEL_STUDIO_PRO.md)

---

## 1. Locked Design Decisions (From `/grill-me`)

1. **Dark Palette Direction**: **Calm Obsidian ala VS Code Dark Modern** — `#181818` chrome / `#1f1f1f` editor / `#2b2b2b` hairlines, calm monochrome chrome without loud cyan/green washes.
2. **Inlay Hints & CodeLens**: **OFF by default** (`inlayHints: false`, `codeLens: false`) for clean, unobstructed code — AND refine subtle pill/muted styling in Monaco theme when users turn them back on in Settings.
3. **UI Chrome Restraint**: **Calm monochrome VS Code feel** — active tab fused seamlessly into `#1f1f1f` with thin top accent hairline (no loud cyan background wash), neutral gray selected Explorer row (`#2a2d2e` / `#37373d`), calm monochrome status bar (dimmed RAM/CPU, `running` count, and language label).
4. **Syntax Highlighting Quality**: **Full `monacoTheme.ts` upgrade + bundled official TextMate grammars** for **JS / TS / JSX / TSX / Python / HTML / CSS** so token colors match VS Code Dark Modern 100% (replacing flatter Monaco Monarch defaults).
5. **Delivery Mode**: Saved as this executable plan doc first; execute, verify, and rebuild `/Applications/Alexel Studio Pro.app` in a fresh session.

---

## 2. Root Causes Identified (Side-by-Side Screenshots)

Comparing `Alexel Studio Pro` (`CassettePlayer.jsx`) vs `VS Code` (`dependencies.py`):

1. **Unstyled Inlay Hints & CodeLens**: `src/editor/monacoTheme.ts` lacks `editorInlayHint.*` and `editorCodeLens.foreground`, causing `: RefObject<null>`, `(initialState: false)`, `: any`, `(type: any) => void`, and `0 references` to render bright, oversized, and visually colliding with real code.
2. **Flat Monarch Tokenizer & Sparse Token Rules**: `src/editor/monacoTheme.ts` only defines 26 basic token rules (`inherit: true` falls back to generic `vs-dark` colors), and lacks `semanticTokenColors` / rich scope rules plus `editorIndentGuide.*`, `scrollbarSlider.*`, `minimap.background`, `editorGutter.*`, and `editor.lineHighlightBorder`.
3. **Noisy Chrome & Accent Leakage**:
   - `.shell-studio .tab.is-active` (`src/styles/shells.css:990`) and `.tab.is-active` (`src/styles/components.css:234`) use tinted cyan wash instead of fusing cleanly into `--ed-bg` (`#1f1f1f`).
   - `.tree-row.is-active` (`src/styles/components.css:89`) uses accent tint instead of calm neutral gray.
   - Status bar (`src/shells/common.tsx:416`, `src/styles/shells.css:994`) displays bright green `3 berjalan`, bright green `400 MB · 0.7%`, and loud cyan language text instead of understated monochrome `#9d9d9d` / `#cccccc`.
4. **Default Settings Too Noisy**: `src/state/store.ts:159` (`inlayHints: true`) and `src/state/store.ts:163` (`codeLens: true`) are enabled out of the box (and asserted in `src/test/editorParity.test.tsx:128,132`).

---

## 3. Executable Implementation Plan

### Step 1 — Default `inlayHints` & `codeLens` Off
- **`src/state/store.ts`** (lines 159, 163):
  - `inlayHints: false`
  - `codeLens: false`
- **`src/test/editorParity.test.tsx`** (lines 128, 132):
  - Update assertions to expect `false` for both `DEFAULT_SETTINGS.inlayHints` and `DEFAULT_SETTINGS.codeLens`.

### Step 2 — Full VS Code Dark Modern Upgrade in `src/editor/monacoTheme.ts`
- Keep dynamic CSS variable bridge (`toMonacoHex`, `ALEXEL_MONACO_THEME`) compatible with all 8 designs.
- Add missing **workbench colors** for calm Dark Modern polish:
  - `editorInlayHint.foreground`: subtle muted (`#868d96` dark / `#6e7681` light)
  - `editorInlayHint.background`: ultra-subtle translucent pill (`#ffffff0d` dark / `#0000000a` light)
  - `editorInlayHint.typeForeground` / `editorInlayHint.parameterForeground`
  - `editorCodeLens.foreground`: `#858585`
  - `editorIndentGuide.background1`: `#2a2a2a` (light: `#d3d3d3`), `editorIndentGuide.activeBackground1`: `#505050` (light: `#939393`)
  - `editorWhitespace.foreground`: `#3b3b3b`
  - `editor.lineHighlightBorder`: `#00000000` (remove harsh box outline)
  - `editorGutter.addedBackground`: `#2ea043`, `editorGutter.modifiedBackground`: `#0078d4`, `editorGutter.deletedBackground`: `#f85149`
  - `scrollbarSlider.background`: `#79797933`, `scrollbarSlider.hoverBackground`: `#79797955`, `scrollbarSlider.activeBackground`: `#79797977`
  - `minimap.background`: match `bg` (`#1f1f1f`) so the minimap never looks like a separate strip
  - `editorOverviewRuler.border`: `#00000000`
  - `editorSuggestWidget.highlightForeground`: `#2aaaff` / `accentText`
- Add **rich Dark Modern token rules** covering JS/TS/JSX/TSX/Python/HTML/CSS TextMate scopes:
  - `keyword.control`, `storage`, `storage.type`, `entity.name.function`, `support.function`, `entity.name.type`, `entity.name.class`, `support.class`, `support.type`, `variable`, `variable.parameter`, `variable.other.property`, `variable.other.constant`, `entity.name.tag`, `entity.other.attribute-name`, `string`, `string.escape`, `string.regexp`, `constant.numeric`, `constant.language`, `comment`, `punctuation`, `meta.brace`, `operator`.
- Enable `semanticTokenColors` via CSS/theme alignment so LSP semantic tokens blend harmoniously rather than clashing.
- Set `editorOptionsFromSettings()` in `src/editor/documents.ts`:
  - `lineHeight: 1.55` (computed proportionally `Math.round(s.fontSize * 1.55)`) or crisp `1.5` breathing room matching VS Code.
  - `inlayHints: { enabled: s.inlayHints ? "on" : "off", fontSize: Math.max(10, s.fontSize - 2), padding: true }`.
  - `fontLigatures: true` (optional toggle or default with JetBrains Mono / SF Mono).

### Step 3 — Bundle Official TextMate Grammars (JS/TS/JSX/TSX/Python/HTML/CSS)
- Inspect / reuse existing `src/extensions/textmate.ts` (`vscode-textmate` + `vscode-oniguruma` `onig.wasm` already bundled!).
- Bundle compact, MIT-licensed official TextMate grammars (`*.tmLanguage.json`) for:
  - JavaScript & JSX (`source.js`, `source.js.jsx`)
  - TypeScript & TSX (`source.ts`, `source.tsx`)
  - Python (`source.python`)
  - HTML (`text.html.basic`)
  - CSS (`source.css`)
  - *(Source option: official `shikijs/textmate-grammars-themes` or `vscode` MIT grammar JSONs — store cleanly under `src/editor/grammars/` or load via lazy Vite dynamic import so startup stays fast.)*
- Enhance `monacoTokenFor(scopes)` in `src/extensions/textmate.ts` to preserve **sub-scopes** that Dark Modern differentiates (`keyword.control` vs `storage.type`, `variable.parameter`, `variable.other.constant`, `string.escape`, `punctuation.definition.tag`, `support.function`, `support.type`, etc.) — **NOT** collapsing everything into 14 flat buckets!
- Register a built-in grammar fallback in `grammarReader` (`src/extensions/registry.ts`) so installed user extensions can still override built-in grammars seamlessly.
- Also keep `monaco-editor` built-in Monarch tokenization active as instant sync fallback while Oniguruma WASM finishes its first lazy load (zero flash of unstyled text).

### Step 4 — Calm Monochrome Chrome (`tokens.css`, `components.css`, `shells.css`, `common.tsx`)
- **`src/styles/tokens.css`** (`[data-design="studio"]`, lines 599–665):
  - Double-check pure neutral VS Code Dark Modern values:
    - `--bg: #181818`, `--surface-1: #181818`, `--surface-2: #1f1f1f`, `--surface-3: #2b2b2b`, `--surface-hover: #2a2d2e`, `--border: #2b2b2b`, `--border-strong: #3c3c3c`
    - `--fg: #cccccc`, `--fg-strong: #e7e7e7`, `--fg-muted: #9d9d9d`, `--fg-subtle: #6e7681`
    - Add dedicated `--tab-active-bg: #1f1f1f`, `--tree-active-bg: #37373d` (or `#2a2d2e` neutral), `--statusbar-bg: #181818`, `--statusbar-fg: #9d9d9d`.
- **`src/styles/components.css` & `src/styles/shells.css`** (especially `.shell-studio`):
  - `.shell-studio .tab.is-active`: seamless `#1f1f1f` background fused with editor pane (`border-bottom-color: transparent`), subtle `1px` top border (`var(--accent)` or neutral `#0078d4` hairline at `1px`, **no full cyan wash**).
  - `.tree-row.is-active`: neutral gray (`#2a2d2e` / `rgba(255,255,255,0.08)`), **no loud cyan tint**.
  - `.shell-studio .statusbar`: calm monochrome `#9d9d9d` / `#cccccc` text, subtle top border `#2b2b2b`.
  - Dim `.status-item.tone-run`, RAM/CPU readout, and active language indicator in `src/shells/common.tsx` (keep subtle colored dot/icon only if needed, avoid neon green/cyan pills on neutral text).
  - Tone down loud Explorer git badge letters (`U`, `M`) and activity bar unread badge saturation slightly so the sidebar feels cohesive & calm.
  - **Invariant**: Do NOT reintroduce `!important` in `src/styles/components.css` (`src/test/betaAuditFixes.test.ts` checks this!).

### Step 5 — Check User Inherited Accent/Theme
- Remind user during live QA to check `Settings → Appearance`: if `Alexel Studio Pro` carried over a non-default accent (e.g., teal/cyan) or third-party `extTheme` from `Alexel Studio`, reset to **Studio Gelap** + default accent `#0078d4` to see the true Calm Obsidian baseline.

### Step 6 — Verification & Reinstall
1. `grep -rn "@codemirror\|@lezer" src electron vite.config.ts package.json` → **0 matches**.
2. `npm run typecheck && npm run lint && npm run build`.
3. Verify `dist/assets/*.worker*.js` emits **only `editor.worker-*.js`** and `DOMPurify 3.4.17` is absent.
4. Run full `npm test` (update `src/test/editorParity.test.tsx` + add unit tests for rich `monacoTokenFor` sub-scopes and `grammarReader` built-in fallback).
5. Run MCP `alexel-studio-regression-auditor` (0 issues).
6. Rebuild macOS arm64 app (`npx electron-builder --mac dmg --arm64 --publish never`), reinstall cleanly to `/Applications/Alexel Studio Pro.app` via `ditto`, verify `codesign --verify --deep --strict`, and visually compare a new screenshot of `CassettePlayer.jsx` side-by-side against VS Code!

---

## 4. Risks / Notes
- **Bundle size**: Official TextMate JSON grammars (gzipped) typically add ~150–350 KB lazy-loaded (not blocking startup). Lazy-import them per language so initial paint stays snappy.
- **License attribution**: Record MIT attribution in third-party notices if bundling grammar JSONs from VS Code / `tm-grammars`.
- **i18n test guard**: Do NOT change or add unmapped `tl(...)` strings without adding English entries in `src/i18n/en.ts`.
- **Scope discipline**: Keep changes surgical — do NOT touch `electron/*`, `main` branch, or untracked files (`.serena/`, `docs/alexel-studio-flashback.mp4`, `docs/ig-*`, `site/mockup/`).
