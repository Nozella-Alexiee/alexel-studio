// Editor Back / Forward navigation history (VS Code Alt+Left / Ctrl+- parity).

import { create } from "zustand";

export interface NavEntry {
  tabId: string;
  group: number;
  line?: number;
}

const MAX_NAV_ENTRIES = 60;
let suppressPush = false;

export const useNavHistory = create<{ stack: NavEntry[]; index: number }>(() => ({
  stack: [],
  index: -1,
}));

export function pushNav(tabId: string, group: number, line?: number): void {
  if (suppressPush || !tabId) return;
  useNavHistory.setState((s) => {
    const cur = s.index >= 0 ? s.stack[s.index] : undefined;
    if (cur && cur.tabId === tabId && cur.group === group && cur.line === line) return s;
    const base = s.stack.slice(0, s.index + 1);
    base.push({ tabId, group, ...(line ? { line } : {}) });
    const stack = base.length > MAX_NAV_ENTRIES ? base.slice(base.length - MAX_NAV_ENTRIES) : base;
    return { stack, index: stack.length - 1 };
  });
}

export function resetNavHistory(): void {
  suppressPush = false;
  useNavHistory.setState({ stack: [], index: -1 });
}

export function stepNavHistory(delta: -1 | 1, apply: (entry: NavEntry) => void): NavEntry | null {
  const { stack, index } = useNavHistory.getState();
  const nextIdx = index + delta;
  if (nextIdx < 0 || nextIdx >= stack.length) return null;
  const entry = stack[nextIdx];
  useNavHistory.setState({ index: nextIdx });
  suppressPush = true;
  try {
    apply(entry);
  } finally {
    suppressPush = false;
  }
  return entry;
}

export async function goBack(): Promise<void> {
  const [{ activateTab, openFile }, { getState }, docs] = await Promise.all([
    import("./actions"),
    import("../state/store"),
    import("../editor/documents"),
  ]);
  stepNavHistory(-1, (entry) => {
    if (getState().tabs[entry.tabId]) {
      activateTab(entry.tabId, entry.group);
      if (entry.line) requestAnimationFrame(() => docs.revealPosition(entry.group, entry.line!));
    } else if (entry.tabId.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry.tabId)) {
      void openFile(entry.tabId, { group: entry.group, line: entry.line });
    }
  });
}

export async function goForward(): Promise<void> {
  const [{ activateTab, openFile }, { getState }, docs] = await Promise.all([
    import("./actions"),
    import("../state/store"),
    import("../editor/documents"),
  ]);
  stepNavHistory(1, (entry) => {
    if (getState().tabs[entry.tabId]) {
      activateTab(entry.tabId, entry.group);
      if (entry.line) requestAnimationFrame(() => docs.revealPosition(entry.group, entry.line!));
    } else if (entry.tabId.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry.tabId)) {
      void openFile(entry.tabId, { group: entry.group, line: entry.line });
    }
  });
}
