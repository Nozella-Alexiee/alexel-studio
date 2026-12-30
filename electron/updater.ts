// Pembaruan dalam aplikasi, tanpa layanan pihak ketiga: berkas diunduh dari rilis GitHub repositori
// ini, dicocokkan dengan SHA-512 di feed `latest*.yml` (satu rilis yang sama), lalu dipasang saat
// aplikasi keluar. Windows: pemasang NSIS senyap; macOS: ganti .app dari zip; Linux: ganti AppImage.
// Tidak ada tanda tangan kode di build ini, jadi keutuhan = checksum dari rilis resmi repositori.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { app, shell } from "electron";
import { feedName, parseFeed, pickInstaller, safeName, updatePubKey, updaterSecurityStatus, verifyFeedSignature, type UpdateKind } from "./updateFeed";
import { newerThan, releaseChannel, repoSlug, stripChannelTag } from "./update";
import type { Ctx } from "./util";

const HASH_CHUNK = 256 * 1024;

function hashFileSync(filePath: string, algo: "sha256" | "sha512", encoding: "hex" | "base64"): string {
  const h = createHash(algo);
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(HASH_CHUNK);
  try {
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest(encoding);
}

async function hashFileAsync(filePath: string, algo: "sha256" | "sha512", encoding: "hex" | "base64"): Promise<string> {
  const h = createHash(algo);
  const fh = await fsp.open(filePath, "r");
  const buf = Buffer.allocUnsafe(HASH_CHUNK);
  try {
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      h.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return h.digest(encoding);
}

const cmpCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Compute deterministic SHA-256 manifest digest of an extracted `.app` bundle without following symlinks. */
export async function hashBundleAsync(rootDir: string): Promise<string> {
  const rootStat = await fsp.lstat(rootDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Bundel .app bukan direktori biasa.");
  const manifest = createHash("sha256");
  const walk = async (dir: string, relBase: string) => {
    const names = (await fsp.readdir(dir)).sort(cmpCodePoint);
    for (const name of names) {
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = await fsp.lstat(full);
      if (st.isSymbolicLink()) {
        const target = await fsp.readlink(full);
        manifest.update(`L\0${rel}\0${target}\n`);
      } else if (st.isDirectory()) {
        manifest.update(`D\0${rel}\n`);
        await walk(full, rel);
      } else if (st.isFile()) {
        const digest = await hashFileAsync(full, "sha256", "hex");
        manifest.update(`F\0${rel}\0${st.size}\0${st.mode & 0o777}\0${digest}\n`);
      } else {
        throw new Error(`Entri bundel tidak didukung: ${rel}`);
      }
    }
  };
  await walk(rootDir, "");
  return manifest.digest("hex");
}

/** Synchronous twin of `hashBundleAsync` used in Electron's synchronous `quit` hook. */
export function hashBundleSync(rootDir: string): string {
  const rootStat = fs.lstatSync(rootDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Bundel .app bukan direktori biasa.");
  const manifest = createHash("sha256");
  const walk = (dir: string, relBase: string) => {
    const names = fs.readdirSync(dir).sort(cmpCodePoint);
    for (const name of names) {
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        manifest.update(`L\0${rel}\0${target}\n`);
      } else if (st.isDirectory()) {
        manifest.update(`D\0${rel}\n`);
        walk(full, rel);
      } else if (st.isFile()) {
        const digest = hashFileSync(full, "sha256", "hex");
        manifest.update(`F\0${rel}\0${st.size}\0${st.mode & 0o777}\0${digest}\n`);
      } else {
        throw new Error(`Entri bundel tidak didukung: ${rel}`);
      }
    }
  };
  walk(rootDir, "");
  return manifest.digest("hex");
}

/**
 * Skrip yang menunggu aplikasi keluar lalu mengganti bundel .app: `sh skrip <pid> <baru.app> <lama.app> [stageDir]`.
 * Bila penggantian gagal di tengah jalan, bundel lama dikembalikan; aplikasi dibuka lagi apa pun hasilnya.
 */
export const macSwapScript = () =>
  [
    "#!/bin/sh",
    'while kill -0 "$1" 2>/dev/null; do sleep 0.3; done',
    'NEW="$2"; OLD="$3"; STAGE="$4"; BAK="$OLD.old-$$"',
    'if mv "$OLD" "$BAK"; then',
    '  if ditto "$NEW" "$OLD"; then rm -rf "$BAK"; else rm -rf "$OLD"; mv "$BAK" "$OLD"; fi',
    "fi",
    // Berkas yang diunduh aplikasi sendiri tak punya karantina, tapi bersihkan bila ada.
    'xattr -dr com.apple.quarantine "$OLD" 2>/dev/null',
    'open "$OLD"',
    'rm -f "$0"',
    'case "$STAGE" in */alexel-update-*) rm -rf "$STAGE" ;; esac',
  ].join("\n");

export interface UpdateOffer {
  /** Versi baru, atau null bila sudah terbaru. */
  version: string | null;
  kind: UpdateKind | null;
  /** Alasan tidak bisa otomatis (deb/rpm, dev build…); pemakai diarahkan ke halaman rilis. */
  manualReason: string | null;
  url: string | null;
}

interface Prepared {
  version: string;
  kind: UpdateKind;
  stageDir: string;
  file: string;
  sha512: string;
  size: number;
  appPath?: string;
  bundleHash?: string;
}
let prepared: Prepared | null = null;
let scheduled: Prepared | null = null;

/** Remove leftover `userData/updates/alexel-update-*` staging directories (post-apply NSIS or aborted updates). */
export function cleanupStaleUpdates(userData?: string): void {
  try {
    const base = userData || app.getPath("userData");
    if (!base) return;
    const updatesDir = path.join(base, "updates");
    if (!fs.existsSync(updatesDir)) return;
    const keep = new Set(
      [prepared?.stageDir, scheduled?.stageDir].filter((d): d is string => !!d).map((d) => path.resolve(d))
    );
    for (const ent of fs.readdirSync(updatesDir, { withFileTypes: true })) {
      if (!ent.name.startsWith("alexel-update-")) continue;
      const full = path.resolve(updatesDir, ent.name);
      if (keep.has(full)) continue;
      try {
        fs.rmSync(full, { recursive: true, force: true });
      } catch {
        /* ignore locked installer dirs */
      }
    }
  } catch {
    /* ignore in mock/minimal test environments */
  }
}

const UA = { "User-Agent": "Alexel-Studio", Accept: "application/vnd.github+json" };

async function latestRelease(repo: string): Promise<{ tag: string; rawTag: string; url: string; assets: { name: string; url: string }[] } | null> {
  const channel = releaseChannel();
  if (channel === "pro") {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, { headers: UA, signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub menjawab ${r.status}.`);
    const list = (await r.json()) as { tag_name: string; html_url: string; draft?: boolean; assets?: { name: string; browser_download_url: string }[] }[];
    const match = Array.isArray(list) ? list.find((item) => !item.draft && item.tag_name && stripChannelTag(item.tag_name, "pro") !== null) : undefined;
    if (!match) return null;
    const stripped = stripChannelTag(match.tag_name, "pro")!;
    return { tag: stripped, rawTag: match.tag_name, url: match.html_url, assets: (match.assets ?? []).map((a) => ({ name: a.name, url: a.browser_download_url })) };
  }
  const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: UA, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub menjawab ${r.status}.`);
  const j = (await r.json()) as { tag_name: string; html_url: string; assets: { name: string; browser_download_url: string }[] };
  const stripped = stripChannelTag(j.tag_name, "stable");
  if (!stripped) return null;
  return { tag: stripped, rawTag: j.tag_name, url: j.html_url, assets: (j.assets ?? []).map((a) => ({ name: a.name, url: a.browser_download_url })) };
}

export { updaterSecurityStatus };

/** Unduh feed latest*.yml: wajib HTTP 200 (halaman galat 404/HTML jangan dianggap feed kosong). */
async function fetchFeed(url: string, sigUrl?: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Feed pembaruan tidak bisa diunduh (${r.status}).`);
  const raw = await r.text();
  const pubKey = updatePubKey();
  if (pubKey) {
    if (!sigUrl) throw new Error("Tanda tangan Ed25519 feed pembaruan tidak ditemukan.");
    const sr = await fetch(sigUrl, { signal: AbortSignal.timeout(15_000) });
    if (!sr.ok) throw new Error(`Tanda tangan pembaruan tidak bisa diunduh (${sr.status}).`);
    const sig = await sr.text();
    if (!verifyFeedSignature(raw, sig, pubKey)) {
      throw new Error("Tanda tangan Ed25519 feed pembaruan tidak valid; dibatalkan.");
    }
  }
  const feed = parseFeed(raw);
  // Versi dipakai sebagai bagian nama folder sementara: hanya bentuk semver yang diterima.
  if (!/^\d+\.\d+\.\d+([-+.\w]*)$/.test(feed.version)) throw new Error("Feed pembaruan tidak valid.");
  return feed;
}

const isAppImage = () => process.platform === "linux" && !!process.env.APPIMAGE;

/** Bundel .app yang sedang berjalan (macOS), atau null di build pengembangan. */
function macBundle(): string | null {
  const m = /^(.*?\.app)(?:\/|$)/.exec(process.execPath);
  return m ? m[1] : null;
}

function findFeedAsset(assets: { name: string; url: string }[]) {
  const primary = feedName(process.platform, process.arch);
  return assets.find((a) => a.name === primary) ?? (process.platform === "linux" ? assets.find((a) => a.name === "latest-linux.yml") : undefined);
}

export async function updateCheck(): Promise<UpdateOffer> {
  cleanupStaleUpdates();
  const repo = repoSlug();
  if (!repo) return { version: null, kind: null, manualReason: "no-repo", url: null };
  const rel = await latestRelease(repo);
  if (!rel) return { version: null, kind: null, manualReason: null, url: `https://github.com/${repo}/releases` };
  if (!newerThan(rel.tag, app.getVersion())) return { version: null, kind: null, manualReason: null, url: rel.url };
  const version = rel.tag.replace(/^v/, "");
  if (!app.isPackaged) return { version, kind: null, manualReason: "dev", url: rel.url };
  const feedAsset = findFeedAsset(rel.assets);
  if (!feedAsset) return { version, kind: null, manualReason: "no-feed", url: rel.url };
  const allowedPrefix = `https://github.com/${repo}/releases/download/`;
  if (!feedAsset.url.startsWith(allowedPrefix)) return { version, kind: null, manualReason: "no-feed", url: rel.url };
  const sigAsset = rel.assets.find((a) => a.name === `${feedAsset.name}.sig`);
  const validSigUrl = sigAsset && sigAsset.url.startsWith(allowedPrefix) ? sigAsset.url : undefined;
  const feed = await fetchFeed(feedAsset.url, validSigUrl);
  const pick = pickInstaller(feed, { platform: process.platform, arch: process.arch, appImage: isAppImage() });
  if (!pick) return { version, kind: null, manualReason: process.platform === "linux" ? "linux-package" : "no-asset", url: rel.url };
  if (process.platform === "darwin" && !macBundle()) return { version, kind: null, manualReason: "dev", url: rel.url };
  return { version, kind: pick.kind, manualReason: null, url: rel.url };
}

let preparing: Promise<{ version: string; kind: UpdateKind }> | null = null;

/**
 * Unduh & verifikasi pemasang (tanpa memasang). Progres lewat event `update-progress`.
 * Klik ganda memakai unduhan yang sedang berjalan: unduhan kedua akan menghapus folder yang sedang ditulis.
 */
export function updatePrepare(ctx: Ctx): Promise<{ version: string; kind: UpdateKind }> {
  preparing ??= doPrepare(ctx).finally(() => (preparing = null));
  return preparing;
}

async function doPrepare(ctx: Ctx): Promise<{ version: string; kind: UpdateKind }> {
  const repo = repoSlug();
  if (!repo) throw new Error("Repositori tidak diketahui.");
  const rel = await latestRelease(repo);
  if (!rel) throw new Error("Sudah versi terbaru.");
  const feedAsset = findFeedAsset(rel.assets);
  if (!feedAsset) throw new Error("Feed pembaruan tidak ada di rilis.");
  const allowedPrefix = `https://github.com/${repo}/releases/download/`;
  if (!feedAsset.url.startsWith(allowedPrefix)) throw new Error("Feed pembaruan tidak valid.");
  const sigAsset = rel.assets.find((a) => a.name === `${feedAsset.name}.sig`);
  const validSigUrl = sigAsset && sigAsset.url.startsWith(allowedPrefix) ? sigAsset.url : undefined;
  const feed = await fetchFeed(feedAsset.url, validSigUrl);
  if (!newerThan(feed.version, app.getVersion())) throw new Error("Sudah versi terbaru.");
  const pick = pickInstaller(feed, { platform: process.platform, arch: process.arch, appImage: isAppImage() });
  const name = pick && safeName(pick.file.url);
  if (!pick || !name) throw new Error("Tidak ada pemasang otomatis untuk sistem ini.");
  const asset = rel.assets.find((a) => a.name === name);
  if (!asset?.url.startsWith(`https://github.com/${repo}/releases/download/`)) throw new Error("Berkas pembaruan tidak ada di rilis.");

  const stageBase = ctx.userData ? path.join(ctx.userData, "updates") : app.getPath("temp");
  if (ctx.userData) {
    fs.mkdirSync(stageBase, { recursive: true, mode: 0o700 });
    cleanupStaleUpdates(ctx.userData);
  }
  const dir = path.join(stageBase, `alexel-update-${feed.version}`);
  // Guard re-preparing the same version while already scheduled so its staging directory is never deleted.
  if (scheduled && (scheduled.version === feed.version || path.resolve(scheduled.stageDir) === path.resolve(dir))) {
    ctx.emit("update-progress", { pct: 100 });
    return { version: scheduled.version, kind: scheduled.kind };
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = path.join(dir, name);
  let appPath: string | undefined;
  let bundleHash: string | undefined;
  try {
    // Unduhan macet tidak boleh mengunci pembaruan selamanya: batas total 30 menit.
    const res = await fetch(asset.url, { headers: { "User-Agent": "Alexel-Studio" }, signal: AbortSignal.timeout(30 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`Gagal mengunduh pembaruan (${res.status}).`);
    const total = pick.file.size;
    const hash = createHash("sha512");
    const out = fs.createWriteStream(dest);
    // Galat tulis setelah dibatalkan (folder sudah dihapus) tidak boleh menjadi unhandled error.
    let writeErr: Error | null = null;
    out.on("error", (e) => (writeErr = e));
    let got = 0;
    let last = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (writeErr) throw writeErr;
        got += chunk.length;
        // Server tidak boleh mengirim lebih dari ukuran di feed (cegah disk penuh sebelum checksum dicek).
        if (got > total) throw new Error("Berkas pembaruan lebih besar dari yang diumumkan; dibatalkan.");
        hash.update(chunk);
        if (!out.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => { cleanup(); resolve(); };
            const onErr = (e: Error) => { cleanup(); reject(e); };
            const onClose = () => { cleanup(); reject(writeErr ?? new Error("Write stream ditutup saat mengunduh pembaruan.")); };
            const cleanup = () => {
              out.off("drain", onDrain);
              out.off("error", onErr);
              out.off("close", onClose);
            };
            out.once("drain", onDrain);
            out.once("error", onErr);
            out.once("close", onClose);
          });
        }
        const pct = Math.min(99, Math.floor((got / total) * 100));
        if (pct !== last) {
          last = pct;
          ctx.emit("update-progress", { pct });
        }
      }
      if (writeErr) throw writeErr;
      await new Promise<void>((r, j) => {
        const onErr = (e: Error) => j(e);
        out.once("error", onErr);
        out.end(() => {
          out.off("error", onErr);
          if (writeErr) j(writeErr);
          else r();
        });
      });
    } catch (e) {
      out.destroy();
      throw e;
    }
    if (got !== total || hash.digest("base64") !== pick.file.sha512) {
      throw new Error("Berkas pembaruan rusak (checksum tidak cocok); dibatalkan.");
    }
    if (pick.kind === "mac-zip") {
      // ditto = pengekstrak zip bawaan macOS yang menjaga atribut & symlink bundel .app.
      // Asinkron: pembukaan zip ±130 MB tidak membekukan jendela.
      const extractDir = path.join(dir, "app");
      const code = await new Promise<number | null>((resolve) => {
        const p = spawn("/usr/bin/ditto", ["-x", "-k", dest, extractDir], { stdio: "ignore" });
        p.on("error", () => resolve(-1));
        p.on("close", resolve);
      });
      if (code !== 0) {
        throw new Error("Gagal mengekstrak pembaruan.");
      }
      const fresh = fs.readdirSync(extractDir).find((n) => n.endsWith(".app"));
      if (!fresh) throw new Error("Bundel .app tidak ditemukan di pembaruan.");
      appPath = path.join(extractDir, fresh);
      bundleHash = await hashBundleAsync(appPath);
      // Hapus arsip zip segera setelah ekstraksi & digest bundel selesai untuk hemat ruang disk.
      fs.rmSync(dest, { force: true });
    }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  prepared = { version: feed.version, kind: pick.kind, stageDir: dir, file: dest, sha512: pick.file.sha512, size: pick.file.size, appPath, bundleHash };
  ctx.emit("update-progress", { pct: 100 });
  return { version: feed.version, kind: pick.kind };
}

/** Jadwalkan pemasangan saat aplikasi keluar. Renderer menutup jendela lewat alur biasa (tanya simpan dulu). */
export function updateApply(): void {
  if (!prepared) throw new Error("Belum ada pembaruan yang diunduh.");
  if (prepared.kind === "mac-zip") {
    const bundle = macBundle();
    if (!bundle) throw new Error("Aplikasi tidak berjalan dari bundel .app.");
    try {
      fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    } catch {
      throw new Error("Tidak bisa menulis ke folder aplikasi; unduh DMG dari halaman rilis.");
    }
  }
  if (prepared.kind === "appimage" && !process.env.APPIMAGE) throw new Error("AppImage tidak dikenali.");
  scheduled = prepared;
}

/** Dipanggil dari `app.on("quit")`: jalankan pemasang terjadwal setelah proses ini berakhir. */
export function runScheduledUpdate() {
  const u = scheduled;
  scheduled = null;
  if (!u) {
    // Bersihkan direktori unduhan sementara bila pembaruan sudah diunduh tapi tidak jadi dipasang.
    if (prepared) {
      try {
        fs.rmSync(prepared.stageDir, { recursive: true, force: true });
      } catch {
        /* abaikan */
      }
      prepared = null;
    }
    return;
  }
  prepared = null;
  let integrityFailed = false;
  try {
    if (u.kind === "mac-zip") {
      const bundle = macBundle();
      if (!bundle) throw new Error("Aplikasi tidak berjalan dari bundel .app.");
      if (!u.appPath || !u.bundleHash) {
        integrityFailed = true;
        throw new Error("Metadata verifikasi bundel .app tidak lengkap.");
      }
      const actualBundleHash = hashBundleSync(u.appPath);
      if (actualBundleHash !== u.bundleHash) {
        integrityFailed = true;
        throw new Error("Integritas bundel .app berubah sebelum pemasangan; dibatalkan.");
      }
      const script = path.join(u.stageDir, `alexel-update-${process.pid}.sh`);
      fs.writeFileSync(script, macSwapScript(), { mode: 0o700 });
      spawn("/bin/sh", [script, String(process.pid), u.appPath, bundle, u.stageDir], { detached: true, stdio: "ignore" }).unref();
      return;
    }
    const st = fs.lstatSync(u.file);
    if (st.isSymbolicLink() || !st.isFile() || st.size !== u.size) {
      integrityFailed = true;
      throw new Error("Ukuran berkas pembaruan berubah.");
    }
    const rehash = hashFileSync(u.file, "sha512", "base64");
    if (rehash !== u.sha512) {
      integrityFailed = true;
      throw new Error("Checksum berkas pembaruan tidak cocok saat pemasangan.");
    }
    if (u.kind === "nsis") {
      // Opsi yang sama dengan electron-updater: senyap, tandai sebagai pembaruan, jalankan lagi setelahnya.
      const p = spawn(u.file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" });
      // Kegagalan asinkron (EACCES/ENOENT) jangan jadi uncaught exception di handler quit.
      p.on("error", (e) => {
        console.error("Pemasang pembaruan gagal dijalankan:", e);
        void shell.openPath(u.stageDir);
      });
      p.unref();
    } else if (u.kind === "appimage") {
      const cur = process.env.APPIMAGE!;
      const curStat = fs.lstatSync(cur);
      if (curStat.isSymbolicLink() || !curStat.isFile()) throw new Error("Path APPIMAGE bukan berkas biasa.");
      fs.copyFileSync(u.file, `${cur}.new`);
      fs.chmodSync(`${cur}.new`, 0o755);
      fs.renameSync(`${cur}.new`, cur);
      try {
        fs.rmSync(u.stageDir, { recursive: true, force: true });
      } catch {
        /* abaikan */
      }
      spawn(cur, [], { detached: true, stdio: "ignore" }).unref();
    }
  } catch (e) {
    console.error("Pembaruan gagal dipasang:", e);
    if (integrityFailed) {
      try {
        fs.rmSync(u.stageDir, { recursive: true, force: true });
      } catch {
        /* abaikan */
      }
    } else {
      void shell.openPath(u.stageDir);
    }
  }
}
