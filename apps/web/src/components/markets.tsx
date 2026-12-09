import type { IndexRow, Mover, SectorRow } from "@/lib/server/queries";
import { QUADRANT_LABEL, QUADRANT_TONE, TONE_TEXT, formatNumber, int, level, pct, price, score, toneOf } from "@/lib/format";
import { SymbolLink } from "./signals";

const QUADRANT_CHIP: Record<string, string> = {
  up: "text-up bg-up-soft",
  warn: "text-warn bg-warn-soft",
  down: "text-down bg-down-soft",
  hold: "text-ink-2 bg-hold-soft",
  muted: "text-ink-3 bg-raised",
};

const chg = (a: number | null, b: number | null) => (a != null && b ? (a / b - 1) * 100 : null);

function Pct({ v, digits = 1 }: { v: number | null; digits?: number }) {
  return <span className={TONE_TEXT[toneOf(v)]}>{pct(v, digits)}</span>;
}

/** Volatility indices: a rise is not a gain, so their changes carry no up/down colour. */
const VOLATILITY = new Set(["India VIX"]);

/**
 * Index closes and returns over a session, a month (21 sessions), three months (63) and a year (250). Phones show
 * the session and the month.
 */
export function IndexTable({ rows }: { rows: IndexRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-xs text-ink-3">
            <th className="px-4 py-2.5 sm:px-5 text-left font-normal">Index</th>
            <th className="px-2.5 py-2.5 text-right font-normal">Close</th>
            <th className="px-2.5 py-2.5 text-right font-normal">Day</th>
            <th className="py-2.5 pr-4 pl-2.5 text-right font-normal whitespace-nowrap sm:pr-2">1 month</th>
            <th className="hidden px-2.5 py-2.5 text-right font-normal whitespace-nowrap sm:table-cell">3 months</th>
            <th className="hidden px-4 py-2.5 text-right font-normal whitespace-nowrap sm:table-cell sm:px-5">1 year</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const neutral = VOLATILITY.has(r.name);
            const cell = (v: number | null, digits = 1) => (neutral ? <span className="text-ink-2">{pct(v, digits)}</span> : <Pct v={v} digits={digits} />);
            return (
              <tr key={r.name} className="border-t border-line transition-colors first:border-t-0 hover:bg-raised/40">
                <td className="px-4 py-2.5 text-ink sm:px-5">
                  {r.name}
                  {neutral ? <span className="ml-1.5 text-2xs text-ink-3">volatility</span> : null}
                </td>
                <td className="num px-2.5 py-2.5 text-right text-ink">{level(r.last)}</td>
                <td className="num px-2.5 py-2.5 text-right">{cell(chg(r.last, r.d1), 2)}</td>
                <td className="num py-2.5 pr-4 pl-2.5 text-right sm:pr-2">{cell(chg(r.last, r.m1))}</td>
                <td className="num hidden px-2.5 py-2.5 text-right sm:table-cell">{cell(chg(r.last, r.m3))}</td>
                <td className="num hidden px-4 py-2.5 sm:px-5 text-right sm:table-cell">{cell(chg(r.last, r.y1))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function MoverList({ rows }: { rows: Mover[] }) {
  return (
    <ul>
      {rows.map((m) => (
        <li key={m.symbol} className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
          <div className="min-w-0">
            <SymbolLink symbol={m.symbol} name={m.name} />
            <div className="num mt-0.5 text-2xs text-ink-3">₹{formatNumber(m.tradedValueCr, 1)} crore traded</div>
          </div>
          <div className="shrink-0 text-right">
            <div className="num text-sm font-medium text-ink">{price(m.close)}</div>
            <div className={`num text-xs font-medium ${TONE_TEXT[toneOf(m.changePct)]}`}>
              {m.changePct > 0 ? "▲" : "▼"} {pct(m.changePct)}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A full ranking: relative-rotation quadrant, the RS ratio and its momentum (100 = in line with Nifty 50), and participation. */
export function SectorTable({ rows, composite = false }: { rows: SectorRow[]; composite?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-xs text-ink-3">
            <th className="px-4 py-2.5 sm:px-5 text-left font-normal">#</th>
            <th className="px-2.5 py-2.5 text-left font-normal">{composite ? "Sector" : "Index"}</th>
            <th className="px-2.5 py-2.5 text-left font-normal">Rotation</th>
            <th className="px-2.5 py-2.5 text-right font-normal">Score</th>
            <th className="hidden px-2.5 py-2.5 text-right font-normal sm:table-cell">RS ratio</th>
            <th className="hidden px-2.5 py-2.5 text-right font-normal sm:table-cell">RS momentum</th>
            <th className={`py-2.5 pl-2.5 text-right font-normal ${composite ? "pr-4 sm:pr-2" : "pr-4"}`}>3 months vs Nifty</th>
            {composite ? (
              <>
                <th className="hidden px-2.5 py-2.5 text-right font-normal md:table-cell">Stocks</th>
                <th className="hidden px-4 py-2.5 sm:px-5 text-right font-normal sm:table-cell">Above 50-day</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-line transition-colors first:border-t-0 hover:bg-raised/40">
              <td className="num px-4 py-2.5 sm:px-5 text-ink-3">{r.rank ?? "—"}</td>
              <td className="px-2.5 py-2.5 text-ink">{r.name}</td>
              <td className="px-2.5 py-2.5">
                <span className={`inline-block rounded px-1.5 text-2xs leading-5 font-medium ${QUADRANT_CHIP[QUADRANT_TONE[r.quadrant ?? ""] ?? "muted"]}`}>{QUADRANT_LABEL[r.quadrant ?? ""] ?? "—"}</span>
              </td>
              <td className="num px-2.5 py-2.5 text-right text-ink">{score(r.score)}</td>
              <td className="num hidden px-2.5 py-2.5 text-right text-ink-2 sm:table-cell">{r.rsTrend == null ? "—" : r.rsTrend.toFixed(1)}</td>
              <td className="num hidden px-2.5 py-2.5 text-right text-ink-2 sm:table-cell">{r.rsMomentum == null ? "—" : r.rsMomentum.toFixed(1)}</td>
              <td className={`num py-2.5 pl-2.5 text-right ${composite ? "pr-4 sm:pr-2" : "pr-4"}`}><Pct v={r.relative3m} /></td>
              {composite ? (
                <>
                  <td className="num hidden px-2.5 py-2.5 text-right text-ink-2 md:table-cell">{int(r.members)}</td>
                  <td className="num hidden px-4 py-2.5 sm:px-5 text-right text-ink-2 sm:table-cell">{r.above50Pct == null ? "—" : `${Math.round(r.above50Pct)}%`}</td>
                </>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TrendScores({ items }: { items: Array<{ name: string; score: number | null; close: number | null }> }) {
  return (
    <ul>
      {items.map((t) => {
        const tone = t.score == null ? "bg-ink-3" : t.score >= 60 ? "bg-up" : t.score <= 40 ? "bg-down" : "bg-hold";
        return (
          <li key={t.name} className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 first:border-t-0 sm:px-5">
            <span className="text-sm text-ink">{t.name}</span>
            <span className="flex items-center gap-3">
              <span className="relative h-1.5 w-28 overflow-hidden rounded-full bg-raised" aria-hidden="true">
                {t.score != null ? <span className={`absolute inset-y-0 left-0 rounded-full ${tone}`} style={{ width: `${t.score}%` }} /> : null}
              </span>
              <span className="num w-8 text-right text-sm font-medium text-ink">{score(t.score)}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
