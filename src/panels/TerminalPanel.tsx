import { Columns2, Lock, Play, Plus, Radio, RotateCw, Square, Trash2, X, TerminalSquare } from "lucide-react";
import { useEffect, useRef } from "react";
import { openShell } from "../app/run";
import { useCollabStore } from "../collab/liveShareClient";
import { Empty, IconButton } from "../components/ui";
import { isMac } from "../lib/ipc";
import { setState, useStore } from "../state/store";
import * as T from "../terminal/terminals";
import { prettyKeys, shellName } from "../lib/keys";
import { lang, tl } from "../i18n";

export default function TerminalPanel({ showTabs = true }: { showTabs?: boolean }) {
  const terminals = useStore((s) => s.terminals);
  const active = useStore((s) => s.activeTerminal);
  const split = useStore((s) => s.terminalSplit);
  const collabConnected = useCollabStore((s) => s.connected);
  const collabTerminals = useCollabStore((s) => s.terminals);
  const host = useRef<HTMLDivElement>(null);
  const host2 = useRef<HTMLDivElement>(null);
  const sess = terminals.find((t) => t.key === active) ?? terminals[terminals.length - 1];
  const right = split && split !== sess?.key ? terminals.find((t) => t.key === split) : undefined;

  const sessKey = sess?.key;
  const rightKey = right?.key;
  // Pasang ulang terminal utama saat layout belah berubah (host-nya ikut berubah ukuran/posisi).
  const hasRight = !!right;
  useEffect(() => {
    if (!sessKey || !host.current) return;
    const detach = T.attachTerminal(sessKey, host.current);
    return detach;
  }, [sessKey, hasRight]);
  useEffect(() => {
    if (!rightKey || !host2.current) return;
    return T.attachTerminal(rightKey, host2.current);
  }, [rightKey]);

  const activeShared = sess ? T.getSharedTerminalInfo(sess.key) : null;

  if (!terminals.length) {
    return (
      <Empty
        icon={<TerminalSquare size={22} />}
        title={tl("Belum ada terminal")}
        action={
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
            <button className="btn btn-primary" onClick={() => void openShell()}>{tl("Buka terminal")}</button>
            {collabConnected && collabTerminals.map((ct) => (
              <button key={ct.terminalId} type="button" className="btn" onClick={() => void T.openRemoteSharedTerminal(ct)}>
                <Radio size={12} aria-hidden /> {ct.title} ({ct.readOnly ? "RO" : "RW"})
              </button>
            ))}
          </div>
        }
      >
        {tl("Terminal sungguhan ({shell}) di folder project.", { shell: shellName() })} <kbd className="kbd">{prettyKeys("Ctrl+`")}</kbd>
      </Empty>
    );
  }

  return (
    <div className="terminal-panel" style={{ position: "relative" }}>
      {showTabs && (
        <div className="term-tabs" role="tablist" aria-label={tl("Sesi terminal")}>
          <div className="term-tabs-scroll">
            {terminals.map((t) => {
              const info = T.getSharedTerminalInfo(t.key);
              return (
              <div key={t.key} role="tab" aria-selected={t.key === sess?.key} tabIndex={0} className={`term-tab ${t.key === sess?.key || t.key === right?.key ? "is-active" : ""} st-${t.status}`} onClick={() => setState({ activeTerminal: t.key })} onKeyDown={(e) => e.key === "Enter" && setState({ activeTerminal: t.key })}>
                {t.kind === "run" ? <Play size={11} aria-hidden /> : <TerminalSquare size={11} aria-hidden />}
                <span className="term-title">{t.title}</span>
                {info && <span className="ci-badge" style={{ fontSize: 10 }}>{info.readOnly ? "RO" : "RW"}</span>}
                {t.status === "exited" && t.kind !== "shell" && <span className={`term-code ${t.exitCode === 0 ? "ok" : "bad"}`}>{t.exitCode ?? "?"}</span>}
                <button
                  className="term-x"
                  aria-label={tl("Tutup {name}", { name: t.title })}
                  onClick={(e) => {
                    e.stopPropagation();
                    void T.closeTerminal(t.key);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
              );
            })}
            <IconButton label={tl("Terminal baru")} keys="Ctrl+Shift+`" onClick={() => void openShell()}>
              <Plus size={13} />
            </IconButton>
            <IconButton label={right ? tl("Gabung terminal") : tl("Belah terminal")} keys={isMac ? "Mod+Shift+5" : "Ctrl+Shift+5"} onClick={() => void T.toggleSplitTerminal()}>
              <Columns2 size={13} />
            </IconButton>
          </div>
          {sess && (
            <div className="term-tabs-actions">
              {activeShared?.mode === "remote" && activeShared.readOnly && (
                <span className="ci-badge" style={{ fontSize: 10 }}>
                  <Lock size={10} aria-hidden /> {lang === "en" ? "Read-only" : "Hanya-baca"}
                </span>
              )}
              {collabConnected && (!activeShared || activeShared.mode === "host") && (
                <IconButton
                  label={
                    activeShared
                      ? activeShared.readOnly
                        ? lang === "en" ? "Shared (RO) — click for R/W" : "Dibagikan (RO) — klik untuk R/W"
                        : lang === "en" ? "Shared (R/W) — click for RO" : "Dibagikan (R/W) — klik untuk RO"
                      : lang === "en" ? "Share terminal via Live Share" : "Bagikan terminal via Live Share"
                  }
                  active={!!activeShared}
                  onClick={() => T.shareLiveShareTerminal(sess.key, activeShared ? !activeShared.readOnly : true)}
                >
                  <Radio size={13} />
                </IconButton>
              )}
              {activeShared?.mode !== "remote" && sess.kind === "run" && (
                <IconButton label={sess.status === "running" ? tl("Jalankan ulang") : tl("Jalankan lagi")} onClick={() => void T.rerun(sess.key)}>
                  <RotateCw size={13} />
                </IconButton>
              )}
              {activeShared?.mode !== "remote" && sess.status === "running" && (
                <IconButton label={tl("Hentikan")} tone="danger" onClick={() => void T.stopTerminal(sess.key)}>
                  <Square size={12} />
                </IconButton>
              )}
              <IconButton label={tl("Bersihkan")} onClick={() => T.clearTerminal(sess.key)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          )}
        </div>
      )}

      {right ? (
        <div className="term-split">
          <div className="term-stage" ref={host} onClick={() => T.focusTerminal(sess?.key ?? null)} />
          <div className="term-stage term-stage-right" ref={host2} onClick={() => T.focusTerminal(right.key)} aria-label={right.title} />
        </div>
      ) : (
        <div className="term-stage" ref={host} onClick={() => T.focusTerminal(sess?.key ?? null)} />
      )}
    </div>
  );
}
