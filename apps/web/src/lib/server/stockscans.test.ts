import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { openDb, schema, type DbHandle } from "@fd/db";
import { McpToolError, type ToolCaller } from "@fd/data/stockscans";
import { fakeOAuthServer, type FakeOAuthServer } from "@fd/data/fixtures/fake-oauth";
import { DEMO_ANNUAL, DEMO_EVENTS, DEMO_RESULT } from "@fd/data/fixtures/stockscans-demo";
import type { ConnectOutcome } from "@/lib/stockscans";
import type { Db } from "./types";

vi.mock("server-only", () => ({}));
// a static import: no top-level await in the web package's CommonJS tests
import * as ss from "./stockscans";

const BASE = "https://ss.test";
const REDIRECT = "https://portal.test/api/stockscans/callback";
const SECRET = "test-session-secret-0123456789abcdef";

/**
 * A stand-in for StockScans' MCP server: refuses tokens the stand-in sign-in server no longer accepts (HTTP 401),
 * answers the annual statements, latest result and events with the made-up Demo Cables Ltd, and has no data for
 * the other parts (so the read reports them as gaps).
 */
function fakeMcp(s: FakeOAuthServer) {
  const seen: Array<{ token: string; tool: string }> = [];
  const caller = (token: string): ToolCaller => ({
    serverId: "stockscans",
    async callTool(tool, args) {
      seen.push({ token, tool });
      if (!s.validAccess.has(token)) throw new McpToolError("stockscans", tool, "HTTP 401: invalid_token", false, 401);
      if (tool === "getFinancialStatements" && args.period === "annual") return { text: DEMO_ANNUAL, isError: false };
      if (tool === "getLatestResult") return { text: DEMO_RESULT, isError: false };
      if (tool === "getCorporateEvents") return { text: DEMO_EVENTS, isError: false };
      return { text: `No data for ${tool} in this stand-in.`, isError: true };
    },
  });
  return { seen, caller };
}

let h: DbHandle;
let db: Db;
let s: FakeOAuthServer;
let mcp: ReturnType<typeof fakeMcp>;
let clock: Date;
let deps: ss.StockScansDeps;

const row = async () =>
  (
    (await db.execute(sql`select client, tokens, problem, scope, connected_at as "connectedAt", refreshed_at as "refreshedAt"
      from oauth_connections where provider = 'stockscans'`)) as unknown as {
      rows: Array<{ client: string; tokens: string | null; problem: string | null; scope: string | null; connectedAt: unknown; refreshedAt: unknown }>;
    }
  ).rows[0];

/** Runs the connect flow the way the routes do: sign-in address, the person allows access, callback. */
async function connect(): Promise<ConnectOutcome> {
  const { url, cookie } = await ss.beginConnect(deps, REDIRECT);
  const u = new URL(url);
  const code = `code-${Math.random().toString(36).slice(2)}`;
  s.authorize(code, u.searchParams.get("code_challenge")!);
  return ss.finishConnect(deps, { code, state: u.searchParams.get("state"), iss: BASE, error: null }, cookie);
}

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  db = h.db as unknown as Db;
  // month-end NSE closes for the made-up company over the last two years (the read's valuation uses the latest)
  const today = new Date();
  const bars = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 24 + i, 20));
    const close = 700 + 10 * i;
    return { symbol: "DEMOCAB", series: "EQ", date: d.toISOString().slice(0, 10), open: close, high: close, low: close, close, volume: 1000, source: "test", tool: "test", retrievedAt: "2026-12-09T00:00:00Z" };
  });
  await h.db.insert(schema.dailyBars).values(bars);
});

afterAll(async () => {
  await h.close();
});

beforeEach(() => {
  ss.resetReadSlots();
});

describe("StockScans through the person's own login", () => {
  it("is not connected before anyone connects", async () => {
    s = fakeOAuthServer(BASE);
    mcp = fakeMcp(s);
    clock = new Date("2026-12-09T09:00:00Z");
    deps = { db, secret: SECRET, mcpUrl: `${BASE}/mcp`, fetchFn: s.fetchFn, caller: mcp.caller, now: () => clock };
    expect(await ss.stockScansStatus(db)).toEqual({ state: "not_connected" });
    expect(await ss.readStockScansCompany(deps, "DEMOCAB")).toMatchObject({ ok: false, problem: "not_connected" });
    expect(mcp.seen).toEqual([]);
  });

  it("registers once, sends the person to sign in with PKCE, and keeps the registration sealed", async () => {
    const { url, cookie } = await ss.beginConnect(deps, REDIRECT);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${BASE}/authorize`);
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("resource")).toBe(`${BASE}/mcp`);
    expect(cookie).toMatch(/^s1\./);
    expect(cookie).not.toContain(u.searchParams.get("state")!);
    const r = await row();
    expect(r?.client).toMatch(/^s1\./);
    expect(r?.client).not.toContain("secret-1");
    expect(r?.tokens).toBeNull();

    // a second start reuses the registration
    await ss.beginConnect(deps, REDIRECT);
    expect(s.calls.filter((c) => c.url === `${BASE}/register`)).toHaveLength(1);
  });

  it("refuses callbacks that do not match the sign-in it started", async () => {
    const { url, cookie } = await ss.beginConnect(deps, REDIRECT);
    const u = new URL(url);
    const state = u.searchParams.get("state");
    s.authorize("code-a", u.searchParams.get("code_challenge")!);
    const ok = { code: "code-a", state, iss: BASE, error: null };
    expect(await ss.finishConnect(deps, ok, undefined)).toBe("expired");
    expect(await ss.finishConnect(deps, { ...ok, state: "someone-else" }, cookie)).toBe("expired");
    expect(await ss.finishConnect(deps, { ...ok, code: null, error: "access_denied" }, cookie)).toBe("denied");
    expect(await ss.finishConnect(deps, { ...ok, iss: "https://evil.test" }, cookie)).toBe("failed");
    // a changed cookie does not open. The change is inside the ciphertext: the last base64url
    // character can carry unused bits, so changing it alone can leave the bytes as they were.
    const i = cookie.length - 10;
    const changed = cookie.slice(0, i) + (cookie[i] === "A" ? "B" : "A") + cookie.slice(i + 1);
    expect(await ss.finishConnect(deps, ok, changed)).toBe("expired");
    const later = clock;
    clock = new Date(clock.getTime() + 16 * 60_000);
    expect(await ss.finishConnect(deps, ok, cookie)).toBe("expired");
    clock = later;
    expect((await row())?.tokens).toBeNull();
    expect(s.calls.filter((c) => c.url === `${BASE}/token`)).toHaveLength(0);
  });

  it("connects, and stores the tokens sealed", async () => {
    expect(await connect()).toBe("connected");
    const r = await row();
    expect(r?.tokens).toMatch(/^s1\./);
    expect(r?.tokens).not.toMatch(/at-1|rt-1/);
    expect(r?.scope).toBe("stockscans:read offline_access");
    expect(await ss.stockScansStatus(db)).toMatchObject({ state: "connected", scope: "stockscans:read offline_access" });
  });

  it("reads a company now: latest result, events and the fundamental analysis at the stored close", async () => {
    const before = mcp.seen.length;
    const a = await ss.readStockScansCompany(deps, "DEMOCAB");
    if (!a.ok) throw new Error(a.message);
    expect(a).toMatchObject({ symbol: "DEMOCAB", companyName: "Demo Cables Ltd", readAt: clock.toISOString() });
    expect(a.result?.quarter).toBe("Q2 FY27");
    expect(a.result?.lines.find((l) => l.label === "Revenue")?.values).toEqual([1250, 1100, 1000]);
    expect(a.events?.tables[0]?.rows).toHaveLength(3);
    expect(a.report?.companyName).toBe("Demo Cables Ltd");
    expect(a.price?.close).toBe(700 + 10 * 23);
    // the parts the stand-in has no data for are named, not filled in
    expect(a.gaps.join(" ")).toMatch(/quarterly statements/);
    expect(a.gaps.join(" ")).toMatch(/shareholding/);
    const calls = mcp.seen.slice(before);
    expect(calls.every((c) => c.token === "at-1")).toBe(true);
    expect(calls.length).toBeLessThanOrEqual(ss.CALLS_PER_READ);
    expect(JSON.stringify(a)).not.toMatch(/"at-\d|"rt-\d/);
  });

  it("renews the access before it runs out", async () => {
    clock = new Date(clock.getTime() + 3600_000 - 60_000); // inside the 90-second margin
    const before = mcp.seen.length;
    const a = await ss.readStockScansCompany(deps, "DEMOCAB");
    expect(a.ok).toBe(true);
    expect(new Set(mcp.seen.slice(before).map((c) => c.token))).toEqual(new Set(["at-2"]));
    const r = await row();
    expect(r?.refreshedAt).not.toBeNull();
    expect(r?.tokens).not.toMatch(/at-2|rt-2/);
  });

  it("renews and tries once more when StockScans refuses the access early", async () => {
    s.validAccess.delete("at-2");
    const before = mcp.seen.length;
    const a = await ss.readStockScansCompany(deps, "DEMOCAB");
    expect(a.ok).toBe(true);
    const tokens = mcp.seen.slice(before).map((c) => c.token);
    expect(tokens[0]).toBe("at-2");
    expect(tokens.at(-1)).toBe("at-3");
  });

  it("asks to connect again when the access is withdrawn on StockScans, and stops calling", async () => {
    s.revokeAll();
    const a = await ss.readStockScansCompany(deps, "DEMOCAB");
    expect(a).toMatchObject({ ok: false, problem: "reconnect" });
    expect(await ss.stockScansStatus(db)).toMatchObject({ state: "problem" });
    expect((await row())?.tokens).toBeNull();
    const before = mcp.seen.length;
    expect(await ss.readStockScansCompany(deps, "DEMOCAB")).toMatchObject({ ok: false, problem: "reconnect" });
    expect(mcp.seen.length).toBe(before);
  });

  it("connects again with the same registration and clears the problem", async () => {
    // the stand-in withdrew everything: a fresh server state for the new sign-in, same client
    const fresh = fakeOAuthServer(BASE);
    s = fresh;
    mcp = fakeMcp(s);
    deps = { ...deps, fetchFn: s.fetchFn, caller: mcp.caller };
    expect(await connect()).toBe("connected");
    expect(s.calls.filter((c) => c.url === `${BASE}/register`)).toHaveLength(0);
    expect(await ss.stockScansStatus(db)).toMatchObject({ state: "connected" });
    expect((await ss.readStockScansCompany(deps, "DEMOCAB")).ok).toBe(true);
  });

  it("reads at most five companies a minute", async () => {
    ss.resetReadSlots();
    for (let i = 0; i < 5; i++) expect((await ss.readStockScansCompany(deps, "DEMOCAB")).ok).toBe(true);
    const before = mcp.seen.length;
    expect(await ss.readStockScansCompany(deps, "DEMOCAB")).toMatchObject({ ok: false, problem: "busy" });
    expect(mcp.seen.length).toBe(before);
  });

  it("says when StockScans' daily allowance is used up, or it asks the portal to slow down", async () => {
    const limited = (message: string, status: number | null) => ({
      ...deps,
      caller: (): ToolCaller => ({
        serverId: "stockscans",
        callTool: async (tool) => {
          throw new McpToolError("stockscans", tool, message, false, status);
        },
      }),
    });
    expect(await ss.readStockScansCompany(limited("Daily quota exhausted for your plan. Resets at midnight IST.", null), "DEMOCAB")).toMatchObject({
      ok: false,
      problem: "limit",
    });
    expect(await ss.readStockScansCompany(limited("HTTP 429: Too Many Requests", 429), "DEMOCAB")).toMatchObject({ ok: false, problem: "busy" });
  });

  it("disconnects: asks StockScans to withdraw both tokens and forgets them", async () => {
    await ss.disconnect(deps);
    const revoked = s.calls.filter((c) => c.url === `${BASE}/revoke`).map((c) => c.form?.get("token_type_hint"));
    expect(revoked).toEqual(["refresh_token", "access_token"]);
    expect(await ss.stockScansStatus(db)).toEqual({ state: "not_connected" });
    expect((await row())?.tokens).toBeNull();
    expect(await ss.readStockScansCompany(deps, "DEMOCAB")).toMatchObject({ ok: false, problem: "not_connected" });
  });

  it("says when StockScans will not register the portal, and keeps nothing", async () => {
    const other = await openDb({ url: null, dataDir: "memory" });
    try {
      const strict = fakeOAuthServer(BASE);
      strict.refuseRegistrations("This app can't connect here. Connect from a listed app.");
      const d = { ...deps, db: other.db as unknown as Db, fetchFn: strict.fetchFn };
      await expect(ss.beginConnect(d, REDIRECT)).rejects.toMatchObject({ problem: "refused", message: "This app can't connect here. Connect from a listed app." });
      expect(await ss.stockScansStatus(d.db)).toEqual({ state: "not_connected" });
    } finally {
      await other.close();
    }
  });

  it("a database without the connections table says so instead of failing", async () => {
    const other = await openDb({ url: null, dataDir: "memory" });
    try {
      const odb = other.db as unknown as Db;
      await odb.execute(sql`drop table oauth_connections`);
      const d = { ...deps, db: odb };
      expect(await ss.stockScansStatus(odb)).toEqual({ state: "not_ready" });
      await expect(ss.beginConnect(d, REDIRECT)).rejects.toMatchObject({ problem: "not_ready" });
      expect(await ss.readStockScansCompany(d, "DEMOCAB")).toMatchObject({ ok: false, problem: "not_ready" });
    } finally {
      await other.close();
    }
  });
});
