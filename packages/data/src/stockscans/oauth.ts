/**
 * OAuth for connecting a person's own StockScans account to the web app, as MCP clients do (MCP authorization: RFC
 * 9728 discovery, RFC 7591 dynamic client registration, authorization code with PKCE S256, RFC 8707 resource
 * indicators, RFC 9207 issuer check, RFC 7009 revocation). The protocol steps come from the MCP SDK; this module
 * picks the scope and resource, and keeps the calls injectable for tests. Where tokens are kept is the caller's
 * business (the web app seals them in its database).
 */
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { AuthorizationServerMetadata, OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export type { OAuthClientInformationFull, OAuthTokens };
export type FetchFn = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** What the web app needs to know about the service's authorization server. */
export interface OAuthServer {
  /** The authorization server's base URL. */
  url: string;
  issuer: string;
  metadata: AuthorizationServerMetadata;
  /** The MCP server the tokens are for (RFC 8707 `resource`). */
  resource: string;
  /** The scopes asked for: the MCP server's own, plus offline_access for a refresh token when offered. */
  scope: string;
}

/** Finds the authorization server of an MCP server and what to ask it for. Throws when there is none. */
export async function discoverOAuthServer(mcpUrl: string, fetchFn?: FetchFn): Promise<OAuthServer> {
  const info = await discoverOAuthServerInfo(mcpUrl, { fetchFn });
  const metadata = info.authorizationServerMetadata;
  if (!metadata) throw new Error(`no OAuth metadata for ${new URL(mcpUrl).origin}`);
  const prm = info.resourceMetadata;
  // the protected resource's own identifier, when it covers the URL we call (RFC 9728 §3.3); else the URL itself
  const resource = prm?.resource && mcpUrl.startsWith(String(prm.resource)) ? String(prm.resource) : mcpUrl;
  const scopes = [...(prm?.scopes_supported ?? [])];
  if (metadata.scopes_supported?.includes("offline_access") && !scopes.includes("offline_access")) scopes.push("offline_access");
  return { url: info.authorizationServerUrl, issuer: metadata.issuer, metadata, resource, scope: scopes.join(" ") };
}

/** The service answered the registration with a refusal (HTTP 4xx other than 429), not a passing failure. */
export class RegistrationRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "RegistrationRefusedError";
  }
}

/**
 * Registers the web app as a client of the service for one redirect address (RFC 7591). Throws
 * RegistrationRefusedError, with the service's own explanation, when the service will not register it.
 */
export async function registerWebClient(server: OAuthServer, redirectUri: string, clientName: string, fetchFn: FetchFn = fetch): Promise<OAuthClientInformationFull> {
  let status: number | null = null;
  const tracking: FetchFn = async (url, init) => {
    const res = await fetchFn(url, init);
    status = res.status;
    return res;
  };
  try {
    return await registerClient(server.url, {
      metadata: server.metadata,
      clientMetadata: {
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: server.metadata.token_endpoint_auth_methods_supported?.includes("client_secret_post") ? "client_secret_post" : undefined,
      },
      scope: server.scope || undefined,
      fetchFn: tracking,
    });
  } catch (err) {
    const s = status as number | null;
    if (s != null && s >= 400 && s < 500 && s !== 429) throw new RegistrationRefusedError((err as Error).message || `HTTP ${s}`, s);
    throw err;
  }
}

/** The address to send the person to, and the PKCE verifier to keep (in a sealed cookie) until they come back. */
export async function authorizationRequest(server: OAuthServer, client: OAuthClientInformationFull, redirectUri: string, state: string): Promise<{ url: string; codeVerifier: string }> {
  const { authorizationUrl, codeVerifier } = await startAuthorization(server.url, {
    metadata: server.metadata,
    clientInformation: client,
    redirectUrl: redirectUri,
    scope: server.scope || undefined,
    state,
    resource: server.resource,
  });
  return { url: authorizationUrl.href, codeVerifier };
}

/**
 * RFC 9207: when the server names itself in the redirect (`iss`), it must be the server we sent the person to; a
 * server that promises to always send it must have sent it.
 */
export function issuerMatches(server: OAuthServer, iss: string | null): boolean {
  if (iss == null) return (server.metadata as { authorization_response_iss_parameter_supported?: boolean }).authorization_response_iss_parameter_supported !== true;
  return iss === server.issuer;
}

export async function exchangeCode(server: OAuthServer, client: OAuthClientInformationFull, code: string, codeVerifier: string, redirectUri: string, fetchFn?: FetchFn): Promise<OAuthTokens> {
  return exchangeAuthorization(server.url, { metadata: server.metadata, clientInformation: client, authorizationCode: code, codeVerifier, redirectUri, resource: server.resource, fetchFn });
}

/** New tokens for a refresh token. The old refresh token is kept when the server does not issue a new one. */
export async function refreshTokens(server: OAuthServer, client: OAuthClientInformationFull, refreshToken: string, fetchFn?: FetchFn): Promise<OAuthTokens> {
  return refreshAuthorization(server.url, { metadata: server.metadata, clientInformation: client, refreshToken, resource: server.resource, fetchFn });
}

/** True when the token endpoint refused the grant itself (revoked or expired), not a passing failure. */
export function isInvalidGrant(err: unknown): boolean {
  const e = err as { errorCode?: unknown; name?: unknown; message?: unknown } | null;
  return e?.errorCode === "invalid_grant" || e?.name === "InvalidGrantError" || /invalid_grant/.test(String(e?.message ?? ""));
}

/** Asks the service to forget a token (RFC 7009). Best effort: false when it cannot be done or fails. */
export async function revokeToken(
  server: OAuthServer,
  client: OAuthClientInformationFull,
  token: string,
  hint: "refresh_token" | "access_token",
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  const endpoint = (server.metadata as { revocation_endpoint?: string }).revocation_endpoint;
  if (!endpoint) return false;
  const body = new URLSearchParams({ token, token_type_hint: hint, client_id: client.client_id });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (client.client_secret) {
    if (client.token_endpoint_auth_method === "client_secret_basic") {
      headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString("base64")}`;
    } else body.set("client_secret", client.client_secret);
  }
  try {
    const res = await fetchFn(endpoint, { method: "POST", headers, body });
    return res.ok;
  } catch {
    return false;
  }
}
