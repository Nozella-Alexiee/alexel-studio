// Memantau folder project (@parcel/watcher, native FSEvents) dan mengirim `fs-changed` yang di-debounce.

import path from "node:path";
import type { AsyncSubscription } from "@parcel/watcher";
import { updateCodebaseFiles } from "./codebaseIndex";
import type { Ctx } from "./util";

const NOISY = ["/node_modules/", "/target/", "/.git/objects/", "/.git/logs/", "/dist/", "/dist-electron/", "/.next/", "/__pycache__/", "/.turbo/"];

/** [abaikan?, perubahan git?] */
export function classify(p: string): [boolean, boolean] {
  const s = p.split(path.sep).join("/");
  if (s.includes(".alexel-tmp-") || s.endsWith(".DS_Store")) return [true, false];
  if (s.includes("/.git/")) {
    const name = s.slice(s.lastIndexOf("/") + 1);
    return [true, name === "HEAD" || name === "index" || s.includes("/.git/refs/") || name === "MERGE_HEAD"];
  }
  return [NOISY.some((n) => s.includes(n)), false];
}

interface WatcherSlot {
  subs: AsyncSubscription[];
  token: number;
}

const slots = new Map<number, WatcherSlot>();

function slotOf(winId: number): WatcherSlot {
  let s = slots.get(winId);
  if (!s) slots.set(winId, (s = { subs: [], token: 0 }));
  return s;
}

/** Pantau folder project per jendela (plus folder workspace tambahan); semua perubahan dilaporkan atas nama `root`. */
export async function watchProject(ctx: Ctx, root: string, debounceMs: number, extra: string[] = []) {
  const winId = ctx.windowId ?? 0;
  const slot = slotOf(winId);
  const my = ++slot.token;
  await release(slot);
  if (!root) {
    if (slots.get(winId) === slot && slot.token === my && slot.subs.length === 0) slots.delete(winId);
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const watcher = require("@parcel/watcher") as typeof import("@parcel/watcher");
  const paths = new Set<string>();
  let git = false;
  let timer: NodeJS.Timeout | null = null;
  const wait = Math.min(5000, Math.max(100, debounceMs));
  const flush = () => {
    timer = null;
    if (my !== slot.token) return;
    const changed = [...paths].slice(0, 500);
    if (changed.length) void updateCodebaseFiles(root, changed).catch(() => {});
    ctx.emit("fs-changed", { root, paths: changed, git });
    paths.clear();
    git = false;
  };
  const mine: AsyncSubscription[] = [];
  for (const dir of [root, ...extra.filter((d) => d && d !== root)]) {
    try {
      const s = await watcher.subscribe(
        dir,
        (err, events) => {
          if (err || my !== slot.token) return;
          for (const e of events) {
            const [ign, isGit] = classify(e.path);
            git ||= isGit;
            if (!ign) paths.add(e.path);
          }
          if ((paths.size || git) && !timer) timer = setTimeout(flush, wait);
        },
        { ignore: ["**/node_modules/**", "**/target/**", "**/.git/objects/**", "**/dist/**", "**/.next/**"] }
      );
      mine.push(s);
    } catch (e) {
      // Folder tambahan yang hilang/tidak bisa dipantau tidak boleh menggagalkan folder utama.
      if (dir === root) throw e;
    }
  }
  if (my !== slot.token) await Promise.all(mine.map((s) => s.unsubscribe().catch(() => {})));
  else slot.subs = mine;
}

/** Berhenti memantau untuk satu jendela. Menaikkan token supaya watchProject yang masih berjalan tidak memasang langganan lagi. */
export async function unwatch(target?: Ctx | number) {
  const winId = typeof target === "number" ? target : (target?.windowId ?? 0);
  const slot = slots.get(winId);
  if (!slot) return;
  const my = ++slot.token;
  await release(slot);
  if (slots.get(winId) === slot && slot.token === my && slot.subs.length === 0) {
    slots.delete(winId);
  }
}

/** Berhenti memantau semua jendela. */
export async function unwatchAll() {
  await Promise.all([...slots.keys()].map((id) => unwatch(id)));
  slots.clear();
}

async function release(slot: WatcherSlot) {
  const s = slot.subs;
  slot.subs = [];
  await Promise.all(s.map((x) => x.unsubscribe().catch(() => {})));
}
