import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { LiveShareRelayServer } from "./liveShare";

let relay: LiveShareRelayServer | null = null;
const sockets: WebSocket[] = [];

function connectClient(url: string): Promise<{ ws: WebSocket; nextMsg: (pred?: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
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

    ws.once("open", () => resolve({ ws, nextMsg }));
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
});

describe("Phase 6: Real-Time Multiplayer Collaboration (CRDT Live Share & Hybrid WebRTC Signaling)", () => {
  it("authenticates room tokens, relays WebRTC P2P signaling, syncs documents, presence/follow, shared terminals, and AI diff reviews", async () => {
    relay = new LiveShareRelayServer();
    await relay.start({ host: "127.0.0.1", port: 0 });
    const room = relay.createRoom();

    // 1. Reject unauthorized token
    const badCode = await new Promise<number>((resolve) => {
      const bad = new WebSocket(`${room.relayUrl}?room=${room.roomId}&token=wrong&name=Eve`);
      bad.once("close", (code) => resolve(code));
    });
    expect(badCode).toBe(4001);

    // 2. Connect Host & Guest
    const host = await connectClient(`${room.relayUrl}?room=${room.roomId}&token=${room.token}&name=HostAlice&role=host`);
    const hostWelcome = await host.nextMsg((m) => m.t === "room.welcome");
    const hostId = String(hostWelcome.peerId);

    const guest = await connectClient(`${room.relayUrl}?room=${room.roomId}&token=${room.token}&name=GuestBob&role=guest`);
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

    guest.ws.send(JSON.stringify({ t: "doc.update", docPath: "src/app.ts", baseVersion: 1, changes: [[12, " + 2"]], content: "const x = 1 + 2;\n" }));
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
});
