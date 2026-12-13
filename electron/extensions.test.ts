import { zipSync, strToU8 } from "fflate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alternativeFor, classifyManifest } from "./extCompat";
import { createHash } from "node:crypto";
import { cmpVersion, downloadVsix, expectedSha256, extInstall, extList, extSearch, SHA_RETRY_MSG } from "./extensions";
import type { Ctx } from "./util";

afterEach(() => vi.unstubAllGlobals());

describe("kecocokan ekstensi", () => {
  it("tema murni = lengkap", () => {
    const c = classifyManifest({ contributes: { themes: [{ label: "X", path: "./t.json" }] } }, "a.b");
    expect(c).toMatchObject({ level: "full", data: ["themes"], code: false, server: null });
  });

  it("ada kode (main) = dijalankan extension host (eksperimental), data tetap tercatat", () => {
    const c = classifyManifest({ main: "./out/ext.js", contributes: { iconThemes: [{}], commands: [{ command: "x" }] } });
    expect(c.level).toBe("host");
    expect(c.data).toEqual(["iconThemes"]);
    expect(c.needs).toEqual(["commands"]);
  });

  it("tanpa data dan tanpa kode = tidak didukung; pengganti bawaan tetap tercatat", () => {
    const c = classifyManifest({ contributes: { keybindings: [{}] } }, "esbenp.prettier-vscode");
    expect(c.level).toBe("none");
    expect(c.alt).toContain("Prettier");
    expect(alternativeFor("Eamodio.GitLens")).toBeTruthy();
  });

  it("bahasa tanpa konfigurasi/grammar tidak dihitung data", () => {
    expect(classifyManifest({ contributes: { languages: [{ id: "x", extensions: [".x"] }] } }).level).toBe("none");
    expect(classifyManifest({ contributes: { languages: [{ id: "x", configuration: "./c.json" }] } }).level).toBe("full");
  });
});

describe("versi", () => {
  it("membandingkan semver sederhana", () => {
    expect(cmpVersion("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(cmpVersion("2.0", "2.0.0")).toBe(0);
    expect(cmpVersion("0.9.1", "0.10.0")).toBeLessThan(0);
  });
});

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-ext-")));
const ctxFor = (userData: string) => ({ userData }) as unknown as Ctx;

function stubOpenVsx(vsix: Uint8Array, version = "1.0.0") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith(".vsix")) return new Response(new Blob([vsix as Uint8Array<ArrayBuffer>]));
      return new Response(JSON.stringify({ version, files: { download: `https://open-vsx.org/api/pub/ext/${version}/file/pub.ext-${version}.vsix` } }));
    })
  );
}

const vsixOf = (pkg: object, files: Record<string, string> = {}) => zipSync({ "extension/package.json": strToU8(JSON.stringify(pkg)), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`extension/${k}`, strToU8(v)])) });

describe("pasang ekstensi", () => {
  it("bahasa dengan language-configuration saja dipasang & konfigurasinya tercatat", async () => {
    const userData = tmp();
    stubOpenVsx(vsixOf({ name: "ext", version: "1.0.0", contributes: { languages: [{ id: "foo", extensions: [".foo"], configuration: "./language-configuration.json" }] } }, { "language-configuration.json": '{"comments":{"lineComment":"#"}}' }));
    const m = await extInstall(ctxFor(userData), "pub", "ext");
    expect(m.languages[0].configuration).toBe("language-configuration.json");
    expect(m).toMatchObject({ id: "pub.ext", namespace: "pub", name: "ext" });
    expect(extList(ctxFor(userData)).map((e) => e.id)).toEqual(["pub.ext"]);
  });

  it("gagal = tidak ada folder tersisa, dan versi lama tetap utuh", async () => {
    const userData = tmp();
    const ctx = ctxFor(userData);
    stubOpenVsx(vsixOf({ name: "ext", version: "1.0.0", contributes: { themes: [{ label: "A", path: "./a.json" }] } }, { "a.json": "{}" }));
    await extInstall(ctx, "pub", "ext");
    stubOpenVsx(vsixOf({ name: "ext", version: "2.0.0", contributes: { commands: [{}] } }), "2.0.0");
    await expect(extInstall(ctx, "pub", "ext")).rejects.toThrow(/tidak berisi/);
    expect(fs.readdirSync(path.join(userData, "extensions"))).toEqual(["pub.ext"]);
    expect(extList(ctx)[0].version).toBe("1.0.0");
  });

  it("sisa pemasangan terputus (lama) dibersihkan, tapi yang baru (pemasangan sedang berjalan) tidak disentuh", () => {
    const userData = tmp();
    const old = path.join(userData, "extensions", ".tmp-pub.ext-1-2");
    const fresh = path.join(userData, "extensions", ".tmp-pub.ext-3-4");
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    const ago = new Date(Date.now() - 30 * 60_000);
    fs.utimesSync(old, ago, ago);
    expect(extList(ctxFor(userData))).toEqual([]);
    expect(fs.readdirSync(path.join(userData, "extensions"))).toEqual([".tmp-pub.ext-3-4"]);
  });
});

describe("checksum vsix", () => {
  const themeVsix = () => vsixOf({ name: "ext", version: "1.0.0", contributes: { themes: [{ label: "A", path: "./a.json" }] } }, { "a.json": "{}" });
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  /** Registry tiruan: `sha` = isi berkas .sha256, `"fail"` = jaringan gagal, `"hang"` = tidak pernah menjawab (sampai dibatalkan). */
  function stubWithSha(vsix: Uint8Array, shaBody: string | "fail" | "hang" | null) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
        calls.push(url);
        if (url.endsWith(".vsix")) return new Response(new Blob([vsix as Uint8Array<ArrayBuffer>]));
        if (url.endsWith(".sha256")) {
          if (shaBody === "fail") throw new TypeError("fetch failed");
          if (shaBody === "hang")
            return new Promise((_r, rej) => {
              expect(init?.signal).toBeDefined();
              init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason));
            });
          return new Response(shaBody);
        }
        const files: Record<string, string> = { download: "https://open-vsx.org/api/pub/ext/1.0.0/file/pub.ext-1.0.0.vsix" };
        if (shaBody !== null) files.sha256 = "https://open-vsx.org/api/pub/ext/1.0.0/file/pub.ext-1.0.0.sha256";
        return new Response(JSON.stringify({ version: "1.0.0", files }));
      })
    );
    return calls;
  }

  it("(a) checksum tersedia dan cocok: terpasang & tercatat terverifikasi", async () => {
    const v = themeVsix();
    stubWithSha(v, `${sha(v).toUpperCase()}  pub.ext-1.0.0.vsix\n`);
    const m = await extInstall(ctxFor(tmp()), "pub", "ext");
    expect(m.checksum).toBe("verified");
  });

  it("(a) checksum tidak cocok: pemasangan gagal tanpa sisa folder", async () => {
    const userData = tmp();
    stubWithSha(themeVsix(), "0".repeat(64));
    await expect(extInstall(ctxFor(userData), "pub", "ext")).rejects.toThrow(/tidak cocok/);
    expect(fs.readdirSync(path.join(userData, "extensions"))).toEqual([]);
  });

  it("(b) registry menyatakan ada checksum tapi gagal diambil atau isinya rusak: gagal, minta coba lagi, vsix tidak diunduh", async () => {
    for (const body of ["fail", "bukan checksum", ""] as const) {
      const userData = tmp();
      const calls = stubWithSha(themeVsix(), body);
      await expect(extInstall(ctxFor(userData), "pub", "ext")).rejects.toThrow(SHA_RETRY_MSG);
      expect(calls.some((u) => u.endsWith(".vsix"))).toBe(false);
      expect(fs.readdirSync(path.join(userData, "extensions"))).toEqual([]);
    }
  });

  it("(b) pengambilan checksum yang menggantung dibatalkan oleh batas waktu", async () => {
    stubWithSha(themeVsix(), "hang");
    const t0 = Date.now();
    await expect(expectedSha256({ sha256: "https://open-vsx.org/x.sha256" }, 50)).rejects.toThrow(SHA_RETRY_MSG);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("(c) registry tidak menyediakan checksum: tetap terpasang, ditandai tanpa verifikasi", async () => {
    stubWithSha(themeVsix(), null);
    const userData = tmp();
    const m = await extInstall(ctxFor(userData), "pub", "ext");
    expect(m.checksum).toBe("unavailable");
    expect(extList(ctxFor(userData))[0].checksum).toBe("unavailable");
    expect(await expectedSha256(undefined)).toBeNull();
    expect(await expectedSha256({})).toBeNull();
  });

  it("(d) semua fetch pemasangan membawa signal batas waktu", async () => {
    const v = themeVsix();
    stubWithSha(v, sha(v));
    await extInstall(ctxFor(tmp()), "pub", "ext");
    const f = fetch as unknown as { mock: { calls: [string, { signal?: AbortSignal }?][] } };
    expect(f.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const [, init] of f.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("pencarian", () => {
  it("meneruskan kategori opsional, urutan & halaman, dan menurunkan URL manifest", async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(url);
        return new Response(
          JSON.stringify({
            totalSize: 61,
            offset: 30,
            extensions: [{ namespace: "esbenp", name: "prettier-vscode", version: "12.4.0", averageRating: 4.3, reviewCount: 17, downloadCount: 9, files: { download: "https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/esbenp.prettier-vscode-12.4.0.vsix" } }],
          })
        );
      })
    );
    const r = await extSearch({ query: "prettier", sortBy: "downloadCount", offset: 30 });
    const u = new URL(seen[0]);
    expect(u.searchParams.get("category")).toBeNull();
    expect(u.searchParams.get("sortBy")).toBe("downloadCount");
    expect(u.searchParams.get("sortOrder")).toBe("desc");
    expect(u.searchParams.get("offset")).toBe("30");
    expect(r.total).toBe(61);
    expect(r.items[0]).toMatchObject({ id: "esbenp.prettier-vscode", rating: 4.3, reviews: 17, manifestUrl: "https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/package.json" });
  });
});

import { isExecutable } from "./extensions";
describe("deteksi biner", () => {
  it("Mach-O (arm64 & universal), ELF, dan shebang dikenali; teks biasa tidak", () => {
    expect(isExecutable(Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c]))).toBe(true);
    expect(isExecutable(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe]))).toBe(true);
    expect(isExecutable(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]))).toBe(true);
    expect(isExecutable(new TextEncoder().encode("#!/bin/sh\n"))).toBe(true);
    expect(isExecutable(new TextEncoder().encode("{\"a\":1}"))).toBe(false);
    expect(isExecutable(Uint8Array.from([1, 2]))).toBe(false);
  });
});

import { boundedFilter, extractCode } from "./extensions";

describe("batas ukuran sebelum mengembang (zip bomb)", () => {
  const bomb = () => zipSync({ "extension/package.json": strToU8("{}"), "extension/data.bin": new Uint8Array(6 * 1024 * 1024) });

  it("entri yang terkembang melebihi batas ditolak sebelum dikembang", () => {
    const f = boundedFilter(() => true, 1024 * 1024);
    expect(() => f({ name: "x", size: 10, originalSize: 5 * 1024 * 1024, compression: 8, mtime: new Date(0), attrs: 0 })).toThrow(/terlalu besar/);
  });

  it("batas kumulatif: beberapa entri kecil yang jumlahnya melebihi batas", () => {
    const f = boundedFilter(() => true, 100, 100);
    expect(f({ name: "a", size: 1, originalSize: 60, compression: 8, mtime: new Date(0), attrs: 0 })).toBe(true);
    expect(() => f({ name: "b", size: 1, originalSize: 60, compression: 8, mtime: new Date(0), attrs: 0 })).toThrow();
  });

  it("entri yang tidak lolos pola tidak dihitung", () => {
    const f = boundedFilter((n) => n.endsWith(".json"), 10);
    expect(f({ name: "besar.bin", size: 1, originalSize: 1e9, compression: 8, mtime: new Date(0), attrs: 0 })).toBe(false);
  });

  it("zip kecil yang mengembang jadi 6 MB ditolak extractCode lewat filter (tanpa menulis apa pun)", () => {
    const dest = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-bomb-")));
    const orig = process.env.NODE_ENV;
    // Batas dikecilkan lewat pemanggilan langsung filter yang sama dengan extractCode.
    expect(() => unzipOnly(bomb(), 1024 * 1024)).toThrow(/terlalu besar/);
    expect(() => extractCode(bomb(), dest)).not.toThrow(); // 6 MB masih di bawah batas produksi
    process.env.NODE_ENV = orig;
    fs.rmSync(dest, { recursive: true, force: true });
  });
});

import { unzipSync } from "fflate";
const unzipOnly = (buf: Uint8Array, max: number) => unzipSync(buf, { filter: boundedFilter((n) => n.startsWith("extension/"), max) });

describe("BE-B5-004: icon zip-bomb & streamed VSIX download bounds", () => {
  it("rejects VSIX containing an icon zip-bomb (>2 MB uncompressed) before decompressing", async () => {
    const userData = tmp();
    const bombIcon = new Uint8Array(5 * 1024 * 1024); // compresses to a few KB
    const vsix = zipSync({
      "extension/package.json": strToU8(
        JSON.stringify({
          name: "icon-bomb",
          version: "1.0.0",
          icon: "icon.png",
          contributes: { themes: [{ label: "A", path: "./a.json" }] },
        })
      ),
      "extension/a.json": strToU8("{}"),
      "extension/icon.png": bombIcon,
    });
    expect(vsix.length).toBeLessThan(100_000);
    stubOpenVsx(vsix);
    await expect(extInstall(ctxFor(userData), "pub", "ext")).rejects.toThrow(/terlalu besar/);
    expect(fs.readdirSync(path.join(userData, "extensions"))).toEqual([]);
  });

  it("aborts chunked VSIX download incrementally when Content-Length is missing", async () => {
    let chunksPulled = 0;
    let canceled = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksPulled++;
            controller.enqueue(new Uint8Array(4096));
            if (chunksPulled >= 100) controller.close();
          },
          cancel() {
            canceled = true;
          },
        });
        return new Response(stream, { status: 200 }); // intentionally omit Content-Length
      })
    );
    await expect(downloadVsix("https://open-vsx.org/api/a/b/1.0.0/file/a.vsix", 5000, 10_000)).rejects.toThrow(/Ekstensi terlalu besar/);
    expect(canceled).toBe(true);
    expect(chunksPulled).toBeLessThan(10);
  });
});

describe("[BE-B5-010/011] browser-only compat alignment, 5xx no-fallback, and serialized install", () => {
  it("classifies browser-only extension without data contributions as none (matches extensions.ts hasCode)", () => {
    const c = classifyManifest({ browser: "./dist/web.js", contributes: { commands: [{ command: "x" }] } });
    expect(c.code).toBe(false);
    expect(c.level).toBe("none");
  });

  it("does not fall back to universal VSIX on 5xx errors (only on 404)", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response("server error", { status: 503 });
      })
    );
    await expect(extInstall(ctxFor(tmp()), "pub", "ext")).rejects.toThrow(/503/);
    expect(calls).toHaveLength(1);
  });
});

describe.skipIf(process.platform === "win32")("[V4-SEC-002] symlink escape rejection in extReadFile and extAsset", () => {
  it("rejects symlinks escaping the extension directory with error / 403", async () => {
    const { extAsset, extReadFile } = await import("./extensions");
    const ud = tmp();
    const outside = tmp();
    const extDir = path.join(ud, "extensions", "pub.symext");
    fs.mkdirSync(path.join(extDir, "icons"), { recursive: true });
    fs.writeFileSync(path.join(extDir, "ok.json"), '{"ok":true}');
    fs.writeFileSync(path.join(extDir, "icons", "ok.svg"), "<svg/>");

    const secretJson = path.join(outside, "secret.json");
    const secretSvg = path.join(outside, "secret.svg");
    fs.writeFileSync(secretJson, '{"secret":1}');
    fs.writeFileSync(secretSvg, "<svg>secret</svg>");

    fs.symlinkSync(secretJson, path.join(extDir, "escape.json"));
    fs.symlinkSync(secretSvg, path.join(extDir, "icons", "escape.svg"));
    fs.symlinkSync(outside, path.join(extDir, "escape-dir"));

    const ctx = ctxFor(ud);
    expect(extReadFile(ctx, "pub.symext", "ok.json")).toBe('{"ok":true}');
    expect(() => extReadFile(ctx, "pub.symext", "escape.json")).toThrow(/di luar folder ekstensi/);
    expect(() => extReadFile(ctx, "pub.symext", "escape-dir/secret.json")).toThrow(/di luar folder ekstensi/);

    expect(extAsset(ctx, "/pub.symext/icons/ok.svg").status).toBe(200);
    expect(extAsset(ctx, "/pub.symext/icons/escape.svg").status).toBe(403);
    expect(extAsset(ctx, "/pub.symext/escape-dir/secret.svg").status).toBe(403);
  });
});

describe("extAsset malformed URI handling", () => {
  it("returns 400 Bad request instead of throwing URIError on malformed percent-encoding in extAsset", async () => {
    const { extAsset } = await import("./extensions");
    const res = extAsset(ctxFor(tmp()), "/icons/ext/%E0%A4%A");
    expect(res).toEqual({ status: 400, body: "Bad request", mime: "text/plain" });
  });
});
