import { describe, expect, it } from "vitest";
import { MACRO_CONDITIONS, readingAsOf, testConditions, type MacroCondition } from "./conditions.js";
import { mulberry32 } from "./random.js";

const day = (i: number) => new Date(Date.UTC(2023, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const daily = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ date: day(i), value: f(i) }));
const condition = (key: string) => MACRO_CONDITIONS.find((c) => c.key === key)!;

describe("readings as of a day", () => {
  it("never uses a reading that was not out yet", () => {
    const s = daily(10, (i) => i);
    expect(readingAsOf(s, day(5), 1)).toEqual({ date: day(4), value: 4 });
    expect(readingAsOf(s, day(5), 0)!.value).toBe(5);
    expect(readingAsOf(s, day(0), 1)).toBeNull();
    expect(readingAsOf(undefined, day(5), 1)).toBeNull();
  });
});

describe("macro conditions", () => {
  it("rupee: a jump on the day itself does not count until the next day", () => {
    const s = { USDINR: daily(60, (i) => (i < 50 ? 80 : 82)) };
    expect(condition("rupeeFalling").holds(s, day(50))).toBe(false);
    expect(condition("rupeeFalling").holds(s, day(51))).toBe(true);
    expect(condition("rupeeFalling").holds(s, day(10))).toBeNull(); // no reading a month before
    expect(condition("rupeeFalling").holds(s, day(90))).toBeNull(); // the readings ended long ago
  });

  it("oil waits a week for publication; two of three needs all three known", () => {
    const s = { BRENT_USD: daily(60, (i) => (i < 40 ? 70 : 80)), USDINR: daily(60, (i) => (i < 40 ? 80 : 82)), US_10Y: daily(60, () => 4) };
    expect(condition("oilRising").holds(s, day(47))).toBe(false);
    expect(condition("oilRising").holds(s, day(48))).toBe(true);
    expect(condition("twoOfThree").holds(s, day(48))).toBe(true);
    expect(condition("twoOfThree").holds({ ...s, US_10Y: [] }, day(48))).toBeNull();
  });

  it("repo rate: the direction of the last change; inflation: only once published", () => {
    const repo = { INDIA_REPO_RATE: daily(100, (i) => (i < 30 ? 6 : i < 60 ? 6.5 : 6.25)) };
    expect(condition("ratesRising").holds(repo, day(20))).toBeNull();
    expect(condition("ratesRising").holds(repo, day(40))).toBe(true);
    expect(condition("ratesRising").holds(repo, day(70))).toBe(false);
    const cpi = { INDIA_CPI_YOY: [{ date: "2023-01-31", value: 5 }, { date: "2023-02-28", value: 7 }] };
    expect(condition("inflationHigh").holds(cpi, "2023-03-10")).toBe(false);
    expect(condition("inflationHigh").holds(cpi, "2023-03-21")).toBe(true);
  });
});

describe("testing a condition on trades", () => {
  // the condition stands in every even month
  const even: MacroCondition = { key: "even", label: "even months", holds: (_s, d) => Number(d.slice(5, 7)) % 2 === 0 };
  const rand = mulberry32(7);
  const trades = (edge: (i: number) => number) =>
    Array.from({ length: 1460 }, (_, i) => ({ signalDate: day(i), netReturnPct: (rand() - 0.5) * 4 + (even.holds({}, day(i)) ? -edge(i) : 0) }));

  it("supports a rule that helps in both periods, and measures the gain", () => {
    const { results, split } = testConditions(trades(() => 2), {}, [even])!;
    const r = results[0]!;
    expect(r.supported).toBe(true);
    expect(r.early.gainPct!).toBeCloseTo(2, 0);
    expect(r.early.to).toBe(split);
    expect(r.early.under + r.early.otherwise + r.late.under + r.late.otherwise).toBe(1460);
  });

  it("finds nothing in noise", () => {
    let supported = 0;
    for (let i = 0; i < 40; i++) if (testConditions(trades(() => 0), {}, [even], { resamples: 300 })!.results[0]!.supported) supported++;
    expect(supported).toBeLessThanOrEqual(1);
  });

  it("does not support one that helped only early, or not at all, or with too few blocks", () => {
    expect(testConditions(trades((i) => (i < 876 ? 2 : -1)), {}, [even])!.results[0]!.supported).toBe(false);
    expect(testConditions(trades(() => 0), {}, [even])!.results[0]!.supported).toBe(false);
    const short = testConditions(trades(() => 2).slice(0, 120), {}, [even])!.results[0]!;
    expect(short.early.lowPct).toBeNull();
    expect(short.supported).toBe(false);
    expect(testConditions([], {}, [even])).toBeNull();
  });

  it("counts trades whose condition is not known, and leaves them out", () => {
    const r = testConditions([{ signalDate: "2024-01-05", netReturnPct: 1 }], {})!.results;
    expect(r).toHaveLength(MACRO_CONDITIONS.length);
    expect(r.every((x) => x.unknown === 1 && x.early.under === 0 && x.early.gainPct == null)).toBe(true);
  });
});
