import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getVersion: () => "0.3.0-beta.1", getAppPath: () => process.cwd() },
}));

const root = path.resolve(__dirname, "..");

describe("Alexel Studio Pro — Monaco & Electron total audit invariants", () => {
  it("isolates package identity, version, releaseChannel, protocol, and allowScripts for Electron 45", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      version: string;
      releaseChannel?: string;
      overrides?: Record<string, string>;
      allowScripts?: Record<string, boolean>;
      build: { appId: string; productName: string; protocols: { schemes: string[] }[] };
    };
    const installedElectron = JSON.parse(fs.readFileSync(path.join(root, "node_modules/electron/package.json"), "utf8")) as { version: string };

    expect(pkg.version).toBe("0.3.0-beta.1");
    expect(pkg.releaseChannel).toBe("pro");
    expect(pkg.build.appId).toBe("dev.alexel.studio.pro");
    expect(pkg.build.productName).toBe("Alexel Studio Pro");
    expect(pkg.build.protocols.flatMap((p) => p.schemes)).toContain("alexel-pro");
    expect(pkg.allowScripts?.[`electron@${installedElectron.version}`]).toBe(true);
    expect(pkg.overrides?.dompurify).toBeTruthy();
  });

  it("hardens app:// scheme privileges, static-asset 404 handling, and alexel-pro deep-link routing in main.ts", () => {
    const mainSrc = fs.readFileSync(path.join(root, "electron/main.ts"), "utf8");
    expect(mainSrc).toMatch(/scheme:\s*"app"[^}]*corsEnabled:\s*true[^}]*stream:\s*true/);
    expect(mainSrc).toContain('return new Response("Not found", {');
    expect(mainSrc).toContain('proto !== "alexel-pro:" && proto !== "alexel:"');
    expect(mainSrc).toContain('app.setAsDefaultProtocolClient("alexel-pro"');

    const oauthSrc = fs.readFileSync(path.join(root, "electron/agents/mcpOAuth.ts"), "utf8");
    expect(oauthSrc).toContain('u.protocol !== "alexel:" && u.protocol !== "alexel-pro:"');
  });

  it("isolates Pro update channel tags strictly from stable v5.x releases", async () => {
    const { releaseChannel, stripChannelTag } = await import("./update");
    expect(releaseChannel()).toBe("pro");
    expect(stripChannelTag("v5.6.2", "pro")).toBeNull();
    expect(stripChannelTag("pro-v0.3.0-beta.2", "pro")).toBe("0.3.0-beta.2");
    expect(stripChannelTag("pro-v0.3.0-beta.2", "stable")).toBeNull();
  });
});
