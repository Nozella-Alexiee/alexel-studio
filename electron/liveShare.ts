// Real-Time Multiplayer Collaboration (CRDT / Rebased Live Share) + Hybrid WebRTC Signaling Relay.
// Supports:
// - Lightweight self-hostable WebSocket signaling & fallback relay (`ws`)
// - Direct WebRTC P2P signaling (`rtc.offer`, `rtc.answer`, `rtc.ice`) with ICE/TURN config
// - Versioned document sync (CodeMirror ChangeSet-compatible updates + snapshots)
// - Multi-cursor presence & Follow-Mode
// - Shared read/write terminal streams (with read-only enforcement)
// - Collaborative AI Diff Review (proposals, comments, approve/reject votes)

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { Ctx } from "./util";

export interface LiveShareIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface LiveSharePeer {
  peerId: string;
  name: string;
  color: string;
  role: "host" | "guest";
  file?: string | null;
  line?: number;
  col?: number;
  selEndLine?: number;
  selEndCol?: number;
  followingPeerId?: string | null;
  joinedAt: number;
}

export interface LiveShareDocUpdate {
  docPath: string;
  baseVersion: number;
  version: number;
  peerId: string;
  /** CodeMirror-compatible ChangeSet JSON or full-text patch payload. */
  changes: unknown;
  content?: string;
  ts: number;
}

export interface LiveShareReviewProposal {
  id: string;
  title: string;
  file: string;
  diffText: string;
  authorPeerId: string;
  votes: Record<string, "approve" | "reject">;
  comments: { id: string; peerId: string; peerName: string; line?: number; body: string; ts: number }[];
  createdAt: number;
}

export interface LiveShareSharedTerminal {
  terminalId: string;
  title: string;
  readOnly: boolean;
  ownerPeerId: string;
}

export interface LiveShareHostInfo {
  roomId: string;
  token: string;
  relayUrl: string;
  port: number;
  joinUrl: string;
  iceServers: LiveShareIceServer[];
  peers: LiveSharePeer[];
}

interface DocState {
  version: number;
  content: string;
  history: LiveShareDocUpdate[];
}

interface RoomState {
  roomId: string;
  token: string;
  iceServers: LiveShareIceServer[];
  peers: Map<string, { ws: WebSocket; meta: LiveSharePeer }>;
  docs: Map<string, DocState>;
  terminals: Map<string, LiveShareSharedTerminal>;
  reviews: Map<string, LiveShareReviewProposal>;
}

const DEFAULT_ICE_SERVERS: LiveShareIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const PEER_COLORS = ["#6366f1", "#ec4899", "#10b981", "#f59e0b", "#06b6d4", "#8b5cf6", "#ef4444", "#14b8a6"];

function safeTokenEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function sendWs(ws: WebSocket, msg: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(room: RoomState, msg: Record<string, unknown>, excludePeerId?: string): void {
  for (const [pid, entry] of room.peers) {
    if (excludePeerId && pid === excludePeerId) continue;
    sendWs(entry.ws, msg);
  }
}

export class LiveShareRelayServer {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, RoomState>();
  private port = 0;
  private host = "127.0.0.1";

  async start(opts?: { host?: string; port?: number }): Promise<{ host: string; port: number; url: string }> {
    if (this.wss) return { host: this.host, port: this.port, url: `ws://${this.host}:${this.port}` };
    this.host = opts?.host ?? "127.0.0.1";
    const desiredPort = opts?.port ?? 0;

    this.wss = new WebSocketServer({ host: this.host, port: desiredPort, maxPayload: 2 * 1024 * 1024 });
    await new Promise<void>((resolve, reject) => {
      this.wss!.once("listening", () => resolve());
      this.wss!.once("error", reject);
    });
    const addr = this.wss.address();
    this.port = typeof addr === "object" && addr ? addr.port : desiredPort;

    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    return { host: this.host, port: this.port, url: `ws://${this.host}:${this.port}` };
  }

  createRoom(opts?: { roomId?: string; token?: string; iceServers?: LiveShareIceServer[] }): {
    roomId: string;
    token: string;
    relayUrl: string;
    port: number;
    joinUrl: string;
    iceServers: LiveShareIceServer[];
  } {
    const roomId = opts?.roomId?.trim() || `room-${randomBytes(4).toString("hex")}`;
    const token = opts?.token?.trim() || randomBytes(16).toString("hex");
    const iceServers = opts?.iceServers?.length ? opts.iceServers : DEFAULT_ICE_SERVERS;
    this.rooms.set(roomId, {
      roomId,
      token,
      iceServers,
      peers: new Map(),
      docs: new Map(),
      terminals: new Map(),
      reviews: new Map(),
    });
    const relayUrl = `ws://${this.host}:${this.port}`;
    return {
      roomId,
      token,
      relayUrl,
      port: this.port,
      joinUrl: `alexel://liveshare/${this.host}:${this.port}/${roomId}?token=${token}`,
      iceServers,
    };
  }

  getRoomPeers(roomId: string): LiveSharePeer[] {
    const r = this.rooms.get(roomId);
    return r ? [...r.peers.values()].map((p) => p.meta) : [];
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${this.host}:${this.port}`);
    } catch {
      ws.close(1008, "Invalid URL");
      return;
    }
    const roomId = url.searchParams.get("room") ?? "";
    const token = url.searchParams.get("token") ?? "";
    const name = (url.searchParams.get("name") ?? "Guest").slice(0, 60);
    const role: "host" | "guest" = url.searchParams.get("role") === "host" ? "host" : "guest";

    const room = this.rooms.get(roomId);
    if (!room || !token || !safeTokenEqual(room.token, token)) {
      ws.close(4001, "Unauthorized room or token");
      return;
    }

    const peerId = `p-${randomBytes(4).toString("hex")}`;
    const color = PEER_COLORS[room.peers.size % PEER_COLORS.length];
    const meta: LiveSharePeer = {
      peerId,
      name,
      color,
      role,
      file: null,
      followingPeerId: null,
      joinedAt: Date.now(),
    };
    room.peers.set(peerId, { ws, meta });

    // Send initial room snapshot (peers, ICE/TURN config, docs, shared terminals, active AI reviews).
    sendWs(ws, {
      t: "room.welcome",
      peerId,
      self: meta,
      iceServers: room.iceServers,
      peers: [...room.peers.values()].map((p) => p.meta),
      docs: [...room.docs.entries()].map(([docPath, d]) => ({ docPath, version: d.version, content: d.content })),
      terminals: [...room.terminals.values()],
      reviews: [...room.reviews.values()],
    });
    broadcast(room, { t: "peer.joined", peer: meta }, peerId);

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleMessage(room, peerId, ws, msg);
    });

    ws.on("close", () => {
      room.peers.delete(peerId);
      broadcast(room, { t: "peer.left", peerId });
    });
  }

  private handleMessage(room: RoomState, peerId: string, ws: WebSocket, msg: Record<string, unknown>): void {
    const t = String(msg.t ?? "");
    const sender = room.peers.get(peerId)?.meta;
    if (!sender) return;

    switch (t) {
      // WebRTC P2P signaling (offer / answer / ICE candidate) targeted to a specific peer.
      case "rtc.offer":
      case "rtc.answer":
      case "rtc.ice": {
        const targetId = String(msg.to ?? "");
        const target = room.peers.get(targetId);
        if (target) sendWs(target.ws, { ...msg, from: peerId });
        return;
      }

      // Multi-cursor presence & Follow-Mode state
      case "presence.update": {
        if (msg.file !== undefined) sender.file = typeof msg.file === "string" ? msg.file : null;
        if (typeof msg.line === "number") sender.line = msg.line;
        if (typeof msg.col === "number") sender.col = msg.col;
        if (typeof msg.selEndLine === "number") sender.selEndLine = msg.selEndLine;
        if (typeof msg.selEndCol === "number") sender.selEndCol = msg.selEndCol;
        if (msg.followingPeerId !== undefined) {
          sender.followingPeerId = typeof msg.followingPeerId === "string" ? msg.followingPeerId : null;
        }
        broadcast(room, { t: "presence.update", peer: sender }, peerId);
        return;
      }

      // Versioned document sync (CodeMirror ChangeSet / CRDT update authority)
      case "doc.snapshot": {
        const docPath = String(msg.docPath ?? "");
        if (!docPath) return;
        const content = String(msg.content ?? "");
        const prev = room.docs.get(docPath);
        const version = (prev?.version ?? 0) + 1;
        room.docs.set(docPath, { version, content, history: [] });
        broadcast(room, { t: "doc.snapshot", docPath, version, content, peerId }, peerId);
        sendWs(ws, { t: "doc.ack", docPath, version });
        return;
      }

      case "doc.update": {
        const docPath = String(msg.docPath ?? "");
        if (!docPath) return;
        const doc = room.docs.get(docPath) ?? { version: 0, content: "", history: [] };
        const baseVersion = Number(msg.baseVersion) || 0;
        const nextVersion = doc.version + 1;
        if (typeof msg.content === "string") doc.content = msg.content;
        const entry: LiveShareDocUpdate = {
          docPath,
          baseVersion,
          version: nextVersion,
          peerId,
          changes: msg.changes ?? null,
          ...(typeof msg.content === "string" ? { content: msg.content } : {}),
          ts: Date.now(),
        };
        doc.version = nextVersion;
        doc.history.push(entry);
        if (doc.history.length > 500) doc.history.shift();
        room.docs.set(docPath, doc);
        sendWs(ws, { t: "doc.ack", docPath, version: nextVersion });
        broadcast(room, { t: "doc.update", update: entry }, peerId);
        return;
      }

      // Shared read/write terminal streams
      case "term.share": {
        const terminalId = String(msg.terminalId ?? "");
        if (!terminalId) return;
        const entry: LiveShareSharedTerminal = {
          terminalId,
          title: String(msg.title ?? "Shared Terminal"),
          readOnly: msg.readOnly !== false,
          ownerPeerId: peerId,
        };
        room.terminals.set(terminalId, entry);
        broadcast(room, { t: "term.shared", terminal: entry });
        return;
      }

      case "term.data": {
        const terminalId = String(msg.terminalId ?? "");
        const term = room.terminals.get(terminalId);
        if (!term || term.ownerPeerId !== peerId) return;
        broadcast(room, { t: "term.data", terminalId, data: String(msg.data ?? "") }, peerId);
        return;
      }

      case "term.input": {
        const terminalId = String(msg.terminalId ?? "");
        const term = room.terminals.get(terminalId);
        if (!term) return;
        if (term.readOnly && term.ownerPeerId !== peerId) {
          sendWs(ws, { t: "term.denied", terminalId, reason: "Terminal is read-only." });
          return;
        }
        const owner = room.peers.get(term.ownerPeerId);
        if (owner) sendWs(owner.ws, { t: "term.input", terminalId, fromPeerId: peerId, data: String(msg.data ?? "") });
        return;
      }

      // Collaborative AI Diff Review
      case "review.propose": {
        const id = String(msg.id ?? `rev-${randomBytes(4).toString("hex")}`);
        const proposal: LiveShareReviewProposal = {
          id,
          title: String(msg.title ?? "AI Diff Review"),
          file: String(msg.file ?? ""),
          diffText: String(msg.diffText ?? "").slice(0, 200_000),
          authorPeerId: peerId,
          votes: {},
          comments: [],
          createdAt: Date.now(),
        };
        room.reviews.set(id, proposal);
        broadcast(room, { t: "review.proposed", proposal });
        return;
      }

      case "review.vote": {
        const id = String(msg.reviewId ?? "");
        const vote = msg.vote === "approve" || msg.vote === "reject" ? msg.vote : null;
        const prop = room.reviews.get(id);
        if (!prop || !vote) return;
        prop.votes[peerId] = vote;
        broadcast(room, { t: "review.updated", proposal: prop });
        return;
      }

      case "review.comment": {
        const id = String(msg.reviewId ?? "");
        const body = String(msg.body ?? "").trim();
        const prop = room.reviews.get(id);
        if (!prop || !body) return;
        prop.comments.push({
          id: `c-${randomBytes(3).toString("hex")}`,
          peerId,
          peerName: sender.name,
          ...(typeof msg.line === "number" ? { line: msg.line } : {}),
          body: body.slice(0, 4000),
          ts: Date.now(),
        });
        broadcast(room, { t: "review.updated", proposal: prop });
        return;
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.wss) return;
    const server = this.wss;
    this.wss = null;
    for (const room of this.rooms.values()) {
      for (const p of room.peers.values()) {
        try {
          p.ws.close(1001, "Server stopped");
          p.ws.terminate();
        } catch {
          /* ignore */
        }
      }
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------------- Singleton Host Session Manager for Electron Main ----------------

let hostedRelay: LiveShareRelayServer | null = null;
let hostedRoom: LiveShareHostInfo | null = null;

export async function startLiveShareHost(
  _ctx: Ctx,
  opts?: { host?: string; port?: number; iceServers?: LiveShareIceServer[] }
): Promise<LiveShareHostInfo> {
  if (!hostedRelay) hostedRelay = new LiveShareRelayServer();
  await hostedRelay.start({ host: opts?.host ?? "127.0.0.1", port: opts?.port ?? 0 });
  const created = hostedRelay.createRoom({ iceServers: opts?.iceServers });
  hostedRoom = { ...created, peers: [] };
  return hostedRoom;
}

export function getLiveShareHostStatus(): LiveShareHostInfo | null {
  if (!hostedRelay || !hostedRoom) return null;
  return {
    ...hostedRoom,
    peers: hostedRelay.getRoomPeers(hostedRoom.roomId),
  };
}

export async function stopLiveShareHost(): Promise<boolean> {
  if (!hostedRelay) return false;
  await hostedRelay.stop();
  hostedRelay = null;
  hostedRoom = null;
  return true;
}
