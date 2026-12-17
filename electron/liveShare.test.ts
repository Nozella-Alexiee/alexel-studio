import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { LiveShareRelayServer, startLiveShareHost, stopLiveShareHost } from "./liveShare";
import type { Ctx } from "./util";

let relay: LiveShareRelayServer | null = null;
const sockets: WebSocket[] = [];

function connectClient(
  relayUrl: string,
  auth?: { room: string; token: string; name?: string; role?: string; hostSecret?: string },
  headers?: Record<string, string>
): Promise<{ ws: WebSocket; nextMsg: (pred?: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(relayUrl, headers ? { headers } : undefined);
    sockets.push(ws);
    const queue: Record<string, unknown>[] = [];
    const waiters: { pred?: (m: Record<string, unknown>) => boolean; res: (m: Record<string, unknown>) => void }[] = [];

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      const idx = waiters.findIndex((w) => !w.pred || w.pred(msg));
      if (idx >= 0) {
        const [w] = waiters.splice(idx, 1);
        w.res(msg);
      } else {
        queue.push(msg);
      }
    });

    const nextMsg = (pred?: (m: Record<string, unknown>) => boolean, timeoutMs = 3000) =>
      new Promise<Record<string, unknown>>((res, rej) => {
        const qIdx = queue.findIndex((m) => !pred || pred(m));
        if (qIdx >= 0) {
          res(queue.splice(qIdx, 1)[0]);
          return;
        }
        const timer = setTimeout(() => rej(new Error("Timed out waiting for Live Share message")), timeoutMs);
        waiters.push({
          pred,
          res: (m) => {
            clearTimeout(timer);
            res(m);
          },
        });
      });

    ws.once("open", () => {
      if (auth) {
        ws.send(JSON.stringify({ t: "auth", ...auth }));
      }
      resolve({ ws, nextMsg });
    });
    ws.once("error", reject);
  });
}

afterEach(async () => {
  while (sockets.length) {
    try {
      sockets.pop()!.close();
    } catch {
      /* ignore */
    }
  }
  if (relay) {
    await relay.stop();
    relay = null;
  }
  await stopLiveShareHost();
});

describe("Phase 6: Real-Time Multiplayer Collaboration (CRDT Live Share & Hybrid WebRTC Signaling)", () => {
  it("authenticates room tokens, relays WebRTC P2P signaling, syncs documents, presence/follow, shared terminals, and AI diff reviews", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();
    expect(room.joinUrl).toContain("#token=");
    expect(room.joinUrl).not.toContain("?token=");

    // 1. Reject unauthorized token (both in auth frame and in URL query string)
    const badCode = await new Promise<number>((resolve) => {
      const bad = new WebSocket(room.relayUrl);
      bad.once("open", () => bad.send(JSON.stringify({ t: "auth", room: room.roomId, token: "wrong", name: "Eve" })));
      bad.once("close", (code) => resolve(code));
    });
    expect(badCode).toBe(4001);

    const queryLeakCode = await new Promise<number>((resolve) => {
      const bad = new WebSocket(`${room.relayUrl}?room=${room.roomId}&token=${room.token}&name=Eve`);
      bad.once("close", (code) => resolve(code));
    });
    expect(queryLeakCode).toBe(4001);

    // 1b. Reject browser CSWSH Origin header
    const cswshCode = await new Promise<number>((resolve) => {
      const bad = new WebSocket(room.relayUrl, { headers: { Origin: "https://evil.example" } });
      bad.once("close", (code) => resolve(code));
    });
    expect(cswshCode).toBe(4003);

    // 2. Connect Host (with hostSecret) & Guest via initial auth frame
    const host = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "HostAlice",
      role: "host",
      hostSecret: room.hostSecret,
    });
    const hostWelcome = await host.nextMsg((m) => m.t === "room.welcome");
    const hostId = String(hostWelcome.peerId);
    expect((hostWelcome.self as { role: string }).role).toBe("host");

    const guest = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "GuestBob",
      role: "guest",
    });
    const guestWelcome = await guest.nextMsg((m) => m.t === "room.welcome");
    const guestId = String(guestWelcome.peerId);
    expect(Array.isArray(guestWelcome.iceServers)).toBe(true);

    // 3. Direct WebRTC P2P signaling (offer -> answer -> ice)
    host.ws.send(JSON.stringify({ t: "rtc.offer", to: guestId, sdp: "v=0 mock-offer" }));
    const offer = await guest.nextMsg((m) => m.t === "rtc.offer");
    expect(offer.from).toBe(hostId);
    expect(offer.sdp).toBe("v=0 mock-offer");

    guest.ws.send(JSON.stringify({ t: "rtc.answer", to: hostId, sdp: "v=0 mock-answer" }));
    const answer = await host.nextMsg((m) => m.t === "rtc.answer");
    expect(answer.from).toBe(guestId);

    // 4. Versioned collaborative document sync
    host.ws.send(JSON.stringify({ t: "doc.snapshot", docPath: "src/app.ts", content: "const x = 1;\n" }));
    const snap = await guest.nextMsg((m) => m.t === "doc.snapshot");
    expect(snap.version).toBe(1);

    // Guest cannot bypass doc.snapshot guard by sending invalid changes + full msg.content in doc.update
    guest.ws.send(JSON.stringify({ t: "doc.update", docPath: "src/app.ts", baseVersion: 1, changes: null, content: "HIJACKED" }));
    const guestOverwriteDenied = await guest.nextMsg((m) => m.t === "doc.conflict" && m.docPath === "src/app.ts");
    expect(guestOverwriteDenied.version).toBe(1);
    expect(guestOverwriteDenied.content).toBe("const x = 1;\n");

    guest.ws.send(
      JSON.stringify({
        t: "doc.update",
        docPath: "src/app.ts",
        baseVersion: 1,
        changes: [{ from: 11, to: 11, insert: " + 2" }],
        content: "const x = 1 + 2;\n",
      })
    );
    const upd = await host.nextMsg((m) => m.t === "doc.update");
    expect((upd.update as { version: number; content: string }).version).toBe(2);
    expect((upd.update as { content: string }).content).toBe("const x = 1 + 2;\n");

    // 5. Multi-cursor presence & Follow-Mode
    host.ws.send(JSON.stringify({ t: "presence.update", file: "src/app.ts", line: 12, col: 4 }));
    const pres = await guest.nextMsg((m) => m.t === "presence.update");
    expect((pres.peer as { line: number }).line).toBe(12);

    // 6. Shared terminal stream: read-only blocks guest input; read-write delivers guest input to host
    host.ws.send(JSON.stringify({ t: "term.share", terminalId: "t-ro", title: "Build Log", readOnly: true }));
    await guest.nextMsg((m) => m.t === "term.shared");
    guest.ws.send(JSON.stringify({ t: "term.input", terminalId: "t-ro", data: "rm -rf /\n" }));
    const denied = await guest.nextMsg((m) => m.t === "term.denied");
    expect(denied.terminalId).toBe("t-ro");

    host.ws.send(JSON.stringify({ t: "term.share", terminalId: "t-rw", title: "Pair Shell", readOnly: false }));
    await guest.nextMsg((m) => m.t === "term.shared" && (m.terminal as { terminalId: string }).terminalId === "t-rw");
    guest.ws.send(JSON.stringify({ t: "term.input", terminalId: "t-rw", data: "npm test\n" }));
    const termIn = await host.nextMsg((m) => m.t === "term.input");
    expect(termIn.data).toBe("npm test\n");

    // 7. Collaborative AI Diff Review (propose + comment + approve vote)
    host.ws.send(JSON.stringify({ t: "review.propose", id: "rev-1", title: "AI Refactor", file: "src/app.ts", diffText: "@@ -1 +1 @@\n-old\n+new" }));
    await guest.nextMsg((m) => m.t === "review.proposed");

    guest.ws.send(JSON.stringify({ t: "review.comment", reviewId: "rev-1", line: 1, body: "Looks clean!" }));
    await host.nextMsg((m) => m.t === "review.updated");

    guest.ws.send(JSON.stringify({ t: "review.vote", reviewId: "rev-1", vote: "approve" }));
    const voted = await host.nextMsg((m) => m.t === "review.updated" && Object.keys((m.proposal as { votes: Record<string, string> }).votes).length > 0);
    const prop = voted.proposal as { votes: Record<string, string>; comments: { body: string }[] };
    expect(prop.votes[guestId]).toBe("approve");
    expect(prop.comments[0]?.body).toBe("Looks clean!");
  });

  it("[BE-B3-001] handles oversized WebSocket frames and bind errors without crashing", async () => {
    const occupied = new LiveShareRelayServer();
    const bound = await occupied.start({ host: "127.0.0.1", port: 0 });
    try {
      relay = new LiveShareRelayServer();
      await expect(relay.start({ host: "127.0.0.1", port: bound.port })).rejects.toThrow();
      // Subsequent start after failed bind must succeed on a fresh port (not return port 0).
      const started = await relay.start({ host: "127.0.0.1", port: 0 });
      expect(started.port).toBeGreaterThan(0);

      const room = relay.createRoom();
      const host = await connectClient(room.relayUrl, {
        room: room.roomId,
        token: room.token,
        name: "Host",
        role: "host",
        hostSecret: room.hostSecret,
      });
      await host.nextMsg((m) => m.t === "room.welcome");

      const badGuest = await connectClient(room.relayUrl, {
        room: room.roomId,
        token: room.token,
        name: "BadPeer",
      });
      const badWelcome = await badGuest.nextMsg((m) => m.t === "room.welcome");
      const badId = String(badWelcome.peerId);
      // Prevent client-side uncaught error when relay terminates the oversized connection.
      badGuest.ws.on("error", () => {});

      // Send > 2 MiB payload to trigger maxPayload error inside ws on the relay server.
      badGuest.ws.send("x".repeat(2 * 1024 * 1024 + 1024));

      const left = await host.nextMsg((m) => m.t === "peer.left" && m.peerId === badId);
      expect(left.peerId).toBe(badId);
    } finally {
      await occupied.stop();
    }
  });

  it("[BE-B3-002 / BE-B3-005] enforces baseVersion, applies delta changes for room.welcome, restricts snapshot overwrites, and blocks role spoofing", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    const host = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Host",
      role: "host",
      hostSecret: room.hostSecret,
    });
    await host.nextMsg((m) => m.t === "room.welcome");

    // Guest attempting role=host without hostSecret must be downgraded to guest.
    const spoofer = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Spoofer",
      role: "host",
    });
    const spooferWelcome = await spoofer.nextMsg((m) => m.t === "room.welcome");
    expect((spooferWelcome.self as { role: string }).role).toBe("guest");

    const guestB = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "GuestB",
    });
    await guestB.nextMsg((m) => m.t === "room.welcome");

    // Host initializes snapshot v1
    host.ws.send(JSON.stringify({ t: "doc.snapshot", docPath: "main.ts", content: "const a = 1;" }));
    const ack1 = await host.nextMsg((m) => m.t === "doc.ack" && m.docPath === "main.ts");
    expect(ack1.version).toBe(1);
    await spoofer.nextMsg((m) => m.t === "doc.snapshot");
    await guestB.nextMsg((m) => m.t === "doc.snapshot");

    // Guest cannot overwrite existing snapshot or wipe history
    spoofer.ws.send(JSON.stringify({ t: "doc.snapshot", docPath: "main.ts", content: "WIPED" }));
    const snapDenied = await spoofer.nextMsg((m) => m.t === "doc.conflict");
    expect(snapDenied.version).toBe(1);
    expect(snapDenied.content).toBe("const a = 1;");

    // Delta-only doc.update (structured ops, no msg.content) advances version to 2 and updates server content
    spoofer.ws.send(JSON.stringify({ t: "doc.update", docPath: "main.ts", baseVersion: 1, changes: [{ from: 11, to: 12, insert: ";\nconst b = 2;" }] }));
    const ack2 = await spoofer.nextMsg((m) => m.t === "doc.ack" && m.docPath === "main.ts");
    expect(ack2.version).toBe(2);
    await guestB.nextMsg((m) => m.t === "doc.update");

    // Stale baseVersion: 1 from guestB is rejected with doc.conflict containing authoritative v2 content
    guestB.ws.send(JSON.stringify({ t: "doc.update", docPath: "main.ts", baseVersion: 1, changes: [{ from: 10, to: 11, insert: "999" }] }));
    const conflict = await guestB.nextMsg((m) => m.t === "doc.conflict" && m.docPath === "main.ts");
    expect(conflict.version).toBe(2);
    expect(conflict.content).toBe("const a = 1;\nconst b = 2;");

    // CodeMirror ChangeSet JSON delta-only update (baseVersion: 2 -> version 3)
    // "const a = 1;\nconst b = 2;" has length 25; replace "2" at index 23..24 with "3" => [23, [1, "3"], 1]
    guestB.ws.send(JSON.stringify({ t: "doc.update", docPath: "main.ts", baseVersion: 2, changes: [23, [1, "3"], 1] }));
    const ack3 = await guestB.nextMsg((m) => m.t === "doc.ack" && m.docPath === "main.ts");
    expect(ack3.version).toBe(3);

    // Late-joining peer receives up-to-date v3 content in room.welcome docs
    const lateJoiner = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Late",
    });
    const lateWelcome = await lateJoiner.nextMsg((m) => m.t === "room.welcome");
    const docs = lateWelcome.docs as { docPath: string; version: number; content: string }[];
    expect(docs).toEqual([{ docPath: "main.ts", version: 3, content: "const a = 1;\nconst b = 3;" }]);
  });

  it("[BE-B3-005 / BE-B3-006] blocks terminal hijack, review overwrite, enforces bounds, and closes prior hostedRoom", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    expect(() => relay!.createRoom({ token: "too-short" })).toThrow(/at least 32/i);
    const room = relay.createRoom();

    const host = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Host",
      role: "host",
      hostSecret: room.hostSecret,
    });
    const hostWelcome = await host.nextMsg((m) => m.t === "room.welcome");
    const hostId = String(hostWelcome.peerId);
    const guest = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Guest",
    });
    await guest.nextMsg((m) => m.t === "room.welcome");

    // Host shares terminal; guest cannot hijack same terminalId
    host.ws.send(JSON.stringify({ t: "term.share", terminalId: "term-1", title: "Host Shell", readOnly: true }));
    await guest.nextMsg((m) => m.t === "term.shared" && (m.terminal as { terminalId: string }).terminalId === "term-1");
    guest.ws.send(JSON.stringify({ t: "term.share", terminalId: "term-1", title: "Hijacked", readOnly: false }));
    const denied = await guest.nextMsg((m) => m.t === "term.denied");
    expect(denied.terminalId).toBe("term-1");

    // Host creates review; guest cannot overwrite same review id
    host.ws.send(JSON.stringify({ t: "review.propose", id: "rev-own", title: "Original", file: "a.ts", diffText: "+ok" }));
    await guest.nextMsg((m) => m.t === "review.proposed");
    guest.ws.send(JSON.stringify({ t: "review.propose", id: "rev-own", title: "Overwritten", file: "a.ts", diffText: "+bad" }));
    const revDenied = await guest.nextMsg((m) => m.t === "review.denied");
    expect(revDenied.id).toBe("rev-own");

    // Verify original review author & title are intact on welcome
    const late = await connectClient(room.relayUrl, {
      room: room.roomId,
      token: room.token,
      name: "Check",
    });
    const w = await late.nextMsg((m) => m.t === "room.welcome");
    const revs = w.reviews as { id: string; title: string; authorPeerId: string }[];
    expect(revs).toHaveLength(1);
    expect(revs[0].title).toBe("Original");
    expect(revs[0].authorPeerId).toBe(hostId);

    // Overlong docPath is ignored
    host.ws.send(JSON.stringify({ t: "doc.snapshot", docPath: "a".repeat(600), content: "x" }));
    host.ws.send(JSON.stringify({ t: "doc.snapshot", docPath: "ok.ts", content: "y" }));
    const okAck = await host.nextMsg((m) => m.t === "doc.ack");
    expect(okAck.docPath).toBe("ok.ts");

    // startLiveShareHost rejects non-loopback host by default and closes previous hostedRoom cleanly when called again
    const dummyCtx = { userData: "", emit: () => {}, trash: async () => {}, reveal: () => {} } as Ctx;
    await expect(startLiveShareHost(dummyCtx, { host: "0.0.0.0", port: 0 })).rejects.toThrow(/non-loopback/i);
    const r1 = await startLiveShareHost(dummyCtx, { host: "127.0.0.1", port: 0 });
    const c1 = await connectClient(r1.relayUrl, { room: r1.roomId, token: r1.token, name: "P1" });
    await c1.nextMsg((m) => m.t === "room.welcome");
    const closedPromise = new Promise<number>((res) => c1.ws.once("close", (code) => res(code)));
    const r2 = await startLiveShareHost(dummyCtx, { host: "127.0.0.1", port: 0 });
    expect(r2.roomId).not.toBe(r1.roomId);
    await expect(closedPromise).resolves.toBeTypeOf("number");
  });
});
