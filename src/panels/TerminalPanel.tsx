import { Columns2, Play, Plus, RotateCw, Square, Trash2, X, TerminalSquare } from "lucide-react";
import { CrabMascot } from "../components/CrabMascot";
import { useEffect, useRef } from "react";
import { openShell } from "../app/run";
import { Empty, IconButton } from "../components/ui";
import { setState, useStore } from "../state/store";
import * as T from "../terminal/terminals";
import { prettyKeys, shellName } from "../lib/keys";
import { tl } from "../i18n";

export default function TerminalPanel({ showTabs = true }: { showTabs?: boolean }) {
  const terminals = useStore((s) => s.terminals);
  const active = useStore((s) => s.activeTerminal);
  const split = useStore((s) => s.terminalSplit);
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

  if (!terminals.length) {
    return (
      <Empty icon={<TerminalSquare size={22} />} title={tl("Belum ada terminal")} action={<button className="btn btn-primary" onClick={() => void openShell()}>{tl("Buka terminal")}</button>}>
        {tl("Terminal sungguhan ({shell}) di folder project.", { shell: shellName() })} <kbd className="kbd">{prettyKeys("Ctrl+`")}</kbd>
      </Empty>
    );
  }

  return (
    <div className="terminal-panel">
      {showTabs && (
        <div className="term-tabs" role="tablist" aria-label={tl("Sesi terminal")}>
          {terminals.map((t) => (
            <div key={t.key} role="tab" aria-selected={t.key === sess?.key} tabIndex={0} className={`term-tab ${t.key === sess?.key || t.key === right?.key ? "is-active" : ""} st-${t.status}`} onClick={() => setState({ activeTerminal: t.key })} onKeyDown={(e) => e.key === "Enter" && setState({ activeTerminal: t.key })}>
              {t.kind === "run" ? <Play size={11} aria-hidden /> : t.kind === "claude" ? <CrabMascot size={13} /> : <TerminalSquare size={11} aria-hidden />}
              <span className="term-title">{t.title}</span>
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
          ))}
          <IconButton label={tl("Terminal baru")} keys="Ctrl+Shift+`" onClick={() => void openShell()}>
            <Plus size={13} />
          </IconButton>
          <IconButton label={right ? tl("Gabung terminal") : tl("Belah terminal")} keys="Mod+Shift+5" onClick={() => void T.toggleSplitTerminal()}>
            <Columns2 size={13} />
          </IconButton>
          <span className="spacer" />
          {sess && (
            <>
              {sess.kind === "run" && (
                <IconButton label={sess.status === "running" ? tl("Jalankan ulang") : tl("Jalankan lagi")} onClick={() => void T.rerun(sess.key)}>
                  <RotateCw size={13} />
                </IconButton>
              )}
              {sess.status === "running" && (
                <IconButton label={tl("Hentikan")} tone="danger" onClick={() => void T.stopTerminal(sess.key)}>
                  <Square size={12} />
                </IconButton>
              )}
              <IconButton label={tl("Minta agen AI menjelaskan output ini")} onClick={() => void import("../claude/claude").then((m) => m.explainTerminal(sess.key))}>
                <CrabMascot size={15} />
              </IconButton>
              <IconButton label={tl("Bersihkan")} onClick={() => T.clearTerminal(sess.key)}>
                <Trash2 size={13} />
              </IconButton>
            </>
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
