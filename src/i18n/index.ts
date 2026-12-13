// Bahasa antarmuka: Indonesia (teks sumber di kode) atau Inggris (src/i18n/en.ts).
// Kamus bahasa Inggris dimuat dinamis hanya ketika `lang === "en"` agar bundle awal tetap ramping.

export type Lang = "id" | "en";
const KEY = "as.lang";

function detect(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "id" || v === "en") return v;
    // Pengguna lama (antarmuka Indonesia) dimigrasikan oleh persist.ts lewat settings.json (language: "id");
    // di sini "auto" murni mengikuti bahasa sistem (kunci cache desain ada di setiap instalasi, jadi bukan penanda).
  } catch {
    /* localStorage tidak tersedia */
  }
  return typeof navigator !== "undefined" && /^id\b/i.test(navigator.language) ? "id" : "en";
}

export const lang: Lang = detect();

let enDict: Record<string, string> = {};
let enLoaded = lang !== "en";
let enPromise: Promise<void> | null = null;
const i18nListeners = new Set<() => void>();

/** Muat kamus bahasa Inggris secara dinamis (no-op untuk `lang === "id"`). */
export function ensureI18n(): Promise<void> {
  if (enLoaded || lang !== "en") return Promise.resolve();
  if (!enPromise) {
    enPromise = import("./en")
      .then((m) => {
        enDict = m.EN;
        enLoaded = true;
        i18nListeners.forEach((fn) => fn());
      })
      .catch(() => {
        enLoaded = true;
      });
  }
  return enPromise;
}

/** Dengarkan saat kamus i18n dinamis selesai dimuat. */
export function subscribeI18n(fn: () => void): () => void {
  i18nListeners.add(fn);
  return () => {
    i18nListeners.delete(fn);
  };
}

if (lang === "en") void ensureI18n();

/** Preferensi tersimpan: "auto" = ikuti sistem. */
export function langPref(): "auto" | Lang {
  try {
    const v = localStorage.getItem(KEY);
    return v === "id" || v === "en" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** Terjemahkan teks sumber (Indonesia). `{nama}` di teks diganti dari `vars`. */
export function tl(s: string, vars?: Record<string, string | number>): string {
  let out = lang === "en" ? (enDict[s] ?? s) : s;
  // Bentuk tunggal|jamak (bahasa Inggris), dipilih dari {n}: "{n} file|{n} files".
  if (vars && "n" in vars && out.includes("{n}") && /^[^|]*\{n\}[^|]*\|[^|]*\{n\}[^|]*$/.test(out)) out = out.split("|")[Number(vars.n) === 1 ? 0 : 1];
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
  return out;
}

/** Ganti bahasa lalu muat ulang jendela. */
export function setLanguage(pref: "auto" | Lang) {
  try {
    if (pref === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* localStorage tidak tersedia */
  }
  location.reload();
}
