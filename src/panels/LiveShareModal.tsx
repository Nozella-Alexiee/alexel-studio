// Modal Live Share (CRDT Multiplayer Collaboration):
// Host session (self-hosted WebSocket signaling + WebRTC P2P), Join session, Follow-Mode,
// and Collaborative AI Diff Review status.

import { Copy, Eye, Radio, Users, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import * as A from "../app/actions";
import { useFocusTrap } from "../components/Overlays";
import {
  connectLiveShare,
  disconnectLiveShare,
  setFollowPeer,
  setLiveShareFollowHandler,
  useCollabStore,
  voteCollaborativeReview,
} from "../collab/liveShareClient";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { setState, toast } from "../state/store";

export default function LiveShareModal() {
  const collab = useCollabStore();
  const [name, setName] = useState("Alexel Dev");
  const [joinInput, setJoinInput] = useState("");
  const [busy, setBusy] = useState(false);

  const boxRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setState({ liveShareOpen: false }), []);
  useFocusTrap(boxRef, close, true);

  const wireFollow = () => {
    setLiveShareFollowHandler((file, line) => {
      if (file) void A.openFile(file, { line });
    });
  };

  const hostSession = async () => {
    setBusy(true);
    try {
      const info = await api.liveShareHostStart();
      wireFollow();
      connectLiveShare({
        relayUrl: info.relayUrl,
        roomId: info.roomId,
        token: info.token,
        name,
        role: "host",
        joinUrl: info.joinUrl,
        iceServers: info.iceServers,
      });
      toast(tl("Sesi Live Share aktif: {room}", { room: info.roomId }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const joinSession = () => {
    const raw = joinInput.trim();
    if (!raw) return;
    try {
      // Parse `alexel://liveshare/host:port/roomId?token=...` or `ws://host:port?room=...&token=...`
      let relayUrl = "";
      let roomId = "";
      let token = "";
      if (raw.startsWith("alexel://liveshare/")) {
        const u = new URL(raw.replace(/^alexel:\/\/liveshare\//, "http://"));
        relayUrl = `ws://${u.host}`;
        roomId = u.pathname.replace(/^\/+/, "");
        token = u.searchParams.get("token") ?? "";
      } else {
        const u = new URL(raw);
        relayUrl = `${u.protocol}//${u.host}${u.pathname}`;
        roomId = u.searchParams.get("room") ?? "";
        token = u.searchParams.get("token") ?? "";
      }
      if (!relayUrl || !roomId || !token) throw new Error("Format tautan Live Share tidak valid.");
      wireFollow();
      connectLiveShare({ relayUrl, roomId, token, name, role: "guest", joinUrl: raw });
      toast(tl("Bergabung ke sesi Live Share…"), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const leaveSession = async () => {
    disconnectLiveShare();
    if (collab.role === "host") {
      await api.liveShareHostStop().catch(() => {});
    }
    toast(tl("Sesi Live Share dihentikan."), "info");
  };

  const copyJoin = () => {
    if (!collab.joinUrl) return;
    void navigator.clipboard?.writeText(collab.joinUrl).then(() => toast(tl("Tautan Live Share disalin."), "success"));
  };

  return (
    <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={boxRef} className="palette" role="dialog" aria-modal="true" aria-label="Live Share" style={{ maxWidth: 540, padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
          <Users size={16} aria-hidden />
          <strong>Live Share (CRDT + WebRTC P2P)</strong>
          <span className="ci-badge" style={{ marginLeft: "auto" }}>
            <Radio size={11} aria-hidden /> {collab.transport}
          </span>
          <button type="button" className="icon-btn" aria-label={tl("Tutup")} onClick={close}>
            <X size={14} />
          </button>
        </div>

        {!collab.connected ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>{tl("Nama tampilan kolaborator")}</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void hostSession()}>
                {tl("Mulai Sesi Host (P2P + Relay)")}
              </button>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, display: "flex", gap: 6 }}>
              <input
                className="input"
                aria-label={tl("Tautan sesi Live Share")}
                style={{ flex: 1 }}
                placeholder="alexel://liveshare/host:port/room?token=…"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
              />
              <button type="button" className="btn btn-sm" disabled={!joinInput.trim()} onClick={joinSession}>
                {tl("Gabung")}
              </button>
            </div>
            {collab.error && <div className="tone-danger-fg" style={{ fontSize: 12 }}>{collab.error}</div>}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {collab.joinUrl && (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input className="input mono" aria-label={tl("Tautan undangan Live Share")} style={{ flex: 1, fontSize: 11 }} readOnly value={collab.joinUrl} />
                <button type="button" className="btn btn-sm" onClick={copyJoin}>
                  <Copy size={12} aria-hidden /> {tl("Salin")}
                </button>
              </div>
            )}

            <div style={{ fontSize: 12, fontWeight: 600 }}>{tl("Peserta ({n})", { n: collab.peers.length })}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {collab.peers.map((p) => {
                const isSelf = p.peerId === collab.selfPeerId;
                const following = collab.followingPeerId === p.peerId;
                return (
                  <div key={p.peerId} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, padding: "4px 6px", borderRadius: 6, background: "var(--surface-hover)" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: p.color }} />
                    <span>{p.name}</span>
                    <span className="hint">({p.role})</span>
                    {p.file && <span className="hint mono" style={{ marginLeft: "auto", fontSize: 11 }}>{p.file}:{p.line ?? 1}</span>}
                    {!isSelf && (
                      <button
                        type="button"
                        className={`btn btn-xs ${following ? "btn-primary" : ""}`}
                        onClick={() => setFollowPeer(following ? null : p.peerId)}
                      >
                        <Eye size={11} aria-hidden /> {following ? tl("Berhenti Ikuti") : tl("Ikuti")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {collab.reviews.length > 0 && (
              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{tl("Tinjauan Diff AI Kolaboratif")}</div>
                {collab.reviews.map((r) => (
                  <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                    <span>{r.title}</span>
                    <span className="hint mono">{r.file}</span>
                    <span className="spacer" />
                    <button type="button" className="btn btn-xs" onClick={() => voteCollaborativeReview(r.id, "approve")}>
                      {tl("Setujui")}
                    </button>
                    <button type="button" className="btn btn-xs" onClick={() => voteCollaborativeReview(r.id, "reject")}>
                      {tl("Tolak")}
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 6 }}>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void leaveSession()}>
                {tl("Keluar Sesi")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
