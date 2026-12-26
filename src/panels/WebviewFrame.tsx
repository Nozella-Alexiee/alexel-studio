// Iframe webview ekstensi (dipakai tab editor dan tampilan sidebar): sandbox, origin terpisah (alexelweb://).

import { useEffect, useRef, useState } from "react";
import {
  frameLoaded,
  listenWebviewMessages,
  markWebviewReloading,
  notifyWebviewViewState,
  registerFrame,
} from "../exthost/webview";
import { useWebviews, webviewSrc, webviewTabId } from "../exthost/webviewState";
import { useStore } from "../state/store";

export default function WebviewFrame({ id, className = "webview-frame" }: { id: number; className?: string }) {
  const panel = useWebviews((s) => s.panels[id]);
  const tid = webviewTabId(id);
  const isTab = useStore((s) => Boolean(s.tabs[tid]));
  const isActiveTab = useStore((s) => s.groups[s.focusedGroup]?.active === tid);
  const [focused, setFocused] = useState(false);
  const [docVisible, setDocVisible] = useState(() => (typeof document === "undefined" ? true : document.visibilityState !== "hidden"));
  const ref = useRef<HTMLIFrameElement>(null);
  const prevRev = useRef<number | undefined>(undefined);

  useEffect(() => {
    listenWebviewMessages();
  }, []);

  useEffect(() => {
    registerFrame(id, ref.current);
    return () => registerFrame(id, null);
  }, [id, panel?.host]);

  useEffect(() => {
    if (panel && prevRev.current !== undefined && prevRev.current !== panel.rev) {
      markWebviewReloading(id, panel.rev);
    }
    prevRev.current = panel?.rev;
  }, [id, panel]);

  useEffect(() => {
    const onVis = () => setDocVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const visible = Boolean(panel?.host) && docVisible;
  const active = visible && (isTab ? isActiveTab || focused : focused || true);

  useEffect(() => {
    if (!panel?.host) return;
    notifyWebviewViewState(id, active, visible);
  }, [id, panel?.host, active, visible]);

  useEffect(() => {
    return () => {
      notifyWebviewViewState(id, false, false);
    };
  }, [id]);

  if (!panel || !panel.host) return null;
  const src = webviewSrc(id, panel.owner, panel.host, panel.rev);
  return (
    <iframe
      ref={ref}
      onLoad={(e) => frameLoaded(id, e.currentTarget, panel.rev)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className={className}
      title={panel.title}
      src={src}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
    />
  );
}
