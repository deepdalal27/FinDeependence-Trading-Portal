import { mkdtempSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBundlePayload, McpToolError, type ToolCaller } from "@fd/data";
import { fakeOAuthServer, type FakeOAuthServer } from "@fd/data/fixtures/fake-oauth";
import { DEMO_ANNUAL } from "@fd/data/fixtures/stockscans-demo";
import { openDb, readFundamentalReads, schema, upsertBundles, type DbHandle } from "@fd/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JobDeps } from "./jobs.js";
import {
  connectionFile, runStockScansSync, signInToStockScans, SignInNeededError, stockScansMcpUrl, STOCKSCANS_SOURCE, SYNC_CLIENT_NAME, type ConnectionFile,
} from "./stockscans-sync.js";

const BASE = "https://ss.test";
const MCP = `${BASE}/mcp`;
const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };

/** GET on the local sign-in page, as the browser does when StockScans sends the owner back. */
function visit(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request(url, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    })
      .on("error", reject)
      .end();
  });
}

/** Signs in the way the owner does: the Allow page opens, they allow, StockScans sends them back to 127.0.0.1. */
async function signIn(s: FakeOAuthServer, file: ConnectionFile, before?: (redirect: string) => Promise<void>) {
  return signInToStockScans({
    file, mcpUrl: MCP, fetchFn: s.fetchFn, port: 0, log: () => undefined, now: () => clock,
    openUrl: (url) => {
      const u = new URL(url);
      const code = `code-${Math.random().toString(36).slice(2)}`;
      s.authorize(code, u.searchParams.get("code_challenge")!);
      const back = new URL(u.searchParams.get("redirect_uri")!);
      void (async () => {
        await before?.(back.href);
        back.search = new URLSearchParams({ code, state: u.searchParams.get("state")!, iss: BASE }).toString();
        await visit(back.href);
      })();
    },
  });
}

/** A stand-in StockScans MCP server: the made-up Demo Cables Ltd's annual statements, nothing else. */
function fakeMcp(s: FakeOAuthServer, opts: { failWith?: () => Error } = {}) {
  const seen: Array<{ token: string; tool: string }> = [];
  const caller = (token: string): ToolCaller => ({
    serverId: "stockscans",
    async callTool(tool, args) {
      seen.push({ token, tool });
      if (!s.validAccess.has(token)) throw new McpToolError("stockscans", tool, "HTTP 401: invalid_token", false, 401);
      if (opts.failWith) throw opts.failWith();
      if (tool === "getFinancialStatements" && args.period === "annual") return { text: DEMO_ANNUAL, isError: false };
      return { text: `No data for ${tool} in this stand-in.`, isError: true };
    },
  });
  return { seen, caller };
}

let h: DbHandle;
let deps: JobDeps;
let s: FakeOAuthServer;
let file: ConnectionFile;
let clock: Date;

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());
beforeEach(async () => {
  s = fakeOAuthServer(BASE);
  file = connectionFile(join(mkdtempSync(join(tmpdir(), "fd-sync-")), "stockscans.json"));
  clock = new Date("2026-12-09T14:00:00Z");
  deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: () => undefined, now: () => clock };
  await h.db.delete(schema.fundamentalBundles);
  await h.db.delete(schema.fundamentalReads);
  await h.db.delete(schema.alertEvents);
});

describe("signing in on the owner's computer", () => {
  it("registers once, waits for Allow on 127.0.0.1 and keeps the tokens in a private file", async () => {
    const r = await signIn(s, file);
    expect(r.registered).toBe(true);
    expect(r.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const saved = file.read()!;
    expect(saved.tokens?.access_token).toBe("at-1");
    expect(saved.expiresAt).toBe("2026-12-09T15:00:00.000Z"); // an hour from the sign-in
    const reg = s.calls.find((c) => c.url.endsWith("/register"))!;
    expect((reg.json as { client_name: string; redirect_uris: string[] }).client_name).toBe(SYNC_CLIENT_NAME);
    expect((reg.json as { redirect_uris: string[] }).redirect_uris).toEqual([r.redirectUri]);
    if (process.platform !== "win32") expect(statSync(file.path).mode & 0o777).toBe(0o600);
  });

  it("turns away an answer for another sign-in and keeps waiting for the real one", async () => {
    let stale: { status: number; body: string } | null = null;
    await signIn(s, file, async (redirect) => {
      const u = new URL(redirect);
      u.search = new URLSearchParams({ code: "old", state: "not-this-one", iss: BASE }).toString();
      stale = await visit(u.href);
    });
    expect(stale!.status).toBe(400);
    expect(file.read()!.tokens?.access_token).toBe("at-1");
  });

  it("says plainly when StockScans refuses to register the sync", async () => {
    s.refuseRegistrations("This app can't connect to StockScans.");
    await expect(signIn(s, file)).rejects.toThrow(/refused to register this computer's sync: .*can't connect/);
    expect(file.read()).toBeNull();
  });
});

describe("StockScans' address", () => {
  it("treats an empty STOCKSCANS_MCP_URL (as copied from .env.example) as not set", () => {
    const before = process.env.STOCKSCANS_MCP_URL;
    try {
      process.env.STOCKSCANS_MCP_URL = "";
      expect(stockScansMcpUrl()).toBe("https://mcp.stockscans.in/mcp");
      expect(stockScansMcpUrl("")).toBe("https://mcp.stockscans.in/mcp");
      process.env.STOCKSCANS_MCP_URL = "http://127.0.0.1:3998/mcp";
      expect(stockScansMcpUrl()).toBe("http://127.0.0.1:3998/mcp");
      expect(stockScansMcpUrl(MCP)).toBe(MCP);
    } finally {
      if (before === undefined) delete process.env.STOCKSCANS_MCP_URL;
      else process.env.STOCKSCANS_MCP_URL = before;
    }
  });
});

describe("the sync", () => {
  it("needs a sign-in first", async () => {
    await expect(runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: fakeMcp(s).caller, symbols: ["DEMOCAB"] })).rejects.toBeInstanceOf(
      SignInNeededError,
    );
  });

  it("stores the company's bundle, records the read and skips it until it is due again", async () => {
    await signIn(s, file);
    const mcp = fakeMcp(s);
    const run = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB"] });
    expect(run.status).toBe("SUCCEEDED");
    expect(run).toMatchObject({ due: 1, read: 1, stored: 1, partial: 1 });
    const [row] = await h.db.select().from(schema.fundamentalBundles).where(eq(schema.fundamentalBundles.symbol, "DEMOCAB"));
    expect(row!.source).toBe(STOCKSCANS_SOURCE);
    expect(row!.basis).toBe("CONSOLIDATED");
    expect(row!.latestPeriod).toBe("2026-03-31");
    const { bundle } = decodeBundlePayload(row!.payload);
    expect(bundle.symbol).toBe("DEMOCAB");
    expect(bundle.annual?.periods.length).toBeGreaterThan(2);
    expect((await readFundamentalReads(h.db, STOCKSCANS_SOURCE)).get("DEMOCAB")?.outcome).toBe("stored");

    // the next evening: not due (read again after 14 days)
    clock = new Date("2026-12-10T14:00:00Z");
    expect(await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB"] })).toMatchObject({ due: 0 });
    // read anyway: the same figures are not written again
    const again = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB"], force: true });
    expect(again).toMatchObject({ read: 1, stored: 0, unchanged: 1 });
  });

  it("keeps another source's bundle with later results", async () => {
    await signIn(s, file);
    await upsertBundles(h.db, [{ symbol: "DEMOCAB", assembledAt: "2026-12-01T00:00:00Z", fingerprint: "x", basis: "CONSOLIDATED", layout: "INDUSTRIAL", latestPeriod: "2026-09-30", payload: "p", source: "UPSTOX_API" }], null);
    const run = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: fakeMcp(s).caller, symbols: ["DEMOCAB"] });
    expect(run).toMatchObject({ kept: 1, stored: 0 });
    const [row] = await h.db.select().from(schema.fundamentalBundles);
    expect(row!.source).toBe("UPSTOX_API");
  });

  it("renews a token that runs out, and asks for a new sign-in when StockScans refuses the renewal", async () => {
    await signIn(s, file);
    clock = new Date("2026-12-09T15:30:00Z"); // after the hour the first token lasts
    const mcp = fakeMcp(s);
    await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB"] });
    expect(new Set(mcp.seen.map((x) => x.token))).toEqual(new Set(["at-2"]));
    expect(file.read()!.tokens?.refresh_token).toBe("rt-2");

    s.revokeAll(); // the owner removed the sync on StockScans
    const run = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB"], force: true });
    expect(run.status).not.toBe("FAILED");
    expect(file.read()!.tokens).toBeNull();
    const alerts = await h.db.select().from(schema.alertEvents);
    expect(alerts.map((a) => a.title)).toEqual(["StockScans needs you to sign in again on your computer"]);
  });

  it("stops for the day on StockScans' own free-plan wording, even when only one part of a company hit it", async () => {
    await signIn(s, file);
    const limit = "You've used today's free StockScans usage. It resets at midnight; Premium gives far more";
    const seen: string[] = [];
    const caller = (token: string): ToolCaller => ({
      serverId: "stockscans",
      async callTool(tool, args) {
        seen.push(tool);
        if (!s.validAccess.has(token)) throw new McpToolError("stockscans", tool, "HTTP 401", false, 401);
        if (tool === "getFinancialStatements" && args.period === "annual") return { text: DEMO_ANNUAL, isError: false };
        return { text: limit, isError: true };
      },
    });
    const run = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller, symbols: ["DEMOCAB", "OTHERCO"] });
    expect(run).toMatchObject({ status: "PARTIAL", stopReason: "SOURCE_UNAVAILABLE", stored: 0, failures: 0 });
    expect(await h.db.select().from(schema.fundamentalBundles)).toHaveLength(0); // the partial company is not stored
    expect((await readFundamentalReads(h.db, STOCKSCANS_SOURCE)).size).toBe(0); // and comes first again tomorrow
    expect(seen.filter((t) => t === "getFinancialStatements").length).toBeGreaterThanOrEqual(1);
  });

  it("stops for the day when StockScans' allowance is used up, recording nothing", async () => {
    await signIn(s, file);
    const mcp = fakeMcp(s, { failWith: () => new Error("Daily quota exhausted for this account") });
    const run = await runStockScansSync(deps, { file, mcpUrl: MCP, fetchFn: s.fetchFn, caller: mcp.caller, symbols: ["DEMOCAB", "OTHERCO"] });
    expect(run).toMatchObject({ read: 0, stored: 0 });
    expect(mcp.seen).toHaveLength(1);
    expect((await readFundamentalReads(h.db, STOCKSCANS_SOURCE)).size).toBe(0);
  });
});
