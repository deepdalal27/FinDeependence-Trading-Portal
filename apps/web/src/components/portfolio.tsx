import Link from "next/link";
import type { Route } from "next";
import type { ReactNode } from "react";
import type { RiskBreach } from "@fd/quant";
import { deleteTradeAction } from "@/lib/server/actions";
import type { Allocation, HoldingView, PortfolioView, TradeView } from "@/lib/portfolio";
import { CAP_LABEL, NA, TONE_TEXT, formatDate, formatInr, int, pct, price, toneOf, type Tone } from "@/lib/format";
import { ConfirmButton } from "./forms";
import { Rec } from "./Rec";

/** Whole rupees, and with a sign for changes ("+₹1,250", "-₹300"). */
export const rupees = (v: number | null | undefined) => formatInr(v, 0);
export const signedRupees = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NA : `${v > 0 ? "+" : ""}${formatInr(v, 0)}`);
const shares = (v: number) => (Math.abs(v - Math.round(v)) < 1e-6 ? int(v) : v.toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const stockHref = (symbol: string) => `/stock/${encodeURIComponent(symbol)}` as Route;
export const editHref = (symbol: string) => `/portfolio?edit=${encodeURIComponent(symbol)}#plan` as Route;

function Tile({ label, value, sub, tone, lead = false }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; lead?: boolean }) {
  return (
    <div className="min-w-0 bg-panel px-4 py-3.5 sm:px-5">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className={`figure mt-1 font-semibold ${lead ? "text-[26px] leading-8" : "text-[21px] leading-7"} ${tone ? TONE_TEXT[tone] : "text-ink"}`}>{value}</dd>
      {sub ? <dd className="num mt-0.5 text-2xs text-ink-3">{sub}</dd> : null}
    </div>
  );
}

export function SummaryTiles({ v }: { v: PortfolioView }) {
  const s = v.summary;
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-3 xl:grid-cols-6">
      <Tile lead label="Total value" value={rupees(s.total)} sub={`holdings ${rupees(s.holdingsValue)}, cash ${rupees(s.cash)}`} />
      <Tile
        lead
        label="Profit and loss"
        value={signedRupees(s.pnl)}
        tone={toneOf(s.pnl)}
        sub={s.returnPct == null ? undefined : `${pct(s.returnPct)} of ${rupees(s.capital)} capital`}
      />
      <Tile
        label={v.session ? `On ${formatDate(v.session, { year: false })}` : "Last session"}
        value={signedRupees(s.dayChange)}
        tone={toneOf(s.dayChange)}
        sub={s.dayChange == null ? "no change recorded for the latest session" : pct(s.dayChangePct)}
      />
      <Tile label="Unrealised" value={signedRupees(s.unrealised)} tone={toneOf(s.unrealised)} sub={`on a cost of ${rupees(s.costBasis)}`} />
      <Tile label="Realised" value={signedRupees(s.realised)} tone={toneOf(s.realised)} sub={`charges paid ${rupees(s.charges)}`} />
      <Tile label="Invested" value={s.exposurePct == null ? NA : `${s.exposurePct.toFixed(0)}%`} sub="of the total value, the rest in cash" />
    </dl>
  );
}

const BREACH_ICON = (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="mt-0.5 shrink-0">
    <path d="M7 1.5 13 12.5H1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M7 5.5v3.2M7 10.4v.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export function BreachList({ breaches }: { breaches: RiskBreach[] }) {
  if (!breaches.length)
    return (
      <p className="flex items-center gap-2 px-4 pb-4 text-sm text-ink-2 sm:px-5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="shrink-0 text-up">
          <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="m4.6 7.2 1.7 1.7 3.2-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        No limit is breached.
      </p>
    );
  return (
    <ul className="space-y-1.5 px-4 pb-4 sm:px-5">
      {breaches.map((b) => (
        <li key={`${b.code}:${b.key}`} className="flex gap-2 text-sm text-warn">
          {BREACH_ICON}
          <span>{b.message.charAt(0).toUpperCase() + b.message.slice(1)}.</span>
        </li>
      ))}
    </ul>
  );
}

function PlanCell({ h }: { h: HoldingView }) {
  return (
    <div className="text-right whitespace-nowrap">
      <span className="num block text-ink-2">
        <span className="text-2xs text-ink-3">stop </span>
        {h.stop != null ? price(h.stop) : NA}
      </span>
      <span className="num block text-ink-2">
        <span className="text-2xs text-ink-3">target </span>
        {h.target != null ? price(h.target) : NA}
      </span>
      {h.belowStop ? <span className="block text-2xs text-down">▼ at or below the stop</span> : null}
      {h.atTarget ? <span className="block text-2xs text-up">▲ target reached</span> : null}
      <Link href={editHref(h.symbol)} className="link text-2xs text-ink-3">
        Edit
      </Link>
    </div>
  );
}

function Calls({ h }: { h: HoldingView }) {
  return (
    <span className="flex flex-col items-end gap-0.5 text-xs">
      {h.swing ? (
        <span className="whitespace-nowrap">
          <span className="text-ink-3">Swing </span>
          <Rec rec={h.swing} plain />
        </span>
      ) : null}
      {h.positional ? (
        <span className="whitespace-nowrap">
          <span className="text-ink-3">Positional </span>
          <Rec rec={h.positional} plain />
        </span>
      ) : null}
      {!h.swing && !h.positional ? <span className="text-ink-3">No call</span> : null}
    </span>
  );
}

function CloseCell({ h }: { h: HoldingView }) {
  return (
    <>
      <span className="num text-ink">{price(h.close)}</span>
      {h.stale ? <span className="block text-2xs text-warn">{h.closeDate ? `close of ${formatDate(h.closeDate, { year: false })}` : "no price"}</span> : null}
    </>
  );
}

/** Holdings: cards on a phone, a table from large screens. */
export function HoldingsTable({ holdings }: { holdings: HoldingView[] }) {
  return (
    <>
      <ul className="divide-y divide-line border-t border-line lg:hidden">
        {holdings.map((h) => (
          <li key={h.symbol} className="px-4 py-3.5 sm:px-5">
            <div className="flex items-baseline justify-between gap-3">
              <Link href={stockHref(h.symbol)} className="font-display text-[17px] font-semibold text-ink">
                {h.symbol}
              </Link>
              <span className="figure text-[17px] font-semibold text-ink">{rupees(h.value)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-xs text-ink-3">
              <span className="truncate">{h.name ?? h.sector ?? ""}</span>
              <span className="num shrink-0">{h.weightPct == null ? NA : `${h.weightPct.toFixed(1)}% of total`}</span>
            </div>
            <dl className="mt-2.5 grid grid-cols-3 gap-x-3 gap-y-2.5 text-sm">
              <div>
                <dt className="text-2xs text-ink-3">Shares at cost</dt>
                <dd className="num text-ink-2">
                  {shares(h.shares)}
                  <span className="block text-2xs text-ink-3">at {price(h.averageCost)}</span>
                </dd>
              </div>
              <div>
                <dt className="text-2xs text-ink-3">Close, day</dt>
                <dd className="num text-ink-2">
                  {price(h.close)}
                  <span className={`block text-2xs ${TONE_TEXT[toneOf(h.dayChangePct)]}`}>{pct(h.dayChangePct, 1)}</span>
                  {h.stale ? <span className="block text-2xs text-warn">{h.closeDate ? `close of ${formatDate(h.closeDate, { year: false })}` : "no price"}</span> : null}
                </dd>
              </div>
              <div>
                <dt className="text-2xs text-ink-3">Unrealised</dt>
                <dd className={`num ${TONE_TEXT[toneOf(h.unrealised)]}`}>
                  {signedRupees(h.unrealised)}
                  <span className="block text-2xs">{pct(h.unrealisedPct, 1)}</span>
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-2xs text-ink-3">Stop / target</dt>
                <dd className="num text-ink-2">
                  {h.stop != null ? price(h.stop) : "no stop"} / {h.target != null ? price(h.target) : "no target"}
                  {h.belowStop ? <span className="ml-1 text-2xs text-down">▼ at or below the stop</span> : null}
                  {h.atTarget ? <span className="ml-1 text-2xs text-up">▲ target reached</span> : null}
                  <Link href={editHref(h.symbol)} className="link ml-2 text-xs">
                    Edit
                  </Link>
                </dd>
              </div>
              <div>
                <dt className="text-2xs text-ink-3">Risk to stop</dt>
                <dd className="num text-ink-2">{h.riskToStop == null ? NA : rupees(h.riskToStop)}</dd>
              </div>
            </dl>
            <div className="mt-2 flex justify-end">
              <Calls h={h} />
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full text-sm">
          <thead className="text-xs text-ink-3">
            <tr className="border-y border-line">
              <th scope="col" className="px-2.5 py-2.5 pl-5 text-left font-normal">Stock</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Shares</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Average cost</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Close</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Day</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Value</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Unrealised</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Your plan</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Risk to stop</th>
              <th scope="col" className="px-2.5 py-2.5 pr-5 text-right font-normal">Calls</th>
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => (
              <tr key={h.symbol} className="border-t border-line align-top transition-colors first:border-t-0 hover:bg-raised/40">
                <td className="max-w-[240px] px-2.5 py-3 pl-5">
                  <Link href={stockHref(h.symbol)} className="font-display text-[15px] font-semibold text-ink transition-colors hover:text-gold">
                    {h.symbol}
                  </Link>
                  <span className="block truncate text-xs text-ink-3">{h.name ?? ""}</span>
                  <span className="block truncate text-2xs text-ink-3">
                    {h.sector ?? "Sector not classified"}
                    {h.cap ? `, ${CAP_LABEL[h.cap]?.toLowerCase() ?? h.cap}` : ""}
                  </span>
                </td>
                <td className="num px-2.5 py-3 text-right text-ink-2">{shares(h.shares)}</td>
                <td className="num px-2.5 py-3 text-right text-ink-2">{price(h.averageCost)}</td>
                <td className="px-2.5 py-3 text-right">
                  <CloseCell h={h} />
                </td>
                <td className={`num px-2.5 py-3 text-right ${TONE_TEXT[toneOf(h.dayChangePct)]}`}>{pct(h.dayChangePct, 1)}</td>
                <td className="whitespace-nowrap px-2.5 py-3 text-right">
                  <span className="num font-semibold text-ink">{rupees(h.value)}</span>
                  <span className="num block text-2xs text-ink-3">{h.weightPct == null ? NA : `${h.weightPct.toFixed(1)}%`}</span>
                </td>
                <td className={`whitespace-nowrap px-2.5 py-3 text-right ${TONE_TEXT[toneOf(h.unrealised)]}`}>
                  <span className="num font-semibold">{signedRupees(h.unrealised)}</span>
                  <span className="num block text-2xs">{pct(h.unrealisedPct, 1)}</span>
                </td>
                <td className="px-2.5 py-3">
                  <PlanCell h={h} />
                </td>
                <td className="whitespace-nowrap px-2.5 py-3 text-right">
                  <span className="num text-ink-2">{h.riskToStop == null ? NA : rupees(h.riskToStop)}</span>
                  <span className="num block text-2xs text-ink-3">{h.riskToStopPct == null ? "" : `${h.riskToStopPct.toFixed(2)}%`}</span>
                </td>
                <td className="px-2.5 py-3 pr-5">
                  <Calls h={h} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Weights as thin bars on a 0–100% scale (the rest is cash and other groups): one hue, since only the size matters. */
export function AllocationBars({ rows, label }: { rows: Allocation[]; label: (key: string) => string }) {
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate text-ink-2">{label(r.label)}</span>
            <span className="num shrink-0 font-medium text-ink">
              {r.weightPct.toFixed(1)}% <span className="text-xs font-normal text-ink-3">{rupees(r.value)}</span>
            </span>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-raised" aria-hidden="true">
            <div className="h-1.5 rounded-full bg-teal/75" style={{ width: `${Math.min(100, Math.max(0.5, r.weightPct))}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function LedgerTable({ trades }: { trades: TradeView[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-ink-3">
          <tr className="border-y border-line">
            <th scope="col" className="hidden px-2.5 py-2.5 pl-5 text-left font-normal sm:table-cell">Date</th>
            <th scope="col" className="px-2.5 py-2.5 pl-4 text-left font-normal sm:pl-2.5">Trade</th>
            <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Shares</th>
            <th scope="col" className="px-2.5 py-2.5 text-right font-normal">Price</th>
            <th scope="col" className="hidden px-2.5 py-2.5 text-right font-normal sm:table-cell">Charges</th>
            <th scope="col" className="hidden px-2.5 py-2.5 text-right font-normal sm:table-cell">Amount</th>
            <th scope="col" className="hidden px-2.5 py-2.5 text-left font-normal md:table-cell">Note</th>
            <th scope="col" className="px-2.5 py-2.5 pr-4 text-right font-normal sm:pr-5">
              <span className="sr-only">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t) => (
            <tr key={t.id} className="border-t border-line align-top transition-colors first:border-t-0 hover:bg-raised/40">
              <td className="num hidden px-2.5 py-2.5 pl-5 whitespace-nowrap text-ink-2 sm:table-cell">{formatDate(t.date)}</td>
              <td className="px-2.5 py-2.5 pl-4 sm:pl-2.5 sm:whitespace-nowrap">
                <span className={`hidden sm:inline ${t.side === "BUY" ? "text-up" : "text-down"}`}>{t.side === "BUY" ? "Bought " : "Sold "}</span>
                <Link href={stockHref(t.symbol)} className="font-display font-semibold text-ink transition-colors hover:text-gold">
                  {t.symbol}
                </Link>
                <span className="num block text-2xs text-ink-3 sm:hidden">
                  <span className={t.side === "BUY" ? "text-up" : "text-down"}>{t.side === "BUY" ? "Bought" : "Sold"}</span> on {formatDate(t.date)}
                </span>
              </td>
              <td className="num px-2.5 py-2.5 text-right text-ink-2">
                {shares(t.quantity)}
                {t.factor !== 1 ? <span className="block text-2xs text-ink-3">{shares(t.adjustedQuantity)} today</span> : null}
              </td>
              <td className="num px-2.5 py-2.5 text-right text-ink-2">
                {price(t.price)}
                {t.factor !== 1 ? <span className="block text-2xs text-ink-3">{price(t.adjustedPrice)} today</span> : null}
              </td>
              <td className="num hidden px-2.5 py-2.5 text-right text-ink-3 sm:table-cell">{t.charges ? price(t.charges) : NA}</td>
              <td className="num hidden px-2.5 py-2.5 text-right text-ink-2 sm:table-cell">{rupees(t.quantity * t.price)}</td>
              <td className="hidden max-w-[220px] truncate px-2.5 py-2.5 text-xs text-ink-3 md:table-cell">{t.note ?? ""}</td>
              <td className="px-2.5 py-2.5 pr-4 text-right sm:pr-5">
                <ConfirmButton action={deleteTradeAction} hidden={{ id: t.id }} label="Delete" confirm="Tap again to delete" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
