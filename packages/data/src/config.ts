import { McpHttpToolCaller } from "./mcp/http-caller.js";
import { RateLimiter } from "./mcp/limiter.js";

export const DEFAULT_NSE_BHAVCOPY_MCP_URL = "https://mcp.nseindia.in/bhavcopy/cm/mcp";
export const DEFAULT_NSE_LIVE_MCP_URL = "https://mcp.nseindia.in/cmmkt/mcp";
/** StockScans' MCP server. It needs the account holder's own sign-in (OAuth), connected from the web app's Settings. */
export const DEFAULT_STOCKSCANS_MCP_URL = "https://mcp.stockscans.in/mcp";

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
