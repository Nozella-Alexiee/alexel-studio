// Monaco CodeLens provider for .http/.rest files: "Send request | cURL" above each request block.

import type * as Monaco from "monaco-editor";
import { uriToPath } from "../editor/lsp";
import { tl } from "../i18n";
import { parseHttpFile, type ParsedRequest } from "./parse";

export interface LensHandlers {
  send: (req: ParsedRequest, vars: Record<string, string>) => void;
  curl: (req: ParsedRequest, vars: Record<string, string>) => void;
}

const handlersByPath = new Map<string, LensHandlers>();
let monacoRef: typeof Monaco | null = null;
let lensEmitter: Monaco.Emitter<Monaco.languages.CodeLensProvider> | null = null;
let providerRef: Monaco.languages.CodeLensProvider | null = null;

/** Build Monaco CodeLens descriptors for every parsed request in an `.http` buffer. */
export function buildHttpCodeLenses(modelUri: string, text: string): Monaco.languages.CodeLens[] {
  const { requests } = parseHttpFile(text);
  const lenses: Monaco.languages.CodeLens[] = [];
  for (const r of requests) {
    const ln = Math.max(1, r.line);
    const range: Monaco.IRange = { startLineNumber: ln, startColumn: 1, endLineNumber: ln, endColumn: 1 };
    const nameSuffix = r.name ? ` @${r.name}` : "";
    lenses.push(
      {
        range,
        command: {
          id: "alexel.http.send",
          title: `▶ ${tl("Kirim request")}${nameSuffix}`,
          arguments: [modelUri, r.index],
        },
      },
      {
        range,
        command: {
          id: "alexel.http.curl",
          title: "cURL",
          arguments: [modelUri, r.index],
        },
      }
    );
  }
  return lenses;
}

function invokeHttpAction(kind: "send" | "curl", uriStr: string, index: number): void {
  const path = uriToPath(uriStr);
  const h = handlersByPath.get(path);
  if (!h || !monacoRef) return;
  const model = monacoRef.editor.getModel(monacoRef.Uri.parse(uriStr));
  if (!model || model.isDisposed()) return;
  const { vars, requests } = parseHttpFile(model.getValue());
  const r = requests[index];
  if (r) h[kind](r, vars);
}

function ensureHttpCodeLens(monacoApi: typeof Monaco): void {
  monacoRef = monacoApi;
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelHttpCodeLens || typeof monacoApi.languages?.registerCodeLensProvider !== "function") return;
  g.__alexelHttpCodeLens = true;

  if (typeof monacoApi.editor?.registerCommand === "function") {
    monacoApi.editor.registerCommand("alexel.http.send", (_acc, uriStr: string, idx: number) => invokeHttpAction("send", uriStr, idx));
    monacoApi.editor.registerCommand("alexel.http.curl", (_acc, uriStr: string, idx: number) => invokeHttpAction("curl", uriStr, idx));
  }

  lensEmitter = typeof monacoApi.Emitter === "function" ? new monacoApi.Emitter<Monaco.languages.CodeLensProvider>() : null;
  providerRef = {
    onDidChange: lensEmitter?.event,
    provideCodeLenses(model) {
      if (model.uri.scheme !== "file") return { lenses: [], dispose() {} };
      const path = uriToPath(model.uri.toString());
      if (!handlersByPath.has(path)) return { lenses: [], dispose() {} };
      return { lenses: buildHttpCodeLenses(model.uri.toString(), model.getValue()), dispose() {} };
    },
    resolveCodeLens: (_model, lens) => lens,
  };
  monacoApi.languages.registerCodeLensProvider("*", providerRef);
}

/** Attach or clear HTTP CodeLens handlers for a `.http` / `.rest` document path. */
export function registerHttpLensForPath(path: string, handlers: LensHandlers | null): () => void {
  if (handlers) handlersByPath.set(path, handlers);
  else handlersByPath.delete(path);
  if (typeof document !== "undefined") {
    void import("../editor/monacoSetup")
      .then(({ monaco }) => {
        ensureHttpCodeLens(monaco);
        if (providerRef) lensEmitter?.fire(providerRef);
      })
      .catch(() => {});
  }
  return () => {
    if (handlersByPath.get(path) === handlers) {
      handlersByPath.delete(path);
      if (providerRef) lensEmitter?.fire(providerRef);
    }
  };
}

/** Request at the given character offset. */
export function requestAt(text: string, pos: number): { req: ParsedRequest; vars: Record<string, string> } | null {
  const { vars, requests } = parseHttpFile(text);
  const req = requests.find((r) => pos >= r.from && pos <= r.to) ?? null;
  return req ? { req, vars } : null;
}
