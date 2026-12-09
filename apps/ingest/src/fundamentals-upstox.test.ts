import { decodeBundlePayload, type ToolCaller } from "@fd/data";
import { DEMO_UPSTOX_ISIN, DEMO_UPSTOX_TOKEN, fakeUpstoxFetch } from "@fd/data/fixtures/upstox";
import { openDb, readFundamentalReads, schema, type DbHandle, type FundamentalRead } from "@fd/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dueInOrder, fundamentalsDue } from "./fundamentals-due.js";
import { runUpstoxFundamentals, tokenAlerts, UPSTOX_SOURCE } from "./fundamentals-upstox.js";
import type { JobDeps } from "./jobs.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
const NOW = new Date("2026-12-09T14:00:00Z");
const read = (outcome: string, daysAgo: number, readerVersion = 1): FundamentalRead => ({
  symbol: "X", attemptedAt: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(), outcome, readerVersion,
});

describe("when a company is read again", () => {
  it("follows the refresh rules", () => {
    expect(fundamentalsDue(undefined, false, NOW, 1)).toBe(true);
    expect(fundamentalsDue(read("stored", 2), true, NOW, 1)).toBe(false);
    expect(fundamentalsDue(read("stored", 3), true, NOW, 1)).toBe(true);
    expect(fundamentalsDue(read("stored", 13), false, NOW, 1)).toBe(false);
    expect(fundamentalsDue(read("stored", 14), false, NOW, 1)).toBe(true);
    expect(fundamentalsDue(read("no_data", 29), false, NOW, 1)).toBe(false);
    expect(fundamentalsDue(read("failed", 1), false, NOW, 1)).toBe(true);
    expect(fundamentalsDue(read("stored", 1, 1), false, NOW, 2)).toBe(true); // a new reader reads everything again
  });

  it("puts the focus list first, then companies never read, then the oldest reads", () => {
    const reads = new Map([
      ["B", { ...read("stored", 20), symbol: "B" }],
      ["C", { ...read("stored", 30), symbol: "C" }],
      ["E", { ...read("stored", 1), symbol: "E" }],
    ]);
    expect(dueInOrder(["A", "B", "C", "D", "E"], ["E", "Z"], reads, 1, NOW)).toEqual(["A", "D", "C", "B"]);
    expect(dueInOrder(["A", "B", "C", "D", "E"], ["E"], reads, 1, NOW, true)).toEqual(["E", "A", "D", "C", "B"]);
  });
});

describe("the Upstox job", () => {
  let h: DbHandle;
  let deps: JobDeps;
  beforeAll(async () => {
    h = await openDb({ url: null, dataDir: "memory" });
    deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log: () => undefined, now: () => NOW };
    await h.db.insert(schema.instruments).values({
      exchange: "NSE", symbol: "DEMOCAB", series: "EQ", name: "Demo Cables Ltd", isin: DEMO_UPSTOX_ISIN,
      source: "TEST", tool: "test", retrievedAt: NOW.toISOString(),
    });
  }, 60_000);
  afterAll(async () => h?.close());
  beforeEach(async () => {
    await h.db.delete(schema.fundamentalBundles);
    await h.db.delete(schema.fundamentalReads);
    await h.db.delete(schema.alertEvents);
  });
  const sleep = async () => undefined;

  it("does nothing without a token", async () => {
    expect(await runUpstoxFundamentals(deps, { token: null })).toMatchObject({ skipped: "no token" });
  });

  it("stores the company's bundle under its NSE symbol and records the read", async () => {
    const run = await runUpstoxFundamentals(deps, { token: DEMO_UPSTOX_TOKEN, fetchFn: fakeUpstoxFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(run.status).toBe("SUCCEEDED");
    expect(run).toMatchObject({ due: 1, read: 1, stored: 1 });
    const [row] = await h.db.select().from(schema.fundamentalBundles);
    expect(row!.source).toBe(UPSTOX_SOURCE);
    expect(decodeBundlePayload(row!.payload).bundle.symbol).toBe("DEMOCAB");
    expect((await readFundamentalReads(h.db, UPSTOX_SOURCE)).get("DEMOCAB")?.outcome).toBe("stored");
  });

  it("stops and raises an alert when Upstox refuses the token", async () => {
    const run = await runUpstoxFundamentals(deps, { token: "another-token", fetchFn: fakeUpstoxFetch(), minIntervalMs: 0, sleep, symbols: ["DEMOCAB"] });
    expect(run).toMatchObject({ refused: 1, stored: 0 });
    const alerts = await h.db.select().from(schema.alertEvents);
    expect(alerts.map((a) => a.title)).toEqual(["Upstox refused the token"]);
  });

  it("warns as the token's year runs out", () => {
    const jwt = (exp: Date) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(exp.getTime() / 1000) })).toString("base64url")}.y`;
    expect(tokenAlerts(jwt(new Date("2027-06-01T00:00:00Z")), NOW)).toEqual([]);
    expect(tokenAlerts(jwt(new Date("2026-12-14T00:00:00Z")), NOW)[0]?.title).toBe("The Upstox token runs out on 2026-12-14");
    expect(tokenAlerts(jwt(new Date("2026-12-01T00:00:00Z")), NOW)[0]?.title).toBe("The Upstox token has expired");
  });
});
