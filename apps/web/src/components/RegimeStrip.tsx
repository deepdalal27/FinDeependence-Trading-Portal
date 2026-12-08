import type { RegimePoint } from "@/lib/server/queries";
import { REGIME_LABEL, formatDate } from "@/lib/format";

const FILL: Record<string, string> = {
  BULLISH: "var(--color-up)",
  BEARISH: "var(--color-down)",
  SIDEWAYS: "var(--color-hold)",
  INSUFFICIENT_DATA: "var(--color-line-strong)",
};

/** The market regime of every session over the last year, as runs of one label; hover a run for its dates. */
export function RegimeStrip({ points }: { points: RegimePoint[] }) {
  if (points.length < 2) return null;
  const runs: Array<{ label: string; from: string; to: string; start: number; n: number }> = [];
  points.forEach((p, i) => {
    const last = runs.at(-1);
    if (last && last.label === p.label) {
      last.to = p.date;
      last.n++;
    } else runs.push({ label: p.label, from: p.date, to: p.date, start: i, n: 1 });
  });
  const total = points.length;
  const months: Array<{ i: number; label: string }> = [];
  for (let i = 1; i < total; i++) {
    if (points[i]!.date.slice(0, 7) !== points[i - 1]!.date.slice(0, 7)) months.push({ i, label: formatDate(points[i]!.date, { year: false }).replace(/^\d+ /, "") });
  }
  const shown = new Set(Object.keys(FILL).filter((k) => runs.some((r) => r.label === k)));
  return (
    <figure className="m-0">
      <div className="relative h-3 w-full overflow-hidden rounded-sm" role="img" aria-label={`Market regime over ${total} sessions, ${formatDate(points[0]!.date)} to ${formatDate(points.at(-1)!.date)}`}>
        {runs.map((r) => (
          <span
            key={r.start}
            title={`${REGIME_LABEL[r.label] ?? r.label}: ${formatDate(r.from)} to ${formatDate(r.to)} (${r.n} sessions)`}
            className="absolute top-0 h-full border-r-2 border-panel last:border-r-0"
            style={{ left: `${(r.start / total) * 100}%`, width: `${(r.n / total) * 100}%`, background: FILL[r.label] ?? FILL.INSUFFICIENT_DATA }}
          />
        ))}
      </div>
      <div className="relative mt-1 h-4 text-2xs text-ink-3" aria-hidden="true">
        {months.filter((_, k) => k % 2 === 0).map((m) => (
          <span key={m.i} className="absolute -translate-x-1/2" style={{ left: `${(m.i / total) * 100}%` }}>
            {m.label}
          </span>
        ))}
      </div>
      <figcaption className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-ink-3">
        {[...shown].map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 rounded-[2px]" style={{ background: FILL[k] }} />
            {REGIME_LABEL[k] ?? k}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
