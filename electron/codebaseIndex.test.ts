import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractSymbols, getCodebaseIndexStats, indexWorkspace, invalidateCodebaseFile, searchCodebase, tokenizeCode } from "./codebaseIndex";

const temps: string[] = [];

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-cbidx-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("codebaseIndex (local BM25 + symbol index)", () => {
  it("tokenizes camelCase and snake_case identifiers", () => {
    expect(tokenizeCode("getUserAuthToken snake_case_fn")).toEqual(
      expect.arrayContaining(["get", "user", "auth", "token", "snake", "case", "fn"])
    );
  });

  it("extracts TypeScript and Markdown symbols", () => {
    const syms = extractSymbols("export async function verifySession(id: string) {}\nexport class AuthGuard {}\nexport interface TokenPayload {}", ".ts");
    expect(syms.map((s) => s.name)).toEqual(["verifySession", "AuthGuard", "TokenPayload"]);
    const mdSyms = extractSymbols("# Architecture\n## Auth Flow", ".md");
    expect(mdSyms.map((s) => s.name)).toEqual(["Architecture", "Auth Flow"]);
  });

  it("excludes .env and sensitive files and ranks relevant code via BM25", async () => {
    const ws = makeWorkspace();
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".env"), "OPENAI_API_KEY=sk-secret-value-never-index\n", "utf8");
    fs.writeFileSync(path.join(ws, "src/auth.ts"), "export function validateJwtToken(token: string) { return token.length > 10; }\n", "utf8");
    fs.writeFileSync(path.join(ws, "src/math.ts"), "export function addNumbers(a: number, b: number) { return a + b; }\n", "utf8");

    const stats = await indexWorkspace(ws, { force: true });
    expect(stats.files).toBe(2);
    expect(getCodebaseIndexStats(ws).indexed).toBe(true);

    const hits = await searchCodebase(ws, "validateJwtToken");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].rel).toBe("src/auth.ts");
    expect(hits.some((h) => h.rel === ".env")).toBe(false);

    const secretHits = await searchCodebase(ws, "OPENAI_API_KEY");
    expect(secretHits).toEqual([]);

    invalidateCodebaseFile(ws, path.join(ws, "src/math.ts"));
    expect(getCodebaseIndexStats(ws).files).toBe(1);
  });
});
