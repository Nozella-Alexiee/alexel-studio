// Dynamic 8-design theme bridge: resolves CSS custom properties (--ed-*, --syn-*, etc.)
// to strict hex colors required by monaco.editor.defineTheme().

import { monaco } from "./monacoSetup";

let canvasCtx: CanvasRenderingContext2D | null | undefined;

function getColorCanvasCtx(): CanvasRenderingContext2D | null {
  if (canvasCtx !== undefined) return canvasCtx;
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    canvasCtx = null;
    return null;
  }
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    canvasCtx = c.getContext("2d");
  } catch {
    canvasCtx = null;
  }
  return canvasCtx;
}

const byteHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

function parseRgbChannel(tok: string): number {
  const s = tok.trim();
  if (s.endsWith("%")) return (parseFloat(s) / 100) * 255;
  return parseFloat(s);
}

function parseAlpha(tok: string): number {
  const s = tok.trim();
  if (s.endsWith("%")) return parseFloat(s) / 100;
  return parseFloat(s);
}

function parseDirectColor(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  if (s === "transparent") return "#00000000";

  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    if (h.length === 3) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    if (h.length === 4) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
    if (h.length === 6 || h.length === 8) return `#${h}`;
    return null;
  }

  // Match rgb()/rgba() with either comma syntax or CSS Color 4 space/slash syntax.
  const m = /^rgba?\(\s*([^)]+)\s*\)$/.exec(s);
  if (m) {
    const inner = m[1].trim();
    let parts: string[];
    let alphaStr: string | undefined;
    if (inner.includes(",")) {
      parts = inner.split(",").map((p) => p.trim());
      if (parts.length < 3 || parts.length > 4) return null;
      alphaStr = parts[3];
    } else {
      const [rgbPart, slashAlpha] = inner.split("/").map((p) => p.trim());
      parts = rgbPart.split(/\s+/).filter(Boolean);
      if (parts.length !== 3) return null;
      alphaStr = slashAlpha;
    }
    const r = parseRgbChannel(parts[0]);
    const g = parseRgbChannel(parts[1]);
    const b = parseRgbChannel(parts[2]);
    const a = alphaStr !== undefined ? parseAlpha(alphaStr) : 1;
    if (![r, g, b, a].every(Number.isFinite)) return null;
    const base = `#${byteHex(r)}${byteHex(g)}${byteHex(b)}`;
    return a >= 0.999 ? base : `${base}${byteHex(a * 255)}`;
  }

  return null;
}

/** Normalize any CSS color string (#rgb, #rrggbb, rgb/rgba, color-mix, named) to Monaco-safe hex. */
export function toMonacoHex(raw: string, fallback: string): string {
  const direct = parseDirectColor(raw);
  if (direct) return direct;
  const ctx = getColorCanvasCtx();
  if (ctx && raw.trim()) {
    try {
      ctx.fillStyle = "#010203";
      ctx.fillStyle = raw.trim();
      const resolved = ctx.fillStyle;
      if (typeof resolved === "string") {
        const reparsed = parseDirectColor(resolved);
        if (reparsed) return reparsed;
      }
    } catch {
      /* fall through to fallback */
    }
  }
  return parseDirectColor(fallback) ?? "#000000";
}

function tokenHex(raw: string, fallback: string): string {
  return toMonacoHex(raw, fallback).slice(1, 7);
}

function cssVar(style: CSSStyleDeclaration, name: string, fallback: string): string {
  return style.getPropertyValue(name).trim() || fallback;
}

export const ALEXEL_MONACO_THEME = "alexel-dynamic";

/** Read active CSS variables from `:root` and update the Monaco theme without recreating editors. */
export function syncMonacoTheme(): void {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return;
  const root = document.documentElement;
  if (!root) return;
  const st = getComputedStyle(root);
  const dark = root.dataset.scheme !== "light";

  const bg = toMonacoHex(cssVar(st, "--ed-bg", dark ? "#161923" : "#faf9f5"), dark ? "#161923" : "#faf9f5");
  const fg = toMonacoHex(cssVar(st, "--ed-fg", dark ? "#c9d1e0" : "#1f2328"), dark ? "#c9d1e0" : "#1f2328");
  const gutterBg = toMonacoHex(cssVar(st, "--ed-gutter-bg", bg), bg);
  const gutterFg = toMonacoHex(cssVar(st, "--ed-gutter-fg", dark ? "#596687" : "#8c959f"), dark ? "#596687" : "#8c959f");
  const accent = toMonacoHex(cssVar(st, "--accent", "#7aa2f7"), "#7aa2f7");
  const accentText = toMonacoHex(cssVar(st, "--accent-text", accent), accent);
  const activeLine = toMonacoHex(cssVar(st, "--ed-active-line", dark ? "#c9d1e012" : "#0000000a"), dark ? "#c9d1e012" : "#0000000a");
  const selection = toMonacoHex(cssVar(st, "--ed-selection", dark ? "#7aa2f742" : "#7aa2f733"), dark ? "#7aa2f742" : "#7aa2f733");
  const match = toMonacoHex(cssVar(st, "--ed-match", dark ? "#7aa2f724" : "#7aa2f724"), "#7aa2f724");
  const bracket = toMonacoHex(cssVar(st, "--ed-bracket", dark ? "#7aa2f738" : "#7aa2f738"), "#7aa2f738");
  const border = toMonacoHex(cssVar(st, "--border", dark ? "#232736" : "#d0d7de"), dark ? "#232736" : "#d0d7de");
  const popover = toMonacoHex(cssVar(st, "--surface-popover", dark ? "#1a1e2a" : "#ffffff"), dark ? "#1a1e2a" : "#ffffff");
  const inputBg = toMonacoHex(cssVar(st, "--input-bg", bg), bg);
  const uiFg = toMonacoHex(cssVar(st, "--fg", fg), fg);
  const success = toMonacoHex(cssVar(st, "--success", "#5ee0a0"), "#5ee0a0");
  const warning = toMonacoHex(cssVar(st, "--warning", "#febc2e"), "#febc2e");
  const danger = toMonacoHex(cssVar(st, "--danger", "#ff6b6b"), "#ff6b6b");
  const accentSoft = toMonacoHex(cssVar(st, "--accent-soft", selection), selection);

  const syn = (name: string, fb: string) => tokenHex(cssVar(st, name, fb), fb);
  const design = root.dataset.design || "";
  const isStudio = design === "studio" || design === "studio-light";
  const gitAdd = toMonacoHex(cssVar(st, "--git-gutter-add", cssVar(st, "--git-add", "#2ea043")), "#2ea043");
  const gitMod = toMonacoHex(cssVar(st, "--git-gutter-mod", cssVar(st, "--git-mod", "#0078d4")), "#0078d4");
  const gitDel = toMonacoHex(cssVar(st, "--git-gutter-del", cssVar(st, "--git-del", "#f85149")), "#f85149");
  const inlayFg = dark ? "#868d96" : "#6e7681";
  const inlayBg = dark ? "#ffffff0d" : "#0000000a";
  const escapeColor = syn("--syn-escape", dark ? "#d7ba7d" : "#a31515");
  const controlColor = syn("--syn-keyword", dark ? "#c586c0" : "#af00db");
  const storageColor = syn("--syn-atom", dark ? "#569cd6" : "#0000ff");
  const typeColor = syn("--syn-type", dark ? "#4ec9b0" : "#267f99");
  const fnColor = syn("--syn-function", dark ? "#dcdcaa" : "#795e26");
  const varColor = syn("--syn-variable", dark ? "#9cdcfe" : "#001080");
  const propColor = syn("--syn-property", dark ? "#9cdcfe" : "#001080");
  const constColor = syn("--syn-constant", dark ? "#4fc1ff" : "#0070c1");
  const strColor = syn("--syn-string", dark ? "#ce9178" : "#a31515");
  const numColor = syn("--syn-number", dark ? "#b5cea8" : "#098658");
  const tagColor = syn("--syn-tag", dark ? "#569cd6" : "#800000");
  const opColor = syn("--syn-operator", dark ? "#d4d4d4" : "#000000");
  const delimTag = dark ? "808080" : "6e7681";
  const activeLineNoFg = isStudio ? (dark ? "#cccccc" : "#1f2328") : accentText;

  const themeData = {
    base: (dark ? "vs-dark" : "vs") as "vs-dark" | "vs",
    inherit: true,
    semanticHighlighting: true,
    rules: [
      { token: "comment", foreground: syn("--syn-comment", dark ? "#6a9955" : "#008000"), fontStyle: "italic" },
      { token: "keyword.control", foreground: controlColor },
      { token: "storage", foreground: storageColor },
      { token: "keyword", foreground: controlColor },
      { token: "string", foreground: strColor },
      { token: "string.escape", foreground: escapeColor },
      { token: "regexp", foreground: syn("--syn-regexp", dark ? "#d16969" : "#811f3f") },
      { token: "number", foreground: numColor },
      { token: "constant.language", foreground: storageColor },
      { token: "constant", foreground: constColor },
      { token: "type", foreground: typeColor },
      { token: "type.identifier", foreground: typeColor },
      { token: "class", foreground: typeColor },
      { token: "namespace", foreground: syn("--syn-namespace", typeColor) },
      { token: "function", foreground: fnColor },
      { token: "method", foreground: fnColor },
      { token: "identifier", foreground: varColor },
      { token: "variable", foreground: varColor },
      { token: "variable.language", foreground: syn("--syn-self", storageColor) },
      { token: "variable.parameter", foreground: varColor },
      { token: "property", foreground: propColor },
      { token: "operator", foreground: opColor },
      { token: "delimiter.tag", foreground: delimTag },
      { token: "delimiter", foreground: syn("--syn-punct", dark ? "#cccccc" : "#3b3b3b") },
      { token: "tag", foreground: tagColor },
      { token: "attribute.name", foreground: syn("--syn-attr", dark ? "#9cdcfe" : "#e50000") },
      { token: "attribute.value", foreground: strColor },
      { token: "markup.heading", foreground: syn("--syn-heading", tagColor), fontStyle: "bold" },
      { token: "string.link", foreground: syn("--syn-link", dark ? "#3794ff" : "#005fb8"), fontStyle: "underline" },
      { token: "invalid", foreground: tokenHex(danger, "#f14c4c") },
      { token: "markup.inserted", foreground: tokenHex(success, "#73c991") },
      { token: "markup.deleted", foreground: tokenHex(danger, "#f14c4c") },
      { token: "markup.changed", foreground: tokenHex(warning, "#cca700") },
    ],
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      "editorLineNumber.foreground": gutterFg,
      "editorLineNumber.activeForeground": activeLineNoFg,
      "editorGutter.background": gutterBg,
      "editorGutter.addedBackground": gitAdd,
      "editorGutter.modifiedBackground": gitMod,
      "editorGutter.deletedBackground": gitDel,
      "editor.lineHighlightBackground": activeLine,
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": selection,
      "editor.inactiveSelectionBackground": selection,
      "editor.selectionHighlightBackground": match,
      "editor.findMatchHighlightBackground": match,
      "editorBracketMatch.background": bracket,
      "editorBracketMatch.border": "#00000000",
      "editorCursor.foreground": isStudio ? (dark ? "#aeafad" : "#000000") : accent,
      "editorInlayHint.foreground": inlayFg,
      "editorInlayHint.background": inlayBg,
      "editorInlayHint.typeForeground": inlayFg,
      "editorInlayHint.typeBackground": inlayBg,
      "editorInlayHint.parameterForeground": inlayFg,
      "editorInlayHint.parameterBackground": inlayBg,
      "editorCodeLens.foreground": dark ? "#858585" : "#6e7681",
      "editorIndentGuide.background1": dark ? "#2a2a2a" : "#d3d3d3",
      "editorIndentGuide.activeBackground1": dark ? "#505050" : "#939393",
      "editorWhitespace.foreground": dark ? "#3b3b3b" : "#c8c8c8",
      "scrollbarSlider.background": dark ? "#79797933" : "#64646433",
      "scrollbarSlider.hoverBackground": dark ? "#79797955" : "#64646455",
      "scrollbarSlider.activeBackground": dark ? "#79797977" : "#64646477",
      "editorOverviewRuler.border": "#00000000",
      "editorWidget.background": popover,
      "editorWidget.foreground": uiFg,
      "editorWidget.border": border,
      "editorSuggestWidget.background": popover,
      "editorSuggestWidget.foreground": uiFg,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.selectedBackground": isStudio ? (dark ? "#04395e" : "#d6ebff") : accentSoft,
      "editorSuggestWidget.highlightForeground": accentText,
      "editorHoverWidget.background": popover,
      "editorHoverWidget.foreground": uiFg,
      "editorHoverWidget.border": border,
      "input.background": inputBg,
      "input.foreground": uiFg,
      "input.border": border,
      "minimap.background": bg,
      "minimap.selectionHighlight": accentSoft,
    },
  };
  monaco.editor.defineTheme(ALEXEL_MONACO_THEME, themeData);
  monaco.editor.setTheme(ALEXEL_MONACO_THEME);
}
