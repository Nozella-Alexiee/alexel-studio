import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ownerHost, prepareWebviewHtml, resolveWebview, webviewCreate, webviewDispose, webviewHtml } from "./webviews";

const H = ownerHost(undefined);

describe("webview: penyajian dokumen & sumber daya", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-wv-")));
  const other = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-wv2-")));
  fs.writeFileSync(path.join(dir, "a.css"), "body{}");
  fs.writeFileSync(path.join(other, "rahasia.txt"), "x");

  it("dokumen: skrip awal disisipkan setelah <head> sebelum skrip halaman; CSP dipasang", async () => {
    webviewCreate(7, [dir]);
    webviewHtml(7, "<html><head><title>t</title></head><body><script>boot()</script></body></html>");
    const r = await resolveWebview(`alexelweb://${H}/v/7/index.html`);
    expect(r.status).toBe(200);
    expect(r.csp).toBe(true);
    const body = String(r.body);
    expect(body.indexOf("acquireVsCodeApi")).toBeGreaterThan(body.indexOf("<head>"));
    expect(body.indexOf("acquireVsCodeApi")).toBeLessThan(body.indexOf("boot()"));
    webviewDispose(7);
  });

  it("HTML tanpa <head> tetap mendapat skrip awal; panel kosong dilayani halaman kosong", async () => {
    webviewCreate(8, [dir]);
    expect(String((await resolveWebview(`alexelweb://${H}/v/8/index.html`)).body)).toContain("<body>");
    webviewHtml(8, "<p>halo</p>");
    expect(String((await resolveWebview(`alexelweb://${H}/v/8/index.html`)).body)).toMatch(/^<style id="_defaultStyles">.*<\/style><script>.*<\/script><p>halo<\/p>$/s);
    webviewDispose(8);
  });

  it("sumber daya hanya dari folder yang diizinkan panel itu", async () => {
    webviewCreate(9, [dir]);
    const ok = await resolveWebview(`alexelweb://${H}/r/9/${encodeURIComponent(path.join(dir, "a.css"))}`);
    expect(ok.status).toBe(200);
    expect(ok.mime).toBe("text/css");
    expect((await resolveWebview(`alexelweb://${H}/r/9/${encodeURIComponent(path.join(other, "rahasia.txt"))}`)).status).toBe(403);
    expect((await resolveWebview(`alexelweb://${H}/r/9/${encodeURIComponent(path.join(dir, "..", path.basename(other), "rahasia.txt"))}`)).status).toBe(403);
    expect((await resolveWebview(`alexelweb://${H}/r/9/${encodeURIComponent(path.join(dir, "tidak-ada.js"))}`)).status).toBe(404);
    webviewDispose(9);
  });

  it("host (origin) lain ditolak walau id panel benar", async () => {
    webviewCreate(12, [dir], "ext.satu");
    webviewHtml(12, "<p>x</p>");
    expect((await resolveWebview(`alexelweb://${ownerHost("ext.satu")}/v/12/index.html`)).status).toBe(200);
    expect((await resolveWebview(`alexelweb://${ownerHost("ext.dua")}/v/12/index.html`)).status).toBe(404);
    expect(ownerHost("ext.satu")).not.toBe(ownerHost("ext.dua"));
    expect(ownerHost("ext.satu")).toMatch(/^w[0-9a-f]{32}$/);
    expect(ownerHost("ext.satu", 2)).toMatch(/^w[0-9a-f]{32}-2$/);
    webviewDispose(12);
  });

  it("panel yang sudah ditutup = 404", async () => {
    expect((await resolveWebview(`alexelweb://${H}/v/9/index.html`)).status).toBe(404);
  });
});

describe("webview: bentuk URL sumber daya dari asWebviewUri", () => {
  it("path tanpa '/' awal dengan segmen ter-encode dikenali", async () => {
    const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-wv3-")));
    fs.writeFileSync(path.join(d, "a b.js"), "1");
    webviewCreate(11, [d]);
    const segs = path.join(d, "a b.js").replace(/^\//, "").split("/").map(encodeURIComponent).join("/");
    expect((await resolveWebview(`alexelweb://${H}/r/11/${segs}`)).status).toBe(200);
    webviewDispose(11);
  });
});

describe.skipIf(process.platform === "win32")("webview: symlink dicek dengan path asli", () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-wvln-")));
  const proj = path.join(base, "proj");
  const outside = path.join(base, "luar");
  fs.mkdirSync(path.join(proj, "node_modules/.pnpm/lib@1.0.0/node_modules/lib"), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(proj, "node_modules/.pnpm/lib@1.0.0/node_modules/lib/index.js"), "pnpm");
  fs.writeFileSync(path.join(outside, "rahasia.txt"), "rahasia");
  fs.mkdirSync(path.join(outside, "dir"));
  fs.writeFileSync(path.join(outside, "dir/x.js"), "luar");
  // Gaya pnpm: symlink di dalam project ke .pnpm di dalam project.
  fs.symlinkSync(path.join(proj, "node_modules/.pnpm/lib@1.0.0/node_modules/lib"), path.join(proj, "node_modules/lib"));
  // Symlink di dalam project yang menunjuk ke luar root (berkas dan folder).
  fs.symlinkSync(path.join(outside, "rahasia.txt"), path.join(proj, "bocor.txt"));
  fs.symlinkSync(path.join(outside, "dir"), path.join(proj, "bocor-dir"));
  // Folder ekstensi yang dirinya sendiri symlink.
  const extReal = path.join(base, "ext-asli");
  fs.mkdirSync(extReal);
  fs.writeFileSync(path.join(extReal, "main.css"), "a{}");
  const extLink = path.join(base, "ext-link");
  fs.symlinkSync(extReal, extLink);
  const url = (id: number, p: string) => `alexelweb://${H}/r/${id}/${encodeURIComponent(p)}`;

  it("symlink yang tetap di dalam root (pnpm) dilayani", async () => {
    webviewCreate(30, [proj]);
    const r = await resolveWebview(url(30, path.join(proj, "node_modules/lib/index.js")));
    expect(r.status).toBe(200);
    expect(String(r.body)).toBe("pnpm");
    expect(r.mime).toBe("text/javascript");
    webviewDispose(30);
  });

  it("symlink berkas atau folder yang menunjuk keluar root ditolak", async () => {
    webviewCreate(31, [proj]);
    expect((await resolveWebview(url(31, path.join(proj, "bocor.txt")))).status).toBe(403);
    expect((await resolveWebview(url(31, path.join(proj, "bocor-dir/x.js")))).status).toBe(403);
    expect((await resolveWebview(url(31, path.join(proj, "tidak-ada.js")))).status).toBe(404);
    webviewDispose(31);
  });

  it("root yang dirinya symlink: diakses lewat path tautan maupun path asli", async () => {
    webviewCreate(32, [extLink]);
    expect((await resolveWebview(url(32, path.join(extLink, "main.css")))).status).toBe(200);
    expect((await resolveWebview(url(32, path.join(extReal, "main.css")))).status).toBe(200);
    expect((await resolveWebview(url(32, path.join(outside, "rahasia.txt")))).status).toBe(403);
    webviewDispose(32);
    webviewCreate(33, [extReal]);
    expect((await resolveWebview(url(33, path.join(extLink, "main.css")))).status).toBe(200);
    webviewDispose(33);
  });

  it("root tmpdir tak ter-realpath (macOS: /var → /private/var) tetap berfungsi", async () => {
    const raw = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-wvraw-"));
    fs.writeFileSync(path.join(raw, "a.js"), "1");
    webviewCreate(34, [raw]);
    expect((await resolveWebview(url(34, path.join(raw, "a.js")))).status).toBe(200);
    webviewDispose(34);
  });
});

describe("webview: ekstraksi nonce CSP untuk bootstrap", () => {
  it("mengekstraksi nonce dari meta Content-Security-Policy dan menyisipkannya ke tag <script>", async () => {
    webviewCreate(20, []);
    webviewHtml(
      20,
      '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-secret12345\';"><title>Ext</title></head><body><script nonce="secret12345">run()</script></body></html>'
    );
    const r = await resolveWebview(`alexelweb://${H}/v/20/index.html`);
    expect(r.status).toBe(200);
    const body = String(r.body);
    expect(body).toContain('<script nonce="secret12345">');
    expect(body).toContain("acquireVsCodeApi");
    webviewDispose(20);
  });

  it("mengekstraksi nonce dari atribut script jika meta CSP tidak ada", async () => {
    webviewCreate(21, []);
    webviewHtml(21, '<!DOCTYPE html><html><head><title>Ext</title></head><body><script nonce="abc999xyz">run()</script></body></html>');
    const r = await resolveWebview(`alexelweb://${H}/v/21/index.html`);
    expect(r.status).toBe(200);
    const body = String(r.body);
    expect(body).toContain('<script nonce="abc999xyz">');
    webviewDispose(21);
  });

  it("memprioritaskan nonce script-src bila style-src memiliki nonce berbeda sebelumnya", async () => {
    webviewCreate(22, []);
    webviewHtml(
      22,
      '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'nonce-style111\'; script-src \'nonce-script222\';"><title>Ext</title></head><body><script nonce="script222">run()</script></body></html>'
    );
    const r = await resolveWebview(`alexelweb://${H}/v/22/index.html`);
    expect(r.status).toBe(200);
    const body = String(r.body);
    expect(body).toContain('<script nonce="script222">');
    expect(body).not.toContain('<script nonce="style111">');
    webviewDispose(22);
  });

  it("menyuntikkan nonce dinamis ke meta CSP & bootstrap script jika dokumen menerapkan CSP ketat tanpa nonce (pola Codex)", async () => {
    webviewCreate(23, []);
    webviewHtml(
      23,
      '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src alexelweb:; style-src alexelweb: \'unsafe-inline\';"><title>Codex</title></head><body><script type="module" src="./assets/index.js"></script></body></html>'
    );
    const r = await resolveWebview(`alexelweb://${H}/v/23/index.html`);
    expect(r.status).toBe(200);
    const body = String(r.body);
    const scriptNonceMatch = body.match(/<script\s+nonce="([A-Za-z0-9+/=_-]+)">\(function/);
    expect(scriptNonceMatch).toBeTruthy();
    const nonce = scriptNonceMatch![1];
    // Pastikan nonce yang disuntikkan ke script bootstrap juga ada di CSP meta
    expect(body).toContain(`'nonce-${nonce}'`);
    webviewDispose(23);
  });
});

describe("prepareWebviewHtml tanpa <head>", () => {
  it("menyisipkan bootstrap setelah doctype dan tidak salah kenal <header>", () => {
    const a = prepareWebviewHtml(1, "<!DOCTYPE html><html><body><header>x</header></body></html>");
    expect(a.startsWith("<!DOCTYPE html><html>")).toBe(true);
    expect(a.indexOf("acquireVsCodeApi")).toBeGreaterThan(a.indexOf("<html>"));
    expect(a.indexOf("acquireVsCodeApi")).toBeLessThan(a.indexOf("<header>"));
  });
});

describe("CSP font webview", () => {
  it("menambah data: ke font-src saja, tidak menyentuh script-src", async () => {
    const { allowDataFonts } = await import("./webviews");
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src alexelweb:; script-src 'nonce-x'">`;
    const out = allowDataFonts(html);
    expect(out).toContain("font-src alexelweb: data: ;");
    expect(out).toContain("script-src 'nonce-x'");
    expect(allowDataFonts(out)).toBe(out);
  });

  it("[BE-B5-012] ignores HTML comments when extracting nonce and locating <head> / CSP <meta>", async () => {
    const { extractNonce } = await import("./webviews");
    const html = `<!-- <head><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-fake'"></head> -->
<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-real123';"></head><body><script nonce="real123">ok()</script></body></html>`;
    expect(extractNonce(html)).toBe("real123");
    const out = prepareWebviewHtml(5, html);
    expect(out).toContain('<script nonce="real123">');
    expect(out.indexOf("acquireVsCodeApi")).toBeGreaterThan(out.indexOf("-->"));
  });
});
