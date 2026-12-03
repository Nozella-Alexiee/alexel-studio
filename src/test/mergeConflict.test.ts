import { EditorState, type Extension } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyMergeConflictResolution,
  conflictReplacement,
  findMergeConflicts,
  hasMergeConflicts,
  mergeConflictAiResolver,
  mergeConflictExtension,
  mergeConflictField,
  nextConflictLine,
  resolveAllConflicts,
} from "../editor/mergeConflict";

function fakeView(doc: string, extraExt: Extension = []): { view: EditorView; getText: () => string } {
  let state = EditorState.create({
    doc,
    extensions: [mergeConflictExtension(), extraExt],
  });
  const view = {
    dom: { isConnected: true },
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  return { view, getText: () => state.doc.toString() };
}

class MockElement {
  tagName: string;
  className = "";
  textContent = "";
  type = "";
  disabled = false;
  isConnected = true;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: MockElement[] = [];
  listeners = new Map<string, ((e: Event) => void)[]>();
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  addEventListener(type: string, cb: (e: Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  append(...nodes: MockElement[]) {
    this.children.push(...nodes);
  }
  cloneNode() {
    const c = new MockElement(this.tagName.toLowerCase());
    c.className = this.className;
    c.textContent = this.textContent;
    return c;
  }
  click() {
    const ev = { preventDefault() {}, stopPropagation() {} } as unknown as Event;
    for (const cb of this.listeners.get("click") ?? []) cb(ev);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mergeConflict resolver", () => {
  it("mendeteksi blok konflik standar dan diff3 (|||||||)", () => {
    const sample = [
      "const a = 1;",
      "<<<<<<< HEAD",
      "const x = 'ours';",
      "const y = 2;",
      "======= ",
      "const x = 'theirs';",
      ">>>>>>> feat/x",
      "const mid = true;",
      "<<<<<<< HEAD",
      "b1",
      "||||||| merged common ancestors",
      "base",
      "=======",
      "b2",
      ">>>>>>> other",
    ].join("\n");

    expect(hasMergeConflicts(sample)).toBe(true);
    const blocks = findMergeConflicts(sample);
    expect(blocks).toHaveLength(2);

    expect(blocks[0]).toMatchObject({
      index: 0,
      startLine: 2,
      baseLine: null,
      sepLine: 5,
      endLine: 7,
      currentLabel: "HEAD",
      incomingLabel: "feat/x",
      currentText: "const x = 'ours';\nconst y = 2;",
      baseText: null,
      incomingText: "const x = 'theirs';",
    });

    expect(blocks[1]).toMatchObject({
      index: 1,
      startLine: 9,
      baseLine: 11,
      sepLine: 13,
      endLine: 15,
      currentText: "b1",
      baseText: "base",
      incomingText: "b2",
    });
  });

  it("mengabaikan blok tak lengkap dan mengulang deteksi bila ada <<<<<<< baru sebelum >>>>>>>", () => {
    const sample = [
      "<<<<<<< incomplete",
      "x",
      "<<<<<<< HEAD",
      "cur",
      "=======",
      "inc",
      ">>>>>>> feat",
      "<<<<<<< dangling",
      "only cur",
      "=======",
    ].join("\n");
    const blocks = findMergeConflicts(sample);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].currentText).toBe("cur");
    expect(blocks[0].incomingText).toBe("inc");
  });

  it("menyelesaikan Current, Incoming, Both, dan bagian kosong tanpa meninggalkan baris kosong sisa", () => {
    const sample = ["before", "<<<<<<< HEAD", "curLine", "=======", "incLine", ">>>>>>> feat", "after"].join("\n");
    const b = findMergeConflicts(sample)[0];

    const vCur = fakeView(sample);
    expect(applyMergeConflictResolution(vCur.view, b, "current")).toBe(true);
    expect(vCur.getText()).toBe("before\ncurLine\nafter");

    const vInc = fakeView(sample);
    expect(applyMergeConflictResolution(vInc.view, b, "incoming")).toBe(true);
    expect(vInc.getText()).toBe("before\nincLine\nafter");

    const vBoth = fakeView(sample);
    expect(applyMergeConflictResolution(vBoth.view, b, "both")).toBe(true);
    expect(vBoth.getText()).toBe("before\ncurLine\nincLine\nafter");

    // Bagian Current kosong di tengah file
    const emptyCur = ["before", "<<<<<<< HEAD", "=======", "inc", ">>>>>>> feat", "after"].join("\n");
    const bEmpty = findMergeConflicts(emptyCur)[0];
    expect(conflictReplacement(emptyCur, bEmpty, "current")).toEqual({ from: bEmpty.from, to: bEmpty.to + 1, insert: "" });
    const vEmptyMid = fakeView(emptyCur);
    applyMergeConflictResolution(vEmptyMid.view, bEmpty, "current");
    expect(vEmptyMid.getText()).toBe("before\nafter");

    // Bagian Current kosong di akhir file (EOF)
    const emptyEof = ["before", "<<<<<<< HEAD", "=======", "inc", ">>>>>>> feat"].join("\n");
    const vEmptyEof = fakeView(emptyEof);
    applyMergeConflictResolution(vEmptyEof.view, findMergeConflicts(emptyEof)[0], "current");
    expect(vEmptyEof.getText()).toBe("before");
  });

  it("resolveAllConflicts menangani beberapa blok berurutan termasuk hasil kosong", () => {
    const doc = [
      "<<<<<<< HEAD",
      "=======",
      "inc1",
      ">>>>>>> b",
      "<<<<<<< HEAD",
      "=======",
      "inc2",
      ">>>>>>> b",
    ].join("\n");
    const { view, getText } = fakeView(doc);
    expect(resolveAllConflicts(view, "current")).toBe(2);
    expect(getText()).toBe("");
    expect(hasMergeConflicts(getText())).toBe(false);
  });

  it("state field membangun dekorasi widget & baris untuk EditorState", () => {
    const doc = ["<<<<<<< HEAD", "a", "=======", "b", ">>>>>>> feat"].join("\n");
    const { view, getText } = fakeView(doc, [mergeConflictExtension({ onResolveWithAi: async () => "merged" })]);
    const field = view.state.field(mergeConflictField);
    expect(field.blocks).toHaveLength(1);
    expect(field.decorations.size).toBeGreaterThan(0);
    expect(view.state.facet(mergeConflictAiResolver)).toBeTypeOf("function");

    applyMergeConflictResolution(view, field.blocks[0], { text: "merged" });
    expect(getText()).toBe("merged");
    expect(view.state.field(mergeConflictField).blocks).toHaveLength(0);
  });

  it("navigasi nextConflictLine melompat antar blok dan wrap ke blok pertama", () => {
    const doc = [
      "line 1",
      "<<<<<<< HEAD",
      "a",
      "=======",
      "b",
      ">>>>>>> f",
      "line 7",
      "<<<<<<< HEAD",
      "c",
      "=======",
      "d",
      ">>>>>>> f",
    ].join("\n");
    expect(nextConflictLine(doc, 1)).toBe(2);
    expect(nextConflictLine(doc, 2)).toBe(8);
    expect(nextConflictLine(doc, 8)).toBe(2);
    expect(nextConflictLine("clean file", 1)).toBeNull();
  });

  it("widget toolbar merender 4 tombol (Current, Incoming, Both, Resolve with AI) dan memanggil callback AI", async () => {
    vi.stubGlobal("document", { createElement: (tag: string) => new MockElement(tag) });
    const doc = ["<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> feat"].join("\n");
    const aiSpy = vi.fn(async () => "ai-resolved");
    const { view, getText } = fakeView(doc, [mergeConflictExtension({ onResolveWithAi: aiSpy, filePath: "/repo/a.ts" })]);
    const iter = view.state.field(mergeConflictField).decorations.iter();
    let widgetDom: MockElement | null = null;
    while (iter.value) {
      const w = (iter.value.spec as { widget?: { toDOM: (v: EditorView) => MockElement } }).widget;
      if (w) {
        widgetDom = w.toDOM(view);
        break;
      }
      iter.next();
    }
    expect(widgetDom).not.toBeNull();
    const btns = widgetDom!.children.filter((c) => c.tagName === "BUTTON");
    expect(btns.map((b) => b.dataset.action)).toEqual(["current", "incoming", "both", "ai"]);
    btns[3].click();
    await vi.waitFor(() => expect(getText()).toBe("ai-resolved"));
    expect(aiSpy).toHaveBeenCalledWith(expect.objectContaining({ filePath: "/repo/a.ts", documentText: doc }));
  });

  it("widget tombol Current/Incoming/Both langsung mengubah dokumen dan mendukung undo CodeMirror", () => {
    vi.stubGlobal("document", { createElement: (tag: string) => new MockElement(tag) });
    const doc = ["top", "<<<<<<< HEAD", "x", "=======", "y", ">>>>>>> b", "bot"].join("\n");
    const { view, getText } = fakeView(doc, [history()]);
    const iter = view.state.field(mergeConflictField).decorations.iter();
    const w = (iter.value!.spec as { widget: { toDOM: (v: EditorView) => MockElement } }).widget;
    const btns = w.toDOM(view).children.filter((c) => c.tagName === "BUTTON");
    btns[1].click(); // incoming
    expect(getText()).toBe("top\ny\nbot");
    undo(view);
    expect(getText()).toBe(doc);
  });

  it("callback AI yang terlambat setelah blok diselesaikan manual tidak menimpa blok konflik berikutnya", async () => {
    vi.stubGlobal("document", { createElement: (tag: string) => new MockElement(tag) });
    const doc = [
      "<<<<<<< HEAD",
      "a1",
      "=======",
      "b1",
      ">>>>>>> feat",
      "mid",
      "<<<<<<< HEAD",
      "a2",
      "=======",
      "b2",
      ">>>>>>> feat",
    ].join("\n");
    let finishAi!: (s: string) => void;
    const aiSpy = vi.fn(() => new Promise<string>((r) => { finishAi = r; }));
    const { view, getText } = fakeView(doc, [mergeConflictExtension({ onResolveWithAi: aiSpy })]);
    const blocks = view.state.field(mergeConflictField).blocks;
    const iter = view.state.field(mergeConflictField).decorations.iter();
    const firstWidget = (iter.value!.spec as { widget: { toDOM: (v: EditorView) => MockElement } }).widget;
    const btns = firstWidget.toDOM(view).children.filter((c) => c.tagName === "BUTTON");

    btns[3].click(); // mulai AI pada blok 0
    expect(applyMergeConflictResolution(view, blocks[0], "current")).toBe(true); // user selesaikan blok 0 manual
    finishAi("stale-ai-result");
    await Promise.resolve();
    await Promise.resolve();

    // Blok 1 harus tetap utuh (tidak tertimpa "stale-ai-result")
    expect(getText()).toBe("a1\nmid\n<<<<<<< HEAD\na2\n=======\nb2\n>>>>>>> feat");
  });

  it("resolveAllConflicts menjaga seleksi di luar konflik dan ConflictActionWidget.eq mendeteksi perubahan baseText", () => {
    const doc = [
      "const keep = 1;",
      "<<<<<<< HEAD",
      "a",
      "||||||| base",
      "orig",
      "=======",
      "b",
      ">>>>>>> feat",
      "const tail = 2;",
    ].join("\n");
    const { view, getText } = fakeView(doc);
    view.dispatch({ selection: { anchor: doc.length } });
    expect(resolveAllConflicts(view, "incoming")).toBe(1);
    expect(getText()).toBe("const keep = 1;\nb\nconst tail = 2;");
    expect(view.state.doc.sliceString(view.state.selection.main.head - 1, view.state.selection.main.head)).toBe(";");
  });
});
