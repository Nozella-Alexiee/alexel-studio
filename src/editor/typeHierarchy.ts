// Type Hierarchy via Monaco LSP (`textDocument/prepareTypeHierarchy` → supertypes / subtypes)
// with local `extends` / `implements` fallback across the active document.

import { create } from "zustand";
import { fileUriToPath } from "./codeActions";

export interface TypeHierarchyNode {
  name: string;
  kind: string;
  path: string;
  line: number;
  col: number;
  raw?: unknown;
}

export interface TypeHierarchyState {
  open: boolean;
  loading: boolean;
  root: TypeHierarchyNode | null;
  supertypes: TypeHierarchyNode[];
  subtypes: TypeHierarchyNode[];
  direction: "supertypes" | "subtypes";
  source: "lsp" | "local";
}

export const useTypeHierarchy = create<TypeHierarchyState>(() => ({
  open: false,
  loading: false,
  root: null,
  supertypes: [],
  subtypes: [],
  direction: "supertypes",
  source: "local",
}));

export function closeTypeHierarchy() {
  useTypeHierarchy.setState({ open: false });
}

export function setTypeHierarchyDirection(direction: "supertypes" | "subtypes") {
  useTypeHierarchy.setState({ direction });
}

interface RawTypeItem {
  name?: unknown;
  kind?: unknown;
  uri?: unknown;
  selectionRange?: { start?: { line?: number; character?: number } };
  range?: { start?: { line?: number; character?: number } };
}

function normItem(raw: unknown): TypeHierarchyNode | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as RawTypeItem;
  if (typeof it.name !== "string" || typeof it.uri !== "string") return null;
  const start = it.selectionRange?.start ?? it.range?.start;
  return {
    name: it.name,
    kind: typeof it.kind === "number" ? (it.kind === 11 ? "interface" : it.kind === 5 ? "class" : "type") : "type",
    path: fileUriToPath(it.uri),
    line: (start?.line ?? 0) + 1,
    col: (start?.character ?? 0) + 1,
    raw,
  };
}

/** Pure local extractor for `class/interface Foo extends Bar implements Baz` edges. */
export function scanLocalTypeEdges(text: string, path: string): {
  defs: Map<string, TypeHierarchyNode>;
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
} {
  const defs = new Map<string, TypeHierarchyNode>();
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const lines = text.split(/\r?\n/);
  const re = /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface)\s+([A-Za-z_$][\w$]*)(?:\s*<[^>]*>)?(?:\s+extends\s+([A-Za-z0-9_$,\s.<>]+?))?(?:\s+implements\s+([A-Za-z0-9_$,\s.<>]+?))?\s*(?:\{|$)/;
  const parseNames = (s?: string) =>
    (s ?? "")
      .replace(/<[^>]*>/g, "")
      .split(",")
      .map((x) => x.trim().split(/\s+/)[0])
      .filter((x) => /^[A-Za-z_$][\w$]*$/.test(x));
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    const [, kind, name, extRaw, implRaw] = m;
    const col = Math.max(1, lines[i].indexOf(name) + 1);
    defs.set(name, { name, kind, path, line: i + 1, col });
    const ps = [...parseNames(extRaw), ...parseNames(implRaw)];
    if (ps.length) {
      parents.set(name, ps);
      for (const p of ps) {
        const list = children.get(p) ?? [];
        if (!list.includes(name)) list.push(name);
        children.set(p, list);
      }
    }
  }
  return { defs, parents, children };
}

/** Type-hierarchy entry point for the active Monaco editor (LSP first, local fallback). */
export async function showTypeHierarchyForActive(): Promise<boolean> {
  const [{ activeTab, getState }, docs, { fileUri }, { lspRequestForPath }] = await Promise.all([
    import("../state/store"),
    import("./documents"),
    import("./lsp"),
    import("./monacoLsp"),
  ]);
  const tab = activeTab();
  if (!tab || tab.kind !== "text") return false;
  const g = getState().focusedGroup;
  const text = docs.currentText(tab.id) ?? "";
  const pos = docs.cursorPosition(g);
  useTypeHierarchy.setState({ open: true, loading: true, supertypes: [], subtypes: [] });

  const prepared = await lspRequestForPath<unknown[] | null>(tab.id, "textDocument/prepareTypeHierarchy", {
    textDocument: { uri: fileUri(tab.id) },
    position: { line: Math.max(0, pos.line - 1), character: Math.max(0, pos.col - 1) },
  });
  const first = Array.isArray(prepared) ? prepared[0] : null;
  const lspRoot = normItem(first);
  if (lspRoot) {
    const [supRaw, subRaw] = await Promise.all([
      lspRequestForPath<unknown[] | null>(tab.id, "typeHierarchy/supertypes", { item: first }),
      lspRequestForPath<unknown[] | null>(tab.id, "typeHierarchy/subtypes", { item: first }),
    ]);
    const supertypes = (Array.isArray(supRaw) ? supRaw : []).map(normItem).filter((x): x is TypeHierarchyNode => !!x);
    const subtypes = (Array.isArray(subRaw) ? subRaw : []).map(normItem).filter((x): x is TypeHierarchyNode => !!x);
    useTypeHierarchy.setState({ open: true, loading: false, root: lspRoot, supertypes, subtypes, source: "lsp" });
    return true;
  }

  const word = docs.symbolAtCursor(g);
  if (!word) {
    useTypeHierarchy.setState({ open: true, loading: false, root: null, supertypes: [], subtypes: [], source: "local" });
    return false;
  }
  const { defs, parents, children } = scanLocalTypeEdges(text, tab.id);
  const rootNode = defs.get(word) ?? { name: word, kind: "type", path: tab.id, line: pos.line, col: pos.col };
  const supertypes = (parents.get(word) ?? []).map((n) => defs.get(n) ?? { name: n, kind: "type", path: tab.id, line: 1, col: 1 });
  const subtypes = (children.get(word) ?? []).map((n) => defs.get(n) ?? { name: n, kind: "type", path: tab.id, line: 1, col: 1 });
  useTypeHierarchy.setState({ open: true, loading: false, root: rootNode, supertypes, subtypes, source: "local" });
  return true;
}
