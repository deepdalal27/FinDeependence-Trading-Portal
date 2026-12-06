import type { CorporateAction, DailyBar } from "@fd/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type DbHandle } from "./client.js";
import {
  countRows, extendWatermark, finishRun, getWatermark, readCorporateActions, readDailyBars, recordIssues, startRun,
  summarizeIssues, upsertCorporateActions, upsertDailyBars,
} from "./repo.js";

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const prov = (runId: string | null) => ({ source: "NSE_BHAVCOPY_MCP" as const, tool: "get_stock_history", retrievedAt: "2026-12-06T11:00:00.000Z", exchangeTimestamp: null, ingestionRunId: runId });
const bar = (date: string, close: number, runId: string | null): DailyBar => ({
  symbol: "RELIANCE", series: "EQ", date, open: close, high: close + 1, low: close - 1, close, prevClose: null, last: close,
  volume: 100, tradedValue: close * 100, vwap: close, deliveryQty: null, provenance: prov(runId),
});

describe("repository", () => {
  it("upserts bars idempotently and keeps nulls as nulls", async () => {
    const run = await startRun(h.db, "test", { a: 1 });
    await upsertDailyBars(h.db, [bar("2026-12-03", 1335.7, run), bar("2026-12-04", 1341.6, run)]);
    await upsertDailyBars(h.db, [bar("2026-12-04", 1341.6, run)]); // re-ingest: no duplicate
    const rows = await readDailyBars(h.db, "RELIANCE", "2026-12-01", "2026-12-31");
    expect(rows.map((r) => r.date)).toEqual(["2026-12-03", "2026-12-04"]);
    expect(rows[1]!.deliveryQty).toBeNull();
    expect(rows[1]!.provenance).toMatchObject({ source: "NSE_BHAVCOPY_MCP", ingestionRunId: run });
    await finishRun(h.db, run, "SUCCEEDED", { bars: 2 });
    expect((await countRows(h.db)).dailyBars).toBe(2);
  });

  it("a re-ingested row overwrites values and provenance (corrections from the source win)", async () => {
    await upsertDailyBars(h.db, [{ ...bar("2026-12-04", 1342.0, null), deliveryQty: 5000 }]);
    const [row] = await readDailyBars(h.db, "RELIANCE", "2026-12-04", "2026-12-04");
    expect(row).toMatchObject({ close: 1342.0, deliveryQty: 5000 });
    expect(row!.provenance.ingestionRunId).toBeNull();
  });

  it("stores corporate actions and data-quality issues without duplicates", async () => {
    const ca: CorporateAction = { symbol: "RELIANCE", exDate: "2024-10-28", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5, provenance: prov(null) };
    await upsertCorporateActions(h.db, [ca, ca]);
    expect(await readCorporateActions(h.db, "RELIANCE")).toHaveLength(1);
    const issue = { entity: "DAILY_BAR" as const, key: "RELIANCE:EQ", date: null, code: "MISSING_SESSIONS", severity: "INFO" as const, message: "x" };
    await recordIssues(h.db, null, [issue]);
    await recordIssues(h.db, null, [issue]);
    expect((await countRows(h.db)).dataQualityIssues).toBe(1);
  });

  it("summarises issues by code, most frequent first", async () => {
    const mk = (key: string, code: string, date: string | null) =>
      ({ entity: "DAILY_BAR" as const, key, date, code, severity: "WARNING" as const, message: `${code} found` });
    await recordIssues(h.db, null, [mk("TCS:EQ", "PRICE_JUMP", "2026-11-03"), mk("INFY:EQ", "PRICE_JUMP", "2026-11-04")]);
    const s = await summarizeIssues(h.db);
    expect(s[0]).toMatchObject({ entity: "DAILY_BAR", code: "PRICE_JUMP", severity: "WARNING", count: 2 });
    expect(s[0]!.example).toBe("INFY:EQ 2026-11-04: PRICE_JUMP found");
    expect(s.find((r) => r.code === "MISSING_SESSIONS")).toMatchObject({ count: 1, example: "RELIANCE:EQ: x" });
  });

  it("watermarks only widen", async () => {
    await extendWatermark(h.db, "daily_bars", "RELIANCE", "2024-01-01", "2026-12-04");
    await extendWatermark(h.db, "daily_bars", "RELIANCE", "2025-01-01", "2026-11-01");
    expect(await getWatermark(h.db, "daily_bars", "RELIANCE")).toMatchObject({ earliestDate: "2024-01-01", latestDate: "2026-12-04" });
  });
});
