// Monaco language providers backed by the VS Code-compatible Extension Host:
// CodeLens, inlay hints, document highlights, links (http/https only), folding ranges,
// document colors, and inline ghost-text completions.

import type * as Monaco from "monaco-editor";
import { fileUri, uriToPath } from "../editor/lsp";
import { hostCall } from "./client";
import { hostProviders } from "./features";

interface JPos {
  l: number;
  c: number;
}
interface JRange {
  s: JPos;
  e: JPos;
}
interface Lens {
  range: JRange;
  title: string;
  command: string;
  arguments?: unknown[];
}
interface Hint {
  pos: JPos;
  label: string;
  left: boolean;
  right: boolean;
}
interface Link {
  range: JRange;
  target: string;
}
interface HostColor {
  range: JRange;
  r: number;
  g: number;
  b: number;
  a: number;
}
interface GhostResult {
  text: string;
  range: JRange | null;
  command?: { command: string; arguments?: unknown[] };
}

function modelFilePath(model: Monaco.editor.ITextModel): string {
  return model.uri.scheme === "file" ? uriToPath(model.uri.toString()) : "";
}

function toRange(r: JRange): Monaco.IRange {
  return {
    startLineNumber: Math.max(1, r.s.l + 1),
    startColumn: Math.max(1, r.s.c + 1),
    endLineNumber: Math.max(1, r.e.l + 1),
    endColumn: Math.max(1, r.e.c + 1),
  };
}

function toJRange(r: Monaco.IRange): JRange {
  return {
    s: { l: Math.max(0, r.startLineNumber - 1), c: Math.max(0, r.startColumn - 1) },
    e: { l: Math.max(0, r.endLineNumber - 1), c: Math.max(0, r.endColumn - 1) },
  };
}

function toJPos(p: Monaco.IPosition): JPos {
  return { l: Math.max(0, p.lineNumber - 1), c: Math.max(0, p.column - 1) };
}

function normChannel(v: number): number {
  const n = Number.isFinite(v) ? v : 0;
  return Math.max(0, Math.min(1, n > 1 ? n / 255 : n));
}

function byte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function hex2(n: number): string {
  return n.toString(16).padStart(2, "0");
}

function stripCodicons(title: string): string {
  return title.replace(/\$\([\w-]+\)\s*/g, "").trim();
}

export function registerExtHostExtrasProviders(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelExtHostExtras) return;
  g.__alexelExtHostExtras = true;

  if (typeof monacoApi.editor?.registerCommand === "function") {
    monacoApi.editor.registerCommand("alexel.exthost.command", (_acc, id: string, args?: unknown[]) => {
      if (id) void hostCall("command/execute", { id, args: Array.isArray(args) ? args : [] }).catch(() => {});
    });
  }

  const langs = monacoApi.languages;
  if (!langs) return;

  if (typeof langs.registerCodeLensProvider === "function") {
    langs.registerCodeLensProvider("*", {
      async provideCodeLenses(model) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("codeLens", path).length) return { lenses: [], dispose() {} };
        const raw = await hostCall<Lens[]>("provide", { kind: "codeLens", uri: fileUri(path) }).catch(() => null);
        const lenses: Monaco.languages.CodeLens[] = (raw ?? []).slice(0, 300).map((l) => {
          const title = stripCodicons(l.title);
          return {
            range: toRange(l.range),
            command: {
              id: "alexel.exthost.command",
              title: title || l.title,
              arguments: [l.command, l.arguments ?? []],
            },
          };
        });
        return { lenses, dispose() {} };
      },
      resolveCodeLens: (_model, lens) => lens,
    });
  }

  if (typeof langs.registerInlayHintsProvider === "function") {
    langs.registerInlayHintsProvider("*", {
      async provideInlayHints(model, range) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("inlayHints", path).length) return { hints: [], dispose() {} };
        const raw = await hostCall<Hint[]>("provide", { kind: "inlayHints", uri: fileUri(path), range: toJRange(range) }).catch(() => null);
        const hints: Monaco.languages.InlayHint[] = (raw ?? []).slice(0, 2000).map((h) => ({
          position: { lineNumber: Math.max(1, h.pos.l + 1), column: Math.max(1, h.pos.c + 1) },
          label: h.label,
          paddingLeft: h.left,
          paddingRight: h.right,
        }));
        return { hints, dispose() {} };
      },
    });
  }

  if (typeof langs.registerDocumentHighlightProvider === "function") {
    langs.registerDocumentHighlightProvider("*", {
      async provideDocumentHighlights(model, position) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("documentHighlight", path).length) return [];
        const raw = await hostCall<{ range: JRange }[]>("provide", { kind: "documentHighlight", uri: fileUri(path), pos: toJPos(position) }).catch(() => null);
        return (raw ?? []).map((x) => ({ range: toRange(x.range) }));
      },
    });
  }

  if (typeof langs.registerLinkProvider === "function") {
    langs.registerLinkProvider("*", {
      async provideLinks(model) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("documentLink", path).length) return { links: [] };
        const raw = await hostCall<Link[]>("provide", { kind: "documentLink", uri: fileUri(path) }).catch(() => null);
        // Zero-Trust: only expose http/https links so registerLinkOpener enforces safe external opens.
        const links: Monaco.languages.ILink[] = (raw ?? [])
          .filter((l) => typeof l.target === "string" && /^https?:\/\//i.test(l.target))
          .map((l) => ({ range: toRange(l.range), url: l.target }));
        return { links };
      },
    });
  }

  if (typeof langs.registerFoldingRangeProvider === "function") {
    langs.registerFoldingRangeProvider("*", {
      async provideFoldingRanges(model) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("foldingRange", path).length) return [];
        const raw = await hostCall<{ start: number; end: number }[]>("provide", { kind: "foldingRange", uri: fileUri(path) }).catch(() => null);
        return (raw ?? [])
          .filter((f) => Number.isFinite(f.start) && Number.isFinite(f.end) && f.end > f.start)
          .map((f) => ({ start: Math.max(1, f.start + 1), end: Math.max(1, f.end + 1) }));
      },
    });
  }

  if (typeof langs.registerColorProvider === "function") {
    langs.registerColorProvider("*", {
      async provideDocumentColors(model) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("color", path).length) return [];
        const raw = await hostCall<HostColor[]>("provide", { kind: "color", uri: fileUri(path) }).catch(() => null);
        return (raw ?? []).map((c) => ({
          range: toRange(c.range),
          color: {
            red: normChannel(c.r),
            green: normChannel(c.g),
            blue: normChannel(c.b),
            alpha: Math.max(0, Math.min(1, Number.isFinite(c.a) ? c.a : 1)),
          },
        }));
      },
      provideColorPresentations(_model, info) {
        const r = byte(info.color.red);
        const gCh = byte(info.color.green);
        const b = byte(info.color.blue);
        const a = Math.round(info.color.alpha * 100) / 100;
        const hex = `#${hex2(r)}${hex2(gCh)}${hex2(b)}${a < 1 ? hex2(byte(a)) : ""}`;
        const rgba = `rgba(${r}, ${gCh}, ${b}, ${a})`;
        return [{ label: rgba }, { label: hex }];
      },
    });
  }

  if (typeof langs.registerInlineCompletionsProvider === "function") {
    langs.registerInlineCompletionsProvider("*", {
      async provideInlineCompletions(model, position) {
        const path = modelFilePath(model);
        if (!path || !hostProviders("inlineCompletion", path).length) return { items: [] };
        const res = await hostCall<GhostResult | null>("provide", { kind: "inlineCompletion", uri: fileUri(path), pos: toJPos(position) }).catch(() => null);
        if (!res?.text) return { items: [] };
        const item: Monaco.languages.InlineCompletion = {
          insertText: res.text,
          range: res.range ? toRange(res.range) : undefined,
          command: res.command?.command
            ? {
                id: "alexel.exthost.command",
                title: "",
                arguments: [res.command.command, res.command.arguments ?? []],
              }
            : undefined,
        };
        return { items: [item] };
      },
      disposeInlineCompletions() {},
    });
  }
}
