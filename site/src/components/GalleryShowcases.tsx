import { useEffect, useRef, useState } from "react";
import { useRouter } from "../lib/router";

const SEC_FILES = [
  { f: "src/editor/stickyScroll.ts", bad: false, reason: "" },
  { f: ".env.local", bad: true, reason: "env file" },
  { f: "keys/id_ed25519", bad: true, reason: "private key" },
  { f: "package.json", bad: false, reason: "" },
] as const;

type RemoteMode = "ssh" | "wsl" | "docker" | "share";

const REMOTE_MODES: Record<
  RemoteMode,
  { label: string; tgt: string; lat: string; ch: string; desc: string }
> = {
  ssh: {
    label: "SSH",
    tgt: "prod-sgp-01",
    lat: "14 ms RTT",
    ch: "9 multiplexed IPC channels",
    desc: "Filesystem, PTY, LSP, Git, and port forwarding share a single authenticated SSH tunnel.",
  },
  wsl: {
    label: "WSL 2",
    tgt: "Ubuntu-24.04",
    lat: "1.8 ms RTT",
    ch: "Native Linux PTY bridge",
    desc: "Direct WSL 2 daemon bridge with automatic Windows path translation and fast file watching.",
  },
  docker: {
    label: "Docker",
    tgt: "api-dev:node22",
    lat: "2.4 ms RTT",
    ch: "Local Docker socket",
    desc: "Attach straight inside running containers, stream logs, and forward localhost ports cleanly.",
  },
  share: {
    label: "Live Share",
    tgt: "WebRTC Peer",
    lat: "E2EE · CRDT",
    ch: "Verified origin relay",
    desc: "Real-time multiplayer cursors and shared terminals with strict origin authorization.",
  },
};

export function GalleryShowcases() {
  const { navigate } = useRouter();
  const [secState, setSecState] = useState<"idle" | "scan" | "done" | "pushed">("idle");
  const [scanStep, setScanStep] = useState(-1);
  const timersRef = useRef<number[]>([]);
  const [remoteMode, setRemoteMode] = useState<RemoteMode>("ssh");

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
    };
  }, []);

  const runScan = () => {
    if (secState === "scan") return;
    if (secState === "done") {
      setSecState("pushed");
      return;
    }
    if (secState === "pushed") {
      resetScan();
      return;
    }
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    setSecState("scan");
    setScanStep(0);
    SEC_FILES.forEach((_, idx) => {
      const id = window.setTimeout(() => setScanStep(idx), idx * 210);
      timersRef.current.push(id);
    });
    const doneId = window.setTimeout(() => {
      setSecState("done");
      setScanStep(SEC_FILES.length);
    }, SEC_FILES.length * 210 + 160);
    timersRef.current.push(doneId);
  };

  const resetScan = () => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    setSecState("idle");
    setScanStep(-1);
  };

  const rm = REMOTE_MODES[remoteMode];

  return (
    <section className="band" id="sec-security">
      <div className="container">
        <div className="galleries">
          <div className="gallery-plate rv">
            <img
              className="gallery-bg"
              src="/img/backdrop-security.webp"
              alt=""
              aria-hidden="true"
              width={1600}
              height={900}
              decoding="async"
            />
            <div className="gallery-scrim-sec" aria-hidden="true" />
            <div className="gallery-inner">
              <div>
                <span className="eyebrow bright">Git &amp; Security</span>
                <h2 className="h2">Secrets never leave your machine.</h2>
                <p className="lead sec-lead">
                  Every push is scanned locally for <code>.env</code> files, SSH private keys, and
                  high-entropy tokens before bytes hit the wire. Credentials stay encrypted in your
                  OS Keychain.
                </p>
                <div className="gallery-cta">
                  <button
                    type="button"
                    className="btn-ghost sm"
                    onClick={() => navigate("/docs", "#security")}
                  >
                    Read security policy &rarr;
                  </button>
                </div>
              </div>

              <div className="glass-free-card">
                <div className="g-head">
                  <span>Pre-push secret guard</span>
                  <button type="button" className="g-reset" onClick={resetScan}>
                    Reset
                  </button>
                </div>
                <div className="g-body">
                  {SEC_FILES.map((file, idx) => {
                    let cls = "g-badge";
                    let txt = "staged";
                    if (secState === "scan" && idx === scanStep) {
                      cls += " scan";
                      txt = "scanning…";
                    } else if ((secState === "scan" && idx < scanStep) || secState === "done" || secState === "pushed") {
                      cls += file.bad ? " bad" : " ok";
                      txt = file.bad ? `skipped · ${file.reason}` : secState === "pushed" ? "pushed" : "clean";
                    }
                    return (
                      <div className="g-row" key={file.f}>
                        <span>{file.f}</span>
                        <span className={cls}>{txt}</span>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="btn-white full g-btn-gap"
                    disabled={secState === "scan"}
                    onClick={runScan}
                  >
                    {secState === "pushed"
                      ? "Pushed 2 clean files — Scan again"
                      : secState === "done"
                        ? "Push clean files (2)"
                        : secState === "scan"
                          ? "Scanning…"
                          : "Scan staged files & push"}
                  </button>
                  <p className="g-note">
                    {secState === "idle" && (
                      <>
                        4 staged files queued on <code>main</code>. Run scan to verify before
                        pushing.
                      </>
                    )}
                    {secState === "scan" && "Scanning staged files locally…"}
                    {secState === "done" && (
                      <>
                        <span className="tok-amber">Blocked 2 sensitive files</span> (.env.local,
                        keys/id_ed25519). 2 clean files eligible to push.
                      </>
                    )}
                    {secState === "pushed" && (
                      <>
                        <span className="tok-ok">Pushed 2 clean files</span> to <code>main</code>.
                        Blocked 2 sensitive files locally before any bytes left your machine.
                      </>
                    )}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="gallery-plate rv">
            <img
              className="gallery-bg"
              src="/img/backdrop-obsidian.webp"
              alt=""
              aria-hidden="true"
              width={1600}
              height={900}
              decoding="async"
            />
            <div className="gallery-scrim-obs" aria-hidden="true" />
            <div className="gallery-inner">
              <div>
                <span className="eyebrow">Remote v4 &amp; Live Share</span>
                <h2 className="h2">One editor, any environment.</h2>
                <p className="lead obs-lead">
                  Multiplexed daemon channels keep SSH, WSL 2, and Docker sessions feeling local.
                  Pair in real time with encrypted WebRTC CRDT multiplayer cursors.
                </p>
              </div>

              <div className="glass-free-card padded">
                <div className="chip-group">
                  {(Object.keys(REMOTE_MODES) as RemoteMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={remoteMode === mode ? "chip on" : "chip"}
                      onClick={() => setRemoteMode(mode)}
                    >
                      {REMOTE_MODES[mode].label}
                    </button>
                  ))}
                </div>
                <div className="topo">
                  <span className="topo-node">Local IDE</span>
                  <div className="topo-wire" />
                  <span className="topo-node">{rm.tgt}</span>
                </div>
                <div className="topo-stat">
                  <span className="tok-cyan">{rm.lat}</span>
                  <span>{rm.ch}</span>
                </div>
                <p className="topo-desc">{rm.desc}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
