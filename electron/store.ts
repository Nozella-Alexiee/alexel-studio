// Penyimpanan JSON kecil (pengaturan, sesi, project terakhir) di folder userData,
// plus migrasi sekali jalan dari nama lama (Nozel Code), versi Tauri, dan migrasi settings v4 -> v5.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeAtomic } from "./fsOps";
import type { Ctx } from "./util";

export const validKey = (k: string) => /^[a-z0-9_-]{1,64}$/.test(k);
const ALLOWED_STORE_KEYS = new Set(["settings", "session", "recents", "profiles"]);

export function storeLoad(ctx: Ctx, key: string): string | null {
  if (!validKey(key) || !ALLOWED_STORE_KEYS.has(key)) throw new Error("Kunci tidak valid.");
  try {
    return fs.readFileSync(path.join(ctx.userData, `${key}.json`), "utf8");
  } catch {
    return null;
  }
}

export async function storeSave(ctx: Ctx, key: string, json: string) {
  if (!validKey(key) || !ALLOWED_STORE_KEYS.has(key)) throw new Error("Kunci tidak valid.");
  JSON.parse(json);
  await writeAtomic(path.join(ctx.userData, `${key}.json`), json);
}

/**
 * Migrate v4 -> v5 `settings.json` idempotently:
 * preserves every existing user setting untouched while initializing default
 * `extAutoCheckUpdates: false` if unset (zero-background local-first default).
 */
export function migrateSettingsV4ToV5(ctx: Ctx): boolean {
  if (!ctx.userData) return false;
  const target = path.join(ctx.userData, "settings.json");
  if (!fs.existsSync(target)) return false;
  try {
    const raw = fs.readFileSync(target, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.extAutoCheckUpdates === "boolean") return false;
    const next = { ...obj, extAutoCheckUpdates: false };
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    return true;
  } catch {
    return false;
  }
}

const CARRY_FILES = ["settings.json", "session.json", "recents.json"];
const CARRY_DIRS = ["history", "extensions"];

/** Salin data pengguna dari folder lama ke userData sekarang, sekali saja (ditandai `marker`). */
function carryOver(ctx: Ctx, old: string, marker: string) {
  const mark = path.join(ctx.userData, marker);
  if (path.resolve(old) === path.resolve(ctx.userData) || !fs.existsSync(old) || fs.existsSync(mark)) return;
  try {
    fs.mkdirSync(ctx.userData, { recursive: true });
    for (const f of CARRY_FILES) {
      const src = path.join(old, f);
      const dst = path.join(ctx.userData, f);
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.copyFileSync(src, dst);
    }
    for (const d of CARRY_DIRS) {
      const src = path.join(old, d);
      const dst = path.join(ctx.userData, d);
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.cpSync(src, dst, { recursive: true });
    }
    fs.writeFileSync(mark, new Date().toISOString());
  } catch {
    /* migrasi opsional */
  }
}

/**
 * Bawa pengaturan, sesi, riwayat, dan ekstensi dari nama lama aplikasi ("Nozel Code"),
 * lalu dari versi Tauri lama bila masih ada, dan terapkan migrasi settings v4 -> v5.
 */
export function migrateOldData(ctx: Ctx, appData: string) {
  // Pro edition inherits themes, recents, and extensions once from stable Alexel Studio without modifying it.
  for (const old of ["Alexel Studio", "alexel-studio", "Nozel Code", "nozel-code"]) carryOver(ctx, path.join(appData, old), `.migrated-from-${old.replace(/\W+/g, "-").toLowerCase()}`);
  if (process.platform === "darwin") carryOver(ctx, path.join(os.homedir(), "Library/Application Support/com.nozel.code"), ".migrated-from-tauri");
  migrateSettingsV4ToV5(ctx);
}
