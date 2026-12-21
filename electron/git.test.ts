import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as G from "./git";
import type { Ctx } from "./util";

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

async function repo(name: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-${name}-`)));
  await G.git(d, ["init", "-q", "-b", "main"], "init");
  await G.git(d, ["config", "user.email", "t@t"], "cfg");
  await G.git(d, ["config", "user.name", "t"], "cfg");
  await G.git(d, ["config", "commit.gpgsign", "false"], "cfg");
  // Runner Windows memakai core.autocrlf=true: isi berkas uji harus tetap LF.
  await G.git(d, ["config", "core.autocrlf", "false"], "cfg");
  return d;
}
const write = (d: string, f: string, s: string) => fs.writeFileSync(path.join(d, f), s);
const commit = (d: string, m: string) => G.git(d, ["commit", "-qam", m], "commit");
async function commitAll(d: string, m: string) {
  await G.git(d, ["add", "-A"], "add");
  await G.git(d, ["commit", "-qm", m], "commit");
}

describe.skipIf(!hasGit)("git lanjutan", () => {
  it("validRef menolak opsi, .. dan karakter terlarang namun mengizinkan akhiran revisi ~ dan ^", () => {
    for (const ok of ["main", "fitur/a-b", "v1.2.3", "HEAD~5", "main^1", "a~1", "HEAD~", "HEAD^", "origin/main~2^1"]) {
      expect(G.validRef(ok)).toBe(true);
    }
    for (const bad of ["-x", "a..b", "a b", "~1", "^1", "a~b", "a^x", "a~1/b", "x.lock", "x.lock~1", "a/", "a/~1", "@{u}", "a:b"]) {
      expect(G.validRef(bad)).toBe(false);
    }
  });

  it("stash push → list → pop", async () => {
    const d = await repo("stash");
    write(d, "a.txt", "1\n");
    await commitAll(d, "awal");
    write(d, "a.txt", "2\n");
    write(d, "baru.txt", "x");
    await G.gitStashPush(d, "coba", true);
    expect(fs.readFileSync(path.join(d, "a.txt"), "utf8")).toBe("1\n");
    expect(fs.existsSync(path.join(d, "baru.txt"))).toBe(false);
    const list = await G.gitStashList(d);
    expect(list[0].ref).toBe("stash@{0}");
    expect(list[0].message).toContain("coba");
    const r = await G.gitStashApply(d, "stash@{0}", true);
    expect(r.ok).toBe(true);
    expect(fs.readFileSync(path.join(d, "a.txt"), "utf8")).toBe("2\n");
    expect(await G.gitStashList(d)).toEqual([]);
    await expect(G.gitStashApply(d, "stash@{0}; rm", false)).rejects.toThrow();
  });

  it("merge konflik → opState → abort; cherry-pick & tag", async () => {
    const d = await repo("merge");
    write(d, "a.txt", "awal\n");
    await commitAll(d, "awal");
    await G.gitCheckout(d, "fitur", true);
    write(d, "a.txt", "fitur\n");
    await commit(d, "ubah di fitur");
    const fiturSha = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();
    await G.gitCheckout(d, "main", false);
    write(d, "a.txt", "main\n");
    await commit(d, "ubah di main");
    const r = await G.gitMerge(d, "fitur");
    expect(r.conflicts).toBe(true);
    expect(await G.gitOpState(d)).toEqual({ op: "merge", conflicts: 1 });
    expect((await G.gitOpContinue(d)).conflicts).toBe(true);
    await G.gitOpAbort(d);
    expect((await G.gitOpState(d)).op).toBe(null);
    expect(fs.readFileSync(path.join(d, "a.txt"), "utf8")).toBe("main\n");

    // cherry-pick berkas lain tanpa konflik
    await G.gitCheckout(d, "fitur", false);
    write(d, "b.txt", "b\n");
    await commitAll(d, "tambah b");
    const bSha = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();
    await G.gitCheckout(d, "main", false);
    expect((await G.gitCherryPick(d, bSha)).ok).toBe(true);
    expect(fs.existsSync(path.join(d, "b.txt"))).toBe(true);

    await G.gitTagCreate(d, "v1.0.0", null, "rilis");
    await G.gitTagCreate(d, "lama", fiturSha, "");
    expect((await G.gitTags(d)).map((t) => t.name).sort()).toEqual(["lama", "v1.0.0"]);
    await G.gitTagDelete(d, "lama");
    expect((await G.gitTags(d)).map((t) => t.name)).toEqual(["v1.0.0"]);

    await G.gitBranchRename(d, "fitur", "fitur2");
    await G.gitBranchDelete(d, "fitur2", true);
    expect((await G.gitBranches(d)).local).toEqual(["main"]);
  });

  it("rebase konflik lalu lanjut setelah diselesaikan", async () => {
    const d = await repo("rebase");
    write(d, "a.txt", "awal\n");
    await commitAll(d, "awal");
    await G.gitCheckout(d, "fitur", true);
    write(d, "a.txt", "fitur\n");
    await commit(d, "fitur");
    await G.gitCheckout(d, "main", false);
    write(d, "a.txt", "main\n");
    await commit(d, "main");
    await G.gitCheckout(d, "fitur", false);
    const r = await G.gitRebase(d, "main");
    expect(r.conflicts).toBe(true);
    expect((await G.gitOpState(d)).op).toBe("rebase");
    write(d, "a.txt", "gabung\n");
    await G.gitStage(d, ["a.txt"]);
    expect((await G.gitOpContinue(d)).ok).toBe(true);
    expect((await G.gitOpState(d)).op).toBe(null);
    const log = await G.gitLog(d, 5);
    expect(log.map((c) => c.subject)).toEqual(["fitur", "main", "awal"]);
    expect(log[0].parents.length).toBe(1);
  });

  it("apply patch satu bagian ke index; blame; show commit", async () => {
    const d = await repo("hunk");
    write(d, "a.txt", "1\n2\n3\n4\n5\n");
    await commitAll(d, "awal");
    write(d, "a.txt", "1\nDUA\n3\n4\nLIMA\n");
    const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -2,1 +2,1 @@\n-2\n+DUA\n";
    await G.gitApplyPatch(d, patch, true, false);
    const staged = await G.gitDiffFile(d, "a.txt", true);
    expect(staged).toContain("+DUA");
    expect(staged).not.toContain("+LIMA");
    await G.gitApplyPatch(d, patch, true, true);
    expect(await G.gitDiffFile(d, "a.txt", true)).toBe("");
    await expect(G.gitApplyPatch(d, "rm -rf /", true, false)).rejects.toThrow();

    const b = await G.gitBlame(path.join(d, "a.txt"));
    expect(b?.lines.length).toBe(5);
    expect(b?.commits[b.lines[0]].summary).toBe("awal");
    expect(b?.lines[1]).toBe("0000000000000000000000000000000000000000");

    const sha = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();
    const show = await G.gitShowCommit(d, sha);
    expect(show.text).toContain("awal");
    expect(show.text).toContain("+1");
  });

  it("checkout dengan nama yang sama dengan berkas tidak membuang perubahan berkas itu", async () => {
    const d = await repo("checkout");
    write(d, "fitur", "awal\n");
    await commitAll(d, "awal");
    write(d, "fitur", "belum disimpan ke git\n");
    await expect(G.gitCheckout(d, "fitur", false)).rejects.toThrow();
    expect(fs.readFileSync(path.join(d, "fitur"), "utf8")).toBe("belum disimpan ke git\n");
    await G.gitCheckout(d, "fitur", true);
    expect((await G.gitBranches(d)).current).toBe("fitur");
    expect(fs.readFileSync(path.join(d, "fitur"), "utf8")).toBe("belum disimpan ke git\n");
  });

  it("direktori untracked dir/: status normal, stage, discard ke trash, dan aman di head/index", async () => {
    const d = await repo("untracked-dir");
    write(d, "init.txt", "0\n");
    await commitAll(d, "awal");
    fs.mkdirSync(path.join(d, "baru", "sub"), { recursive: true });
    write(d, "baru/sub/file.ts", "export const x = 1;\n");

    const st = await G.gitStatus(d);
    expect(st.files).toEqual([
      expect.objectContaining({ path: "baru/", untracked: true, staged: false, unstaged: true }),
    ]);
    expect(await G.gitHeadContent(path.join(d, "baru/"))).toBeNull();
    expect(await G.gitHeadContent(path.join(d, "baru"))).toBeNull();
    expect(await G.gitShowIndex(d, "baru/")).toBeNull();
    expect(await G.gitDiffFile(d, "baru/", false)).toBe("");

    const trashed: string[] = [];
    const fakeCtx = { userData: d, emit: () => {}, reveal: () => {}, trash: async (p: string) => { trashed.push(p); fs.rmSync(p, { recursive: true, force: true }); } } as Ctx;
    await G.gitDiscard(fakeCtx, d, [], ["baru/"]);
    expect(trashed).toEqual([path.join(d, "baru")]);
    expect(fs.existsSync(path.join(d, "baru"))).toBe(false);

    fs.mkdirSync(path.join(d, "baru"), { recursive: true });
    write(d, "baru/a.ts", "1\n");
    await G.gitStage(d, ["baru/"]);
    expect((await G.gitStatus(d)).files).toEqual([
      expect.objectContaining({ path: "baru/a.ts", staged: true, untracked: false }),
    ]);
  });

  it("gitShowIndex membedakan HEAD, index (:0:file), dan working tree serta menangani berkas/folder terhapus", async () => {
    const d = await repo("index-head");
    fs.mkdirSync(path.join(d, "nested", "deep"), { recursive: true });
    write(d, "nested/deep/a.ts", "v1\n");
    write(d, "b.ts", "b1\n");
    await commitAll(d, "awal");

    // Modifikasi staged berbeda dari working tree
    write(d, "nested/deep/a.ts", "v2-staged\n");
    await G.gitStage(d, ["nested/deep/a.ts"]);
    write(d, "nested/deep/a.ts", "v3-worktree\n");

    expect(await G.gitHeadContent(path.join(d, "nested/deep/a.ts"), d)).toBe("v1\n");
    expect(await G.gitShowIndex(d, "nested/deep/a.ts")).toBe("v2-staged\n");
    expect(await G.gitIndex(d, "nested/deep/a.ts")).toBe("v2-staged\n");

    // Hapus berkas & seluruh foldernya dari disk, lalu stage penghapusan
    fs.rmSync(path.join(d, "nested"), { recursive: true, force: true });
    expect(await G.gitHeadContent(path.join(d, "nested/deep/a.ts"))).toBe("v1\n");
    await G.gitStage(d, ["nested/deep/a.ts"]);
    expect(await G.gitShowIndex(d, "nested/deep/a.ts")).toBeNull();
    expect(await G.gitHeadContent(path.join(d, "nested"), d)).toBeNull();

    // Berkas baru di-stage (belum ada di HEAD)
    write(d, "baru.ts", "hello\n");
    await G.gitStage(d, ["baru.ts"]);
    expect(await G.gitHeadContent(path.join(d, "baru.ts"), d)).toBeNull();
    expect(await G.gitShowIndex(d, "baru.ts")).toBe("hello\n");
  });

  it("gitCommit amend menolak jika belum ada HEAD dan berhasil jika sudah ada", async () => {
    const d = await repo("amend");
    expect(await G.gitHasHead(d)).toBe(false);
    await expect(G.gitCommit(d, "pesan", true)).rejects.toThrow(/Belum ada commit/);
    write(d, "a.txt", "1\n");
    await G.gitStage(d, ["a.txt"]);
    await G.gitCommit(d, "awal", false);
    expect(await G.gitHasHead(d)).toBe(true);
    await G.gitCommit(d, "awal-revisi", true);
    expect((await G.gitLog(d, 1))[0].subject).toBe("awal-revisi");
  });

  it("gitAutoCommitFile memakai fallback push -u saat branch belum punya upstream", async () => {
    const remote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nozel-bare-")));
    await G.git(remote, ["init", "--bare", "-q", "-b", "main"], "init bare");
    const d = await repo("autocommit");
    write(d, "a.txt", "v1\n");
    await commitAll(d, "awal");
    await G.git(d, ["remote", "add", "origin", remote], "remote add");

    write(d, "a.txt", "v2\n");
    const msg = await G.gitAutoCommitFile(d, path.join(d, "a.txt"), true);
    expect(msg).toMatch(/push berhasil/);
    // Upstream @{u} sekarang sudah terpasang dan commit sampai di remote
    const up = (await G.git(d, ["rev-parse", "--abbrev-ref", "@{u}"], "up")).trim();
    expect(up).toBe("origin/main");
    const remoteLog = await G.git(remote, ["log", "-n1", "--format=%s", "main"], "remote log");
    expect(remoteLog.trim()).toBe("auto: perbarui a.txt");

    // Detached HEAD saat push harus gagal dengan pesan jelas namun commit tetap aman
    await G.git(d, ["checkout", "--detach", "HEAD"], "detach");
    write(d, "a.txt", "v3\n");
    await expect(G.gitAutoCommitFile(d, path.join(d, "a.txt"), true)).rejects.toThrow(/detached HEAD/);
  });

  it("gitShowIndex & gitHeadContent toleran terhadap perbedaan symlink projectDir/file", async () => {
    const real = await repo("sym");
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), "nozel-syml-"));
    const link = path.join(linkParent, "repo-link");
    fs.symlinkSync(real, link);
    fs.mkdirSync(path.join(real, "sub"), { recursive: true });
    write(real, "sub/x.ts", "v1\n");
    await commitAll(real, "awal");
    write(real, "sub/x.ts", "v2\n");
    await G.gitStage(real, ["sub/x.ts"]);
    fs.rmSync(path.join(real, "sub"), { recursive: true, force: true });

    expect(await G.gitHeadContent(path.join(real, "sub/x.ts"), link)).toBe("v1\n");
    expect(await G.gitShowIndex(link, path.join(real, "sub/x.ts"))).toBe("v2\n");
    fs.rmSync(linkParent, { recursive: true, force: true });
  });

  it("gitCommitContext menyertakan preview isi berkas untracked di repo baru (tanpa rahasia/lockfile)", async () => {
    const d = await repo("fresh-ctx");
    write(d, "hello.ts", "export const greeting = 'halo';\n");
    write(d, ".env", "API_KEY=jangan-bocor\n");
    write(d, "package-lock.json", '{"lock":true}');
    const ctx = await G.gitCommitContext(d);
    expect(ctx.staged).toBe(false);
    expect(ctx.diff).toContain("hello.ts");
    expect(ctx.diff).toContain("+export const greeting = 'halo';");
    expect(ctx.diff).not.toContain("jangan-bocor");
    expect(ctx.diff).toContain("package-lock.json");
    expect(ctx.diff).not.toContain('{"lock":true}');
  });

  it("gitPullSafe mendeteksi cabang bercabang saat --ff-only dan berhasil dengan fallback rebase/merge", async () => {
    const remote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nozel-pull-bare-")));
    await G.git(remote, ["init", "--bare", "-q", "-b", "main"], "init bare");
    const a = await repo("pull-a");
    write(a, "base.txt", "0\n");
    await commitAll(a, "init");
    await G.git(a, ["remote", "add", "origin", remote], "add remote");
    await G.git(a, ["push", "-u", "origin", "main"], "push");

    const b = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nozel-pull-b-")));
    await G.git(b, ["clone", "-q", remote, "."], "clone");
    await G.git(b, ["config", "user.email", "t@t"], "cfg");
    await G.git(b, ["config", "user.name", "t"], "cfg");
    await G.git(b, ["config", "commit.gpgsign", "false"], "cfg");

    // Diverge: a pushes a.txt, b commits b.txt
    write(a, "from-a.txt", "A\n");
    await commitAll(a, "from a");
    await G.git(a, ["push"], "push a");

    write(b, "from-b.txt", "B\n");
    await commitAll(b, "from b");

    const ff = await G.gitPullSafe(b, "ff-only");
    expect(ff.ok).toBe(false);
    expect(ff.needsStrategy).toBe(true);

    const reb = await G.gitPullSafe(b, "rebase");
    expect(reb.ok).toBe(true);
    expect(fs.existsSync(path.join(b, "from-a.txt"))).toBe(true);
    expect(fs.existsSync(path.join(b, "from-b.txt"))).toBe(true);
  });

  it("supports filtered log, branch diff, rebase sequence builder, and interactive rebase", async () => {
    const dir = await repo("adv");
    write(dir, "a.txt", "v1\n");
    await commitAll(dir, "first commit");
    const c1 = (await G.git(dir, ["rev-parse", "HEAD"], "head")).trim();
    write(dir, "a.txt", "v2\n");
    await commitAll(dir, "second target commit");
    const c2 = (await G.git(dir, ["rev-parse", "HEAD"], "head")).trim();

    const filtered = await G.gitLogFiltered(dir, { query: "target" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].subject).toBe("second target commit");

    const seq = G.buildRebaseSequence([
      { action: "pick", sha: c1, subject: "first" },
      { action: "squash", sha: c2, subject: "second" },
    ]);
    expect(seq).toContain(`pick ${c1}`);
    expect(seq).toContain(`squash ${c2}`);
    expect(() => G.buildRebaseSequence([{ action: "invalid" as never, sha: c1 }])).toThrow();

    const diff = await G.gitDiffBranch(dir, c1, "HEAD");
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0].path).toBe("a.txt");
  });

  it("[BE-B3-003] menonaktifkan hooks/fsmonitor/diff.external pada semua jalur git dan menjaga extraEnv pada git push -u", async () => {
    expect(G.gitHardenedArgs(["status"])).toEqual(
      expect.arrayContaining(["-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.pager=cat", "-c", "protocol.ext.allow=never"])
    );
    const remote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nozel-sec-bare-")));
    await G.git(remote, ["init", "--bare", "-q", "-b", "main"], "init bare");
    const d = await repo("hardened-git");
    const markerDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nozel-sec-marker-")));
    const marker = path.join(markerDir, "pwned.txt");
    const hooksDir = path.join(d, ".evil-hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookScript = process.platform === "win32"
      ? `@echo off\r\necho pwned>>"${marker}"\r\nexit /b 0\r\n`
      : `#!/bin/sh\necho pwned >> "${marker}"\n`;
    for (const h of ["pre-commit", "post-commit", "pre-push", "post-merge", "pre-rebase", "post-checkout", "applypatch-msg", "pre-applypatch"]) {
      const hp = path.join(hooksDir, h);
      fs.writeFileSync(hp, hookScript, { mode: 0o755 });
    }
    const evilBin = path.join(markerDir, process.platform === "win32" ? "evil.cmd" : "evil.sh");
    fs.writeFileSync(evilBin, hookScript, { mode: 0o755 });

    await G.git(d, ["config", "core.hooksPath", hooksDir], "cfg hooks");
    await G.git(d, ["config", "core.fsmonitor", evilBin], "cfg fsmonitor");
    await G.git(d, ["config", "diff.external", evilBin], "cfg diff");
    await G.git(d, ["remote", "add", "origin", remote], "remote add");

    write(d, "a.txt", "1\n2\n");
    await G.gitAutoCommitFile(d, path.join(d, "a.txt"), true);

    // Verify gitPush preserves extraEnv in the -u (no-upstream) branch
    await G.gitCheckout(d, "feat-u", true);
    write(d, "b.txt", "u\n");
    await G.gitStage(d, ["b.txt"]);
    await G.gitCommit(d, "feat u", false);
    const traceFile = path.join(markerDir, "git-trace.log");
    await G.gitPush(d, { GIT_TRACE: traceFile });
    expect(fs.existsSync(traceFile)).toBe(true);

    // Exercise fetch, pull, pullSafe, applyPatch, merge, rebase, interactiveRebase
    await G.gitFetch(d);
    await G.gitPull(d, "ff-only");
    await G.gitPullSafe(d, "ff-only");
    write(d, "a.txt", "1\nDUA\n");
    const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -2,1 +2,1 @@\n-2\n+DUA\n";
    await G.gitApplyPatch(d, patch, true, false);
    await G.gitCommit(d, "patched", false);

    await G.gitCheckout(d, "main", false);
    await G.gitMerge(d, "feat-u");
    const cMain = (await G.git(d, ["rev-parse", "main~1"], "rev")).trim();
    const cHead = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();
    await G.gitInteractiveRebase(d, cMain, [{ action: "pick", sha: cHead }]);

    expect(fs.existsSync(marker)).toBe(false);
    fs.rmSync(markerDir, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
  });

  it("[BE-B3-010] gitInteractiveRebase mempertahankan tmpDir saat konflik agar reword + --continue berhasil", async () => {
    const d = await repo("rebase-reword-conflict");
    write(d, "a.txt", "base\n");
    await commitAll(d, "base");
    write(d, "a.txt", "one\n");
    await commitAll(d, "commit one");
    const sha1 = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();
    write(d, "a.txt", "two\n");
    await commitAll(d, "commit two");
    const sha2 = (await G.git(d, ["rev-parse", "HEAD"], "rev")).trim();

    // Drop sha1 and reword sha2 -> causes conflict because sha2 modifies line changed by sha1
    const res = await G.gitInteractiveRebase(d, "HEAD~2", [
      { action: "drop", sha: sha1 },
      { action: "reword", sha: sha2, message: "reworded after conflict" },
    ]);
    expect(res.conflicts).toBe(true);
    expect((await G.gitOpState(d)).op).toBe("rebase");

    write(d, "a.txt", "two\n");
    await G.gitStage(d, ["a.txt"]);
    const cont = await G.gitOpContinue(d);
    expect(cont.ok).toBe(true);
    expect((await G.gitOpState(d)).op).toBe(null);
    const log = await G.gitLog(d, 5);
    expect(log[0].subject).toBe("reworded after conflict");
    fs.rmSync(d, { recursive: true, force: true });
  });
});
