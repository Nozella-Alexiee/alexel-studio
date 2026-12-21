import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findRipgrep, REPLACE_TIMEOUT_MSG, replaceInFiles, searchProject } from "./search";
import type { Ctx } from "./util";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-${name}-`)));
const ctx = (dir: string): Ctx => ({ userData: dir, emit: () => {}, trash: async () => {}, reveal: () => {} });
const plain = { isRegex: false, caseSensitive: true, wholeWord: false };
const regex = { isRegex: true, caseSensitive: true, wholeWord: false };

describe("replaceInFiles", () => {
  it("mengganti teks biasa (tanpa pola $) dan regex dengan grup", async () => {
    const d = tmp("rep");
    const a = path.join(d, "a.txt");
    const b = path.join(d, "b.txt");
    fs.writeFileSync(a, "foo foo bar\n");
    fs.writeFileSync(b, "tidak ada\n");
    expect(await replaceInFiles(ctx(tmp("ud")), [a, b], "foo", "$&x", plain)).toBe(2);
    expect(fs.readFileSync(a, "utf8")).toBe("$&x $&x bar\n");
    expect(fs.readFileSync(b, "utf8")).toBe("tidak ada\n");
    expect(await replaceInFiles(ctx(tmp("ud")), [a], "(\\w+) bar", "[$1]", regex)).toBe(1);
    expect(fs.readFileSync(a, "utf8")).toBe("$&x $&[x]\n");
  });

  it("regex lambat dihentikan dengan galat jelas, main tidak beku, tidak ada berkas yang berubah", async () => {
    const d = tmp("rep-redos");
    const ok = path.join(d, "ok.txt");
    const slow = path.join(d, "slow.txt");
    fs.writeFileSync(ok, "aaa\n");
    fs.writeFileSync(slow, "a".repeat(40) + "!");
    const t0 = Date.now();
    await expect(replaceInFiles(ctx(tmp("ud")), [ok, slow], "(a+)+$", "x", regex, 500)).rejects.toThrow(REPLACE_TIMEOUT_MSG);
    expect(Date.now() - t0).toBeLessThan(5000);
    // Berkas pertama cocok tapi tidak boleh sudah ditulis: pengecekan selesai dulu sebelum ada penulisan.
    expect(fs.readFileSync(ok, "utf8")).toBe("aaa\n");
    expect(fs.readFileSync(slow, "utf8")).toBe("a".repeat(40) + "!");
  }, 15000);

  it("konsisten antara searchProject dan replaceInFiles untuk ^/$, CRLF (\\r\\n), dan empty-string match", async () => {
    const d = tmp("crlf-anchors");
    const f = path.join(d, "a.txt");
    const content = "foo one\r\n\r\nfoo two\r\nbar end\r\n";
    fs.writeFileSync(f, content);

    for (const useRipgrep of [true, false]) {
      if (useRipgrep && !findRipgrep()) continue;
      // ^foo di multi-baris CRLF
      const s1 = await searchProject(d, "^foo", { ...regex, useRipgrep });
      expect(s1.matches.map((m) => [m.line, m.col, m.len])).toEqual([
        [1, 1, 3],
        [3, 1, 3],
      ]);
      // end$ di CRLF
      const s2 = await searchProject(d, "end$", { ...regex, useRipgrep });
      expect(s2.matches.map((m) => [m.line, m.col, m.len])).toEqual([[4, 5, 3]]);
      // ^$ (baris kosong CRLF, tanpa baris kosong hantu di akhir berkas)
      const s3 = await searchProject(d, "^$", { ...regex, useRipgrep });
      expect(s3.matches.map((m) => [m.line, m.col, m.len])).toEqual([[2, 1, 0]]);
      // ^ (awal tiap baris)
      const s4 = await searchProject(d, "^", { ...regex, useRipgrep });
      expect(s4.matches.map((m) => m.line)).toEqual([1, 2, 3, 4]);
    }

    // replaceInFiles harus cocok jumlahnya dan mempertahankan \r\n
    expect(await replaceInFiles(ctx(tmp("ud")), [f], "^foo", "FOO", regex)).toBe(2);
    expect(fs.readFileSync(f, "utf8")).toBe("FOO one\r\n\r\nFOO two\r\nbar end\r\n");

    expect(await replaceInFiles(ctx(tmp("ud")), [f], "end$", "END", regex)).toBe(1);
    expect(fs.readFileSync(f, "utf8")).toBe("FOO one\r\n\r\nFOO two\r\nbar END\r\n");

    expect(await replaceInFiles(ctx(tmp("ud")), [f], "^$", "EMPTY", regex)).toBe(1);
    expect(fs.readFileSync(f, "utf8")).toBe("FOO one\r\nEMPTY\r\nFOO two\r\nbar END\r\n");

    // Empty-string regex match (a*) konsisten antara scan Node dan replace
    const g = path.join(d, "empty.txt");
    fs.writeFileSync(g, "bbb\r\n");
    const se = await searchProject(d, "a*", { ...regex, include: "empty.txt", useRipgrep: false });
    expect(se.matches).toHaveLength(4);
    expect(await replaceInFiles(ctx(tmp("ud")), [g], "a*", "X", regex)).toBe(4);
    expect(fs.readFileSync(g, "utf8")).toBe("XbXbXbX\r\n");
  });

  it("searchProject memakai biner ripgrep bawaan, mendukung glob include/exclude (*.tsx, !dist/**), dan kolom UTF-8 akurat", async () => {
    const rg = findRipgrep();
    const d = tmp("rg-glob");
    fs.mkdirSync(path.join(d, "src", "components"), { recursive: true });
    fs.mkdirSync(path.join(d, "out"), { recursive: true });
    fs.writeFileSync(path.join(d, "src", "App.tsx"), "const greet = 'ü🔑 needle';\n");
    fs.writeFileSync(path.join(d, "src", "components", "Btn.tsx"), "export const Btn = 'needle';\n");
    fs.writeFileSync(path.join(d, "src", "Btn.test.ts"), "const t = 'needle';\n");
    fs.writeFileSync(path.join(d, "out", "bundle.tsx"), "const b = 'needle';\n");

    for (const useRipgrep of rg ? [true, false] : [false]) {
      const r1 = await searchProject(d, "needle", { ...plain, include: "*.tsx, !out/**", useRipgrep });
      expect(r1.matches.map((m) => m.rel).sort()).toEqual(["src/App.tsx", "src/components/Btn.tsx"]);

      const r2 = await searchProject(d, "needle", { ...plain, include: "src/**/*.{tsx,ts}, !*.test.ts", useRipgrep });
      expect(r2.matches.map((m) => m.rel).sort()).toEqual(["src/App.tsx", "src/components/Btn.tsx"]);

      // Pastikan offset kolom UTF-16 benar meskipun ada karakter multi-byte UTF-8 & emoji
      const appHit = r1.matches.find((m) => m.rel === "src/App.tsx")!;
      expect(appHit.text.slice(appHit.col - 1, appHit.col - 1 + appHit.len)).toBe("needle");

      // Glob tak tertutup (*.{tsx) harus fallback bersih ke Node walker bukan mengembalikan kosong
      const partialBrace = await searchProject(d, "needle", { ...plain, include: "*.{tsx", useRipgrep });
      expect(partialBrace.matches.length).toBeGreaterThan(0);
    }
  });

  it("konsisten untuk $ di EOF tanpa newline, wholeWord berawalan simbol ($foo), dan truncation rg", async () => {
    const rg = findRipgrep();
    const d = tmp("rg-edge");
    fs.writeFileSync(path.join(d, "eof.txt"), "foo\r\nbar");
    fs.writeFileSync(path.join(d, "sym.txt"), "$foo x$foo $foobar\n");

    for (const useRipgrep of rg ? [true, false] : [false]) {
      const eofDollar = await searchProject(d, "$", { ...regex, include: "eof.txt", useRipgrep });
      expect(eofDollar.matches.map((m) => [m.line, m.col, m.len])).toEqual([
        [1, 4, 0],
        [2, 4, 0],
      ]);

      const symWord = await searchProject(d, "$foo", { isRegex: false, caseSensitive: true, wholeWord: true, include: "sym.txt", useRipgrep });
      expect(symWord.matches.map((m) => [m.line, m.col, m.len])).toEqual([[1, 1, 4]]);
    }

    if (rg) {
      const big = tmp("rg-trunc");
      fs.writeFileSync(path.join(big, "many.txt"), Array.from({ length: 3500 }, (_, i) => `needle ${i}`).join("\n") + "\n");
      const tr = await searchProject(big, "needle", { ...plain, useRipgrep: true });
      expect(tr.truncated).toBe(true);
      expect(tr.matches).toHaveLength(3000);
      expect(tr.files_searched).toBeGreaterThanOrEqual(1);
    }
  });
});
