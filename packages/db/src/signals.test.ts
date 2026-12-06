import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type DbHandle } from "./client.js";
import { applySignals, readCurrentSignals, readSignalLog, readSignalStates, type SignalLogEntry, type SignalRow } from "./signals.js";

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const row = (over: Partial<SignalRow> = {}): SignalRow => ({
  symbol: "TCS", horizon: "SWING", date: "2026-12-03", barDate: "2026-12-03", recommendation: "BUY", composite: 68.2, confidence: 71,
  entryType: "PULLBACK", entry: 3100, entryLow: 3080, entryHigh: 3110, stop: 3020, target1: 3220, target2: 3340, rewardRisk1: 1.5, rewardRisk2: 3,
  regime: "BULLISH", detail: { thesis: "t" }, ...over,
});
const logOf = (r: SignalRow, previous: string | null, change: string): SignalLogEntry => ({
  symbol: r.symbol, horizon: r.horizon, date: r.date, recommendation: r.recommendation, previous, composite: r.composite, previousComposite: null,
  confidence: r.confidence, reference: r.entry, entryLow: r.entryLow, entryHigh: r.entryHigh, stop: r.stop, target1: r.target1, target2: r.target2, change,
});

describe("signal storage", () => {
  it("one current signal per stock and horizon; `since` holds while the call is unchanged; changes are logged", async () => {
    const d1 = [row(), row({ horizon: "POSITIONAL", recommendation: "HOLD" }), row({ symbol: "INFY", recommendation: "INSUFFICIENT_DATA", composite: null })];
    expect(await applySignals(h.db, d1, [logOf(d1[0]!, null, "First call: Buy"), logOf(d1[1]!, null, "First call: Hold")], null)).toEqual({ stored: 3, logged: 2 });

    // Next session: swing unchanged, positional upgraded.
    const d2 = [row({ date: "2026-12-04", composite: 69 }), row({ date: "2026-12-04", horizon: "POSITIONAL", recommendation: "BUY" })];
    await applySignals(h.db, d2, [logOf(d2[1]!, "HOLD", "Hold → Buy")], null);
    const cur = await readCurrentSignals(h.db);
    expect(cur.map((s) => [s.symbol, s.horizon, s.recommendation, s.date, s.since])).toEqual([
      ["INFY", "SWING", "INSUFFICIENT_DATA", "2026-12-03", "2026-12-03"],
      ["TCS", "POSITIONAL", "BUY", "2026-12-04", "2026-12-04"],
      ["TCS", "SWING", "BUY", "2026-12-04", "2026-12-03"],
    ]);
    expect(cur.find((s) => s.horizon === "SWING" && s.symbol === "TCS")!.composite).toBe(69);

    const tcs = await readSignalLog(h.db, { symbol: "TCS" });
    expect(tcs.map((l) => [l.date, l.horizon, l.previous, l.recommendation, l.change])).toEqual([
      ["2026-12-04", "POSITIONAL", "HOLD", "BUY", "Hold → Buy"],
      ["2026-12-03", "POSITIONAL", null, "HOLD", "First call: Hold"],
      ["2026-12-03", "SWING", null, "BUY", "First call: Buy"],
    ]);
    expect((await readSignalLog(h.db, { date: "2026-12-04" })).length).toBe(1);
    expect((await readCurrentSignals(h.db, ["INFY"])).length).toBe(1);
    expect(await readCurrentSignals(h.db, [])).toEqual([]);
  });

  it("brief states carry the component scores from the detail, not the whole detail", async () => {
    await applySignals(h.db, [row({ symbol: "WIPRO", detail: { thesis: "long text", components: { trend: 71, momentum: null } } })], [], null);
    expect(await readSignalStates(h.db, ["WIPRO", "TCS"])).toEqual([
      { symbol: "TCS", horizon: "POSITIONAL", recommendation: "BUY", composite: 68.2, regime: "BULLISH", since: "2026-12-04", components: {} },
      { symbol: "TCS", horizon: "SWING", recommendation: "BUY", composite: 69, regime: "BULLISH", since: "2026-12-03", components: {} },
      { symbol: "WIPRO", horizon: "SWING", recommendation: "BUY", composite: 68.2, regime: "BULLISH", since: "2026-12-03", components: { trend: 71, momentum: null } },
    ]);
    expect(await readSignalStates(h.db, [])).toEqual([]);
    expect((await readSignalStates(h.db)).length).toBe(4);
  });
});
