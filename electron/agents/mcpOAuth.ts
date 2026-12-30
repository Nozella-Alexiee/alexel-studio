// Full OAuth 2.1 client for Remote MCP servers:
// RFC 9728 (Protected Resource Metadata), RFC 8414 (Authorization Server Metadata),
// RFC 7591 (Dynamic Client Registration), RFC 7636 (PKCE S256), and RFC 8707 (Resource Indicators).
// Tokens are stored exclusively encrypted via OS Keychain (`secrets.ts`), never in plaintext `mcp.json`.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { getSecret, setSecret } from "../secrets";
import { recordSecurityAudit } from "../security";
import type { Ctx } from "../util";
import {
  assertSafeRemoteMcpUrl,
  isValidHttpUrl,
  type McpOAuthMeta,
  type McpScope,
  type McpServerConfig,
  type RemoteUrlCheckOpts,
} from "./mcpConfig";

export type { McpOAuthMeta };

const OAUTH_USER_AGENT = "AlexelStudio/5.0.0";
const OAUTH_HTTP_TIMEOUT_MS = 15_000;
const OAUTH_DEFAULT_FLOW_TIMEOUT_MS = 3 * 60_000;
const OAUTH_REFRESH_BUFFER_MS = 60_000;
const ALEXEL_OAUTH_CALLBACK_URI = "alexel://oauth/mcp-callback";

export interface WwwAuthenticateParams {
  scheme?: string;
  resourceMetadataUrl?: string;
  scope?: string;
  error?: string;
  errorDescription?: string;
}

export interface McpOAuthDiscovery {
  resource: string;
  resourceMetadataUrl: string;
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  scopesSupported: string[];
  codeChallengeMethodsSupported: string[];
}

export interface StoredMcpOAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType: string;
  resource: string;
  scope?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  clientId?: string;
  authorizationServer?: string;
  resourceMetadataUrl?: string;
}

export interface McpOAuthStatus {
  connected: boolean;
  expired: boolean;
  hasRefreshToken: boolean;
  resourceMatches: boolean;
  expiresAt?: number;
  scope?: string;
  authorizationServer?: string;
  clientId?: string;
  accountLabel?: string;
}

export interface DiscoverMcpOAuthOpts extends RemoteUrlCheckOpts {
  allowLocalNetwork?: boolean;
  resourceMetadataUrl?: string;
  authorizationServer?: string;
}

export interface StartMcpOAuthFlowOpts extends DiscoverMcpOAuthOpts {
  wwwAuthenticateHeader?: string;
  scopes?: string[];
  redirectMode?: "loopback" | "uri";
  timeoutMs?: number;
  openUrl?: (url: string) => void | Promise<void>;
}

/** Build the Keychain key for an MCP server's OAuth token bundle. */
export function mcpOAuthSecretKey(scope: McpScope | undefined, serverId: string): string {
  const s = scope === "project" ? "project" : "global";
  return `mcp-oauth:${s}:${serverId}`;
}

function mcpOAuthClientSecretKey(scope: McpScope | undefined, serverId: string): string {
  const s = scope === "project" ? "project" : "global";
  return `mcp-oauth-client:${s}:${serverId}`;
}

/**
 * Canonicalize an MCP server URL for RFC 8707 `resource` audience binding:
 * lowercase scheme/host, remove default port and fragment, trim trailing slash.
 */
export function canonicalMcpResourceUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  u.hash = "";
  const pathname = u.pathname.replace(/\/+$/, "");
  return `${u.origin}${pathname}${u.search}`;
}

/** Parse RFC 9728 / RFC 6750 `WWW-Authenticate` Bearer challenge parameters. */
export function parseWwwAuthenticate(header?: string | null): WwwAuthenticateParams {
  if (!header || typeof header !== "string") return {};
  const trimmed = header.trim();
  if (!trimmed) return {};

  const out: WwwAuthenticateParams = {};
  const bearerIdx = trimmed.search(/\bbearer\b/i);
  const section = bearerIdx >= 0 ? trimmed.slice(bearerIdx + 6) : trimmed;
  if (bearerIdx >= 0) out.scheme = "Bearer";

  const paramRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g;
  let m: RegExpExecArray | null;
  while ((m = paramRe.exec(section)) !== null) {
    const key = m[1].toLowerCase();
    const val = (m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3] ?? "").trim();
    if (key === "resource_metadata") out.resourceMetadataUrl = val;
    else if (key === "scope") out.scope = val;
    else if (key === "error") out.error = val;
    else if (key === "error_description") out.errorDescription = val;
  }
  return out;
}

async function safeOAuthFetch(
  url: string,
  init: RequestInit,
  allowLocalNetwork: boolean,
  checkOpts?: RemoteUrlCheckOpts
): Promise<Response> {
  await assertSafeRemoteMcpUrl(url, allowLocalNetwork, {
    ...checkOpts,
    requireHttpsExceptLoopback: true,
  });
  const headers: Record<string, string> = {
    "User-Agent": OAUTH_USER_AGENT,
    ...(init.headers as Record<string, string> | undefined),
  };
  return await fetch(url, {
    ...init,
    headers,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });
}

async function fetchJsonChecked(
  url: string,
  allowLocalNetwork: boolean,
  checkOpts?: RemoteUrlCheckOpts
): Promise<{ status: number; ok: boolean; data: Record<string, unknown> | null }> {
  const res = await safeOAuthFetch(url, { method: "GET", headers: { Accept: "application/json" } }, allowLocalNetwork, checkOpts);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, ok: false, data: null };
  }
  try {
    const parsed = (await res.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { status: res.status, ok: true, data: parsed as Record<string, unknown> };
    }
    return { status: res.status, ok: false, data: null };
  } catch {
    return { status: res.status, ok: false, data: null };
  }
}

/**
 * Discover OAuth 2.1 metadata for a Remote MCP server via:
 * 1) RFC 9728 Protected Resource Metadata (`WWW-Authenticate` `resource_metadata` or well-known fallback)
 * 2) RFC 8414 Authorization Server Metadata (with OIDC discovery fallback)
 */
export async function discoverMcpOAuth(
  serverUrl: string,
  wwwAuthenticateHeader?: string | null,
  opts?: DiscoverMcpOAuthOpts
): Promise<McpOAuthDiscovery> {
  const allowLocal = opts?.allowLocalNetwork === true;
  await assertSafeRemoteMcpUrl(serverUrl, allowLocal, {
    lookup: opts?.lookup,
    requireHttpsExceptLoopback: true,
  });
  const canonicalResource = canonicalMcpResourceUrl(serverUrl);
  const parsedServer = new URL(serverUrl);
  const challenge = parseWwwAuthenticate(wwwAuthenticateHeader);

  // 1. Build RFC 9728 candidate URLs
  const prmCandidates: string[] = [];
  if (challenge.resourceMetadataUrl && isValidHttpUrl(challenge.resourceMetadataUrl)) {
    prmCandidates.push(challenge.resourceMetadataUrl);
  } else if (opts?.resourceMetadataUrl && isValidHttpUrl(opts.resourceMetadataUrl)) {
    prmCandidates.push(opts.resourceMetadataUrl);
  } else {
    const cleanPath = parsedServer.pathname.replace(/\/+$/, "");
    if (cleanPath && cleanPath !== "/") {
      prmCandidates.push(`${parsedServer.origin}/.well-known/oauth-protected-resource${cleanPath}`);
    }
    prmCandidates.push(`${parsedServer.origin}/.well-known/oauth-protected-resource`);
  }

  let prmData: Record<string, unknown> | null = null;
  let prmUrlUsed = "";
  for (const cand of prmCandidates) {
    const hit = await fetchJsonChecked(cand, allowLocal, { lookup: opts?.lookup });
    if (hit.ok && hit.data) {
      prmData = hit.data;
      prmUrlUsed = cand;
      break;
    }
  }
  if (!prmData) {
    throw new Error("Gagal menemukan OAuth Protected Resource Metadata (RFC 9728) untuk server MCP.");
  }

  // Validate RFC 9728 `resource` matches canonical serverUrl
  const prmResource = typeof prmData.resource === "string" ? prmData.resource.trim() : "";
  if (!prmResource || !isValidHttpUrl(prmResource) || canonicalMcpResourceUrl(prmResource) !== canonicalResource) {
    throw new Error(
      `Protected Resource Metadata 'resource' (${prmResource || "kosong"}) tidak cocok dengan URL server MCP (${canonicalResource}).`
    );
  }

  const authServers = Array.isArray(prmData.authorization_servers)
    ? prmData.authorization_servers.filter((s): s is string => typeof s === "string" && isValidHttpUrl(s.trim())).map((s) => s.trim())
    : [];
  const authServer =
    (opts?.authorizationServer && authServers.includes(opts.authorizationServer) ? opts.authorizationServer : null) ??
    authServers[0] ??
    (opts?.authorizationServer && isValidHttpUrl(opts.authorizationServer) ? opts.authorizationServer : null);
  if (!authServer) {
    throw new Error("Protected Resource Metadata tidak menyertakan authorization_servers yang valid.");
  }

  await assertSafeRemoteMcpUrl(authServer, allowLocal, {
    lookup: opts?.lookup,
    requireHttpsExceptLoopback: true,
  });

  // 2. Fetch RFC 8414 Authorization Server Metadata (with OIDC fallback)
  const parsedAs = new URL(authServer);
  const asPath = parsedAs.pathname.replace(/\/+$/, "");
  const asCandidates: string[] = [];
  const pushUnique = (u: string) => {
    if (!asCandidates.includes(u)) asCandidates.push(u);
  };
  if (asPath && asPath !== "/") {
    pushUnique(`${parsedAs.origin}/.well-known/oauth-authorization-server${asPath}`);
    pushUnique(`${parsedAs.origin}/.well-known/openid-configuration${asPath}`);
    pushUnique(`${parsedAs.origin}${asPath}/.well-known/openid-configuration`);
  }
  pushUnique(`${parsedAs.origin}/.well-known/oauth-authorization-server`);
  pushUnique(`${parsedAs.origin}/.well-known/openid-configuration`);

  let asData: Record<string, unknown> | null = null;
  for (const cand of asCandidates) {
    const hit = await fetchJsonChecked(cand, allowLocal, { lookup: opts?.lookup });
    if (hit.ok && hit.data) {
      asData = hit.data;
      break;
    }
  }
  if (!asData) {
    throw new Error(`Gagal mengambil Authorization Server Metadata (RFC 8414) dari ${authServer}.`);
  }

  const authorizationEndpoint = typeof asData.authorization_endpoint === "string" ? asData.authorization_endpoint.trim() : "";
  const tokenEndpoint = typeof asData.token_endpoint === "string" ? asData.token_endpoint.trim() : "";
  const registrationEndpoint = typeof asData.registration_endpoint === "string" ? asData.registration_endpoint.trim() : undefined;
  const revocationEndpoint = typeof asData.revocation_endpoint === "string" ? asData.revocation_endpoint.trim() : undefined;

  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error("Authorization Server Metadata tidak lengkap (authorization_endpoint / token_endpoint kosong).");
  }
  await assertSafeRemoteMcpUrl(authorizationEndpoint, allowLocal, { lookup: opts?.lookup, requireHttpsExceptLoopback: true });
  await assertSafeRemoteMcpUrl(tokenEndpoint, allowLocal, { lookup: opts?.lookup, requireHttpsExceptLoopback: true });
  if (registrationEndpoint) {
    await assertSafeRemoteMcpUrl(registrationEndpoint, allowLocal, { lookup: opts?.lookup, requireHttpsExceptLoopback: true });
  }
  if (revocationEndpoint) {
    await assertSafeRemoteMcpUrl(revocationEndpoint, allowLocal, { lookup: opts?.lookup, requireHttpsExceptLoopback: true });
  }

  // OAuth 2.1 mandatory PKCE S256 verification
  const codeChallengeMethods = Array.isArray(asData.code_challenge_methods_supported)
    ? asData.code_challenge_methods_supported.filter((x): x is string => typeof x === "string")
    : [];
  if (!codeChallengeMethods.includes("S256")) {
    throw new Error("Authorization Server tidak mendukung PKCE S256 (wajib untuk OAuth 2.1).");
  }

  const prmScopes = Array.isArray(prmData.scopes_supported)
    ? prmData.scopes_supported.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const asScopes = Array.isArray(asData.scopes_supported)
    ? asData.scopes_supported.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const challengeScopes = challenge.scope ? challenge.scope.split(/\s+/).filter(Boolean) : [];
  const scopesSupported = challengeScopes.length ? challengeScopes : prmScopes.length ? prmScopes : asScopes;

  return {
    resource: canonicalResource,
    resourceMetadataUrl: prmUrlUsed,
    authorizationServer: canonicalMcpResourceUrl(authServer),
    authorizationEndpoint,
    tokenEndpoint,
    ...(registrationEndpoint ? { registrationEndpoint } : {}),
    ...(revocationEndpoint ? { revocationEndpoint } : {}),
    scopesSupported,
    codeChallengeMethodsSupported: codeChallengeMethods,
  };
}

// ---------------- Pending Callback Correlation (Loopback + alexel:// URI) ----------------

interface PendingOAuthFlow {
  state: string;
  serverId: string;
  scope: McpScope;
  winId?: number;
  resolve: (cb: { code: string; state: string }) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

const pendingFlows = new Map<string, PendingOAuthFlow>();

function safeEqualString(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Look up pending OAuth session metadata by CSRF `state` (for multi-window deep-link routing). */
export function getPendingMcpOAuthMeta(state: string): { winId?: number; serverId: string; scope: McpScope } | null {
  const hit = pendingFlows.get(state);
  return hit ? { winId: hit.winId, serverId: hit.serverId, scope: hit.scope } : null;
}

/** Handle deep-link callback `alexel://oauth/mcp-callback?code=...&state=...`. */
export function handleMcpOAuthUriCallback(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "alexel:" && u.protocol !== "alexel-pro:") return false;
  const host = u.hostname.toLowerCase();
  const pathname = u.pathname.replace(/\/+$/, "");
  if (host !== "oauth" || pathname !== "/mcp-callback") return false;

  const state = u.searchParams.get("state") ?? "";
  if (!state) return false;
  const pending = pendingFlows.get(state);
  if (!pending || !safeEqualString(pending.state, state)) return false;

  pendingFlows.delete(state);
  pending.cleanup();

  const err = u.searchParams.get("error");
  if (err) {
    const desc = u.searchParams.get("error_description") ?? "";
    pending.reject(new Error(`OAuth 2.1 ditolak (${err})${desc ? `: ${desc}` : "."}`));
    return true;
  }
  const code = u.searchParams.get("code") ?? "";
  if (!code) {
    pending.reject(new Error("Callback OAuth tidak menyertakan parameter 'code'."));
    return true;
  }
  pending.resolve({ code, state });
  return true;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}

async function startLoopbackCallbackServer(expectedState: string): Promise<{
  redirectUri: string;
  waitForCallback: (onRegistered: (resolve: (cb: { code: string; state: string }) => void, reject: (err: Error) => void) => void) => Promise<{ code: string; state: string }>;
  close: () => void;
}> {
  let resolveCb: ((cb: { code: string; state: string }) => void) | null = null;
  let rejectCb: ((err: Error) => void) | null = null;
  let closed = false;

  const server = http.createServer((req, res) => {
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (req.method !== "GET" || reqUrl.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const state = reqUrl.searchParams.get("state") ?? "";
    if (!state || !safeEqualString(state, expectedState)) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'" });
      res.end("<!doctype html><html><body><h3>Invalid OAuth state</h3></body></html>");
      return;
    }
    const error = reqUrl.searchParams.get("error");
    const errorDesc = reqUrl.searchParams.get("error_description") ?? "";
    const code = reqUrl.searchParams.get("code") ?? "";
    res.writeHead(error ? 400 : 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'",
      "Cache-Control": "no-store",
    });
    if (error) {
      res.end(`<!doctype html><html><body><h3>Authorization failed</h3><p>${escapeHtml(errorDesc || error)}</p></body></html>`);
      rejectCb?.(new Error(`OAuth 2.1 ditolak (${error})${errorDesc ? `: ${errorDesc}` : "."}`));
    } else if (!code) {
      res.end("<!doctype html><html><body><h3>Missing authorization code</h3></body></html>");
      rejectCb?.(new Error("Callback OAuth tidak menyertakan parameter 'code'."));
    } else {
      res.end("<!doctype html><html><body><h3>Alexel Studio — Connected</h3><p>You can safely close this tab.</p></body></html>");
      resolveCb?.({ code, state });
    }
    close();
  });

  const close = () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    server.close();
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  return {
    redirectUri,
    close,
    waitForCallback: (onRegistered) =>
      new Promise<{ code: string; state: string }>((resolve, reject) => {
        resolveCb = resolve;
        rejectCb = reject;
        onRegistered(resolve, reject);
      }),
  };
}

async function openExternalBrowser(url: string, customOpen?: (url: string) => void | Promise<void>): Promise<void> {
  if (customOpen) {
    await customOpen(url);
    return;
  }
  const electron = await import("electron");
  await electron.shell.openExternal(url);
}

async function registerDynamicClient(
  registrationEndpoint: string,
  redirectUri: string,
  allowLocalNetwork: boolean,
  checkOpts?: RemoteUrlCheckOpts
): Promise<{ clientId: string; clientSecret?: string }> {
  const res = await safeOAuthFetch(
    registrationEndpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_name: "Alexel Studio",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
    allowLocalNetwork,
    checkOpts
  );
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Dynamic Client Registration (RFC 7591) gagal (HTTP ${res.status})${detail ? `: ${detail}` : "."}`);
  }
  const data = (await res.json()) as { client_id?: unknown; client_secret?: unknown };
  const clientId = typeof data?.client_id === "string" ? data.client_id.trim() : "";
  if (!clientId) throw new Error("Dynamic Client Registration tidak mengembalikan client_id.");
  const clientSecret = typeof data?.client_secret === "string" && data.client_secret.trim() ? data.client_secret.trim() : undefined;
  return { clientId, clientSecret };
}

/**
 * Execute full OAuth 2.1 Authorization Code + PKCE (S256) + RFC 8707 flow for a Remote MCP server.
 * Persists encrypted tokens into OS Keychain (`mcp-oauth:<scope>:<serverId>`) and returns non-secret `McpOAuthMeta`.
 */
export async function startMcpOAuthFlow(
  ctx: Ctx,
  server: McpServerConfig,
  opts?: StartMcpOAuthFlowOpts
): Promise<McpOAuthMeta> {
  if (!server.url || !isValidHttpUrl(server.url)) {
    throw new Error("URL server Remote MCP tidak valid untuk OAuth 2.1.");
  }
  const scope: McpScope = server.scope === "project" ? "project" : "global";
  const allowLocal = opts?.allowLocalNetwork === true || server.allowLocalNetwork === true;
  const discovery = await discoverMcpOAuth(server.url, opts?.wwwAuthenticateHeader, {
    allowLocalNetwork: allowLocal,
    resourceMetadataUrl: opts?.resourceMetadataUrl ?? server.oauth?.resourceMetadataUrl,
    authorizationServer: opts?.authorizationServer ?? server.oauth?.authorizationServer,
    lookup: opts?.lookup,
  });

  const redirectMode = opts?.redirectMode ?? server.oauth?.redirectMode ?? "loopback";
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const state = randomBytes(24).toString("base64url");

  let loopback: Awaited<ReturnType<typeof startLoopbackCallbackServer>> | null = null;
  let redirectUri = ALEXEL_OAUTH_CALLBACK_URI;
  if (redirectMode === "loopback") {
    loopback = await startLoopbackCallbackServer(state);
    redirectUri = loopback.redirectUri;
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    pendingFlows.delete(state);
    loopback?.close();
  };

  try {
    // Resolve or dynamically register client_id (RFC 7591)
    let clientId = server.oauth?.clientId?.trim() || "";
    let clientSecret = getSecret(ctx, mcpOAuthClientSecretKey(scope, server.id)) ?? undefined;
    if (!clientId) {
      if (!discovery.registrationEndpoint) {
        throw new Error("Authorization Server tidak mendukung Dynamic Client Registration; masukkan Client ID secara manual.");
      }
      const dcr = await registerDynamicClient(discovery.registrationEndpoint, redirectUri, allowLocal, { lookup: opts?.lookup });
      clientId = dcr.clientId;
      if (dcr.clientSecret) {
        clientSecret = dcr.clientSecret;
        setSecret(ctx, mcpOAuthClientSecretKey(scope, server.id), dcr.clientSecret);
      }
    }

    const scopes = (opts?.scopes?.length ? opts.scopes : server.oauth?.scopes?.length ? server.oauth.scopes : discovery.scopesSupported).filter(Boolean);
    const authUrl = new URL(discovery.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("resource", discovery.resource);
    if (scopes.length) authUrl.searchParams.set("scope", scopes.join(" "));

    const timeoutMs = Math.max(1_000, opts?.timeoutMs ?? OAUTH_DEFAULT_FLOW_TIMEOUT_MS);
    const callbackPromise = loopback
      ? loopback.waitForCallback((resolve, reject) => {
          pendingFlows.set(state, { state, serverId: server.id, scope, winId: ctx.windowId, resolve, reject, cleanup });
          timeoutHandle = setTimeout(() => {
            cleanup();
            reject(new Error("Waktu otorisasi OAuth 2.1 habis (timeout)."));
          }, timeoutMs);
        })
      : new Promise<{ code: string; state: string }>((resolve, reject) => {
          pendingFlows.set(state, { state, serverId: server.id, scope, winId: ctx.windowId, resolve, reject, cleanup });
          timeoutHandle = setTimeout(() => {
            cleanup();
            reject(new Error("Waktu otorisasi OAuth 2.1 habis (timeout)."));
          }, timeoutMs);
        });

    callbackPromise.catch(() => {});
    await openExternalBrowser(authUrl.toString(), opts?.openUrl);
    const { code } = await callbackPromise;

    // Exchange authorization code at token_endpoint (with PKCE code_verifier & RFC 8707 resource)
    const form = new URLSearchParams();
    form.set("grant_type", "authorization_code");
    form.set("code", code);
    form.set("redirect_uri", redirectUri);
    form.set("client_id", clientId);
    form.set("code_verifier", codeVerifier);
    form.set("resource", discovery.resource);
    if (clientSecret) form.set("client_secret", clientSecret);

    const tokenRes = await safeOAuthFetch(
      discovery.tokenEndpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
      },
      allowLocal,
      { lookup: opts?.lookup }
    );
    if (!tokenRes.ok) {
      const detail = (await tokenRes.text().catch(() => "")).slice(0, 200);
      throw new Error(`Penukaran token OAuth 2.1 gagal (HTTP ${tokenRes.status})${detail ? `: ${detail}` : "."}`);
    }
    const tokenJson = (await tokenRes.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
      token_type?: unknown;
      scope?: unknown;
    };
    const accessToken = typeof tokenJson.access_token === "string" ? tokenJson.access_token.trim() : "";
    if (!accessToken) throw new Error("Server OAuth tidak mengembalikan access_token.");
    const refreshToken = typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.trim() ? tokenJson.refresh_token.trim() : undefined;
    const expiresIn = typeof tokenJson.expires_in === "number" && Number.isFinite(tokenJson.expires_in) ? tokenJson.expires_in : undefined;
    const expiresAt = expiresIn !== undefined ? Date.now() + expiresIn * 1000 : undefined;
    const tokenType = typeof tokenJson.token_type === "string" && tokenJson.token_type.trim() ? tokenJson.token_type.trim() : "Bearer";
    const grantedScope = typeof tokenJson.scope === "string" && tokenJson.scope.trim() ? tokenJson.scope.trim() : scopes.join(" ") || undefined;

    const stored: StoredMcpOAuthToken = {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      tokenType,
      resource: discovery.resource,
      ...(grantedScope ? { scope: grantedScope } : {}),
      tokenEndpoint: discovery.tokenEndpoint,
      ...(discovery.revocationEndpoint ? { revocationEndpoint: discovery.revocationEndpoint } : {}),
      clientId,
      authorizationServer: discovery.authorizationServer,
      resourceMetadataUrl: discovery.resourceMetadataUrl,
    };
    setSecret(ctx, mcpOAuthSecretKey(scope, server.id), JSON.stringify(stored));

    try {
      recordSecurityAudit(ctx, {
        category: "mcp",
        action: "mcp_oauth_connect",
        target: server.id,
        decision: "allowed",
        detail: discovery.resource,
      });
    } catch {
      /* ignore if userData unavailable in minimal tests */
    }

    return {
      enabled: true,
      resourceMetadataUrl: discovery.resourceMetadataUrl,
      authorizationServer: discovery.authorizationServer,
      clientId,
      ...(grantedScope ? { scopes: grantedScope.split(/\s+/).filter(Boolean) } : scopes.length ? { scopes } : {}),
      redirectMode,
      ...(server.oauth?.accountLabel ? { accountLabel: server.oauth.accountLabel } : {}),
      ...(expiresAt !== undefined ? { tokenExpiresAt: expiresAt } : {}),
    };
  } finally {
    cleanup();
  }
}

function readStoredToken(ctx: Ctx, serverId: string, scope?: McpScope): StoredMcpOAuthToken | null {
  const raw = getSecret(ctx, mcpOAuthSecretKey(scope, serverId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMcpOAuthToken>;
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken || typeof parsed.resource !== "string" || !parsed.resource) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : undefined,
      expiresAt: typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) ? parsed.expiresAt : undefined,
      tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : "Bearer",
      resource: parsed.resource,
      scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
      tokenEndpoint: typeof parsed.tokenEndpoint === "string" ? parsed.tokenEndpoint : undefined,
      revocationEndpoint: typeof parsed.revocationEndpoint === "string" ? parsed.revocationEndpoint : undefined,
      clientId: typeof parsed.clientId === "string" ? parsed.clientId : undefined,
      authorizationServer: typeof parsed.authorizationServer === "string" ? parsed.authorizationServer : undefined,
      resourceMetadataUrl: typeof parsed.resourceMetadataUrl === "string" ? parsed.resourceMetadataUrl : undefined,
    };
  } catch {
    return null;
  }
}

const inflightRefreshes = new Map<string, Promise<string | null>>();

async function performTokenRefresh(
  ctx: Ctx,
  server: McpServerConfig,
  stored: StoredMcpOAuthToken,
  expectedResource: string,
  checkOpts?: RemoteUrlCheckOpts
): Promise<string | null> {
  if (!stored.refreshToken) return null;
  const scope: McpScope = server.scope === "project" ? "project" : "global";
  const allowLocal = server.allowLocalNetwork === true;
  let tokenEndpoint = stored.tokenEndpoint;
  if (!tokenEndpoint && server.url) {
    try {
      const disc = await discoverMcpOAuth(server.url, undefined, {
        allowLocalNetwork: allowLocal,
        resourceMetadataUrl: stored.resourceMetadataUrl ?? server.oauth?.resourceMetadataUrl,
        authorizationServer: stored.authorizationServer ?? server.oauth?.authorizationServer,
        lookup: checkOpts?.lookup,
      });
      tokenEndpoint = disc.tokenEndpoint;
    } catch {
      return null;
    }
  }
  if (!tokenEndpoint) return null;

  const clientId = stored.clientId ?? server.oauth?.clientId;
  const clientSecret = getSecret(ctx, mcpOAuthClientSecretKey(scope, server.id)) ?? undefined;
  const form = new URLSearchParams();
  form.set("grant_type", "refresh_token");
  form.set("refresh_token", stored.refreshToken);
  form.set("resource", expectedResource);
  if (clientId) form.set("client_id", clientId);
  if (clientSecret) form.set("client_secret", clientSecret);

  try {
    const res = await safeOAuthFetch(
      tokenEndpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
      },
      allowLocal,
      checkOpts
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const json = (await res.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
      token_type?: unknown;
      scope?: unknown;
    };
    const nextAccess = typeof json.access_token === "string" ? json.access_token.trim() : "";
    if (!nextAccess) return null;
    const nextRefresh = typeof json.refresh_token === "string" && json.refresh_token.trim() ? json.refresh_token.trim() : stored.refreshToken;
    const nextExpiresAt =
      typeof json.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0 ? Date.now() + json.expires_in * 1000 : undefined;
    const updated: StoredMcpOAuthToken = {
      ...stored,
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
      tokenType: typeof json.token_type === "string" && json.token_type.trim() ? json.token_type.trim() : stored.tokenType,
      scope: typeof json.scope === "string" && json.scope.trim() ? json.scope.trim() : stored.scope,
      resource: expectedResource,
      tokenEndpoint,
    };
    setSecret(ctx, mcpOAuthSecretKey(scope, server.id), JSON.stringify(updated));
    return nextAccess;
  } catch {
    return null;
  }
}

/**
 * Retrieve a valid OAuth 2.1 access token for `server`.
 * - Enforces RFC 8707 audience binding (`stored.resource === canonical(server.url)`).
 * - Automatically refreshes via `refresh_token` if expired or expiring within 60 seconds.
 */
export async function getMcpOAuthAccessToken(
  ctx: Ctx,
  server: McpServerConfig,
  opts?: { forceRefresh?: boolean; lookup?: RemoteUrlCheckOpts["lookup"] }
): Promise<string | null> {
  if (!server.url || !isValidHttpUrl(server.url)) return null;
  const scope: McpScope = server.scope === "project" ? "project" : "global";
  const stored = readStoredToken(ctx, server.id, scope);
  if (!stored) return null;

  const expectedResource = canonicalMcpResourceUrl(server.url);
  if (canonicalMcpResourceUrl(stored.resource) !== expectedResource) {
    try {
      recordSecurityAudit(ctx, {
        category: "mcp",
        action: "mcp_oauth_audience_mismatch",
        target: server.id,
        decision: "denied",
        detail: `Expected ${expectedResource}, token bound to ${stored.resource}`,
      });
    } catch {
      /* ignore */
    }
    return null;
  }

  const now = Date.now();
  const isExpired = typeof stored.expiresAt === "number" && stored.expiresAt <= now;
  const isExpiringSoon = typeof stored.expiresAt === "number" && stored.expiresAt <= now + OAUTH_REFRESH_BUFFER_MS;
  if (!opts?.forceRefresh && !isExpiringSoon) {
    return stored.accessToken;
  }

  if (!stored.refreshToken) {
    return !opts?.forceRefresh && !isExpired ? stored.accessToken : null;
  }

  const key = `${ctx.userData}:${mcpOAuthSecretKey(scope, server.id)}`;
  let inflight = inflightRefreshes.get(key);
  if (!inflight) {
    inflight = performTokenRefresh(ctx, server, stored, expectedResource, { lookup: opts?.lookup }).finally(() => {
      if (inflightRefreshes.get(key) === inflight) inflightRefreshes.delete(key);
    });
    inflightRefreshes.set(key, inflight);
  }
  const refreshed = await inflight;
  if (refreshed) return refreshed;
  return !opts?.forceRefresh && !isExpired ? stored.accessToken : null;
}

/** Revoke and delete stored OAuth 2.1 tokens for an MCP server. */
export async function revokeMcpOAuthToken(
  ctx: Ctx,
  serverId: string,
  scope: McpScope = "global",
  opts?: { allowLocalNetwork?: boolean; remoteRevoke?: boolean; lookup?: RemoteUrlCheckOpts["lookup"] }
): Promise<void> {
  const stored = readStoredToken(ctx, serverId, scope);
  if (stored && stored.revocationEndpoint && opts?.remoteRevoke !== false) {
    const form = new URLSearchParams();
    form.set("token", stored.refreshToken ?? stored.accessToken);
    if (stored.clientId) form.set("client_id", stored.clientId);
    const clientSecret = getSecret(ctx, mcpOAuthClientSecretKey(scope, serverId));
    if (clientSecret) form.set("client_secret", clientSecret);
    await safeOAuthFetch(
      stored.revocationEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      opts?.allowLocalNetwork === true,
      { lookup: opts?.lookup }
    ).catch(() => {});
  }
  setSecret(ctx, mcpOAuthSecretKey(scope, serverId), null);
  setSecret(ctx, mcpOAuthClientSecretKey(scope, serverId), null);
  try {
    recordSecurityAudit(ctx, {
      category: "mcp",
      action: "mcp_oauth_revoke",
      target: serverId,
      decision: "revoked",
      detail: scope,
    });
  } catch {
    /* ignore */
  }
}

/** Return non-secret OAuth 2.1 connection status for a Remote MCP server. */
export function getMcpOAuthStatus(ctx: Ctx, server: Partial<McpServerConfig>): McpOAuthStatus {
  const scope: McpScope = server.scope === "project" ? "project" : "global";
  if (!server.id) {
    return { connected: false, expired: false, hasRefreshToken: false, resourceMatches: false };
  }
  const stored = readStoredToken(ctx, server.id, scope);
  if (!stored) {
    return {
      connected: false,
      expired: false,
      hasRefreshToken: false,
      resourceMatches: false,
      authorizationServer: server.oauth?.authorizationServer,
      clientId: server.oauth?.clientId,
      accountLabel: server.oauth?.accountLabel,
    };
  }
  const resourceMatches =
    typeof server.url === "string" && isValidHttpUrl(server.url)
      ? canonicalMcpResourceUrl(stored.resource) === canonicalMcpResourceUrl(server.url)
      : true;
  const expired = typeof stored.expiresAt === "number" && stored.expiresAt <= Date.now();
  return {
    connected: resourceMatches && (!expired || !!stored.refreshToken),
    expired,
    hasRefreshToken: !!stored.refreshToken,
    resourceMatches,
    ...(stored.expiresAt !== undefined ? { expiresAt: stored.expiresAt } : {}),
    ...(stored.scope ? { scope: stored.scope } : {}),
    ...(stored.authorizationServer ?? server.oauth?.authorizationServer
      ? { authorizationServer: stored.authorizationServer ?? server.oauth?.authorizationServer }
      : {}),
    ...(stored.clientId ?? server.oauth?.clientId ? { clientId: stored.clientId ?? server.oauth?.clientId } : {}),
    ...(server.oauth?.accountLabel ? { accountLabel: server.oauth.accountLabel } : {}),
  };
}
