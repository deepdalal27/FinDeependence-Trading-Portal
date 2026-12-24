/**
 * DalalOS's MCP server (https://mcp.dalalos.in/mcp), called from the daily load with the same key as its REST API.
 * The free plan counts the two apart (checked 24 December 2026, dalalos.in/pricing): 500 MCP credits a month beside
 * the 50 REST credits, 30 tool calls a minute, 3 years of history. DalalOS's terms (dalalos.in/terms) call requests
 * "from your own scripts or application backend within your plan's limits" normal use, and allow keeping financial
 * statements. Its documentation asks for the key only where a browser sign-in is not possible, as on a GitHub runner.
 *
 * The get_financials tool runs the same function as REST's /stocks/{q}/financials and answers with the same envelope,
 * as JSON text. An answer of any other shape is an error, never "no data": the caller must not write a company off
 * because the format changed. Error messages here name fields and codes only, since the Actions logs are public.
 */
import { httpStatusOf, McpHttpToolCaller } from "../mcp/http-caller.js";
import { RateLimiter } from "../mcp/limiter.js";
import { McpToolError, type ToolCaller } from "../mcp/types.js";
import { DalalosError, reasonCodeOf, type DalalosReader, type DalalosPeriodType } from "./client.js";

export const DEFAULT_DALALOS_MCP_URL = "https://mcp.dalalos.in/mcp";
/** 30 tool calls a minute are allowed; one every 2.5 s is 24. */
export const DALALOS_MCP_MIN_INTERVAL_MS = 2500;

export interface DalalosMcpClientOptions {
  apiKey: string;
  url?: string;
  /** Tests inject a fake; otherwise the server is called over Streamable HTTP. */
  caller?: ToolCaller;
  minIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const count = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);

const BY_STATUS: Record<number, "unauthorized" | "quota_exceeded" | "not_in_plan" | "not_found" | "rate_limited"> = {
  401: "unauthorized", 402: "quota_exceeded", 403: "not_in_plan", 404: "not_found", 429: "rate_limited",
};
const BY_REASON: Record<string, "unauthorized" | "quota_exceeded" | "not_in_plan" | "not_found" | "rate_limited" | "unavailable"> = {
  unauthorized: "unauthorized", quota_exceeded: "quota_exceeded", surface_not_in_plan: "not_in_plan", account_suspended: "not_in_plan",
  no_data: "not_found", not_found: "not_found", rate_limited: "rate_limited", concurrency_limited: "rate_limited", snapshot_unavailable: "unavailable",
};

export class DalalosMcpClient implements DalalosReader {
  calls = 0;
  credits = 0;
  creditsLeft: number | null = null;
  private nextStart = 0;
  private readonly caller: ToolCaller;
  private readonly minIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(opts: DalalosMcpClientOptions) {
    if (!opts.apiKey) throw new Error("a DalalOS API key is required");
    this.minIntervalMs = opts.minIntervalMs ?? DALALOS_MCP_MIN_INTERVAL_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => Date.now());
    // no retries in the caller: each one could cost a credit, so they are counted here
    this.caller = opts.caller ?? new McpHttpToolCaller({
      serverId: "dalalos", url: opts.url ?? DEFAULT_DALALOS_MCP_URL, headers: { Authorization: `Bearer ${opts.apiKey}` },
      timeoutMs: opts.timeoutMs ?? 45_000, retries: 0, limiter: new RateLimiter(1, 1),
    });
  }

  async financials(symbol: string, periodType: DalalosPeriodType, limit: number): Promise<unknown> {
    const args = { query: symbol, period_type: periodType, limit };
    try {
      return await this.once("get_financials", args);
    } catch (e) {
      if (!(e instanceof DalalosError) || e.problem !== "unavailable") throw e;
      await this.sleep(5000);
      return this.once("get_financials", args);
    }
  }

  async close(): Promise<void> {
    await this.caller.close?.().catch(() => undefined);
  }

  private async once(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const wait = this.nextStart - this.now();
    if (wait > 0) await this.sleep(wait);
    this.nextStart = Math.max(this.now(), this.nextStart) + this.minIntervalMs;
    this.calls++;
    let text: string;
    let isError: boolean;
    try {
      ({ text, isError } = await this.caller.callTool(tool, args));
    } catch (e) {
      const status = e instanceof McpToolError ? e.status : httpStatusOf(e);
      const problem = status != null ? BY_STATUS[status] : undefined;
      if (problem) throw new DalalosError(problem, `DalalOS's MCP server answered HTTP ${status}`, status);
      // a call that broke off may have been charged
      if (status == null) this.credits++;
      throw new DalalosError("unavailable", status != null ? `DalalOS's MCP server answered HTTP ${status}` : "the MCP call failed", status);
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = rec(JSON.parse(text));
    } catch {
      body = null;
    }
    const code = reasonCodeOf(body);
    const problem = code ? BY_REASON[code] : undefined;
    const meta = rec(body?.meta);
    const left = count(meta?.credits_remaining);
    if (left != null) this.creditsLeft = left;
    // the answer says what it cost; without that, one credit unless it was refused or empty
    this.credits += count(meta?.credits_charged) ?? count(body?.credits_charged) ?? (problem ? 0 : 1);
    if (problem) throw new DalalosError(problem, `DalalOS answered ${code}`, null, code);
    if (!body) throw new DalalosError("bad_response", `the MCP answer is not JSON (${isError ? "a tool error, " : ""}${text.length} characters)`);
    if (isError || body.status !== "success") throw new DalalosError("bad_response", `the MCP answer is an error (${code ?? "no reason code"})`, null, code);
    const data = rec(body.data);
    if (!data || !Array.isArray(data.periods)) {
      throw new DalalosError("bad_response", `no periods in the MCP answer (fields: ${Object.keys(data ?? body).filter((k) => /^[a-z_]{1,40}$/.test(k)).sort().join(", ")})`);
    }
    return data;
  }
}
