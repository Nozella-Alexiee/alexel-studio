// Diff viewer for agent edits (openDiff): original vs proposed rendered with Monaco DiffEditor.

import { Check, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFocusTrap } from "../components/Overlays";
import { mountMonacoDiff } from "../editor/monacoDiff";
import { tl } from "../i18n";
import { resolveIdeDiff } from "../ide/ide";
import { basename } from "../lib/paths";
import { useStore } from "../state/store";

export function IdeDiffHost() {
  const d = useStore((s) => s.ideDiff);
  const host = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useFocusTrap(boxRef, () => resolveIdeDiff(false), Boolean(d));

  useEffect(() => {
    if (!d || !host.current) return;
    const handle = mountMonacoDiff(host.current, {
      original: d.oldText,
      modified: d.newText,
      filePath: d.path,
      sideBySide: true,
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) resolveIdeDiff(true);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      handle.dispose();
    };
  }, [d]);

  if (!d) return null;
  return (
    <div className="scrim">
      <div className="dialog ide-diff" ref={boxRef} role="dialog" aria-modal="true" aria-label={d.tab}>
        <h2 className="dialog-title">{tl("Perubahan dari agen: {name}", { name: basename(d.path) })}</h2>
        <p className="dialog-msg">{d.tab}</p>
        <p className={`dialog-msg mono ${d.outside ? "tone-danger-fg" : ""}`} title={d.path}>
          {d.outside ? tl("Di luar folder project: {path}", { path: d.path }) : d.path}
        </p>
        {d.oldPath && <p className="dialog-msg mono">{tl("Dibandingkan dengan: {path}", { path: d.oldPath })}</p>}
        <div className="ide-diff-body" ref={host} />
        <div className="dialog-actions">
          <button className="btn" onClick={() => resolveIdeDiff(false)}>
            <X size={13} aria-hidden /> {tl("Tolak")}
          </button>
          <button className="btn btn-primary" onClick={() => resolveIdeDiff(true)}>
            <Check size={13} aria-hidden /> {tl("Terima & simpan")}
          </button>
        </div>
      </div>
    </div>
  );
}
