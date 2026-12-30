// Renderer Live Share client: Hybrid WebRTC P2P DataChannel + WebSocket Relay fallback.
// Manages session state, multi-cursor peer presence, follow-mode, shared terminal streams,
// and collaborative AI diff reviews.

import { create } from "zustand";

export interface CollabPeer {
  peerId: string;
  name: string;
  color: string;
  role: "host" | "guest";
  file?: string | null;
  line?: number;
  col?: number;
  followingPeerId?: string | null;
}

export interface CollabReview {
  id: string;
  title: string;
  file: string;
  diffText: string;
  authorPeerId: string;
  votes: Record<string, "approve" | "reject">;
  comments: { id: string; peerId: string; peerName: string; line?: number; body: string; ts: number }[];
}

export interface CollabSharedTerminal {
  terminalId: string;
  title: string;
  readOnly: boolean;
  ownerPeerId: string;
}

export type CollabDocEvent =
  | { type: "snapshot"; docPath: string; version: number; content: string; peerId?: string }
  | { type: "update"; docPath: string; baseVersion: number; version: number; peerId: string; changes: unknown; content?: string }
  | { type: "conflict"; docPath: string; version: number; content: string; reason?: string };

export type CollabTerminalEvent =
  | { type: "shared"; terminal: CollabSharedTerminal }
  | { type: "data"; terminalId: string; data: string }
  | { type: "input"; terminalId: string; fromPeerId: string; data: string }
  | { type: "denied"; terminalId: string; reason: string };

export interface CollabState {
  connected: boolean;
  transport: "disconnected" | "relay" | "webrtc-p2p";
  role: "host" | "guest" | null;
  roomId: string | null;
  joinUrl: string | null;
  selfPeerId: string | null;
  followingPeerId: string | null;
  peers: CollabPeer[];
  terminals: CollabSharedTerminal[];
  reviews: CollabReview[];
  error: string | null;
}

export const useCollabStore = create<CollabState>(() => ({
  connected: false,
  transport: "disconnected",
  role: null,
  roomId: null,
  joinUrl: null,
  selfPeerId: null,
  followingPeerId: null,
  peers: [],
  terminals: [],
  reviews: [],
  error: null,
}));

type PendingDocOp =
  | { kind: "snapshot"; content: string }
  | { kind: "update"; changes: unknown; content?: string };

interface DocSyncEntry {
  version: number;
  content: string;
  inFlight: boolean;
  pending: PendingDocOp[];
}

interface RtcPeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  polite: boolean;
  makingOffer: boolean;
}

let ws: WebSocket | null = null;
let activeHostSession = false;
const rtcPeers = new Map<string, RtcPeerEntry>();
const earlyIceByPeer = new Map<string, RTCIceCandidateInit[]>();
const docStates = new Map<string, DocSyncEntry>();
const docListeners = new Set<(ev: CollabDocEvent) => void>();
const terminalListeners = new Set<(ev: CollabTerminalEvent) => void>();
let followCallback: ((file: string, line?: number) => void) | null = null;

export function setLiveShareFollowHandler(fn: ((file: string, line?: number) => void) | null) {
  followCallback = fn;
}

export function onLiveShareDocEvent(cb: (ev: CollabDocEvent) => void): () => void {
  docListeners.add(cb);
  return () => {
    docListeners.delete(cb);
  };
}

export function onLiveShareTerminalEvent(cb: (ev: CollabTerminalEvent) => void): () => void {
  terminalListeners.add(cb);
  return () => {
    terminalListeners.delete(cb);
  };
}

function emitDocEvent(ev: CollabDocEvent) {
  for (const cb of docListeners) {
    try {
      cb(ev);
    } catch {
      /* ignore */
    }
  }
}

function emitTerminalEvent(ev: CollabTerminalEvent) {
  for (const cb of terminalListeners) {
    try {
      cb(ev);
    } catch {
      /* ignore */
    }
  }
}

/** Pure Live Share change applier supporting `{ from, to?, insert? }` ops and CM6 ChangeSet JSON arrays. */
export function applyChangesToContent(content: string, changes: unknown): string | null {
  try {
    if (!Array.isArray(changes)) return null;
    if (changes.length === 0) return content;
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
      return out + content.slice(pos);
    }
    // Serialized ChangeSet JSON: number = retain N chars; [delLen, ...lines] = replace delLen chars with lines.join("\n").
    let pos = 0;
    let out = "";
    for (const part of changes) {
      if (typeof part === "number") {
        if (!Number.isInteger(part) || part < 0 || pos + part > content.length) return null;
        out += content.slice(pos, pos + part);
        pos += part;
      } else if (Array.isArray(part) && part.length >= 1 && typeof part[0] === "number" && Number.isInteger(part[0]) && part[0] >= 0) {
        const delLen = part[0];
        if (pos + delLen > content.length) return null;
        pos += delLen;
        if (part.length > 1) {
          const lines: string[] = [];
          for (let i = 1; i < part.length; i++) {
            if (typeof part[i] !== "string") return null;
            lines.push(part[i] as string);
          }
          out += lines.join("\n");
        }
      } else {
        return null;
      }
    }
    return pos === content.length ? out : null;
  } catch {
    return null;
  }
}

export function isLiveShareConnected(): boolean {
  return useCollabStore.getState().connected && ws?.readyState === WebSocket.OPEN;
}

export function hasLiveShareDoc(docPath: string): boolean {
  return docStates.has(docPath);
}

export function getLiveShareDoc(docPath: string): { version: number; content: string } | undefined {
  const entry = docStates.get(docPath);
  return entry ? { version: entry.version, content: entry.content } : undefined;
}

function sendRelay(msg: Record<string, unknown>) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastData(msg: Record<string, unknown>) {
  const st = useCollabStore.getState();
  const otherPeers = st.peers.filter((p) => p.peerId !== st.selfPeerId);
  const allOpen =
    otherPeers.length > 0 && otherPeers.every((p) => rtcPeers.get(p.peerId)?.dc?.readyState === "open");

  if (allOpen) {
    const serialized = JSON.stringify(msg);
    let failed = false;
    for (const p of otherPeers) {
      const dc = rtcPeers.get(p.peerId)?.dc;
      if (dc && dc.readyState === "open") {
        try {
          dc.send(serialized);
        } catch {
          failed = true;
        }
      } else {
        failed = true;
      }
    }
    if (!failed) return;
  }
  sendRelay(msg);
}

function cleanupRtc() {
  for (const { pc, dc } of rtcPeers.values()) {
    try {
      dc?.close();
      pc.close();
    } catch {
      /* ignore */
    }
  }
  rtcPeers.clear();
  earlyIceByPeer.clear();
}

function toRtcDescription(sdp: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  return typeof RTCSessionDescription === "function" ? new RTCSessionDescription(sdp) : sdp;
}

function toRtcCandidate(cand: RTCIceCandidateInit): RTCIceCandidateInit {
  return typeof RTCIceCandidate === "function" ? new RTCIceCandidate(cand) : cand;
}

function setupRtcConnection(peerId: string, iceServers: RTCIceServer[], initiator: boolean) {
  if (typeof RTCPeerConnection === "undefined") return;
  const existing = rtcPeers.get(peerId);
  if (existing) {
    try {
      existing.dc?.close();
      existing.pc.close();
    } catch {
      /* ignore */
    }
    rtcPeers.delete(peerId);
  }
  const pc = new RTCPeerConnection({ iceServers });
  const selfId = useCollabStore.getState().selfPeerId ?? "";
  const early = earlyIceByPeer.get(peerId) ?? [];
  earlyIceByPeer.delete(peerId);
  const entry: RtcPeerEntry = {
    pc,
    dc: null,
    pendingIce: early,
    polite: selfId < peerId,
    makingOffer: false,
  };
  rtcPeers.set(peerId, entry);

  const updateTransport = () => {
    const anyOpen = [...rtcPeers.values()].some((x) => x.dc?.readyState === "open");
    if (anyOpen) {
      useCollabStore.setState({ transport: "webrtc-p2p" });
    } else if (ws?.readyState === WebSocket.OPEN) {
      useCollabStore.setState({ transport: "relay" });
    }
  };

  const teardownIfDead = (state: string | undefined) => {
    if (state === "failed" || state === "closed" || state === "disconnected") {
      if (rtcPeers.get(peerId) === entry) {
        try {
          entry.dc?.close();
          pc.close();
        } catch {
          /* ignore */
        }
        rtcPeers.delete(peerId);
        updateTransport();
      }
    }
  };

  const wireDc = (dc: RTCDataChannel) => {
    entry.dc = dc;
    dc.onopen = updateTransport;
    dc.onmessage = (ev) => {
      try {
        handleIncoming(JSON.parse(String(ev.data)) as Record<string, unknown>, iceServers);
      } catch {
        /* ignore */
      }
    };
    dc.onclose = updateTransport;
  };

  pc.onicecandidate = (ev) => {
    if (ev.candidate) sendRelay({ t: "rtc.ice", to: peerId, candidate: ev.candidate.toJSON() });
  };

  pc.onconnectionstatechange = () => teardownIfDead(pc.connectionState);
  pc.oniceconnectionstatechange = () => teardownIfDead(pc.iceConnectionState);

  if (initiator) {
    wireDc(pc.createDataChannel("alexel-collab", { ordered: true }));
    entry.makingOffer = true;
    void pc
      .createOffer()
      .then((offer) => pc.setLocalDescription(offer).then(() => sendRelay({ t: "rtc.offer", to: peerId, sdp: offer })))
      .catch(() => {})
      .finally(() => {
        entry.makingOffer = false;
      });
  } else {
    pc.ondatachannel = (ev) => wireDc(ev.channel);
  }
}

async function flushPendingIce(entry: RtcPeerEntry) {
  while (entry.pendingIce.length > 0 && entry.pc.remoteDescription) {
    const cand = entry.pendingIce.shift()!;
    await entry.pc.addIceCandidate(toRtcCandidate(cand)).catch(() => {});
  }
}

function handleIncoming(msg: Record<string, unknown>, iceServers: RTCIceServer[]) {
  const t = String(msg.t ?? "");
  const st = useCollabStore.getState();

  if (t === "room.welcome") {
    const peers = (msg.peers as CollabPeer[]) ?? [];
    const selfId = String(msg.peerId ?? "");
    const selfMeta = msg.self as CollabPeer | undefined;
    const servers = (msg.iceServers as RTCIceServer[]) ?? iceServers;
    const docs = Array.isArray(msg.docs)
      ? (msg.docs as { docPath: string; version: number; content: string }[])
      : [];
    const terminals = Array.isArray(msg.terminals) ? (msg.terminals as CollabSharedTerminal[]) : [];

    docStates.clear();
    for (const d of docs) {
      if (!d || typeof d.docPath !== "string") continue;
      docStates.set(d.docPath, {
        version: Number(d.version) || 0,
        content: String(d.content ?? ""),
        inFlight: false,
        pending: [],
      });
    }

    useCollabStore.setState({
      connected: true,
      transport: "relay",
      selfPeerId: selfId,
      role: selfMeta?.role ?? st.role,
      peers,
      terminals,
      reviews: (msg.reviews as CollabReview[]) ?? [],
      error: null,
    });

    for (const d of docs) {
      if (d && typeof d.docPath === "string") {
        emitDocEvent({
          type: "snapshot",
          docPath: d.docPath,
          version: Number(d.version) || 0,
          content: String(d.content ?? ""),
        });
      }
    }

    for (const p of peers) {
      if (p.peerId !== selfId) setupRtcConnection(p.peerId, servers, true);
    }
    return;
  }

  if (t === "peer.joined" && msg.peer) {
    const p = msg.peer as CollabPeer;
    useCollabStore.setState((s) => ({ peers: [...s.peers.filter((x) => x.peerId !== p.peerId), p] }));
    return;
  }

  if (t === "peer.left") {
    const pid = String(msg.peerId ?? "");
    earlyIceByPeer.delete(pid);
    const rtc = rtcPeers.get(pid);
    if (rtc) {
      rtc.dc?.close();
      rtc.pc.close();
      rtcPeers.delete(pid);
    }
    useCollabStore.setState((s) => ({
      peers: s.peers.filter((x) => x.peerId !== pid),
      followingPeerId: s.followingPeerId === pid ? null : s.followingPeerId,
    }));
    return;
  }

  if (t === "presence.update" && msg.peer) {
    const p = msg.peer as CollabPeer;
    useCollabStore.setState((s) => ({
      peers: s.peers.map((x) => (x.peerId === p.peerId ? { ...x, ...p } : x)),
    }));
    if (st.followingPeerId === p.peerId && p.file && followCallback) {
      followCallback(p.file, p.line);
    }
    return;
  }

  if (t === "doc.snapshot") {
    const docPath = String(msg.docPath ?? "");
    const peerId = typeof msg.peerId === "string" ? msg.peerId : undefined;
    if (!docPath || (peerId && peerId === st.selfPeerId)) return;
    const version = Number(msg.version) || 0;
    const content = String(msg.content ?? "");
    docStates.set(docPath, { version, content, inFlight: false, pending: [] });
    emitDocEvent({ type: "snapshot", docPath, version, content, peerId });
    return;
  }

  if (t === "doc.update") {
    const rawUpd = (msg.update && typeof msg.update === "object" ? msg.update : msg) as Record<string, unknown>;
    const docPath = String(rawUpd.docPath ?? "");
    const peerId = String(rawUpd.peerId ?? "");
    if (!docPath || (peerId && peerId === st.selfPeerId)) return;
    const baseVersion = Number(rawUpd.baseVersion) || 0;
    const version = Number(rawUpd.version) || 0;
    const content = typeof rawUpd.content === "string" ? rawUpd.content : undefined;
    const entry = docStates.get(docPath) ?? { version: 0, content: "", inFlight: false, pending: [] };
    entry.version = version;
    if (content !== undefined) {
      entry.content = content;
    } else if (rawUpd.changes !== undefined && rawUpd.changes !== null) {
      const next = applyChangesToContent(entry.content, rawUpd.changes);
      if (next !== null) entry.content = next;
    }
    docStates.set(docPath, entry);
    emitDocEvent({
      type: "update",
      docPath,
      baseVersion,
      version,
      peerId,
      changes: rawUpd.changes ?? null,
      ...(content !== undefined ? { content } : {}),
    });
    return;
  }

  if (t === "doc.ack") {
    const docPath = String(msg.docPath ?? "");
    const version = Number(msg.version) || 0;
    if (!docPath) return;
    const entry = docStates.get(docPath) ?? { version, content: "", inFlight: false, pending: [] };
    entry.version = version;
    entry.inFlight = false;
    docStates.set(docPath, entry);
    if (entry.pending.length > 0 && ws?.readyState === WebSocket.OPEN) {
      const next = entry.pending.shift()!;
      entry.inFlight = true;
      if (next.kind === "snapshot") {
        entry.content = next.content;
        sendRelay({ t: "doc.snapshot", docPath, content: next.content });
      } else {
        if (typeof next.content === "string") {
          entry.content = next.content;
        } else if (next.changes !== undefined && next.changes !== null) {
          const updated = applyChangesToContent(entry.content, next.changes);
          if (updated !== null) entry.content = updated;
        }
        sendRelay({
          t: "doc.update",
          docPath,
          baseVersion: entry.version,
          changes: next.changes,
          ...(typeof next.content === "string" ? { content: next.content } : {}),
        });
      }
    }
    return;
  }

  if (t === "doc.conflict" || t === "doc.rejected") {
    const docPath = String(msg.docPath ?? "");
    if (!docPath) return;
    const version = Number(msg.version) || 0;
    const content = String(msg.content ?? "");
    const reason = typeof msg.reason === "string" ? msg.reason : undefined;
    docStates.set(docPath, { version, content, inFlight: false, pending: [] });
    emitDocEvent({ type: "conflict", docPath, version, content, reason });
    return;
  }

  if (t === "term.shared" && msg.terminal) {
    const terminal = msg.terminal as CollabSharedTerminal;
    useCollabStore.setState((s) => ({
      terminals: [...s.terminals.filter((x) => x.terminalId !== terminal.terminalId), terminal],
    }));
    emitTerminalEvent({ type: "shared", terminal });
    return;
  }

  if (t === "term.data") {
    emitTerminalEvent({
      type: "data",
      terminalId: String(msg.terminalId ?? ""),
      data: String(msg.data ?? ""),
    });
    return;
  }

  if (t === "term.input") {
    emitTerminalEvent({
      type: "input",
      terminalId: String(msg.terminalId ?? ""),
      fromPeerId: String(msg.fromPeerId ?? ""),
      data: String(msg.data ?? ""),
    });
    return;
  }

  if (t === "term.denied") {
    emitTerminalEvent({
      type: "denied",
      terminalId: String(msg.terminalId ?? ""),
      reason: String(msg.reason ?? "Terminal denied"),
    });
    return;
  }

  if (t === "rtc.offer" && msg.from && msg.sdp) {
    const from = String(msg.from);
    if (!rtcPeers.has(from)) setupRtcConnection(from, iceServers, false);
    const entry = rtcPeers.get(from);
    if (entry) {
      const state = entry.pc.signalingState;
      const isUnstable = typeof state === "string" && state !== "stable";
      const offerCollision = entry.makingOffer || isUnstable;
      if (offerCollision && !entry.polite) {
        return;
      }
      void (async () => {
        try {
          if (offerCollision && isUnstable) {
            await entry.pc.setLocalDescription({ type: "rollback" } as RTCSessionDescriptionInit).catch(() => {});
          }
          await entry.pc.setRemoteDescription(toRtcDescription(msg.sdp as RTCSessionDescriptionInit));
          await flushPendingIce(entry);
          const ans = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(ans);
          sendRelay({ t: "rtc.answer", to: from, sdp: ans });
        } catch {
          /* ignore transient signaling errors; relay stays active */
        }
      })();
    }
    return;
  }

  if (t === "rtc.answer" && msg.from && msg.sdp) {
    const entry = rtcPeers.get(String(msg.from));
    if (entry) {
      const state = entry.pc.signalingState;
      if (typeof state === "string" && state !== "have-local-offer") return;
      void entry.pc
        .setRemoteDescription(toRtcDescription(msg.sdp as RTCSessionDescriptionInit))
        .then(() => flushPendingIce(entry))
        .catch(() => {});
    }
    return;
  }

  if (t === "rtc.ice" && msg.from && msg.candidate) {
    const from = String(msg.from);
    const entry = rtcPeers.get(from);
    const cand = msg.candidate as RTCIceCandidateInit;
    if (!entry) {
      const buf = earlyIceByPeer.get(from) ?? [];
      if (buf.length < 64) buf.push(cand);
      earlyIceByPeer.set(from, buf);
      return;
    }
    if (!entry.pc.remoteDescription) {
      if (entry.pendingIce.length < 64) entry.pendingIce.push(cand);
    } else {
      void entry.pc.addIceCandidate(toRtcCandidate(cand)).catch(() => {});
    }
    return;
  }

  if ((t === "review.proposed" || t === "review.updated") && msg.proposal) {
    const prop = msg.proposal as CollabReview;
    useCollabStore.setState((s) => ({
      reviews: [...s.reviews.filter((r) => r.id !== prop.id), prop],
    }));
    return;
  }

  if (t === "review.comment" && msg.reviewId && msg.comment) {
    const rid = String(msg.reviewId);
    const c = msg.comment as CollabReview["comments"][number];
    useCollabStore.setState((s) => ({
      reviews: s.reviews.map((r) =>
        r.id === rid && !r.comments.some((x) => x.id === c.id) ? { ...r, comments: [...r.comments, c] } : r
      ),
    }));
  }
}

export function connectLiveShare(opts: {
  relayUrl: string;
  roomId: string;
  token: string;
  name: string;
  role: "host" | "guest";
  hostSecret?: string;
  joinUrl?: string | null;
  iceServers?: RTCIceServer[];
}) {
  disconnectLiveShare();
  const base = opts.relayUrl.replace(/\/+$/, "");
  // Never place room token or hostSecret in WebSocket URL query parameters; send them in the initial auth frame.
  const sock = new WebSocket(base);
  ws = sock;
  activeHostSession = opts.role === "host";
  const ice = opts.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }];

  useCollabStore.setState({
    role: opts.role,
    roomId: opts.roomId,
    joinUrl: opts.joinUrl ?? null,
    error: null,
  });

  sock.onopen = () => {
    if (ws !== sock) return;
    try {
      sock.send(
        JSON.stringify({
          t: "auth",
          room: opts.roomId,
          token: opts.token,
          name: opts.name.trim() || "Guest",
          role: opts.role,
          ...(opts.role === "host" && opts.hostSecret ? { hostSecret: opts.hostSecret } : {}),
        })
      );
    } catch {
      /* ignore */
    }
  };

  sock.onmessage = (ev) => {
    try {
      handleIncoming(JSON.parse(String(ev.data)) as Record<string, unknown>, ice);
    } catch {
      /* ignore */
    }
  };
  sock.onerror = () => {
    useCollabStore.setState({ error: "Failed to connect to Live Share relay." });
  };
  sock.onclose = () => {
    if (ws === sock) {
      const shouldStopHost = activeHostSession || useCollabStore.getState().role === "host";
      activeHostSession = false;
      cleanupRtc();
      docStates.clear();
      ws = null;
      useCollabStore.setState({
        connected: false,
        transport: "disconnected",
        peers: [],
        terminals: [],
        followingPeerId: null,
      });
      if (shouldStopHost) {
        void import("../lib/ipc").then((m) => m.api.liveShareHostStop().catch(() => {}));
      }
    }
  };
}

export function disconnectLiveShare() {
  activeHostSession = false;
  cleanupRtc();
  docStates.clear();
  if (ws) {
    const prev = ws;
    ws = null;
    try {
      prev.close();
    } catch {
      /* ignore */
    }
  }
  useCollabStore.setState({
    connected: false,
    transport: "disconnected",
    role: null,
    roomId: null,
    joinUrl: null,
    selfPeerId: null,
    followingPeerId: null,
    peers: [],
    terminals: [],
    reviews: [],
    error: null,
  });
}

export function sendDocSnapshot(docPath: string, content: string) {
  if (!isLiveShareConnected() || !docPath) return;
  const st = useCollabStore.getState();
  const existing = docStates.get(docPath);
  if (existing && st.role !== "host") return;
  const entry = existing ?? { version: 0, content: "", inFlight: false, pending: [] };
  docStates.set(docPath, entry);
  if (entry.inFlight) {
    entry.pending.push({ kind: "snapshot", content });
    return;
  }
  entry.inFlight = true;
  entry.content = content;
  sendRelay({ t: "doc.snapshot", docPath, content });
}

export function sendDocUpdate(docPath: string, changes: unknown, content?: string) {
  if (!isLiveShareConnected() || !docPath) return;
  const entry = docStates.get(docPath) ?? { version: 0, content: "", inFlight: false, pending: [] };
  docStates.set(docPath, entry);
  if (entry.inFlight) {
    entry.pending.push({ kind: "update", changes, content });
    return;
  }
  entry.inFlight = true;
  if (typeof content === "string") {
    entry.content = content;
  } else if (changes !== undefined && changes !== null) {
    const updated = applyChangesToContent(entry.content, changes);
    if (updated !== null) entry.content = updated;
  }
  sendRelay({
    t: "doc.update",
    docPath,
    baseVersion: entry.version,
    changes,
    ...(typeof content === "string" ? { content } : {}),
  });
}

export function sendPresence(file: string | null, line?: number, col?: number) {
  if (!isLiveShareConnected()) return;
  const selfPeerId = useCollabStore.getState().selfPeerId;
  broadcastData({
    t: "presence.update",
    ...(selfPeerId ? { peer: { peerId: selfPeerId, file, line, col } } : {}),
    file,
    line,
    col,
  });
}

export function setFollowPeer(peerId: string | null) {
  useCollabStore.setState({ followingPeerId: peerId });
  sendRelay({ t: "presence.update", followingPeerId: peerId });
}

export function proposeCollaborativeReview(title: string, file: string, diffText: string) {
  sendRelay({ t: "review.propose", title, file, diffText });
}

export function voteCollaborativeReview(reviewId: string, vote: "approve" | "reject") {
  sendRelay({ t: "review.vote", reviewId, vote });
}

export function commentCollaborativeReview(reviewId: string, body: string, line?: number) {
  const trimmed = body.trim();
  if (!trimmed) return;
  sendRelay({
    t: "review.comment",
    reviewId,
    body: trimmed,
    ...(typeof line === "number" ? { line } : {}),
  });
}

export function shareTerminal(terminalId: string, title: string, readOnly: boolean) {
  if (!terminalId || !isLiveShareConnected()) return;
  sendRelay({ t: "term.share", terminalId, title, readOnly });
}

export function sendSharedTerminalData(terminalId: string, data: string) {
  if (!terminalId || !isLiveShareConnected()) return;
  sendRelay({ t: "term.data", terminalId, data });
}

export function sendSharedTerminalInput(terminalId: string, data: string) {
  if (!terminalId || !isLiveShareConnected()) return;
  sendRelay({ t: "term.input", terminalId, data });
}
