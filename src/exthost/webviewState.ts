// Lightweight webview state store & ID helpers with zero DOM/theme/iframe dependencies.
// Kept separate from `webview.ts` so boot-time modules (`actions.ts`, `EditorGroup.tsx`, etc.)
// never pull the full webview iframe/theme implementation into the initial bundle.

import { create } from "zustand";

export const WEBVIEW_PREFIX = "alexel:webview:";

export interface WebviewPanelMeta {
  title: string;
  rev: number;
  viewType: string;
  owner?: string;
  host?: string;
  icon?: string;
  iconLight?: string;
  hasHtml?: boolean;
  retainContextWhenHidden?: boolean;
}

export const useWebviews = create<{
  panels: Record<number, WebviewPanelMeta>;
  views: Record<string, number>;
}>(() => ({ panels: {}, views: {} }));

export function webviewOrigin(id: number): string | null {
  const host = useWebviews.getState().panels[id]?.host;
  return host ? `alexelweb://${host}` : null;
}

export const webviewSrc = (id: number, _owner: string | undefined, host?: string, rev?: number) => {
  if (!host) return "";
  return `alexelweb://${host}/v/${id}/index.html${rev ? `?rev=${rev}` : ""}`;
};

export const webviewTabId = (id: number) => `${WEBVIEW_PREFIX}${id}`;

export const webviewIdOf = (tabId: string): number | null =>
  tabId.startsWith(WEBVIEW_PREFIX) ? Number(tabId.slice(WEBVIEW_PREFIX.length)) : null;

let runtimeCleaner: ((id: number) => void) | null = null;

/** Registered by `webview.ts` when loaded to release iframe/message caches on dispose. */
export function registerWebviewRuntimeCleanup(fn: (id: number) => void): void {
  runtimeCleaner = fn;
}

/** Remove webview metadata & release runtime caches (safe even before `webview.ts` is loaded). */
export function removeWebviewPanelState(id: number): void {
  useWebviews.setState((s) => {
    if (!(id in s.panels) && !Object.values(s.views).includes(id)) return {};
    const panels = { ...s.panels };
    delete panels[id];
    const views = Object.fromEntries(Object.entries(s.views).filter(([, v]) => v !== id));
    return { panels, views };
  });
  runtimeCleaner?.(id);
}
