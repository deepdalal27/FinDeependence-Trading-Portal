/**
 * No look-ahead: every value at bar k must be computable from bars 0..k alone. For each indicator in the engine,
 * the value at k on the full history must equal the value at k when the history is cut off at k.
 */
import { describe, expect, it } from "vitest";
import { loadReference } from "./__fixtures__/load.js";
import { computeIndicators, type PriceBar } from "./engine.js";

const s = loadReference().synthetic;
const bars: PriceBar[] = s.date.map((date, i) => ({
  date, open: s.open[i]!, high: s.high[i]!, low: s.low[i]!, close: s.close[i]!, volume: s.volume[i]!, tradedValue: s.tradedValue[i]!,
}));
const bench = s.date.map((date, i) => ({ date, close: s.bench[i]! }));

/** Every series in an indicator set, by path ("macd.signal", "sma.200", …). */
function flatten(x: unknown, path = "", out = new Map<string, Array<number | boolean | null>>()) {
  if (Array.isArray(x)) {
    if (path !== "dates") out.set(path, x as Array<number | null>);
  } else if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) flatten(v, path ? `${path}.${k}` : k, out);
  }
  return out;
}

describe("no look-ahead in any indicator", () => {
  const full = flatten(computeIndicators(bars, { benchmark: bench }));
  it("covers the benchmark-relative indicators too", () => {
    expect([...full.keys()]).toEqual(expect.arrayContaining(["benchmark.beta252", "benchmark.relativeStrength.mansfield", "ichimoku.spanB"]));
    expect(full.size).toBeGreaterThan(40);
  });
  it.each([25, 60, 120, 199, 260, 300, 398])("values at bar %i only use bars up to it", (k) => {
    const cut = flatten(computeIndicators(bars.slice(0, k + 1), { benchmark: bench.slice(0, k + 1) }));
    const differing = [...full.keys()].filter((key) => !Object.is(full.get(key)![k], cut.get(key)![k]));
    expect(differing).toEqual([]);
  });
  it("every series has a defined value by the end of a 400-session history", () => {
    const stillNull = [...full.entries()].filter(([key, v]) => v.at(-1) == null && key !== "deliveryPercent").map(([key]) => key);
    expect(stillNull).toEqual([]);
  });
});
