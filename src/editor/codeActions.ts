// Pure LSP CodeAction and WorkspaceEdit normalization helpers.

export interface WireEdit {
  range: { s: { l: number; c: number }; e: { l: number; c: number } };
  newText: string;
}

export interface CodeActionItem {
  title: string;
  kind?: string;
  preferred?: boolean;
  edit?: unknown;
  command?: { command: string; arguments?: unknown[] };
  /** Original LSP payload kept for lazy `codeAction/resolve`. */
  raw?: Record<string, unknown>;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** file:// URI → local path (including Windows drive letters). */
export function fileUriToPath(uri: string): string {
  const raw = uri.replace(/^file:\/\//, "");
  let p = raw;
  try {
    p = decodeURIComponent(raw);
  } catch {
    /* malformed percent escape: keep raw */
  }
  const m = /^\/([A-Za-z]):\//.exec(p);
  return m ? m[1].toUpperCase() + p.slice(2) : p;
}

function parseRange(raw: unknown): LspRange | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { start?: unknown; end?: unknown };
  const pos = (v: unknown): LspPosition | null => {
    if (!v || typeof v !== "object") return null;
    const p = v as { line?: unknown; character?: unknown };
    if (typeof p.line !== "number" || typeof p.character !== "number") return null;
    if (!Number.isFinite(p.line) || !Number.isFinite(p.character)) return null;
    return { line: Math.max(0, Math.trunc(p.line)), character: Math.max(0, Math.trunc(p.character)) };
  };
  const start = pos(r.start);
  const end = pos(r.end);
  return start && end ? { start, end } : null;
}

/** Normalize `textDocument/codeAction` responses (CodeAction | Command) into a uniform list. */
export function normalizeCodeActions(result: unknown): CodeActionItem[] {
  if (!Array.isArray(result)) return [];
  const out: CodeActionItem[] = [];
  const seen = new Set<string>();
  for (const raw of result) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.title !== "string" || !r.title.trim()) continue;
    if (r.disabled) continue;
    let command: CodeActionItem["command"];
    if (typeof r.command === "string") {
      command = { command: r.command, arguments: Array.isArray(r.arguments) ? r.arguments : undefined };
    } else if (r.command && typeof r.command === "object") {
      const c = r.command as { command?: unknown; arguments?: unknown };
      if (typeof c.command === "string") command = { command: c.command, arguments: Array.isArray(c.arguments) ? c.arguments : undefined };
    }
    const edit = r.edit && typeof r.edit === "object" ? r.edit : undefined;
    const hasLazyData = r.data !== undefined;
    if (!edit && !command && !hasLazyData) continue;
    const kind = typeof r.kind === "string" ? r.kind : undefined;
    const key = `${kind ?? ""}|${r.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: r.title, kind, preferred: r.isPreferred === true, edit, command, ...(hasLazyData ? { raw: r } : {}) });
  }
  return out;
}

/** Convert an LSP WorkspaceEdit (`changes` and text `documentChanges`) into per-URI WireEdits. */
export function workspaceEditToEdits(edit: unknown): { uri: string; edits: WireEdit[] }[] {
  const out = new Map<string, WireEdit[]>();
  const add = (uri: unknown, edits: unknown) => {
    if (typeof uri !== "string" || !uri || !Array.isArray(edits)) return;
    const list = out.get(uri) ?? [];
    for (const raw of edits) {
      if (!raw || typeof raw !== "object") continue;
      const e = raw as { range?: unknown; newText?: unknown };
      const range = parseRange(e.range);
      if (!range || typeof e.newText !== "string") continue;
      list.push({
        range: { s: { l: range.start.line, c: range.start.character }, e: { l: range.end.line, c: range.end.character } },
        newText: e.newText,
      });
    }
    if (list.length) out.set(uri, list);
  };
  if (edit && typeof edit === "object") {
    const e = edit as Record<string, unknown>;
    if (e.changes && typeof e.changes === "object") {
      for (const [uri, list] of Object.entries(e.changes as Record<string, unknown>)) add(uri, list);
    }
    if (Array.isArray(e.documentChanges)) {
      for (const change of e.documentChanges) {
        if (!change || typeof change !== "object") continue;
        const c = change as Record<string, unknown>;
        const td = c.textDocument as Record<string, unknown> | undefined;
        if (td && typeof td.uri === "string" && Array.isArray(c.edits)) add(td.uri, c.edits);
      }
    }
  }
  return [...out.entries()].map(([uri, edits]) => ({ uri, edits }));
}

/** Deduplicate actions by kind+title; preferred actions appear first. */
export function dedupeActions(items: CodeActionItem[]): CodeActionItem[] {
  const sorted = [...items].sort((a, b) => Number(!!b.preferred) - Number(!!a.preferred));
  const seen = new Set<string>();
  const out: CodeActionItem[] = [];
  for (const it of sorted) {
    const key = `${it.kind ?? ""}|${it.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
}
