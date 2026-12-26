// Webview dari ekstensi: HTML disimpan di main process dan disajikan lewat skema `alexelweb://` ke iframe
// ber-sandbox (origin terpisah dari aplikasi, tanpa allow-same-origin). Berkas lokal (asWebviewUri) hanya
// dilayani dari folder yang diizinkan panelnya (folder ekstensi, project, localResourceRoots).

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPathWithin, resolveRealPath } from "../util";

const SESSION_SECRET = process.env.ALEXEL_WEBVIEW_SECRET || process.env.NOZEL_WEBVIEW_SECRET || randomBytes(16).toString("hex");
export const webviewSessionSecret = () => SESSION_SECRET;
const MAX_WEBVIEW_BYTES = 64 * 1024 * 1024;

/**
 * Origin tiap ekstensi (dan jendela) berbeda (host `w<sha256-128bit>` atau `w<sha256-128bit>-<winId>`):
 * webview boleh memakai localStorage/IndexedDB miliknya sendiri tanpa bisa membaca ekstensi/jendela lain.
 */
export function ownerHost(owner: string | undefined, winId = 0): string {
  const h = createHash("sha256").update(`${SESSION_SECRET}:${owner ?? "anon"}`).digest("hex").slice(0, 32);
  const base = `w${h}`;
  return winId > 0 ? `${base}-${winId}` : base;
}

interface Panel {
  html: string;
  roots: string[];
  host: string;
  winId: number;
  isSidebarView?: boolean;
}
export interface WebviewThemeState {
  dark: boolean;
  vars: Record<string, string>;
}
const panels = new Map<string, Panel>();
const themesByWin = new Map<number, WebviewThemeState>();
let lastTheme: WebviewThemeState | null = null;
const keyOf = (winId: number, id: number) => `${winId}:${id}`;

export const setWebviewTheme = (winId: number, theme: WebviewThemeState) => {
  if (!theme || typeof theme !== "object") return;
  const clean: WebviewThemeState = {
    dark: Boolean(theme.dark),
    vars: theme.vars && typeof theme.vars === "object" ? { ...theme.vars } : {},
  };
  themesByWin.set(winId, clean);
  lastTheme = clean;
};

export const getWebviewTheme = (winId: number): WebviewThemeState | null => themesByWin.get(winId) ?? lastTheme;

export const webviewCreate = (id: number, roots: string[], owner?: string, winId = 0, isSidebarView = false) =>
  panels.set(keyOf(winId, id), { html: "", roots: roots.map((r) => path.resolve(r)), host: ownerHost(owner, winId), winId, isSidebarView });
export const webviewUpdateRoots = (id: number, roots: string[], winId = 0) => {
  const p = panels.get(keyOf(winId, id));
  if (p) p.roots = roots.map((r) => path.resolve(r));
};
export const webviewHtml = (id: number, html: string, winId = 0) => {
  const p = panels.get(keyOf(winId, id));
  if (p) p.html = html;
};
export const webviewDispose = (id: number, winId = 0) => panels.delete(keyOf(winId, id));
/** Host berhenti/dimulai ulang: semua panel milik jendela ini sudah mati. */
export const webviewClear = (winId = 0) => {
  for (const [k, p] of [...panels.entries()]) if (p.winId === winId) panels.delete(k);
};

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".wasm": "application/wasm", ".map": "application/json", ".txt": "text/plain", ".md": "text/markdown", ".ico": "image/x-icon", ".mp4": "video/mp4", ".webm": "video/webm" };

const stripHtmlComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

/** Ekstrak nonce dari directive tertentu (`script-src` atau `style-src`) pada meta Content-Security-Policy. */
function extractMetaDirectiveNonce(html: string, directive: "script-src" | "style-src"): string | undefined {
  const clean = stripHtmlComments(html);
  const metaRegex = /<meta\s+[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi;
  const dirRe = directive === "script-src" ? /\bscript-src(?:-elem)?\s+([^;]+)/i : /\bstyle-src(?:-elem)?\s+([^;]+)/i;
  for (const m of clean.matchAll(metaRegex)) {
    const tag = m[0];
    const content = (tag.match(/\bcontent="([^"]*)"/i) || tag.match(/\bcontent='([^']*)'/i) || tag.match(/\bcontent=([^\s>]+)/i) || [])[1] || tag;
    const dirMatch = content.match(dirRe);
    if (dirMatch) {
      const n = (dirMatch[1].match(/'nonce-([^']+)'/i) || dirMatch[1].match(/\bnonce-([A-Za-z0-9+/=_-]+)/i) || [])[1];
      if (n) return n;
    }
    const defaultSrcMatch = content.match(/\bdefault-src\s+([^;]+)/i);
    if (defaultSrcMatch) {
      const n = (defaultSrcMatch[1].match(/'nonce-([^']+)'/i) || defaultSrcMatch[1].match(/\bnonce-([A-Za-z0-9+/=_-]+)/i) || [])[1];
      if (n) return n;
    }
  }
  return undefined;
}

/** Ekstrak nonce dari meta Content-Security-Policy (prioritas directive script-src) atau tag script. */
export function extractNonce(html: string): string | undefined {
  const fromMeta = extractMetaDirectiveNonce(html, "script-src");
  if (fromMeta) return fromMeta;
  const clean = stripHtmlComments(html);
  const scriptMatch = clean.match(/<script\s+[^>]*\bnonce=["']([A-Za-z0-9+/=_-]+)["']/i);
  if (scriptMatch) return scriptMatch[1];
  const generalMatch = clean.match(/'nonce-([A-Za-z0-9+/=_-]+)'/i);
  if (generalMatch) return generalMatch[1];
  return undefined;
}

/**
 * Font ikon (codicon) di CSS ekstensi sering disematkan sebagai `data:` sementara meta CSP-nya hanya
 * mengizinkan `font-src ${cspSource}`; di VS Code ikon tetap tampil. Tambahkan `data:` ke font-src
 * (hanya font, bukan skrip) supaya ikon tidak hilang.
 */
export function allowDataFonts(html: string): string {
  return html.replace(/<!--[\s\S]*?-->|<meta\s+[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, (tag) => {
    if (tag.startsWith("<!--")) return tag;
    return tag.replace(/(\bfont-src\s+)([^;"']*)/i, (m, pre: string, list: string) => (/(^|\s)data:(\s|$)/.test(list) ? m : `${pre}${list.trim()} data: `));
  });
}

function patchCspDirectiveNonce(html: string, directive: "script-src" | "style-src", nonce: string): string {
  let patched = false;
  const dirRe = directive === "script-src" ? /(\bscript-src\s+)/i : /(\bstyle-src\s+)/i;
  return html.replace(/<!--[\s\S]*?-->|<meta\s+[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, (tag) => {
    if (patched || tag.startsWith("<!--")) return tag;
    if (dirRe.test(tag)) {
      patched = true;
      return tag.replace(dirRe, `$1'nonce-${nonce}' `);
    }
    if (/\bdefault-src\s+/i.test(tag)) {
      patched = true;
      return tag.replace(/(\bdefault-src\s+)/i, `$1'nonce-${nonce}' `);
    }
    patched = true;
    return tag.replace(/(content=["'])/i, `$1${directive} 'nonce-${nonce}'; `);
  });
}

function serializeThemeStyle(theme: WebviewThemeState | null | undefined, styleNonce?: string): string {
  if (!theme) return "";
  const decls: string[] = [`color-scheme:${theme.dark ? "dark" : "light"}`];
  for (const [k, v] of Object.entries(theme.vars)) {
    if (/^--vscode-[A-Za-z0-9.-]+$/.test(k) && typeof v === "string" && !/[;{}<>\\]/.test(v)) {
      decls.push(`${k}:${v}`);
    }
  }
  const safeNonce = styleNonce ? ` nonce="${styleNonce}"` : "";
  return `<style id="_alexelTheme"${safeNonce}>:root{${decls.join(";")}}</style>`;
}

/**
 * Siapkan HTML webview: pastikan script bootstrap acquireVsCodeApi dan CSS tema awal disisipkan
 * sebelum skrip halaman dan tidak diblokir meta CSP ketat (`script-src` maupun `style-src`).
 */
export function prepareWebviewHtml(
  id: number,
  html: string,
  parentOrigin?: string,
  theme?: WebviewThemeState | null,
  isSidebarView = false
): string {
  html = allowDataFonts(html);
  let scriptNonce = extractNonce(html);
  let styleNonce = extractMetaDirectiveNonce(html, "style-src") ?? scriptNonce;
  const metaRegex = /<meta\s+[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/i;
  const clean = stripHtmlComments(html);

  if (metaRegex.test(clean)) {
    const metaTag = clean.match(metaRegex)?.[0] || "";
    const content = (metaTag.match(/\bcontent="([^"]*)"/i) || metaTag.match(/\bcontent='([^']*)'/i) || [])[1] || metaTag;
    const scriptSrc = (content.match(/\bscript-src(?:-elem)?\s+([^;]+)/i) || [])[1] || (content.match(/\bdefault-src\s+([^;]+)/i) || [])[1] || "";
    if (!scriptNonce && !/'unsafe-inline'/i.test(scriptSrc)) {
      const gen = randomBytes(16).toString("base64url");
      scriptNonce = gen;
      html = patchCspDirectiveNonce(html, "script-src", gen);
    }
    const styleSrc = (content.match(/\bstyle-src(?:-elem)?\s+([^;]+)/i) || [])[1] || (content.match(/\bdefault-src\s+([^;]+)/i) || [])[1] || "";
    const hasStyleNonceInSrc = styleNonce ? new RegExp(`'nonce-${styleNonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`, "i").test(styleSrc) : false;
    if (!/'unsafe-inline'/i.test(styleSrc) && !hasStyleNonceInSrc) {
      const sGen = scriptNonce ?? randomBytes(16).toString("base64url");
      styleNonce = sGen;
      html = patchCspDirectiveNonce(html, "style-src", sGen);
    }
  }

  const boot =
    serializeThemeStyle(theme, styleNonce) +
    DEFAULT_STYLES(styleNonce, isSidebarView) +
    bootstrap(id, scriptNonce, parentOrigin, theme);
  let inserted = false;
  const withHead = html.replace(/<!--[\s\S]*?-->|<head(?:\s[^>]*)?>/gi, (m) => {
    if (inserted || m.startsWith("<!--")) return m;
    inserted = true;
    return m + boot;
  });
  if (inserted) return withHead;
  // Tanpa <head>: sisipkan setelah doctype/<html> supaya halaman tidak jatuh ke quirks mode.
  const m = /^\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<html(?:\s[^>]*)?>\s*)?/i.exec(html);
  const at = m ? m[0].length : 0;
  return html.slice(0, at) + boot + html.slice(at);
}

/**
 * Gaya dasar webview seperti yang disuntikkan VS Code (#_defaultStyles): warna teks, huruf, tautan,
 * kode, kutipan, scrollbar, serta latar belakang solid mengikuti tema (tidak transparan saat mount).
 */
export const DEFAULT_STYLES = (nonce?: string, isSidebarView = false) =>
  `<style id="_defaultStyles"${nonce ? ` nonce="${nonce}"` : ""}>html{scrollbar-color:var(--vscode-scrollbarSlider-background) var(--vscode-editor-background);background-color:var(--vscode-sideBar-background,var(--vscode-editor-background))}body{background-color:${isSidebarView ? "var(--vscode-sideBar-background,var(--vscode-editor-background))" : "var(--vscode-editor-background)"};color:var(--vscode-editor-foreground);font-family:var(--vscode-font-family);font-weight:var(--vscode-font-weight);font-size:var(--vscode-font-size);margin:0;padding:${isSidebarView ? "0" : "0 20px"}}img,video{max-width:100%;max-height:100%}a,a code{color:var(--vscode-textLink-foreground)}p>a{text-decoration:var(--text-link-decoration)}a:hover{color:var(--vscode-textLink-activeForeground)}a:focus,input:focus,select:focus,textarea:focus{outline:1px solid -webkit-focus-ring-color;outline-offset:-1px}code{font-family:var(--monaco-monospace-font);color:var(--vscode-textPreformat-foreground);background-color:var(--vscode-textPreformat-background);padding:1px 3px;border-radius:4px}pre code{padding:0}blockquote{background:var(--vscode-textBlockQuote-background);border-color:var(--vscode-textBlockQuote-border)}kbd{background-color:var(--vscode-keybindingLabel-background);color:var(--vscode-keybindingLabel-foreground);border-style:solid;border-width:1px;border-radius:3px;border-color:var(--vscode-keybindingLabel-border);border-bottom-color:var(--vscode-keybindingLabel-bottomBorder);box-shadow:inset 0 -1px 0 var(--vscode-widget-shadow);vertical-align:middle;padding:1px 3px}::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-corner{background-color:var(--vscode-editor-background)}::-webkit-scrollbar-thumb{background-color:var(--vscode-scrollbarSlider-background)}::-webkit-scrollbar-thumb:hover{background-color:var(--vscode-scrollbarSlider-hoverBackground)}::-webkit-scrollbar-thumb:active{background-color:var(--vscode-scrollbarSlider-activeBackground)}::highlight(find-highlight){background-color:var(--vscode-editor-findMatchHighlightBackground)}::highlight(current-find-highlight){background-color:var(--vscode-editor-findMatchBackground)}</style>`;

/** Skrip awal: API acquireVsCodeApi + penerapan tema dari aplikasi (variabel --vscode-*). */
export const bootstrap = (id: number, nonce?: string, parentOrigin?: string, initialTheme?: WebviewThemeState | null) => {
  const safeParent = JSON.stringify(parentOrigin && parentOrigin !== "null" ? parentOrigin : "");
  const initDark = initialTheme ? (initialTheme.dark ? "true" : "false") : "null";
  return `<script${nonce ? ` nonce="${nonce}"` : ""}>(function(){var id=${id};var state;var injected=${safeParent};var targetOrigin=(function(){if(injected)return injected;try{if(!document.referrer)return "*";var o=new URL(document.referrer).origin;return o&&o!=="null"?o:"*"}catch(e){return "*"}})();var applyKind=function(dark){var kind=dark?"vscode-dark":"vscode-light";var r=document.documentElement;r.style.colorScheme=dark?"dark":"light";var apply=function(el){if(!el)return;el.classList.remove("vscode-dark","vscode-light");el.classList.add(kind);if(el===document.body){el.setAttribute("data-vscode-theme-kind",kind);el.setAttribute("data-vscode-theme-name",dark?"Dark Modern":"Light Modern");el.setAttribute("data-vscode-theme-id",dark?"Default Dark Modern":"Default Light Modern")}};apply(r);if(document.body)apply(document.body);else document.addEventListener("DOMContentLoaded",function(){apply(document.body)})};if(${initDark}!==null)applyKind(${initDark});var api={postMessage:function(m){parent.postMessage({__alexelWebview:id,type:"msg",message:m},targetOrigin)},getState:function(){return state},setState:function(s){state=s;parent.postMessage({__alexelWebview:id,type:"state",state:s},targetOrigin);return s}};window.acquireVsCodeApi=function(){return api};var send=function(l,a){try{parent.postMessage({__alexelWebview:id,type:"log",level:l,text:Array.prototype.map.call(a,function(x){try{return x instanceof Error?(x.stack||x.message):typeof x==="string"?x:JSON.stringify(x)}catch(e){return String(x)}}).join(" ")},targetOrigin)}catch(e){}};["error","warn"].forEach(function(l){var o=console[l];console[l]=function(){send(l,arguments);return o.apply(console,arguments)}});window.addEventListener("error",function(e){send("error",[e.message+" ("+(e.filename||"")+":"+e.lineno+")"])});window.addEventListener("unhandledrejection",function(e){send("error",["unhandledrejection: ",e.reason])});var seen={};var scan=function(){var found=[];var add=function(t){var re=/--vscode-[A-Za-z0-9.-]+/g,m;while((m=re.exec(t))){if(!seen[m[0]]){seen[m[0]]=1;found.push(m[0])}}};var readSheets=function(sheets){try{for(var i=0;i<sheets.length;i++){var sh=sheets[i];try{for(var j=0;j<sh.cssRules.length;j++)add(sh.cssRules[j].cssText)}catch(x){}}}catch(x){}};readSheets(document.styleSheets);if(document.adoptedStyleSheets)readSheets(document.adoptedStyleSheets);document.querySelectorAll("[style]").forEach(function(el){add(el.getAttribute("style")||"")});if(found.length)parent.postMessage({__alexelWebview:id,type:"vars",names:found},targetOrigin)};var scanSoon=function(){clearTimeout(scan.t);scan.t=setTimeout(scan,300)};window.addEventListener("load",function(){scan();try{new MutationObserver(function(ms){for(var k=0;k<ms.length;k++){var n=ms[k].addedNodes;for(var q=0;q<n.length;q++){var nn=n[q];if(nn.nodeName==="STYLE"||nn.nodeName==="LINK"){scanSoon();return}}}}).observe(document.head||document.documentElement,{childList:true,subtree:true})}catch(x){}});window.addEventListener("message",function(e){if(e.source!==window.parent)return;if(targetOrigin!=="*"&&e.origin&&e.origin!=="null"&&e.origin!==targetOrigin)return;var d=e.data;if(d&&d.__alexelPost){e.stopImmediatePropagation();window.dispatchEvent(new MessageEvent("message",{data:d.message,origin:location.origin,source:window}));return}if(d&&d.__alexelState){state=d.state;e.stopImmediatePropagation();return}if(d&&d.__alexelTheme){var r=document.documentElement;for(var k in d.vars)r.style.setProperty(k,d.vars[k]);applyKind(d.dark);e.stopImmediatePropagation()}},true)})();</script>`;
};

export interface WebResponse {
  status: number;
  body: string | Buffer;
  mime: string;
  csp?: boolean;
}

/** Selesaikan URL `alexelweb://w.../v/<id>/…` (dokumen) atau `alexelweb://w.../r/<id>/<path ter-encode>` (sumber daya). */
export async function resolveWebview(url: string, parentOrigin?: string): Promise<WebResponse> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { status: 400, body: "Bad request", mime: "text/plain" };
  }
  const hostWin = /-(\d+)$/.exec(u.host);
  const winId = hostWin ? Number(hostWin[1]) : 0;
  // alexelweb://w<hash>/v/<id>/index.html (dokumen) atau /r/<id>/<path> (sumber daya)
  const [kind, idStr, ...rest] = u.pathname.split("/").filter(Boolean);
  const id = Number(idStr);
  const panel = Number.isFinite(id) ? panels.get(keyOf(winId, id)) : undefined;
  if (!panel || u.host !== panel.host) return { status: 404, body: "Not found", mime: "text/plain" };
  const parts = [idStr, ...rest];
  if (kind === "v") {
    // Skrip awal harus jalan sebelum skrip halaman: taruh paling atas dokumen.
    const html = panel.html || "<!doctype html><html><body></body></html>";
    const injected = prepareWebviewHtml(id, html, parentOrigin, getWebviewTheme(winId), Boolean(panel.isSidebarView));
    return { status: 200, body: injected, mime: "text/html; charset=utf-8", csp: true };
  }
  if (kind === "r") {
    let rel: string;
    try {
      rel = decodeURIComponent(parts.slice(1).join("/"));
    } catch {
      return { status: 400, body: "Bad request", mime: "text/plain" };
    }
    if (rel.includes("\0")) return { status: 400, body: "Bad request", mime: "text/plain" };
    // Reject Windows UNC paths (//host/share or \\host\share) before touching fs.realpath to prevent outbound SMB/NTLM leaks.
    if (/^(?:\/\/|\\\\)/.test(rel)) return { status: 403, body: "Forbidden", mime: "text/plain" };
    if (!panel.roots.length) return { status: 403, body: "Forbidden", mime: "text/plain" };
    // Bentuk yang dikenali: "/abs/path" (encode utuh), "abs/path" (posix tanpa "/" awal), "C:/path" (Windows).
    const file = path.resolve(/^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("/") ? rel : "/" + rel);
    // Dicek pada path asli (realpath) di kedua sisi: symlink di dalam root yang menunjuk ke luar root
    // ditolak, sedangkan symlink yang tetap di dalam root (mis. node_modules pnpm → .pnpm) dan root yang
    // dirinya sendiri symlink (folder ekstensi tertaut) tetap dilayani.
    let real: string;
    try {
      real = await fs.promises.realpath(file);
    } catch {
      const approx = resolveRealPath(file);
      return panel.roots.some((r) => isPathWithin(approx, resolveRealPath(r), true)) ? { status: 404, body: "Not found", mime: "text/plain" } : { status: 403, body: "Forbidden", mime: "text/plain" };
    }
    if (!panel.roots.some((r) => isPathWithin(real, resolveRealPath(r), true))) return { status: 403, body: "Forbidden", mime: "text/plain" };
    try {
      const st = await fs.promises.stat(real);
      if (!st.isFile()) return { status: 404, body: "Not found", mime: "text/plain" };
      if (st.size > MAX_WEBVIEW_BYTES) return { status: 413, body: "Payload too large", mime: "text/plain" };
      return { status: 200, body: await fs.promises.readFile(real), mime: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
    } catch {
      return { status: 404, body: "Not found", mime: "text/plain" };
    }
  }
  return { status: 404, body: "Not found", mime: "text/plain" };
}
