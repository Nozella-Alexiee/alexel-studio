// Tab Browser terpadu: WebContentsView di dalam jendela utama, ditempel ke area tab (bounds dari
// renderer). Sesi terpisah `persist:browser` (cookie/login tidak bercampur dengan aplikasi), tanpa
// preload/Node, sandbox aktif, izin perangkat ditolak, dan pop-up dibuka sebagai tab baru.

import { BrowserWindow, dialog, ipcMain, session, WebContentsView, type Session } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isAppPackaged, type Ctx } from "./util";

export interface BrowserConsoleEntry {
  level: string;
  message: string;
  line?: number;
  sourceId?: string;
  ts: number;
}

export interface BrowserNetworkEntry {
  url: string;
  status?: number;
  error?: string;
  method?: string;
  ts: number;
}

export interface BrowserInspectedElement {
  selector: string;
  tag: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
}

export interface BrowserTelemetry {
  url: string;
  title: string;
  console: BrowserConsoleEntry[];
  network: BrowserNetworkEntry[];
  inspected: BrowserInspectedElement | null;
}

const MAX_TELEMETRY = 50;

function pushRing<T>(arr: T[], item: T, max = MAX_TELEMETRY) {
  arr.push(item);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

interface Entry {
  view: WebContentsView;
  win: BrowserWindow;
  visible: boolean;
  tag?: string;
  ctx?: Ctx;
  /** Dialog alert/confirm yang sedang terbuka untuk tab ini; ditutup (= dibatalkan) saat tab ditutup. */
  dialogs: Set<AbortController>;
  dialogsSuppressed?: boolean;
  dialogTimestamps?: number[];
  console?: BrowserConsoleEntry[];
  network?: BrowserNetworkEntry[];
  inspected?: BrowserInspectedElement | null;
  inspectMode?: boolean;
  inspectToken?: string | null;
  lastActiveAt?: number;
}

const views = new Map<number, Entry>();

interface DialogEvent {
  sender: { id: number; getURL(): string };
  returnValue: unknown;
}

const DIALOG_FLOOD_WINDOW_MS = 3_000;
const DIALOG_FLOOD_MAX = 4;

function abortDialogs(e: Entry) {
  for (const ac of e.dialogs) ac.abort();
  e.dialogs.clear();
}

// alert/confirm/prompt dari halaman (lihat browserPreload.ts) → dialog native yang memblokir halaman
// itu saja, seperti di browser biasa. prompt() tidak punya padanan native: dianggap dibatalkan.
// Halaman memanggil ipcRenderer.sendSync, jadi proses halaman itu menunggu sampai `returnValue` diisi;
// main TIDAK menunggu: dialognya asinkron (showMessageBox) dan `returnValue` diisi saat dialog ditutup.
// Selama dialog terbuka, pty, agen, dan IPC lain tetap berjalan.
export async function answerDialog(e: DialogEvent, kind: string, message: string): Promise<void> {
  const reply = (v: unknown) => {
    try {
      e.returnValue = v;
    } catch {
      /* halaman sudah ditutup */
    }
  };
  const owner = [...views.values()].find((x) => !x.view.webContents.isDestroyed() && x.view.webContents.id === e.sender.id);
  if (!owner) return reply(null);
  let host = "";
  try {
    const frameUrl = (e as unknown as { senderFrame?: { url?: string } }).senderFrame?.url || e.sender.getURL();
    host = new URL(frameUrl).host;
  } catch {
    /* about:blank */
  }
  // Uji otomatis (hanya di mode dev/test, tidak di app terpaket): tanpa dialog, confirm dianggap OK.
  if ((process.env.ALEXEL_SMOKE ?? process.env.NOZEL_SMOKE) && !isAppPackaged()) {
    console.log(`SMOKE_DIALOG ${kind}: ${message}`);
    return reply(kind === "confirm" ? true : null);
  }
  if (!owner.visible || owner.dialogs.size >= 3) return reply(null);
  if (owner.dialogsSuppressed) return reply(kind === "confirm" ? false : null);
  const now = Date.now();
  owner.dialogTimestamps = (owner.dialogTimestamps ?? []).filter((t) => now - t < DIALOG_FLOOD_WINDOW_MS);
  if (owner.dialogTimestamps.length >= DIALOG_FLOOD_MAX) {
    owner.dialogsSuppressed = true;
    return reply(kind === "confirm" ? false : null);
  }
  owner.dialogTimestamps.push(now);
  const showSuppressOpt = owner.dialogTimestamps.length >= 2;
  const text = String(message ?? "").slice(0, 4000);
  const ac = new AbortController();
  owner.dialogs.add(ac);
  const opts = {
    title: host || "Browser",
    message: host ? `${host}` : "Browser",
    detail: text,
    signal: ac.signal,
    ...(showSuppressOpt ? { checkboxLabel: "Cegah halaman ini menampilkan dialog tambahan", checkboxChecked: false } : {}),
  };
  try {
    if (kind === "confirm") {
      const r = await dialog.showMessageBox(owner.win, { ...opts, type: "question", buttons: ["OK", "Batal"], defaultId: 0, cancelId: 1 });
      if (r?.checkboxChecked) owner.dialogsSuppressed = true;
      reply(!ac.signal.aborted && r.response === 0);
    } else {
      const r = await dialog.showMessageBox(owner.win, { ...opts, type: "info", buttons: ["OK"], ...(kind === "alert" ? {} : { detail: `${text}\n\n(prompt() tidak didukung di tab browser; dianggap dibatalkan.)` }) });
      if (r?.checkboxChecked) owner.dialogsSuppressed = true;
      reply(null);
    }
  } catch {
    reply(kind === "confirm" ? false : null);
  } finally {
    owner.dialogs.delete(ac);
  }
}

function sanitizeInspected(raw: unknown): BrowserInspectedElement | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const selector = typeof r.selector === "string" ? r.selector.slice(0, 300) : "";
  const tag = typeof r.tag === "string" ? r.tag.slice(0, 64) : "";
  if (!selector || !tag) return null;
  const text = typeof r.text === "string" ? r.text.slice(0, 300) : "";
  const rectRaw = (r.rect && typeof r.rect === "object" ? r.rect : {}) as Record<string, unknown>;
  const rect = {
    x: Number(rectRaw.x) || 0,
    y: Number(rectRaw.y) || 0,
    width: Number(rectRaw.width) || 0,
    height: Number(rectRaw.height) || 0,
  };
  const styles: Record<string, string> = {};
  if (r.styles && typeof r.styles === "object") {
    for (const [k, v] of Object.entries(r.styles as Record<string, unknown>).slice(0, 24)) {
      if (typeof v === "string" && v.trim()) styles[k.slice(0, 40)] = v.slice(0, 120);
    }
  }
  return { selector, tag, text, rect, styles };
}

export function handleInspectedMessage(senderId: number, token: string, payload: unknown): boolean {
  for (const [id, owner] of views.entries()) {
    if (owner.view.webContents.isDestroyed() || owner.view.webContents.id !== senderId) continue;
    if (!owner.inspectToken || owner.inspectToken !== token) return false;
    owner.inspectMode = false;
    owner.inspectToken = null;
    const inspected = sanitizeInspected(payload);
    if (inspected) owner.inspected = inspected;
    owner.ctx?.emit("browser-event", {
      id,
      tag: owner.tag,
      type: "inspected",
      inspected,
      enabled: false,
    });
    return true;
  }
  return false;
}

let dialogsWired = false;
function wireDialogs() {
  if (dialogsWired) return;
  dialogsWired = true;
  ipcMain.on("alexel-browser:dialog", (e, kind: string, message: string) => void answerDialog(e, kind, message));
  ipcMain.on("alexel-browser:inspected", (e, token: string, payload: unknown) => {
    handleInspectedMessage(e.sender.id, String(token ?? ""), payload);
  });
}
let seq = 0;
let configured: Session | null = null;

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function findByWebContentsId(wcId: number | undefined): [number, Entry] | null {
  if (wcId == null) return null;
  for (const [id, e] of views.entries()) {
    if (!e.view.webContents.isDestroyed() && e.view.webContents.id === wcId) return [id, e];
  }
  return null;
}

function stripTelemetryQuery(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (!u.search) return rawUrl;
    u.search = "";
    return u.toString();
  } catch {
    return rawUrl.replace(/\?.*$/, "");
  }
}

export function recordNetworkFailure(id: number, entryItem: BrowserNetworkEntry) {
  const e = views.get(id);
  if (!e) return;
  const cleanItem = { ...entryItem, url: stripTelemetryQuery(entryItem.url) };
  e.network ??= [];
  pushRing(e.network, cleanItem);
  e.ctx?.emit("browser-event", {
    id,
    tag: e.tag,
    type: "network-error",
    url: cleanItem.url,
    status: cleanItem.status,
    error: cleanItem.error,
    method: cleanItem.method,
    errorCount: (e.console?.length ?? 0) + e.network.length,
  });
}

export function recordConsoleEntry(id: number, entryItem: BrowserConsoleEntry) {
  const e = views.get(id);
  if (!e) return;
  e.console ??= [];
  pushRing(e.console, entryItem);
  e.ctx?.emit("browser-event", {
    id,
    tag: e.tag,
    type: "console",
    level: entryItem.level,
    message: entryItem.message,
    source: entryItem.sourceId,
    line: entryItem.line,
    errorCount: e.console.length + (e.network?.length ?? 0),
  });
}

function browserSession(): Session {
  const s = session.fromPartition("persist:browser");
  if (configured === s) return s;
  configured = s;
  // Kamera, mikrofon, lokasi, notifikasi, dsb. ditolak: halaman uji tidak butuh akses perangkat.
  s.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "clipboard-sanitized-write" || permission === "fullscreen"));
  s.setPermissionCheckHandler((_wc, permission) => permission === "clipboard-sanitized-write" || permission === "fullscreen");
  s.on?.("will-download", (event, item) => {
    event.preventDefault();
    try {
      item.cancel();
    } catch {
      /* already cancelled */
    }
  });
  s.webRequest?.onCompleted({ urls: ["http://*/*", "https://*/*"] }, (details) => {
    if (details.statusCode < 400) return;
    const hit = findByWebContentsId(details.webContentsId);
    if (!hit) return;
    recordNetworkFailure(hit[0], {
      url: details.url,
      status: details.statusCode,
      method: details.method,
      ts: Date.now(),
    });
  });
  return s;
}

export function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return "about:blank";
  if (/^about:blank$/i.test(s)) return "about:blank";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(s)) return `${/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(s) ? "http" : "https"}://${s}`;
  if (/^:\d+/.test(s)) return `http://localhost${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
}

const allowed = (url: string) => /^(https?:|about:blank)/i.test(url);

/** `tag` = id tab di renderer; ikut di setiap event supaya event awal tidak hilang sebelum id view diketahui. */
export function createBrowser(ctx: Ctx, win: BrowserWindow, url: string, tag: string): number {
  const id = ++seq;
  wireDialogs();
  const view = new WebContentsView({ webPreferences: { session: browserSession(), preload: path.join(__dirname, "browserPreload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false } });
  view.setBackgroundColor("#ffffff");
  view.setVisible(false);
  win.contentView.addChildView(view);
  views.set(id, {
    view,
    win,
    visible: false,
    tag,
    ctx,
    dialogs: new Set(),
    console: [],
    network: [],
    inspected: null,
    inspectMode: false,
    inspectToken: null,
    lastActiveAt: Date.now(),
  });
  const wc = view.webContents;
  const state = (type: string, extra: Record<string, unknown> = {}) =>
    ctx.emit("browser-event", { id, tag, type, url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), ...extra });
  wc.on("did-start-loading", () => state("loading"));
  wc.on("did-stop-loading", () => state("loaded"));
  wc.on("did-navigate", () => {
    const e = views.get(id);
    if (e) {
      abortDialogs(e);
      e.dialogsSuppressed = false;
      e.dialogTimestamps = [];
      e.inspectMode = false;
      e.inspectToken = null;
    }
    state("nav");
  });
  wc.on("did-navigate-in-page", () => state("nav"));
  wc.on("page-title-updated", () => state("title"));
  wc.on("page-favicon-updated", (_e, icons) => state("favicon", { favicon: icons[0] ?? null }));
  wc.on("did-fail-load", (_e, code, desc, failedUrl, isMain) => {
    if (code === -3) return;
    recordNetworkFailure(id, { url: failedUrl, error: `${desc} (${code})`, ts: Date.now() });
    if (isMain) state("error", { error: `${desc} (${code})`, failedUrl });
  });
  wc.on("console-message", (e) => {
    const ev = e as unknown as { level?: string; message?: string; sourceId?: string; lineNumber?: number };
    const lvl = ev.level ?? "";
    if (lvl === "error" || lvl === "warning") {
      recordConsoleEntry(id, {
        level: lvl === "warning" ? "warn" : lvl,
        message: String(ev.message ?? "").slice(0, 2000),
        sourceId: ev.sourceId,
        line: ev.lineNumber,
        ts: Date.now(),
      });
    }
  });
  wc.on("will-navigate", (e, u) => {
    if (!allowed(u)) e.preventDefault();
  });
  wc.on("will-frame-navigate", (e) => {
    if (!allowed(e.url)) e.preventDefault();
  });
  wc.on("will-redirect", (e, u) => {
    if (!allowed(u)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url: u }) => {
    if (allowed(u)) ctx.emit("browser-event", { id, tag, type: "open", url: u });
    return { action: "deny" };
  });
  wc.on("render-process-gone", (_e, d) => {
    const e = views.get(id);
    if (e) abortDialogs(e);
    state("error", { error: `Proses halaman berhenti (${d.reason}).` });
  });
  void wc.loadURL(normalizeUrl(url)).catch(() => {});
  return id;
}

function entry(id: number, winId?: number): Entry {
  const e = views.get(id);
  if (!e || e.view.webContents.isDestroyed()) throw new Error("Tab browser sudah ditutup.");
  if (winId && winId > 0 && e.ctx?.windowId && e.ctx.windowId !== winId) {
    throw new Error("Akses tab browser lintas jendela ditolak.");
  }
  return e;
}

function ownsEntry(e: Entry, winId?: number): boolean {
  return !(winId && winId > 0 && e.ctx?.windowId && e.ctx.windowId !== winId);
}

function resolveEntry(id?: string | number | null, winId?: number): { id: number; entry: Entry } | null {
  const raw = id == null ? "" : String(id).trim();
  if (raw && raw !== "active") {
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      const e = views.get(n);
      if (e && !e.view.webContents.isDestroyed() && ownsEntry(e, winId)) return { id: n, entry: e };
    }
    for (const [k, e] of views.entries()) {
      if (!e.view.webContents.isDestroyed() && e.tag === raw && ownsEntry(e, winId)) return { id: k, entry: e };
    }
    return null;
  }
  let bestVisible: { id: number; entry: Entry } | null = null;
  let bestAny: { id: number; entry: Entry } | null = null;
  for (const [k, e] of views.entries()) {
    if (e.view.webContents.isDestroyed() || !ownsEntry(e, winId)) continue;
    if (e.visible && (!bestVisible || (e.lastActiveAt ?? 0) >= (bestVisible.entry.lastActiveAt ?? 0))) {
      bestVisible = { id: k, entry: e };
    }
    if (!bestAny || (e.lastActiveAt ?? 0) >= (bestAny.entry.lastActiveAt ?? 0)) {
      bestAny = { id: k, entry: e };
    }
  }
  return bestVisible ?? bestAny;
}

/** Bounds dalam piksel CSS renderer; dikali zoom jendela supaya pas saat aplikasi di-zoom. */
export function setBounds(id: number, b: { x: number; y: number; width: number; height: number; visible: boolean }, winId?: number) {
  const e = views.get(id);
  if (!e || e.view.webContents.isDestroyed() || e.win.isDestroyed?.()) return;
  if (winId && winId > 0 && e.ctx?.windowId && e.ctx.windowId !== winId) return;
  const z = e.win.webContents.getZoomFactor();
  const r = { x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.max(0, Math.round(b.width * z)), height: Math.max(0, Math.round(b.height * z)) };
  e.view.setBounds(r);
  const vis = b.visible && r.width > 1 && r.height > 1;
  if (vis) e.lastActiveAt = Date.now();
  if (vis !== e.visible) {
    e.visible = vis;
    e.view.setVisible(vis);
    if (!vis) abortDialogs(e);
  }
}

export function navigate(id: number, url: string, winId?: number) {
  const u = normalizeUrl(url);
  if (!allowed(u)) throw new Error("Hanya alamat http(s).");
  const e = entry(id, winId);
  e.lastActiveAt = Date.now();
  void e.view.webContents.loadURL(u).catch(() => {});
  return u;
}

export function control(id: number, action: "back" | "forward" | "reload" | "hardReload" | "stop" | "devtools" | "zoomIn" | "zoomOut" | "zoomReset", winId?: number) {
  const wc = entry(id, winId).view.webContents;
  if (action === "back") wc.navigationHistory.goBack();
  else if (action === "forward") wc.navigationHistory.goForward();
  else if (action === "reload") wc.reload();
  else if (action === "hardReload") wc.reloadIgnoringCache();
  else if (action === "stop") wc.stop();
  else if (action === "devtools") {
    if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: "detach" });
  } else if (action === "zoomIn") wc.setZoomLevel(Math.min(4, wc.getZoomLevel() + 0.5));
  else if (action === "zoomOut") wc.setZoomLevel(Math.max(-4, wc.getZoomLevel() - 0.5));
  else if (action === "zoomReset") wc.setZoomLevel(0);
}

/** Emulasi perangkat: lebar/tinggi viewport + user agent mobile; null = kembali normal. */
export function emulate(id: number, device: { width: number; height: number; mobile: boolean; scale?: number } | null, winId?: number) {
  const wc = entry(id, winId).view.webContents;
  if (!device) {
    wc.disableDeviceEmulation();
    wc.setUserAgent(session.fromPartition("persist:browser").getUserAgent());
  } else {
    wc.enableDeviceEmulation({ screenPosition: device.mobile ? "mobile" : "desktop", screenSize: { width: device.width, height: device.height }, viewSize: { width: device.width, height: device.height }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: device.scale ?? 0, scale: 1 });
    wc.setUserAgent(device.mobile ? MOBILE_UA : session.fromPartition("persist:browser").getUserAgent());
  }
  wc.reload();
}

export async function screenshot(id: number, winId?: number): Promise<string> {
  const img = await entry(id, winId).view.webContents.capturePage();
  return img.toPNG().toString("base64");
}

function telemetryOf(e: Entry): BrowserTelemetry {
  const wc = e.view.webContents;
  return {
    url: typeof wc.getURL === "function" ? wc.getURL() : "",
    title: typeof wc.getTitle === "function" ? wc.getTitle() : "",
    console: [...(e.console ?? [])],
    network: [...(e.network ?? [])],
    inspected: e.inspected ?? null,
  };
}

export function browserTelemetry(id?: string | number, winId?: number): BrowserTelemetry {
  const hit = resolveEntry(id, winId);
  if (!hit) return { url: "", title: "", console: [], network: [], inspected: null };
  return telemetryOf(hit.entry);
}

export function getActiveBrowserTelemetry(winId?: number): BrowserTelemetry | null {
  const hit = resolveEntry("active", winId);
  if (!hit) return null;
  return telemetryOf(hit.entry);
}

export async function browserCapture(id?: string | number, winId?: number): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const hit = resolveEntry(id, winId);
  if (!hit) return null;
  try {
    const img = await hit.entry.view.webContents.capturePage();
    const size = typeof img.getSize === "function" ? img.getSize() : { width: 0, height: 0 };
    if (size.width <= 0 || size.height <= 0) return null;
    return { dataUrl: img.toDataURL(), width: size.width, height: size.height };
  } catch {
    return null;
  }
}

export async function captureActiveBrowser(winId?: number): Promise<{ dataUrl: string; width: number; height: number; url: string; title: string } | null> {
  const hit = resolveEntry("active", winId);
  if (!hit) return null;
  const cap = await browserCapture(hit.id, winId);
  if (!cap) return null;
  const wc = hit.entry.view.webContents;
  return {
    ...cap,
    url: typeof wc.getURL === "function" ? wc.getURL() : "",
    title: typeof wc.getTitle === "function" ? wc.getTitle() : "",
  };
}

function buildInspectScript(token: string): string {
  const tok = JSON.stringify(token);
  return `(() => {
    const w = window;
    if (typeof w.__alexelInspectCleanup === "function") w.__alexelInspectCleanup();
    const token = ${tok};
    const box = document.createElement("div");
    box.setAttribute("data-alexel-inspect", "1");
    Object.assign(box.style, {
      position: "fixed", pointerEvents: "none", zIndex: "2147483647",
      border: "2px solid #3b82f6", background: "rgba(59,130,246,0.14)",
      borderRadius: "3px", boxSizing: "border-box", display: "none"
    });
    const tip = document.createElement("div");
    tip.setAttribute("data-alexel-inspect", "1");
    Object.assign(tip.style, {
      position: "fixed", pointerEvents: "none", zIndex: "2147483647",
      background: "#111827", color: "#f9fafb", font: "11px/1.3 monospace",
      padding: "2px 6px", borderRadius: "4px", maxWidth: "360px",
      whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", display: "none"
    });
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(tip);
    const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"));
    const selectorOf = (el) => {
      if (!el || el.nodeType !== 1) return "";
      if (el.id) return "#" + cssEscape(el.id);
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift("#" + cssEscape(cur.id)); break; }
        const cls = [...cur.classList].filter(Boolean).slice(0, 2);
        if (cls.length) seg += "." + cls.map(cssEscape).join(".");
        const parent = cur.parentElement;
        if (parent) {
          const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
          if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
        }
        parts.unshift(seg);
        if (seg === "body" || seg === "html") break;
        cur = parent;
      }
      return parts.join(" > ");
    };
    const cleanup = () => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      box.remove();
      tip.remove();
      delete w.__alexelInspectCleanup;
    };
    const onMove = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el.getAttribute("data-alexel-inspect") === "1") return;
      const r = el.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = r.left + "px";
      box.style.top = r.top + "px";
      box.style.width = r.width + "px";
      box.style.height = r.height + "px";
      tip.style.display = "block";
      tip.textContent = selectorOf(el) + " (" + Math.round(r.width) + "×" + Math.round(r.height) + ")";
      tip.style.left = Math.max(4, Math.min(window.innerWidth - 260, r.left)) + "px";
      tip.style.top = (r.top > 24 ? r.top - 22 : r.bottom + 4) + "px";
    };
    const onClick = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      cleanup();
      if (!el) {
        window.postMessage({ __alexelInspect: true, token, cancelled: true }, "*");
        return;
      }
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const keys = ["display", "position", "color", "backgroundColor", "fontSize", "fontFamily", "padding", "margin", "borderRadius", "width", "height"];
      const styles = {};
      for (const k of keys) styles[k] = cs[k];
      const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 240);
      window.postMessage({
        __alexelInspect: true,
        token,
        payload: {
          selector: selectorOf(el),
          tag: el.tagName.toLowerCase(),
          text,
          rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
          styles
        }
      }, "*");
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cleanup();
        window.postMessage({ __alexelInspect: true, token, cancelled: true }, "*");
      }
    };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    w.__alexelInspectCleanup = cleanup;
    return true;
  })()`;
}

export async function browserInspectMode(id: string | number, enabled: boolean, winId?: number): Promise<{ ok: boolean }> {
  const hit = resolveEntry(id, winId);
  if (!hit) return { ok: false };
  const e = hit.entry;
  const wc = e.view.webContents;
  if (!enabled) {
    e.inspectMode = false;
    e.inspectToken = null;
    try {
      await wc.executeJavaScript("window.__alexelInspectCleanup?.()", true);
    } catch {
      /* halaman belum siap */
    }
    e.ctx?.emit("browser-event", { id: hit.id, tag: e.tag, type: "inspect-mode", enabled: false });
    return { ok: true };
  }
  const token = randomUUID();
  e.inspectMode = true;
  e.inspectToken = token;
  try {
    await wc.executeJavaScript(buildInspectScript(token), true);
    e.ctx?.emit("browser-event", { id: hit.id, tag: e.tag, type: "inspect-mode", enabled: true });
    return { ok: true };
  } catch {
    e.inspectMode = false;
    e.inspectToken = null;
    return { ok: false };
  }
}

export function browserClearTelemetry(id?: string | number, winId?: number): void {
  const hit = resolveEntry(id, winId);
  if (!hit) return;
  hit.entry.console = [];
  hit.entry.network = [];
  hit.entry.inspected = null;
  hit.entry.ctx?.emit("browser-event", {
    id: hit.id,
    tag: hit.entry.tag,
    type: "telemetry-cleared",
    errorCount: 0,
  });
}

export function destroyBrowser(id: number, winId?: number) {
  const e = views.get(id);
  if (!e) return;
  if (winId && winId > 0 && e.ctx?.windowId && e.ctx.windowId !== winId) return;
  views.delete(id);
  abortDialogs(e);
  try {
    e.win.contentView.removeChildView(e.view);
  } catch {
    /* jendela sudah ditutup */
  }
  if (!e.view.webContents.isDestroyed()) e.view.webContents.close();
}

export function destroyWindowBrowsers(win: BrowserWindow) {
  for (const [id, e] of [...views.entries()]) if (e.win === win) destroyBrowser(id);
}

export function destroyAll() {
  for (const id of [...views.keys()]) destroyBrowser(id);
}

export async function clearBrowserData() {
  await browserSession().clearStorageData();
  await browserSession().clearCache();
}

export const _test = { views };
