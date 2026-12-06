import { describe, expect, it } from "vitest";
import { MENTIONS, parseMentions } from "../claude/mentions";

describe("Phase 2 @codebase and @memory mentions", () => {
  it("includes @codebase and @memory in MENTIONS catalog", () => {
    expect(MENTIONS.some((m) => m.id === "codebase")).toBe(true);
    expect(MENTIONS.some((m) => m.id === "memory")).toBe(true);
  });

  it("parses @codebase and @memory from prompts without duplicates", () => {
    expect(parseMentions("cek @codebase dan @memory lalu @codebase lagi")).toEqual(["codebase", "memory"]);
  });
});
