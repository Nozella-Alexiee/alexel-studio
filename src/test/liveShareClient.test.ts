import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket as WsWebSocket } from "ws";
import { LiveShareRelayServer } from "../../electron/liveShare";

let relay: LiveShareRelayServer | null = null;

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= { documentElement: { dataset: {}, style: {} } };
  g.window ??= globalThis;
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
  g.WebSocket ??= WsWebSocket;
});

afterEach(async () => {
  const { disconnectLiveShare, setLiveShareFollowHandler } = await import("../collab/liveShareClient");
  disconnectLiveShare();
  setLiveShareFollowHandler(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).RTCPeerConnection;
  if (relay) {
    await relay.stop();
    relay = null;
  }
});

describe("liveShareClient [FE-F2-001]", () => {
  it("falls back to WebSocket relay in broadcastData when not all peers have open DataChannels (no split-brain)", async () => {
    const sentWs: Record<string, unknown>[] = [];
    const sentDc: string[] = [];

    class MockSocket {
      static OPEN = 1;
      readyState = 1;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      send(raw: string) {
        sentWs.push(JSON.parse(raw) as Record<string, unknown>);
      }
      close() {
        this.readyState = 3;
      }
    }

    const sockets: MockSocket[] = [];
    vi.stubGlobal(
      "WebSocket",
      Object.assign(
        function MockWebSocket() {
          const s = new MockSocket();
          sockets.push(s);
          return s;
        },
        { OPEN: 1 }
      )
    );

    const createdDcs: { readyState: string; send: (s: string) => void; close: () => void; onopen?: () => void }[] = [];
    vi.stubGlobal(
      "RTCPeerConnection",
      class MockRtc {
        remoteDescription: unknown = null;
        onicecandidate: ((ev: { candidate: null }) => void) | null = null;
        onconnectionstatechange: (() => void) | null = null;
        ondatachannel: ((ev: { channel: unknown }) => void) | null = null;
        createDataChannel() {
          const dc = {
            readyState: createdDcs.length === 0 ? "open" : "connecting",
            send: (s: string) => sentDc.push(s),
            close: () => {},
          };
          createdDcs.push(dc);
          return dc;
        }
        async createOffer() {
          return { type: "offer", sdp: "x" };
        }
        async setLocalDescription() {}
        close() {}
      }
    );

    const { connectLiveShare, sendPresence } = await import("../collab/liveShareClient");
    connectLiveShare({ relayUrl: "ws://127.0.0.1:9999", roomId: "r1", token: "t1", name: "Alice", role: "host" });
    const sock = sockets[0];

    // Welcome with 2 remote peers: peer-1 gets open DC, peer-2 stays connecting.
    sock.onmessage?.({
      data: JSON.stringify({
        t: "room.welcome",
        peerId: "self",
        self: { peerId: "self", name: "Alice", color: "#fff", role: "host", joinedAt: 1 },
        peers: [
          { peerId: "self", name: "Alice", color: "#fff", role: "host", joinedAt: 1 },
          { peerId: "peer-1", name: "Bob", color: "#0f0", role: "guest", joinedAt: 2 },
          { peerId: "peer-2", name: "Carol", color: "#00f", role: "guest", joinedAt: 3 },
        ],
        docs: [],
        terminals: [],
        reviews: [],
      }),
    });

    sentWs.length = 0;
    sentDc.length = 0;

    // Split-brain case: only peer-1 DC is open, peer-2 DC is connecting -> must use relay!
    sendPresence("src/app.ts", 10, 2);
    expect(sentWs.some((m) => m.t === "presence.update" && m.file === "src/app.ts")).toBe(true);
    expect(sentDc.length).toBe(0);

    // Once peer-2 DC also opens, all peers have open DCs -> P2P DataChannel is used.
    createdDcs[1].readyState = "open";
    sentWs.length = 0;
    sendPresence("src/app.ts", 11, 3);
    expect(sentDc.length).toBe(2);
    expect(sentWs.length).toBe(0);
  });

  it("syncs doc.snapshot, queued doc.update/doc.ack, doc.conflict resync, presence/follow, and review comments end-to-end", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const { setState } = await import("../state/store");

    vi.spyOn(api, "readText").mockResolvedValue({ content: "const x = 1;", mtime_ms: 1, eol: "lf" });
    setState({ root: "/ws" });
    const doc = await docs.openDocument("/ws/src/main.ts");
    setState((s) => ({
      tabs: { ...s.tabs, "/ws/src/main.ts": { id: "/ws/src/main.ts", name: "main.ts", kind: "text", dirty: false, lang: "TypeScript", preview: "code" } },
    }));
    expect(doc.path).toBe("/ws/src/main.ts");

    const {
      connectLiveShare,
      getLiveShareDoc,
      useCollabStore,
      sendDocSnapshot,
      sendDocUpdate,
      setFollowPeer,
      setLiveShareFollowHandler,
      proposeCollaborativeReview,
      voteCollaborativeReview,
      commentCollaborativeReview,
    } = await import("../collab/liveShareClient");

    const followed: { file: string; line?: number }[] = [];
    setLiveShareFollowHandler((file, line) => followed.push({ file, line }));

    connectLiveShare({
      relayUrl: room.relayUrl,
      roomId: room.roomId,
      token: room.token,
      hostSecret: room.hostSecret,
      name: "Alice",
      role: "host",
    });

    await vi.waitFor(() => expect(useCollabStore.getState().connected).toBe(true));
    const hostPeerId = useCollabStore.getState().selfPeerId!;

    // Host updates local editor buffer to match and sends snapshot + two rapid sequential updates without waiting for doc.ack in between.
    docs.setDocumentText("/ws/src/main.ts", "hello!?");
    sendDocSnapshot("src/main.ts", "hello");
    sendDocUpdate("src/main.ts", [{ from: 5, to: 5, insert: "!" }], "hello!");
    sendDocUpdate("src/main.ts", [{ from: 6, to: 6, insert: "?" }], "hello!?");

    await vi.waitFor(() => expect(getLiveShareDoc("src/main.ts")?.version).toBe(4));

    // Connect a second raw guest socket to verify server converged to v4 "hello!?" and test remote edits.
    const guest = new WsWebSocket(room.relayUrl);
    const guestQueue: Record<string, unknown>[] = [];
    guest.on("open", () => {
      guest.send(JSON.stringify({ t: "auth", room: room.roomId, token: room.token, name: "Bob" }));
    });
    guest.on("message", (raw) => {
      guestQueue.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });

    await vi.waitFor(() => {
      const welcome = guestQueue.find((m) => m.t === "room.welcome");
      const welcomeDocs = (welcome?.docs as { docPath: string; version: number; content: string }[] | undefined) ?? [];
      expect(welcomeDocs).toEqual([{ docPath: "src/main.ts", version: 4, content: "hello!?" }]);
    });

    const guestWelcome = guestQueue.find((m) => m.t === "room.welcome")!;
    const guestId = String(guestWelcome.peerId);

    // Follow-Mode + presence.update
    setFollowPeer(guestId);
    guest.send(JSON.stringify({ t: "presence.update", file: "src/main.ts", line: 42, col: 5 }));
    await vi.waitFor(() => {
      expect(followed).toContainEqual({ file: "src/main.ts", line: 42 });
    });

    // Guest sends valid v4 -> v5 delta-only update (CodeMirror ChangeSet JSON: "hello!?" len=7 -> append " ok")
    guest.send(JSON.stringify({ t: "doc.update", docPath: "src/main.ts", baseVersion: 4, changes: [7, [0, " ok"]] }));
    await vi.waitFor(() => {
      expect(docs.currentText("/ws/src/main.ts")).toBe("hello!? ok");
      expect(getLiveShareDoc("src/main.ts")?.version).toBe(5);
      expect(getLiveShareDoc("src/main.ts")?.content).toBe("hello!? ok");
    });

    // Guest sends v5 -> v6 delta-only update; verify structured edit ops apply cleanly to host doc and entry.content
    guest.send(JSON.stringify({ t: "doc.update", docPath: "src/main.ts", baseVersion: 5, changes: [{ from: 0, to: 10, insert: "server-v6" }] }));
    await vi.waitFor(() => {
      expect(docs.currentText("/ws/src/main.ts")).toBe("server-v6");
      expect(getLiveShareDoc("src/main.ts")?.version).toBe(6);
      expect(getLiveShareDoc("src/main.ts")?.content).toBe("server-v6");
    });

    // Concurrent edit conflict: guest advances server v6 -> v7 while host concurrently sends stale baseVersion=6 update.
    // Server rejects host's stale update with doc.conflict and host resyncs to authoritative v7 content.
    guest.send(JSON.stringify({ t: "doc.update", docPath: "src/main.ts", baseVersion: 6, changes: [{ from: 0, to: 9, insert: "authoritative-v7" }] }));
    docs.setDocumentText("/ws/src/main.ts", "host-stale-edit");
    sendDocUpdate("src/main.ts", [{ from: 0, to: 9, insert: "host-stale" }], "host-stale-edit");
    await vi.waitFor(() => {
      expect(docs.currentText("/ws/src/main.ts")).toBe("authoritative-v7");
      expect(getLiveShareDoc("src/main.ts")?.version).toBe(7);
    });

    // Collaborative AI Review: propose, vote, and comment
    proposeCollaborativeReview("Fix race", "src/main.ts", "@@ -1 +1 @@\n-old\n+new");
    await vi.waitFor(() => expect(useCollabStore.getState().reviews.length).toBe(1));
    const revId = useCollabStore.getState().reviews[0].id;
    voteCollaborativeReview(revId, "approve");
    commentCollaborativeReview(revId, "LGTM!", 1);
    await vi.waitFor(() => {
      const r = useCollabStore.getState().reviews[0];
      expect(r.votes[hostPeerId]).toBe("approve");
      expect(r.comments.some((c) => c.body === "LGTM!" && c.line === 1)).toBe(true);
    });

    guest.close();
    docs.closeDocument("/ws/src/main.ts");
    setState((s) => {
      const tabs = { ...s.tabs };
      delete tabs["/ws/src/main.ts"];
      return { root: null, tabs };
    });
  });

  it("wires shareTerminal, sendSharedTerminalData, sendSharedTerminalInput, and onLiveShareTerminalEvent end-to-end", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    const {
      connectLiveShare,
      onLiveShareTerminalEvent,
      sendSharedTerminalData,
      sendSharedTerminalInput,
      shareTerminal,
      useCollabStore,
    } = await import("../collab/liveShareClient");

    const hostEvents: unknown[] = [];
    const offHost = onLiveShareTerminalEvent((ev) => hostEvents.push(ev));

    connectLiveShare({
      relayUrl: room.relayUrl,
      roomId: room.roomId,
      token: room.token,
      hostSecret: room.hostSecret,
      name: "Host",
      role: "host",
    });
    await vi.waitFor(() => expect(useCollabStore.getState().connected).toBe(true));

    const guest = new WsWebSocket(room.relayUrl);
    const guestMsgs: Record<string, unknown>[] = [];
    guest.on("open", () => {
      guest.send(JSON.stringify({ t: "auth", room: room.roomId, token: room.token, name: "Guest" }));
    });
    guest.on("message", (raw) => {
      guestMsgs.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    await vi.waitFor(() => expect(guestMsgs.some((m) => m.t === "room.welcome")).toBe(true));

    // Host shares a read-only terminal and streams output
    shareTerminal("term-1", "Build Shell", true);
    await vi.waitFor(() => {
      expect(useCollabStore.getState().terminals).toHaveLength(1);
      expect(useCollabStore.getState().terminals[0]).toMatchObject({ terminalId: "term-1", title: "Build Shell", readOnly: true });
      expect(guestMsgs.some((m) => m.t === "term.shared")).toBe(true);
    });

    sendSharedTerminalData("term-1", "compiling...\r\n");
    await vi.waitFor(() => {
      expect(guestMsgs.some((m) => m.t === "term.data" && m.terminalId === "term-1" && m.data === "compiling...\r\n")).toBe(true);
    });

    // Guest attempts input on read-only terminal -> server sends term.denied
    guest.send(JSON.stringify({ t: "term.input", terminalId: "term-1", data: "rm -rf /\r" }));
    await vi.waitFor(() => {
      expect(guestMsgs.some((m) => m.t === "term.denied" && m.terminalId === "term-1")).toBe(true);
    });

    // Host switches terminal to read-write; guest sends input -> host receives term.input event
    shareTerminal("term-1", "Build Shell", false);
    await vi.waitFor(() => expect(useCollabStore.getState().terminals[0]?.readOnly).toBe(false));

    guest.send(JSON.stringify({ t: "term.input", terminalId: "term-1", data: "npm test\r" }));
    await vi.waitFor(() => {
      expect(hostEvents).toContainEqual(expect.objectContaining({ type: "input", terminalId: "term-1", data: "npm test\r" }));
    });

    // Host client can also invoke sendSharedTerminalInput cleanly
    sendSharedTerminalInput("term-1", "echo hi\r");
    await vi.waitFor(() => {
      expect(hostEvents).toContainEqual(expect.objectContaining({ type: "input", terminalId: "term-1", data: "echo hi\r" }));
    });

    offHost();
    guest.close();
  });

  it("bridges local PTY terminals and remote shared virtual terminals via src/terminal/terminals.ts", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    const g = globalThis as Record<string, unknown>;
    const origDoc = g.document;
    const origGetComputedStyle = g.getComputedStyle;
    const origWindow = g.window;
    const origRO = g.ResizeObserver;

    const fakeEl = () => ({
      className: "",
      isConnected: false,
      clientWidth: 0,
      clientHeight: 0,
      firstChild: null,
      childNodes: [],
      replaceChildren: () => {},
      remove: () => {},
    });
    g.document = { documentElement: { dataset: {}, style: {} }, createElement: fakeEl };
    g.getComputedStyle = () => ({ getPropertyValue: () => "" });
    g.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    };
    g.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };

    const termInstances: { written: string[]; onDataCb?: (d: string) => void }[] = [];
    vi.doMock("@xterm/xterm", () => ({
      Terminal: class {
        options: Record<string, unknown> = {};
        cols = 80;
        rows = 24;
        written: string[] = [];
        onDataCb?: (d: string) => void;
        constructor() {
          termInstances.push(this);
        }
        loadAddon() {}
        open() {}
        write(d: string) {
          this.written.push(d);
        }
        clear() {}
        focus() {}
        dispose() {}
        attachCustomKeyEventHandler() {}
        registerLinkProvider() {}
        onData(cb: (d: string) => void) {
          this.onDataCb = cb;
        }
        onResize() {}
      },
    }));
    vi.doMock("@xterm/addon-fit", () => ({
      FitAddon: class {
        fit() {}
      },
    }));
    vi.doMock("@xterm/addon-web-links", () => ({
      WebLinksAddon: class {},
    }));

    try {
      const { api, mockEmit } = await import("../lib/ipc");
      const { connectLiveShare, useCollabStore } = await import("../collab/liveShareClient");
      const { getState, setState } = await import("../state/store");
      const terminals = await import("../terminal/terminals");

      vi.spyOn(api, "ptySpawn").mockResolvedValue(77);
      const writeSpy = vi.spyOn(api, "ptyWrite").mockResolvedValue(undefined);
      vi.spyOn(api, "ptyKill").mockResolvedValue(undefined);
      vi.spyOn(api, "ptyResize").mockResolvedValue(undefined);

      connectLiveShare({
        relayUrl: room.relayUrl,
        roomId: room.roomId,
        token: room.token,
        hostSecret: room.hostSecret,
        name: "Host",
        role: "host",
      });
      await vi.waitFor(() => expect(useCollabStore.getState().connected).toBe(true));

      const guest = new WsWebSocket(room.relayUrl);
      const guestMsgs: Record<string, unknown>[] = [];
      guest.on("open", () => {
        guest.send(JSON.stringify({ t: "auth", room: room.roomId, token: room.token, name: "Guest" }));
      });
      guest.on("message", (raw) => {
        guestMsgs.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
      });
      await vi.waitFor(() => expect(guestMsgs.some((m) => m.t === "room.welcome")).toBe(true));

      // 1. Host creates a local terminal, shares it as R/W, streams pty-data, and receives guest input
      const localKey = await terminals.newTerminal({ title: "Host Shell", cwd: "/ws" });
      const sharedId = terminals.shareLiveShareTerminal(localKey, false);
      expect(sharedId).toBeTruthy();

      await vi.waitFor(() => {
        expect(guestMsgs.some((m) => m.t === "term.shared" && (m.terminal as { terminalId?: string })?.terminalId === sharedId)).toBe(true);
      });

      mockEmit("pty-data", { id: 77, data: "ready$ " });
      await vi.waitFor(() => {
        expect(guestMsgs.some((m) => m.t === "term.data" && m.terminalId === sharedId && m.data === "ready$ ")).toBe(true);
      });

      guest.send(JSON.stringify({ t: "term.input", terminalId: sharedId, data: "pwd\r" }));
      await vi.waitFor(() => {
        expect(writeSpy).toHaveBeenCalledWith(77, "pwd\r");
      });

      // 2. Open a remote shared terminal (read-only then read-write) and verify output rendering + input gating
      guest.send(JSON.stringify({ t: "term.share", terminalId: "peer-term-9", title: "Peer Shell", readOnly: true }));
      await vi.waitFor(() => {
        expect(useCollabStore.getState().terminals.some((t) => t.terminalId === "peer-term-9" && t.readOnly)).toBe(true);
      });
      const remoteTerm = useCollabStore.getState().terminals.find((t) => t.terminalId === "peer-term-9")!;
      const remoteKey = await terminals.openRemoteSharedTerminal(remoteTerm);
      const remoteRt = termInstances[termInstances.length - 1];

      // Peer streams output -> renders into remote virtual terminal
      guest.send(JSON.stringify({ t: "term.data", terminalId: "peer-term-9", data: "remote-output\n" }));
      await vi.waitFor(() => {
        expect(remoteRt.written).toContain("remote-output\n");
      });

      // Typing on read-only remote terminal must NOT send term.input or call ptyWrite
      remoteRt.onDataCb?.("blocked\r");
      expect(writeSpy).toHaveBeenCalledTimes(1); // still only host's "pwd\r"
      expect(getState().toasts.some((t) => /read-only|hanya-baca/i.test(t.text))).toBe(true);

      // Peer switches terminal to read-write -> remote terminal keystrokes forward via term.input
      guest.send(JSON.stringify({ t: "term.share", terminalId: "peer-term-9", title: "Peer Shell", readOnly: false }));
      await vi.waitFor(() => {
        expect(useCollabStore.getState().terminals.find((t) => t.terminalId === "peer-term-9")?.readOnly).toBe(false);
      });
      remoteRt.onDataCb?.("whoami\r");
      await vi.waitFor(() => {
        expect(guestMsgs.some((m) => m.t === "term.input" && m.terminalId === "peer-term-9" && m.data === "whoami\r")).toBe(true);
      });

      await terminals.closeTerminal(localKey);
      await terminals.closeTerminal(remoteKey);
      setState({ toasts: [], terminals: [], activeTerminal: null });
      guest.close();
    } finally {
      vi.doUnmock("@xterm/xterm");
      vi.doUnmock("@xterm/addon-fit");
      vi.doUnmock("@xterm/addon-web-links");
      g.document = origDoc;
      g.getComputedStyle = origGetComputedStyle;
      g.window = origWindow;
      g.ResizeObserver = origRO;
    }
  });
});
