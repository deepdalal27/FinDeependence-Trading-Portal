import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakeOAuthServer } from "../__fixtures__/fake-oauth.js";
import { RegistrationRefusedError, authorizationRequest, discoverOAuthServer, exchangeCode, isInvalidGrant, issuerMatches, refreshTokens, registerWebClient, revokeToken } from "./oauth.js";

const fakeServer = () => fakeOAuthServer("https://ss.test");

describe("StockScans OAuth (against a stand-in server)", () => {
  it("discovers the server, asks for the MCP server's scope plus offline_access, and names the resource", async () => {
    const s = fakeServer();
    const server = await discoverOAuthServer("https://ss.test/mcp", s.fetchFn);
    expect(server).toMatchObject({ issuer: "https://ss.test", resource: "https://ss.test/mcp", scope: "stockscans:read offline_access" });
    expect(server.url).toMatch(/^https:\/\/ss\.test\/?$/);
  });

  it("registers, sends the person to authorize with PKCE S256, exchanges the code, refreshes and revokes", async () => {
    const s = fakeServer();
    const server = await discoverOAuthServer("https://ss.test/mcp", s.fetchFn);
    const redirect = "https://portal.test/api/stockscans/callback";
    const client = await registerWebClient(server, redirect, "FinDeependence portal", s.fetchFn);
    expect(client).toMatchObject({ client_id: "client-1", client_secret: "secret-1" });
    const reg = s.calls.find((c) => c.url === "https://ss.test/register")!.json as Record<string, unknown>;
    expect(reg).toMatchObject({ redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "client_secret_post", scope: "stockscans:read offline_access" });

    const { url, codeVerifier } = await authorizationRequest(server, client, redirect, "state-123");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://ss.test/authorize");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: "code", client_id: "client-1", redirect_uri: redirect, state: "state-123", code_challenge_method: "S256",
      scope: "stockscans:read offline_access", resource: "https://ss.test/mcp",
    });
    expect(u.searchParams.get("code_challenge")).toBe(createHash("sha256").update(codeVerifier).digest("base64url"));

    s.authorize("code-1", u.searchParams.get("code_challenge")!);
    const tokens = await exchangeCode(server, client, "code-1", codeVerifier, redirect, s.fetchFn);
    expect(tokens).toMatchObject({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 });

    const next = await refreshTokens(server, client, "rt-1", s.fetchFn);
    expect(next).toMatchObject({ access_token: "at-2", refresh_token: "rt-2" });
    // a refresh token used twice is refused for good: the caller must ask the person to connect again
    const reuse = await refreshTokens(server, client, "rt-1", s.fetchFn).catch((e: unknown) => e);
    expect(isInvalidGrant(reuse)).toBe(true);

    expect(await revokeToken(server, client, "rt-2", "refresh_token", s.fetchFn)).toBe(true);
    const revoke = s.calls.find((c) => c.url === "https://ss.test/revoke")!.form!;
    expect(Object.fromEntries(revoke)).toEqual({ token: "rt-2", token_type_hint: "refresh_token", client_id: "client-1", client_secret: "secret-1" });
  });

  it("tells a refused registration from a passing failure, with the service's own words", async () => {
    const s = fakeServer();
    s.refuseRegistrations("Only listed apps may connect.");
    const server = await discoverOAuthServer("https://ss.test/mcp", s.fetchFn);
    const err = await registerWebClient(server, "https://portal.test/cb", "x", s.fetchFn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegistrationRefusedError);
    expect(err).toMatchObject({ status: 400, message: "Only listed apps may connect." });
    // a server that cannot be reached is not a refusal
    const down: typeof s.fetchFn = async (url, init) => (String(url).endsWith("/register") ? Promise.reject(new TypeError("fetch failed")) : s.fetchFn(url, init));
    const failure = await registerWebClient(server, "https://portal.test/cb", "x", down).catch((e: unknown) => e);
    expect(failure).not.toBeInstanceOf(RegistrationRefusedError);
  });

  it("refuses a code exchanged without the right verifier", async () => {
    const s = fakeServer();
    const server = await discoverOAuthServer("https://ss.test/mcp", s.fetchFn);
    const client = await registerWebClient(server, "https://portal.test/cb", "x", s.fetchFn);
    const { url } = await authorizationRequest(server, client, "https://portal.test/cb", "st");
    s.authorize("code-2", new URL(url).searchParams.get("code_challenge")!);
    const err = await exchangeCode(server, client, "code-2", "not-the-verifier", "https://portal.test/cb", s.fetchFn).catch((e: unknown) => e);
    expect(isInvalidGrant(err)).toBe(true);
  });

  it("checks the issuer the server names on the way back (RFC 9207)", async () => {
    const s = fakeServer();
    const server = await discoverOAuthServer("https://ss.test/mcp", s.fetchFn);
    expect(issuerMatches(server, "https://ss.test")).toBe(true);
    expect(issuerMatches(server, "https://evil.test")).toBe(false);
    // this server promises to send it, so a redirect without it is refused
    expect(issuerMatches(server, null)).toBe(false);
    expect(issuerMatches({ ...server, metadata: { ...server.metadata, authorization_response_iss_parameter_supported: false } as typeof server.metadata }, null)).toBe(true);
  });

  it("treats only a refused grant as final", () => {
    expect(isInvalidGrant(new Error("network down"))).toBe(false);
    expect(isInvalidGrant({ errorCode: "invalid_grant" })).toBe(true);
  });
});
