import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { Columns2, Rows2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { designById } from "../design/designs";
import { languageFor } from "../editor/languages";
import { alexelEditorThemeFor } from "../editor/theme";
import { tl } from "../i18n";
import { useStore } from "../state/store";

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string;
}

function cleanDiffPath(p: string): string {
  const s = p.trim();
  if (s.startsWith("\"") && s.endsWith("\"") && s.length >= 2) return s.slice(1, -1);
  return s;
}

export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const startIdx = diffText.search(/^diff --git /m);
  if (startIdx < 0) return [];
  const body = diffText.slice(startIdx);
  const chunks = body.split(/^diff --git /m).filter((c) => c.trim());
  const out: DiffFile[] = [];
  for (const chunk of chunks) {
    const firstLine = (chunk.split(/\r?\n/, 1)[0] ?? "").trim();
    const plusM = /^\+\+\+ (?:b\/|"b\/)?(.+?)(?:"?)$/m.exec(chunk);
    const minusM = /^--- (?:a\/|"a\/)?(.+?)(?:"?)$/m.exec(chunk);
    const renameToM = /^rename to (.+)$/m.exec(chunk);
    const renameFromM = /^rename from (.+)$/m.exec(chunk);
    const plusPath = plusM?.[1] ? cleanDiffPath(plusM[1]) : "";
    const minusPath = minusM?.[1] ? cleanDiffPath(minusM[1]) : "";
    const samePairM = /^a\/(.+) b\/\1$/.exec(firstLine);
    const pairM = samePairM ? null : /^(?:"a\/(.+?)"|a\/(.+?)) (?:"b\/(.+?)"|b\/(.+?))$/.exec(firstLine);
    const headerPath = samePairM
      ? samePairM[1]
      : (pairM?.[3] ?? pairM?.[4] ?? pairM?.[1] ?? pairM?.[2] ?? "");
    const rawPath =
      (plusPath && plusPath !== "/dev/null" ? plusPath : "") ||
      (minusPath && minusPath !== "/dev/null" ? minusPath : "") ||
      (renameToM?.[1] ? cleanDiffPath(renameToM[1]) : "") ||
      (renameFromM?.[1] ? cleanDiffPath(renameFromM[1]) : "") ||
      (headerPath ? cleanDiffPath(headerPath) : "") ||
      "unknown";
    let additions = 0;
    let deletions = 0;
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    out.push({ path: rawPath, additions, deletions, patch: `diff --git ${chunk}` });
  }
  return out;
}

export interface ReconstructedDiff {
  original: string;
  modified: string;
  isBinary: boolean;
}

/** Reconstruct before/after text buffers from a unified diff patch for @codemirror/merge rendering. */
export function reconstructBeforeAfter(patch: string): ReconstructedDiff {
  if (!patch.trim()) return { original: "", modified: "", isBinary: false };
  if (/^(?:Binary files .* differ|GIT binary patch)$/m.test(patch)) {
    return { original: "", modified: "", isBinary: true };
  }
  const origLines: string[] = [];
  const modLines: string[] = [];
  let inHunk = false;
  let hunkCount = 0;

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@ ")) {
      if (hunkCount > 0) {
        origLines.push("");
        modLines.push("");
      }
      inHunk = true;
      hunkCount++;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("diff --git ")) break;
    if (line.startsWith("\\ No newline")) continue;
    if (line.startsWith("-")) {
      origLines.push(line.slice(1));
    } else if (line.startsWith("+")) {
      modLines.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      const content = line.slice(1);
      origLines.push(content);
      modLines.push(content);
    } else if (line === "") {
      origLines.push("");
      modLines.push("");
    }
  }

  if (hunkCount === 0) {
    return { original: "", modified: "", isBinary: false };
  }
  return {
    original: origLines.join("\n"),
    modified: modLines.join("\n"),
    isBinary: false,
  };
}

export function CodeDiffView({
  filePath,
  patch,
  original,
  modified,
  defaultMode = "unified",
  maxHeight,
}: {
  filePath: string;
  patch?: string;
  original?: string;
  modified?: string;
  defaultMode?: "unified" | "split";
  maxHeight?: number | string;
}) {
  const [mode, setMode] = useState<"unified" | "split">(defaultMode);
  const design = useStore((s) => s.settings.design);
  const isDark = designById(design).scheme === "dark";
  const hostRef = useRef<HTMLDivElement>(null);

  const buffers = useMemo<ReconstructedDiff>(() => {
    if (original !== undefined && modified !== undefined) {
      return { original, modified, isBinary: false };
    }
    return reconstructBeforeAfter(patch ?? "");
  }, [patch, original, modified]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || buffers.isBinary) return;
    el.innerHTML = "";
    const langA = new Compartment();
    const langB = new Compartment();
    const baseExts = [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(), alexelEditorThemeFor(isDark)];

    let alive = true;
    let destroy: () => void;

    if (mode === "split") {
      const mv = new MergeView({
        a: { doc: buffers.original, extensions: [...baseExts, langA.of([])] },
        b: { doc: buffers.modified, extensions: [...baseExts, langB.of([])] },
        parent: el,
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: { margin: 3, minSize: 6 },
      });
      void languageFor(filePath)
        .load()
        .then((lang) => {
          if (!alive) return;
          mv.a.dispatch({ effects: langA.reconfigure(lang) });
          mv.b.dispatch({ effects: langB.reconfigure(lang) });
        })
        .catch(() => {});
      destroy = () => mv.destroy();
    } else {
      const view = new EditorView({
        state: EditorState.create({
          doc: buffers.modified,
          extensions: [
            ...baseExts,
            langA.of([]),
            unifiedMergeView({
              original: buffers.original,
              highlightChanges: true,
              gutter: true,
              mergeControls: false,
            }),
          ],
        }),
        parent: el,
      });
      void languageFor(filePath)
        .load()
        .then((lang) => {
          if (!alive) return;
          view.dispatch({ effects: langA.reconfigure(lang) });
        })
        .catch(() => {});
      destroy = () => view.destroy();
    }

    return () => {
      alive = false;
      destroy();
    };
  }, [buffers, filePath, mode, isDark]);

  if (buffers.isBinary) {
    return <div className="hint pad">{tl("(berkas biner atau kosong)")}</div>;
  }

  return (
    <div className="codediff-wrap" style={maxHeight ? { maxHeight } : undefined}>
      <div className="codediff-bar">
        <span className="hint mono">{filePath}</span>
        <span className="spacer" />
        <button
          type="button"
          className={`chip ${mode === "unified" ? "is-on" : ""}`}
          onClick={() => setMode("unified")}
        >
          <Rows2 size={11} aria-hidden /> {tl("Unified")}
        </button>
        <button
          type="button"
          className={`chip ${mode === "split" ? "is-on" : ""}`}
          onClick={() => setMode("split")}
        >
          <Columns2 size={11} aria-hidden /> {tl("Side-by-Side")}
        </button>
      </div>
      <div ref={hostRef} className="codediff-host" />
    </div>
  );
}
