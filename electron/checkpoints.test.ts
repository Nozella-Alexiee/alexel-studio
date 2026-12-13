import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { _test, beginTurn, checkpointList, checkpointPre, checkpointRestore, endTurn, observe } from "./checkpoints";
import { git } from "./git";
import type { Ctx } from "./util";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-cp-${name}-`)));

function setup() {
  const root = tmp("proj");
  const userData = tmp("ud");
  const events: { event: string; payload: unknown }[] = [];
  const ctx: Ctx = {
    userData,
    emit: (event, payload) => events.push({ event, payload }),
    trash: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    reveal: () => {},
  };
  return { root, ctx, events };
}

async function initGitRepo(dir: string) {
  await git(dir, ["init", "-q"], "init");
  await git(dir, ["config", "user.email", "test@alexel.dev"], "cfg");
  await git(dir, ["config", "user.name", "Test"], "cfg");
}

const line = (o: unknown) => JSON.stringify(o);
const claudeStream = (key: string, file: string) => {
  observe(key, line({ type: "stream_event", event: { type: "message_start" } }));
  observe(key, line({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "Edit", id: "t1" } } }));
  // file_path datang terpotong-potong di beberapa delta.
  const json = JSON.stringify({ file_path: file, old_string: "a", new_string: "b" });
  for (let i = 0; i < json.length; i += 7) observe(key, line({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: json.slice(i, i + 7) } } }));
};

describe("checkpoint agen", () => {
  it("menyalin isi berkas saat path Claude mengalir, lalu memulihkannya", async () => {
    const { root, ctx, events } = setup();
    const f = path.join(root, "a.ts");
    fs.writeFileSync(f, "asli\n");
    await beginTurn(ctx, "chat-1", "turn-1", root);
    claudeStream("chat-1", f);
    fs.writeFileSync(f, "diubah agen\n");
    observe("chat-1", line({ type: "result", subtype: "success" }));
    await endTurn("chat-1");
    expect(events.some((e) => e.event === "checkpoint-touched")).toBe(true);
    expect(checkpointList(ctx, root, "chat-1")).toHaveLength(1);
    expect(checkpointPre(ctx, root, "chat-1", f)?.content).toBe("asli\n");
    const r = await checkpointRestore(ctx, root, "chat-1", "turn-1");
    expect(r.restored).toEqual([f]);
    expect(fs.readFileSync(f, "utf8")).toBe("asli\n");
  });

  it("dua giliran: isi paling awal dipakai, berkas buatan agen dihapus", async () => {
    const { root, ctx } = setup();
    const a = path.join(root, "a.txt");
    const b = path.join(root, "baru.txt");
    fs.writeFileSync(a, "v1");
    await beginTurn(ctx, "chat-2", "t1", root);
    observe("chat-2", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: a, content: "v2" } }] } }));
    fs.writeFileSync(a, "v2");
    observe("chat-2", line({ type: "result" }));
    await beginTurn(ctx, "chat-2", "t2", root);
    // Codex: ApplyPatch dengan daftar perubahan; satu berkas baru.
    observe("chat-2", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "ApplyPatch", input: { changes: [{ path: a, kind: "update" }, { path: b, kind: "add" }] } }] } }));
    fs.writeFileSync(a, "v3");
    fs.writeFileSync(b, "baru");
    observe("chat-2", line({ type: "result" }));

    // Pulihkan ke sebelum giliran kedua: a = v2, b dihapus.
    const r = await checkpointRestore(ctx, root, "chat-2", "t2");
    expect(fs.readFileSync(a, "utf8")).toBe("v2");
    expect(fs.existsSync(b)).toBe(false);
    expect(r.removed).toEqual([b]);
    // Pulihkan ke sebelum giliran pertama: a = v1.
    await checkpointRestore(ctx, root, "chat-2", "t1");
    expect(fs.readFileSync(a, "utf8")).toBe("v1");
  });

  it("ACP: memprioritaskan input.before sebelum input.changes; path di luar project diabaikan", async () => {
    const { root, ctx } = setup();
    const f = path.join(root, "g.py");
    const f2 = path.join(root, "g2.py");
    fs.writeFileSync(f, "sudah ditulis agen");
    fs.writeFileSync(f2, "isi g2");
    await beginTurn(ctx, "chat-3", "t1", root);
    observe(
      "chat-3",
      line({
        type: "control_request",
        request: {
          subtype: "can_use_tool",
          tool_name: "ApplyPatch",
          input: {
            file_path: f,
            before: "isi lama",
            after: "sudah ditulis agen",
            changes: [{ path: f, kind: "update" }, { path: f2, kind: "update" }],
          },
        },
      })
    );
    observe("chat-3", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: path.join(os.tmpdir(), "luar.txt") } }] } }));
    await endTurn("chat-3");
    expect(checkpointPre(ctx, root, "chat-3", f)?.content).toBe("isi lama");
    expect(checkpointPre(ctx, root, "chat-3", f2)?.content).toBe("isi g2");
    expect(checkpointList(ctx, root, "chat-3")[0].files.map((x) => x.path)).toEqual([f, f2]);
  });

  it("menolak kunci percakapan tidak valid", () => {
    const { root, ctx } = setup();
    expect(() => checkpointList(ctx, root, "../x")).toThrow();
  });

  it("perbandingan path case-insensitive di Windows", () => {
    expect(_test.samePath("C:\\Users\\Dev\\Proj\\Src\\App.ts", "c:\\users\\dev\\proj\\src\\app.ts", true)).toBe(true);
    expect(_test.pathKey("C:\\Users\\Dev\\Proj", true)).toBe(_test.pathKey("c:\\users\\dev\\proj", true));
    expect(_test.samePath("/Users/dev/Proj/App.ts", "/Users/dev/proj/App.ts", false)).toBe(false);
  });

  it("Git Shadow Snapshot: rollback perubahan Bash & extraRoots tanpa menyentuh .git/index utama", async () => {
    const { root, ctx, events } = setup();
    const extra = tmp("extra");
    await initGitRepo(root);
    await initGitRepo(extra);

    const fMod = path.join(root, "a.txt");
    const fDel = path.join(root, "b.txt");
    const fNew = path.join(root, "c.txt");
    const fStaged = path.join(root, "staged.txt");
    const fExtra = path.join(extra, "shared.ts");

    fs.writeFileSync(fMod, "awal\n");
    fs.writeFileSync(fDel, "hapus-aku\n");
    await git(root, ["add", "-A"], "add");
    await git(root, ["commit", "-q", "-m", "init"], "commit");

    // Pengguna men-stage berkas lain di index Git utama sebelum turn agen.
    fs.writeFileSync(fStaged, "staged-user\n");
    await git(root, ["add", "staged.txt"], "stage user");

    fs.writeFileSync(fExtra, "export const s = 1;\n");
    await git(extra, ["add", "-A"], "add extra");
    await git(extra, ["commit", "-q", "-m", "init extra"], "commit extra");

    await beginTurn(ctx, "chat-bash", "turn-bash", root, [extra]);

    // Simulasi perubahan lewat Bash (tanpa event tool_use Edit/Write sama sekali).
    fs.writeFileSync(fMod, "diubah-bash\n");
    fs.unlinkSync(fDel);
    fs.writeFileSync(fNew, "dibuat-bash\n");
    fs.writeFileSync(fExtra, "export const s = 999;\n");

    observe("chat-bash", line({ type: "result", subtype: "success" }));
    await endTurn("chat-bash");

    // Index Git utama tetap utuh (staged.txt masih staged).
    const cached = (await git(root, ["diff", "--cached", "--name-only"], "cached")).trim();
    expect(cached).toBe("staged.txt");

    expect(checkpointPre(ctx, root, "chat-bash", fMod)?.content).toBe("awal\n");
    expect(checkpointPre(ctx, root, "chat-bash", fDel)?.content).toBe("hapus-aku\n");
    expect(checkpointPre(ctx, root, "chat-bash", fNew)?.content).toBeNull();
    expect(checkpointPre(ctx, root, "chat-bash", fExtra)?.content).toBe("export const s = 1;\n");
    expect(events.filter((e) => e.event === "checkpoint-touched").length).toBeGreaterThanOrEqual(4);

    const res = await checkpointRestore(ctx, root, "chat-bash", "turn-bash");
    expect(res.failed).toEqual([]);
    expect(fs.readFileSync(fMod, "utf8")).toBe("awal\n");
    expect(fs.readFileSync(fDel, "utf8")).toBe("hapus-aku\n");
    expect(fs.existsSync(fNew)).toBe(false);
    expect(fs.readFileSync(fExtra, "utf8")).toBe("export const s = 1;\n");
  });

  it("Git Shadow Snapshot: repo tanpa commit awal, berkas biner, dan pembersihan direktori giliran kosong", async () => {
    const { root, ctx } = setup();
    await initGitRepo(root);
    const binPath = path.join(root, "img.bin");
    const origBin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
    fs.writeFileSync(binPath, origBin);

    // Giliran 1: tanpa perubahan sama sekali -> direktori giliran kosong dibersihkan.
    await beginTurn(ctx, "chat-bin", "turn-noop", root);
    await endTurn("chat-bin");
    expect(checkpointList(ctx, root, "chat-bin")).toEqual([]);

    // Giliran 2: berkas biner diubah lewat Bash di repo tanpa HEAD commit, lalu dipulihkan.
    await beginTurn(ctx, "chat-bin", "turn-bin", root);
    fs.writeFileSync(binPath, Buffer.from([0x00, 0xaa, 0xbb]));
    await endTurn("chat-bin");
    const res = await checkpointRestore(ctx, root, "chat-bin", "turn-bin");
    expect(res.restored).toEqual([binPath]);
    expect(Buffer.compare(fs.readFileSync(binPath), origBin)).toBe(0);
  });

  it("ACP: input.changes kind='add' dengan before='' dianggap berkas baru walau sudah ada di disk", async () => {
    const { root, ctx } = setup();
    const f = path.join(root, "dibuat-acp.ts");
    fs.writeFileSync(f, "export const created = true;\n");
    await beginTurn(ctx, "chat-acp-add", "t1", root);
    observe(
      "chat-acp-add",
      line({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "ApplyPatch",
              input: {
                file_path: f,
                before: "",
                after: "export const created = true;\n",
                changes: [{ path: f, kind: "add" }],
              },
            },
          ],
        },
      })
    );
    await endTurn("chat-acp-add");
    expect(checkpointList(ctx, root, "chat-acp-add")[0].files).toEqual([{ path: f, created: true }]);
    const res = await checkpointRestore(ctx, root, "chat-acp-add", "t1");
    expect(res.removed).toEqual([f]);
    expect(fs.existsSync(f)).toBe(false);
  });

  it("berkas baru dari Write yang ditolak tidak masuk manifest dan tidak menghapus berkas user di kemudian hari", async () => {
    const { root, ctx } = setup();
    const f = path.join(root, "user-later.ts");
    await beginTurn(ctx, "chat-deny", "t1", root);
    observe("chat-deny", line({ type: "control_request", request: { subtype: "can_use_tool", tool_name: "Write", tool_use_id: "tu-1", input: { file_path: f, content: "agent" } } }));
    observe("chat-deny", line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu-1", is_error: true, content: "Denied by user" }] } }));
    observe("chat-deny", line({ type: "result" }));
    await endTurn("chat-deny");
    expect(checkpointList(ctx, root, "chat-deny")).toEqual([]);
    // User membuat berkas itu nanti: tidak ada checkpoint yang bisa menghapusnya.
    fs.writeFileSync(f, "milik user");
    expect(fs.existsSync(f)).toBe(true);
  });

  it("sesi paralel di repo git sama: shadow snapshot tidak mencuri berkas milik sesi saudara", async () => {
    const { root, ctx } = setup();
    await initGitRepo(root);
    const fA = path.join(root, "a.ts");
    const fB = path.join(root, "b.ts");
    fs.writeFileSync(fA, "A0\n");
    fs.writeFileSync(fB, "B0\n");
    await git(root, ["add", "-A"], "add");
    await git(root, ["commit", "-q", "-m", "init"], "commit");

    await beginTurn(ctx, "chat-A", "tA", root);
    await beginTurn(ctx, "chat-B", "tB", root);

    // Sesi B menyentuh b.ts via Edit; Sesi A menyentuh a.ts via Edit.
    observe("chat-B", line({ type: "assistant", message: { content: [{ type: "tool_use", id: "b1", name: "Edit", input: { file_path: fB } }] } }));
    fs.writeFileSync(fB, "B1\n");
    observe("chat-A", line({ type: "assistant", message: { content: [{ type: "tool_use", id: "a1", name: "Edit", input: { file_path: fA } }] } }));
    fs.writeFileSync(fA, "A1\n");

    await endTurn("chat-A");
    await endTurn("chat-B");

    expect(checkpointList(ctx, root, "chat-A")[0].files.map((x) => x.path)).toEqual([fA]);
    expect(checkpointList(ctx, root, "chat-B")[0].files.map((x) => x.path)).toEqual([fB]);

    // Pulihkan Sesi A tidak boleh menimpa perubahan Sesi B di b.ts.
    await checkpointRestore(ctx, root, "chat-A", "tA");
    expect(fs.readFileSync(fA, "utf8")).toBe("A0\n");
    expect(fs.readFileSync(fB, "utf8")).toBe("B1\n");
  });

  it("[BE-B2b-002] menolak symlinked parent directories dan broken symlinks saat record & restore", async () => {
    const { root, ctx } = setup();
    const outside = tmp("outside");
    const outsideSecret = path.join(outside, "secret.txt");
    const outsideDangling = path.join(outside, "new-outside.txt");
    fs.writeFileSync(outsideSecret, "DO_NOT_TOUCH\n");

    const symParent = path.join(root, "sub");
    fs.symlinkSync(outside, symParent);
    const brokenLeaf = path.join(root, "dangling.txt");
    fs.symlinkSync(outsideDangling, brokenLeaf);

    await beginTurn(ctx, "chat-sym", "t1", root);
    observe("chat-sym", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: path.join(symParent, "secret.txt") } }] } }));
    observe("chat-sym", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: brokenLeaf, content: "pwn" } }] } }));
    await endTurn("chat-sym");

    // Neither symlinked parent nor broken symlink should be recorded
    expect(checkpointList(ctx, root, "chat-sym")).toEqual([]);
    expect(checkpointPre(ctx, root, "chat-sym", path.join(symParent, "secret.txt"))).toBeNull();

    // Also test restore-time symlink parent swap: recorded while real dir, swapped to symlink before restore
    const swapDir = path.join(root, "swap");
    fs.mkdirSync(swapDir, { recursive: true });
    const swapTarget = path.join(swapDir, "secret.txt");
    fs.writeFileSync(swapTarget, "orig-inside\n");

    await beginTurn(ctx, "chat-swap", "t1", root);
    observe("chat-swap", line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: swapTarget, content: "edited" } }] } }));
    fs.writeFileSync(swapTarget, "edited\n");
    await endTurn("chat-swap");

    fs.rmSync(swapDir, { recursive: true, force: true });
    fs.symlinkSync(outside, swapDir);

    const restoreRes = await checkpointRestore(ctx, root, "chat-swap", "t1");
    expect(restoreRes.restored).toEqual([]);
    expect(restoreRes.failed).toEqual([swapTarget]);
    expect(fs.readFileSync(outsideSecret, "utf8")).toBe("DO_NOT_TOUCH\n");

    fs.rmSync(outside, { recursive: true, force: true });
  });
});
