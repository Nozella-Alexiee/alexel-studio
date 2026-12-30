// @vitest-environment happy-dom
// Open documents backed by Monaco ITextModel: dedupe, rename preservation, save serialization, Live Share, indent conversion.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>;
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
  const docs = await import("../editor/documents");
  await docs.ensureMonaco();
}, 30_000);

afterEach(() => vi.restoreAllMocks());

const file = (content: string) => ({ content, mtime_ms: 1, eol: "lf" as const });

describe("openDocument", () => {
  it("pemanggilan bersamaan untuk path yang sama menghasilkan satu Doc", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const read = vi.spyOn(api, "readText").mockImplementation(async () => {
      await gate;
      return file("halo");
    });
    const a = docs.openDocument("/p/dedupe.txt");
    const b = docs.openDocument("/p/dedupe.txt");
    release();
    const [da, db] = await Promise.all([a, b]);
    expect(da).toBe(db);
    expect(read).toHaveBeenCalledTimes(1);
    expect(docs.getDoc("/p/dedupe.txt")).toBe(da);
    // Setelah selesai, pemanggilan berikutnya langsung dari cache.
    expect(await docs.openDocument("/p/dedupe.txt")).toBe(da);
    expect(read).toHaveBeenCalledTimes(1);
    docs.closeDocument("/p/dedupe.txt");
  });

  it("pembacaan gagal tidak mengunci path (bisa dicoba lagi)", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const read = vi.spyOn(api, "readText").mockRejectedValueOnce(new Error("EACCES")).mockResolvedValueOnce(file("ok"));
    await expect(docs.openDocument("/p/gagal.txt")).rejects.toThrow("EACCES");
    const d = await docs.openDocument("/p/gagal.txt");
    expect(d.saved.toString()).toBe("ok");
    expect(read).toHaveBeenCalledTimes(2);
    docs.closeDocument("/p/gagal.txt");
  });
});

describe("renameDocument", () => {
  it("moves document to new path preserving text, language detection, model URI, and breakpoints", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { dbg, setDbg } = await import("../debug/state");
    vi.spyOn(api, "readText").mockResolvedValue(file("satu\ndua"));
    const doc = await docs.openDocument("/p/lama.txt");
    docs.editDocumentText("/p/lama.txt", "nol\nsatu\ndua");
    doc.lsp = { fake: true };
    doc.lspGroup = 0;
    setDbg((s) => ({ breakpoints: { ...s.breakpoints, "/p/lama.txt": [{ line: 2 }] } }));

    docs.renameDocument("/p/lama.txt", "/p/baru.ts");

    expect(docs.getDoc("/p/baru.ts")).toBe(doc);
    expect(docs.getDoc("/p/lama.txt")).toBeUndefined();
    expect(docs.currentText("/p/baru.ts")).toBe("nol\nsatu\ndua");
    expect(doc.model?.uri.path).toBe("/p/baru.ts");
    expect(doc.lsp).toBeNull();
    expect(doc.langId).toBe("ts");
    expect(doc.monacoLangId).toBe("typescript");
    await vi.waitFor(() => {
      expect(dbg().breakpoints["/p/baru.ts"]).toEqual([{ line: 2 }]);
      expect(dbg().breakpoints["/p/lama.txt"]).toBeUndefined();
    });
    docs.closeDocument("/p/baru.ts");
  });
});

describe("saveDocument concurrency & rename races [FE-F2-002]", () => {
  it("serializes concurrent saves per document so an older slow write never overwrites newer edits", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { getState, setState } = await import("../state/store");

    vi.spyOn(api, "readText").mockResolvedValue(file("v0"));
    vi.spyOn(api, "mtime").mockResolvedValue(1);
    const written: string[] = [];
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((r) => (releaseFirstWrite = r));
    let callCount = 0;

    vi.spyOn(api, "writeText").mockImplementation(async (_p, content) => {
      callCount++;
      const n = callCount;
      if (n === 1) await firstWriteGate;
      written.push(content);
      return n * 10;
    });

    const p = "/p/race-save.ts";
    const doc = await docs.openDocument(p);
    setState((s) => ({
      tabs: { ...s.tabs, [p]: { id: p, name: "race-save.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" } },
    }));

    docs.editDocumentText(p, "v1");
    const save1 = docs.saveDocument(p, { quiet: true });

    // Yield a microtask so save1 enters writeText(v1) and blocks on firstWriteGate.
    await Promise.resolve();
    await Promise.resolve();

    docs.editDocumentText(p, "v2");
    const save2 = docs.saveDocument(p, { quiet: true });

    releaseFirstWrite();
    const [ok1, ok2] = await Promise.all([save1, save2]);
    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
    expect(written).toEqual(["v1", "v2"]);
    expect(doc.saved.toString()).toBe("v2");
    expect(getState().tabs[p]?.dirty).toBe(false);
    docs.closeDocument(p);
    setState((s) => {
      const tabs = { ...s.tabs };
      delete tabs[p];
      return { tabs };
    });
  });

  it("redirects an in-flight saveDocument to newPath if renameDocument runs during mtime await", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { getState, setState } = await import("../state/store");

    const oldPath = "/p/old-name.ts";
    const newPath = "/p/new-name.ts";
    vi.spyOn(api, "readText").mockResolvedValue(file("hello"));
    let releaseMtime!: () => void;
    const mtimeGate = new Promise<void>((r) => (releaseMtime = r));
    vi.spyOn(api, "mtime").mockImplementation(async (p) => {
      if (p === oldPath) await mtimeGate;
      return 1;
    });
    const writeSpy = vi.spyOn(api, "writeText").mockResolvedValue(20);

    await docs.openDocument(oldPath);
    setState((s) => ({
      tabs: { ...s.tabs, [oldPath]: { id: oldPath, name: "old-name.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" } },
    }));
    docs.editDocumentText(oldPath, "updated");

    const savePromise = docs.saveDocument(oldPath, { quiet: true });
    await Promise.resolve();

    // Rename document + tab while mtime(oldPath) is still awaiting.
    docs.renameDocument(oldPath, newPath);
    setState((s) => {
      const tabs = { ...s.tabs };
      const t = tabs[oldPath];
      delete tabs[oldPath];
      if (t) tabs[newPath] = { ...t, id: newPath, name: "new-name.ts" };
      return { tabs };
    });

    releaseMtime();
    const ok = await savePromise;
    expect(ok).toBe(true);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledWith(newPath, "updated");
    expect(getState().tabs[oldPath]).toBeUndefined();
    expect(getState().tabs[newPath]?.dirty).toBe(false);

    docs.closeDocument(newPath);
    setState((s) => {
      const tabs = { ...s.tabs };
      delete tabs[newPath];
      return { tabs };
    });
  });

  it("aborts cleanly without writing or corrupting tabs if document is closed mid-save", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { getState, setState } = await import("../state/store");

    const p = "/p/close-mid-save.ts";
    vi.spyOn(api, "readText").mockResolvedValue(file("init"));
    let releaseMtime!: () => void;
    const mtimeGate = new Promise<void>((r) => (releaseMtime = r));
    vi.spyOn(api, "mtime").mockImplementation(async () => {
      await mtimeGate;
      return 999; // newer mtime on disk would previously write malformed { conflict: true } tab
    });
    const writeSpy = vi.spyOn(api, "writeText").mockResolvedValue(2);

    await docs.openDocument(p);
    setState((s) => ({
      tabs: { ...s.tabs, [p]: { id: p, name: "close-mid-save.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" } },
    }));
    docs.editDocumentText(p, "edited");

    const savePromise = docs.saveDocument(p, { quiet: true });
    await Promise.resolve();

    docs.closeDocument(p);
    setState((s) => {
      const tabs = { ...s.tabs };
      delete tabs[p];
      return { tabs };
    });

    releaseMtime();
    const ok = await savePromise;
    expect(ok).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(getState().tabs[p]).toBeUndefined();
  });

  it("allows re-entrant force save from resolveConflict without deadlocking", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { getState, setState } = await import("../state/store");

    const p = "/p/conflict-reentrant.ts";
    vi.spyOn(api, "readText").mockResolvedValue(file("base"));
    vi.spyOn(api, "mtime").mockResolvedValue(999);
    const writeSpy = vi.spyOn(api, "writeText").mockResolvedValue(1000);

    await docs.openDocument(p);
    setState((s) => ({
      tabs: { ...s.tabs, [p]: { id: p, name: "conflict-reentrant.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" } },
    }));
    docs.editDocumentText(p, "mine");

    // Auto-resolve dialog by choosing "overwrite"
    const savePromise = docs.saveDocument(p);
    await vi.waitFor(() => {
      expect(getState().dialog?.kind).toBe("choice");
    });
    getState().dialog!.resolve("overwrite");
    setState({ dialog: null });

    const ok = await savePromise;
    expect(ok).toBe(true);
    expect(writeSpy).toHaveBeenCalledWith(p, "mine");
    expect(getState().tabs[p]?.conflict).toBe(false);
    expect(getState().tabs[p]?.dirty).toBe(false);

    docs.closeDocument(p);
    setState((s) => {
      const tabs = { ...s.tabs };
      delete tabs[p];
      return { tabs };
    });
  });
});

describe("Live Share document sync & guest hydration [FE-F2-001]", () => {
  it("applies remote snapshot, delta-only update, and conflict to unmounted open Docs (states: [null, null])", async () => {
    const { WebSocket: WsWebSocket } = await import("ws");
    const { LiveShareRelayServer } = await import("../../electron/liveShare");
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { setState } = await import("../state/store");
    const { connectLiveShare, disconnectLiveShare, getLiveShareDoc, useCollabStore } = await import("../collab/liveShareClient");

    const prevWs = (globalThis as Record<string, unknown>).WebSocket;
    (globalThis as Record<string, unknown>).WebSocket = WsWebSocket;
    const relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    try {
      vi.spyOn(api, "readText").mockResolvedValue(file("initial"));
      setState({ root: "/ws" });
      const doc = await docs.openDocument("/ws/src/unmounted.ts");
      // Intentionally do NOT call docs.stateFor(doc, 0) so doc.states stays [null, null].
      expect(doc.viewStates).toEqual([null, null]);

      connectLiveShare({
        relayUrl: room.relayUrl,
        roomId: room.roomId,
        token: room.token,
        name: "Guest",
        role: "guest",
      });
      await vi.waitFor(() => expect(useCollabStore.getState().connected).toBe(true));

      const hostWs = new WsWebSocket(room.relayUrl);
      await new Promise<void>((res) => {
        hostWs.on("open", () => {
          hostWs.send(JSON.stringify({ t: "auth", room: room.roomId, token: room.token, name: "Host", role: "host", hostSecret: room.hostSecret }));
        });
        hostWs.on("message", (raw) => {
          const m = JSON.parse(raw.toString("utf8")) as { t?: string };
          if (m.t === "room.welcome") res();
        });
      });

      // 1. Remote snapshot arrives while Doc is unmounted
      hostWs.send(JSON.stringify({ t: "doc.snapshot", docPath: "src/unmounted.ts", content: "snap" }));
      await vi.waitFor(() => {
        expect(docs.currentText("/ws/src/unmounted.ts")).toBe("snap");
        expect(getLiveShareDoc("src/unmounted.ts")?.content).toBe("snap");
      });

      // 2. Delta-only update arrives while Doc is still unmounted from any view
      hostWs.send(JSON.stringify({ t: "doc.update", docPath: "src/unmounted.ts", baseVersion: 1, changes: [4, [0, "-v2"]] }));
      await vi.waitFor(() => {
        expect(docs.currentText("/ws/src/unmounted.ts")).toBe("snap-v2");
        expect(getLiveShareDoc("src/unmounted.ts")?.content).toBe("snap-v2");
        expect(getLiveShareDoc("src/unmounted.ts")?.version).toBe(2);
      });

      expect(doc.model?.getValue()).toBe("snap-v2");
      hostWs.close();
    } finally {
      disconnectLiveShare();
      (globalThis as Record<string, unknown>).WebSocket = prevWs;
      docs.closeDocument("/ws/src/unmounted.ts");
      setState({ root: null });
      await relay.stop();
    }
  });

  it("hydrates newly opened Doc from getLiveShareDoc when Live Share guest opens a synced file", async () => {
    const { WebSocket: WsWebSocket } = await import("ws");
    const { LiveShareRelayServer } = await import("../../electron/liveShare");
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { setState } = await import("../state/store");
    const { connectLiveShare, disconnectLiveShare, getLiveShareDoc, useCollabStore } = await import("../collab/liveShareClient");

    const prevWs = (globalThis as Record<string, unknown>).WebSocket;
    (globalThis as Record<string, unknown>).WebSocket = WsWebSocket;
    const relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    try {
      // Seed server room with two synced docs before guest connects
      const hostWs = new WsWebSocket(room.relayUrl);
      await new Promise<void>((res) => {
        hostWs.on("open", () => {
          hostWs.send(JSON.stringify({ t: "auth", room: room.roomId, token: room.token, name: "Host", role: "host", hostSecret: room.hostSecret }));
        });
        hostWs.on("message", (raw) => {
          const m = JSON.parse(raw.toString("utf8")) as { t?: string };
          if (m.t === "room.welcome") res();
        });
      });
      hostWs.send(JSON.stringify({ t: "doc.snapshot", docPath: "src/guest-stale.ts", content: "authoritative-host-v1" }));
      hostWs.send(JSON.stringify({ t: "doc.snapshot", docPath: "src/host-only.ts", content: "only-on-host" }));
      await new Promise((r) => setTimeout(r, 50));

      connectLiveShare({
        relayUrl: room.relayUrl,
        roomId: room.roomId,
        token: room.token,
        name: "Guest",
        role: "guest",
      });
      await vi.waitFor(() => {
        expect(useCollabStore.getState().connected).toBe(true);
        expect(getLiveShareDoc("src/guest-stale.ts")?.content).toBe("authoritative-host-v1");
      });

      setState({ root: "/ws" });
      vi.spyOn(api, "readText").mockImplementation(async (p) => {
        if (p === "/ws/src/guest-stale.ts") return file("stale-local-disk");
        throw new Error("ENOENT");
      });

      // Case 1: Stale local disk exists -> hydrated from Live Share authoritative content
      const d1 = await docs.openDocument("/ws/src/guest-stale.ts");
      expect(d1.saved.toString()).toBe("authoritative-host-v1");
      expect(docs.currentText("/ws/src/guest-stale.ts")).toBe("authoritative-host-v1");

      // Case 2: File missing on guest local disk -> hydrated from Live Share snapshot instead of failing
      const d2 = await docs.openDocument("/ws/src/host-only.ts");
      expect(d2.saved.toString()).toBe("only-on-host");
      expect(docs.currentText("/ws/src/host-only.ts")).toBe("only-on-host");

      hostWs.close();
    } finally {
      disconnectLiveShare();
      (globalThis as Record<string, unknown>).WebSocket = prevWs;
      docs.closeDocument("/ws/src/guest-stale.ts");
      docs.closeDocument("/ws/src/host-only.ts");
      setState({ root: null });
      await relay.stop();
    }
  });
});

describe("setDocIndent conversion & applyTextEdits", () => {
  it("converts indentation and applies wire text edits on open Monaco models", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");

    vi.spyOn(api, "readText").mockResolvedValue(file("if (a) {\n\treturn 1;\n}"));
    const doc = await docs.openDocument("/p/indent-test.ts");
    docs.setDocIndent("/p/indent-test.ts", 2, true, true);
    expect(docs.currentText("/p/indent-test.ts")).toBe("if (a) {\n  return 1;\n}");
    expect(doc.tabSize).toBe(2);
    expect(doc.indent).toBe("  ");

    await docs.applyTextEdits("/p/indent-test.ts", [{ range: { s: { l: 1, c: 9 }, e: { l: 1, c: 10 } }, newText: "42" }]);
    expect(docs.currentText("/p/indent-test.ts")).toBe("if (a) {\n  return 42;\n}");

    docs.closeDocument("/p/indent-test.ts");
  });
});
