// Modal Live Share (CRDT Multiplayer Collaboration):
// Host session (self-hosted WebSocket signaling + WebRTC P2P), Join session, Follow-Mode,
// and Collaborative AI Diff Review status.

import { Copy, Eye, EyeOff, MessageSquarePlus, Radio, Send, TerminalSquare, Users, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import * as A from "../app/actions";
import { useFocusTrap } from "../components/Overlays";
import {
  commentCollaborativeReview,
  connectLiveShare,
  disconnectLiveShare,
  proposeCollaborativeReview,
  setFollowPeer,
  setLiveShareFollowHandler,
  useCollabStore,
  voteCollaborativeReview,
} from "../collab/liveShareClient";
import { lang, tl } from "../i18n";
import { api, errMsg, isDemo } from "../lib/ipc";
import { isInside, join, normalizePath, relative } from "../lib/paths";
import { activeTabId, getState, setState, toast, useStore } from "../state/store";
import { getSharedTerminalInfo, openRemoteSharedTerminal, shareLiveShareTerminal } from "../terminal/terminals";

export function parseLiveShareJoinUrl(rawInput: string): { relayUrl: string; roomId: string; token: string } | null {
  const raw = rawInput.trim();
  if (!raw) return null;
  const schemeMatch = /^(alexel(?:\+tls|s)?):\/\/liveshare\/(.*)$/i.exec(raw);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = schemeMatch[2];
    if (!rest || rest.startsWith("/")) return null;
    try {
      const u = new URL(`http://${rest}`);
      if (!u.host) return null;
      const tlsParam = u.searchParams.get("tls") ?? u.searchParams.get("secure") ?? "";
      const useTls =
        scheme === "alexel+tls" ||
        scheme === "alexels" ||
        tlsParam === "1" ||
        tlsParam.toLowerCase() === "true" ||
        (u.searchParams.get("proto") ?? "").toLowerCase() === "wss";
      const roomId = u.pathname.replace(/^\/+/, "");
      const hashParams = new URLSearchParams(u.hash.replace(/^#/, ""));
      const token = hashParams.get("token") ?? u.searchParams.get("token") ?? "";
      if (!roomId || !token) return null;
      return { relayUrl: `${useTls ? "wss" : "ws"}://${u.host}`, roomId, token };
    } catch {
      return null;
    }
  }
  try {
    const u = new URL(raw);
    if ((u.protocol !== "ws:" && u.protocol !== "wss:") || !u.host) return null;
    const pathname = u.pathname === "/" ? "" : u.pathname;
    const relayUrl = `${u.protocol}//${u.host}${pathname}`;
    const hashParams = new URLSearchParams(u.hash.replace(/^#/, ""));
    const roomId = hashParams.get("room") ?? u.searchParams.get("room") ?? "";
    const token = hashParams.get("token") ?? u.searchParams.get("token") ?? "";
    if (!roomId || !token) return null;
    return { relayUrl, roomId, token };
  } catch {
    return null;
  }
}

export default function LiveShareModal() {
  const collab = useCollabStore();
  const localTerminals = useStore((s) => s.terminals);
  const [name, setName] = useState("Alexel Dev");
  const [joinInput, setJoinInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [showInviteToken, setShowInviteToken] = useState(false);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [revTitle, setRevTitle] = useState("");
  const [revFile, setRevFile] = useState("");
  const [revDiff, setRevDiff] = useState("");
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});

  const boxRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setState({ liveShareOpen: false }), []);
  useFocusTrap(boxRef, close, true);

  const wireFollow = () => {
    setLiveShareFollowHandler((file, line) => {
      if (!file) return;
      const root = getState().root;
      if (!root) return;
      const norm = file.replace(/\\/g, "/");
      if (/^([A-Za-z]:\/|\/\/|\/)/.test(norm)) return;
      const target = normalizePath(join(root.replace(/\\/g, "/"), norm));
      if (!isInside(root.replace(/\\/g, "/"), target)) return;
      void A.openFile(target, { line });
    });
  };

  const hostSession = async () => {
    if (isDemo) {
      toast(tl("Live Share membutuhkan aplikasi desktop Alexel Studio."), "info");
      return;
    }
    setBusy(true);
    try {
      const info = await api.liveShareHostStart();
      wireFollow();
      connectLiveShare({
        relayUrl: info.relayUrl,
        roomId: info.roomId,
        token: info.token,
        hostSecret: (info as { hostSecret?: string }).hostSecret,
        name,
        role: "host",
        joinUrl: info.joinUrl,
        iceServers: info.iceServers,
      });
      toast(tl("Menghubungkan ke sesi Live Share…"), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const joinSession = () => {
    const raw = joinInput.trim();
    if (!raw) return;
    const invalidMsg = lang === "en" ? "Invalid Live Share link format." : "Format tautan Live Share tidak valid.";
    try {
      const parsed = parseLiveShareJoinUrl(raw);
      if (!parsed) {
        throw new Error(invalidMsg);
      }
      wireFollow();
      connectLiveShare({ relayUrl: parsed.relayUrl, roomId: parsed.roomId, token: parsed.token, name, role: "guest", joinUrl: raw });
      toast(tl("Bergabung ke sesi Live Share…"), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const leaveSession = async () => {
    const wasHost = collab.role === "host";
    disconnectLiveShare();
    if (wasHost || (await api.liveShareHostStatus().catch(() => null))) {
      await api.liveShareHostStop().catch(() => {});
    }
    toast(tl("Sesi Live Share dihentikan."), "info");
  };

  const copyJoin = () => {
    if (!collab.joinUrl) return;
    if (!navigator.clipboard?.writeText) {
      toast(tl("Tidak bisa menyalin ke clipboard."), "error");
      return;
    }
    void navigator.clipboard
      .writeText(collab.joinUrl)
      .then(() => toast(tl("Tautan Live Share disalin."), "success"))
      .catch(() => toast(tl("Tidak bisa menyalin ke clipboard."), "error"));
  };

  const openProposeForm = () => {
    const s = getState();
    const active = activeTabId(s);
    const defaultFile = active && s.root && isInside(s.root, active) ? relative(s.root, active) : active ?? "";
    setRevFile((prev) => prev || defaultFile);
    setProposeOpen((v) => !v);
  };

  const submitReview = () => {
    const title = revTitle.trim() || (lang === "en" ? "Collaborative Review" : "Tinjauan Kolaboratif");
    const file = revFile.trim();
    const diffText = revDiff.trim();
    if (!diffText) return;
    proposeCollaborativeReview(title, file, diffText);
    setRevTitle("");
    setRevDiff("");
    setProposeOpen(false);
  };

  const submitComment = (reviewId: string) => {
    const body = (commentDrafts[reviewId] ?? "").trim();
    if (!body) return;
    commentCollaborativeReview(reviewId, body);
    setCommentDrafts((d) => ({ ...d, [reviewId]: "" }));
  };

  return (
    <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={boxRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Live Share"
        style={{ maxWidth: 580, maxHeight: "86vh", overflowY: "auto", padding: 16 }}
      >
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
            <form
              style={{ borderTop: "1px solid var(--border)", paddingTop: 10, display: "flex", gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                joinSession();
              }}
            >
              <input
                className="input"
                aria-label={tl("Tautan sesi Live Share")}
                style={{ flex: 1 }}
                placeholder="alexel://liveshare/host:port/room?token=…"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
              />
              <button type="submit" className="btn btn-sm" disabled={!joinInput.trim()}>
                {tl("Gabung")}
              </button>
            </form>
            {collab.error && <div className="tone-danger-fg" style={{ fontSize: 12 }}>{collab.error}</div>}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {collab.joinUrl && (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  className="input mono"
                  aria-label={tl("Tautan undangan Live Share")}
                  style={{ flex: 1, fontSize: 11 }}
                  readOnly
                  value={showInviteToken ? collab.joinUrl : collab.joinUrl.replace(/([?#&]token=)[^&]+/i, "$1••••••••")}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={showInviteToken ? tl("Sembunyikan") : tl("Tampilkan")}
                  onClick={() => setShowInviteToken((v) => !v)}
                >
                  {showInviteToken ? <EyeOff size={12} aria-hidden /> : <Eye size={12} aria-hidden />}
                </button>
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

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
                <TerminalSquare size={12} aria-hidden />
                <span>{lang === "en" ? "Shared Terminals" : "Terminal Bersama"}</span>
              </div>
              {localTerminals
                .filter((t) => getSharedTerminalInfo(t.key)?.mode !== "remote")
                .map((t) => {
                  const info = getSharedTerminalInfo(t.key);
                  return (
                    <div key={t.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "4px 6px", borderRadius: 6, background: "var(--surface-hover)" }}>
                      <span>{t.title}</span>
                      <span className="hint" style={{ marginLeft: "auto", fontSize: 11 }}>
                        {info ? (info.readOnly ? "RO" : "R/W") : lang === "en" ? "Local" : "Lokal"}
                      </span>
                      <button
                        type="button"
                        className={`btn btn-xs ${info && info.readOnly ? "btn-primary" : ""}`}
                        onClick={() => shareLiveShareTerminal(t.key, true)}
                      >
                        {lang === "en" ? "Share RO" : "Bagikan RO"}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-xs ${info && !info.readOnly ? "btn-primary" : ""}`}
                        onClick={() => shareLiveShareTerminal(t.key, false)}
                      >
                        {lang === "en" ? "Share R/W" : "Bagikan R/W"}
                      </button>
                    </div>
                  );
                })}
              {collab.terminals.length === 0 ? (
                <div className="hint" style={{ fontSize: 11 }}>
                  {lang === "en" ? "No shared terminals in this room yet." : "Belum ada terminal yang dibagikan di sesi ini."}
                </div>
              ) : (
                collab.terminals.map((term) => {
                  const owner = collab.peers.find((p) => p.peerId === term.ownerPeerId);
                  const isOwn = term.ownerPeerId === collab.selfPeerId;
                  return (
                    <div key={term.terminalId} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "4px 6px", borderRadius: 6, background: "var(--surface-hover)" }}>
                      <span>{term.title}</span>
                      {owner && <span className="hint">({owner.name})</span>}
                      <span className="ci-badge" style={{ marginLeft: "auto", fontSize: 10 }}>
                        {term.readOnly ? (lang === "en" ? "Read-only" : "Hanya-baca") : "R/W"}
                      </span>
                      {!isOwn && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          onClick={() => {
                            void openRemoteSharedTerminal(term);
                            close();
                          }}
                        >
                          {lang === "en" ? "Open" : "Buka"}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{tl("Tinjauan Diff AI Kolaboratif")}</div>
                <button type="button" className="btn btn-xs" style={{ marginLeft: "auto" }} onClick={openProposeForm}>
                  <MessageSquarePlus size={11} aria-hidden /> {lang === "en" ? "Propose Review" : "Usulkan Tinjauan"}
                </button>
              </div>

              {proposeOpen && (
                <form
                  style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 6, background: "var(--surface-hover)" }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitReview();
                  }}
                >
                  <input
                    className="input"
                    aria-label={lang === "en" ? "Review title" : "Judul tinjauan"}
                    placeholder={lang === "en" ? "Review title…" : "Judul tinjauan…"}
                    value={revTitle}
                    onChange={(e) => setRevTitle(e.target.value)}
                  />
                  <input
                    className="input mono"
                    aria-label={lang === "en" ? "File path" : "Path berkas"}
                    placeholder="src/app.ts"
                    value={revFile}
                    onChange={(e) => setRevFile(e.target.value)}
                  />
                  <textarea
                    className="input mono"
                    aria-label={lang === "en" ? "Diff patch" : "Patch diff"}
                    rows={3}
                    placeholder="@@ -1 +1 @@&#10;-old&#10;+new"
                    value={revDiff}
                    onChange={(e) => setRevDiff(e.target.value)}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                    <button type="button" className="btn btn-xs" onClick={() => setProposeOpen(false)}>
                      {lang === "en" ? "Cancel" : "Batal"}
                    </button>
                    <button type="submit" className="btn btn-primary btn-xs" disabled={!revDiff.trim()}>
                      {tl("Kirim")}
                    </button>
                  </div>
                </form>
              )}

              {collab.reviews.map((r) => {
                const votes = Object.values(r.votes);
                const approves = votes.filter((v) => v === "approve").length;
                const rejects = votes.filter((v) => v === "reject").length;
                return (
                  <div key={r.id} style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 6, background: "var(--surface-hover)", fontSize: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <strong>{r.title}</strong>
                      {r.file && <span className="hint mono">{r.file}</span>}
                      <span className="hint" style={{ marginLeft: "auto" }}>+{approves} / -{rejects}</span>
                      <button type="button" className="btn btn-xs" onClick={() => voteCollaborativeReview(r.id, "approve")}>
                        {tl("Setujui")}
                      </button>
                      <button type="button" className="btn btn-xs" onClick={() => voteCollaborativeReview(r.id, "reject")}>
                        {tl("Tolak")}
                      </button>
                    </div>
                    {r.diffText && (
                      <pre className="mono" style={{ margin: 0, padding: 6, borderRadius: 4, background: "var(--bg)", fontSize: 11, maxHeight: 110, overflow: "auto" }}>
                        {r.diffText}
                      </pre>
                    )}
                    {r.comments.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        {r.comments.map((c) => (
                          <div key={c.id} style={{ fontSize: 11 }}>
                            <strong>{c.peerName}</strong>
                            {typeof c.line === "number" ? <span className="hint"> L{c.line}</span> : null}: {c.body}
                          </div>
                        ))}
                      </div>
                    )}
                    <form
                      style={{ display: "flex", gap: 6 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        submitComment(r.id);
                      }}
                    >
                      <input
                        className="input"
                        aria-label={lang === "en" ? "Add review comment" : "Tambah komentar tinjauan"}
                        style={{ flex: 1, fontSize: 11 }}
                        placeholder={lang === "en" ? "Write a comment…" : "Tulis komentar…"}
                        value={commentDrafts[r.id] ?? ""}
                        onChange={(e) => setCommentDrafts((d) => ({ ...d, [r.id]: e.target.value }))}
                      />
                      <button
                        type="submit"
                        className="btn btn-xs"
                        disabled={!(commentDrafts[r.id] ?? "").trim()}
                      >
                        <Send size={11} aria-hidden /> {tl("Kirim")}
                      </button>
                    </form>
                  </div>
                );
              })}
            </div>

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
