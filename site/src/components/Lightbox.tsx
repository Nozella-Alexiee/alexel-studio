import { useApp } from "../lib/appContext";

export function Lightbox() {
  const { lightbox, closeLightbox } = useApp();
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
        <img className="lb-img" src={lightbox.src} alt={lightbox.caption} />
        <p className="lb-cap">{lightbox.caption}</p>
      </div>
    </div>
  );
}
