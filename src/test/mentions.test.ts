import { afterEach, describe, expect, it, vi } from "vitest";
import { formatProblems, parseMentions, parsePathMentions, resolveMentions } from "../claude/mentions";
import { api } from "../lib/ipc";
import { setState } from "../state/store";

afterEach(() => vi.restoreAllMocks());

describe("konteks @", () => {
  it("mengenali mention konteks, bukan path berkas", () => {
    expect(parseMentions("lihat @problems dan @terminal, lalu @problems lagi")).toEqual(["problems", "terminal"]);
    expect(parseMentions("@git-diff.")).toEqual(["git-diff"]);
    expect(parseMentions("@git-log dan @git-diff")).toEqual(["git-log", "git-diff"]);
    expect(parseMentions("buka @src/problems.ts dan email a@terminal")).toEqual([]);
    expect(parseMentions("@open-editors")).toEqual(["open-editors"]);
  });

  it("mengenali @path/to/file dan @folder pada parsePathMentions", () => {
    expect(parsePathMentions("lihat @src/app.ts, @src/claude/ dan @problems")).toEqual(["src/app.ts", "src/claude/"]);
    expect(parsePathMentions("email a@src/app.ts diabaikan")).toEqual([]);
    expect(parsePathMentions('@"dir with space/a.ts"')).toEqual(["dir with space/a.ts"]);
  });

  it("me-resolve @path/to/file, @folder, dan @git-log menjadi konteks nyata", async () => {
    setState({
      root: "/proj",
      extraRoots: [],
      git: { is_repo: true, root: "/proj", branch: "main", ahead: 0, behind: 0, files: [] },
    });
    vi.spyOn(api, "gitLog").mockResolvedValue([
      { sha: "abcdef123456", short: "abcdef1", subject: "feat: tambah worktree", author: "Alex", time_s: 1700000000, refs: "HEAD -> main" },
    ]);
    vi.spyOn(api, "pathKinds").mockImplementation(async (paths) =>
      paths.map((p) => (p === "/proj/src/app.ts" ? "file" : p === "/proj/src/claude" ? "dir" : null))
    );
    vi.spyOn(api, "readText").mockImplementation(async (p) => {
      if (p === "/proj/src/app.ts") return { content: "export const app = 1;\n", mtime_ms: 1, eol: "lf" };
      if (p === "/proj/src/claude/index.ts") return { content: "export const idx = true;\n", mtime_ms: 1, eol: "lf" };
      throw new Error("ENOENT");
    });
    vi.spyOn(api, "listDir").mockImplementation(async (d) =>
      d === "/proj/src/claude"
        ? [{ name: "index.ts", path: "/proj/src/claude/index.ts", is_dir: false, is_symlink: false }]
        : []
    );
    vi.spyOn(api, "listFiles").mockResolvedValue(["index.ts"]);

    const { tl } = await import("../i18n");
    const out = await resolveMentions("cek @git-log serta @src/app.ts @src/claude @pkg/missing @../outside");
    expect(out.map((x) => x.label)).toEqual([
      tl("Riwayat commit Git (@git-log)"),
      tl("Berkas {file}", { file: "src/app.ts (@src/app.ts)" }),
      tl("Folder {dir}", { dir: "src/claude (@src/claude)" }),
    ]);
    expect(out[0].body).toContain("abcdef1 feat: tambah worktree (Alex)");
    expect(out[1].body).toContain("export const app = 1;");
    expect(out[2].body).toContain("src/claude/index.ts");
    expect(out[2].body).toContain("export const idx = true;");
  });

  it("mendeduplikasi path mention dan melaporkan bukan repo git saat gitCommitContext gagal", async () => {
    setState({ root: "/proj-plain", extraRoots: [], git: null });
    vi.spyOn(api, "gitCommitContext").mockRejectedValue(new Error("not a git repository"));
    vi.spyOn(api, "pathKinds").mockImplementation(async (paths) => paths.map((p) => (p === "/proj-plain/src/a.ts" ? "file" : null)));
    vi.spyOn(api, "readText").mockResolvedValue({ content: "const x = 1;\n", mtime_ms: 1, eol: "lf" });

    const { tl } = await import("../i18n");
    const out = await resolveMentions("cek @git-diff serta @src/a.ts dan @./src/a.ts", { cwd: "/proj-plain" });
    expect(out).toHaveLength(2);
    expect(out[0].body).toBe(tl("(bukan repo git)"));
    expect(out[1].label).toBe(tl("Berkas {file}", { file: "src/a.ts (@src/a.ts)" }));
  });

  it("daftar masalah ringkas, error dulu", () => {
    const t = formatProblems(
      {
        "/p/a.ts": [{ line: 3, col: 1, message: "pakai let", severity: "warning", source: "lint" }],
        "/p/b.ts": [{ line: 1, col: 5, message: "tipe salah\n  detail", severity: "error" }],
      },
      "/p"
    );
    expect(t.split("\n")).toEqual(["b.ts:1:5 error tipe salah detail", "a.ts:3:1 warning pakai let (lint)"]);
  });
});
