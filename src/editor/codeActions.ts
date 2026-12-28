// Quick Fix / Code Actions dari server bahasa dan diagnostik lokal.
// Shortcut Mod+. atau perintah "Aksi cepat / perbaikan" di command palette.

import { forEachDiagnostic } from "@codemirror/lint";
import { LSPPlugin } from "@codemirror/lsp-client";
import { Prec, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tl } from "../i18n";
import { setState, toast } from "../state/store";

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
  /** Aksi lokal dari diagnostik CodeMirror (mis. "Perbaiki dengan AI"). */
  local?: { name: string; from: number; to: number; apply: (view: EditorView, from: number, to: number) => void };
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** URI file:// → path lokal (termasuk drive Windows). */
export function fileUriToPath(uri: string): string {
  const raw = uri.replace(/^file:\/\//, "");
  let p = raw;
  try {
    p = decodeURIComponent(raw);
  } catch {
    /* URI dengan "%" tunggal: pakai apa adanya */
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

/** Normalisasi respons `textDocument/codeAction` (CodeAction | Command) menjadi daftar seragam. */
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

/** WorkspaceEdit LSP → daftar edit per URI (changes dan documentChanges teks). */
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

const SEVERITY: Record<string, number> = { error: 1, warning: 2, info: 3, hint: 4 };

/** Diagnostik CodeMirror yang beririsan dengan rentang [from, to] dalam format LSP. */
export function lspDiagnosticsInRange(state: EditorState, from: number, to: number) {
  const out: { range: LspRange; severity: number; message: string; source?: string }[] = [];
  forEachDiagnostic(state, (d, dfrom, dto) => {
    if (dto < from || dfrom > to) return;
    const startLine = state.doc.lineAt(Math.min(dfrom, state.doc.length));
    const endLine = state.doc.lineAt(Math.min(dto, state.doc.length));
    out.push({
      range: {
        start: { line: startLine.number - 1, character: dfrom - startLine.from },
        end: { line: endLine.number - 1, character: dto - endLine.from },
      },
      severity: SEVERITY[d.severity] ?? 1,
      message: d.message,
      ...(d.source ? { source: d.source } : {}),
    });
  });
  return out.slice(0, 50);
}

/** Aksi cepat lokal dari aksi yang menempel pada diagnostik CodeMirror. */
export function localCodeActions(view: EditorView, from: number, to: number): CodeActionItem[] {
  const items: CodeActionItem[] = [];
  const seen = new Set<string>();
  forEachDiagnostic(view.state, (d, dfrom, dto) => {
    if (!d.actions?.length || dto < from || dfrom > to) return;
    for (const a of d.actions) {
      if (seen.has(a.name)) continue;
      seen.add(a.name);
      items.push({ title: a.name, kind: "quickfix", local: { name: a.name, from: dfrom, to: dto, apply: a.apply } });
    }
  });
  return items;
}

/** Buang duplikat judul+jenis; aksi yang disarankan server tampil lebih dulu. */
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

/** Minta code action LSP: perbaikan cepat/refactor di baris kursor + aksi `source` (mis. organize imports). */
export async function requestLspActions(view: EditorView): Promise<CodeActionItem[]> {
  const plugin = LSPPlugin.get(view);
  const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
  if (!plugin || (caps && !caps.codeActionProvider)) return [];
  const sel = view.state.selection.main;
  const lineStart = view.state.doc.lineAt(sel.from).from;
  const lineEnd = view.state.doc.lineAt(sel.to).to;
  const diagnostics = lspDiagnosticsInRange(view.state, lineStart, lineEnd);
  const range = { start: plugin.toPosition(lineStart), end: plugin.toPosition(lineEnd) };
  const textDocument = { uri: plugin.uri };
  try {
    plugin.client.sync();
    const [normal, source] = await Promise.all([
      plugin.client
        .request<unknown, unknown>("textDocument/codeAction", {
          textDocument,
          range,
          context: { diagnostics, triggerKind: 1 },
        })
        .catch(() => null),
      plugin.client
        .request<unknown, unknown>("textDocument/codeAction", {
          textDocument,
          range,
          context: { diagnostics: [], triggerKind: 1, only: ["source"] },
        })
        .catch(() => null),
    ]);
    return dedupeActions([...normalizeCodeActions(normal), ...normalizeCodeActions(source)]);
  } catch {
    return [];
  }
}

/** Terapkan satu code action: edit WorkspaceEdit lalu/atau perintah server. */
export async function applyCodeAction(view: EditorView, item: CodeActionItem): Promise<boolean> {
  if (item.local) {
    item.local.apply(view, item.local.from, item.local.to);
    return true;
  }
  let ok = true;
  let edit = item.edit;
  let command = item.command;
  if (!edit && !command && item.raw) {
    const plugin = LSPPlugin.get(view);
    const caps = plugin?.client.serverCapabilities as { codeActionProvider?: { resolveProvider?: boolean } | boolean } | null | undefined;
    const canResolve = typeof caps?.codeActionProvider === "object" && caps.codeActionProvider?.resolveProvider === true;
    if (plugin && canResolve) {
      try {
        plugin.client.sync();
        const resolved = await plugin.client.request<unknown, unknown>("codeAction/resolve", item.raw);
        if (resolved && typeof resolved === "object") {
          const r = resolved as Record<string, unknown>;
          if (r.edit && typeof r.edit === "object") edit = r.edit;
          if (typeof r.command === "string") command = { command: r.command, arguments: Array.isArray(r.arguments) ? r.arguments : undefined };
          else if (r.command && typeof r.command === "object") {
            const c = r.command as { command?: unknown; arguments?: unknown };
            if (typeof c.command === "string") command = { command: c.command, arguments: Array.isArray(c.arguments) ? c.arguments : undefined };
          }
        }
      } catch (e) {
        ok = false;
        toast(tl("Gagal mengurai aksi cepat: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
        return ok;
      }
    }
  }
  if (edit) {
    const files = workspaceEditToEdits(edit);
    if (files.length) {
      const docs = await import("./documents");
      for (const f of files) {
        const path = fileUriToPath(f.uri);
        const done = await docs.applyTextEdits(path, f.edits);
        if (!done) {
          ok = false;
          const name = path.split(/[\\/]/).pop() || path;
          toast(tl("Gagal menerapkan perubahan di {path}.", { path: name }), "error");
        }
      }
    }
  }
  if (command) {
    const plugin = LSPPlugin.get(view);
    if (plugin) {
      try {
        plugin.client.sync();
        await plugin.client.request<unknown, unknown>("workspace/executeCommand", {
          command: command.command,
          arguments: command.arguments ?? [],
        });
      } catch (e) {
        ok = false;
        toast(tl("Perintah aksi cepat gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
      }
    }
  }
  return ok;
}

/** Kumpulkan aksi cepat lokal + LSP di baris kursor dan tampilkan pemilih bila lebih dari satu. */
export async function openCodeActions(view: EditorView): Promise<"opened" | "applied" | "none"> {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const local = localCodeActions(view, line.from, line.to);
  const lsp = await requestLspActions(view);
  const items = dedupeActions([...local, ...lsp]);
  if (!items.length) {
    toast(tl("Tidak ada aksi cepat di posisi ini."));
    return "none";
  }
  // Always present Quick Pick for the AI fix action so clicking the lightbulb never hijacks straight into AI consent.
  const isSingleAiFix =
    items.length === 1 &&
    Boolean(items[0].local) &&
    (items[0].title === tl("Perbaiki dengan AI") || items[0].title === "Perbaiki dengan AI" || items[0].title === "Fix with AI");
  if (items.length === 1 && !isSingleAiFix) {
    await applyCodeAction(view, items[0]);
    return "applied";
  }
  const picked = await new Promise<number[] | null>((resolve) =>
    setState({
      quickPick: {
        items: items.map((it) => ({ label: it.title, description: it.kind ?? "" })),
        canPickMany: false,
        title: tl("Aksi cepat"),
        placeHolder: tl("Pilih aksi untuk dijalankan"),
        resolve,
      },
    })
  );
  if (!picked?.length) return "opened";
  const chosen = items[picked[0]];
  if (!chosen) return "opened";
  await applyCodeAction(view, chosen);
  return "applied";
}

/** Rapikan impor lewat aksi sumber `source.organizeImports` dari server bahasa. */
export async function organizeImports(view: EditorView): Promise<boolean> {
  const plugin = LSPPlugin.get(view);
  const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
  if (!plugin || (caps && !caps.codeActionProvider)) {
    toast(tl("Rapikan impor butuh server bahasa untuk berkas ini."));
    return false;
  }
  const sel = view.state.selection.main;
  const lineStart = view.state.doc.lineAt(sel.from).from;
  const lineEnd = view.state.doc.lineAt(sel.to).to;
  try {
    plugin.client.sync();
    const res = await plugin.client.request<unknown, unknown>("textDocument/codeAction", {
      textDocument: { uri: plugin.uri },
      range: { start: plugin.toPosition(lineStart), end: plugin.toPosition(lineEnd) },
      context: { diagnostics: [], triggerKind: 1, only: ["source.organizeImports"] },
    });
    const items = normalizeCodeActions(res);
    if (!items.length) {
      toast(tl("Server bahasa tidak menyediakan rapikan impor."));
      return false;
    }
    await applyCodeAction(view, items[0]);
    return true;
  } catch (e) {
    toast(tl("Rapikan impor gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
    return false;
  }
}

/** Keymap Mod+. untuk membuka aksi cepat di editor. */
export function codeActionsExtension(): Extension {
  return [
    Prec.highest(
      keymap.of([
        {
          key: "Mod-.",
          preventDefault: true,
          run: (view) => {
            void openCodeActions(view);
            return true;
          },
        },
      ])
    ),
  ];
}
