import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptSyncPayload, encryptSyncPayload, redactSyncData, syncExportBundle, syncImportBundle } from "./sync";
import type { Ctx } from "./util";

const temps: string[] = [];

function makeCtx(): Ctx {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-sync-"));
  temps.push(userData);
  return { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("encrypted settings & skills sync", () => {
  it("redacts sensitive keys recursively", () => {
    const cleaned = redactSyncData({
      theme: "dark",
      apiKey: "sk-secret",
      nested: { token: "ghp_123", ok: true, password: "pw" },
    });
    expect(cleaned).toEqual({ theme: "dark", nested: { ok: true } });
  });

  it("encrypts and decrypts with AES-256-GCM and rejects wrong passphrase", () => {
    const env = encryptSyncPayload('{"hello":"world"}', "my-pass-123");
    expect(env.encrypted).toBe(true);
    expect(decryptSyncPayload(env, "my-pass-123")).toBe('{"hello":"world"}');
    expect(() => decryptSyncPayload(env, "wrong-pass")).toThrow("Gagal mendekripsi");
  });

  it("exports and imports settings + global skills while excluding secrets.json", () => {
    const ctx1 = makeCtx();
    const ctx2 = makeCtx();
    fs.writeFileSync(path.join(ctx1.userData, "settings.json"), JSON.stringify({ theme: "aurora", apiKey: "leaked" }), "utf8");
    fs.writeFileSync(path.join(ctx1.userData, "secrets.json"), JSON.stringify({ secret: "never" }), "utf8");
    fs.mkdirSync(path.join(ctx1.userData, "skills", "audit"), { recursive: true });
    fs.writeFileSync(path.join(ctx1.userData, "skills", "audit", "SKILL.md"), "# Audit\n", "utf8");

    const exported = syncExportBundle(ctx1, "secret-pass");
    expect(exported).not.toContain("leaked");
    expect(exported).not.toContain("never");

    const res = syncImportBundle(ctx2, exported, "secret-pass");
    expect(res.settingsApplied).toBe(true);
    expect(res.skillsRestored).toBe(1);
    const importedSettings = JSON.parse(fs.readFileSync(path.join(ctx2.userData, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(importedSettings.theme).toBe("aurora");
    expect(importedSettings.apiKey).toBeUndefined();
    expect(fs.existsSync(path.join(ctx2.userData, "secrets.json"))).toBe(false);
  });
});
