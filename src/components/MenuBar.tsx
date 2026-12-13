// Menu bar di dalam title bar untuk Windows/Linux (macOS memakai menu native di atas layar).
// Isi menu dari src/app/menus.ts, sama persis dengan menu macOS.

import { Check, ChevronRight, Menu } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MENUS, resolveItems, runMenuCommand, type ResolvedItem } from "../app/menus";
import { isMac } from "../lib/ipc";
import { prettyKeys } from "../lib/keys";
import { tl } from "../i18n";

/** Klik menu tidak boleh mengambil fokus: Edit → Tempel/Urungkan harus bekerja di kolom yang sedang dipakai. */
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const isInsideMenuPortal = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest("[data-mb-menu]");

function computeMenuPos(anchor: AnchorRect, submenu: boolean, width: number, height: number): { left: number; top: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const pad = 6;
  const effW = Math.min(width, Math.max(0, vw - pad * 2));
  let left = submenu ? anchor.right - 2 : anchor.left;
  let top = submenu ? anchor.top - 5 : anchor.bottom - 2;
  if (submenu && left + effW > vw - pad) {
    left = anchor.left - effW + 2;
  }
  const maxLeft = Math.max(pad, vw - effW - pad);
  left = Math.max(pad, Math.min(left, maxLeft));
  if (top + height > vh - pad) {
    top = Math.max(pad, vh - height - pad);
  }
  return { left, top: Math.max(pad, top) };
}

function Items({
  items,
  anchor,
  submenu = false,
  onDone,
  onCloseSub,
}: {
  items: ResolvedItem[];
  anchor: AnchorRect;
  submenu?: boolean;
  onDone: () => void;
  onCloseSub?: () => void;
}) {
  const [sub, setSub] = useState<{ idx: number; rect: AnchorRect } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() =>
    computeMenuPos(anchor, submenu, 240, Math.min(items.length * 28 + 12, 420))
  );

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos(computeMenuPos(anchor, submenu, r.width || 240, r.height || 200));
  }, [anchor, submenu, items.length]);

  useEffect(() => {
    setSub(null);
  }, [items]);

  useEffect(() => {
    if (sub !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowRight", "ArrowLeft"].includes(e.key)) return;
      const el = menuRef.current;
      if (!el) return;
      const buttons = [...el.querySelectorAll<HTMLButtonElement>(":scope > .mb-item:not(:disabled), :scope > .mb-subwrap > .mb-item:not(:disabled)")];
      if (!buttons.length) return;
      const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        buttons[(cur + 1 + buttons.length) % buttons.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        buttons[(cur <= 0 ? buttons.length : cur) - 1].focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        buttons[0].focus();
      } else if (e.key === "End") {
        e.preventDefault();
        buttons[buttons.length - 1].focus();
      } else if (e.key === "ArrowRight" && cur >= 0) {
        const activeBtn = buttons[cur];
        if (activeBtn.getAttribute("aria-haspopup") === "menu") {
          e.preventDefault();
          e.stopPropagation();
          activeBtn.click();
        }
      } else if (e.key === "ArrowLeft" && submenu) {
        e.preventDefault();
        e.stopPropagation();
        if (onCloseSub) onCloseSub();
        else onDone();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sub, submenu, onDone, onCloseSub]);

  const openSub = (idx: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setSub({ idx, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } });
  };

  const menuEl = (
    <div
      ref={menuRef}
      className={`mb-menu ${submenu ? "mb-menu-sub" : ""}`}
      data-mb-menu=""
      role="menu"
      style={{ left: pos.left, top: pos.top, maxWidth: "calc(100vw - 12px)" }}
      onScroll={() => setSub(null)}
    >
      {items.map((it, i) =>
        it.kind === "sep" ? (
          <div key={i} className="mb-sep" role="separator" />
        ) : it.kind === "sub" ? (
          <div
            key={i}
            className="mb-subwrap"
            onMouseEnter={(e) => openSub(i, e.currentTarget)}
          >
            <button
              className={`mb-item ${sub?.idx === i ? "is-sub-open" : ""}`}
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.idx === i}
              onMouseDown={keepFocus}
              onClick={(e) => openSub(i, e.currentTarget.parentElement ?? e.currentTarget)}
            >
              <span className="mb-check" />
              <span className="mb-label">{it.label}</span>
              <ChevronRight size={12} aria-hidden />
            </button>
            {sub?.idx === i && (
              <Items items={it.sub ?? []} anchor={sub.rect} submenu onDone={onDone} onCloseSub={() => setSub(null)} />
            )}
          </div>
        ) : (
          <button
            key={i}
            className="mb-item"
            role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
            aria-checked={it.checked}
            disabled={it.enabled === false}
            onMouseEnter={() => setSub(null)}
            onMouseDown={keepFocus}
            onClick={() => {
              onDone();
              if (it.id) runMenuCommand(it.id);
            }}
          >
            <span className="mb-check">{it.checked && <Check size={12} />}</span>
            <span className="mb-label">{it.label}</span>
            {it.keys && <span className="mb-keys">{prettyKeys(it.keys)}</span>}
          </button>
        )
      )}
    </div>
  );

  return typeof document !== "undefined" && document.body ? createPortal(menuEl, document.body) : menuEl;
}

export function MenuBar() {
  const [open, setOpen] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const openMenu = (i: number) => {
    const el = btnRefs.current[i];
    if (!el) return;
    const r = el.getBoundingClientRect();
    setAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    setOpen(i);
  };

  useEffect(() => {
    if (open === null) return;
    const close = (e: MouseEvent) => {
      if (!bar.current?.contains(e.target as Node) && !isInsideMenuPortal(e.target)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      else if (e.key === "ArrowRight") openMenu((open + 1) % MENUS.length);
      else if (e.key === "ArrowLeft") openMenu((open + MENUS.length - 1) % MENUS.length);
    };
    const blur = () => setOpen(null);
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", blur);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", blur);
    };
  }, [open]);
  if (isMac) return null;
  return (
    <div className="menubar" ref={bar} role="menubar" aria-label={tl("Menu aplikasi")}>
      {MENUS.map((m, i) => (
        <div key={m.label} className="mb-top">
          <button
            ref={(el) => {
              btnRefs.current[i] = el;
            }}
            className={`mb-top-btn ${open === i ? "is-open" : ""}`}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === i}
            onMouseDown={keepFocus}
            onClick={() => (open === i ? setOpen(null) : openMenu(i))}
            onMouseEnter={() => open !== null && openMenu(i)}
          >
            {m.label}
          </button>
          {open === i && anchor && <Items items={resolveItems(m.items())} anchor={anchor} onDone={() => setOpen(null)} />}
        </div>
      ))}
    </div>
  );
}

/**
 * Menu aplikasi dalam satu tombol (☰) untuk Windows/Linux: dipakai desain yang titlebar-nya terlalu
 * sempit untuk deretan menu penuh (Aurora, Zen, Control) dan Studio di jendela sempit. Isi sama dengan MenuBar.
 */
export function MenuHamburger({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !isInsideMenuPortal(e.target)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const blur = () => setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", blur);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", blur);
    };
  }, [open]);
  if (isMac) return null;
  const items: ResolvedItem[] = open ? MENUS.map((m) => ({ kind: "sub" as const, label: m.label, sub: resolveItems(m.items()) })) : [];
  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btn.current?.getBoundingClientRect();
    if (r) setAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom - 2 });
    setOpen(true);
  };
  return (
    <div className={`mb-burger ${className}`} ref={box}>
      <button
        ref={btn}
        className={`mb-burger-btn ${open ? "is-open" : ""}`}
        aria-label={tl("Menu aplikasi")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={tl("Menu aplikasi")}
        onMouseDown={keepFocus}
        onClick={toggle}
      >
        <Menu size={16} aria-hidden />
      </button>
      {open && anchor && <Items items={items} anchor={anchor} onDone={() => setOpen(false)} />}
    </div>
  );
}
