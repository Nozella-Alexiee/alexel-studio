import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getSecret, setSafeStorage } from "../secrets";
import type { Ctx } from "../util";
import { saveGlobalMcpServers, type McpServerConfig } from "./mcp";
import {
  canonicalMcpResourceUrl,
  discoverMcpOAuth,
  getMcpOAuthAccessToken,
  getMcpOAuthStatus,
  handleMcpOAuthUriCallback,
  mcpOAuthSecretKey,
  parseWwwAuthenticate,
  revokeMcpOAuthToken,
  startMcpOAuthFlow,
} from "./mcpOAuth";

const temps: string[] = [];

function makeCtx(): { ctx: Ctx; userData: string } {
  const userData = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-mcpoauth-")));
  temps.push(userData);
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [] }), "utf8");
  return {
    userData,
    ctx: {
      userData,
      windowId: 7,
      emit: () => {},
      trash: async (p) => fs.rmSync(p, { recursive: true, force: true }),
      reveal: () => {},
    },
  };
}

function enableMockKeychain() {
  setSafeStorage({
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (b) => {
      const str = b.toString("utf8");
      if (!str.startsWith("enc:")) throw new Error("bad ciphertext");
      return str.slice(4);
    },
  });
}

afterEach(() => {
  setSafeStorage(null);
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("MCP OAuth 2.1 (RFC 9728 + RFC 8414 + DCR RFC 7591 + PKCE S256 + RFC 8707)", () => {
  it("parses WWW-Authenticate Bearer parameters and canonicalizes resource URLs", () => {
    const parsed = parseWwwAuthenticate(
      'Bearer realm="mcp", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="mcp:read mcp:write"'
    );
    expect(parsed.scheme).toBe("Bearer");
    expect(parsed.resourceMetadataUrl).toBe("https://mcp.example.com/.well-known/oauth-protected-resource");
    expect(parsed.scope).toBe("mcp:read mcp:write");

    expect(canonicalMcpResourceUrl("https://MCP.EXAMPLE.COM:443/api/mcp/#frag")).toBe("https://mcp.example.com/api/mcp");
    expect(canonicalMcpResourceUrl("http://127.0.0.1:8080/mcp/")).toBe("http://127.0.0.1:8080/mcp");
  });

  it("executes full RFC 9728 -> RFC 8414 -> DCR -> PKCE S256 -> RFC 8707 flow, stores encrypted in secrets.ts (never mcp.json), binds audience, and auto-refreshes", async () => {
    enableMockKeychain();
    const { ctx, userData } = makeCtx();

    let registeredClientId = "";
    let issuedCode = "";
    let expectedCodeChallenge = "";
    let expectedRedirectUri = "";
    let expectedResource = "";
    let tokenCounter = 0;
    let refreshCount = 0;
    const revokedTokens: string[] = [];

    const authSrv = http.createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(authSrv.address() as { port: number }).port}`;

      // RFC 9728 Protected Resource Metadata
      if (u.pathname === "/.well-known/oauth-protected-resource/mcp" || u.pathname === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: `${base}/mcp`,
            authorization_servers: [base],
            scopes_supported: ["mcp:read", "mcp:tools"],
          })
        );
        return;
      }

      // RFC 8414 Authorization Server Metadata
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: base,
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            registration_endpoint: `${base}/register`,
            revocation_endpoint: `${base}/revoke`,
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["mcp:read", "mcp:tools"],
          })
        );
        return;
      }

      // RFC 7591 Dynamic Client Registration
      if (u.pathname === "/register" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { redirect_uris?: string[] };
          registeredClientId = "dcr-client-42";
          expectedRedirectUri = body.redirect_uris?.[0] ?? "";
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ client_id: registeredClientId }));
        });
        return;
      }

      // Token endpoint (authorization_code & refresh_token)
      if (u.pathname === "/token" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const grantType = form.get("grant_type");
          const resource = form.get("resource");
          if (resource !== expectedResource) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_target" }));
            return;
          }
          if (grantType === "authorization_code") {
            const code = form.get("code");
            const verifier = form.get("code_verifier") ?? "";
            const computed = createHash("sha256").update(verifier).digest("base64url");
            if (code !== issuedCode || computed !== expectedCodeChallenge || form.get("client_id") !== registeredClientId) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "invalid_grant" }));
              return;
            }
            tokenCounter++;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                access_token: `atk-initial-${tokenCounter}`,
                refresh_token: "rtk-1",
                token_type: "Bearer",
                // Expire in 10 seconds (within 60s refresh buffer) to exercise auto-refresh below!
                expires_in: 10,
                scope: "mcp:read mcp:tools",
              })
            );
            return;
          }
          if (grantType === "refresh_token") {
            if (form.get("refresh_token") !== "rtk-1") {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "invalid_grant" }));
              return;
            }
            refreshCount++;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                access_token: `atk-refreshed-${refreshCount}`,
                refresh_token: "rtk-2",
                token_type: "Bearer",
                expires_in: 3600,
                scope: "mcp:read mcp:tools",
              })
            );
            return;
          }
          res.writeHead(400);
          res.end();
        });
        return;
      }

      if (u.pathname === "/revoke" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          revokedTokens.push(form.get("token") ?? "");
          res.writeHead(200);
          res.end();
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => authSrv.listen(0, "127.0.0.1", r));
    const { port } = authSrv.address() as { port: number };
    const mcpUrl = `http://127.0.0.1:${port}/mcp`;
    expectedResource = mcpUrl;

    try {
      // 1. Run full OAuth 2.1 flow with simulated browser redirect to ephemeral loopback listener
      const serverCfg: McpServerConfig = {
        id: "remote-a",
        name: "Remote A",
        transport: "http",
        enabled: true,
        scope: "global",
        url: mcpUrl,
        oauth: { enabled: true },
      };

      const oauthMeta = await startMcpOAuthFlow(ctx, serverCfg, {
        wwwAuthenticateHeader: `Bearer resource_metadata="http://127.0.0.1:${port}/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:tools"`,
        openUrl: async (authUrlStr) => {
          const authUrl = new URL(authUrlStr);
          expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
          expect(authUrl.searchParams.get("resource")).toBe(mcpUrl);
          expect(authUrl.searchParams.get("client_id")).toBe("dcr-client-42");
          expectedCodeChallenge = authUrl.searchParams.get("code_challenge") ?? "";
          const redirectUri = authUrl.searchParams.get("redirect_uri") ?? "";
          expect(redirectUri).toBe(expectedRedirectUri);
          const state = authUrl.searchParams.get("state") ?? "";
          issuedCode = "auth-code-xyz";
          const cbRes = await fetch(`${redirectUri}?code=${issuedCode}&state=${encodeURIComponent(state)}`);
          expect(cbRes.status).toBe(200);
        },
      });

      expect(oauthMeta.enabled).toBe(true);
      expect(oauthMeta.clientId).toBe("dcr-client-42");
      expect(oauthMeta.scopes).toEqual(["mcp:read", "mcp:tools"]);

      // 2. Verify token is encrypted in secrets.json and NEVER persisted plaintext in mcp.json
      await saveGlobalMcpServers(ctx, [{ ...serverCfg, oauth: oauthMeta }]);
      const mcpJsonRaw = fs.readFileSync(path.join(userData, "mcp.json"), "utf8");
      expect(mcpJsonRaw).not.toContain("atk-initial");
      expect(mcpJsonRaw).not.toContain("rtk-1");

      const secretsJsonRaw = fs.readFileSync(path.join(userData, "secrets.json"), "utf8");
      expect(secretsJsonRaw).not.toContain("atk-initial"); // encrypted base64, not plaintext
      const decrypted = getSecret(ctx, mcpOAuthSecretKey("global", "remote-a"));
      expect(decrypted).toContain("atk-initial-1");

      // 3. RFC 8707 audience binding: token for server A must NEVER be returned for server B!
      const otherServer: McpServerConfig = {
        ...serverCfg,
        url: `http://127.0.0.1:${port}/other-server`,
      };
      expect(await getMcpOAuthAccessToken(ctx, otherServer)).toBeNull();
      expect(getMcpOAuthStatus(ctx, otherServer).resourceMatches).toBe(false);
      expect(getMcpOAuthStatus(ctx, otherServer).connected).toBe(false);

      // 4. Auto-refresh: initial token had expires_in=10s (within 60s refresh buffer), so getMcpOAuthAccessToken refreshes it!
      const token = await getMcpOAuthAccessToken(ctx, serverCfg);
      expect(token).toBe("atk-refreshed-1");
      expect(refreshCount).toBe(1);

      // Subsequent call uses fresh non-expiring token without refreshing again
      const cached = await getMcpOAuthAccessToken(ctx, serverCfg);
      expect(cached).toBe("atk-refreshed-1");
      expect(refreshCount).toBe(1);

      const status = getMcpOAuthStatus(ctx, serverCfg);
      expect(status.connected).toBe(true);
      expect(status.resourceMatches).toBe(true);
      expect(status.hasRefreshToken).toBe(true);

      // 5. Revoke clears Keychain and hits revocation_endpoint
      await revokeMcpOAuthToken(ctx, "remote-a", "global");
      expect(revokedTokens).toEqual(["rtk-2"]);
      expect(getSecret(ctx, mcpOAuthSecretKey("global", "remote-a"))).toBeNull();
      expect(getMcpOAuthStatus(ctx, serverCfg).connected).toBe(false);
    } finally {
      await new Promise<void>((r) => authSrv.close(() => r()));
    }
  });

  it("supports alexel://oauth/mcp-callback URI correlation and rejects mismatched RFC 9728 resource or missing S256", async () => {
    enableMockKeychain();
    const { ctx } = makeCtx();

    let mode: "ok" | "bad-resource" | "no-s256" = "bad-resource";
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
      if (u.pathname === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: mode === "bad-resource" ? "https://wrong.example.com/mcp" : `${base}/mcp`,
            authorization_servers: [base],
          })
        );
        return;
      }
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: base,
            authorization_endpoint: `${base}/auth`,
            token_endpoint: `${base}/token`,
            code_challenge_methods_supported: mode === "no-s256" ? ["plain"] : ["S256"],
          })
        );
        return;
      }
      if (u.pathname === "/token" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: "uri-mode-token", token_type: "Bearer", expires_in: 3600 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as { port: number };
    const mcpUrl = `http://127.0.0.1:${port}/mcp`;

    try {
      // Mismatched resource must fail
      mode = "bad-resource";
      await expect(discoverMcpOAuth(mcpUrl)).rejects.toThrow(/tidak cocok/i);

      // Missing S256 must fail
      mode = "no-s256";
      await expect(discoverMcpOAuth(mcpUrl)).rejects.toThrow(/S256/i);

      // Reject non-HTTPS remote URLs
      await expect(discoverMcpOAuth("http://mcp.example.com/mcp", undefined, { lookup: async () => [{ address: "93.184.216.34", family: 4 }] })).rejects.toThrow(/HTTPS/i);

      // Valid URI redirectMode with handleMcpOAuthUriCallback
      mode = "ok";
      const serverCfg: McpServerConfig = {
        id: "uri-srv",
        name: "URI MCP",
        transport: "http",
        enabled: true,
        scope: "global",
        url: mcpUrl,
        oauth: { enabled: true, clientId: "static-cid", redirectMode: "uri" },
      };

      const meta = await startMcpOAuthFlow(ctx, serverCfg, {
        openUrl: (authUrlStr) => {
          const u = new URL(authUrlStr);
          expect(u.searchParams.get("redirect_uri")).toBe("alexel://oauth/mcp-callback");
          const state = u.searchParams.get("state") ?? "";
          // Unmatched state returns false
          expect(handleMcpOAuthUriCallback("alexel://oauth/mcp-callback?code=x&state=wrong")).toBe(false);
          // Matched state completes flow
          expect(handleMcpOAuthUriCallback(`alexel://oauth/mcp-callback?code=uri-code-1&state=${encodeURIComponent(state)}`)).toBe(true);
        },
      });
      expect(meta.redirectMode).toBe("uri");
      expect(await getMcpOAuthAccessToken(ctx, serverCfg)).toBe("uri-mode-token");
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
