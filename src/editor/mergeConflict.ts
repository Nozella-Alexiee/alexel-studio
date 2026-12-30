// Pure 3-way Git merge conflict parser and text resolver for Monaco decorations and CodeLens.

export type MergeConflictChoice = "current" | "incoming" | "both";

export interface MergeConflictBlock {
  /** 0-based conflict block index within the document. */
  index: number;
  /** Full character range from start of `<<<<<<<` through end of `>>>>>>>`. */
  from: number;
  to: number;
  /** 1-based line numbers for each marker. */
  startLine: number;
  baseLine: number | null;
  sepLine: number;
  endLine: number;
  currentLabel: string;
  incomingLabel: string;
  currentFrom: number;
  currentTo: number;
  currentText: string;
  /** Common ancestor content when Git uses `merge.conflictstyle = diff3`. */
  baseText: string | null;
  incomingFrom: number;
  incomingTo: number;
  incomingText: string;
}

const START_RE = /^<{7}(?:\s(.*))?$/;
const BASE_RE = /^\|{7}(?:\s(.*))?$/;
const SEP_RE = /^={7}\s*$/;
const END_RE = /^>{7}(?:\s(.*))?$/;

interface IndexedLine {
  text: string;
  from: number;
  to: number;
}

function splitIndexed(raw: string): { normalized: string; lines: IndexedLine[] } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n");
  const lines: IndexedLine[] = [];
  let off = 0;
  for (const text of parts) {
    lines.push({ text, from: off, to: off + text.length });
    off += text.length + 1;
  }
  return { normalized, lines };
}

/** Detect all Git merge conflict blocks (`<<<<<<<` .. `=======` .. `>>>>>>>`) in text. */
export function findMergeConflicts(rawText: string): MergeConflictBlock[] {
  const { normalized, lines } = splitIndexed(rawText);
  const blocks: MergeConflictBlock[] = [];
  let startLine = -1;
  let currentLabel = "";
  let baseLine: number | null = null;
  let sepLine = -1;

  for (let ln = 1; ln <= lines.length; ln++) {
    const text = lines[ln - 1].text;
    const sm = START_RE.exec(text);
    if (sm) {
      startLine = ln;
      currentLabel = (sm[1] ?? "").trim();
      baseLine = null;
      sepLine = -1;
      continue;
    }
    if (startLine < 0) continue;

    if (sepLine < 0) {
      if (baseLine === null && BASE_RE.test(text)) {
        baseLine = ln;
        continue;
      }
      if (SEP_RE.test(text)) sepLine = ln;
      continue;
    }

    const em = END_RE.exec(text);
    if (em) {
      const startObj = lines[startLine - 1];
      const endObj = lines[ln - 1];
      const sepObj = lines[sepLine - 1];
      const curEndLine = (baseLine ?? sepLine) - 1;
      const currentFrom = startLine + 1 <= curEndLine ? lines[startLine].from : startObj.to;
      const currentTo = startLine + 1 <= curEndLine ? lines[curEndLine - 1].to : startObj.to;
      const currentText = startLine + 1 <= curEndLine ? normalized.slice(currentFrom, currentTo) : "";

      let baseText: string | null = null;
      if (baseLine !== null) {
        const baseEnd = sepLine - 1;
        baseText = baseLine + 1 <= baseEnd ? normalized.slice(lines[baseLine].from, lines[baseEnd - 1].to) : "";
      }

      const incStart = sepLine + 1;
      const incEnd = ln - 1;
      const incomingFrom = incStart <= incEnd ? lines[incStart - 1].from : sepObj.to;
      const incomingTo = incStart <= incEnd ? lines[incEnd - 1].to : sepObj.to;
      const incomingText = incStart <= incEnd ? normalized.slice(incomingFrom, incomingTo) : "";

      blocks.push({
        index: blocks.length,
        from: startObj.from,
        to: endObj.to,
        startLine,
        baseLine,
        sepLine,
        endLine: ln,
        currentLabel,
        incomingLabel: (em[1] ?? "").trim(),
        currentFrom,
        currentTo,
        currentText,
        baseText,
        incomingFrom,
        incomingTo,
        incomingText,
      });
      startLine = -1;
      baseLine = null;
      sepLine = -1;
    }
  }
  return blocks;
}

export function hasMergeConflicts(rawText: string): boolean {
  return findMergeConflicts(rawText).length > 0;
}

/** Compute document splice resolving one conflict block. */
export function conflictReplacement(
  rawText: string,
  block: MergeConflictBlock,
  choice: MergeConflictChoice | { text: string }
): { from: number; to: number; insert: string } {
  const normalized = rawText.replace(/\r\n/g, "\n");
  let insert: string;
  if (typeof choice === "object") {
    insert = choice.text.replace(/\r\n/g, "\n");
  } else if (choice === "current") {
    insert = block.currentText;
  } else if (choice === "incoming") {
    insert = block.incomingText;
  } else {
    insert = [block.currentText, block.incomingText].filter((s) => s.length > 0).join("\n");
  }

  if (insert === "") {
    if (block.to < normalized.length) return { from: block.from, to: block.to + 1, insert: "" };
    if (block.from > 0) return { from: block.from - 1, to: block.to, insert: "" };
  }
  return { from: block.from, to: block.to, insert };
}

/** Resolve all merge conflict blocks in `text` back-to-front. */
export function resolveAllConflictsText(text: string, choice: MergeConflictChoice): { text: string; count: number } {
  const normalized = text.replace(/\r\n/g, "\n");
  const initial = findMergeConflicts(normalized);
  if (!initial.length) return { text: normalized, count: 0 };
  let cur = normalized;
  for (let i = initial.length - 1; i >= 0; i--) {
    const b = findMergeConflicts(cur)[i];
    if (!b) continue;
    const spec = conflictReplacement(cur, b, choice);
    cur = cur.slice(0, spec.from) + spec.insert + cur.slice(spec.to);
  }
  return { text: cur, count: initial.length };
}

/** 1-based line number of the next conflict after `currentLine` (wraps to first). */
export function nextConflictLine(rawText: string, currentLine: number): number | null {
  const blocks = findMergeConflicts(rawText);
  if (!blocks.length) return null;
  const next = blocks.find((b) => b.startLine > currentLine);
  return (next ?? blocks[0]).startLine;
}

/** 1-based line number of the previous conflict before `currentLine` (wraps to last). */
export function prevConflictLine(rawText: string, currentLine: number): number | null {
  const blocks = findMergeConflicts(rawText);
  if (!blocks.length) return null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].startLine < currentLine) return blocks[i].startLine;
  }
  return blocks[blocks.length - 1].startLine;
}
