// Tab Browser: bilah alamat + navigasi + perangkat + Inspect Element AI + DevTools; halaman dirender
// oleh WebContentsView di main process yang ditempel tepat di area ini. View disembunyikan saat tab
// tidak terlihat atau ada dialog/menu/palette/popover terbuka (view native selalu berada di atas HTML).

import { AlertTriangle, ArrowLeft, ArrowRight, Bug, Camera, ExternalLink, Globe, Loader2, MousePointerClick, RotateCw, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { insertIntoComposer } from "../claude/claude";
import { focusComposer } from "../claude/Composer";
import { IconButton } from "../components/ui";
import { api, errMsg, openExternal } from "../lib/ipc";
import { getState, setLayout, toast, useStore } from "../state/store";
import { tl } from "../i18n";
import { browserClearTelemetryCall, browserInspectModeCall, ensureView, useBrowser } from "./state";

export const DEVICES: Record<string, { label: string; width: number; height: number; mobile: boolean; scale?: number } | null> = {
  responsive: null,
  iphone15: { label: "iPhone 15", width: 393, height: 852, mobile: true, scale: 3 },
  pixel8: { label: "Pixel 8", width: 412, height: 915, mobile: true, scale: 2.6 },
  ipad: { label: "iPad Air", width: 820, height: 1180, mobile: true, scale: 2 },
  laptop: { label: "Laptop 1280", width: 1280, height: 800, mobile: false, scale: 1 },
};

const OVERLAY = ".scrim, .palette, .ctx-menu, .mb-menu, .tour, .cz-pop, .ch-suggest, .toasts:not(:empty), .drop-overlay, .nozi-bubble, [role='dialog'][aria-modal='true']";

function hasVisibleOverlay(): boolean {
  const nodes = document.querySelectorAll(OVERLAY);
  for (const el of nodes) {
    if (el instanceof HTMLElement && (el.hidden || el.style.display === "none" || el.style.visibility === "hidden")) continue;
    return true;
  }
  return false;
}

export default function BrowserTab({ tabId, group }: { tabId: string; group?: number }) {
  const b = useBrowser((s) => s.tabs[tabId]);
  const isOwner = useStore((s) => {
    if (group === undefined) return true;
    const activeGroups = s.groups.map((g, i) => (g.active === tabId ? i : -1)).filter((i) => i >= 0);
    if (activeGroups.length <= 1) return true;
    return s.focusedGroup === group || (!activeGroups.includes(s.focusedGroup) && activeGroups[0] === group);
  });
  const area = useRef<HTMLDivElement>(null);
  const [addr, setAddr] = useState(b?.url ?? "");
  const [editing, setEditing] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const view = b?.view ?? null;

  useEffect(() => {
    void ensureView(tabId);
  }, [tabId]);
  const url = b?.url;
  useEffect(() => {
    if (!editing && url !== undefined) setAddr(url === "about:blank" ? "" : url);
  }, [url, editing]);

  // Overlay (dialog, menu, palette, popover, toast) → sembunyikan view supaya tidak menutupi.
  useEffect(() => {
    const check = () => setBlocked(hasVisibleOverlay());
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
    return () => mo.disconnect();
  }, []);

  // Tempel view ke area tab: hanya pane aktif/pemilik yang menyinkronkan bounds (cegah konflik split).
  const device = b?.device;
  const inspectMode = b?.inspectMode;
  const inspected = b?.inspected;
  const error = b?.error;
  useEffect(() => {
    const el = area.current;
    if (!el || view === null || !isOwner) return;
    let last = "";
    const send = () => {
      const r = el.getBoundingClientRect();
      const visible = !blocked && document.visibilityState === "visible" && r.width > 0 && r.height > 0 && el.offsetParent !== null;
      const key = `${r.x},${r.y},${r.width},${r.height},${visible}`;
      if (key === last) return;
      last = key;
      void api.browserBounds(view, { x: r.x, y: r.y, width: r.width, height: r.height, visible }).catch(() => {});
    };
    const ro = new ResizeObserver(send);
    ro.observe(el);
    window.addEventListener("resize", send);
    const timer = window.setInterval(send, 400);
    send();
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", send);
      clearInterval(timer);
      const s = getState();
      const stillOpenElsewhere = group !== undefined && s.groups.some((g, i) => i !== group && g.active === tabId);
      if (!stillOpenElsewhere) {
        void api.browserBounds(view, { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
      }
    };
  }, [view, blocked, isOwner, tabId, group, device, inspectMode, inspected, error]);

  if (!b) return null;
  const go = () => {
    setEditing(false);
    if (view !== null) void api.browserNavigate(view, addr).catch((e) => toast(errMsg(e), "error"));
  };
  const ctl = (a: Parameters<typeof api.browserControl>[1]) => view !== null && void api.browserControl(view, a).catch((e) => toast(errMsg(e), "error"));
  const setDevice = (d: string) => {
    useBrowser.setState((s) => ({ tabs: { ...s.tabs, [tabId]: { ...s.tabs[tabId], device: d } } }));
    if (view !== null) void api.browserEmulate(view, DEVICES[d] ?? null).catch((e) => toast(errMsg(e), "error"));
  };
  const shot = async () => {
    if (view === null) return;
    try {
      const png = await api.browserScreenshot(view);
      const res = await fetch(`data:image/png;base64,${png}`);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await res.blob() })]);
      toast(tl("Screenshot halaman disalin"), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  const toggleInspect = async () => {
    if (view === null) return;
    const next = !b.inspectMode;
    try {
      const res = await browserInspectModeCall(String(view), next);
      if (res?.ok) {
        useBrowser.setState((s) => ({ tabs: { ...s.tabs, [tabId]: { ...s.tabs[tabId], inspectMode: next } } }));
      } else {
        toast(tl("Gagal mengaktifkan mode Inspect pada halaman ini."), "error");
      }
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  const sendToAi = async () => {
    setLayout({ right: true, rightView: "claude" });
    insertIntoComposer("@browser ");
    requestAnimationFrame(() => focusComposer());
  };
  const clearTelemetry = async () => {
    if (view !== null) void browserClearTelemetryCall(String(view)).catch(() => {});
    useBrowser.setState((s) => ({ tabs: { ...s.tabs, [tabId]: { ...s.tabs[tabId], errorCount: 0, inspected: null } } }));
  };
  const dev = DEVICES[b.device];
  return (
    <div className="br-tab">
      <div className="br-bar">
        <IconButton label={tl("Kembali")} onClick={() => ctl("back")} disabled={!b.canGoBack}>
          <ArrowLeft size={14} />
        </IconButton>
        <IconButton label={tl("Maju")} onClick={() => ctl("forward")} disabled={!b.canGoForward}>
          <ArrowRight size={14} />
        </IconButton>
        {b.loading ? (
          <IconButton label={tl("Hentikan")} onClick={() => ctl("stop")} disabled={view === null}>
            <X size={14} />
          </IconButton>
        ) : (
          <IconButton label={tl("Muat ulang")} onClick={() => ctl("reload")} disabled={view === null}>
            <RotateCw size={13} />
          </IconButton>
        )}
        <div className="br-addr" style={{ flex: 1, minWidth: 180 }}>
          {b.loading ? <Loader2 size={12} className="br-spin" /> : b.favicon ? <img src={b.favicon} alt="" width={14} height={14} /> : <Globe size={12} />}
          <input
            className="br-url"
            style={{ flex: 1, minWidth: 0, width: "100%" }}
            value={addr}
            placeholder={tl("Ketik alamat, mis. localhost:5173")}
            onFocus={(e) => (setEditing(true), e.currentTarget.select())}
            onBlur={() => setEditing(false)}
            onChange={(e) => setAddr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") go();
              if (e.key === "Escape") {
                setEditing(false);
                setAddr(b.url === "about:blank" ? "" : b.url);
                e.currentTarget.blur();
              }
            }}
            aria-label={tl("Alamat")}
            spellCheck={false}
          />
        </div>
        <select className="input select br-device" value={b.device} onChange={(e) => setDevice(e.target.value)} aria-label={tl("Perangkat")}>
          <option value="responsive">{tl("Responsif")}</option>
          {Object.entries(DEVICES).filter(([, d]) => d).map(([k, d]) => (
            <option key={k} value={k}>
              {d!.label} ({d!.width}×{d!.height})
            </option>
          ))}
        </select>
        <IconButton label={tl("Inspect Element untuk AI")} onClick={() => void toggleInspect()} active={!!b.inspectMode} disabled={view === null}>
          <MousePointerClick size={13} />
        </IconButton>
        {(b.errorCount ?? 0) > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ color: "var(--danger)", gap: 4, padding: "2px 6px" }}
            title={tl("{n} error console/jaringan terdeteksi — klik untuk kirim ke AI (@browser)", { n: b.errorCount ?? 0 })}
            onClick={() => void sendToAi()}
          >
            <AlertTriangle size={12} aria-hidden />
            <span>{b.errorCount}</span>
          </button>
        )}
        <IconButton label={tl("Salin screenshot halaman")} onClick={() => void shot()} disabled={view === null}>
          <Camera size={13} />
        </IconButton>
        <IconButton label={tl("DevTools")} onClick={() => ctl("devtools")} disabled={view === null}>
          <Bug size={13} />
        </IconButton>
        <IconButton label={tl("Buka di browser sistem")} onClick={() => void openExternal(b.url)} disabled={!/^https?:/.test(b.url)}>
          <ExternalLink size={13} />
        </IconButton>
      </div>
      {b.inspectMode && (
        <div className="env-warn" style={{ background: "color-mix(in srgb, var(--accent) 12%, var(--surface-2))", borderColor: "var(--accent)", color: "var(--fg)" }}>
          <MousePointerClick size={13} aria-hidden />
          <span>{tl("Mode Inspect aktif — klik elemen di halaman untuk memilihnya bagi AI (Esc untuk batal).")}</span>
          <span className="spacer" />
          <button className="btn btn-sm" onClick={() => void toggleInspect()}>
            {tl("Batal")}
          </button>
        </div>
      )}
      {!b.inspectMode && b.inspected && (
        <div className="env-warn" style={{ background: "var(--surface-2)", borderColor: "var(--border)", color: "var(--fg)" }}>
          <MousePointerClick size={13} aria-hidden />
          <code className="mono ellipsis" style={{ maxWidth: 260 }} title={b.inspected.selector}>
            {b.inspected.selector}
          </code>
          {b.inspected.text && <span className="hint ellipsis" style={{ maxWidth: 200 }}>{b.inspected.text}</span>}
          <span className="spacer" />
          <button className="btn btn-sm btn-primary" onClick={() => void sendToAi()}>
            <Sparkles size={12} aria-hidden /> {tl("Kirim ke AI (@browser)")}
          </button>
          <IconButton label={tl("Bersihkan elemen inspect")} onClick={() => void clearTelemetry()}>
            <X size={12} />
          </IconButton>
        </div>
      )}
      {b.error && (
        <div className="env-warn">
          <span>{b.error}</span>
          <button className="btn btn-sm" onClick={() => ctl("reload")} disabled={view === null}>
            {tl("Coba lagi")}
          </button>
        </div>
      )}
      <div className={`br-stage ${dev ? "is-device" : ""}`}>
        <div ref={area} className="br-area" style={dev ? { width: dev.width, maxWidth: "100%", height: dev.height, maxHeight: "100%" } : undefined} />
        {blocked && <div className="br-paused">{tl("Halaman disembunyikan sementara selama dialog terbuka.")}</div>}
      </div>
    </div>
  );
}
