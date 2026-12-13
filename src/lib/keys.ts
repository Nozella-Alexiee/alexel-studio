// Notasi shortcut lintas OS. Perintah ditulis "Mod+Shift+P"; Mod = ⌘ di macOS, Ctrl di Windows/Linux.

import { isMac, isWindows } from "./ipc";
import { tl } from "../i18n";

const KEY_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  return: "Enter",
  enter: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  space: "Space",
};

/** Notasi COMMANDS → notasi platform kanonik (Ctrl+Mod+Alt+Shift+<KEY>); di Windows/Linux "Mod" jadi Ctrl, "Ctrl+Mod" jadi Ctrl+Alt. */
export function normalizeKeys(keys: string, mac = isMac): string {
  if (!keys) return "";
  const rawParts = keys.split("+").map((p) => p.trim()).filter(Boolean);
  let hasCtrl = false;
  let hasMod = false;
  let hasAlt = false;
  let hasShift = false;
  const rest: string[] = [];

  for (const part of rawParts) {
    const low = part.toLowerCase();
    if (low === "ctrl" || low === "control") hasCtrl = true;
    else if (low === "mod" || low === "cmd" || low === "meta" || low === "super") hasMod = true;
    else if (low === "alt" || low === "option" || low === "opt") hasAlt = true;
    else if (low === "shift") hasShift = true;
    else if (KEY_ALIASES[low]) rest.push(KEY_ALIASES[low]);
    else if (/^f\d{1,2}$/i.test(part)) rest.push(part.toUpperCase());
    else if (part.length === 1 && /[a-z]/i.test(part)) rest.push(part.toUpperCase());
    else rest.push(part);
  }

  const mods: string[] = [];
  if (mac) {
    if (hasCtrl) mods.push("Ctrl");
    if (hasMod) mods.push("Mod");
    if (hasAlt) mods.push("Alt");
    if (hasShift) mods.push("Shift");
  } else {
    if (hasCtrl || hasMod) mods.push("Ctrl");
    if (hasAlt || (hasCtrl && hasMod)) mods.push("Alt");
    if (hasShift) mods.push("Shift");
  }
  return [...mods, ...rest].join("+");
}

const MAC_SYMBOLS: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", Ctrl: "⌃", Tab: "⇥", Enter: "↵", Backspace: "⌫", Escape: "⎋", Up: "↑", Down: "↓", Left: "←", Right: "→" };
const PC_NAMES: Record<string, string> = { Escape: "Esc", Backspace: "Backspace", Up: "↑", Down: "↓", Left: "←", Right: "→" };

/** Teks shortcut untuk ditampilkan: mac "⌘⇧P", Windows/Linux "Ctrl+Shift+P". Aman dipanggil dua kali. */
export function prettyKeys(keys?: string, mac = isMac): string {
  if (!keys) return "";
  if (!mac) return normalizeKeys(keys, false).split("+").map((k) => PC_NAMES[k] ?? k).join("+");
  return normalizeKeys(keys, true)
    .split("+")
    .map((k) => MAC_SYMBOLS[k] ?? k)
    .join("");
}

/** Tombol pengubah utama: ⌘ di macOS, Ctrl di tempat lain. */
export const modKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);

/** Nama pengelola berkas bawaan OS. */
export const fileManagerName = () => (isMac ? "Finder" : isWindows ? "File Explorer" : tl("pengelola berkas"));

/** Nama shell bawaan terminal di OS ini (lihat electron/pty.ts). */
export const shellName = () => (isMac ? "zsh" : isWindows ? "PowerShell" : "bash");
