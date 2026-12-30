import { describe, expect, it } from "vitest";
import { closeOtherTabs, togglePinTab } from "../app/actions";
import { hexRow } from "../editor/BinaryViews";
import { getState, setState } from "../state/store";

describe("hex", () => {
  it("formats a hex dump row", () => {
    const r = hexRow(new Uint8Array([0x41, 0x42, 0x00, 0xff]), 0);
    expect(r.off).toBe("00000000");
    expect(r.hex.startsWith("41 42 00 ff")).toBe(true);
    expect(r.ascii).toBe("AB..");
  });
});

describe("pinned tabs", () => {
  it("moves pinned tabs left and skips them in 'close other tabs'", async () => {
    const tab = (id: string) => ({ id, name: id, kind: "settings" as const, dirty: false, lang: "", preview: "code" as const });
    setState({ tabs: { a: tab("a"), b: tab("b"), c: tab("c") }, groups: [{ tabs: ["a", "b", "c"], active: "a" }], focusedGroup: 0 });
    togglePinTab("c");
    expect(getState().groups[0].tabs).toEqual(["c", "a", "b"]);
    await closeOtherTabs("a", 0);
    expect(getState().groups[0].tabs).toEqual(["c", "a"]);
    togglePinTab("c");
    expect(getState().tabs.c.pinned).toBe(false);
  });
});
