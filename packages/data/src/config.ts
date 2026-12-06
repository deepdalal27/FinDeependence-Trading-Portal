import { McpHttpToolCaller } from "./mcp/http-caller.js";
import { RateLimiter } from "./mcp/limiter.js";

export const DEFAULT_NSE_BHAVCOPY_MCP_URL = "https://mcp.nseindia.in/bhavcopy/cm/mcp";
export const DEFAULT_NSE_LIVE_MCP_URL = "https://mcp.nseindia.in/cmmkt/mcp";

const intEnv = (env: NodeJS.ProcessEnv, k: string, d: number) => {
  const v = Number(env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

/** Server-side factory. Secrets come only from the environment and never reach the browser. */
export function createNseCallers(env: NodeJS.ProcessEnv = process.env) {
  const rps = intEnv(env, "MCP_MAX_RPS", 3);
  const conc = intEnv(env, "MCP_MAX_CONCURRENCY", 2);
  return {
    bhavcopy: new McpHttpToolCaller({
      serverId: "nse-bhavcopy",
      url: env.NSE_BHAVCOPY_MCP_URL || DEFAULT_NSE_BHAVCOPY_MCP_URL,
      limiter: new RateLimiter(rps, conc),
    }),
    live: new McpHttpToolCaller({
      serverId: "nse-live",
      url: env.NSE_LIVE_MCP_URL || DEFAULT_NSE_LIVE_MCP_URL,
      limiter: new RateLimiter(rps, conc),
    }),
  };
}

/** Returns null when StockScans is not configured, so callers degrade to "fundamentals unavailable". */
export function createStockScansCaller(env: NodeJS.ProcessEnv = process.env): McpHttpToolCaller | null {
  if (!env.STOCKSCANS_MCP_URL || !env.STOCKSCANS_ACCESS_TOKEN) return null;
  return new McpHttpToolCaller({
    serverId: "stockscans",
    url: env.STOCKSCANS_MCP_URL,
    headers: { Authorization: `Bearer ${env.STOCKSCANS_ACCESS_TOKEN}` },
    limiter: new RateLimiter(intEnv(env, "MCP_MAX_RPS", 3), intEnv(env, "MCP_MAX_CONCURRENCY", 2)),
  });
}
