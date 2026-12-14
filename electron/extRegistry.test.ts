import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALEXEL_USER_AGENT,
  assertAllowedRegistryUrl,
  assertAllowedVsixDns,
  assertAllowedVsixUrl,
  DEFAULT_EXT_REGISTRY,
  fetchWithSafeRedirects,
  isBlockedMetadataHost,
  isBlockedVsMarketplaceHost,
  isExtAutoCheckUpdates,
  isExtOfflineMode,
  isLoopbackHost,
  isPrivateLanIp,
  listExtRegistries,
  MICROSOFT_MARKETPLACE_BLOCK_MSG,
  registryHeaders,
  resolveExtAssetBaseUrl,
  resolveRegistries,
  saveExtRegistries,
  type ExtRegistryConfig,
} from "./extRegistry";
import { setSecret } from "./secrets";
import type { Ctx } from "./util";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-reg-")));
const ctxFor = (userData: string) => ({ userData }) as unknown as Ctx;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extRegistry: legal Microsoft Marketplace ToS block & URL guardrails", () => {
  it("blocks marketplace.visualstudio.com and *.vsassets.io in both registry and VSIX validators", () => {
    const blocked = [
      "https://marketplace.visualstudio.com/_apis/public/gallery",
      "https://marketplace.visualstudio.com../_apis/public/gallery",
      "https://sub.marketplace.visualstudio.com.../api",
      "https://sub.marketplace.visualstudio.com/api",
      "https://gallery.vsassets.io/items",
      "https://gallery.vsassets.io../items",
      "https://ms-python.gallerycdn.vsassets.io/extensions/ms-python/pylance/1.0/pkg.vsix",
      "https://vsassets.io/file.vsix",
    ];
    for (const url of blocked) {
      expect(isBlockedVsMarketplaceHost(new URL(url).hostname)).toBe(true);
      expect(() => assertAllowedRegistryUrl(url)).toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);
      expect(() => assertAllowedVsixUrl(url)).toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);
    }
  });

  it("enforces HTTPS while allowing loopback HTTP for local development/testing", () => {
    expect(assertAllowedRegistryUrl("https://open-vsx.org/api").origin).toBe("https://open-vsx.org");
    expect(assertAllowedRegistryUrl("http://127.0.0.1:4567/api").origin).toBe("http://127.0.0.1:4567");
    expect(assertAllowedRegistryUrl("http://localhost:8080/api").origin).toBe("http://localhost:8080");
    expect(() => assertAllowedRegistryUrl("http://open-vsx.org/api")).toThrow(/https:\/\//);
    expect(() => assertAllowedVsixUrl("http://releases.example.com/pkg.vsix")).toThrow(/https:\/\//);
    expect(() => assertAllowedRegistryUrl("https://user:pass@open-vsx.org/api")).toThrow(/kredensial/);
  });

  it("blocks cloud metadata and private LAN targets on direct .vsix URLs", () => {
    const metadataUrls = [
      "https://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://100.100.100.200/latest/meta-data/",
      "https://0.0.0.0/pkg.vsix",
      "https://[fd00:ec2::254]/latest/meta-data/",
      "https://[fe80::1]/pkg.vsix",
      "https://[::ffff:169.254.169.254]/pkg.vsix",
      "https://[::a9fe:a9fe]/pkg.vsix",
      "https://[64:ff9b::169.254.169.254]/pkg.vsix",
      "https://[64:ff9b::a9fe:a9fe]/pkg.vsix",
      "https://[0:0:0:0:0:ffff:169.254.169.254]/pkg.vsix",
    ];
    for (const url of metadataUrls) {
      expect(isBlockedMetadataHost(new URL(url).hostname)).toBe(true);
      expect(() => assertAllowedVsixUrl(url)).toThrow(/SSRF/i);
      expect(() => assertAllowedRegistryUrl(url)).toThrow(/SSRF/i);
    }

    const privateLanUrls = [
      "https://10.0.0.5/pkg.vsix",
      "https://172.16.10.2/pkg.vsix",
      "https://192.168.1.50/pkg.vsix",
      "https://100.64.0.1/pkg.vsix",
      "https://[fc00::1]/pkg.vsix",
      "https://[::ffff:10.0.0.1]/pkg.vsix",
      "https://[::0a00:0001]/pkg.vsix",
      "https://[64:ff9b::10.0.0.1]/pkg.vsix",
    ];
    for (const url of privateLanUrls) {
      expect(isPrivateLanIp(new URL(url).hostname)).toBe(true);
      expect(() => assertAllowedVsixUrl(url)).toThrow(/SSRF|privat/i);
    }
    expect(isLoopbackHost("64:ff9b::127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::7f00:1")).toBe(true);
    // Self-hosted registries on corporate LAN are still allowed over HTTPS
    expect(assertAllowedRegistryUrl("https://10.0.0.5/api").origin).toBe("https://10.0.0.5");
  });

  it("P1-6: fails CLOSED when DNS lookup fails or returns empty for non-IP hostnames", async () => {
    await expect(
      assertAllowedVsixDns("nonexistent.invalid", {
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      })
    ).rejects.toThrow(/gagal menyelesaikan DNS/i);
    await expect(
      assertAllowedVsixDns("empty.invalid", {
        lookup: async () => [],
      })
    ).rejects.toThrow(/DNS tidak mengembalikan alamat/i);
  });
});

describe("extRegistry: redirect loop SSRF and header stripping", () => {
  it("blocks redirect hops to Microsoft Marketplace, trailing-dot bypass, metadata IPs, private LAN, and public->loopback", async () => {
    const badTargets = [
      "https://marketplace.visualstudio.com/evil.vsix",
      "https://marketplace.visualstudio.com../evil.vsix",
      "https://ms-python.gallerycdn.vsassets.io/evil.vsix",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::a9fe:a9fe]/latest/meta-data/",
      "https://[64:ff9b::169.254.169.254]/latest/meta-data/",
      "https://10.0.0.2/internal.vsix",
      "http://127.0.0.1:9999/secret",
    ];
    for (const target of badTargets) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 302, headers: { location: target } }))
      );
      await expect(fetchWithSafeRedirects("https://releases.example.test/pkg.vsix", { checkDns: false })).rejects.toThrow();
    }
  });

  it("caps redirects at 5 hops and strips Authorization and Cookie cross-origin", async () => {
    let seenAuthOnSecondOrigin: string | null = "unset";
    let seenCookieOnSecondOrigin: string | null = "unset";
    let hop = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { headers?: Headers }) => {
        hop++;
        if (url.startsWith("https://origin-a.example.test/")) {
          expect(init?.headers?.get("authorization")).toBe("Bearer secret-token");
          expect(init?.headers?.get("cookie")).toBe("session=abc");
          expect(init?.headers?.get("user-agent")).toBe(ALEXEL_USER_AGENT);
          return new Response(null, { status: 302, headers: { location: "https://origin-b.example.test/final.vsix" } });
        }
        seenAuthOnSecondOrigin = init?.headers?.get("authorization") ?? null;
        seenCookieOnSecondOrigin = init?.headers?.get("cookie") ?? null;
        return new Response("ok", { status: 200 });
      })
    );
    const res = await fetchWithSafeRedirects("https://origin-a.example.test/start.vsix", {
      headers: { Authorization: "Bearer secret-token", Cookie: "session=abc" },
      checkDns: false,
    });
    expect(res.status).toBe(200);
    expect(hop).toBe(2);
    expect(seenAuthOnSecondOrigin).toBeNull();
    expect(seenCookieOnSecondOrigin).toBeNull();

    // Exceeding 5 hops fails
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const n = Number(new URL(url).searchParams.get("n") ?? "0") + 1;
        return new Response(null, { status: 302, headers: { location: `https://origin-a.example.test/r?n=${n}` } });
      })
    );
    await expect(fetchWithSafeRedirects("https://origin-a.example.test/r?n=0", { checkDns: false })).rejects.toThrow(/maksimal 5/i);
  });

  it("follows valid local loopback redirect on a real HTTP server", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/start.vsix") {
        res.writeHead(302, { Location: "/real.vsix" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end("vsix-bytes");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as { port: number };
    try {
      const r = await fetchWithSafeRedirects(`http://127.0.0.1:${addr.port}/start.vsix`);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe("vsix-bytes");
    } finally {
      server.close();
    }
  });
});

describe("extRegistry: persistence, resolution, headers, and settings flags", () => {
  it("defaults to openvsx-public and persists custom registries without clobbering settings.json", () => {
    const ud = tmp();
    const ctx = ctxFor(ud);
    fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ trustedFolders: ["/work"], extOfflineMode: false }));

    expect(listExtRegistries(ctx)).toEqual([DEFAULT_EXT_REGISTRY]);
    expect(isExtOfflineMode(ctx)).toBe(false);
    expect(isExtAutoCheckUpdates(ctx)).toBe(false);

    const custom: ExtRegistryConfig[] = [
      DEFAULT_EXT_REGISTRY,
      {
        id: "corp-mirror",
        name: "Corp OpenVSX",
        kind: "openvsx-selfhosted",
        apiBaseUrl: "https://openvsx.corp.internal/api/",
        enabled: true,
        priority: 10,
        trustLevel: "private-verified",
        requireSha256: true,
        authSecretKey: "ext-reg:corp-mirror",
        federateUpstream: true,
      },
    ];
    const saved = saveExtRegistries(ctx, custom);
    expect(saved.map((r) => r.id)).toEqual(["corp-mirror", "openvsx-public"]);
    expect(saved[0].apiBaseUrl).toBe("https://openvsx.corp.internal/api");

    const disk = JSON.parse(fs.readFileSync(path.join(ud, "settings.json"), "utf8"));
    expect(disk.trustedFolders).toEqual(["/work"]);
    expect(resolveRegistries(ctx).map((r) => r.id)).toEqual(["corp-mirror", "openvsx-public"]);
    expect(resolveRegistries(ctx, "openvsx-public").map((r) => r.id)).toEqual(["openvsx-public"]);

    // Rejects saving Microsoft Marketplace URL
    expect(() =>
      saveExtRegistries(ctx, [
        {
          ...DEFAULT_EXT_REGISTRY,
          id: "ms",
          apiBaseUrl: "https://marketplace.visualstudio.com/_apis",
        },
      ])
    ).toThrow(MICROSOFT_MARKETPLACE_BLOCK_MSG);
  });

  it("builds neutral telemetry-free headers with optional Keychain Bearer token and asset base URL", () => {
    const ud = tmp();
    const ctx = ctxFor(ud);
    setSecret(ctx, "ext-reg:corp", "my-corp-token");
    const reg: ExtRegistryConfig = {
      id: "corp",
      name: "Corp",
      kind: "openvsx-selfhosted",
      apiBaseUrl: "https://openvsx.corp.internal/api",
      enabled: true,
      priority: 10,
      trustLevel: "private-verified",
      requireSha256: true,
      authSecretKey: "ext-reg:corp",
    };
    const headers = registryHeaders(ctx, reg);
    expect(headers["User-Agent"]).toBe(ALEXEL_USER_AGENT);
    expect(headers.Authorization).toBe("Bearer my-corp-token");
    expect(Object.keys(headers).some((k) => /machine|host|telemetry|uuid/i.test(k))).toBe(false);
    expect(resolveExtAssetBaseUrl(reg, "pub", "my-ext", "1.2.3")).toBe(
      "https://openvsx.corp.internal/api/pub/my-ext/1.2.3/file/"
    );
    setSecret(ctx, "ext-reg:corp", null);
  });
});
