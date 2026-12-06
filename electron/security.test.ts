import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { saveProjectMcpServers } from "./agents/mcp";
import { clearSecurityAudit, getSecurityStatus, listSecurityAudit, recordSecurityAudit } from "./security";
import type { Ctx } from "./util";

const dirs: string[] = [];
function makeCtx(): { ctx: Ctx; ud: string; ws: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-sec-"));
  dirs.push(base);
  const ud = path.join(base, "userData");
  const ws = path.join(base, "workspace");
  fs.mkdirSync(ud, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  return {
    ud,
    ws,
    ctx: { userData: ud, emit: () => {}, windowId: 1, trash: async () => {}, reveal: () => {} },
  };
}

afterEach(() => {
  delete process.env.ALEXEL_UPDATE_PUBKEY;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("security center & audit log", () => {
  it("records, bounds to 200, sanitizes, and clears audit entries", () => {
    const { ctx } = makeCtx();
    const first = recordSecurityAudit(ctx, {
      category: "trust",
      action: "trust_workspace\nline",
      target: "/tmp/proj",
      decision: "allowed",
      detail: "ok",
    });
    expect(first.action).toBe("trust_workspace line");
    for (let i = 0; i < 210; i++) {
      recordSecurityAudit(ctx, { category: "mcp", action: `act-${i}`, target: `t-${i}`, decision: "info" });
    }
    const entries = listSecurityAudit(ctx, 250);
    expect(entries.length).toBe(200);
    expect(entries[0].action).toBe("act-209");

    clearSecurityAudit(ctx);
    expect(listSecurityAudit(ctx)).toEqual([]);
  });

  it("blocks project MCP saves and hides project MCP servers for untrusted workspaces", async () => {
    const { ctx, ud, ws } = makeCtx();
    fs.mkdirSync(path.join(ws, ".alexel"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, ".alexel", "mcp.json"),
      JSON.stringify({ servers: [{ id: "srv1", name: "Srv", transport: "stdio", command: "echo", enabled: true }] })
    );
    fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ trustedFolders: [], trustedExts: ["pub.ext"] }));

    const blocked = getSecurityStatus(ctx, ws);
    expect(blocked.currentRootTrusted).toBe(false);
    expect(blocked.mcp.projectHasFile).toBe(true);
    expect(blocked.mcp.project).toEqual([]);
    expect(blocked.trustedExts).toEqual(["pub.ext"]);

    await expect(saveProjectMcpServers(ws, [{ id: "x", name: "X", transport: "stdio", command: "node", enabled: true }], ctx)).rejects.toThrow();
    expect(listSecurityAudit(ctx)[0]?.decision).toBe("denied");

    fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ trustedFolders: [ws], trustedExts: ["pub.ext"] }));
    const allowed = getSecurityStatus(ctx, ws);
    expect(allowed.currentRootTrusted).toBe(true);
    expect(allowed.mcp.project.length).toBe(1);

    const saved = await saveProjectMcpServers(ws, [{ id: "srv2", name: "Srv2", transport: "stdio", command: "node", enabled: true }], ctx);
    expect(saved.length).toBe(1);
    expect(listSecurityAudit(ctx)[0]?.decision).toBe("allowed");
  });

  it("reports Ed25519 updater key status & fingerprint when ALEXEL_UPDATE_PUBKEY is set", () => {
    const { ctx } = makeCtx();
    expect(getSecurityStatus(ctx).updater.ed25519Configured).toBe(false);
    const { publicKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    process.env.ALEXEL_UPDATE_PUBKEY = publicKey;
    const status = getSecurityStatus(ctx);
    expect(status.updater.sha512).toBe(true);
    expect(status.updater.ed25519Configured).toBe(true);
    expect(status.updater.pubKeyFingerprint).toHaveLength(16);
  });
});
