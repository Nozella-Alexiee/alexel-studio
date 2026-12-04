import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  GhostLruCache,
  buildAcceptAllTx,
  buildAcceptWordTx,
  clearGhostEffect,
  ghostCompleteExtension,
  ghostField,
  makeGhostCacheKey,
  setGhostEffect,
  takeNextWord,
} from "./ghostComplete";

describe("GhostLruCache", () => {
  it("evicts least recently used entries beyond maxSize", () => {
    const cache = new GhostLruCache(3);
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("c", "3");
    // Refresh 'a' so 'b' becomes oldest
    expect(cache.get("a")).toBe("1");
    cache.set("d", "4");
    expect(cache.size).toBe(3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
    expect(cache.get("d")).toBe("4");
  });
});

describe("takeNextWord", () => {
  it("accepts one logical word or token at a time including leading spaces", () => {
    expect(takeNextWord("const total = a + b;")).toEqual({ accepted: "const", rest: " total = a + b;" });
    expect(takeNextWord(" total = a + b;")).toEqual({ accepted: " total", rest: " = a + b;" });
    expect(takeNextWord(" = a + b;")).toEqual({ accepted: " =", rest: " a + b;" });
    expect(takeNextWord("\n  return total;")).toEqual({ accepted: "\n  ", rest: "return total;" });
    expect(takeNextWord("")).toEqual({ accepted: "", rest: "" });
  });
});

describe("makeGhostCacheKey", () => {
  it("scopes by filePath + prefix tail + suffix head", () => {
    const k1 = makeGhostCacheKey("a.ts", "const x = ", ";");
    const k2 = makeGhostCacheKey("b.ts", "const x = ", ";");
    const k3 = makeGhostCacheKey("a.ts", "const x = ", "\n");
    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
  });
});

describe("ghostField state transitions & acceptance commands", () => {
  const ext = () =>
    ghostCompleteExtension({
      isEnabled: () => true,
      getContext: () => ({ filePath: "demo.ts", language: "typescript" }),
      requestCompletion: async () => null,
    });

  it("sets, clears on edit/cursor move, and accepts full suggestion via buildAcceptAllTx", () => {
    let state = EditorState.create({
      doc: "const x = ",
      selection: { anchor: 10 },
      extensions: [ext()],
    });
    expect(state.field(ghostField)).toBeNull();
    expect(buildAcceptAllTx(state)).toBeNull();

    state = state.update({ effects: setGhostEffect.of({ pos: 10, text: "42;\nconsole.log(x);" }) }).state;
    expect(state.field(ghostField)).toEqual({ pos: 10, text: "42;\nconsole.log(x);" });

    // Moving cursor clears ghost suggestion
    const moved = state.update({ selection: { anchor: 5 } }).state;
    expect(moved.field(ghostField)).toBeNull();

    // Accepting full suggestion inserts text, moves cursor, and clears ghost state
    const tx = buildAcceptAllTx(state);
    expect(tx).not.toBeNull();
    const accepted = state.update(tx!).state;
    expect(accepted.doc.toString()).toBe("const x = 42;\nconsole.log(x);");
    expect(accepted.selection.main.head).toBe("const x = 42;\nconsole.log(x);".length);
    expect(accepted.field(ghostField)).toBeNull();
  });

  it("accepts next word iteratively via buildAcceptWordTx and keeps remaining ghost text", () => {
    let state = EditorState.create({
      doc: "return ",
      selection: { anchor: 7 },
      extensions: [ext()],
    });
    state = state.update({ effects: setGhostEffect.of({ pos: 7, text: "foo + bar" }) }).state;

    // 1st Mod-ArrowRight -> "foo"
    state = state.update(buildAcceptWordTx(state)!).state;
    expect(state.doc.toString()).toBe("return foo");
    expect(state.selection.main.head).toBe(10);
    expect(state.field(ghostField)).toEqual({ pos: 10, text: " + bar" });

    // 2nd Mod-ArrowRight -> " +"
    state = state.update(buildAcceptWordTx(state)!).state;
    expect(state.doc.toString()).toBe("return foo +");
    expect(state.field(ghostField)).toEqual({ pos: 12, text: " bar" });

    // 3rd Mod-ArrowRight -> " bar" and clears
    state = state.update(buildAcceptWordTx(state)!).state;
    expect(state.doc.toString()).toBe("return foo + bar");
    expect(state.field(ghostField)).toBeNull();
  });

  it("dismisses active suggestion via clearGhostEffect", () => {
    let state = EditorState.create({
      doc: "let a = ",
      selection: { anchor: 8 },
      extensions: [ext()],
    });
    state = state.update({ effects: setGhostEffect.of({ pos: 8, text: "1;" }) }).state;
    expect(state.field(ghostField)).not.toBeNull();
    state = state.update({ effects: clearGhostEffect.of(null) }).state;
    expect(state.field(ghostField)).toBeNull();
  });
});
