/**
 * Upstox's developer API, read with the account holder's own analytics token: read-only, valid for a year, generated
 * at account.upstox.com/developer/apps. Upstox's usage policy: market data is for the account holder's own private
 * use; storing it is allowed, showing it to anyone else is redistribution. So nothing read here may reach the public
 * repository or the Actions logs (counts only).
 *
 * Limits (standard APIs): 50 requests a second, 500 a minute, 2,000 in 30 minutes; repeated breaches can suspend the
 * account. The client starts at most one request every `minIntervalMs` (1.1 s: about 1,640 in 30 minutes) and never
 * retries a refusal: the caller decides (a 429 waits a minute, a refused token stops the run).
 */
import type { FetchFn } from "../stockscans/oauth.js";

export const DEFAULT_UPSTOX_API_URL = "https://api.upstox.com";
export const UPSTOX_MIN_INTERVAL_MS = 1100;

/**
 * unauthorized: the token was refused (expired, revoked, or not allowed this API). rate_limited: HTTP 429.
 * not_found: Upstox has nothing for this company (HTTP 400, 404 or 422). unavailable: network failure, timeout or
 * HTTP 5xx (after one retry). bad_response: an answer that is not Upstox's success envelope.
 */
export type UpstoxProblem = "unauthorized" | "rate_limited" | "not_found" | "unavailable" | "bad_response";

export class UpstoxError extends Error {
  constructor(
    readonly problem: UpstoxProblem,
    message: string,
    readonly status: number | null = null,
    /** Upstox's own error code, e.g. UDAPI10005 for too many requests. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "UpstoxError";
  }
}

export interface UpstoxClientOptions {
  token: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
  minIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Upstox's error code from an error body: {"status":"error","errors":[{"errorCode":"UDAPI10005",...}]}. */
function errorCode(body: unknown): string | null {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors) || !errors.length) return null;
  const e = errors[0] as { errorCode?: unknown; error_code?: unknown };
  const code = e.errorCode ?? e.error_code;
  return typeof code === "string" && /^[A-Z0-9]{3,20}$/.test(code) ? code : null;
}

export class UpstoxClient {
  /** Requests sent (retries included). */
  calls = 0;
  private nextStart = 0;
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(opts: UpstoxClientOptions) {
    if (!opts.token) throw new Error("an Upstox token is required");
    this.token = opts.token;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_UPSTOX_API_URL).replace(/\/+$/, "");
    this.fetchFn = opts.fetchFn ?? fetch;
    this.minIntervalMs = opts.minIntervalMs ?? UPSTOX_MIN_INTERVAL_MS;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? (() => Date.now());
  }

  /** GET a path and return the `data` of Upstox's success envelope. One retry after a network error or a 5xx. */
  async get(path: string, query: Record<string, string | undefined> = {}): Promise<unknown> {
    try {
      return await this.once(path, query);
    } catch (e) {
      if (!(e instanceof UpstoxError) || e.problem !== "unavailable") throw e;
      await this.sleep(2000);
      return this.once(path, query);
    }
  }

  private async pace(): Promise<void> {
    const t = this.now();
    const wait = this.nextStart - t;
    if (wait > 0) await this.sleep(wait);
    this.nextStart = Math.max(this.now(), this.nextStart) + this.minIntervalMs;
  }

  private async once(path: string, query: Record<string, string | undefined>): Promise<unknown> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v);
    await this.pace();
    this.calls++;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new UpstoxError("unavailable", `request failed (${(e as Error).name})`);
    }
    const text = await res.text().catch(() => "");
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const code = errorCode(body);
    const s = res.status;
    if (s === 401 || s === 403) throw new UpstoxError("unauthorized", `Upstox refused the token (HTTP ${s})`, s, code);
    if (s === 429) throw new UpstoxError("rate_limited", "Upstox asked to slow down (HTTP 429)", s, code);
    if (s === 400 || s === 404 || s === 422) throw new UpstoxError("not_found", `no data (HTTP ${s})`, s, code);
    if (s >= 500) throw new UpstoxError("unavailable", `Upstox is unavailable (HTTP ${s})`, s, code);
    if (!res.ok) throw new UpstoxError("bad_response", `unexpected HTTP ${s}`, s, code);
    const env = body as { status?: unknown; data?: unknown } | null;
    if (!env || typeof env !== "object" || env.status !== "success" || !("data" in env)) {
      throw new UpstoxError("bad_response", "not Upstox's success envelope", s, code);
    }
    return env.data;
  }
}

/**
 * When the token runs out, from its JWT payload (read, not verified: only to warn before it expires). Null when the
 * token is not a JWT or carries no expiry.
 */
export function tokenExpiry(token: string): Date | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? new Date(payload.exp * 1000) : null;
  } catch {
    return null;
  }
}
