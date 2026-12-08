import { describe, expect, it } from "vitest";
import type { PriceBar } from "../engine.js";
import { DEFAULT_ALERT_SETTINGS, alertSettingsFrom, evaluateAlerts, type AlertInput } from "./alerts.js";

const SESSION = "2026-12-08";

/** `n` weekdays ending on `end`, oldest first. */
function weekdays(end: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

/** Bars with the given closes (a 1% range around each) and volumes (1,000 by default), the last on `end`. */
function bars(closes: number[], opts: { end?: string; volumes?: number[] } = {}): PriceBar[] {
  const dates = weekdays(opts.end ?? SESSION, closes.length);
  return closes.map((c, i) => ({ date: dates[i]!, open: c, high: c * 1.005, low: c * 0.995, close: c, volume: opts.volumes?.[i] ?? 1000 }));
}

const flat = (n: number, value = 100) => Array.from({ length: n }, () => value);

function input(over: Partial<AlertInput> = {}): AlertInput {
  return { session: SESSION, settings: { ...DEFAULT_ALERT_SETTINGS }, holdings: [], watch: [], bars: new Map(), ...over };
}

describe("alerts on levels", () => {
  it("alerts once when a holding closes at its stop, and again only after the close recovers", () => {
    const holdings = [{ symbol: "AAA", stop: 95, target: 120 }];
    const below = new Map([["AAA", bars([...flat(30), 96, 94])]]);
    const first = evaluateAlerts(input({ holdings, bars: below }));
    expect(first.events.map((e) => [e.kind, e.symbol, e.severity])).toEqual([["STOP", "AAA", 2]]);
    expect(first.events[0]!.message).toBe("Closed at ₹94.00, at or below your stop of ₹95.00 (−1.1%).");
    expect(first.events[0]!.key).toBe(`STOP:AAA:${SESSION}`);
    expect(first.state).toEqual([
      { key: "STOP:AAA", active: true, level: 95 },
      { key: "TARGET:AAA", active: false, level: 120 },
    ]);

    // the next session, still below: quiet
    const state = new Map(first.state.map((s) => [s.key, s]));
    const next = bars([...flat(30), 96, 94, 93], { end: "2026-12-09" });
    expect(evaluateAlerts(input({ session: "2026-12-09", holdings, bars: new Map([["AAA", next]]), state })).events).toEqual([]);

    // back above, then below again: a new alert
    const back = evaluateAlerts(input({ session: "2026-12-09", holdings, bars: new Map([["AAA", bars([...flat(30), 94, 97], { end: "2026-12-09" })]]), state }));
    expect(back.events).toEqual([]);
    const again = evaluateAlerts({
      ...input({ session: "2026-12-10", holdings, bars: new Map([["AAA", bars([...flat(30), 94, 97, 94.5], { end: "2026-12-10" })]]) }),
      state: new Map(back.state.map((s) => [s.key, s])),
    });
    expect(again.events.map((e) => e.kind)).toEqual(["STOP"]);
  });

  it("alerts again when the user moves a stop that is already below the close", () => {
    const state = new Map([["STOP:AAA", { active: true, level: 95 }]]);
    const r = evaluateAlerts(input({ holdings: [{ symbol: "AAA", stop: 96, target: null }], bars: new Map([["AAA", bars([...flat(30), 94])]]), state }));
    expect(r.events.map((e) => e.kind)).toEqual(["STOP"]);
  });

  it("reports a target reached and watchlist levels, naming the list", () => {
    const r = evaluateAlerts(input({
      holdings: [{ symbol: "AAA", stop: 80, target: 110 }],
      watch: [
        { listId: 3, listName: "Breakouts", symbol: "BBB", above: 250, below: null },
        { listId: 3, listName: "Breakouts", symbol: "CCC", above: null, below: 50 },
      ],
      bars: new Map([
        ["AAA", bars([...flat(30), 111])],
        ["BBB", bars([...flat(30, 240), 251])],
        ["CCC", bars([...flat(30, 52), 49.5])],
      ]),
    }));
    const byKind = Object.fromEntries(r.events.map((e) => [e.kind, e]));
    expect(byKind.TARGET).toMatchObject({ symbol: "AAA", severity: 1, source: "HOLDING", title: "AAA reached your target" });
    expect(byKind.ABOVE).toMatchObject({ symbol: "BBB", source: "WATCHLIST", message: "Closed at ₹251.00, at or above your level of ₹250.00 on Breakouts." });
    expect(byKind.BELOW).toMatchObject({ symbol: "CCC", key: `BELOW:3:CCC:${SESSION}` });
  });

  it("checks no stock without a bar for the session, and keeps its rules", () => {
    const r = evaluateAlerts(input({
      holdings: [{ symbol: "AAA", stop: 95, target: null }],
      bars: new Map([["AAA", bars([...flat(30), 90], { end: "2026-12-07" })]]),
    }));
    expect(r.events).toEqual([]);
    expect(r.stale).toEqual(["AAA"]);
    expect(r.state).toEqual([]);
    expect(r.ruleKeys).toEqual(["STOP:AAA"]);
  });

  it("leaves switched-off alerts unchecked but keeps their rules", () => {
    const r = evaluateAlerts(input({
      settings: { ...DEFAULT_ALERT_SETTINGS, stopsAndTargets: false, watchLevels: false },
      holdings: [{ symbol: "AAA", stop: 95, target: null }],
      watch: [{ listId: 1, listName: "A", symbol: "BBB", above: 10, below: null }],
      bars: new Map([["AAA", bars([...flat(30), 90])], ["BBB", bars([...flat(30, 20), 20])]]),
    }));
    expect(r.events).toEqual([]);
    expect(r.state).toEqual([]);
    expect(r.ruleKeys).toEqual(["STOP:AAA", "ABOVE:1:BBB"]);
  });
});

describe("alerts on calls and the market", () => {
  const held = [{ symbol: "AAA", stop: null, target: null }];
  const watch = [{ listId: 1, listName: "Ideas", symbol: "BBB", above: null, below: null }];
  const traded = new Map([["AAA", bars(flat(30))], ["BBB", bars(flat(30))]]);

  it("compares the call before the session with the call after it", () => {
    const r = evaluateAlerts(input({
      holdings: held, watch, bars: traded,
      calls: [
        { id: 1, symbol: "AAA", horizon: "SWING", previous: "HOLD", recommendation: "BUY" },
        { id: 2, symbol: "AAA", horizon: "SWING", previous: "BUY", recommendation: "HOLD" }, // back where it started
        { id: 3, symbol: "AAA", horizon: "POSITIONAL", previous: "BUY", recommendation: "SELL", change: "Buy → Sell; composite 61 → 38" },
        { id: 4, symbol: "BBB", horizon: "SWING", previous: "HOLD", recommendation: "BUY" },
        { id: 5, symbol: "BBB", horizon: "POSITIONAL", previous: null, recommendation: "BUY" }, // a first call
        { id: 6, symbol: "BBB", horizon: "POSITIONAL", previous: "BUY", recommendation: "INSUFFICIENT_DATA" },
        { id: 7, symbol: "ZZZ", horizon: "SWING", previous: "HOLD", recommendation: "BUY" }, // neither held nor watched
      ],
    }));
    expect(r.events.map((e) => [e.symbol, e.detail.horizon, e.severity])).toEqual([
      ["AAA", "POSITIONAL", 2],
      ["BBB", "SWING", 1],
    ]);
    expect(r.events[0]).toMatchObject({ title: "AAA: positional call changed from buy to sell", message: "Buy → Sell; composite 61 → 38." });
    expect(r.events[1]!.detail.lists).toEqual(["Ideas"]);
  });

  it("reports a change of market regime on the session only", () => {
    const turn = evaluateAlerts(input({ regime: { date: SESSION, label: "BEARISH", previous: "SIDEWAYS", score: 31 } }));
    expect(turn.events).toHaveLength(1);
    expect(turn.events[0]).toMatchObject({ kind: "REGIME", symbol: null, source: "MARKET", severity: 2, title: "Market regime turned bearish" });
    expect(turn.events[0]!.message).toContain("no stock gets a buy call");
    expect(evaluateAlerts(input({ regime: { date: "2026-12-07", label: "BEARISH", previous: "SIDEWAYS" } })).events).toEqual([]);
    expect(evaluateAlerts(input({ regime: { date: SESSION, label: "BULLISH", previous: "BULLISH" } })).events).toEqual([]);
    expect(evaluateAlerts(input({ settings: { ...DEFAULT_ALERT_SETTINGS, regime: false }, regime: { date: SESSION, label: "BEARISH", previous: "SIDEWAYS" } })).events).toEqual([]);
  });
});

describe("alerts on price action and volume", () => {
  const watch = (symbol: string) => [{ listId: 1, listName: "Ideas", symbol, above: null, below: null }];

  it("reports a close above the 52-week high, with its volume, and not the volume again", () => {
    const closes = [...flat(299), 103];
    const volumes = [...flat(299, 1000), 2500];
    const r = evaluateAlerts(input({ watch: watch("AAA"), bars: new Map([["AAA", bars(closes, { volumes })]]) }));
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ kind: "BREAKOUT", title: "AAA broke out above its 52-week high", severity: 1, detail: { against: "52w" } });
    expect(r.events[0]!.message).toBe("Closed at ₹103.00 above ₹100.50, on 2.5 times its average volume; +3.0% on the day.");
  });

  it("counts a break of the 20-session high only on volume", () => {
    // a higher peak within the year, so 103 is a 20-session high but not a 52-week one
    const closes = [...flat(200, 110), ...flat(99, 100), 103];
    const quiet = evaluateAlerts(input({ watch: watch("AAA"), bars: new Map([["AAA", bars(closes)]]) }));
    expect(quiet.events).toEqual([]);
    const loud = evaluateAlerts(input({ watch: watch("AAA"), bars: new Map([["AAA", bars(closes, { volumes: [...flat(299, 1000), 2000] })]]) }));
    expect(loud.events.map((e) => [e.kind, e.detail.against])).toEqual([["BREAKOUT", "range"]]);
  });

  it("puts a holding's breakdown first, as one to act on", () => {
    const r = evaluateAlerts(input({
      holdings: [{ symbol: "AAA", stop: null, target: null }],
      watch: watch("BBB"),
      bars: new Map([["AAA", bars([...flat(299), 97])], ["BBB", bars([...flat(299), 103])]]),
    }));
    expect(r.events.map((e) => [e.kind, e.symbol, e.severity])).toEqual([
      ["BREAKDOWN", "AAA", 2],
      ["BREAKOUT", "BBB", 1],
    ]);
  });

  it("reports unusual volume at or above the chosen multiple", () => {
    const b = bars([...flat(40), 100.2], { volumes: [...flat(40, 1000), 3000] });
    const r = evaluateAlerts(input({ holdings: [{ symbol: "AAA", stop: null, target: null }], bars: new Map([["AAA", b]]) }));
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ kind: "VOLUME", severity: 1, title: "AAA traded 3.0 times its usual volume" });
    const higher = evaluateAlerts(input({ settings: { ...DEFAULT_ALERT_SETTINGS, volumeMultiple: 4 }, holdings: [{ symbol: "AAA", stop: null, target: null }], bars: new Map([["AAA", b]]) }));
    expect(higher.events).toEqual([]);
  });
});

describe("alert settings", () => {
  it("keeps valid stored values and the defaults for the rest", () => {
    expect(alertSettingsFrom(null)).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(alertSettingsFrom({ regime: false, volumeMultiple: 3, telegram: "yes", breakouts: 0, extra: 1 })).toEqual({ ...DEFAULT_ALERT_SETTINGS, regime: false, volumeMultiple: 3 });
    expect(alertSettingsFrom({ volumeMultiple: 0.5 }).volumeMultiple).toBe(DEFAULT_ALERT_SETTINGS.volumeMultiple);
  });
});
