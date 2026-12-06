import type { PriceBar } from "../engine.js";

/**
 * Test bars along straight lines between anchor closes (index, price): each bar opens at the previous close and
 * trades `spread` above and below its close. Dates are consecutive weekdays from 2024-01-01.
 */
export function pathBars(
  anchors: ReadonlyArray<readonly [number, number]>,
  { spread = 0.5, volume = () => 1000 }: { spread?: number; volume?: (i: number) => number } = {},
): PriceBar[] {
  const closes: number[] = [];
  for (let a = 0; a + 1 < anchors.length; a++) {
    const [i0, p0] = anchors[a]!;
    const [i1, p1] = anchors[a + 1]!;
    for (let i = i0; i < i1; i++) closes.push(p0 + ((p1 - p0) * (i - i0)) / (i1 - i0));
  }
  closes.push(anchors[anchors.length - 1]![1]);
  const bars: PriceBar[] = [];
  let t = Date.UTC(2024, 0, 1);
  for (let i = 0; i < closes.length; i++) {
    while ([0, 6].includes(new Date(t).getUTCDay())) t += 86_400_000;
    const c = closes[i]!;
    const o = i === 0 ? c : closes[i - 1]!;
    bars.push({ date: new Date(t).toISOString().slice(0, 10), open: o, high: Math.max(o, c) + spread, low: Math.min(o, c) - spread, close: c, volume: volume(i) });
    t += 86_400_000;
  }
  return bars;
}
