import type { CorporateAction, DailyBar } from "@fd/core";
import { describe, expect, it } from "vitest";
import fx from "../__fixtures__/nse-bhavcopy.json" with { type: "json" };
import { normaliseIndexBar, normaliseStockBar } from "../nse/historical.js";
import { sessionsFromIndexBars, validateDailySeries, validateIndexSeries } from "./validate.js";

const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "t", retrievedAt: "2026-12-06T00:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
const hdfc = fx.hdfcbank_bonus_window.data.map((b) => normaliseStockBar(b, prov));
const bonus: CorporateAction = { symbol: "HDFCBANK", exDate: "2025-08-26", actionType: "BONUS", purpose: "Bonus 1:1", adjustmentFactor: 0.5, provenance: prov };

describe("validateDailySeries", () => {
  it("explains the HDFC Bank 1:1 bonus gap with the corporate action", () => {
    const { clean, issues } = validateDailySeries(hdfc, [bonus]);
    expect(clean).toHaveLength(4);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("JUMP_EXPLAINED_BY_CA");
    expect(codes).not.toContain("UNEXPLAINED_JUMP");
  });

  it("flags the same gap as unexplained when no action is on record", () => {
    const { issues } = validateDailySeries(hdfc, []);
    expect(issues.find((i) => i.code === "UNEXPLAINED_JUMP")?.date).toBe("2025-08-26");
  });

  it("drops invalid OHLC rows and duplicates", () => {
    const bad: DailyBar = { ...hdfc[0]!, date: "2025-08-21", low: 2100 }; // low above close
    const dup = { ...hdfc[1]! };
    const { clean, issues } = validateDailySeries([bad, ...hdfc, dup], [bonus]);
    expect(clean.map((b) => b.date)).not.toContain("2025-08-21");
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(["OHLC_INCONSISTENT", "DUPLICATE"]));
  });

  it("checks a one-bar daily append against the last stored bar, without returning that bar", () => {
    const [stored, , exDate] = [hdfc[0]!, hdfc[1]!, hdfc[2]!];
    const appended = validateDailySeries([exDate], [], { context: hdfc[1]! });
    expect(appended.clean.map((b) => b.date)).toEqual(["2025-08-26"]);
    expect(appended.issues.find((i) => i.code === "UNEXPLAINED_JUMP")?.date).toBe("2025-08-26");
    expect(validateDailySeries([exDate], [bonus], { context: hdfc[1]! }).issues.map((i) => i.code)).toContain("JUMP_EXPLAINED_BY_CA");
    // a session between the stored bar and the new one counts as missing
    const gap = validateDailySeries([exDate], [bonus], { context: stored, sessions: ["2025-08-22", "2025-08-25", "2025-08-26"] });
    expect(gap.issues.find((i) => i.code === "MISSING_SESSIONS")?.message).toContain("2025-08-25");
    // context on or after the batch start is ignored
    expect(validateDailySeries([hdfc[0]!], [], { context: hdfc[3]! }).issues).toEqual([]);
  });

  it("reports sessions with no bar, using the index-derived calendar", () => {
    const sessions = ["2025-08-22", "2025-08-25", "2025-08-26", "2025-08-27", "2025-08-28"];
    const { issues } = validateDailySeries(hdfc, [bonus], { sessions });
    expect(issues.find((i) => i.code === "MISSING_SESSIONS")?.message).toContain("2025-08-27");
  });

  it("flags demergers as unadjusted price events", () => {
    const bars = [normaliseStockBar({ ...fx.reliance_recent.data[0]!, date: "2023-07-19" }, prov), normaliseStockBar({ ...fx.reliance_recent.data[1]!, date: "2023-07-20" }, prov)];
    const dem: CorporateAction = { ...bonus, symbol: "RELIANCE", exDate: "2023-07-20", actionType: "DEMERGER", purpose: "Demerger", adjustmentFactor: 1 };
    expect(validateDailySeries(bars, [dem]).issues.map((i) => i.code)).toContain("UNADJUSTED_PRICE_EVENT");
  });
});

describe("index validation and calendar", () => {
  it("notes unpublished index volume and builds the session calendar", () => {
    const bars = fx.nifty_recent.data.map((b) => normaliseIndexBar(b, prov));
    const { clean, issues } = validateIndexSeries(bars);
    expect(clean).toHaveLength(3);
    expect(issues).toEqual([expect.objectContaining({ code: "VOLUME_NOT_PUBLISHED", date: "2026-12-03" })]);
    expect(sessionsFromIndexBars(clean)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
  });
});
