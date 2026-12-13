// Markdown dari sumber luar (README ekstensi) → HTML aman: disanitasi DOMPurify, tanpa gambar
// dari host selain Open VSX (CSP juga menolaknya), tautan dibuka di browser.

import DOMPurify from "dompurify";
import { marked } from "marked";

let instance: ReturnType<typeof DOMPurify> | null = null;
let activeImageBase: string | undefined;

export function sanitizeRemoteNode(node: Element, imageBase?: string): void {
  if (node.tagName === "A") {
    node.setAttribute("rel", "noopener noreferrer");
    return;
  }
  if (node.tagName === "IMG") {
    let src = node.getAttribute("src") ?? "";
    const alt = node.getAttribute("alt");
    if (imageBase && src && !/^[a-z][\w+.-]*:/i.test(src) && !src.startsWith("//")) {
      try {
        src = new URL(src.replace(/^\.?\//, ""), imageBase).href;
      } catch {
        src = "";
      }
    }
    if (!/^(https:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);)/i.test(src)) {
      if (alt) {
        const em = node.ownerDocument.createElement("em");
        em.textContent = alt;
        node.replaceWith(em);
      } else {
        node.remove();
      }
      return;
    }
    node.setAttribute("src", src);
    node.setAttribute("loading", "lazy");
    node.setAttribute("referrerpolicy", "no-referrer");
  }
}

/** DOMPurify dibuat saat pertama dipakai (modul ini ikut diimpor di lingkungan tanpa `window`, mis. uji). */
const purifier = () => {
  if (!instance) {
    instance = DOMPurify(window);
    instance.addHook("afterSanitizeAttributes", (node) => sanitizeRemoteNode(node, activeImageBase));
  }
  return instance;
};

/**
 * Markdown dari luar (README ekstensi, hover/dokumentasi ekstensi) → HTML bersih. Gambar https
 * ditampilkan seperti di VS Code (lazy, tanpa referrer); path relatif diarahkan ke `imageBase` (mis.
 * berkas paket di Open VSX). Gambar http/skema lain diganti teks alt-nya.
 */
export function renderRemoteMarkdown(text: string, imageBase?: string): string {
  const raw = marked.parse(text, { async: false, gfm: true, breaks: false }) as string;
  activeImageBase = imageBase;
  try {
    return purifier().sanitize(raw, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "button", "iframe"], FORBID_ATTR: ["style"] });
  } finally {
    activeImageBase = undefined;
  }
}
