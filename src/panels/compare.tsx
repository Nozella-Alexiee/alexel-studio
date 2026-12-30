// Side-by-side comparison modal powered by Monaco DiffEditor (git diff, disk conflict, time-travel).

import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFocusTrap } from "../components/Overlays";
import { IconButton } from "../components/ui";
import * as docs from "../editor/documents";
import { mountMonacoDiff } from "../editor/monacoDiff";
import { syncMonacoTheme } from "../editor/monacoTheme";
import { tl } from "../i18n";
import { diffStats } from "../lib/diff";
import { api, errMsg } from "../lib/ipc";
import { basename } from "../lib/paths";
import { getState, setState, toast, useStore, type CompareRequest } from "../state/store";

export function openCompare(req: CompareRequest) {
  setState({ compare: req });
}

export async function openDiskCompare(path: string) {
  let disk: string;
  try {
    disk = (await api.readText(path)).content.replace(/\r\n/g, "\n");
  } catch (e) {
    toast(errMsg(e), "error");
    return;
  }
  openCompare({
    title: `${basename(path)}: ${tl("disk vs editor")}`,
    leftLabel: tl("Di disk"),
    rightLabel: tl("Editanmu"),
    left: disk,
    right: docs.currentText(path) ?? "",
    acceptLabel: tl("Simpan versiku (timpa disk)"),
    onAccept: () => {
      void docs.saveDocument(path, { force: true }).then((ok) => {
        if (ok) {
          setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: false } } } : {}));
        }
      });
    },
  });
}

export function CompareModal() {
  const req = useStore((s) => s.compare);
  const design = useStore((s) => s.settings.design);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!req || !host.current) return;
    const handle = mountMonacoDiff(host.current, {
      original: req.left,
      modified: req.right,
      filePath: req.filename ?? req.title.split(":")[0].trim(),
      sideBySide: true,
    });
    return () => handle.dispose();
  }, [req]);

  useEffect(() => {
    syncMonacoTheme();
  }, [design]);

  const boxRef = useRef<HTMLDivElement>(null);
  const close = () => setState({ compare: null });
  useFocusTrap(boxRef, close, Boolean(req));
  if (!req) return null;
  const st = diffStats(req.left, req.right);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="compare" ref={boxRef} role="dialog" aria-modal="true" aria-label={req.title}>
        <div className="compare-head">
          <strong>{req.title}</strong>
          <span className="diff-stat">
            <span className="tone-success-fg">+{st.added}</span> <span className="tone-danger-fg">−{st.removed}</span>
          </span>
          <span className="spacer" />
          {req.onAccept && (
            <button
              className="btn btn-primary"
              onClick={() => {
                const r = getState().compare;
                close();
                r?.onAccept?.();
              }}
            >
              {req.acceptLabel ?? "Terapkan"}
            </button>
          )}
          <IconButton label={tl("Tutup")} onClick={close}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="compare-labels">
          <span>{req.leftLabel}</span>
          <span>{req.rightLabel}</span>
        </div>
        <div className="compare-body" ref={host} />
      </div>
    </div>
  );
}
