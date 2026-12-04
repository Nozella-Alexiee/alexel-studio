import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Ctx } from "./util";
import {
  buildForwardSpec,
  buildPushCommand,
  fromMirror,
  mirrorPath,
  parseSshConfig,
  parseTarget,
  remoteForwardCleanupAll,
  remoteForwardList,
  remoteForwardRemove,
  sq,
  sshOptions,
  terminalCommand,
  validTarget,
} from "./remote";

describe("remote ssh", () => {
  it("membaca ~/.ssh/config", () => {
    const hosts = parseSshConfig(`Host *\n  ServerAliveInterval 30\nHost prod web-1\n  HostName 10.0.0.5\n  User deploy\n  Port 2200\n# komentar\nHost dev\n  HostName=dev.local\nMatch host x\n  User nope\n`);
    expect(hosts).toEqual([
      { target: "prod", hostname: "10.0.0.5", user: "deploy", port: 2200, source: "config" },
      { target: "web-1", hostname: "10.0.0.5", user: "deploy", port: 2200, source: "config" },
      { target: "dev", hostname: "dev.local", source: "config" },
    ]);
  });
  it("menolak target yang bisa jadi opsi ssh & mendukung IPv6 ber-kurung siku", () => {
    expect(validTarget("nozi@10.0.0.1:2222")).toBe(true);
    expect(validTarget("prod")).toBe(true);
    expect(validTarget("[::1]")).toBe(true);
    expect(validTarget("[2001:db8::1]:22")).toBe(true);
    expect(validTarget("deploy@[2001:db8::1]:2222")).toBe(true);
    expect(parseTarget("[::1]")).toEqual({ host: "::1", port: null });
    expect(parseTarget("deploy@[2001:db8::1]:2222")).toEqual({ host: "deploy@2001:db8::1", port: "2222" });
    expect(sshOptions("deploy@[2001:db8::1]:2222").slice(-3)).toEqual(["-p", "2222", "deploy@2001:db8::1"]);
    expect(validTarget("[not-ipv6]")).toBe(false);
    expect(validTarget("[::1]:99999")).toBe(false);
    expect(validTarget("-oProxyCommand=sh")).toBe(false);
    expect(validTarget("a b")).toBe(false);
    expect(validTarget("host;rm")).toBe(false);
    // Target juga jadi nama folder salinan lokal: "." / ".." tidak boleh keluar dari folder itu.
    for (const bad of [".", "..", "..:22", "...."]) expect(validTarget(bad)).toBe(false);
    expect(validTarget(".hidden-alias")).toBe(true);
  });
  it("perintah terminal Windows memakai kutip PowerShell", () => {
    const cmd = terminalCommand("nozi@h", "/srv/it's", true);
    expect(cmd).toContain(`'cd ''/srv/it''\\''''s'' 2>/dev/null; exec "$SHELL" -l'`);
    expect(cmd).not.toContain(`'\\''cd`);
  });
  it("kutip shell & perintah terminal", () => {
    expect(sq("it's")).toBe(`'it'\\''s'`);
    const cmd = terminalCommand("nozi@h:2222", "/srv/app", false);
    expect(cmd).toContain("-p 2222 nozi@h");
    expect(cmd).not.toContain("BatchMode");
    expect(cmd).toContain(`'cd '\\''/srv/app'\\'' 2>/dev/null; exec "$SHELL" -l'`);
  });
  it("salinan lokal bolak-balik (termasuk IPv6) dan menolak ..", () => {
    const ctx = { userData: fs.mkdtempSync(path.join(os.tmpdir(), "alexel-rm-")) } as unknown as Ctx;
    const local = mirrorPath(ctx, "nozi@h:2222", "/srv/app/main.py");
    expect(fromMirror(ctx, local)).toEqual({ target: "nozi@h:2222", remote: "/srv/app/main.py" });
    const localV6 = mirrorPath(ctx, "deploy@[2001:db8::1]:22", "/srv/app/main.py");
    expect(fromMirror(ctx, localV6)).toEqual({ target: "deploy@[2001:db8::1]:22", remote: "/srv/app/main.py" });
    expect(fromMirror(ctx, "/etc/passwd")).toBeNull();
    // ".." dinormalisasi: tidak pernah keluar dari folder salinan.
    expect(mirrorPath(ctx, "h", "/a/../../etc").startsWith(path.join(ctx.userData, "remote"))).toBe(true);
  });
  it("buildPushCommand memakai preservasi mode POSIX (tanpa GNU chmod --reference) dan cek konflik mtime", () => {
    const cmd = buildPushCommand("/srv/app.sh", { expectedMtime: 1700000000 });
    expect(cmd).not.toContain("--reference");
    expect(cmd).toContain("stat -c '%a'");
    expect(cmd).toContain("stat -f '%Lp'");
    expect(cmd).toContain("ALEXEL_CONFLICT");
    const forced = buildPushCommand("/srv/app.sh", { expectedMtime: 1700000000, force: true });
    expect(forced).not.toContain("ALEXEL_CONFLICT");
  });
  it.skipIf(process.platform === "win32")("eksekusi POSIX buildPushCommand menjaga permission & mendeteksi konflik mtime di sh lokal", () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-rm-posix-")));
    const f = path.join(dir, "run.sh");
    fs.writeFileSync(f, "#!/bin/sh\necho v1\n", { mode: 0o755 });
    const mtime1 = Math.floor(fs.statSync(f).mtimeMs / 1000);

    // Mtime cocok -> simpan berhasil dan permission 0755 tetap terjaga
    const okCmd = buildPushCommand(f, { expectedMtime: mtime1 });
    const r1 = spawnSync("/bin/sh", ["-c", okCmd], { input: "#!/bin/sh\necho v2\n", encoding: "utf8" });
    expect(r1.status).toBe(0);
    expect(fs.readFileSync(f, "utf8")).toBe("#!/bin/sh\necho v2\n");
    expect(fs.statSync(f).mode & 0o777).toBe(0o755);

    // Mtime basi -> menolak dengan kode 42 dan pesan ALEXEL_CONFLICT tanpa menimpa berkas
    const staleCmd = buildPushCommand(f, { expectedMtime: mtime1 - 100 });
    const r2 = spawnSync("/bin/sh", ["-c", staleCmd], { input: "OVERWRITE", encoding: "utf8" });
    expect(r2.status).toBe(42);
    expect(r2.stderr).toContain("ALEXEL_CONFLICT:");
    expect(fs.readFileSync(f, "utf8")).toBe("#!/bin/sh\necho v2\n");

    // Force overwrite -> berhasil meski mtime berbeda
    const forceCmd = buildPushCommand(f, { expectedMtime: mtime1 - 100, force: true });
    const r3 = spawnSync("/bin/sh", ["-c", forceCmd], { input: "FORCED\n", encoding: "utf8" });
    expect(r3.status).toBe(0);
    expect(fs.readFileSync(f, "utf8")).toBe("FORCED\n");
  });
  it("validasi spec port forwarding & manajemen daftar tunnel", async () => {
    expect(buildForwardSpec(8080, "127.0.0.1", 3000)).toBe("127.0.0.1:8080:127.0.0.1:3000");
    expect(buildForwardSpec(8081, "::1", 5173)).toBe("127.0.0.1:8081:[::1]:5173");
    expect(() => buildForwardSpec(0, "127.0.0.1", 3000)).toThrow(/Port lokal/);
    expect(() => buildForwardSpec(8080, "127.0.0.1", 70000)).toThrow(/Port remote/);
    expect(() => buildForwardSpec(8080, "bad host;rm", 3000)).toThrow(/Host tujuan/);
    expect(remoteForwardList()).toEqual([]);
    expect(await remoteForwardRemove({ id: "missing" })).toEqual({ removed: false });
    remoteForwardCleanupAll();
  });
});
