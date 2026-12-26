import { useEffect, useRef } from "react";
import { useApp } from "../lib/appContext";

export function Lightbox() {
  const { lightbox, closeLightbox } = useApp();
  const closeRef = useRef<HTMLButtonElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!lightbox) return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === "Tab") {
        e.preventDefault();
        closeRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prevFocusRef.current?.focus?.();
      prevFocusRef.current = null;
    };
  }, [lightbox, closeLightbox]);

  if (!lightbox) return null;

  return (
    <div
      className="ov mid"
      role="dialog"
      aria-modal="true"
      aria-label="Screenshot preview"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeLightbox();
      }}
    >
      <div className="lb-wrap">
        <button
          ref={closeRef}
          type="button"
          className="lb-close"
          onClick={closeLightbox}
          aria-label="Close preview"
        >
          &times;
        </button>
        <img className="lb-img" src={lightbox.src} alt={lightbox.caption} />
        <p className="lb-cap">{lightbox.caption}</p>
      </div>
    </div>
  );
}
