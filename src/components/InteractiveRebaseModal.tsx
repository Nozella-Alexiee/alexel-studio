import { ArrowDown, ArrowUp, GitCommitVertical, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "./Overlays";
import { IconButton } from "./ui";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { toast } from "../state/store";

type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "drop";

interface PlanItem {
  sha: string;
  short: string;
  subject: string;
  author: string;
  action: RebaseAction;
  message: string;
}

export function InteractiveRebaseModal({
  repo,
  onto,
  onClose,
  onDone,
}: {
  repo: string;
  onto: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [items, setItems] = useState<PlanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useFocusTrap(boxRef, () => {
    if (!running) onCloseRef.current();
  }, true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void api
      .gitRebasePlan(repo, onto)
      .then((list) => {
        if (!alive) return;
        setItems(
          list.map((c) => ({
            ...c,
            action: "pick",
            message: c.subject,
          }))
        );
      })
      .catch((e) => {
        if (!alive) return;
        toast(errMsg(e), "error");
        onCloseRef.current();
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [repo, onto]);

  const normalizePlan = (list: PlanItem[]): PlanItem[] => {
    let seenBase = false;
    return list.map((item, idx) => {
      if ((item.action === "squash" || item.action === "fixup") && (idx === 0 || !seenBase)) {
        seenBase = true;
        return { ...item, action: "pick" };
      }
      if (item.action !== "drop") seenBase = true;
      return item;
    });
  };

  const move = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    setItems((cur) => {
      const copy = [...cur];
      const [picked] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, picked);
      return normalizePlan(copy);
    });
  };

  const keptCount = items.filter((it) => it.action !== "drop").length;
  const hasInvalidPlan =
    !items.length ||
    keptCount === 0 ||
    items[0]?.action === "squash" ||
    items[0]?.action === "fixup";

  const apply = async () => {
    if (hasInvalidPlan) return;
    setRunning(true);
    try {
      const res = await api.gitInteractiveRebase(
        repo,
        onto,
        items.map((it) => ({
          action: it.action,
          sha: it.sha,
          ...(it.action === "reword" && it.message.trim() ? { message: it.message.trim() } : {}),
        }))
      );
      if (res.conflicts) {
        toast(tl("Rebase memiliki konflik. Selesaikan konflik di Git Panel lalu lanjutkan."), "info");
      } else {
        toast(tl("Interactive rebase selesai."), "success");
      }
      onDone();
      onClose();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setRunning(false);
    }
  };

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && !running && onClose()}>
      <div ref={boxRef} className="dialog" role="dialog" aria-modal="true" aria-labelledby="rebase-title" style={{ width: "min(620px, 94vw)", maxHeight: "82vh", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <GitCommitVertical size={16} aria-hidden />
          <h2 id="rebase-title" className="dialog-title" style={{ margin: 0, flex: 1 }}>
            {tl("Interactive Rebase")} ({onto}..HEAD)
          </h2>
          <IconButton label={tl("Tutup")} onClick={onClose} disabled={running}>
            <X size={14} />
          </IconButton>
        </div>
        {loading ? (
          <p className="hint">{tl("Memuat daftar commit…")}</p>
        ) : items.length === 0 ? (
          <p className="hint">{tl("Tidak ada commit di antara target dan HEAD.")}</p>
        ) : (
          <div style={{ overflow: "auto", display: "flex", flexDirection: "column", gap: 6, maxHeight: "52vh" }}>
            {items.map((it, idx) => {
              const hasBaseBefore = idx > 0 && items.slice(0, idx).some((x) => x.action !== "drop");
              const cantDrop = it.action !== "drop" && keptCount <= 1;
              return (
              <div key={it.sha} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6, background: "var(--surface-2)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <select
                    className="input select"
                    style={{ width: 100 }}
                    aria-label={tl("Aksi rebase untuk {sha}", { sha: it.short })}
                    value={it.action}
                    disabled={running}
                    onChange={(e) => {
                      const val = e.target.value as RebaseAction;
                      setItems((cur) => normalizePlan(cur.map((x, i) => (i === idx ? { ...x, action: val } : x))));
                    }}
                  >
                    <option value="pick">pick</option>
                    <option value="reword">reword</option>
                    <option value="squash" disabled={!hasBaseBefore}>squash</option>
                    <option value="fixup" disabled={!hasBaseBefore}>fixup</option>
                    <option value="drop" disabled={cantDrop}>drop</option>
                  </select>
                  <code className="hint">{it.short}</code>
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                    {it.subject}
                  </span>
                  <IconButton label={tl("Naikkan urutan")} disabled={running || idx === 0} onClick={() => move(idx, -1)}>
                    <ArrowUp size={12} />
                  </IconButton>
                  <IconButton label={tl("Turunkan urutan")} disabled={running || idx === items.length - 1} onClick={() => move(idx, 1)}>
                    <ArrowDown size={12} />
                  </IconButton>
                </div>
                {it.action === "reword" && (
                  <input
                    className="input"
                    aria-label={tl("Pesan commit baru untuk {sha}", { sha: it.short })}
                    value={it.message}
                    disabled={running}
                    onChange={(e) => setItems((cur) => cur.map((x, i) => (i === idx ? { ...x, message: e.target.value } : x)))}
                  />
                )}
              </div>
              );
            })}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose} disabled={running}>
            {tl("Batal")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void apply()} disabled={loading || running || hasInvalidPlan}>
            {running ? tl("Menjalankan…") : tl("Mulai Rebase")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
