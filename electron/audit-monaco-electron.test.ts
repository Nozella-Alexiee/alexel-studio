import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getVersion: () => "5.7.0", getAppPath: () => process.cwd() },
}));

const root = path.resolve(__dirname, "..");

describe("Alexel Studio v5.7.0 — Monaco & Electron total audit invariants", () => {
  it("uses stable v5.7.0 identity, releaseChannel, protocol, and allowScripts for Electron 45", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      version: string;
      releaseChannel?: string;
      overrides?: Record<string, string>;
      allowScripts?: Record<string, boolean>;
      build: { appId: string; productName: string; protocols: { schemes: string[] }[] };
    };
    const installedElectron = JSON.parse(fs.readFileSync(path.join(root, "node_modules/electron/package.json"), "utf8")) as { version: string };
    const schemes = pkg.build.protocols.flatMap((p) => p.schemes);

    expect(pkg.version).toBe("5.7.0");
    expect(pkg.releaseChannel).toBe("stable");
    expect(pkg.build.appId).toBe("dev.alexel.studio");
    expect(pkg.build.productName).toBe("Alexel Studio");
    expect(schemes).toContain("alexel");
    expect(schemes).not.toContain("alexel-pro");
    expect(pkg.allowScripts?.[`electron@${installedElectron.version}`]).toBe(true);
    expect(pkg.overrides?.dompurify).toBeTruthy();
  });

  it("hardens app:// scheme privileges, static-asset 404 handling, and strict alexel:// deep-link routing", () => {
    const mainSrc = fs.readFileSync(path.join(root, "electron/main.ts"), "utf8");
    expect(mainSrc).toMatch(/scheme:\s*"app"[^}]*corsEnabled:\s*true[^}]*stream:\s*true/);
    expect(mainSrc).toContain('return new Response("Not found", {');
    expect(mainSrc).toContain('if (proto !== "alexel:")');
    expect(mainSrc).toContain('app.setAsDefaultProtocolClient("alexel"');
    expect(mainSrc).not.toContain("alexel-pro");

    const oauthSrc = fs.readFileSync(path.join(root, "electron/agents/mcpOAuth.ts"), "utf8");
    expect(oauthSrc).toContain('if (u.protocol !== "alexel:") return false;');

    const storeSrc = fs.readFileSync(path.join(root, "electron/store.ts"), "utf8");
    expect(storeSrc).not.toContain('"Alexel Studio"');
    expect(storeSrc).not.toContain('"alexel-studio"');
  });

  it("runs stable update channel and rejects pro-v* cross-channel tags", async () => {
    const { releaseChannel, stripChannelTag } = await import("./update");
    expect(releaseChannel()).toBe("stable");
    expect(stripChannelTag("v5.7.0", "stable")).toBe("v5.7.0");
    expect(stripChannelTag("pro-v0.3.0-beta.2", "stable")).toBeNull();
    expect(stripChannelTag("v5.7.0", "pro")).toBeNull();
    expect(stripChannelTag("pro-v0.3.0-beta.2", "pro")).toBe("0.3.0-beta.2");
  });
});
