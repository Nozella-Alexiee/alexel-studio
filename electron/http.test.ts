import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ctx } from "./util";
import { cancelHttp, listHttpSecrets, sendHttp, setHttpSecret } from "./http";

const ctx = { userData: fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-")) } as unknown as Ctx;
let base = "";
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.url === "/slow") return void setTimeout(() => res.end("late"), 5000);
    if (req.url === "/img") {
      res.setHeader("content-type", "image/png");
      return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    }
    if (req.url === "/redir") {
      res.statusCode = 302;
      res.setHeader("location", "/echo");
      return res.end();
    }
    if (req.url?.startsWith("/redir-to?u=")) {
      res.statusCode = 302;
      res.setHeader("location", decodeURIComponent(req.url.slice("/redir-to?u=".length)));
      return res.end();
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("x-test", "1");
    res.end(
      JSON.stringify({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization ?? null,
        cookie: req.headers.cookie ?? null,
        custom: req.headers["x-custom-secret"] ?? null,
        ct: req.headers["content-type"] ?? null,
        body,
      })
    );
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("sendHttp", () => {
  it("mengirim method, header, body dan membaca JSON", async () => {
    const r = await sendHttp(ctx, "a", { method: "post", url: `${base}/echo?q=1`, headers: [["Content-Type", "application/json"]], body: '{"a":1}' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text!)).toMatchObject({ method: "POST", url: "/echo?q=1", ct: "application/json", body: '{"a":1}' });
    expect(r.headers).toContainEqual(["x-test", "1"]);
    expect(r.size).toBeGreaterThan(10);
  });
  it("mengisi rahasia dan .env di main process (hanya pada workspace terpercaya)", async () => {
    setHttpSecret(ctx, "TOKEN", "s3cr3t");
    expect(listHttpSecrets(ctx)).toEqual(["TOKEN"]);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-root-"));
    fs.writeFileSync(path.join(root, ".env"), "API_PATH=echo\n");
    // Belum dipercaya -> .env dan $secret harus diblokir
    await expect(sendHttp(ctx, "b-untrusted-env", { method: "GET", url: `${base}/{{$dotenv API_PATH}}`, headers: [], root })).rejects.toThrow(/dipercaya/);
    await expect(sendHttp(ctx, "b-untrusted-sec", { method: "GET", url: `${base}/echo`, headers: [["Authorization", "Bearer {{$secret TOKEN}}"]], root })).rejects.toThrow(/dipercaya/);
    // Percayai workspace
    fs.writeFileSync(path.join(ctx.userData, "settings.json"), JSON.stringify({ trustedFolders: [root] }));
    const r = await sendHttp(ctx, "b", { method: "GET", url: `${base}/{{$dotenv API_PATH}}`, headers: [["Authorization", "Bearer {{$secret TOKEN}}"]], root });
    expect(JSON.parse(r.text!)).toMatchObject({ url: "/echo", auth: "Bearer s3cr3t" });
    await expect(sendHttp(ctx, "c", { method: "GET", url: `${base}/`, headers: [["x", "{{$secret NOPE}}"]] })).rejects.toThrow(/NOPE/);
  });

  it("menghapus header kredensial dan rahasia saat cross-origin redirect", async () => {
    const server2 = http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          auth: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
          custom: req.headers["x-custom-secret"] ?? null,
          keep: req.headers["x-public"] ?? null,
        })
      );
    });
    await new Promise<void>((r) => server2.listen(0, "127.0.0.1", r));
    const base2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
    try {
      setHttpSecret(ctx, "TOKEN", "s3cr3t");
      // Same-origin redirect keeps Authorization
      const same = await sendHttp(ctx, "r-same", {
        method: "GET",
        url: `${base}/redir`,
        headers: [["Authorization", "Bearer keep-me"]],
      });
      expect(JSON.parse(same.text!).auth).toBe("Bearer keep-me");

      // Cross-origin redirect strips Authorization, Cookie, and secret-interpolated headers
      const cross = await sendHttp(ctx, "r-cross", {
        method: "GET",
        url: `${base}/redir-to?u=${encodeURIComponent(`${base2}/target`)}`,
        headers: [
          ["Authorization", "Bearer top-secret"],
          ["Cookie", "sid=abc"],
          ["X-Custom-Secret", "{{$secret TOKEN}}"],
          ["X-Public", "ok"],
        ],
      });
      expect(cross.redirected).toBe(true);
      expect(JSON.parse(cross.text!)).toEqual({
        auth: null,
        cookie: null,
        custom: null,
        keep: "ok",
      });
    } finally {
      server2.close();
    }
  });
  it("body dari berkas, biner, redirect", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-f-"));
    fs.writeFileSync(path.join(dir, "data.json"), '{"from":"file"}');
    const r = await sendHttp(ctx, "d", { method: "PUT", url: `${base}/echo`, headers: [], bodyFile: "./data.json", baseDir: dir });
    expect(JSON.parse(r.text!).body).toBe('{"from":"file"}');
    const img = await sendHttp(ctx, "e", { method: "GET", url: `${base}/img`, headers: [] });
    expect(img.text).toBeNull();
    expect(Buffer.from(img.base64!, "base64")[1]).toBe(0x50);
    const red = await sendHttp(ctx, "f", { method: "GET", url: `${base}/redir`, headers: [] });
    expect(red.redirected).toBe(true);
    expect(red.url).toMatch(/\/echo$/);
  });
  it("batal, batas waktu, dan menolak skema selain http", async () => {
    const p = sendHttp(ctx, "g", { method: "GET", url: `${base}/slow`, headers: [] });
    setTimeout(() => cancelHttp("g"), 100);
    await expect(p).rejects.toThrow(/dibatalkan/);
    await expect(sendHttp(ctx, "h", { method: "GET", url: `${base}/slow`, headers: [], timeoutMs: 1000 })).rejects.toThrow(/1 detik/);
    await expect(sendHttp(ctx, "i", { method: "GET", url: "file:///etc/passwd", headers: [] })).rejects.toThrow(/http/);
  });

  it("menolak bodyFile di luar project, symlink keluar, dan workspace tak terpercaya", async () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-trust-"));
    const c = { userData: ud } as unknown as Ctx;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-proj-"));
    const sub = path.join(root, "sub");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "ok.json"), '{"ok":true}');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-http-out-"));
    const secretFile = path.join(outside, "secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET");
    fs.symlinkSync(secretFile, path.join(root, "link.txt"));

    // Untrusted root (belum ada di trustedFolders settings.json)
    await expect(sendHttp(c, "t1", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: "./sub/ok.json", baseDir: root, root })).rejects.toThrow(/dipercaya/);

    // Tambahkan root ke trustedFolders di settings.json
    fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ trustedFolders: [root] }));
    const okRes = await sendHttp(c, "t2", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: "./ok.json", baseDir: sub, root });
    expect(JSON.parse(okRes.text!).body).toBe('{"ok":true}');

    // Traversal relatif, path absolut luar project, dan symlink keluar tetap ditolak meski trusted
    await expect(sendHttp(c, "t3", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: `../${path.basename(outside)}/secret.txt`, baseDir: root, root })).rejects.toThrow(/luar folder/);
    await expect(sendHttp(c, "t3b", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: "../nonexistent.txt", baseDir: root, root })).rejects.toThrow(/luar folder/);
    await expect(sendHttp(c, "t4", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: secretFile, baseDir: root, root })).rejects.toThrow(/luar folder/);
    await expect(sendHttp(c, "t5", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: "./link.txt", baseDir: root, root })).rejects.toThrow(/luar folder/);
    await expect(sendHttp(c, "t6", { method: "POST", url: `${base}/echo`, headers: [], bodyFile: "./sub/ok.json", baseDir: root, root, trusted: false } as never)).rejects.toThrow(/dipercaya/);
  });

  it("BasicAuth mendukung karakter UTF-8 / non-Latin1 dan token tidak valid dengan aman", async () => {
    const { encodeBasicAuth, decodeBasicAuth } = await import("../src/http/basicAuth");
    const hdr = encodeBasicAuth("üser", "páss:🔑");
    expect(hdr.startsWith("Basic ")).toBe(true);
    expect(decodeBasicAuth(hdr)).toEqual(["üser", "páss:🔑"]);
    expect(decodeBasicAuth("Basic {{$secret TOKEN}}")).toEqual(["", ""]);
    expect(decodeBasicAuth("Basic !!!notbase64")).toEqual(["", ""]);
    expect(decodeBasicAuth("Bearer tokens")).toEqual(["", ""]);
  });
});
