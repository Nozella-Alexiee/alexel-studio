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

export interface CollabState {
  connected: boolean;
  transport: "disconnected" | "relay" | "webrtc-p2p";
  role: "host" | "guest" | null;
  roomId: string | null;
  joinUrl: string | null;
  selfPeerId: string | null;
  followingPeerId: string | null;
  peers: CollabPeer[];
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
  reviews: [],
  error: null,
}));

let ws: WebSocket | null = null;
const rtcPeers = new Map<string, { pc: RTCPeerConnection; dc: RTCDataChannel | null }>();
let followCallback: ((file: string, line?: number) => void) | null = null;

export function setLiveShareFollowHandler(fn: ((file: string, line?: number) => void) | null) {
  followCallback = fn;
}

function sendRelay(msg: Record<string, unknown>) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastData(msg: Record<string, unknown>) {
  let sentP2P = false;
  const serialized = JSON.stringify(msg);
  for (const { dc } of rtcPeers.values()) {
    if (dc && dc.readyState === "open") {
      dc.send(serialized);
      sentP2P = true;
    }
  }
  if (!sentP2P) sendRelay(msg);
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
}

function setupRtcConnection(peerId: string, iceServers: RTCIceServer[], initiator: boolean) {
  if (typeof RTCPeerConnection === "undefined") return;
  const pc = new RTCPeerConnection({ iceServers });
  const entry = { pc, dc: null as RTCDataChannel | null };
  rtcPeers.set(peerId, entry);

  const wireDc = (dc: RTCDataChannel) => {
    entry.dc = dc;
    dc.onopen = () => {
      useCollabStore.setState({ transport: "webrtc-p2p" });
    };
    dc.onmessage = (ev) => {
      try {
        handleIncoming(JSON.parse(String(ev.data)) as Record<string, unknown>, iceServers);
      } catch {
        /* ignore */
      }
    };
    dc.onclose = () => {
      const anyOpen = [...rtcPeers.values()].some((x) => x.dc?.readyState === "open");
      if (!anyOpen && ws?.readyState === WebSocket.OPEN) {
        useCollabStore.setState({ transport: "relay" });
      }
    };
  };

  pc.onicecandidate = (ev) => {
    if (ev.candidate) sendRelay({ t: "rtc.ice", to: peerId, candidate: ev.candidate.toJSON() });
  };

  if (initiator) {
    wireDc(pc.createDataChannel("alexel-collab", { ordered: true }));
    void pc
      .createOffer()
      .then((offer) => pc.setLocalDescription(offer).then(() => sendRelay({ t: "rtc.offer", to: peerId, sdp: offer })))
      .catch(() => {});
  } else {
    pc.ondatachannel = (ev) => wireDc(ev.channel);
  }
}

function handleIncoming(msg: Record<string, unknown>, iceServers: RTCIceServer[]) {
  const t = String(msg.t ?? "");
  const st = useCollabStore.getState();

  if (t === "room.welcome") {
    const peers = (msg.peers as CollabPeer[]) ?? [];
    const selfId = String(msg.peerId ?? "");
    const servers = (msg.iceServers as RTCIceServer[]) ?? iceServers;
    useCollabStore.setState({
      connected: true,
      transport: "relay",
      selfPeerId: selfId,
      peers,
      reviews: (msg.reviews as CollabReview[]) ?? [],
      error: null,
    });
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

  if (t === "rtc.offer" && msg.from && msg.sdp) {
    const from = String(msg.from);
    if (!rtcPeers.has(from)) setupRtcConnection(from, iceServers, false);
    const pc = rtcPeers.get(from)?.pc;
    if (pc) {
      void pc
        .setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit))
        .then(() => pc.createAnswer())
        .then((ans) => pc.setLocalDescription(ans).then(() => sendRelay({ t: "rtc.answer", to: from, sdp: ans })))
        .catch(() => {});
    }
    return;
  }

  if (t === "rtc.answer" && msg.from && msg.sdp) {
    const pc = rtcPeers.get(String(msg.from))?.pc;
    if (pc) void pc.setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)).catch(() => {});
    return;
  }

  if (t === "rtc.ice" && msg.from && msg.candidate) {
    const pc = rtcPeers.get(String(msg.from))?.pc;
    if (pc) void pc.addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)).catch(() => {});
    return;
  }

  if ((t === "review.proposed" || t === "review.updated") && msg.proposal) {
    const prop = msg.proposal as CollabReview;
    useCollabStore.setState((s) => ({
      reviews: [...s.reviews.filter((r) => r.id !== prop.id), prop],
    }));
  }
}

export function connectLiveShare(opts: {
  relayUrl: string;
  roomId: string;
  token: string;
  name: string;
  role: "host" | "guest";
  joinUrl?: string | null;
  iceServers?: RTCIceServer[];
}) {
  disconnectLiveShare();
  const base = opts.relayUrl.replace(/\/+$/, "");
  const q = new URLSearchParams({
    room: opts.roomId,
    token: opts.token,
    name: opts.name.trim() || "Guest",
    role: opts.role,
  });
  const sock = new WebSocket(`${base}?${q.toString()}`);
  ws = sock;
  const ice = opts.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }];

  useCollabStore.setState({
    role: opts.role,
    roomId: opts.roomId,
    joinUrl: opts.joinUrl ?? null,
    error: null,
  });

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
      cleanupRtc();
      ws = null;
      useCollabStore.setState({ connected: false, transport: "disconnected", role: null, peers: [], followingPeerId: null });
    }
  };
}

export function disconnectLiveShare() {
  cleanupRtc();
  if (ws) {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    ws = null;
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
    reviews: [],
    error: null,
  });
}

export function sendPresence(file: string | null, line?: number, col?: number) {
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
