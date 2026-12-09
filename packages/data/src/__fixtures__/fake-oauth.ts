/**
 * A stand-in for an MCP server's OAuth authorization server (shaped like StockScans' published metadata), for tests:
 * a fetch function that answers discovery, registration, token and revocation requests, checks PKCE, client
 * secrets and the resource indicator, and refuses a refresh token used twice.
 */
import { createHash } from "node:crypto";

export type FakeFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface FakeOAuthServer {
  fetchFn: FakeFetch;
  calls: Array<{ method: string; url: string; form: URLSearchParams | null; json: unknown }>;
  /** Record that the person allowed access: `code` will be exchangeable with the verifier behind `challenge`. */
  authorize(code: string, challenge: string): void;
  /** Refuse every refresh from now on (the person withdrew access on the service). */
  revokeAll(): void;
  /** Access tokens the server still accepts. */
  validAccess: Set<string>;
  /** Refuse registrations from now on, as a service that only lets listed apps connect does. */
  refuseRegistrations(message: string): void;
}

export function fakeOAuthServer(base = "https://ss.test"): FakeOAuthServer {
  const calls: FakeOAuthServer["calls"] = [];
  const challenges = new Map<string, string>();
  const used = new Set<string>();
  const validAccess = new Set<string>();
  let revoked = false;
  let refusal: string | null = null;
  let issued = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const issue = () => {
    issued++;
    validAccess.add(`at-${issued}`);
    return json(200, { access_token: `at-${issued}`, token_type: "Bearer", expires_in: 3600, refresh_token: `rt-${issued}`, scope: "stockscans:read offline_access" });
  };
  const fetchFn: FakeFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const raw = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : null;
    const form = raw != null && !raw.startsWith("{") ? new URLSearchParams(raw) : null;
    calls.push({ method, url: url.href, form, json: raw?.startsWith("{") ? JSON.parse(raw) : null });
    if (url.origin !== base) return new Response("unknown host", { status: 404 });
    if (method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["stockscans:read"], bearer_methods_supported: ["header"] });
    }
    if (method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        revocation_endpoint: `${base}/revoke`,
        scopes_supported: ["stockscans:read", "offline_access"],
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (method === "POST" && url.pathname === "/register") {
      if (refusal) return json(400, { error: "invalid_client_metadata", error_description: refusal });
      return json(201, { ...(JSON.parse(raw!) as Record<string, unknown>), client_id: "client-1", client_secret: "secret-1", client_id_issued_at: 1 });
    }
    if (method === "POST" && url.pathname === "/token") {
      if (form?.get("client_id") !== "client-1" || form.get("client_secret") !== "secret-1") return json(401, { error: "invalid_client" });
      if (form.get("resource") !== `${base}/mcp`) return json(400, { error: "invalid_target" });
      if (form.get("grant_type") === "authorization_code") {
        const challenge = challenges.get(form.get("code")!);
        const verifier = form.get("code_verifier") ?? "";
        if (!challenge || createHash("sha256").update(verifier).digest("base64url") !== challenge) return json(400, { error: "invalid_grant" });
        challenges.delete(form.get("code")!);
        return issue();
      }
      if (form.get("grant_type") === "refresh_token") {
        const rt = form.get("refresh_token")!;
        if (revoked || used.has(rt) || !rt.startsWith("rt-")) return json(400, { error: "invalid_grant", error_description: "refresh token not valid" });
        used.add(rt);
        return issue();
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (method === "POST" && url.pathname === "/revoke") {
      validAccess.delete(form?.get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return {
    fetchFn,
    calls,
    validAccess,
    authorize: (code, challenge) => void challenges.set(code, challenge),
    revokeAll: () => {
      revoked = true;
      validAccess.clear();
    },
    refuseRegistrations: (message) => {
      refusal = message;
    },
  };
}
