// Debug Console: output program & adapter, plus evaluasi ekspresi (REPL) saat program berhenti.

import { Copy, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "../components/ui";
import { copyText, openTextMenu } from "../components/textMenu";
import { evaluateRepl } from "../debug/debug";
import { setDbg, useDebug } from "../debug/state";
import { tl } from "../i18n";

let savedHist: string[] = [];
const lineKeys = new WeakMap<object, number>();
let nextLineKey = 1;
const lineKey = (l: object) => {
  let k = lineKeys.get(l);
  if (!k) {
    k = nextLineKey++;
    lineKeys.set(l, k);
  }
  return k;
};

export default function DebugConsole() {
  const lines = useDebug((s) => s.console);
  const status = useDebug((s) => s.status);
  const [expr, setExpr] = useState("");
  const [hist, setHist] = useState<string[]>(() => savedHist);
  const [hi, setHi] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <div className="dbg-console">
      <div className="output-bar">
        <span className="hint">{status === "paused" ? tl("Program berhenti, ekspresi dievaluasi di frame terpilih.") : status === "running" ? tl("Program berjalan.") : tl("Tidak ada sesi debug.")}</span>
        <span className="spacer" />
        <IconButton label={tl("Salin semua")} onClick={() => copyText(lines.map((l) => l.text).join("\n"))} disabled={!lines.length}>
          <Copy size={13} />
        </IconButton>
        <IconButton label={tl("Bersihkan")} onClick={() => setDbg({ console: [] })} disabled={!lines.length}>
          <Trash2 size={13} />
        </IconButton>
      </div>
      <div className="dbg-console-lines selectable" ref={box} role="log" aria-label={tl("Debug console")} onContextMenu={(e) => openTextMenu(e, [{ label: tl("Bersihkan"), disabled: !lines.length, run: () => setDbg({ console: [] }) }])}>
        {lines.map((l) => (
          <div key={lineKey(l)} className={`dbg-line k-${l.kind}`}>
            {l.kind === "in" ? "› " : l.kind === "result" ? "‹ " : ""}
            {l.text}
          </div>
        ))}
      </div>
      <form
        className="dbg-console-input"
        onSubmit={(e) => {
          e.preventDefault();
          if (status !== "paused" || !expr.trim()) return;
          void evaluateRepl(expr);
          setHist((h) => {
            const next = [...h.slice(-50), expr];
            savedHist = next;
            return next;
          });
          setHi(-1);
          setExpr("");
        }}
      >
        <span aria-hidden>›</span>
        <input
          className="input"
          value={expr}
          disabled={status !== "paused"}
          placeholder={status === "paused" ? tl("Evaluasi ekspresi…") : tl("Tersedia saat program berhenti")}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && hist.length) {
              e.preventDefault();
              const n = hi < 0 ? hist.length - 1 : Math.max(0, hi - 1);
              setHi(n);
              setExpr(hist[n]);
            } else if (e.key === "ArrowDown" && hi >= 0) {
              e.preventDefault();
              const n = hi + 1;
              if (n >= hist.length) {
                setHi(-1);
                setExpr("");
              } else {
                setHi(n);
                setExpr(hist[n]);
              }
            }
          }}
          aria-label={tl("Ekspresi debug")}
        />
      </form>
    </div>
  );
}
