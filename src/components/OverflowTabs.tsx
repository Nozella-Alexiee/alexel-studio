import { Check, ChevronDown } from "lucide-react";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tl } from "../i18n";

export interface OverflowTabItem<T extends string = string> {
  id: T;
  /** Konten yang ditampilkan saat berada di baris utama (teks atau ikon). */
  label: React.ReactNode;
  /** Label teks untuk menu popover "Lainnya" & aria-label. */
  textLabel: string;
  /** Ikon opsional untuk daftar menu popover. */
  icon?: React.ReactNode;
  title?: string;
  badge?: number;
}

export interface OverflowTabsProps<T extends string = string> {
  items: OverflowTabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  /** Jumlah maksimal tab utama di baris utama (dapat berkurang otomatis saat sempit). */
  maxPrimary?: number;
  /** Mode kompak (ikon saja, seperti navigator Zen). */
  compact?: boolean;
  className?: string;
}

export function OverflowTabs<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
  maxPrimary = 4,
  compact = false,
  className = "",
}: OverflowTabsProps<T>) {
  const hostRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; top: number } | null>(null);
  const [fitCount, setFitCount] = useState(maxPrimary);

  const activeInOverflowPre = items.slice(Math.min(items.length, fitCount)).some((it) => it.id === value);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      setFitCount(maxPrimary);
      return;
    }
    const calc = () => {
      const w = el.clientWidth;
      if (!w) return;
      const measuredMore = moreRef.current?.offsetWidth ?? 0;
      const moreW = compact ? Math.max(measuredMore, activeInOverflowPre ? 44 : 36) : Math.max(measuredMore, activeInOverflowPre ? 110 : 84);
      const perItem = compact ? 30 : 48;
      const avail = Math.max(perItem, w - moreW);
      const count = Math.max(2, Math.min(maxPrimary, Math.floor(avail / perItem)));
      setFitCount(count);
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [maxPrimary, compact, activeInOverflowPre]);

  const { primary, overflow } = useMemo(() => {
    if (items.length <= fitCount) return { primary: items, overflow: [] as OverflowTabItem<T>[] };
    return { primary: items.slice(0, fitCount), overflow: items.slice(fitCount) };
  }, [items, fitCount]);

  const activeInOverflow = overflow.find((it) => it.id === value);
  const overflowBadge = overflow.reduce((sum, it) => sum + (it.badge ?? 0), 0);

  useLayoutEffect(() => {
    if (!open) {
      setPopPos(null);
      return;
    }
    const update = () => {
      const btn = moreRef.current;
      if (!btn) return;
      const br = btn.getBoundingClientRect();
      const pr = popRef.current?.getBoundingClientRect();
      const pw = pr?.width ?? 190;
      const ph = pr?.height ?? 260;
      const left = Math.max(8, Math.min(br.left, window.innerWidth - pw - 8));
      const below = br.bottom + 4;
      const top = below + ph <= window.innerHeight - 8 ? below : Math.max(8, br.top - ph - 4);
      setPopPos({ left, top });
    };
    update();
    const raf = requestAnimationFrame(update);
    return () => cancelAnimationFrame(raf);
  }, [open, overflow.length]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const pop = popRef.current;
      if (!pop) return;
      const target =
        (pop.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]') ??
          pop.querySelector<HTMLButtonElement>('[role="menuitemradio"]'));
      target?.focus();
    });
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (moreRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        moreRef.current?.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      const pop = popRef.current;
      if (!pop) return;
      const list = [...pop.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')];
      if (!list.length) return;
      e.preventDefault();
      const idx = list.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "Home") list[0].focus();
      else if (e.key === "End") list[list.length - 1].focus();
      else if (e.key === "ArrowDown") list[(idx + 1 + list.length) % list.length].focus();
      else if (e.key === "ArrowUp") list[(idx - 1 + list.length) % list.length].focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={hostRef} className={`overflow-tabs ${compact ? "is-compact" : ""} ${className}`} role="tablist" aria-label={ariaLabel}>
      {primary.map((it) => {
        const active = it.id === value;
        return (
          <button
            key={it.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`overflow-tab ${active ? "is-on" : ""}`}
            onClick={() => {
              setOpen(false);
              onChange(it.id);
            }}
            title={it.title ?? it.textLabel}
            aria-label={it.textLabel}
          >
            {it.label}
            {it.badge ? <span className="mini-count">{it.badge > 99 ? "99+" : it.badge}</span> : null}
          </button>
        );
      })}
      {overflow.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          className={`overflow-tab overflow-more ${activeInOverflow ? "is-on" : ""}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={activeInOverflow ? `${tl("Lainnya")}: ${activeInOverflow.textLabel}` : tl("Lainnya")}
          title={activeInOverflow ? `${activeInOverflow.textLabel} (${tl("Lainnya")})` : tl("Lainnya")}
          onClick={() => setOpen((v) => !v)}
        >
          {compact ? (
            <>
              {activeInOverflow?.icon ?? <ChevronDown size={13} aria-hidden />}
              {activeInOverflow?.icon && <ChevronDown size={10} aria-hidden />}
            </>
          ) : (
            <>
              <span className="overflow-more-label">{activeInOverflow ? activeInOverflow.textLabel : tl("Lainnya")}</span>
              <ChevronDown size={11} aria-hidden />
            </>
          )}
          {overflowBadge > 0 && <span className="mini-count">{overflowBadge > 99 ? "99+" : overflowBadge}</span>}
        </button>
      )}
      {open &&
        overflow.length > 0 &&
        createPortal(
          <div
            ref={popRef}
            className="overflow-tabs-pop cz-pop"
            role="menu"
            style={{
              position: "fixed",
              left: popPos?.left ?? 8,
              top: popPos?.top ?? 8,
              zIndex: 90,
              visibility: popPos ? "visible" : "hidden",
            }}
          >
            {overflow.map((it) => {
              const active = it.id === value;
              return (
                <button
                  key={it.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`overflow-pop-item ${active ? "is-on" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    onChange(it.id);
                    requestAnimationFrame(() => {
                      if (moreRef.current) moreRef.current.focus();
                      else hostRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
                    });
                  }}
                >
                  <span className="overflow-pop-ico">{it.icon ?? null}</span>
                  <span className="overflow-pop-lbl">{it.textLabel}</span>
                  {it.badge ? <span className="count-badge">{it.badge > 99 ? "99+" : it.badge}</span> : null}
                  {active && <Check size={12} className="overflow-pop-check" aria-hidden />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
