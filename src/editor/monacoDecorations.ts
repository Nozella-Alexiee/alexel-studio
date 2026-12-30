// Monaco editor decorations & interactive gutters:
// 1. Git diff gutter (+ / ~ / -) with clickable hunk menu (Stage / Revert / Compare)
// 2. Inline Git blame annotation at cursor line (hidden while document is unsaved/stale)
// 3. Test runner gutter (play glyph on test declarations; breakpoint toggle on other lines)
// 4. Inline merge conflict highlighting + clickable CodeLens (Accept Current | Incoming | Both)

import type * as Monaco from "monaco-editor";
import * as A from "../app/actions";
import { openMenu } from "../components/Overlays";
import { toggleBreakpoint } from "../debug/debug";
import { tl } from "../i18n";
import { hunkAtLine, hunkPatch, lineChanges } from "../lib/diff";
import { api, errMsg } from "../lib/ipc";
import type { BlameInfo } from "../lib/types";
import { getState, toast } from "../state/store";
import { blameText } from "./blame";
import * as docs from "./documents";
import { conflictReplacement, findMergeConflicts, type MergeConflictBlock, type MergeConflictChoice } from "./mergeConflict";
import { monaco } from "./monacoSetup";
import { detectTestAtLine, isTestFilePath } from "./testGutter";

function relTo(root: string, path: string): string | null {
  const r = root.replace(/[\\/]+$/, "");
  if (!path.startsWith(r + "/") && !path.startsWith(r + "\\")) return null;
  return path.slice(r.length + 1).replace(/\\/g, "/");
}

// ---------- Pure helpers (exported for unit tests) ----------

export function buildGitGutterDecorations(head: string | null | undefined, current: string, lineCount: number): Monaco.editor.IModelDeltaDecoration[] {
  if (typeof head !== "string" || lineCount < 1) return [];
  const changes = lineChanges(head, current);
  const out: Monaco.editor.IModelDeltaDecoration[] = [];
  for (const c of changes) {
    if (c.type === "del") {
      const ln = Math.min(Math.max(c.at, 1), lineCount);
      out.push({
        range: { startLineNumber: ln, startColumn: 1, endLineNumber: ln, endColumn: 1 },
        options: { linesDecorationsClassName: "monaco-git-del" },
      });
    } else {
      const from = Math.min(Math.max(c.from, 1), lineCount);
      const to = Math.min(Math.max(c.to, from), lineCount);
      out.push({
        range: { startLineNumber: from, startColumn: 1, endLineNumber: to, endColumn: 1 },
        options: { linesDecorationsClassName: c.type === "add" ? "monaco-git-add" : "monaco-git-mod" },
      });
    }
  }
  return out;
}

export function buildTestGutterLines(filePath: string, text: string): { line: number; name: string }[] {
  if (!isTestFilePath(filePath)) return [];
  const lines = text.split("\n");
  const docLike = {
    lines: lines.length,
    line: (n: number) => ({ text: lines[n - 1] ?? "" }),
  };
  const out: { line: number; name: string }[] = [];
  for (let i = 1; i <= lines.length; i++) {
    const name = detectTestAtLine(docLike, i);
    if (name) out.push({ line: i, name });
  }
  return out;
}

export function buildMergeConflictDecorations(text: string): Monaco.editor.IModelDeltaDecoration[] {
  const blocks = findMergeConflicts(text);
  const out: Monaco.editor.IModelDeltaDecoration[] = [];
  for (const b of blocks) {
    const addLine = (ln: number, className: string) =>
      out.push({
        range: { startLineNumber: ln, startColumn: 1, endLineNumber: ln, endColumn: 1 },
        options: { isWholeLine: true, className },
      });
    addLine(b.startLine, "monaco-mc-current-marker");
    const curEnd = (b.baseLine ?? b.sepLine) - 1;
    for (let ln = b.startLine + 1; ln <= curEnd; ln++) addLine(ln, "monaco-mc-current");
    if (b.baseLine !== null) {
      addLine(b.baseLine, "monaco-mc-base-marker");
      for (let ln = b.baseLine + 1; ln <= b.sepLine - 1; ln++) addLine(ln, "monaco-mc-base");
    }
    addLine(b.sepLine, "monaco-mc-sep-marker");
    for (let ln = b.sepLine + 1; ln <= b.endLine - 1; ln++) addLine(ln, "monaco-mc-incoming");
    addLine(b.endLine, "monaco-mc-incoming-marker");
  }
  return out;
}

export function buildMergeConflictLenses(modelUri: string, text: string): Monaco.languages.CodeLens[] {
  const blocks = findMergeConflicts(text);
  const lenses: Monaco.languages.CodeLens[] = [];
  for (const b of blocks) {
    const range = { startLineNumber: b.startLine, startColumn: 1, endLineNumber: b.startLine, endColumn: 1 };
    lenses.push(
      { range, command: { id: "alexel.mc.current", title: tl("Pakai Current"), arguments: [modelUri, b.index] } },
      { range, command: { id: "alexel.mc.incoming", title: tl("Pakai Incoming"), arguments: [modelUri, b.index] } },
      { range, command: { id: "alexel.mc.both", title: tl("Pakai Keduanya"), arguments: [modelUri, b.index] } }
    );
  }
  return lenses;
}

// ---------- Global Merge Conflict CodeLens registration ----------

function applyConflictChoice(uriStr: string, blockIndex: number, choice: MergeConflictChoice) {
  const uri = monaco.Uri.parse(uriStr);
  const model = monaco.editor.getModel(uri);
  if (!model || model.isDisposed()) return;
  const text = model.getValue();
  const block: MergeConflictBlock | undefined = findMergeConflicts(text)[blockIndex];
  if (!block) return;
  const spec = conflictReplacement(text, block, choice);
  const s = model.getPositionAt(spec.from);
  const e = model.getPositionAt(spec.to);
  model.pushEditOperations(
    [],
    [
      {
        range: {
          startLineNumber: s.lineNumber,
          startColumn: s.column,
          endLineNumber: e.lineNumber,
          endColumn: e.column,
        },
        text: spec.insert,
      },
    ],
    () => null
  );
}

function ensureMergeConflictCodeLens() {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelMergeConflictLens || typeof monaco.editor?.registerCommand !== "function") return;
  g.__alexelMergeConflictLens = true;
  monaco.editor.registerCommand("alexel.mc.current", (_acc, uriStr: string, idx: number) => applyConflictChoice(uriStr, idx, "current"));
  monaco.editor.registerCommand("alexel.mc.incoming", (_acc, uriStr: string, idx: number) => applyConflictChoice(uriStr, idx, "incoming"));
  monaco.editor.registerCommand("alexel.mc.both", (_acc, uriStr: string, idx: number) => applyConflictChoice(uriStr, idx, "both"));
  monaco.languages.registerCodeLensProvider("*", {
    provideCodeLenses(model) {
      const text = model.getValue();
      if (!text.includes("<<<<<<<")) return { lenses: [], dispose() {} };
      return { lenses: buildMergeConflictLenses(model.uri.toString(true), text), dispose() {} };
    },
  });
}

// ---------- Per-editor attachment & blame cache ----------

const blameCache = new Map<string, { info: BlameInfo | null; stale: boolean }>();
const blameLoading = new Set<string>();

interface AttachedController {
  group: number;
  refresh(opts?: { reloadBlame?: boolean }): void;
  dispose(): void;
}

const controllers = new Set<AttachedController>();

function openMonacoHunkMenu(editor: docs.EditorInstance, path: string, head: string, line: number, ev: MouseEvent) {
  const model = editor.getModel();
  if (!model || model.isDisposed()) return;
  const cur = model.getValue();
  const h = hunkAtLine(head, cur, line);
  if (!h) return;
  const repo = getState().git?.root || getState().root || "";
  const rel = relTo(repo, path);
  openMenu(ev, [
    {
      label: tl("Stage bagian ini"),
      disabled: !rel,
      run: async () => {
        if (model.isDisposed()) return;
        const live = model.getValue();
        const fresh = hunkAtLine(head, live, line);
        if (!fresh) return;
        try {
          await api.gitApplyPatch(repo, hunkPatch(rel!, head, live, fresh), true);
          toast(tl("Bagian di-stage"), "success");
          await A.refreshGit();
        } catch (e) {
          toast(errMsg(e), "error");
        }
      },
    },
    {
      label: tl("Kembalikan bagian ini"),
      run: () => {
        if (model.isDisposed()) return;
        const fresh = hunkAtLine(head, model.getValue(), line);
        if (!fresh) return;
        const lineCount = model.getLineCount();
        if (fresh.newLines.length) {
          const firstNum = fresh.newStart + 1;
          const lastNum = fresh.newStart + fresh.newLines.length;
          if (firstNum < 1 || lastNum > lineCount) return;
          const hasNext = !fresh.oldLines.length && lastNum < lineCount;
          model.pushEditOperations(
            [],
            [
              {
                range: {
                  startLineNumber: firstNum,
                  startColumn: 1,
                  endLineNumber: hasNext ? lastNum + 1 : lastNum,
                  endColumn: hasNext ? 1 : model.getLineMaxColumn(lastNum),
                },
                text: fresh.oldLines.join("\n"),
              },
            ],
            () => null
          );
        } else {
          const targetNum = Math.min(Math.max(1, fresh.newStart + 1), lineCount);
          const beforeEnd = fresh.newStart < lineCount;
          const col = beforeEnd ? 1 : model.getLineMaxColumn(lineCount);
          const text = beforeEnd ? `${fresh.oldLines.join("\n")}\n` : `\n${fresh.oldLines.join("\n")}`;
          model.pushEditOperations(
            [],
            [
              {
                range: { startLineNumber: targetNum, startColumn: col, endLineNumber: targetNum, endColumn: col },
                text,
              },
            ],
            () => null
          );
        }
      },
    },
    {
      label: tl("Lihat perubahan berkas"),
      run: () =>
        void import("../panels/compare").then((m) =>
          m.openCompare({
            title: rel ?? path,
            filename: path,
            leftLabel: "HEAD",
            rightLabel: tl("Sekarang"),
            left: head,
            right: model.getValue(),
          })
        ),
    },
  ]);
}

function loadBlameFor(path: string, onLoaded: () => void) {
  if (!getState().settings.gitBlame || !getState().git?.is_repo || blameLoading.has(path)) return;
  blameLoading.add(path);
  void api
    .gitBlame(path)
    .catch(() => null)
    .then((info) => {
      blameLoading.delete(path);
      blameCache.set(path, { info, stale: false });
      onLoaded();
    });
}

export function attachMonacoDecorations(editor: docs.EditorInstance, group: number): () => void {
  ensureMergeConflictCodeLens();
  const gitCol = editor.createDecorationsCollection([]);
  const blameCol = editor.createDecorationsCollection([]);
  const testCol = editor.createDecorationsCollection([]);
  const mcCol = editor.createDecorationsCollection([]);

  let timer = 0;
  let modelSub: Monaco.IDisposable | null = null;
  let currentPath: string | null = null;

  const updateBlame = () => {
    const model = editor.getModel();
    const path = docs.shownPath(group);
    const pos = editor.getPosition();
    if (!model || model.isDisposed() || !path || !pos || !getState().settings.gitBlame) {
      blameCol.clear();
      return;
    }
    const cached = blameCache.get(path);
    if (!cached) {
      blameCol.clear();
      loadBlameFor(path, updateBlame);
      return;
    }
    if (cached.stale || !cached.info) {
      blameCol.clear();
      return;
    }
    const text = blameText(cached.info, pos.lineNumber);
    if (!text) {
      blameCol.clear();
      return;
    }
    const maxCol = model.getLineMaxColumn(pos.lineNumber);
    blameCol.set([
      {
        range: { startLineNumber: pos.lineNumber, startColumn: maxCol, endLineNumber: pos.lineNumber, endColumn: maxCol },
        options: {
          after: {
            content: `   ${text}`,
            inlineClassName: "monaco-blame-inline",
          },
        },
      },
    ]);
  };

  const updateAll = (opts?: { reloadBlame?: boolean }) => {
    const model = editor.getModel();
    const path = docs.shownPath(group);
    if (!model || model.isDisposed() || !path) {
      gitCol.clear();
      blameCol.clear();
      testCol.clear();
      mcCol.clear();
      return;
    }
    const doc = docs.getDoc(path);
    const text = model.getValue();
    const lineCount = model.getLineCount();

    gitCol.set(buildGitGutterDecorations(doc?.head, text, lineCount));

    const testLines = buildTestGutterLines(path, text);
    testCol.set(
      testLines.map((t) => ({
        range: { startLineNumber: t.line, startColumn: 1, endLineNumber: t.line, endColumn: 1 },
        options: {
          glyphMarginClassName: "monaco-test-play-glyph",
          glyphMarginHoverMessage: { value: tl("Jalankan test: {name}", { name: t.name }) },
        },
      }))
    );

    mcCol.set(buildMergeConflictDecorations(text));

    if (opts?.reloadBlame) {
      blameCache.delete(path);
    }
    updateBlame();
  };

  const bindModel = () => {
    modelSub?.dispose();
    modelSub = null;
    currentPath = docs.shownPath(group);
    const model = editor.getModel();
    if (model && !model.isDisposed()) {
      modelSub = model.onDidChangeContent(() => {
        if (currentPath) {
          const cached = blameCache.get(currentPath);
          if (cached) blameCache.set(currentPath, { ...cached, stale: true });
        }
        clearTimeout(timer);
        timer = window.setTimeout(() => updateAll(), 220);
      });
    }
    updateAll();
  };

  const modelChangedSub = editor.onDidChangeModel(bindModel);
  const posSub = editor.onDidChangeCursorPosition(() => updateBlame());
  const mouseSub = editor.onMouseDown((e) => {
    const path = docs.shownPath(group);
    const model = editor.getModel();
    const line = e.target.position?.lineNumber;
    if (!path || !model || !line) return;

    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
      const head = docs.getDoc(path)?.head;
      if (typeof head === "string" && hunkAtLine(head, model.getValue(), line)) {
        openMonacoHunkMenu(editor, path, head, line, e.event.browserEvent);
      }
      return;
    }

    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
      const tests = buildTestGutterLines(path, model.getValue());
      const hit = tests.find((t) => t.line === line);
      if (hit && !e.event.altKey && !e.event.shiftKey) {
        const root = getState().root;
        if (!root) return;
        void api
          .testRun(root, { filePath: path, testName: hit.name })
          .then((res) => toast(`${hit.name}: ${res.passed} lulus, ${res.failed} gagal`, res.failed ? "error" : "success"))
          .catch((err) => toast(errMsg(err), "error"));
        return;
      }
      toggleBreakpoint(path, line);
    }
  });

  bindModel();

  const ctrl: AttachedController = {
    group,
    refresh: (opts) => updateAll(opts),
    dispose: () => {
      clearTimeout(timer);
      modelSub?.dispose();
      modelChangedSub.dispose();
      posSub.dispose();
      mouseSub.dispose();
      gitCol.clear();
      blameCol.clear();
      testCol.clear();
      mcCol.clear();
      controllers.delete(ctrl);
    },
  };
  controllers.add(ctrl);
  return ctrl.dispose;
}

export function refreshMonacoDecorations(path?: string, opts?: { reloadBlame?: boolean }): void {
  for (const c of controllers) {
    if (!path || docs.shownPath(c.group) === path) {
      c.refresh(opts);
    }
  }
}
