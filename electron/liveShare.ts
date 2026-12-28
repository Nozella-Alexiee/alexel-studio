// Real-Time Multiplayer Collaboration (CRDT / Rebased Live Share) + Hybrid WebRTC Signaling Relay.
// Supports:
// - Lightweight self-hostable WebSocket signaling & fallback relay (`ws`)
// - Direct WebRTC P2P signaling (`rtc.offer`, `rtc.answer`, `rtc.ice`) with ICE/TURN config
// - Versioned document sync (CodeMirror ChangeSet-compatible updates + snapshots)
// - Multi-cursor presence & Follow-Mode
// - Shared read/write terminal streams (with read-only enforcement)
// - Collaborative AI Diff Review (proposals, comments, approve/reject votes)

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { isAppPackaged, type Ctx } from "./util";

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
  hostSecret?: string;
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
  hostSecret: string;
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

const MAX_PEERS = 50;
const MAX_DOCS = 200;
const MAX_DOC_PATH = 512;
const MAX_DOC_CHARS = 1_000_000;
const MAX_TERMINALS = 32;
const MAX_REVIEWS = 100;
const MAX_COMMENTS = 500;

function safeTokenEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Apply structured edits (`{ from, to?, insert? }[]`) or CodeMirror `ChangeSet.toJSON()`
 * onto `content`. Returns `null` if `changes` is invalid or out-of-bounds.
 */
export function applyDocChanges(content: string, changes: unknown): string | null {
  if (!Array.isArray(changes)) return null;
  if (changes.length === 0) return content;

  // Format 1: Array<{ from: number; to?: number; insert?: string }>
  if (typeof changes[0] === "object" && changes[0] !== null && !Array.isArray(changes[0]) && "from" in changes[0]) {
    const ops: { from: number; to: number; insert: string }[] = [];
    for (const rawOp of changes) {
      if (typeof rawOp !== "object" || rawOp === null || Array.isArray(rawOp)) return null;
      const op = rawOp as Record<string, unknown>;
      const from = op.from;
      const to = op.to === undefined ? from : op.to;
      const insert = op.insert === undefined ? "" : op.insert;
      if (
        typeof from !== "number" ||
        !Number.isInteger(from) ||
        typeof to !== "number" ||
        !Number.isInteger(to) ||
        typeof insert !== "string" ||
        from < 0 ||
        to < from ||
        to > content.length
      ) {
        return null;
      }
      ops.push({ from, to, insert });
    }
    ops.sort((a, b) => a.from - b.from || a.to - b.to);
    let out = "";
    let pos = 0;
    for (const op of ops) {
      if (op.from < pos) return null;
      out += content.slice(pos, op.from) + op.insert;
      pos = op.to;
    }
    out += content.slice(pos);
    return out;
  }

  // Format 2: CodeMirror ChangeSet.toJSON() -> Array<number | [delLen, ...insertedLines]>
  let out = "";
  let pos = 0;
  for (const part of changes) {
    if (typeof part === "number") {
      if (!Number.isInteger(part) || part < 0 || pos + part > content.length) return null;
      out += content.slice(pos, pos + part);
      pos += part;
    } else if (Array.isArray(part) && part.length >= 1) {
      const delLen = part[0];
      if (typeof delLen !== "number" || !Number.isInteger(delLen) || delLen < 0 || pos + delLen > content.length) {
        return null;
      }
      const lines: string[] = [];
      for (let i = 1; i < part.length; i++) {
        if (typeof part[i] !== "string") return null;
        lines.push(part[i] as string);
      }
      pos += delLen;
      out += lines.join("\n");
    } else {
      return null;
    }
  }
  if (pos !== content.length) return null;
  return out;
}

function sendWs(ws: WebSocket, msg: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* ignore transient socket send errors */
    }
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
    const wantHost = opts?.host ?? "127.0.0.1";
    const wantPort = opts?.port ?? 0;
    if (this.wss) {
      if (this.host === wantHost && (wantPort === 0 || this.port === wantPort)) {
        return { host: this.host, port: this.port, url: `ws://${this.host}:${this.port}` };
      }
      await this.stop();
    }
    this.host = wantHost;
    const desiredPort = wantPort;

    const server = new WebSocketServer({ host: this.host, port: desiredPort, maxPayload: 2 * 1024 * 1024 });
    this.wss = server;
    try {
      await new Promise<void>((resolve, reject) => {
        const onListen = () => {
          server.off("error", onErr);
          resolve();
        };
        const onErr = (err: Error) => {
          server.off("listening", onListen);
          reject(err);
        };
        server.once("listening", onListen);
        server.once("error", onErr);
      });
    } catch (err) {
      this.wss = null;
      this.port = 0;
      try {
        server.close();
      } catch {
        /* ignore */
      }
      throw err;
    }

    const addr = server.address();
    this.port = typeof addr === "object" && addr ? addr.port : desiredPort;

    server.on("error", (err) => {
      console.warn("[LiveShareRelayServer] WebSocketServer error:", err);
    });

    server.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    return { host: this.host, port: this.port, url: `ws://${this.host}:${this.port}` };
  }

  createRoom(opts?: { roomId?: string; token?: string; hostSecret?: string; iceServers?: LiveShareIceServer[] }): {
    roomId: string;
    token: string;
    hostSecret: string;
    relayUrl: string;
    port: number;
    joinUrl: string;
    iceServers: LiveShareIceServer[];
  } {
    const roomId = opts?.roomId?.trim() || `room-${randomBytes(4).toString("hex")}`;
    const rawToken = opts?.token?.trim();
    const rawHostSecret = opts?.hostSecret?.trim();
    if (rawToken !== undefined && rawToken.length < 32) {
      throw new Error("Live Share room token must be at least 32 characters.");
    }
    if (rawHostSecret !== undefined && rawHostSecret.length < 32) {
      throw new Error("Live Share hostSecret must be at least 32 characters.");
    }
    const token = rawToken || randomBytes(24).toString("hex");
    const hostSecret = rawHostSecret || randomBytes(24).toString("hex");
    const iceServers = opts?.iceServers?.length ? opts.iceServers : DEFAULT_ICE_SERVERS;
    this.rooms.set(roomId, {
      roomId,
      token,
      hostSecret,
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
      hostSecret,
      relayUrl,
      port: this.port,
      // Store token in URL fragment (#token=...) so it is never transmitted in HTTP/WS query logs.
      joinUrl: `alexel://liveshare/${this.host}:${this.port}/${roomId}#token=${token}`,
      iceServers,
    };
  }

  removeRoom(roomId: string): void {
    const r = this.rooms.get(roomId);
    if (!r) return;
    for (const p of r.peers.values()) {
      try {
        p.ws.close(1001, "Room closed");
        p.ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.rooms.delete(roomId);
  }

  getRoomPeers(roomId: string): LiveSharePeer[] {
    const r = this.rooms.get(roomId);
    return r ? [...r.peers.values()].map((p) => p.meta) : [];
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    let joinedRoom: RoomState | null = null;
    let joinedPeerId: string | null = null;
    let authTimer: ReturnType<typeof setTimeout> | null = null;
    const clearAuthTimer = () => {
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
    };
    const cleanupPeer = () => {
      clearAuthTimer();
      if (joinedRoom && joinedPeerId) {
        for (const [termId, term] of joinedRoom.terminals) {
          if (term.ownerPeerId === joinedPeerId) {
            joinedRoom.terminals.delete(termId);
            broadcast(joinedRoom, { t: "term.unshared", terminalId: termId });
          }
        }
        if (joinedRoom.peers.delete(joinedPeerId)) {
          broadcast(joinedRoom, { t: "peer.left", peerId: joinedPeerId });
        }
        joinedPeerId = null;
        joinedRoom = null;
      }
    };

    // Always attach error listener first so oversized/malformed frames never crash main process.
    ws.on("error", () => {
      cleanupPeer();
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });

    ws.on("close", cleanupPeer);

    // Block cross-site WebSocket hijacking (CSWSH) from arbitrary web origins.
    // Packaged Electron renderer uses app://alexel; dev builds also allow VITE_DEV_SERVER_URL.
    const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (rawOrigin) {
      const lowerOrigin = rawOrigin.toLowerCase();
      const devUrl = !isAppPackaged() ? (process.env.VITE_DEV_SERVER_URL ?? "").trim().toLowerCase().replace(/\/+$/, "") : "";
      const isAllowedOrigin =
        lowerOrigin === "app://alexel" ||
        (devUrl !== "" && lowerOrigin === devUrl);
      if (!isAllowedOrigin) {
        ws.close(4003, "Origin not allowed");
        return;
      }
    }

    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${this.host}:${this.port}`);
    } catch {
      ws.close(1008, "Invalid URL");
      return;
    }

    // Reject secrets passed in URL query strings so tokens/hostSecrets never leak into logs or history.
    if (url.searchParams.has("token") || url.searchParams.has("hostSecret")) {
      ws.close(4001, "Credentials must be sent in the initial auth frame, not URL query parameters");
      return;
    }

    const completeAuth = (params: {
      roomId: string;
      token: string;
      name: string;
      requestedRole: string | null;
      hostSecret: string;
    }) => {
      clearAuthTimer();
      const room = this.rooms.get(params.roomId);
      if (!room || !params.token || !safeTokenEqual(room.token, params.token)) {
        ws.close(4001, "Unauthorized room or token");
        return;
      }
      if (room.peers.size >= MAX_PEERS) {
        ws.close(4002, "Room is full");
        return;
      }

      const role: "host" | "guest" =
        params.requestedRole === "host" && params.hostSecret && safeTokenEqual(room.hostSecret, params.hostSecret)
          ? "host"
          : "guest";

      const peerId = `p-${randomBytes(4).toString("hex")}`;
      const color = PEER_COLORS[room.peers.size % PEER_COLORS.length];
      const meta: LiveSharePeer = {
        peerId,
        name: (params.name || "Guest").slice(0, 60),
        color,
        role,
        file: null,
        followingPeerId: null,
        joinedAt: Date.now(),
      };
      joinedRoom = room;
      joinedPeerId = peerId;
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
    };

    // Require an initial { t: "auth", room, token, name?, role?, hostSecret? } frame within 5s.
    authTimer = setTimeout(() => {
      if (!joinedRoom) {
        try {
          ws.close(4001, "Authentication timeout");
        } catch {
          /* ignore */
        }
      }
    }, 5000);

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!joinedRoom || !joinedPeerId) {
        if (String(msg.t ?? "") !== "auth") {
          ws.close(4001, "Authentication required");
          return;
        }
        completeAuth({
          roomId: String(msg.room ?? msg.roomId ?? ""),
          token: String(msg.token ?? ""),
          name: String(msg.name ?? "Guest"),
          requestedRole: typeof msg.role === "string" ? msg.role : null,
          hostSecret: String(msg.hostSecret ?? ""),
        });
        return;
      }
      this.handleMessage(joinedRoom, joinedPeerId, ws, msg);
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
        if (msg.file !== undefined) sender.file = typeof msg.file === "string" ? msg.file.slice(0, MAX_DOC_PATH) : null;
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
        if (!docPath || docPath.length > MAX_DOC_PATH) return;
        const content = String(msg.content ?? "");
        if (content.length > MAX_DOC_CHARS) {
          const prev = room.docs.get(docPath);
          sendWs(ws, {
            t: "doc.conflict",
            docPath,
            version: prev?.version ?? 0,
            content: prev?.content ?? "",
            reason: "Document exceeds maximum allowed size.",
          });
          return;
        }
        const prev = room.docs.get(docPath);
        if (prev && sender.role !== "host") {
          sendWs(ws, {
            t: "doc.conflict",
            docPath,
            version: prev.version,
            content: prev.content,
            reason: "Host authorization required to reset an existing document snapshot.",
          });
          return;
        }
        if (!prev && room.docs.size >= MAX_DOCS) return;
        const version = (prev?.version ?? 0) + 1;
        room.docs.set(docPath, { version, content, history: [] });
        broadcast(room, { t: "doc.snapshot", docPath, version, content, peerId }, peerId);
        sendWs(ws, { t: "doc.ack", docPath, version });
        return;
      }

      case "doc.update": {
        const docPath = String(msg.docPath ?? "");
        if (!docPath || docPath.length > MAX_DOC_PATH) return;
        const existing = room.docs.get(docPath);
        if (!existing && room.docs.size >= MAX_DOCS) return;
        const doc = existing ?? { version: 0, content: "", history: [] };
        const rawBase = msg.baseVersion;
        const baseVersion = typeof rawBase === "number" && Number.isInteger(rawBase) && rawBase >= 0 ? rawBase : -1;

        if (baseVersion !== doc.version) {
          sendWs(ws, {
            t: "doc.conflict",
            docPath,
            baseVersion,
            expectedVersion: doc.version,
            version: doc.version,
            content: doc.content,
            reason: "Stale baseVersion",
          });
          return;
        }

        const applied = applyDocChanges(doc.content, msg.changes);
        let nextContent: string | null = applied;
        // Only host (or initial doc creation) may fall back to full-content replacement when changes are omitted/invalid.
        if (nextContent === null && typeof msg.content === "string" && (sender.role === "host" || !existing)) {
          nextContent = msg.content;
        }
        if (nextContent === null || nextContent.length > MAX_DOC_CHARS) {
          sendWs(ws, {
            t: "doc.conflict",
            docPath,
            baseVersion,
            expectedVersion: doc.version,
            version: doc.version,
            content: doc.content,
            reason: nextContent === null ? "Invalid document changes payload" : "Document exceeds maximum allowed size.",
          });
          return;
        }

        const nextVersion = doc.version + 1;
        doc.content = nextContent;
        const entry: LiveShareDocUpdate = {
          docPath,
          baseVersion,
          version: nextVersion,
          peerId,
          changes: msg.changes ?? null,
          // Always broadcast authoritative server-computed content when full content is included.
          ...(typeof msg.content === "string" ? { content: nextContent } : {}),
          ts: Date.now(),
        };
        doc.version = nextVersion;
        doc.history.push({ ...entry, content: undefined });
        if (doc.history.length > 50) doc.history.shift();
        room.docs.set(docPath, doc);
        sendWs(ws, { t: "doc.ack", docPath, version: nextVersion });
        broadcast(room, { t: "doc.update", update: entry }, peerId);
        return;
      }

      // Shared read/write terminal streams
      case "term.share": {
        const terminalId = String(msg.terminalId ?? "").slice(0, 128);
        if (!terminalId) return;
        const existing = room.terminals.get(terminalId);
        if (existing && existing.ownerPeerId !== peerId && sender.role !== "host") {
          sendWs(ws, { t: "term.denied", terminalId, reason: "Terminal owned by another peer." });
          return;
        }
        if (!existing && room.terminals.size >= MAX_TERMINALS) return;
        const entry: LiveShareSharedTerminal = {
          terminalId,
          title: String(msg.title ?? "Shared Terminal").slice(0, 120),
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
        const rawId = typeof msg.id === "string" ? msg.id.trim().slice(0, 128) : "";
        const id = rawId || `rev-${randomBytes(4).toString("hex")}`;
        const existing = room.reviews.get(id);
        if (existing && existing.authorPeerId !== peerId && sender.role !== "host") {
          sendWs(ws, { t: "review.denied", id, reason: "Review owned by another peer." });
          return;
        }
        if (!existing && room.reviews.size >= MAX_REVIEWS) return;
        const proposal: LiveShareReviewProposal = {
          id,
          title: String(msg.title ?? "AI Diff Review").slice(0, 200),
          file: String(msg.file ?? "").slice(0, MAX_DOC_PATH),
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
        if (!(peerId in prop.votes) && Object.keys(prop.votes).length >= 500) return;
        prop.votes[peerId] = vote;
        broadcast(room, { t: "review.updated", proposal: prop });
        return;
      }

      case "review.comment": {
        const id = String(msg.reviewId ?? "");
        const body = String(msg.body ?? "").trim();
        const prop = room.reviews.get(id);
        if (!prop || !body || prop.comments.length >= MAX_COMMENTS) return;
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
    this.port = 0;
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
    for (const client of server.clients) {
      try {
        client.close(1001, "Server stopped");
        client.terminate();
      } catch {
        /* ignore */
      }
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------------- Singleton Host Session Manager for Electron Main ----------------

let hostedRelay: LiveShareRelayServer | null = null;
let hostedRoom: LiveShareHostInfo | null = null;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export async function startLiveShareHost(
  _ctx: Ctx,
  opts?: { host?: string; port?: number; allowNonLoopback?: boolean; iceServers?: LiveShareIceServer[] }
): Promise<LiveShareHostInfo> {
  const host = (opts?.host ?? "127.0.0.1").trim() || "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host.toLowerCase()) && opts?.allowNonLoopback !== true) {
    throw new Error(`Refusing to bind Live Share relay to non-loopback host "${host}" without explicit allowNonLoopback.`);
  }
  if (!hostedRelay) hostedRelay = new LiveShareRelayServer();
  await hostedRelay.start({ host, port: opts?.port ?? 0 });
  if (hostedRoom) {
    hostedRelay.removeRoom(hostedRoom.roomId);
    hostedRoom = null;
  }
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
