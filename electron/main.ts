// Alexel Studio — main process Electron.
// Keamanan: contextIsolation + sandbox, tanpa nodeIntegration, CSP ketat, navigasi & popup diblok,
// semua command lewat satu pintu IPC dengan whitelist (lihat commands.ts).

import { stopIde } from "./ide";
import { resolveWebview } from "./exthost/webviews";
import { getRunningExtHostManager, setExtHostWindowLookup, stopExtHost } from "./exthost/manager";
import { runScheduledUpdate } from "./updater";
import { cleanTempBins } from "./runner";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, safeStorage, session, shell, type MenuItemConstructorOptions } from "electron";
import { setSafeStorage } from "./secrets";
import { destroyAll as destroyAllBrowsers, destroyWindowBrowsers } from "./browser";
import { stopAllJupyter, stopWindowJupyter } from "./jupyter";
import { remoteForwardCleanupAll } from "./remote";
import { stopAllBuiltInTests } from "./testRunner";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Prefer direct IPv4 over broken NAT64/DNS64 IPv6 routes (e.g. 64:ff9b:: resets on mobile/ISP hotspots).
dns.setDefaultResultOrder("ipv4first");
import { stopBuiltinMcpHttpServer } from "./agents/builtinMcp";
import { handleMcpOAuthUriCallback } from "./agents/mcpOAuth";
import { killAllDap, killWindowDap } from "./dap";
import { killAllLsp, killWindowLsp } from "./lsp";
import { buildCommands, stopAllLazySubsystems, stopWindowLazySubsystems } from "./commands";
import { pruneUndo } from "./fsOps";
import { extAsset } from "./extensions";
import { clearPreview, resolvePreview } from "./preview";
import { killAllPtys, ptyKillWindow } from "./pty";
import { migrateOldData } from "./store";
import { setAppPackaged, warmPath, type Ctx } from "./util";
import { unwatch, unwatchAll } from "./watcher";
import { setCodebaseUserData, stopCodebaseWorker, syncEmbeddingConfigFromCtx } from "./codebaseIndex";

const DEV_URL = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
const APP_ORIGIN = "app://alexel";
const RENDERER_DIR = path.join(__dirname, "..", "dist");

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  // Gambar https: untuk ikon katalog Open VSX (dialihkan ke openvsx.eclipsecontent.org) dan gambar README
  // ekstensi (GitHub, shields.io, …). Hanya gambar; skrip & koneksi tetap 'self'.
  "img-src 'self' data: blob: alexelpreview: alexelext: https:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-src alexelpreview: alexelweb:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

// Folder data terpisah (dipakai uji otomatis supaya tidak menyentuh data asli).
// Hook uji otomatis hanya untuk build pengembangan; aplikasi terpaket mengabaikannya.
const TEST = !app.isPackaged;
const SMOKE = TEST ? (process.env.ALEXEL_SMOKE ?? process.env.NOZEL_SMOKE) : undefined;
const USER_DATA_ENV = process.env.ALEXEL_USER_DATA ?? process.env.NOZEL_USER_DATA;
if (TEST && USER_DATA_ENV) app.setPath("userData", USER_DATA_ENV);
const CDP_PORT_ENV = process.env.ALEXEL_CDP_PORT ?? process.env.NOZEL_CDP_PORT;
if (TEST && CDP_PORT_ENV) {
  const rawCdpPort = CDP_PORT_ENV.trim();
  if (/^\d{2,5}$/.test(rawCdpPort)) {
    const portNum = Number(rawCdpPort);
    if (portNum >= 1024 && portNum <= 65535) {
      app.commandLine.appendSwitch("remote-debugging-port", String(portNum));
    }
  }
}

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, corsEnabled: true, stream: true } },
  { scheme: "alexelpreview", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: "alexelext", privileges: { standard: true, secure: true, corsEnabled: true } },
  { scheme: "alexelweb", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

interface WindowCtx {
  id: number;
  win: BrowserWindow;
  ctx: Ctx;
  allowClose: boolean;
  pendingOpen: string[];
  pendingUris: string[];
  menuSpec: MenuSpec[] | null;
}

const windows = new Map<number, WindowCtx>();
const byWindow = new WeakMap<BrowserWindow, WindowCtx>();
let nextWinId = 0;
let lastFocusedWinId: number | null = null;
let quitting = false;
const earlyOpen: string[] = [];
const earlyUris: string[] = [];

export type AlexelOAuthCallbackHandler = (url: URL, rawUrl: string) => boolean | void | Promise<boolean | void>;

const oauthCallbackHandlers = new Set<AlexelOAuthCallbackHandler>();

/**
 * Register a callback for `alexel://oauth/...` deep-links (e.g. `alexel://oauth/mcp-callback?code=...&state=...`).
 * Handlers may return `true` when they claimed the `state` (correlating `state -> { winId, serverId, scope }`),
 * or `false` to let another registered handler inspect it.
 */
export function registerOAuthCallbackHandler(fn: AlexelOAuthCallbackHandler): () => void {
  oauthCallbackHandlers.add(fn);
  return () => {
    oauthCallbackHandlers.delete(fn);
  };
}

export const onAlexelOAuthCallback = registerOAuthCallbackHandler;

export interface RouteAlexelUriResult {
  handled: boolean;
  target: "liveshare" | "oauth" | "extension" | "rejected";
  extId?: string;
  reason?: string;
}

export interface RouteAlexelUriDeps {
  emitLiveShare?: (rawUrl: string) => boolean;
  handleExtensionUri?: (extId: string, rawUrl: string) => Promise<{ handled: boolean; reason?: string }>;
  focusWindow?: () => void;
}

const VALID_EXT_URI_ID_RE = /^[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9._-]{0,120}$/i;
const ALEXEL_URI_RE = /^alexel:\/\//i;
const ALEXEL_OAUTH_URI_RE = /^alexel:\/\/oauth\b/i;

/**
 * Centralized `alexel://` OS deep-link router (macOS `open-url` & Win/Linux `second-instance`).
 * Reserves `liveshare` and `oauth` prefixes before routing `alexel://<extId>/<path>?<query>#<fragment>`
 * strictly to an active & trusted extension with a registered URI handler.
 */
export async function routeAlexelUri(rawUrl: string, deps?: RouteAlexelUriDeps): Promise<RouteAlexelUriResult> {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { handled: false, target: "rejected", reason: "empty-uri" };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { handled: false, target: "rejected", reason: "invalid-uri" };
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "alexel:") {
    return { handled: false, target: "rejected", reason: "unsupported-scheme" };
  }
  const authority = (parsed.host || "").trim().toLowerCase();
  if (!authority) {
    return { handled: false, target: "rejected", reason: "missing-authority" };
  }

  // 1. Reserved prefix: Live Share (`alexel://liveshare/...`)
  if (authority === "liveshare") {
    if (deps?.emitLiveShare) {
      deps.focusWindow?.();
      const ok = deps.emitLiveShare(parsed.toString());
      return ok ? { handled: true, target: "liveshare" } : { handled: false, target: "rejected", reason: "no-window" };
    }
    const target = targetWindow();
    if (!target) {
      earlyUris.push(parsed.toString());
      return { handled: false, target: "liveshare", reason: "queued-until-window" };
    }
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
    if (!target.win.webContents.isLoading()) {
      target.ctx.emit("liveshare-open-uri", { uri: parsed.toString() });
    } else {
      target.pendingUris.push(parsed.toString());
    }
    return { handled: true, target: "liveshare" };
  }

  // 2. Reserved prefix: OAuth (`alexel://oauth/mcp-callback?...`)
  if (authority === "oauth") {
    let anyHandled = false;
    for (const handler of [...oauthCallbackHandlers]) {
      try {
        const res = await handler(parsed, parsed.toString());
        if (res === true) {
          anyHandled = true;
          break;
        }
      } catch {
        /* continue to other handlers */
      }
    }
    if (anyHandled) {
      if (deps?.focusWindow) deps.focusWindow();
      else {
        const target = targetWindow();
        if (target && !target.win.isDestroyed()) {
          if (target.win.isMinimized()) target.win.restore();
          target.win.focus();
        }
      }
    }
    return anyHandled
      ? { handled: true, target: "oauth" }
      : { handled: false, target: "oauth", reason: "no-matching-oauth-handler" };
  }

  // 3. Extension URI handler (`alexel://<extId>/<path>?<query>#<fragment>`)
  if (!VALID_EXT_URI_ID_RE.test(authority)) {
    return { handled: false, target: "rejected", reason: "invalid-extension-id" };
  }

  if (deps?.handleExtensionUri) {
    const res = await deps.handleExtensionUri(authority, parsed.toString());
    if (res.handled) {
      deps.focusWindow?.();
      return { handled: true, target: "extension", extId: authority };
    }
    return { handled: false, target: "rejected", extId: authority, reason: res.reason ?? "extension-rejected" };
  }

  const target = targetWindow();
  if (!target) {
    return { handled: false, target: "rejected", extId: authority, reason: "no-window" };
  }
  const manager = getRunningExtHostManager(target.id);
  if (!manager) {
    return { handled: false, target: "rejected", extId: authority, reason: "host-not-running" };
  }
  const res = await manager.handleExternalUri(authority, parsed.toString());
  if (res.handled) {
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
    return { handled: true, target: "extension", extId: authority };
  }
  return { handled: false, target: "rejected", extId: authority, reason: res.reason ?? "extension-rejected" };
}

function registerAlexelProtocolClient(): void {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient("alexel", process.execPath, [path.resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient("alexel");
    }
  } catch {
    /* ignore in restricted dev/test environments */
  }
}

/**
 * Windows: semua path yang dikirim ke renderer memakai satu bentuk ("C:/Users/x/a.ts") supaya
 * perbandingan path di UI sederhana. Isi berkas & output perintah tidak pernah diubah.
 */
const CONTENT_KEYS = new Set(["content", "text", "line", "data", "diff", "stdout", "stderr", "message", "result", "body", "command", "before", "after", "error"]);
const CONTENT_CMDS = new Set(["read_file_text", "history_read", "ext_read_file", "git_head_content", "git_show_index", "git_diff_file", "git_commit_context", "git_show_commit", "git_blame", "read_file_head", "db_query", "db_browse", "db_history", "db_schema_text", "http_send", "jupyter_execute"]);
const RAW_EVENTS = new Set(["pty-data", "ide-request", "ide-cancel", "exthost-request", "exthost-event", "lsp-message", "dap-message"]);

function toUiPaths(v: unknown, key = ""): unknown {
  if (process.platform !== "win32" || CONTENT_KEYS.has(key)) return v;
  if (typeof v === "string") return /^([A-Za-z]:\\|\\\\)/.test(v) && !/[\r\n]/.test(v) ? v.replace(/\\/g, "/").replace(/^[a-z]:/, (d) => d.toUpperCase()) : v;
  if (Array.isArray(v)) return v.map((x) => toUiPaths(x));
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = toUiPaths(x, k);
    return out;
  }
  return v;
}

if (gotSingleInstanceLock) setTimeout(() => cleanTempBins(), 5000); // sisa biner Run sebelumnya

setSafeStorage(safeStorage);

const defaultCtx: Ctx = {
  userData: app.getPath("userData"),
  windowId: 0,
  emit: (event, payload) => {
    const target = targetWindow();
    if (target && !target.win.isDestroyed()) {
      target.ctx.emit(event, payload);
    }
  },
  // Path dari UI memakai "/" juga di Windows; API shell Windows butuh "\\".
  trash: (p) => shell.trashItem(path.normalize(p)),
  reveal: (p) => shell.showItemInFolder(path.normalize(p)),
};

function targetWindow(): WindowCtx | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) {
    const wc = byWindow.get(focused);
    if (wc && !wc.win.isDestroyed()) return wc;
  }
  if (lastFocusedWinId !== null) {
    const last = windows.get(lastFocusedWinId);
    if (last && !last.win.isDestroyed()) return last;
  }
  for (const w of windows.values()) {
    if (!w.win.isDestroyed()) return w;
  }
  return null;
}

setExtHostWindowLookup((winId) => windows.get(winId)?.win ?? null);

const commands = buildCommands(defaultCtx, {
  confirmClose: (w) => {
    const wc = byWindow.get(w);
    if (wc) wc.allowClose = true;
    w.close();
  },
  cancelClose: () => {
    quitting = false;
  },
  setMenu: (spec, w) => {
    const next = Array.isArray(spec) ? (spec as MenuSpec[]) : null;
    const wc = w ? byWindow.get(w) : null;
    if (wc) {
      wc.menuSpec = next;
      if (w!.isFocused() || windows.size <= 1) setAppMenu(next);
    } else {
      setAppMenu(next);
    }
  },
  newWindow: (initialPath) => {
    createWindow(initialPath ? { initialPath, noRestore: true } : { empty: true, noRestore: true });
  },
  ctxFor: (w) => (w ? byWindow.get(w)?.ctx ?? defaultCtx : defaultCtx),
});

// Mode uji otomatis saja: skrip uji boleh minta screenshot berkali-kali ke folder ALEXEL_SMOKE_SHOTS.
const SMOKE_SHOTS_ENV = process.env.ALEXEL_SMOKE_SHOTS ?? process.env.NOZEL_SMOKE_SHOTS;
if (SMOKE && SMOKE_SHOTS_ENV) {
  const dir = SMOKE_SHOTS_ENV;
  commands.smoke_shot = async (a, w) => {
    const name = String(a.name ?? "shot").replace(/[^\w.-]/g, "_");
    if (!w) return null;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.png`), (await w.webContents.capturePage()).toPNG());
    return name;
  };
  // Input asli (mouse/keyboard) seperti pengguna, bukan event DOM sintetis.
  commands.smoke_input = async (a, w) => {
    if (!w) return null;
    const wc = w.webContents;
    const mods = (a.modifiers as ("cmd" | "shift" | "alt" | "control")[] | undefined)?.map((m) => (m === "cmd" ? "meta" : m)) as Electron.InputEvent["modifiers"];
    if (a.type === "click") {
      const x = Number(a.x), y = Number(a.y);
      wc.sendInputEvent({ type: "mouseMove", x, y });
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    } else if (a.type === "drag") {
      const [x1, y1, x2, y2] = [Number(a.x), Number(a.y), Number(a.x2), Number(a.y2)];
      wc.sendInputEvent({ type: "mouseMove", x: x1, y: y1 });
      wc.sendInputEvent({ type: "mouseDown", x: x1, y: y1, button: "left", clickCount: 1 });
      for (let i = 1; i <= 12; i++) {
        await new Promise((r) => setTimeout(r, 25));
        wc.sendInputEvent({ type: "mouseMove", x: Math.round(x1 + ((x2 - x1) * i) / 12), y: Math.round(y1 + ((y2 - y1) * i) / 12), button: "left" } as Electron.MouseInputEvent);
      }
      await new Promise((r) => setTimeout(r, 120));
      wc.sendInputEvent({ type: "mouseUp", x: x2, y: y2, button: "left", clickCount: 1 });
    } else if (a.type === "key") {
      const keyCode = String(a.key);
      wc.sendInputEvent({ type: "keyDown", keyCode, modifiers: mods });
      if (keyCode.length === 1 && !mods?.some((m) => m === "meta" || m === "control")) wc.sendInputEvent({ type: "char", keyCode, modifiers: mods });
      wc.sendInputEvent({ type: "keyUp", keyCode, modifiers: mods });
    } else if (a.type === "text") {
      for (const ch of String(a.text)) {
        wc.sendInputEvent({ type: "keyDown", keyCode: ch });
        wc.sendInputEvent({ type: "char", keyCode: ch });
        wc.sendInputEvent({ type: "keyUp", keyCode: ch });
      }
    }
    return true;
  };
}

const APP_URL = new URL(APP_ORIGIN);
function isTrustedSender(url: string): boolean {
  try {
    const u = new URL(url);
    // Custom scheme `app://` is non-special in Node's WHATWG URL parser, so `u.origin` is `"null"`.
    if (u.protocol === APP_URL.protocol && u.host === APP_URL.host && u.port === APP_URL.port && !u.username && !u.password) {
      return true;
    }
    if (DEV_URL && !app.isPackaged) {
      const dev = new URL(DEV_URL);
      return u.origin !== "null" && u.origin === dev.origin;
    }
    return false;
  } catch {
    return false;
  }
}

ipcMain.handle("alexel:invoke", async (e, cmd: string, args: Record<string, unknown>) => {
  if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || !isTrustedSender(e.senderFrame.url)) {
    return { ok: false, error: "Pengirim tidak dipercaya." };
  }
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !byWindow.has(win)) return { ok: false, error: "Jendela tidak dikenal." };
  if (args != null && (typeof args !== "object" || Array.isArray(args))) {
    return { ok: false, error: "Argumen IPC tidak valid." };
  }
  // Hanya command milik objek itu sendiri: nama seperti "constructor"/"toString" tidak boleh lolos ke prototipe.
  const h = typeof cmd === "string" && Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!h) return { ok: false, error: `Command tidak dikenal: ${cmd}` };
  try {
    const value = await h(args ?? {}, win);
    return { ok: true, value: value === undefined ? null : CONTENT_CMDS.has(cmd) ? value : toUiPaths(value) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

function serveApp() {
  protocol.handle("app", async (req) => {
    let u: URL;
    let pathname: string;
    try {
      u = new URL(req.url);
      if (u.host !== APP_URL.host) return new Response("Forbidden", { status: 403 });
      pathname = decodeURIComponent(u.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (pathname.includes("\0")) return new Response("Bad request", { status: 400 });
    let file = path.normalize(path.join(RENDERER_DIR, pathname));
    if (file !== RENDERER_DIR && !file.startsWith(RENDERER_DIR + path.sep)) return new Response("Forbidden", { status: 403 });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (pathname === "/" || pathname === "/index.html" || !path.extname(pathname)) {
        file = path.join(RENDERER_DIR, "index.html");
      } else {
        return new Response("Not found", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
        });
      }
    }
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    if (file.endsWith(".html")) headers.set("Content-Security-Policy", CSP);
    return new Response(res.body, { status: res.status, headers });
  });
  // Ikon dari tema ikon ekstensi (gambar statis saja; dipakai lewat <img>, jadi SVG tidak bisa menjalankan skrip).
  protocol.handle("alexelext", (req) => {
    let u: URL;
    try {
      u = new URL(req.url);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (u.host !== "icons") return new Response("Forbidden", { status: 403 });
    let r: { status: number; body: Buffer | string; mime: string };
    try {
      r = extAsset(defaultCtx, u.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), {
      status: r.status,
      // CORS: ikon wadah ekstensi dipakai sebagai CSS mask-image (diambil dengan mode CORS).
      headers: {
        "Content-Type": r.mime,
        "Cache-Control": "max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        ...(r.mime === "image/svg+xml"
          ? { "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox" }
          : {}),
        "Access-Control-Allow-Origin": DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN,
      },
    });
  });
  // Webview ekstensi (iframe ber-sandbox); lihat exthost/webviews.ts.
  const parentOrigin = DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN;
  protocol.handle("alexelweb", async (req) => {
    const r = await resolveWebview(req.url, parentOrigin);
    if (process.env.ALEXEL_WEB_DEBUG ?? process.env.NOZEL_WEB_DEBUG) console.log("alexelweb", r.status, req.url.slice(0, 200).replace(/\/private\/tmp[^ ]*\/ext\//, "<ext>/"));
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), {
      status: r.status,
      headers: {
        "Content-Type": r.mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(r.csp
          ? {
              "Content-Security-Policy": `default-src 'self' alexelweb: https: data: blob: 'unsafe-inline' 'wasm-unsafe-eval'; script-src 'self' alexelweb: https: data: blob: 'unsafe-inline' 'wasm-unsafe-eval'${r.allowUnsafeEval ? " 'unsafe-eval'" : ""}; connect-src 'self' alexelweb: https: wss: data: blob: http://127.0.0.1:* http://localhost:* http://[::1]:* ws://127.0.0.1:* ws://localhost:* ws://[::1]:*; object-src 'none'; frame-ancestors 'self' ${parentOrigin}`,
            }
          : {}),
      },
    });
  });
  protocol.handle("alexelpreview", async (req) => {
    let u: URL;
    try {
      u = new URL(req.url);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    const m = /^w(\d+)$/.exec(u.host);
    const winId = m ? Number(m[1]) : 0;
    const r = await resolvePreview(u.pathname, winId, { pdfMode: u.searchParams.get("pdf") === "1" });
    const previewCsp =
      r.mime === "application/pdf"
        ? "default-src 'self' blob:; object-src 'self'"
        : "default-src 'self' data: blob: http://localhost:* http://127.0.0.1:* 'unsafe-inline'; object-src 'none'";
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), {
      status: r.status,
      headers: {
        "Content-Type": r.mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        // Iframe pratinjau ber-sandbox (origin "null"); script type=module & crossorigin butuh izin CORS.
        "Access-Control-Allow-Origin": "*",
        "Content-Security-Policy": previewCsp,
      },
    });
  });
}

/** Item menu dari renderer (src/app/menus.ts). id = perintah renderer; role = aksi bawaan Electron. */
interface MenuSpec {
  label?: string;
  id?: string;
  role?: string;
  accelerator?: string;
  enabled?: boolean;
  checked?: boolean;
  type?: "separator" | "checkbox";
  submenu?: MenuSpec[];
}

const ROLES = new Set(["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "togglefullscreen", "minimize", "zoom", "front", "about", "hide", "hideOthers", "unhide", "quit", "toggleDevTools", "close"]);

function toTemplate(items: MenuSpec[], depth = 0): MenuItemConstructorOptions[] {
  return items.slice(0, 80).map((it): MenuItemConstructorOptions => {
    if (it.type === "separator") return { type: "separator" };
    if (it.role && ROLES.has(it.role)) return { role: it.role as MenuItemConstructorOptions["role"], ...(it.label ? { label: String(it.label) } : {}) };
    const out: MenuItemConstructorOptions = { label: String(it.label ?? "") };
    if (Array.isArray(it.submenu) && depth < 2) out.submenu = toTemplate(it.submenu, depth + 1);
    else if (typeof it.id === "string") {
      const id = it.id;
      out.click = () => {
        const target = targetWindow();
        if (target) target.ctx.emit("menu-command", { id });
        else if (id === "newWindow") createWindow({ empty: true, noRestore: true });
        else if (id === "openFolderNewWindow" || id === "openFolder") void openFolderInNewWindow();
      };
      if (typeof it.accelerator === "string" && it.accelerator.length < 40) {
        out.accelerator = it.accelerator;
        // Shortcut hanya ditampilkan; tombolnya ditangani renderer supaya perilakunya sama di semua OS.
        out.registerAccelerator = false;
      }
      if (it.enabled === false) out.enabled = false;
      if (it.type === "checkbox") {
        out.type = "checkbox";
        out.checked = !!it.checked;
      }
    }
    return out;
  });
}

async function openFolderInNewWindow() {
  const r = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"], title: "Pilih folder project" });
  const p = r.canceled ? null : r.filePaths[0] ?? null;
  if (p) createWindow({ initialPath: p, noRestore: true });
}

/** macOS: menu aplikasi native dari definisi renderer. Windows/Linux memakai menu bar di dalam jendela. */
function setAppMenu(spec: MenuSpec[] | null) {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const fallback: MenuItemConstructorOptions[] = [
    { label: "Alexel Studio", submenu: [{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    {
      label: "Berkas",
      submenu: [
        { label: "Jendela baru", accelerator: "Cmd+Shift+N", click: () => createWindow({ empty: true, noRestore: true }) },
        { label: "Buka folder di jendela baru…", click: () => void openFolderInNewWindow() },
      ],
    },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "Jendela", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }] },
  ];
  const template = spec ? toTemplate(spec) : fallback;
  if (DEV_URL && spec) template.push({ label: "Developer", submenu: [{ role: "reload" }, { role: "toggleDevTools" }] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const safeIsDirOrWs = (p: string): boolean => {
  try {
    return fs.existsSync(p) && (fs.statSync(p).isDirectory() || /\.code-workspace$/i.test(p));
  } catch {
    return false;
  }
};

function buildMenu() {
  setAppMenu(null);
}

function createWindow(opts: { initialPath?: string; empty?: boolean; noRestore?: boolean } = {}): WindowCtx {
  quitting = false;
  const winId = ++nextWinId;
  const noRestore = opts.noRestore ?? (windows.size > 0 || !!opts.empty || !!opts.initialPath);
  const focused = BrowserWindow.getFocusedWindow();
  const baseBounds = focused && !focused.isDestroyed() ? focused.getBounds() : null;
  const w = new BrowserWindow({
    width: 1280,
    height: 800,
    ...(baseBounds ? { x: baseBounds.x + 28, y: baseBounds.y + 28 } : {}),
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Alexel Studio",
    backgroundColor: "#0e1016",
    // Semua OS memakai title bar Alexel Studio sendiri. macOS: lampu lalu lintas; Windows/Linux:
    // tombol jendela OS ditumpangkan (overlay) di kanan title bar, warnanya mengikuti desain.
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 16, y: 16 },
    ...(process.platform !== "darwin" ? { titleBarOverlay: { color: "#0b1220", symbolColor: "#d6e2f5", height: 44 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [`--alexel-win-id=${winId}`, ...(noRestore ? ["--alexel-no-restore=1"] : [])],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      // Penampil PDF bawaan Chromium untuk tab PDF (iframe ke alexelpreview://, hanya berkas .pdf).
      plugins: true,
    },
  });

  const wCtx: WindowCtx = {
    id: winId,
    win: w,
    allowClose: false,
    pendingOpen: [...(opts.initialPath ? [opts.initialPath] : []), ...earlyOpen.splice(0)],
    pendingUris: earlyUris.splice(0),
    menuSpec: null,
    ctx: {
      userData: app.getPath("userData"),
      windowId: winId,
      emit: (event, payload) => {
        if (!w.isDestroyed()) {
          w.webContents.send("alexel:event", event, RAW_EVENTS.has(event) ? payload : toUiPaths(payload));
        }
      },
      // Path dari UI memakai "/" juga di Windows; API shell Windows butuh "\\".
      trash: (p) => shell.trashItem(path.normalize(p)),
      reveal: (p) => shell.showItemInFolder(path.normalize(p)),
    },
  };
  windows.set(winId, wCtx);
  byWindow.set(w, wCtx);
  lastFocusedWinId = winId;

  const wc = w.webContents;
  // Renderer dimuat ulang (mis. ganti bahasa / Cmd+R) → bersihkan seluruh proses per-jendela agar LSP/ExtHost/Jupyter/MCP/Browser tidak bocor atau bentrok.
  wc.on("did-start-navigation", (d) => {
    if (d.isMainFrame && !d.isSameDocument) stopWindowProcesses(wCtx, false);
  });
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === "https:" || u.protocol === "http:") void shell.openExternal(url);
    } catch {
      /* URL tidak valid */
    }
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (!isTrustedSender(url)) {
      e.preventDefault();
      try {
        const u = new URL(url);
        if (u.protocol === "https:" || u.protocol === "http:") void shell.openExternal(url);
      } catch {
        /* URL tidak valid */
      }
    }
  });
  wc.on("will-redirect", (e, url) => {
    if (!isTrustedSender(url)) e.preventDefault();
  });
  wc.on("will-attach-webview", (e) => {
    e.preventDefault();
  });
  // Menu klik kanan bawaan untuk kolom teks, terminal, dan teks terseleksi. Editor & Explorer
  // memakai menu sendiri dari renderer (yang memanggil preventDefault, jadi event ini tidak muncul).
  wc.on("context-menu", (_e, p) => {
    const items: MenuItemConstructorOptions[] = [];
    if (p.isEditable) {
      items.push({ role: "undo", enabled: p.editFlags.canUndo }, { role: "redo", enabled: p.editFlags.canRedo }, { type: "separator" });
      items.push({ role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy }, { role: "paste", enabled: p.editFlags.canPaste }, { type: "separator" }, { role: "selectAll" });
    } else if (p.selectionText.trim()) {
      items.push({ role: "copy" });
    }
    if (p.linkURL && /^https?:/i.test(p.linkURL)) {
      if (items.length) items.push({ type: "separator" });
      items.push({ label: "Open Link in Browser", click: () => void shell.openExternal(p.linkURL) });
    }
    if (items.length && !w.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: w });
  });
  wc.on("render-process-gone", () => {
    wCtx.allowClose = true;
  });
  w.on("focus", () => {
    lastFocusedWinId = winId;
    if (wCtx.menuSpec) setAppMenu(wCtx.menuSpec);
  });
  w.once("ready-to-show", () => {
    if (!w.isDestroyed()) w.show();
  });
  w.on("close", (e) => {
    if (wCtx.allowClose || w.webContents.isLoading()) return;
    // Renderer yang memutuskan: tanya simpan berkas & hentikan proses dulu.
    e.preventDefault();
    wCtx.ctx.emit("window-close-requested", {});
  });
  w.on("closed", () => {
    windows.delete(winId);
    byWindow.delete(w);
    stopWindowProcesses(wCtx);
    if (lastFocusedWinId === winId) lastFocusedWinId = windows.keys().next().value ?? null;
    if (windows.size === 0) {
      if (process.platform === "darwin") setAppMenu(null);
      if (quitting || process.platform !== "darwin") app.quit();
    } else {
      const next = targetWindow();
      if (next?.menuSpec) setAppMenu(next.menuSpec);
    }
  });
  void pruneUndo(wCtx.ctx);
  wc.once("did-finish-load", () => {
    for (const p of wCtx.pendingOpen.splice(0)) wCtx.ctx.emit("open-path", { path: p });
    for (const u of wCtx.pendingUris.splice(0)) void routeAlexelUri(u);
  });

  if (DEV_URL) void w.loadURL(DEV_URL);
  else void w.loadURL(`${APP_ORIGIN}/index.html`);
  if (SMOKE) runSmoke(wCtx, SMOKE);
  return wCtx;
}

/** Uji otomatis (hanya bila env ALEXEL_SMOKE berisi path skrip): jalankan skrip di renderer,
 *  cetak hasilnya, simpan screenshot, lalu keluar. Tidak aktif dalam pemakaian normal. */
function runSmoke(wCtx: WindowCtx, scriptPath: string) {
  const w = wCtx.win;
  w.webContents.on("console-message", (e) => {
    const logsEnv = process.env.ALEXEL_SMOKE_LOGS ?? process.env.NOZEL_SMOKE_LOGS;
    if (e.level === "error" || e.level === "warning" || logsEnv === "all") process.stdout.write(`SMOKE_CONSOLE ${e.level} ${e.message.slice(0, 400)}\n`);
  });
  w.webContents.once("did-finish-load", async () => {
    try {
      const code = fs.readFileSync(scriptPath, "utf8");
      const result = await w.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
      process.stdout.write(`SMOKE_RESULT ${JSON.stringify(result)}\n`);
      const shots = process.env.ALEXEL_SMOKE_SHOT ?? process.env.NOZEL_SMOKE_SHOT;
      if (shots) fs.writeFileSync(shots, (await w.webContents.capturePage()).toPNG());
    } catch (e) {
      process.stdout.write(`SMOKE_ERROR ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    }
    wCtx.allowClose = true;
    app.exit(0);
  });
}

app.on("open-file", (e, p) => {
  e.preventDefault();
  const target = targetWindow();
  if (target && !target.win.webContents.isLoading()) {
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
    target.ctx.emit("open-path", { path: p });
  } else if (target) {
    target.pendingOpen.push(p);
  } else if (app.isReady()) {
    createWindow({ initialPath: p, noRestore: safeIsDirOrWs(p) });
  } else {
    earlyOpen.push(p);
  }
});

app.on("open-url", (e, url) => {
  e.preventDefault();
  if (ALEXEL_OAUTH_URI_RE.test(url)) {
    if (app.isReady()) {
      void routeAlexelUri(url);
    } else {
      earlyUris.push(url);
    }
    return;
  }
  if (app.isReady() && targetWindow()) {
    void routeAlexelUri(url);
  } else {
    earlyUris.push(url);
    if (app.isReady() && !targetWindow()) createWindow();
  }
});

app.on("second-instance", (_e, argv, workingDirectory) => {
  // Deep-link `alexel://...` pada Windows/Linux tiba lewat argumen proses kedua.
  const uriArg = argv.slice(1).find((a) => ALEXEL_URI_RE.test(a));
  if (uriArg) {
    void routeAlexelUri(uriArg);
    return;
  }
  // Path relatif (mis. `alexel .`) dihitung dari folder terminal pemanggil, bukan folder instance pertama.
  const newWin = argv.includes("--new-window") || argv.includes("-n");
  const p = argv.slice(1).filter((a) => !a.startsWith("-") && !ALEXEL_URI_RE.test(a)).map((a) => path.resolve(workingDirectory || process.cwd(), a)).find((a) => fs.existsSync(a));
  const target = newWin ? null : targetWindow();
  if (target) {
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
    if (p) {
      if (!target.win.webContents.isLoading()) target.ctx.emit("open-path", { path: p });
      else target.pendingOpen.push(p);
    }
  } else if (app.isReady()) {
    // macOS tanpa jendela, atau --new-window: buka jendela baru.
    createWindow({ initialPath: p, noRestore: newWin || (!!p && safeIsDirOrWs(p)) });
  }
});

app.on("quit", () => runScheduledUpdate());

app.on("before-quit", () => {
  quitting = true;
});

function stopWindowProcesses(wCtx: WindowCtx, closing = true) {
  ptyKillWindow(wCtx.id);
  killWindowLsp(wCtx.id);
  killWindowDap(wCtx.id);
  stopExtHost(wCtx.id, false, !closing);
  stopIde(wCtx.id);
  clearPreview(wCtx.id);
  destroyWindowBrowsers(wCtx.win);
  stopWindowJupyter(wCtx.id);
  stopWindowLazySubsystems(wCtx.id);
  void unwatch(wCtx.id);
  if (closing && windows.size === 0) stopAllProcesses();
}

function stopAllProcesses() {
  killAllPtys();
  void stopBuiltinMcpHttpServer().catch(() => {});
  killAllDap();
  killAllLsp();
  stopExtHost(undefined, true);
  stopIde();
  remoteForwardCleanupAll();
  stopAllLazySubsystems();
  stopAllJupyter();
  stopAllBuiltInTests();
  destroyAllBrowsers(); // WebContentsView tab browser tidak ikut hancur saat jendela ditutup
  stopCodebaseWorker(true);
  void unwatchAll();
}

app.on("will-quit", stopAllProcesses);

app.on("activate", () => {
  quitting = false;
  if (windows.size === 0) createWindow();
  else {
    const t = targetWindow();
    if (t) {
      if (t.win.isMinimized()) t.win.restore();
      t.win.focus();
    }
  }
});

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    setAppPackaged(app.isPackaged);
    setCodebaseUserData(defaultCtx.userData);
    void syncEmbeddingConfigFromCtx(defaultCtx).catch(() => {});
    warmPath();
    if (!(TEST && USER_DATA_ENV)) migrateOldData(defaultCtx, app.getPath("appData"));
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) =>
      cb(permission === "clipboard-sanitized-write" && isTrustedSender(wc?.getURL?.() || ""))
    );
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) =>
      permission === "clipboard-sanitized-write" && isTrustedSender(wc?.getURL?.() || origin || "")
    );
    serveApp();
    registerAlexelProtocolClient();
    registerOAuthCallbackHandler((_url, rawUrl) => handleMcpOAuthUriCallback(rawUrl));
    buildMenu();
    const cliUri = process.argv.slice(DEV_URL ? 2 : 1).find((a) => ALEXEL_URI_RE.test(a));
    if (cliUri) earlyUris.push(cliUri);
    const cliPath = process.argv.slice(DEV_URL ? 2 : 1).find((a) => !a.startsWith("-") && !ALEXEL_URI_RE.test(a) && fs.existsSync(a));
    const initialPath = cliPath ? path.resolve(cliPath) : earlyOpen.shift();
    const initialDirOrWs = !!initialPath && safeIsDirOrWs(initialPath);
    if (windows.size === 0) {
      const first = createWindow({ initialPath, noRestore: initialDirOrWs });
      for (const extra of earlyOpen.splice(0)) first.pendingOpen.push(extra);
      for (const u of earlyUris.splice(0)) first.pendingUris.push(u);
    }
  });
}
