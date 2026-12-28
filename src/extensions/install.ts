// Pasang / perbarui / hapus ekstensi (registry & .vsix langsung) serta kelola konfigurasi multi-registry.

import * as A from "../app/actions";
import { call, errMsg } from "../lib/ipc";
import { confirmDialog, getState, toast } from "../state/store";
import { serverStatus } from "../editor/lsp";
import { installServer } from "./servers";
import { tl } from "../i18n";
import { scheduleRestart, stopHost } from "../exthost/client";
import type { Compat, ExtRegistryConfig } from "./market";
import { loadExtensions, warnIfUnverified, type InstalledExt } from "./registry";

export type VsixSource =
  | { kind: "file"; path: string }
  | { kind: "url"; url: string; expectedSha256?: string };

export interface VsixInspectPreview {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  version: string;
  publisher: string;
  description: string;
  sha256Computed: string;
  checksumStatus: "verified" | "mismatch" | "unavailable";
  compat: Compat;
  extensionDependencies: string[];
  extensionPack: string[];
  hasCode: boolean;
  sourceKind: "vsix-file" | "vsix-url";
  sourceUrl?: string;
  sizeBytes: number;
}

export interface ExtensionGraphNode {
  id: string;
  namespace: string;
  name: string;
  reason: "dependency" | "pack";
  requiredBy: string;
  installed: boolean;
  available: boolean;
  registryId?: string;
  hasCode?: boolean;
  version?: string;
  displayName?: string;
}

export interface ExtensionGraphResult {
  missing: ExtensionGraphNode[];
  installed: string[];
  skippedBuiltins: string[];
  cycles: string[];
}

const sameExtId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

let installQueue: Promise<unknown> = Promise.resolve();

function enqueueInstall<T>(fn: () => Promise<T>): Promise<T> {
  const next = installQueue.then(fn, fn);
  installQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function finishInstalledExt(m: InstalledExt, quiet?: boolean): Promise<InstalledExt> {
  warnIfUnverified(m);
  await loadExtensions();
  toast(tl("{name} terpasang", { name: m.displayName }), "success");
  // Ekstensi yang punya server bahasa terkurasi: tawarkan server-nya (konfirmasi eksplisit).
  const srv = (await serverStatus()).find((s) => s.managed && !s.available && s.extensionIds?.some((e) => sameExtId(e, m.id)));
  if (srv && !quiet) await installServer(srv);
  if (m.hasCode && !getState().settings.trustedExts.some((x) => sameExtId(x, m.id))) await trustExtension(m);
  if (quiet) return m;
  if (m.themes[0] && (await confirmDialog(tl("Pakai tema {name}?", { name: m.themes[0].label }), tl("Warnanya diterapkan di atas desain yang sedang dipakai. Tata letak tetap."), tl("Pakai")))) {
    A.updateSettings({ extTheme: { ext: m.id, path: m.themes[0].path, label: m.themes[0].label, uiTheme: m.themes[0].uiTheme } });
  }
  if (m.iconThemes[0] && (await confirmDialog(tl("Pakai tema ikon {name}?", { name: m.iconThemes[0].label }), tl("Ikon berkas & folder di Explorer, tab, dan pencarian ikut berganti."), tl("Pakai")))) {
    A.updateSettings({ iconTheme: { ext: m.id, path: m.iconThemes[0].path, label: m.iconThemes[0].label } });
  }
  return m;
}

/** Pasang ekstensi dari registry; `quiet` (pembaruan) tidak menawarkan tema lagi. Mengembalikan manifest atau null bila gagal. */
export function installExtension(
  namespace: string,
  name: string,
  opts: { version?: string; quiet?: boolean; registryId?: string | null; installDependencies?: boolean } = {}
): Promise<InstalledExt | null> {
  return enqueueInstall(() => installExtensionInner(namespace, name, opts));
}

async function installExtensionInner(
  namespace: string,
  name: string,
  opts: { version?: string; quiet?: boolean; registryId?: string | null; installDependencies?: boolean } = {}
): Promise<InstalledExt | null> {
  try {
    await stopHost();
    const m = await call<InstalledExt>("ext_install", {
      namespace,
      name,
      version: opts.version ?? null,
      ...(opts.registryId ? { registryId: opts.registryId } : {}),
      ...(opts.installDependencies ? { installDependencies: true } : {}),
    });
    return await finishInstalledExt(m, opts.quiet);
  } catch (e) {
    toast(tl(errMsg(e)), "error");
    return null;
  } finally {
    scheduleRestart();
  }
}

/** Pratinjau berkas `.vsix` lokal atau URL HTTPS sebelum memasang (SHA-256, kompatibilitas, dependensi). */
export const inspectVsix = (source: VsixSource) => call<VsixInspectPreview>("ext_inspect_vsix", { source });

/** Pasang ekstensi langsung dari berkas `.vsix` lokal atau URL HTTPS eksplisit. */
export function installFromVsix(
  source: VsixSource,
  opts: { confirmUnverified?: boolean; expectedSha256?: string; installDependencies?: boolean; registryId?: string | null; quiet?: boolean } = {}
): Promise<InstalledExt | null> {
  return enqueueInstall(async () => {
    try {
      await stopHost();
      const m = await call<InstalledExt>("ext_install_vsix", {
        source,
        opts: {
          confirmUnverified: opts.confirmUnverified,
          expectedSha256: opts.expectedSha256,
          installDependencies: opts.installDependencies,
          registryId: opts.registryId ?? null,
        },
      });
      return await finishInstalledExt(m, opts.quiet);
    } catch (e) {
      toast(tl(errMsg(e)), "error");
      return null;
    } finally {
      scheduleRestart();
    }
  });
}

/** Daftar konfigurasi registry ekstensi (Open VSX publik + self-hosted). */
export const listRegistries = () => call<ExtRegistryConfig[]>("ext_registries_list");

/** Simpan konfigurasi multi-registry ekstensi (memvalidasi HTTPS & pemblokiran Microsoft Marketplace). */
export const saveRegistries = (registries: ExtRegistryConfig[]) => call<ExtRegistryConfig[]>("ext_registries_save", { registries });

/** Selesaikan graf `extensionDependencies` & `extensionPack` tanpa memasang otomatis. */
export const resolveExtensionDeps = (
  pkg: { publisher?: string; name?: string; extensionDependencies?: string[]; extensionPack?: string[] },
  registryId?: string | null
) => call<ExtensionGraphResult>("ext_resolve_graph", { pkg, registryId: registryId ?? null });

/** Izinkan kode ekstensi berjalan di extension host (konfirmasi eksplisit, per ekstensi). */
export async function trustExtension(ext: Pick<InstalledExt, "id" | "displayName" | "publisher">): Promise<boolean> {
  const ok = await confirmDialog(
    tl("Jalankan kode {name}?", { name: ext.displayName }),
    tl("Ekstensi ini berisi kode JavaScript dari penerbit \"{publisher}\". Kode itu berjalan di komputermu dengan izin yang sama seperti Alexel Studio: bisa membaca dan menulis berkas serta memakai jaringan. Hanya percayai penerbit yang kamu kenal. Tanpa izin, hanya tema, snippet, dan grammar-nya yang dipakai.", { publisher: ext.publisher ?? "?" }),
    tl("Percayai & jalankan"),
    false,
  );
  if (!ok) return false;
  const s = getState().settings;
  if (!s.trustedExts.some((x) => sameExtId(x, ext.id))) {
    A.updateSettings({ trustedExts: [...s.trustedExts, ext.id] });
    await A.whenSettingsSynced();
  }
  return true;
}

export function revokeTrust(id: string) {
  const s = getState().settings;
  A.updateSettings({ trustedExts: s.trustedExts.filter((x) => !sameExtId(x, id)) });
}

export async function removeExtension(ext: InstalledExt): Promise<boolean> {
  if (!(await confirmDialog(tl("Hapus {name}?", { name: ext.displayName }), tl("Tema, tema ikon, snippet, dan grammar dari ekstensi ini tidak dipakai lagi."), tl("Hapus"), true))) return false;
  await stopHost();
  try {
    await call("ext_remove", { id: ext.id });
  } catch (e) {
    toast(errMsg(e), "error");
    scheduleRestart();
    return false;
  }
  const cur = getState().settings;
  const patch: Partial<typeof cur> = {};
  if (cur.extTheme?.ext && sameExtId(cur.extTheme.ext, ext.id)) patch.extTheme = null;
  if (cur.iconTheme?.ext && sameExtId(cur.iconTheme.ext, ext.id)) patch.iconTheme = null;
  if (cur.disabledExts.some((x) => sameExtId(x, ext.id))) patch.disabledExts = cur.disabledExts.filter((x) => !sameExtId(x, ext.id));
  if (cur.trustedExts.some((x) => sameExtId(x, ext.id))) patch.trustedExts = cur.trustedExts.filter((x) => !sameExtId(x, ext.id));
  if (cur.extCapabilities && Object.keys(cur.extCapabilities).some((k) => sameExtId(k, ext.id))) {
    patch.extCapabilities = Object.fromEntries(Object.entries(cur.extCapabilities).filter(([k]) => !sameExtId(k, ext.id)));
  }
  if (Object.keys(patch).length > 0) A.updateSettings(patch);
  await loadExtensions();
  scheduleRestart();
  return true;
}

export function setExtensionEnabled(id: string, enabled: boolean) {
  const cur = getState().settings.disabledExts;
  const next = enabled ? cur.filter((x) => x !== id) : cur.includes(id) ? cur : [...cur, id];
  A.updateSettings({ disabledExts: next });
}
