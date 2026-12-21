// Type Hierarchy via LSP (`textDocument/prepareTypeHierarchy` → supertypes / subtypes)
// with local `extends` / `implements` fallback across the active document and open docs.

import { LSPPlugin } from "@codemirror/lsp-client";
import type { EditorView } from "@codemirror/view";
import { create } from "zustand";
import { fileUriToPath } from "./codeActions";
import { wordRangeAt } from "./occurrences";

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

export async function showTypeHierarchy(view: EditorView): Promise<boolean> {
  const doc = view.state.doc;
  const head = view.state.selection.main.head;
  const plugin = LSPPlugin.get(view);
  const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
  useTypeHierarchy.setState({ open: true, loading: true, supertypes: [], subtypes: [] });

  if (plugin && (!caps || caps.typeHierarchyProvider)) {
    try {
      plugin.client.sync();
      const prepared = await plugin.client.request<unknown, unknown[] | null>("textDocument/prepareTypeHierarchy", {
        textDocument: { uri: plugin.uri },
        position: plugin.toPosition(head, doc),
      });
      const first = Array.isArray(prepared) ? prepared[0] : null;
      const rootNode = normItem(first);
      if (rootNode) {
        const [supRaw, subRaw] = await Promise.all([
          plugin.client.request<unknown, unknown[] | null>("typeHierarchy/supertypes", { item: first }).catch(() => []),
          plugin.client.request<unknown, unknown[] | null>("typeHierarchy/subtypes", { item: first }).catch(() => []),
        ]);
        const supertypes = (Array.isArray(supRaw) ? supRaw : []).map(normItem).filter((x): x is TypeHierarchyNode => !!x);
        const subtypes = (Array.isArray(subRaw) ? subRaw : []).map(normItem).filter((x): x is TypeHierarchyNode => !!x);
        useTypeHierarchy.setState({ open: true, loading: false, root: rootNode, supertypes, subtypes, source: "lsp" });
        return true;
      }
    } catch {
      /* fall through to local scan */
    }
  }

  // Local fallback across current document.
  const line = doc.lineAt(head);
  const word = wordRangeAt(line.text, head - line.from)?.word;
  const currentPath = plugin ? fileUriToPath(plugin.uri) : "";
  if (!word) {
    useTypeHierarchy.setState({ loading: false, root: null, supertypes: [], subtypes: [], source: "local" });
    return false;
  }
  const { defs, parents, children } = scanLocalTypeEdges(doc.toString(), currentPath);
  const rootNode = defs.get(word) ?? { name: word, kind: "type", path: currentPath, line: line.number, col: head - line.from + 1 };
  const supertypes = (parents.get(word) ?? []).map((n) => defs.get(n) ?? { name: n, kind: "type", path: currentPath, line: 1, col: 1 });
  const subtypes = (children.get(word) ?? []).map((n) => defs.get(n) ?? { name: n, kind: "type", path: currentPath, line: 1, col: 1 });
  useTypeHierarchy.setState({ open: true, loading: false, root: rootNode, supertypes, subtypes, source: "local" });
  return true;
}
