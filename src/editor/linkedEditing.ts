// Linked editing for HTML/JSX/TSX/XML/Vue tags: editing an opening or closing tag name
// updates its balanced partner tag in the same atomic transaction (single-step undo).

import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, type Extension, type Text } from "@codemirror/state";
import { getState } from "../state/store";

const linkedAnno = Annotation.define<boolean>();

const LINKED_LANGS = new Set(["html", "xml", "vue", "js", "ts", "jsx", "tsx", "php"]);
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const TAG_AST_NODES = new Set(["TagName", "JSXIdentifier", "JSXMemberExpression", "OpenTag", "CloseTag", "JSXOpeningElement", "JSXClosingElement"]);

export interface TagToken {
  name: string;
  nameFrom: number;
  nameTo: number;
  close: boolean;
  selfClosing: boolean;
  end: number;
}

/** Parse opening/closing tags in `text` while skipping comments and quoted attribute strings. */
export function scanTags(text: string): TagToken[] {
  const tokens: TagToken[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    let j = lt + 1;
    let close = false;
    if (text[j] === "/") {
      close = true;
      j++;
    }
    const nameFrom = j;
    if (!/[A-Za-z_]/.test(text[j] ?? "")) {
      i = lt + 1;
      continue;
    }
    while (j < len && /[A-Za-z0-9_.:$-]/.test(text[j])) j++;
    const nameTo = j;
    const name = text.slice(nameFrom, nameTo);
    if (!close) {
      const prev = lt > 0 ? text[lt - 1] : "\n";
      if (/[A-Za-z0-9_$]/.test(prev)) {
        i = lt + 1;
        continue;
      }
    }
    let quote: string | null = null;
    let brace = 0;
    let foundEnd = -1;
    for (let k = j; k < len; k++) {
      const ch = text[k];
      if (quote) {
        if (ch === "\\") {
          k++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        brace++;
      } else if (ch === "}" && brace > 0) {
        brace--;
      } else if (ch === ">" && brace === 0) {
        foundEnd = k;
        break;
      } else if (ch === "<" && brace === 0) {
        break;
      }
    }
    if (foundEnd < 0) {
      i = lt + 1;
      continue;
    }
    const between = text.slice(nameTo, foundEnd).trimEnd();
    const selfClosing = !close && (between.endsWith("/") || VOID_TAGS.has(name.toLowerCase()));
    tokens.push({ name, nameFrom, nameTo, close, selfClosing, end: foundEnd + 1 });
    i = foundEnd + 1;
  }
  return tokens;
}

/** Find the matching opening/closing partner tag for `target` inside `doc`. */
export function findMatchingTagPartner(doc: Text, pos: number): { self: TagToken; partner: TagToken } | null {
  if (doc.length > 200_000) return null;
  const text = doc.toString();
  const tags = scanTags(text);
  const idx = tags.findIndex((t) => pos >= t.nameFrom && pos <= t.nameTo);
  if (idx < 0) return null;
  const self = tags[idx];
  if (self.selfClosing) return null;
  if (!self.close) {
    let depth = 0;
    for (let k = idx + 1; k < tags.length; k++) {
      const t = tags[k];
      if (t.name !== self.name || t.selfClosing) continue;
      if (!t.close) depth++;
      else if (depth === 0) return { self, partner: t };
      else depth--;
    }
  } else {
    let depth = 0;
    for (let k = idx - 1; k >= 0; k--) {
      const t = tags[k];
      if (t.name !== self.name || t.selfClosing) continue;
      if (t.close) depth++;
      else if (depth === 0) return { self, partner: t };
      else depth--;
    }
  }
  return null;
}

function isInMarkupTagNode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  if (!tree.length) return false;
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 0);
  for (let depth = 0; node && depth < 4; depth++, node = node.parent) {
    if (TAG_AST_NODES.has(node.name)) return true;
    if (node.name === "String" || node.name === "TemplateString" || node.name === "LineComment" || node.name === "BlockComment" || node.name === "TypeArgList" || node.name === "TypeParamList") {
      return false;
    }
  }
  return false;
}

/** Extension that mirrors user input/delete edits inside a tag name to its matching open/close tag atomically. */
export function linkedEditingExtension(langId: string): Extension {
  if (!LINKED_LANGS.has(langId)) return [];
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(linkedAnno) || getState().settings.linkedEditing === false) return tr;
    // Never mutate undo/redo/remote/sync transactions.
    if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return tr;
    const edits: { fromA: number; toA: number; inserted: string }[] = [];
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      edits.push({ fromA, toA, inserted: inserted.toString() });
    });
    if (edits.length !== 1) return tr;
    const e = edits[0];
    if (/[^A-Za-z0-9_.:$-]/.test(e.inserted)) return tr;
    if (!isInMarkupTagNode(tr.startState, e.fromA)) return tr;
    const match = findMatchingTagPartner(tr.startState.doc, e.fromA);
    if (!match) return tr;
    const { self, partner } = match;
    if (e.fromA < self.nameFrom || e.toA > self.nameTo) return tr;
    const offset = e.fromA - self.nameFrom;
    const span = e.toA - e.fromA;
    const pFrom = partner.nameFrom + offset;
    const pTo = pFrom + span;
    if (pTo > partner.nameTo) return tr;
    if (e.toA >= pFrom && e.fromA <= pTo) return tr;
    return [
      tr,
      {
        changes: { from: pFrom, to: pTo, insert: e.inserted },
        annotations: linkedAnno.of(true),
      },
    ];
  });
}
