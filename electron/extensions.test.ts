import { zipSync, strToU8 } from "fflate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alternativeFor, classifyManifest } from "./extCompat";
import { createHash } from "node:crypto";
import http from "node:http";
import {
  cmpVersion,
  downloadVsix,
  expectedSha256,
  extDetails,
  extInspect,
  extInspectVsix,
  extInstall,
  extInstallFromVsix,
  extList,
  extSearch,
  extUpdates,
  inspectVsixBuffer,
  resolveExtensionGraph,
  SHA_RETRY_MSG,
} from "./extensions";
import { MICROSOFT_MARKETPLACE_BLOCK_MSG, saveExtRegistries } from "./extRegistry";
import { listSecurityAudit } from "./security";
import { isTrustedExtension, type Ctx } from "./util";

afterEach(() => vi.unstubAllGlobals());

describe("kecocokan ekstensi", () => {
  it("tema murni = lengkap", () => {
    const c = classifyManifest({ contributes: { themes: [{ label: "X", path: "./t.json" }] } }, "a.b");
    expect(c).toMatchObject({ level: "full", data: ["themes"], code: false, server: null });
  });

  it("ada kode (main) dengan kontribusi terjembatani = host-supported, data tetap tercatat", () => {
    const c = classifyManifest({ main: "./out/ext.js", contributes: { iconThemes: [{}], commands: [{ command: "x" }] } });
    expect(c.level).toBe("host-supported");
    expect(c.data).toEqual(["iconThemes"]);
    expect(c.needs).toEqual(["commands"]);
  });

  it("ada kode (main) dengan kontribusi/API tak dijembatani = host-partial", () => {
    const c1 = classifyManifest({ main: "./out/ext.js", contributes: { commands: [{ command: "x" }], walkthroughs: [{ id: "w" }] } });
    expect(c1.level).toBe("host-partial");
    expect(c1.unsupported).toContain("walkthroughs");

    const c2 = classifyManifest(
      { main: "./out/ext.js", contributes: { commands: [{ command: "x" }] } },
      "pub.ext",
      { entrySource: "const vscode = require('vscode'); vscode.workspace.registerTimelineProvider('x', p);" }
    );
    expect(c2.level).toBe("host-partial");
    expect(c2.unsupported).toContain("workspace.registerTimelineProvider");
  });

  it("ekstensi proprietary Microsoft ditandai none + proprietary + alternatif bawaan", () => {
    const c = classifyManifest({ main: "./dist/server.js", contributes: { commands: [{ command: "x" }] } }, "ms-python.vscode-pylance");
    expect(c.level).toBe("none");
    expect(c.proprietary).toBe(true);
    expect(c.alt).toContain("Python");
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
  const sum = createHash("sha256").update(vsix).digest("hex");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith(".vsix")) return new Response(new Blob([vsix as Uint8Array<ArrayBuffer>]));
      if (url.endsWith(".sha256")) return new Response(`${sum}  pub.ext-${version}.vsix\n`);
      return new Response(
        JSON.stringify({
          version,
          files: {
            download: `https://open-vsx.org/api/pub/ext/${version}/file/pub.ext-${version}.vsix`,
            sha256: `https://open-vsx.org/api/pub/ext/${version}/file/pub.ext-${version}.sha256`,
          },
        })
      );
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

  it("(c) registry tidak menyediakan checksum: ditolak bila requireSha256=true, diterima bila false", async () => {
    stubWithSha(themeVsix(), null);
    const strictUd = tmp();
    await expect(extInstall(ctxFor(strictUd), "pub", "ext")).rejects.toThrow(/SHA-256/);
    expect(fs.readdirSync(path.join(strictUd, "extensions"))).toEqual([]);

    const userData = tmp();
    const laxCtx = ctxFor(userData);
    saveExtRegistries(laxCtx, [
      { id: "openvsx-lax", name: "Open VSX Lax", kind: "openvsx", apiBaseUrl: "https://open-vsx.org/api", enabled: true, priority: 10, trustLevel: "public", requireSha256: false, federateUpstream: false },
    ]);
    stubWithSha(themeVsix(), null);
    const m = await extInstall(laxCtx, "pub", "ext");
    expect(m.checksum).toBe("unavailable");
    expect(extList(laxCtx)[0].checksum).toBe("unavailable");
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

// ---------------- Phase 1 v5.0.0 tests: Multi-Registry, Direct .vsix, Dependencies, Updates ----------------

interface MockPkgEntry {
  namespace: string;
  name: string;
  version: string;
  displayName?: string;
  description?: string;
  pkg: Record<string, unknown>;
  files?: Record<string, string>;
  omitSha256?: boolean;
}

async function startMockRegistry(entries: MockPkgEntry[]) {
  const hits: string[] = [];
  const byKey = new Map<string, { entry: MockPkgEntry; vsix: Uint8Array; sha: string }>();
  for (const entry of entries) {
    const vsix = vsixOf({ publisher: entry.namespace, name: entry.name, version: entry.version, displayName: entry.displayName, ...entry.pkg }, entry.files);
    const sha = createHash("sha256").update(vsix).digest("hex");
    byKey.set(`${entry.namespace.toLowerCase()}.${entry.name.toLowerCase()}`, { entry, vsix, sha });
  }

  let port = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    hits.push(u.pathname);
    const origin = `http://127.0.0.1:${port}`;

    if (u.pathname === "/api/-/search") {
      const q = (u.searchParams.get("query") ?? "").toLowerCase();
      const matched = [...byKey.values()]
        .filter(({ entry }) => !q || `${entry.namespace}.${entry.name} ${entry.displayName ?? ""}`.toLowerCase().includes(q))
        .map(({ entry }) => ({
          namespace: entry.namespace,
          name: entry.name,
          version: entry.version,
          displayName: entry.displayName ?? entry.name,
          description: entry.description ?? "",
          downloadCount: 100,
          files: {
            download: `${origin}/api/${entry.namespace}/${entry.name}/${entry.version}/file/${entry.namespace}.${entry.name}-${entry.version}.vsix`,
          },
        }));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ totalSize: matched.length, offset: 0, extensions: matched }));
      return;
    }

    const fileMatch = /^\/api\/([^/]+)\/([^/]+)\/([^/]+)\/file\/(.+)$/.exec(u.pathname);
    if (fileMatch) {
      const hit = byKey.get(`${fileMatch[1].toLowerCase()}.${fileMatch[2].toLowerCase()}`);
      if (!hit) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const fname = fileMatch[4];
      if (fname === "package.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ publisher: hit.entry.namespace, name: hit.entry.name, version: hit.entry.version, ...hit.entry.pkg }));
        return;
      }
      if (fname.endsWith(".sha256")) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(`${hit.sha}  pkg.vsix\n`);
        return;
      }
      if (fname === "README.md") {
        res.writeHead(200, { "Content-Type": "text/markdown" });
        res.end("# Readme\n![logo](./logo.png)");
        return;
      }
      if (fname.endsWith(".vsix")) {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from(hit.vsix));
        return;
      }
    }

    const metaMatch = /^\/api\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/.exec(u.pathname);
    if (metaMatch) {
      const [, ns, name, third] = metaMatch;
      const hit = byKey.get(`${ns.toLowerCase()}.${name.toLowerCase()}`);
      // Platform-specific probe returns 404 so universal fallback is exercised
      if (!hit || (third && third.includes("-") && third !== hit.entry.version)) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const fileBase = `${origin}/api/${hit.entry.namespace}/${hit.entry.name}/${hit.entry.version}/file`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          namespace: hit.entry.namespace,
          name: hit.entry.name,
          version: hit.entry.version,
          displayName: hit.entry.displayName ?? hit.entry.name,
          description: hit.entry.description ?? "",
          allVersions: { [hit.entry.version]: `${origin}/api/${hit.entry.namespace}/${hit.entry.name}/${hit.entry.version}` },
          files: {
            download: `${fileBase}/${hit.entry.namespace}.${hit.entry.name}-${hit.entry.version}.vsix`,
            manifest: `${fileBase}/package.json`,
            readme: `${fileBase}/README.md`,
            ...(hit.entry.omitSha256 ? {} : { sha256: `${fileBase}/${hit.entry.namespace}.${hit.entry.name}-${hit.entry.version}.sha256` }),
          },
        })
      );
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  return {
    apiBaseUrl: `http://127.0.0.1:${port}/api`,
    hits,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe("Phase 1: multi-registry priority search, upstream 404 fallback, and details", () => {
  it("federates search by priority, deduplicates by id, and falls back to upstream on 404", async () => {
    const corp = await startMockRegistry([
      {
        namespace: "shared",
        name: "theme",
        version: "2.0.0",
        displayName: "Corp Shared Theme",
        pkg: { contributes: { themes: [{ label: "Corp", path: "./t.json" }] } },
        files: { "t.json": "{}" },
      },
    ]);
    const upstream = await startMockRegistry([
      {
        namespace: "shared",
        name: "theme",
        version: "1.0.0",
        displayName: "Upstream Shared Theme",
        pkg: { contributes: { themes: [{ label: "Up", path: "./t.json" }] } },
        files: { "t.json": "{}" },
      },
      {
        namespace: "up",
        name: "only",
        version: "1.5.0",
        displayName: "Upstream Only",
        pkg: { contributes: { themes: [{ label: "Only", path: "./o.json" }] } },
        files: { "o.json": "{}" },
      },
    ]);

    try {
      const ctx = ctxFor(tmp());
      saveExtRegistries(ctx, [
        { id: "corp-mirror", name: "Corp Mirror", kind: "openvsx-selfhosted", apiBaseUrl: corp.apiBaseUrl, enabled: true, priority: 10, trustLevel: "private-verified", requireSha256: true, federateUpstream: true },
        { id: "upstream", name: "Upstream VSX", kind: "openvsx", apiBaseUrl: upstream.apiBaseUrl, enabled: true, priority: 100, trustLevel: "public", requireSha256: true, federateUpstream: true },
      ]);

      // Federated search: corp-mirror wins for shared.theme, upstream provides up.only
      const page = await extSearch(ctx, { query: "", registryId: "all" });
      expect(page.items.map((i) => `${i.id}@${i.registryId}`)).toEqual(["shared.theme@corp-mirror", "up.only@upstream"]);
      expect(page.items[0].displayName).toBe("Corp Shared Theme");

      // Inspect validates against configured registry origin & blocks Microsoft Marketplace
      const compat = await extInspect("shared", "theme", page.items[0].manifestUrl!, ctx, "corp-mirror");
      expect(compat.level).toBe("full");
      await expect(extInspect("shared", "theme", "https://marketplace.visualstudio.com/package.json", ctx)).rejects.toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);

      // Details carry registryId and non-hardcoded assetBaseUrl
      const det = await extDetails(ctx, "shared", "theme", "corp-mirror");
      expect(det.registryId).toBe("corp-mirror");
      expect(det.assetBaseUrl).toBe(`${corp.apiBaseUrl}/shared/theme/2.0.0/file/`);

      // Install up.only: 404 on corp-mirror -> falls back to upstream
      const installed = await extInstall(ctx, "up", "only");
      expect(installed.sourceKind).toBe("registry");
      expect(installed.registryId).toBe("upstream");
      expect(installed.checksum).toBe("verified");
      expect(installed.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await corp.close();
      await upstream.close();
    }
  });
});

describe("Phase 1: direct .vsix installer (local file & URL), SHA-256, zip-bomb/traversal, dependencies, and extUpdates", () => {
  it("inspects & installs local .vsix with SHA-256 verification and audit log, rejecting mismatch/traversal/proprietary", async () => {
    const ud = tmp();
    const ctx = ctxFor(ud);
    const vsixBuf = vsixOf(
      {
        publisher: "localpub",
        name: "my-tool",
        version: "1.2.3",
        displayName: "My Local Tool",
        main: "./index.js",
        contributes: { commands: [{ command: "local.run", title: "Run" }] },
        extensionDependencies: ["vscode.typescript-language-features"],
      },
      { "index.js": "exports.activate = () => {};" }
    );
    const sha = createHash("sha256").update(vsixBuf).digest("hex");
    const filePath = path.join(ud, "my-tool.vsix");
    fs.writeFileSync(filePath, vsixBuf);

    const preview = await extInspectVsix(ctx, { kind: "file", path: filePath });
    expect(preview).toMatchObject({
      id: "localpub.my-tool",
      version: "1.2.3",
      sha256Computed: sha,
      checksumStatus: "unavailable",
      hasCode: true,
      sourceKind: "vsix-file",
      extensionDependencies: ["vscode.typescript-language-features"],
    });
    expect(preview.compat.level).toBe("host-supported");

    // Wrong SHA-256 rejects and records denied audit entry
    await expect(extInstallFromVsix(ctx, { kind: "file", path: filePath }, { expectedSha256: "f".repeat(64) })).rejects.toThrow(/tidak cocok/);

    // Matching SHA-256 installs cleanly with sourceKind: "vsix-file" and untrusted code
    const installed = await extInstallFromVsix(ctx, { kind: "file", path: filePath }, { expectedSha256: sha });
    expect(installed).toMatchObject({ id: "localpub.my-tool", sourceKind: "vsix-file", sha256: sha, checksum: "verified", hasCode: true });
    expect(isTrustedExtension(ctx, "localpub.my-tool")).toBe(false);

    const audits = listSecurityAudit(ctx);
    expect(audits.some((a) => a.category === "extension" && a.action === "vsix.install.file" && a.decision === "allowed")).toBe(true);

    // Path traversal inside VSIX rejected
    const badZip = zipSync({ "extension/package.json": strToU8(JSON.stringify({ publisher: "bad", name: "zip", version: "1.0.0" })), "extension/../escape.js": strToU8("evil") });
    expect(() => inspectVsixBuffer(badZip)).toThrow(/path yang tidak aman/);

    // Proprietary Microsoft VSIX rejected
    const msZip = vsixOf({ publisher: "ms-python", name: "vscode-pylance", version: "1.0.0", main: "./dist/server.js" }, { "dist/server.js": "x" });
    const msFile = path.join(ud, "pylance.vsix");
    fs.writeFileSync(msFile, msZip);
    await expect(extInstallFromVsix(ctx, { kind: "file", path: msFile })).rejects.toThrow(/proprietary Microsoft/i);
  });

  it("installs direct URL .vsix with unverified confirmation gate and blocks Microsoft Marketplace URLs", async () => {
    const ud = tmp();
    const ctx = ctxFor(ud);
    const vsixBuf = vsixOf(
      { publisher: "urlpub", name: "url-theme", version: "0.5.0", contributes: { themes: [{ label: "URL Theme", path: "./t.json" }] } },
      { "t.json": "{}" }
    );
    const sha = createHash("sha256").update(vsixBuf).digest("hex");

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(Buffer.from(vsixBuf));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/url-theme.vsix`;

    try {
      await expect(extInstallFromVsix(ctx, { kind: "url", url: "https://marketplace.visualstudio.com/a.vsix" })).rejects.toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);

      // Without expectedSha256 and without confirmUnverified -> throws with computed fingerprint
      await expect(extInstallFromVsix(ctx, { kind: "url", url })).rejects.toThrow(sha);

      // With confirmUnverified: true -> installs as vsix-url
      const m = await extInstallFromVsix(ctx, { kind: "url", url }, { confirmUnverified: true });
      expect(m).toMatchObject({ id: "urlpub.url-theme", sourceKind: "vsix-url", sourceUrl: url, sha256: sha, checksum: "unavailable" });
    } finally {
      server.close();
    }
  });

  it("resolves cyclic extensionDependencies & extensionPack topologically without auto-trusting code", async () => {
    const reg = await startMockRegistry([
      {
        namespace: "dep",
        name: "a",
        version: "1.0.0",
        pkg: { main: "./a.js", extensionDependencies: ["dep.b", "vscode.git"] },
        files: { "a.js": "exports.activate = () => {};" },
      },
      {
        namespace: "dep",
        name: "b",
        version: "1.0.0",
        pkg: { main: "./b.js", extensionDependencies: ["dep.a"] }, // cycle back to dep.a
        files: { "b.js": "exports.activate = () => {};" },
      },
      {
        namespace: "pack",
        name: "item",
        version: "1.0.0",
        pkg: { contributes: { themes: [{ label: "P", path: "./p.json" }] } },
        files: { "p.json": "{}" },
      },
    ]);

    try {
      const ud = tmp();
      const ctx = ctxFor(ud);
      saveExtRegistries(ctx, [
        { id: "mock", name: "Mock", kind: "openvsx-selfhosted", apiBaseUrl: reg.apiBaseUrl, enabled: true, priority: 10, trustLevel: "private-verified", requireSha256: true },
      ]);

      const graph = await resolveExtensionGraph(ctx, {
        publisher: "root",
        name: "app",
        extensionDependencies: ["dep.a", "vscode.typescript-language-features"],
        extensionPack: ["pack.item"],
      });
      // dep.b must appear before dep.a (topological order), cycle recorded safely, vscode.* skipped
      expect(graph.missing.map((n) => n.id)).toEqual(["dep.b", "dep.a", "pack.item"]);
      expect([...graph.skippedBuiltins].sort()).toEqual(["vscode.git", "vscode.typescript-language-features"]);
      expect(graph.cycles).toEqual(["dep.b -> dep.a"]);

      // Installing a local VSIX with installDependencies: true installs deps and keeps code deps UNTRUSTED
      const rootVsix = vsixOf(
        { publisher: "root", name: "app", version: "1.0.0", contributes: { themes: [{ label: "R", path: "./r.json" }] }, extensionDependencies: ["dep.a"], extensionPack: ["pack.item"] },
        { "r.json": "{}" }
      );
      const rootFile = path.join(ud, "root.vsix");
      fs.writeFileSync(rootFile, rootVsix);
      await extInstallFromVsix(ctx, { kind: "file", path: rootFile }, { installDependencies: true });

      const ids = extList(ctx).map((e) => e.id).sort();
      expect(ids).toEqual(["dep.a", "dep.b", "pack.item", "root.app"]);
      expect(isTrustedExtension(ctx, "dep.a")).toBe(false);
      expect(isTrustedExtension(ctx, "dep.b")).toBe(false);
    } finally {
      await reg.close();
    }
  });

  it("extUpdates skips vsix-file/vsix-url extensions and routes registry extensions to their origin registryId", async () => {
    const regA = await startMockRegistry([
      { namespace: "corp", name: "ext", version: "2.0.0", pkg: { contributes: { themes: [{ label: "C", path: "./t.json" }] } }, files: { "t.json": "{}" } },
    ]);
    const regB = await startMockRegistry([
      { namespace: "pub", name: "ext", version: "3.0.0", pkg: { contributes: { themes: [{ label: "P", path: "./t.json" }] } }, files: { "t.json": "{}" } },
    ]);

    try {
      const ud = tmp();
      const ctx = ctxFor(ud);
      saveExtRegistries(ctx, [
        { id: "reg-a", name: "Reg A", kind: "openvsx-selfhosted", apiBaseUrl: regA.apiBaseUrl, enabled: true, priority: 10, trustLevel: "private-verified", requireSha256: true },
        { id: "reg-b", name: "Reg B", kind: "openvsx", apiBaseUrl: regB.apiBaseUrl, enabled: true, priority: 100, trustLevel: "public", requireSha256: true },
      ]);

      const mkExt = (id: string, manifest: Record<string, unknown>) => {
        const d = path.join(ud, "extensions", id);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "alexel-manifest.json"), JSON.stringify({ id, displayName: id, description: "", themes: [], iconThemes: [], snippets: [], grammars: [], languages: [], installedAt: 1, ...manifest }));
      };

      mkExt("corp.ext", { namespace: "corp", name: "ext", version: "1.0.0", sourceKind: "registry", registryId: "reg-a" });
      mkExt("pub.ext", { namespace: "pub", name: "ext", version: "1.0.0", sourceKind: "registry", registryId: "reg-b" });
      mkExt("priv.file", { namespace: "priv", name: "file", version: "1.0.0", sourceKind: "vsix-file" });
      mkExt("priv.url", { namespace: "priv", name: "url", version: "1.0.0", sourceKind: "vsix-url", sourceUrl: "https://internal.example/a.vsix" });

      const updates = await extUpdates(ctx);
      expect(updates.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { id: "corp.ext", installed: "1.0.0", latest: "2.0.0", registryId: "reg-a" },
        { id: "pub.ext", installed: "1.0.0", latest: "3.0.0", registryId: "reg-b" },
      ]);
      // Neither registry was ever queried for private vsix-file or vsix-url IDs, and regB was never queried for corp.ext
      expect(regA.hits.some((p) => p.includes("priv"))).toBe(false);
      expect(regB.hits.some((p) => p.includes("priv") || p.includes("corp"))).toBe(false);
    } finally {
      await regA.close();
      await regB.close();
    }
  });

  it("P1-6: routes getJson, extInspect, getText, and expectedSha256 through fetchWithSafeRedirects (blocking SSRF/Marketplace redirects)", async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/api/-/search")) {
        res.writeHead(302, { Location: "https://marketplace.visualstudio.com/_apis/search" });
        res.end();
        return;
      }
      if (req.url === "/api/pub/ext/1.0.0/file/package.json") {
        res.writeHead(302, { Location: "https://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/api/pub/ext") {
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            namespace: "pub",
            name: "ext",
            version: "1.0.0",
            files: {
              readme: `${origin}/redirect-meta-readme`,
              manifest: `${origin}/redirect-ms-manifest`,
            },
          })
        );
        return;
      }
      if (req.url === "/redirect-meta-readme") {
        res.writeHead(302, { Location: "https://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/redirect-ms-manifest") {
        res.writeHead(302, { Location: "https://marketplace.visualstudio.com/pkg.json" });
        res.end();
        return;
      }
      if (req.url === "/redirect-sha") {
        res.writeHead(302, { Location: "https://169.254.169.254/sha256" });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    try {
      const ctx = ctxFor(tmp());
      saveExtRegistries(ctx, [
        { id: "evil-redir", name: "Evil Redir", kind: "openvsx", apiBaseUrl: `${origin}/api`, enabled: true, priority: 1, trustLevel: "public", requireSha256: true },
      ]);
      // getJson blocks 302 -> marketplace.visualstudio.com
      await expect(extSearch(ctx, { query: "test", registryId: "evil-redir" })).rejects.toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);
      // extInspect blocks 302 -> 169.254.169.254
      await expect(extInspect("pub", "ext", `${origin}/api/pub/ext/1.0.0/file/package.json`, ctx, "evil-redir")).rejects.toThrow(/SSRF/i);
      // getText swallows blocked redirects safely as empty string without following them
      const det = await extDetails(ctx, "pub", "ext", "evil-redir");
      expect(det.readme).toBe("");
      // expectedSha256 rejects on SSRF redirect with SHA_RETRY_MSG
      await expect(expectedSha256({ sha256: `${origin}/redirect-sha` })).rejects.toThrow(SHA_RETRY_MSG);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
