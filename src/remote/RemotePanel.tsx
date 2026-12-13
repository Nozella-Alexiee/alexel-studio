// Sidebar Remote SSH: host dari ~/.ssh/config atau yang disimpan, sambungkan lewat OpenSSH sistem,
// jelajahi folder server, buka/edit berkas (disimpan = diunggah), terminal SSH, Port Forwarding, buat/ganti nama/hapus.

import { ArrowRightLeft, ChevronDown, ChevronRight, Cpu, Eye, File, Folder, FolderPlus, FilePlus, Globe, Pencil, Play, Plug, Plus, RefreshCw, Server, Square, SquareTerminal, Trash2, Unplug } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { openFile } from "../app/actions";
import { runInTerminal } from "../app/run";
import { Empty, IconButton, Spinner } from "../components/ui";
import { api, call, errMsg } from "../lib/ipc";
import { confirmDialog, promptDialog, toast } from "../state/store";
import { tl } from "../i18n";
import { create } from "zustand";

type Host = Awaited<ReturnType<typeof api.remoteHosts>>[number];
interface Conn {
  home: string;
  system: string;
  root: string;
}

export interface RemoteForward {
  id: string;
  hostId: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  status: "active" | "error";
  error?: string;
}

const remoteForwardList = (hostId?: string) => call<RemoteForward[]>("remote_forward_list", hostId ? { hostId } : {});
const remoteForwardAdd = (hostId: string, localPort: number, remotePort: number, remoteHost = "127.0.0.1") =>
  call<RemoteForward>("remote_forward_add", { hostId, localPort, remoteHost, remotePort });
const remoteForwardRemove = (id: string) => call<{ ok: boolean }>("remote_forward_remove", { id });
const notifyForwardsChanged = () => window.dispatchEvent(new CustomEvent("alexel:remote-forwards"));

export interface RemoteChannelHandle {
  channelId: string;
  kind: string;
  pid: number | null;
}

export const useRemote = create<{
  conns: Record<string, Conn>;
  dirs: Record<string, { name: string; dir: boolean }[] | undefined>;
  dirErrors: Record<string, string | undefined>;
  open: Record<string, boolean>;
  watches: Record<string, string>;
  channels: Record<string, RemoteChannelHandle>;
}>(() => ({ conns: {}, dirs: {}, dirErrors: {}, open: {}, watches: {}, channels: {} }));
const key = (t: string, p: string) => `${t}\u0000${p}`;
const joinR = (a: string, b: string) => (a.endsWith("/") ? a + b : `${a}/${b}`);
const parentR = (p: string) => p.replace(/\/[^/]+\/?$/, "") || "/";
/** Nama satu entri: tidak kosong, tanpa "/", dan bukan "." / ".." (keduanya menunjuk folder lain). */
const validName = (v: string) => !!v.trim() && !v.includes("/") && v.trim() !== "." && v.trim() !== "..";

async function loadDir(target: string, dir: string) {
  const k = key(target, dir);
  useRemote.setState((s) => ({ dirErrors: { ...s.dirErrors, [k]: undefined } }));
  try {
    const list = await api.remoteList(target, dir);
    useRemote.setState((s) => ({ dirs: { ...s.dirs, [k]: list }, dirErrors: { ...s.dirErrors, [k]: undefined } }));
  } catch (e) {
    const msg = errMsg(e);
    useRemote.setState((s) => ({ dirErrors: { ...s.dirErrors, [k]: msg } }));
    toast(msg, "error");
  }
}

function Node({ target, path, name, dir, depth }: { target: string; path: string; name: string; dir: boolean; depth: number }) {
  const open = useRemote((s) => !!s.open[key(target, path)]);
  const children = useRemote((s) => s.dirs[key(target, path)]);
  const dirErr = useRemote((s) => s.dirErrors[key(target, path)]);
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    useRemote.setState((s) => ({ open: { ...s.open, [key(target, path)]: !open } }));
    if (!open && !children) void loadDir(target, path);
  };
  const openRemoteFile = async () => {
    setBusy(true);
    try {
      await openFile(await api.remoteOpen(target, path));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const create = async (kind: "file" | "dir") => {
    const n = await promptDialog(kind === "file" ? tl("Berkas baru di server") : tl("Folder baru di server"), { placeholder: kind === "file" ? "main.py" : "src", validate: (v) => (!validName(v) ? tl("Nama tidak valid") : null) });
    if (!n) return;
    try {
      await api.remoteOp(target, kind === "file" ? "touch" : "mkdir", joinR(path, n.trim()));
      await loadDir(target, path);
      useRemote.setState((s) => ({ open: { ...s.open, [key(target, path)]: true } }));
      if (kind === "file") await openFile(await api.remoteOpen(target, joinR(path, n.trim())));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  const rename = async () => {
    const n = await promptDialog(tl("Ganti nama"), { defaultValue: name, validate: (v) => (!validName(v) ? tl("Nama tidak valid") : null) });
    if (!n || n === name) return;
    try {
      await api.remoteOp(target, "mv", path, joinR(parentR(path), n.trim()));
      await loadDir(target, parentR(path));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  const remove = async () => {
    if (!(await confirmDialog(tl("Hapus di server?"), tl("{path} dihapus permanen dari {host} (tidak ada tempat sampah).", { path, host: target }), tl("Hapus"), true))) return;
    try {
      await api.remoteOp(target, "rm", path);
      await loadDir(target, parentR(path));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  return (
    <>
      <div className="tree-row rm-row" style={{ paddingLeft: 8 + depth * 12 }} onDoubleClick={() => (dir ? toggle() : void openRemoteFile())} title={path}>
        <button className="tree-chev" onClick={toggle} disabled={!dir} aria-label={open ? tl("Ciutkan") : tl("Bentangkan")}>
          {dir ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
        </button>
        {dir ? <Folder size={13} className="db-icon" /> : <File size={13} className="db-icon" />}
        <button className="db-label" onClick={() => (dir ? toggle() : void openRemoteFile())}>
          {name}
        </button>
        {busy && <Spinner size={11} />}
        <span className="db-conn-actions">
          {dir && (
            <>
              <IconButton label={tl("Berkas baru")} onClick={() => void create("file")}>
                <FilePlus size={12} />
              </IconButton>
              <IconButton label={tl("Folder baru")} onClick={() => void create("dir")}>
                <FolderPlus size={12} />
              </IconButton>
              <IconButton label={tl("Terminal di folder ini")} onClick={() => void api.remoteTerminalCmd(target, path).then((c) => runInTerminal(c, `ssh ${target}`)).catch((e) => toast(errMsg(e), "error"))}>
                <SquareTerminal size={12} />
              </IconButton>
            </>
          )}
          <IconButton label={tl("Ganti nama")} onClick={() => void rename()}>
            <Pencil size={12} />
          </IconButton>
          <IconButton label={tl("Hapus")} onClick={() => void remove()}>
            <Trash2 size={12} />
          </IconButton>
        </span>
      </div>
      {dir && open && (children ? children.map((c) => <Node key={c.name} target={target} path={joinR(path, c.name)} name={c.name} dir={c.dir} depth={depth + 1} />) : dirErr ? <div className="pad-x tone-danger-fg" style={{ paddingLeft: 28 + depth * 12, fontSize: 11.5, display: "flex", alignItems: "center", gap: 6 }}><span className="ellipsis">{dirErr}</span><button type="button" className="btn btn-xs" onClick={() => void loadDir(target, path)}>{tl("Coba lagi")}</button></div> : <div className="pad-x hint" style={{ paddingLeft: 28 + depth * 12 }}><Spinner size={11} /></div>)}
      {dir && open && children?.length === 0 && <div className="hint rm-empty" style={{ paddingLeft: 36 + depth * 12 }}>{tl("(kosong)")}</div>}
    </>
  );
}

function PortForwardsSection({ target }: { target: string }) {
  const [forwards, setForwards] = useState<RemoteForward[]>([]);
  const [adding, setAdding] = useState(false);
  const [localPort, setLocalPort] = useState("3000");
  const [remotePort, setRemotePort] = useState("3000");
  const [busy, setBusy] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const loadForwards = useCallback(async () => {
    try {
      const list = await remoteForwardList(target);
      setForwards(Array.isArray(list) ? list.filter((f) => f.hostId === target) : []);
      setLoadErr(null);
    } catch (e) {
      setLoadErr(errMsg(e));
    }
  }, [target]);

  useEffect(() => {
    void loadForwards();
    const onChange = () => void loadForwards();
    window.addEventListener("alexel:remote-forwards", onChange);
    return () => window.removeEventListener("alexel:remote-forwards", onChange);
  }, [loadForwards]);

  const addForward = async () => {
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (!Number.isInteger(lp) || lp < 1 || lp > 65535 || !Number.isInteger(rp) || rp < 1 || rp > 65535) {
      return toast(tl("Port harus berupa angka antara 1 sampai 65535."), "error");
    }
    setBusy(true);
    try {
      await remoteForwardAdd(target, lp, rp, "127.0.0.1");
      setAdding(false);
      await loadForwards();
      notifyForwardsChanged();
      toast(tl("Port forwarding aktif: {local} → {remote}", { local: lp, remote: rp }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const removeForward = async (f: RemoteForward) => {
    try {
      await remoteForwardRemove(f.id);
      await loadForwards();
      notifyForwardsChanged();
      toast(tl("Tunnel port {port} dihentikan.", { port: f.localPort }), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  return (
    <div style={{ margin: "6px 8px 4px 16px", padding: "6px 8px", borderRadius: "var(--radius-sm)", background: "var(--surface-2)", border: "1px solid var(--border)", fontSize: 11.5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <ArrowRightLeft size={12} aria-hidden />
        <strong>{tl("Port Forwarding")}</strong>
        {forwards.length > 0 && <span className="count-badge">{forwards.length}</span>}
        <span className="spacer" />
        <IconButton label={tl("Tambah port forwarding")} onClick={() => setAdding((v) => !v)}>
          <Plus size={12} />
        </IconButton>
      </div>
      {adding && (
        <form
          style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 6, flexWrap: "wrap" }}
          onSubmit={(e) => {
            e.preventDefault();
            void addForward();
          }}
        >
          <input
            className="input mono"
            style={{ width: 68 }}
            type="number"
            min={1}
            max={65535}
            value={localPort}
            onChange={(e) => setLocalPort(e.target.value)}
            placeholder="3000"
            aria-label={tl("Port lokal")}
            title={tl("Port lokal")}
          />
          <span className="hint">→</span>
          <input
            className="input mono"
            style={{ width: 68 }}
            type="number"
            min={1}
            max={65535}
            value={remotePort}
            onChange={(e) => setRemotePort(e.target.value)}
            placeholder="3000"
            aria-label={tl("Port remote")}
            title={tl("Port remote")}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
            {tl("Teruskan")}
          </button>
        </form>
      )}
      {loadErr && (
        <div className="hint tone-danger-fg" style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 6 }}>
          <span className="ellipsis">{loadErr}</span>
          <button type="button" className="btn btn-xs" onClick={() => void loadForwards()}>
            {tl("Coba lagi")}
          </button>
        </div>
      )}
      {forwards.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6 }}>
          {forwards.map((f) => (
            <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <span
                className="db-kind-dot"
                style={{ background: f.status === "active" ? "var(--success)" : "var(--danger)", flexShrink: 0 }}
                title={f.error || f.status}
              />
              <span className="mono ellipsis" style={{ flex: 1, minWidth: 0 }} title={`127.0.0.1:${f.localPort} → ${f.remoteHost}:${f.remotePort}`}>
                :{f.localPort} → {f.remotePort}
              </span>
              <IconButton
                label={tl("Buka di Browser Tab")}
                onClick={() => void import("../browser/state").then((m) => m.openBrowser(`http://127.0.0.1:${f.localPort}`))}
              >
                <Globe size={12} />
              </IconButton>
              <IconButton label={tl("Hentikan tunnel")} onClick={() => void removeForward(f)}>
                <Trash2 size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HostRow({ h, refresh }: { h: Host; refresh: () => void }) {
  const conn = useRemote((s) => s.conns[h.target]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const terminal = () => void api.remoteTerminalCmd(h.target).then((c) => runInTerminal(c, `ssh ${h.target}`)).catch((e) => toast(errMsg(e), "error"));
  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const c = await api.remoteConnect(h.target);
      const root = c.home;
      useRemote.setState((s) => ({ conns: { ...s.conns, [h.target]: { ...c, root } }, open: { ...s.open, [key(h.target, root)]: true } }));
      void loadDir(h.target, root);
    } catch (e) {
      const m = errMsg(e);
      setErr(m.startsWith("SSH_AUTH:") ? tl("Butuh password/passphrase atau kunci belum terdaftar. Masuk sekali lewat terminal SSH (koneksi dipakai ulang), lalu Sambungkan lagi.") : m.startsWith("SSH_HOSTKEY:") ? tl("Host key belum dikenal atau berubah. Buka terminal SSH untuk memeriksa & menerima fingerprint, lalu Sambungkan lagi.") : m);
    } finally {
      setBusy(false);
    }
  };
  const toggleFocusOrConnect = () => {
    if (!conn) {
      void connect();
      return;
    }
    const rootKey = key(h.target, conn.root);
    const curOpen = !!useRemote.getState().open[rootKey];
    useRemote.setState((s) => ({ open: { ...s.open, [rootKey]: !curOpen } }));
    if (!curOpen) void loadDir(h.target, conn.root);
  };
  const disconnect = () => {
    void api.remoteDisconnect(h.target).catch(() => {});
    const prefix = `${h.target}\u0000`;
    useRemote.setState((s) => {
      const conns = { ...s.conns };
      delete conns[h.target];
      const dirs: typeof s.dirs = {};
      const dirErrors: typeof s.dirErrors = {};
      const open: typeof s.open = {};
      for (const [k, v] of Object.entries(s.dirs)) if (!k.startsWith(prefix)) dirs[k] = v;
      for (const [k, v] of Object.entries(s.dirErrors)) if (!k.startsWith(prefix)) dirErrors[k] = v;
      for (const [k, v] of Object.entries(s.open)) if (!k.startsWith(prefix)) open[k] = v;
      return { conns, dirs, dirErrors, open };
    });
    notifyForwardsChanged();
  };
  const changeRoot = async () => {
    const p = await promptDialog(tl("Buka folder di server"), { defaultValue: conn?.root ?? "/", validate: (v) => (v.startsWith("/") ? null : tl("Pakai path absolut, mis. /var/www")) });
    if (!p) return;
    useRemote.setState((s) => ({ conns: { ...s.conns, [h.target]: { ...s.conns[h.target], root: p } }, open: { ...s.open, [key(h.target, p)]: true } }));
    void loadDir(h.target, p);
  };
  return (
    <section className="rm-host">
      <div className="tree-row db-conn-row">
        <span className={`db-kind-dot ${conn ? "is-on" : ""}`} style={{ background: conn ? "var(--success)" : undefined }} />
        <Server size={13} className="db-icon" />
        <button
          type="button"
          className="db-label db-conn-name"
          title={conn ? `${h.hostname ?? h.target} (${tl("Klik untuk ciutkan/bentangkan")})` : `${h.hostname ?? h.target} (${tl("Klik untuk sambungkan")})`}
          onClick={toggleFocusOrConnect}
        >
          {h.target}
          {h.hostname && <span className="ext-tree-desc">{`${h.user ? h.user + "@" : ""}${h.hostname}${h.port ? ":" + h.port : ""}`}</span>}
        </button>
        {busy ? (
          <Spinner size={12} />
        ) : (
          <span className="db-conn-actions is-shown" onClick={(e) => e.stopPropagation()}>
            <IconButton label={tl("Terminal SSH")} onClick={terminal}>
              <SquareTerminal size={12} />
            </IconButton>
            {conn ? (
              <>
                <IconButton label={tl("Buka folder lain")} onClick={() => void changeRoot()}>
                  <Folder size={12} />
                </IconButton>
                <IconButton label={tl("Muat ulang")} onClick={() => void loadDir(h.target, conn.root)}>
                  <RefreshCw size={12} />
                </IconButton>
                <IconButton label={tl("Putuskan")} onClick={disconnect}>
                  <Unplug size={12} />
                </IconButton>
              </>
            ) : (
              <>
                <IconButton label={tl("Sambungkan")} onClick={() => void connect()}>
                  <Plug size={12} />
                </IconButton>
                {h.source === "saved" && (
                  <IconButton label={tl("Hapus dari daftar")} onClick={() => void api.remoteSaveHost(h.target, true).then(refresh).catch((e) => toast(errMsg(e), "error"))}>
                    <Trash2 size={12} />
                  </IconButton>
                )}
              </>
            )}
          </span>
        )}
      </div>
      {err && (
        <div className="db-conn-err">
          <pre>{err}</pre>
          <button className="btn btn-sm" onClick={terminal}>
            <SquareTerminal size={11} /> {tl("Buka terminal SSH")}
          </button>
        </div>
      )}
      {conn && (
        <div className="rm-tree">
          <PortForwardsSection target={h.target} />
          <div className="hint rm-root">
            {conn.system} · {conn.root}
          </div>
          <Node target={h.target} path={conn.root} name={conn.root} dir depth={1} />
        </div>
      )}
    </section>
  );
}

type RemoteServerSession = Awaited<ReturnType<typeof api.remoteServerList>>[number];

function RemoteServerV4Section({ hosts }: { hosts: Host[] }) {
  const [sessions, setSessions] = useState<RemoteServerSession[]>([]);
  const [busy, setBusy] = useState(false);
  const watches = useRemote((s) => s.watches);
  const channels = useRemote((s) => s.channels);
  const [probeText, setProbeText] = useState<Record<string, string>>({});

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.remoteServerList());
    } catch {
      /* ignore in preview if unsupported */
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const connectDaemon = async (kind: "ssh" | "wsl" | "docker") => {
    const raw =
      kind === "ssh"
        ? await promptDialog(tl("Sambungkan Remote Server v4 (SSH)"), {
            defaultValue: hosts[0]?.target ?? "",
            placeholder: "user@host",
          })
        : kind === "wsl"
          ? await promptDialog(tl("Sambungkan Remote Server v4 (WSL)"), { placeholder: "Ubuntu" })
          : await promptDialog(tl("Sambungkan Remote Server v4 (Docker Container)"), { placeholder: "container-id" });
    if (!raw?.trim()) return;
    setBusy(true);
    try {
      const target =
        kind === "ssh"
          ? ({ kind: "ssh", target: raw.trim() } as const)
          : kind === "wsl"
            ? ({ kind: "wsl", distro: raw.trim() } as const)
            : ({ kind: "docker", containerId: raw.trim() } as const);
      const res = await api.remoteServerConnect(target);
      toast(tl("Remote Server v4 terhubung: {host} (v{ver})", { host: res.info.hostname, ver: res.info.version }), "success");
      await refreshSessions();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const probeFs = async (sessionId: string) => {
    try {
      const info = await api.remoteServerRpc<{ name: string; dir: boolean }[] | { entries?: { name: string }[] }>(sessionId, "fs.list", { path: "." });
      const count = Array.isArray(info) ? info.length : Array.isArray(info?.entries) ? info.entries.length : 0;
      setProbeText((cur) => ({ ...cur, [sessionId]: tl("RPC OK ({n} entri di CWD)", { n: count }) }));
    } catch (e) {
      setProbeText((cur) => ({ ...cur, [sessionId]: errMsg(e) }));
    }
  };

  const toggleWatch = async (sessionId: string) => {
    const existing = useRemote.getState().watches[sessionId];
    try {
      if (existing) {
        await api.remoteServerUnwatch(sessionId, existing);
        useRemote.setState((s) => {
          const next = { ...s.watches };
          delete next[sessionId];
          return { watches: next };
        });
        toast(tl("Watcher remote dihentikan."), "info");
      } else {
        const w = await api.remoteServerWatch(sessionId, ".");
        useRemote.setState((s) => ({ watches: { ...s.watches, [sessionId]: w.watchId } }));
        toast(tl("Watcher remote aktif ({backend}).", { backend: w.backend }), "success");
      }
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const toggleService = async (sessionId: string) => {
    const existing = useRemote.getState().channels[sessionId];
    try {
      if (existing) {
        await api.remoteServerWrite(sessionId, existing.channelId, "\n").catch(() => {});
        await api.remoteServerKill(sessionId, existing.channelId);
        useRemote.setState((s) => {
          const next = { ...s.channels };
          delete next[sessionId];
          return { channels: next };
        });
        toast(tl("Layanan remote dihentikan."), "info");
      } else {
        const ch = await api.remoteServerSpawn(sessionId, { kind: "lsp", command: "typescript-language-server", args: ["--stdio"] });
        useRemote.setState((s) => ({ channels: { ...s.channels, [sessionId]: ch } }));
        toast(tl("Layanan LSP remote aktif (channel {id}).", { id: ch.channelId }), "success");
      }
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  return (
    <div style={{ margin: "8px 8px 4px", padding: "8px", borderRadius: "var(--radius-sm)", background: "var(--surface-2)", border: "1px solid var(--border)", fontSize: 11.5, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <Cpu size={12} aria-hidden />
        <strong>Remote Server v4</strong>
        {sessions.length > 0 && <span className="count-badge">{sessions.length}</span>}
        <span className="spacer" />
        <IconButton label={tl("Muat ulang")} onClick={() => void refreshSessions()}>
          <RefreshCw size={12} />
        </IconButton>
      </div>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void connectDaemon("ssh")}>
          <Plug size={11} aria-hidden /> SSH Daemon
        </button>
        <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void connectDaemon("wsl")}>
          WSL
        </button>
        <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void connectDaemon("docker")}>
          Container
        </button>
      </div>
      {sessions.map((s) => (
        <div key={s.sessionId} style={{ padding: "6px", borderRadius: 6, background: "var(--surface-1)", border: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span className="db-kind-dot is-on" style={{ background: "var(--success)" }} />
            <strong className="ellipsis">{s.info.hostname}</strong>
            <span className="hint mono">v{s.info.version} · {s.info.platform}/{s.info.arch}</span>
            <span className="spacer" />
            <IconButton
              label={tl("Putuskan")}
              onClick={() =>
                void api
                  .remoteServerDisconnect(s.sessionId)
                  .then(() => {
                    useRemote.setState((st) => {
                      const nextW = { ...st.watches };
                      const nextC = { ...st.channels };
                      delete nextW[s.sessionId];
                      delete nextC[s.sessionId];
                      return { watches: nextW, channels: nextC };
                    });
                    return refreshSessions();
                  })
                  .catch((e) => toast(errMsg(e), "error"))
              }
            >
              <Unplug size={12} />
            </IconButton>
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-xs" onClick={() => void probeFs(s.sessionId)}>
              RPC Ping
            </button>
            <button type="button" className="btn btn-xs" onClick={() => void toggleWatch(s.sessionId)}>
              <Eye size={11} aria-hidden /> {watches[s.sessionId] ? tl("Stop Watch") : "Watch"}
            </button>
            <button type="button" className="btn btn-xs" onClick={() => void toggleService(s.sessionId)}>
              {channels[s.sessionId] ? <Square size={10} aria-hidden /> : <Play size={10} aria-hidden />}{" "}
              {channels[s.sessionId] ? tl("Stop LSP") : "Remote LSP"}
            </button>
          </div>
          {probeText[s.sessionId] && <div className="hint mono">{probeText[s.sessionId]}</div>}
        </div>
      ))}
    </div>
  );
}

export default function RemotePanel() {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const refresh = () => void api.remoteHosts().then(setHosts).catch((e) => (toast(errMsg(e), "error"), setHosts([])));
  useEffect(refresh, []);
  const add = async () => {
    const t = await promptDialog(tl("Tambah server SSH"), { message: tl("Format user@host atau user@host:port. Autentikasi memakai kunci/agent SSH di perangkat ini."), placeholder: "deploy@203.0.113.10:22" });
    if (!t) return;
    try {
      await api.remoteSaveHost(t.trim());
      refresh();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };
  return (
    <div className="db-panel">
      <div className="side-head">
        <span className="side-title">Remote SSH</span>
        <div className="side-actions">
          <IconButton label={tl("Muat ulang")} onClick={refresh}>
            <RefreshCw size={13} />
          </IconButton>
          <IconButton label={tl("Tambah server SSH")} onClick={() => void add()}>
            <Plus size={14} />
          </IconButton>
        </div>
      </div>
      <div className="side-scroll">
        {!hosts ? (
          <div className="pad">
            <Spinner />
          </div>
        ) : hosts.length ? (
          <div className="tree db-tree">{hosts.map((h) => <HostRow key={h.target} h={h} refresh={refresh} />)}</div>
        ) : (
          <Empty icon={<Server size={22} />} title={tl("Belum ada server")} action={<button className="btn btn-sm btn-primary" onClick={() => void add()}><Plus size={12} /> {tl("Tambah server SSH")}</button>}>
            {tl("Host dari ~/.ssh/config muncul otomatis. Berkas diedit sebagai salinan lokal dan diunggah saat disimpan.")}
          </Empty>
        )}
        <RemoteServerV4Section hosts={hosts ?? []} />
        <p className="hint pad-x rm-note">
          {tl("Remote SSH & Remote Server v4: Explorer, editor, terminal, port forwarding, serta daemon multiplex untuk LSP, DAP, dan Extension Host di server, WSL, atau container.")}
        </p>
      </div>
    </div>
  );
}
