/**
 * DalalOS's REST API (dalalos.in, run by BeyondNow, Bengaluru), read with the owner's own API key (GitHub secret
 * DALALOS_API_KEY). DalalOS reads companies' exchange filings (BSE XBRL) and serves them as structured statements.
 * Its terms allow internal use on every plan; showing its data publicly needs a paid plan. So nothing read here may
 * reach the public repository or the Actions logs (counts and field names only).
 *
 * Free plan (checked 10 December 2026, dalalos.in/pricing): 50 REST credits a month, reset on the 1st; 3 years of
 * history; 10 requests a minute and 2 at a time. Most routes cost one credit; a 404 costs none. The client starts at
 * most one request every `minIntervalMs` (6.5 s), counts the credits it may have used, and never retries a refusal:
 * the caller decides (a 429 waits a minute, a refused key or a used-up month stops the run).
 *
 * Errors come as {"status":"error","error":"…","reason_code":"…"}; an empty answer is HTTP 200 with
 * reason_code "no_data".
 */
import type { FetchFn } from "../stockscans/oauth.js";

export const DEFAULT_DALALOS_API_URL = "https://mcp.dalalos.in/v1";
export const DALALOS_MIN_INTERVAL_MS = 6500;

/**
 * unauthorized: the key was refused (401). not_in_plan: the plan does not include this, or the account is suspended
 * (403). quota_exceeded: the month's credits are used up (402). rate_limited: HTTP 429. not_found: nothing for this
 * company (404, or 200 with reason_code no_data). unavailable: network failure, timeout or HTTP 5xx (after one
 * retry). bad_response: an answer that is not DalalOS's envelope.
 */
export type DalalosProblem = "unauthorized" | "not_in_plan" | "quota_exceeded" | "rate_limited" | "not_found" | "unavailable" | "bad_response";

export class DalalosError extends Error {
  constructor(
    readonly problem: DalalosProblem,
    message: string,
    readonly status: number | null = null,
    /** DalalOS's own reason_code, e.g. quota_exceeded. */
    readonly reasonCode: string | null = null,
  ) {
    super(message);
    this.name = "DalalosError";
  }
}

export interface DalalosClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchFn?: FetchFn;
  minIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The periods DalalOS serves. */
export type DalalosPeriodType = "annual" | "quarterly";

/** One of DalalOS's two doors (REST or MCP) as the company reader uses it. Each has its own monthly credits. */
export interface DalalosReader {
  calls: number;
  /** Credits these requests may have used. */
  credits: number;
  /** The remaining-credits count from the latest answer that carried one, or null. */
  creditsLeft: number | null;
  /** The `data` of the financials answer for one company, by NSE symbol. */
  financials(symbol: string, periodType: DalalosPeriodType, limit: number): Promise<unknown>;
  close?(): Promise<void>;
}

/** DalalOS's own reason_code of an answer, or null. */
export function reasonCodeOf(body: unknown): string | null {
  const c = (body as { reason_code?: unknown } | null)?.reason_code;
  return typeof c === "string" && /^[a-z_]{2,40}$/.test(c) ? c : null;
}

/** A remaining-credits count from a response header whose name says so (e.g. x-credits-remaining), if DalalOS sends one. */
function creditsLeftHeader(res: Response): number | null {
  let out: number | null = null;
  res.headers.forEach((value, name) => {
    if (/credit/i.test(name) && /remain|left/i.test(name)) {
      const n = Number(value.trim());
      if (Number.isFinite(n) && n >= 0) out = n;
    }
  });
  return out;
}

/** What DalalOS says a request cost (X-DalalOS-Credits-Charged), or null. */
function creditsChargedHeader(res: Response): number | null {
  const v = res.headers.get("x-dalalos-credits-charged");
  const n = v != null && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export class DalalosClient implements DalalosReader {
  /** Requests sent (retries included). */
  calls = 0;
  /** Credits these requests may have used: what the answers say they cost, else one for every answer except a 404 (an upper bound). */
  credits = 0;
  /** The remaining-credits count from the latest answer that carried one, or null. */
  creditsLeft: number | null = null;
  private nextStart = 0;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(opts: DalalosClientOptions) {
    if (!opts.apiKey) throw new Error("a DalalOS API key is required");
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_DALALOS_API_URL).replace(/\/+$/, "");
    this.fetchFn = opts.fetchFn ?? fetch;
    this.minIntervalMs = opts.minIntervalMs ?? DALALOS_MIN_INTERVAL_MS;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? (() => Date.now());
  }

  financials(symbol: string, periodType: DalalosPeriodType, limit: number): Promise<unknown> {
    return this.get(`/stocks/${encodeURIComponent(symbol)}/financials`, { period_type: periodType, limit: String(limit) });
  }

  /** GET a path (under /v1) and return the `data` of DalalOS's success envelope. One retry after a network error or a 5xx. */
  async get(path: string, query: Record<string, string | undefined> = {}): Promise<unknown> {
    try {
      return await this.once(path, query);
    } catch (e) {
      if (!(e instanceof DalalosError) || e.problem !== "unavailable") throw e;
      await this.sleep(5000);
      return this.once(path, query);
    }
  }

  private async pace(): Promise<void> {
    const wait = this.nextStart - this.now();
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
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json", "User-Agent": "FinDeependence-portal/1.0" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new DalalosError("unavailable", `request failed (${(e as Error).name})`);
    }
    const s = res.status;
    this.credits += creditsChargedHeader(res) ?? (s === 404 ? 0 : 1);
    const left = creditsLeftHeader(res);
    if (left != null) this.creditsLeft = left;
    const text = await res.text().catch(() => "");
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const code = reasonCodeOf(body);
    if (s === 401) throw new DalalosError("unauthorized", "DalalOS refused the API key (HTTP 401)", s, code);
    if (s === 402 || code === "quota_exceeded") throw new DalalosError("quota_exceeded", "this month's DalalOS credits are used up (HTTP 402)", s, code);
    if (s === 403) throw new DalalosError("not_in_plan", `DalalOS does not allow this on the plan or account (${code ?? "HTTP 403"})`, s, code);
    if (s === 429) throw new DalalosError("rate_limited", "DalalOS asked to slow down (HTTP 429)", s, code);
    if (s === 404) throw new DalalosError("not_found", "no data (HTTP 404)", s, code);
    if (s >= 500) throw new DalalosError("unavailable", `DalalOS is unavailable (HTTP ${s})`, s, code);
    if (!res.ok) throw new DalalosError("bad_response", `unexpected HTTP ${s}`, s, code);
    const env = body as { status?: unknown; data?: unknown } | null;
    if (code === "no_data") throw new DalalosError("not_found", "no data (reason_code no_data)", s, code);
    if (!env || typeof env !== "object" || env.status !== "success" || !("data" in env)) {
      throw new DalalosError("bad_response", "not DalalOS's success envelope", s, code);
    }
    return env.data;
  }
}
