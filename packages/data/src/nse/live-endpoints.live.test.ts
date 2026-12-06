/**
 * Opt-in integration test against NSE's real public MCP servers: `pnpm test:live`.
 * Proves the application backend (not Claude) can fetch data on its own from the machine it runs on.
 */
import { describe, expect, it } from "vitest";
import { createNseCallers } from "../config.js";
import { NseHistoricalProvider } from "./historical.js";
import { NseLiveProvider } from "./live.js";

const run = process.env.LIVE_MCP_TESTS === "1" ? describe : describe.skip;

run("NSE public MCP endpoints (live)", () => {
  const { bhavcopy, live } = createNseCallers();
  it("bhavcopy: cache status and a short RELIANCE history", async () => {
    const p = new NseHistoricalProvider(bhavcopy);
    const s = await p.getCacheStatus();
    expect(s.totalSymbols).toBeGreaterThan(1000);
    const bars = await p.getDailyBars("RELIANCE", s.to.slice(0, 8) + "01", s.to);
    expect(bars.length).toBeGreaterThan(0);
    await bhavcopy.close();
  });
  it("live: NIFTY 50 snapshot with an exchange timestamp", async () => {
    const { values } = await new NseLiveProvider(live).getLiveIndices("derivatives", "NIFTY 50");
    expect(values[0]?.provenance.exchangeTimestamp).toBeTruthy();
    await live.close();
  });
});
