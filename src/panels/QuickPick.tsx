// Quick pick & input box untuk ekstensi:
// - `showQuickPick` statis (useStore.quickPick)
// - `createQuickPick` & `createInputBox` stateful (useExtHost.quickPickSession / inputBoxSession)

import { ArrowLeft, Check, CornerDownLeft, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { hostNotify } from "../exthost/client";
import { useExtHost, type InputBoxSessionState, type QuickPickSessionState } from "../exthost/state";
import { fuzzyFilter } from "../lib/fuzzy";
import { setState, useStore } from "../state/store";
import { Highlighted } from "../components/ui";
import { useFocusTrap } from "../components/Overlays";
import { tl } from "../i18n";

function QuickInputHeader({
  title,
  step,
  totalSteps,
  busy,
  buttons,
  onButton,
}: {
  title?: string;
  step?: number;
  totalSteps?: number;
  busy?: boolean;
  buttons: { idx: number; tooltip?: string; icon?: string; isBack?: boolean }[];
  onButton: (idx: number) => void;
}) {
  const backBtn = buttons.find((b) => b.isBack);
  const rightBtns = buttons.filter((b) => !b.isBack);
  const stepLabel = step && totalSteps ? `${step}/${totalSteps}` : step ? `${step}` : "";
  if (!title && !stepLabel && !busy && !backBtn && !rightBtns.length) return null;
  return (
    <div className="pal-header" style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
      {backBtn && (
        <button type="button" className="btn btn-xs" title={backBtn.tooltip || tl("Kembali")} aria-label={backBtn.tooltip || tl("Kembali")} onClick={() => onButton(backBtn.idx)}>
          <ArrowLeft size={12} aria-hidden />
        </button>
      )}
      {title && <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>}
      {!title && <span style={{ flex: 1 }} />}
      {stepLabel && <span className="hint" style={{ fontSize: 11 }}>{stepLabel}</span>}
      {busy && <Loader2 size={12} className="spin" aria-label={tl("Memuat…")} />}
      {rightBtns.map((b) => (
        <button key={b.idx} type="button" className="btn btn-xs" title={b.tooltip || b.icon || ""} onClick={() => onButton(b.idx)}>
          {b.tooltip || b.icon || "•"}
        </button>
      ))}
    </div>
  );
}

function InputBoxSessionOverlay({ session }: { session: InputBoxSessionState }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [localValue, setLocalValue] = useState(session.value);

  useEffect(() => {
    setLocalValue(session.value);
  }, [session.id, session.value]);

  useEffect(() => {
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (session.valueSelection) {
        try {
          el.setSelectionRange(session.valueSelection[0], session.valueSelection[1]);
        } catch {
          /* ignore */
        }
      }
    });
  }, [session.id, session.valueSelection]);

  const hideSession = () => {
    useExtHost.setState((s) => (s.inputBoxSession?.id === session.id ? { inputBoxSession: { ...s.inputBoxSession, visible: false } } : {}));
    hostNotify("exthost/inputBoxEvent", { id: session.id, type: "hide" });
  };

  useFocusTrap(boxRef, hideSession, true);

  const hasBlockingError = Boolean(session.validationMessage && (session.validationSeverity ?? 3) === 3);

  const accept = () => {
    if (!session.enabled || hasBlockingError) return;
    hostNotify("exthost/inputBoxEvent", { id: session.id, type: "accept", value: localValue });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      hideSession();
    } else if (e.key === "Enter") {
      e.preventDefault();
      accept();
    }
  };

  const valBorder =
    session.validationSeverity === 1
      ? "var(--accent)"
      : session.validationSeverity === 2
        ? "var(--warning)"
        : "var(--danger)";

  return (
    <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && !session.ignoreFocusOut && hideSession()}>
      <div className="palette" ref={boxRef} role="dialog" aria-modal="true" aria-label={session.title ?? session.prompt ?? session.placeHolder ?? tl("Masukkan nilai")}>
        <QuickInputHeader
          title={session.title}
          step={session.step}
          totalSteps={session.totalSteps}
          busy={session.busy}
          buttons={session.buttons}
          onButton={(idx) => hostNotify("exthost/inputBoxEvent", { id: session.id, type: "button", buttonIndex: idx })}
        />
        <div className="pal-input-row">
          <input
            ref={inputRef}
            className="pal-input"
            type={session.password ? "password" : "text"}
            value={localValue}
            disabled={!session.enabled}
            placeholder={session.placeHolder ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              setLocalValue(v);
              hostNotify("exthost/inputBoxEvent", { id: session.id, type: "value", value: v });
            }}
            onKeyDown={onKey}
            spellCheck={false}
            autoComplete="off"
            aria-label={session.title ?? session.prompt ?? session.placeHolder ?? tl("Masukkan nilai")}
          />
        </div>
        {session.prompt && (
          <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--fg-muted)" }}>{session.prompt}</div>
        )}
        {session.validationMessage && (
          <div role="alert" style={{ padding: "6px 12px", fontSize: 12, borderTop: `2px solid ${valBorder}`, color: valBorder }}>
            {session.validationMessage}
          </div>
        )}
        <div className="pal-foot">
          <span>
            <CornerDownLeft size={11} aria-hidden /> {tl("konfirmasi")}
          </span>
          <button type="button" className="btn btn-primary btn-xs" disabled={!session.enabled || hasBlockingError} onClick={accept}>
            OK
          </button>
          <span>{tl("esc tutup")}</span>
        </div>
      </div>
    </div>
  );
}

function QuickPickSessionOverlay({ session }: { session: QuickPickSessionState }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [localValue, setLocalValue] = useState(session.value);
  const [selRow, setSelRow] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(session.selectedIndices));

  useEffect(() => {
    setLocalValue(session.value);
  }, [session.id, session.value]);

  useEffect(() => {
    setPicked(new Set(session.selectedIndices.length ? session.selectedIndices : session.items.flatMap((it, i) => (it.picked ? [i] : []))));
  }, [session.id, session.selectedIndices, session.items]);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [session.id]);

  const hideSession = () => {
    useExtHost.setState((s) => (s.quickPickSession?.id === session.id ? { quickPickSession: { ...s.quickPickSession, visible: false } } : {}));
    hostNotify("exthost/quickPickEvent", { id: session.id, type: "hide" });
  };

  useFocusTrap(boxRef, hideSession, true);

  const rows = useMemo(() => {
    const all = session.items.map((it, i) => ({ it, i }));
    if (!localValue) return all.map((r) => ({ ...r, positions: undefined as number[] | undefined }));
    const always = all.filter((r) => r.it.alwaysShow && !r.it.separator);
    const filtered: ((typeof all)[number] & { positions?: number[] })[] = fuzzyFilter(
      localValue,
      all.filter((r) => !r.it.separator),
      (r) =>
        `${r.it.label}${session.matchOnDescription && r.it.description ? ` ${r.it.description}` : ""}${session.matchOnDetail && r.it.detail ? ` ${r.it.detail}` : ""}`,
      200
    ).map(({ item, positions }) => ({ ...item, positions: positions.filter((p) => p < item.it.label.length) }));
    const seen = new Set(filtered.map((r) => r.i));
    for (const a of always) {
      if (!seen.has(a.i)) filtered.push({ ...a, positions: undefined });
    }
    return filtered;
  }, [session.items, session.matchOnDescription, session.matchOnDetail, localValue]);

  const firstSelectable = (items: { it: { separator?: boolean } }[]) => {
    const idx = items.findIndex((r) => !r.it.separator);
    return idx >= 0 ? idx : 0;
  };
  const stepSelectable = (items: { it: { separator?: boolean } }[], from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
      if (!items[i].it.separator) return i;
    }
    return from;
  };

  useEffect(() => {
    const next = firstSelectable(rows);
    setSelRow(next);
    const activeIdx = rows[next]?.i;
    if (activeIdx !== undefined && !rows[next]?.it.separator) {
      hostNotify("exthost/quickPickEvent", { id: session.id, type: "active", indices: [activeIdx] });
    }
  }, [session.id, rows]);

  useEffect(() => {
    listRef.current?.querySelector(".pal-item.is-sel")?.scrollIntoView({ block: "nearest" });
  }, [selRow]);

  const moveSel = (next: number) => {
    setSelRow(next);
    const row = rows[next];
    if (row && !row.it.separator) {
      hostNotify("exthost/quickPickEvent", { id: session.id, type: "active", indices: [row.i] });
    }
  };

  const toggleOrAccept = (idx: number) => {
    if (!session.enabled) return;
    const row = rows[idx];
    if (!row || row.it.separator) return;
    if (session.canSelectMany) {
      setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(row.i)) next.delete(row.i);
        else next.add(row.i);
        const sorted = [...next].sort((a, b) => a - b);
        hostNotify("exthost/quickPickEvent", { id: session.id, type: "selection", indices: sorted });
        return next;
      });
    } else {
      hostNotify("exthost/quickPickEvent", { id: session.id, type: "accept", indices: [row.i] });
    }
  };

  const confirmMany = () => {
    if (!session.enabled) return;
    const sorted = [...picked].sort((a, b) => a - b);
    hostNotify("exthost/quickPickEvent", { id: session.id, type: "accept", indices: sorted });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      hideSession();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      moveSel(stepSelectable(rows, selRow, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveSel(stepSelectable(rows, selRow, -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (session.canSelectMany) {
        if (e.metaKey || e.ctrlKey) confirmMany();
        else toggleOrAccept(selRow);
      } else {
        toggleOrAccept(selRow);
      }
    } else if (e.key === " " && session.canSelectMany && !localValue) {
      e.preventDefault();
      toggleOrAccept(selRow);
    }
  };

  return (
    <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && !session.ignoreFocusOut && hideSession()}>
      <div className="palette" ref={boxRef} role="dialog" aria-modal="true" aria-label={session.title ?? session.placeHolder ?? tl("Pilih")}>
        <QuickInputHeader
          title={session.title}
          step={session.step}
          totalSteps={session.totalSteps}
          busy={session.busy}
          buttons={session.buttons}
          onButton={(idx) => hostNotify("exthost/quickPickEvent", { id: session.id, type: "button", buttonIndex: idx })}
        />
        <div className="pal-input-row">
          <input
            ref={inputRef}
            className="pal-input"
            value={localValue}
            disabled={!session.enabled}
            placeholder={session.placeHolder ?? tl("Ketik untuk menyaring…")}
            onChange={(e) => {
              const v = e.target.value;
              setLocalValue(v);
              hostNotify("exthost/quickPickEvent", { id: session.id, type: "value", value: v });
            }}
            onKeyDown={onKey}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="qp-s-list"
            aria-activedescendant={rows[selRow] && !rows[selRow].it.separator ? `qp-s-${rows[selRow].i}` : undefined}
            aria-label={session.title ?? session.placeHolder ?? tl("Pilih")}
          />
        </div>
        <div className="pal-list" id="qp-s-list" role="listbox" ref={listRef}>
          {rows.map((r, i) =>
            r.it.separator ? (
              <div key={r.i} className="pal-sep">
                {r.it.label}
              </div>
            ) : (
              <div
                key={r.i}
                id={`qp-s-${r.i}`}
                role="option"
                aria-selected={i === selRow}
                className={`pal-item ${i === selRow ? "is-sel" : ""}`}
                onMouseMove={() => moveSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  toggleOrAccept(i);
                }}
              >
                {session.canSelectMany && <span className={`pal-check ${picked.has(r.i) ? "is-on" : ""}`}>{picked.has(r.i) && <Check size={11} aria-hidden />}</span>}
                <span className="pal-label">{r.positions ? <Highlighted text={r.it.label} positions={r.positions} /> : r.it.label}</span>
                {r.it.description && <span className="pal-detail">{r.it.description}</span>}
                {r.it.detail && <span className="pal-detail pal-detail2">{r.it.detail}</span>}
              </div>
            )
          )}
          {!rows.length && <div className="pal-empty">{session.busy ? tl("Memuat…") : tl("Tidak ada hasil.")}</div>}
        </div>
        <div className="pal-foot">
          <span>
            <CornerDownLeft size={11} aria-hidden /> {session.canSelectMany ? tl("pilih / konfirmasi") : tl("pilih")}
          </span>
          {session.canSelectMany && (
            <button type="button" className="btn btn-primary btn-xs" disabled={!session.enabled} onClick={confirmMany}>
              OK ({picked.size})
            </button>
          )}
          <span>{tl("esc tutup")}</span>
        </div>
      </div>
    </div>
  );
}

export function QuickPickHost() {
  const qp = useStore((s) => s.quickPick);
  const qpSession = useExtHost((s) => s.quickPickSession);
  const inputSession = useExtHost((s) => s.inputBoxSession);
  const [value, setValue] = useState("");
  const [sel, setSel] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useFocusTrap(
    boxRef,
    () => {
      const cur = useStore.getState().quickPick;
      if (!cur) return;
      setState({ quickPick: null });
      cur.resolve(null);
    },
    Boolean(qp)
  );

  const firstSelectable = (items: { it: { separator?: boolean } }[]) => {
    const idx = items.findIndex((r) => !r.it.separator);
    return idx >= 0 ? idx : 0;
  };
  const stepSelectable = (items: { it: { separator?: boolean } }[], from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
      if (!items[i].it.separator) return i;
    }
    return from;
  };

  useEffect(() => {
    if (!qp) return;
    setValue("");
    setSel(qp.items.findIndex((it) => !it.separator) >= 0 ? qp.items.findIndex((it) => !it.separator) : 0);
    setPicked(new Set(qp.items.flatMap((it, i) => (it.picked ? [i] : []))));
    requestAnimationFrame(() => input.current?.focus());
  }, [qp]);

  const rows = useMemo(() => {
    if (!qp) return [];
    const all = qp.items.map((it, i) => ({ it, i }));
    if (!value) return all.map((r) => ({ ...r, positions: undefined as number[] | undefined }));
    return fuzzyFilter(value, all.filter((r) => !r.it.separator), (r) => `${r.it.label} ${r.it.description ?? ""}`, 100).map(({ item, positions }) => ({ ...item, positions: positions.filter((p) => p < item.it.label.length) }));
  }, [qp, value]);

  useEffect(() => setSel(firstSelectable(rows)), [value, rows]);
  useEffect(() => {
    list.current?.querySelector(".pal-item.is-sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (qp) {
    const finish = (r: number[] | null) => {
      setState({ quickPick: null });
      qp.resolve(r);
    };
    const choose = (idx: number) => {
      const row = rows[idx];
      if (!row || row.it.separator) return;
      if (qp.canPickMany) {
        setPicked((p) => {
          const n = new Set(p);
          if (n.has(row.i)) n.delete(row.i);
          else n.add(row.i);
          return n;
        });
      } else finish([row.i]);
    };
    const onKey = (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((v) => stepSelectable(rows, v, 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((v) => stepSelectable(rows, v, -1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (qp.canPickMany) {
          if (e.metaKey || e.ctrlKey) finish([...picked].sort((a, b) => a - b));
          else choose(sel);
        } else choose(sel);
      } else if (e.key === " " && qp.canPickMany && !value) {
        e.preventDefault();
        choose(sel);
      }
    };

    return (
      <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && finish(null)}>
        <div className="palette" ref={boxRef} role="dialog" aria-modal="true" aria-label={qp.title ?? qp.placeHolder ?? tl("Pilih")}>
          <div className="pal-input-row">
            {qp.title && <span className="pal-mode">{qp.title}</span>}
            <input
              ref={input}
              className="pal-input"
              value={value}
              placeholder={qp.placeHolder ?? tl("Ketik untuk menyaring…")}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={onKey}
              spellCheck={false}
              autoComplete="off"
              role="combobox"
              aria-expanded="true"
              aria-controls="qp-list"
              aria-activedescendant={rows[sel] && !rows[sel].it.separator ? `qp-${rows[sel].i}` : undefined}
              aria-label={qp.title ?? qp.placeHolder ?? tl("Pilih")}
            />
          </div>
          <div className="pal-list" id="qp-list" role="listbox" ref={list}>
            {rows.map((r, i) =>
              r.it.separator ? (
                <div key={r.i} className="pal-sep">
                  {r.it.label}
                </div>
              ) : (
                <div key={r.i} id={`qp-${r.i}`} role="option" aria-selected={i === sel} className={`pal-item ${i === sel ? "is-sel" : ""}`} onMouseMove={() => setSel(i)} onMouseDown={(e) => (e.preventDefault(), choose(i))}>
                  {qp.canPickMany && <span className={`pal-check ${picked.has(r.i) ? "is-on" : ""}`}>{picked.has(r.i) && <Check size={11} aria-hidden />}</span>}
                  <span className="pal-label">{r.positions ? <Highlighted text={r.it.label} positions={r.positions} /> : r.it.label}</span>
                  {r.it.description && <span className="pal-detail">{r.it.description}</span>}
                  {r.it.detail && <span className="pal-detail pal-detail2">{r.it.detail}</span>}
                </div>
              )
            )}
            {!rows.length && <div className="pal-empty">{tl("Tidak ada hasil.")}</div>}
          </div>
          <div className="pal-foot">
            <span>
              <CornerDownLeft size={11} aria-hidden /> {qp.canPickMany ? tl("pilih / konfirmasi") : tl("pilih")}
            </span>
            {qp.canPickMany && (
              <button type="button" className="btn btn-primary btn-xs" onClick={() => finish([...picked].sort((a, b) => a - b))}>
                OK ({picked.size})
              </button>
            )}
            <span>{tl("esc tutup")}</span>
          </div>
        </div>
      </div>
    );
  }

  if (qpSession?.visible) return <QuickPickSessionOverlay session={qpSession} />;
  if (inputSession?.visible) return <InputBoxSessionOverlay session={inputSession} />;
  return null;
}
