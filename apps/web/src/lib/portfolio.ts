/**
 * The user's portfolio and watchlists as the pages show them, built from what the database holds. Pure functions,
 * so they are tested without a database. Every price is put in today's share terms (the factor of each later split
 * or bonus), like the rest of the portal: stored prices stay as traded.
 */
import {
  adjustLevel,
  buildLedger,
  concentration,
  lossLimits,
  portfolioRisk,
  valueHistory,
  type Concentration,
  type Recommendation,
  type RiskBreach,
  type RiskSettings,
  type ScalingEvent,
} from "@fd/quant";
import type { CurvePoint } from "@/lib/server/queries";
import type { Close, PortfolioData, WatchlistData } from "@/lib/server/userdata";

const NOT_CLASSIFIED = "Not classified";

/** Closes in today's share terms. */
export function adjustCloses(list: readonly Close[], events: readonly ScalingEvent[] = []): Close[] {
  return events.length ? list.map((c) => ({ date: c.date, close: adjustLevel(c.close, c.date, events) })) : [...list];
}

const change = (now: number | null | undefined, then: number | null | undefined) =>
  now != null && then != null && then > 0 ? (100 * (now - then)) / then : null;

// ---------------------------------------------------------------- portfolio

export interface HoldingView {
  symbol: string;
  name: string | null;
  sector: string | null;
  cap: string | null;
  /** Shares held, in today's terms. */
  shares: number;
  /** ₹ a share, buy charges included. */
  averageCost: number;
  costBasis: number;
  close: number | null;
  closeDate: string | null;
  /** The last close is older than the latest session: the stock did not trade that day, or no price is stored. */
  stale: boolean;
  dayChangePct: number | null;
  value: number | null;
  /** Share of the portfolio's total value (holdings and cash). */
  weightPct: number | null;
  unrealised: number | null;
  unrealisedPct: number | null;
  /** Realised on this stock over the whole ledger, after charges. */
  realised: number;
  /** The user's stop and target in today's prices, and the session they were set in. */
  stop: number | null;
  target: number | null;
  planBasisDate: string | null;
  /** The swing signal's stop, a reference for a holding without its own. */
  signalStop: number | null;
  /** Loss if the stock fell to the stop, ₹ and % of the total. */
  riskToStop: number | null;
  riskToStopPct: number | null;
  belowStop: boolean;
  atTarget: boolean;
  swing: Recommendation | null;
  positional: Recommendation | null;
  openedOn: string;
  lastTradeOn: string;
}

export interface TradeView {
  id: number;
  symbol: string;
  side: "BUY" | "SELL";
  date: string;
  /** As entered. */
  quantity: number;
  price: number;
  charges: number;
  note: string | null;
  /** Product of the factors of the splits and bonuses since the trade (1: none), and the trade in today's terms. */
  factor: number;
  adjustedQuantity: number;
  adjustedPrice: number;
}

export interface Allocation {
  label: string;
  value: number;
  weightPct: number;
}

export interface PortfolioView {
  empty: boolean;
  session: string | null;
  settings: RiskSettings;
  settingsSaved: boolean;
  holdings: HoldingView[];
  closed: Array<{ symbol: string; name: string | null; realised: number }>;
  trades: TradeView[];
  summary: {
    capital: number;
    /** Capital, less purchases, plus sales, after charges. */
    cash: number;
    holdingsValue: number;
    total: number;
    costBasis: number;
    unrealised: number;
    realised: number;
    charges: number;
    /** Realised plus unrealised, and that as % of the capital. */
    pnl: number;
    returnPct: number | null;
    /** The last session's change of the total value (trades that day at their prices). */
    dayChange: number | null;
    dayChangePct: number | null;
    exposurePct: number | null;
  };
  /** The total value at each close from the first trade (or HISTORY_DAYS back), with Nifty 50 on the same sessions. */
  curve: CurvePoint[];
  curveReturnPct: number | null;
  niftyReturnPct: number | null;
  sectors: Allocation[];
  sizes: Allocation[];
  cashWeightPct: number | null;
  concentration: Concentration;
  risk: {
    openRiskPct: number | null;
    averageCorrelation: number | null;
    correlatedPairs: Array<{ a: string; b: string; correlation: number }>;
    drawdownPct: number | null;
  };
  breaches: RiskBreach[];
  /** Data problems that make a figure incomplete, in words. */
  issues: string[];
}

export function buildPortfolio(d: PortfolioData): PortfolioView {
  const ledger = buildLedger(d.trades, d.events);
  const notes = new Map(d.trades.map((t) => [t.id, t]));
  const adjusted = new Map<string, Close[]>();
  for (const [symbol, list] of d.closes) adjusted.set(symbol, adjustCloses(list, d.events.get(symbol)));
  const plans = new Map(d.plans.map((p) => [p.symbol, p]));
  const issues: string[] = ledger.issues.map((i) => i.message.charAt(0).toUpperCase() + i.message.slice(1) + ".");

  const holdings: HoldingView[] = ledger.open.map((o) => {
    const list = adjusted.get(o.symbol) ?? [];
    const last = list.at(-1) ?? null;
    const prev = list.at(-2) ?? null;
    const f = d.facts.get(o.symbol);
    const ev = d.events.get(o.symbol) ?? [];
    const plan = plans.get(o.symbol);
    const stop = plan?.stop != null ? adjustLevel(plan.stop, plan.basisDate, ev) : null;
    const target = plan?.target != null ? adjustLevel(plan.target, plan.basisDate, ev) : null;
    const close = last?.close ?? null;
    const current = last != null && d.session != null && last.date >= d.session;
    const value = close != null ? o.shares * close : null;
    return {
      symbol: o.symbol, name: f?.name ?? null, sector: f?.sector ?? null, cap: f?.cap ?? null,
      shares: o.shares, averageCost: o.averageCost, costBasis: o.costBasis,
      close, closeDate: last?.date ?? null, stale: !current,
      dayChangePct: current ? change(close, prev?.close) : null,
      value, weightPct: null,
      unrealised: value != null ? value - o.costBasis : null,
      unrealisedPct: value != null ? change(value, o.costBasis) : null,
      realised: o.realisedPnl,
      stop, target, planBasisDate: plan?.basisDate ?? null, signalStop: f?.signalStop ?? null,
      riskToStop: null, riskToStopPct: null,
      belowStop: close != null && stop != null && close <= stop,
      atTarget: close != null && target != null && close >= target,
      swing: f?.swing ?? null, positional: f?.positional ?? null,
      openedOn: o.openedOn, lastTradeOn: o.lastTradeOn,
    };
  });

  for (const h of holdings) {
    if (h.close == null) issues.push(`${h.symbol} has no stored price for the sessions it was held: its value is left out of the totals.`);
    else if (h.stale && d.session) issues.push(`${h.symbol} last closed on ${h.closeDate}, before the latest session (${d.session}): its value uses that close.`);
  }

  const priced = holdings.filter((h) => h.close != null);
  const holdingsValue = priced.reduce((a, h) => a + h.value!, 0);
  const cash = d.settings.capital + ledger.cashFlow;
  const total = cash + holdingsValue;
  if (ledger.trades.length && cash < 0) {
    issues.push(
      `Your purchases are more than the trading capital in Settings, so cash shows below zero and the percentages are of a smaller total than you have. Set your capital in Settings.`,
    );
  }

  const risk = portfolioRisk({
    holdings: priced.map((h) => ({ symbol: h.symbol, sector: h.sector, shares: h.shares, price: h.close!, cost: h.averageCost, stop: h.stop })),
    cash,
    closes: adjusted,
    settings: d.settings,
  });
  const positions = new Map(risk.positions.map((p) => [p.symbol, p]));
  for (const h of holdings) {
    const p = positions.get(h.symbol);
    if (!p) continue;
    h.weightPct = total > 0 ? p.weightPct : null;
    h.riskToStop = p.capitalAtRisk;
    h.riskToStopPct = total > 0 ? p.capitalAtRiskPct : null;
  }

  // The value history, with Nifty 50 on the same sessions.
  const calendar = d.nifty.map((n) => n.date);
  const history = valueHistory(ledger.trades, adjusted, calendar, d.settings.capital);
  const niftyOn = new Map(d.nifty.map((n) => [n.date, n.close]));
  let vmax = 0;
  let nmax = 0;
  const curve: CurvePoint[] =
    history.length >= 2 && history.every((p) => p.value > 0)
      ? history.map((p) => {
          vmax = Math.max(vmax, p.value);
          const nifty = niftyOn.get(p.date) ?? null;
          if (nifty != null) nmax = Math.max(nmax, nifty);
          return {
            date: p.date, value: p.value, nifty,
            drawdownPct: (p.value / vmax - 1) * 100,
            niftyDrawdownPct: nifty != null && nmax > 0 ? (nifty / nmax - 1) * 100 : null,
          };
        })
      : [];
  const limits = lossLimits(history.map((p) => ({ date: p.date, value: p.value })), d.settings);
  const lastTwo = history.slice(-2);
  const dayChange = lastTwo.length === 2 && lastTwo[1]!.date === d.session ? lastTwo[1]!.value - lastTwo[0]!.value : null;

  const sizes = new Map<string, number>();
  for (const h of priced) sizes.set(h.cap ?? "UNKNOWN", (sizes.get(h.cap ?? "UNKNOWN") ?? 0) + h.value!);
  const weight = (v: number) => (total > 0 ? (100 * v) / total : 0);

  const unrealised = priced.reduce((a, h) => a + h.unrealised!, 0);
  const firstNifty = curve.find((p) => p.nifty != null)?.nifty ?? null;
  const lastNifty = curve.findLast((p) => p.nifty != null)?.nifty ?? null;

  return {
    empty: ledger.trades.length === 0,
    session: d.session,
    settings: d.settings,
    settingsSaved: d.settingsSaved,
    holdings: holdings.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.symbol.localeCompare(b.symbol)),
    closed: [...ledger.realisedBySymbol]
      .filter(([symbol]) => !holdings.some((h) => h.symbol === symbol))
      .map(([symbol, realised]) => ({ symbol, name: d.facts.get(symbol)?.name ?? null, realised }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
    trades: ledger.trades
      .map((t) => ({
        id: t.id!, symbol: t.symbol, side: t.side, date: t.date, quantity: t.enteredQuantity, price: t.enteredPrice, charges: t.charges ?? 0,
        note: notes.get(t.id!)?.note ?? null, factor: t.factor, adjustedQuantity: t.quantity, adjustedPrice: t.price,
      }))
      .reverse(),
    summary: {
      capital: d.settings.capital, cash, holdingsValue, total,
      costBasis: priced.reduce((a, h) => a + h.costBasis, 0),
      unrealised, realised: ledger.realisedPnl, charges: ledger.charges,
      pnl: ledger.realisedPnl + unrealised,
      returnPct: d.settings.capital > 0 ? (100 * (ledger.realisedPnl + unrealised)) / d.settings.capital : null,
      dayChange,
      dayChangePct: dayChange != null ? change(lastTwo[1]!.value, lastTwo[0]!.value) : null,
      exposurePct: total > 0 ? weight(holdingsValue) : null,
    },
    curve,
    curveReturnPct: curve.length ? change(curve.at(-1)!.value, curve[0]!.value) : null,
    niftyReturnPct: change(lastNifty, firstNifty),
    sectors: risk.sectors.map((s) => ({ label: s.sector, value: s.value, weightPct: weight(s.value) })),
    sizes: [...sizes].map(([label, value]) => ({ label, value, weightPct: weight(value) })).sort((a, b) => b.value - a.value),
    cashWeightPct: total > 0 ? weight(cash) : null,
    concentration: concentration(priced.map((h) => h.value!)),
    risk: {
      openRiskPct: priced.length && total > 0 ? risk.openRiskPct : null,
      averageCorrelation: risk.averageCorrelation,
      correlatedPairs: risk.correlatedPairs,
      drawdownPct: limits.drawdownPct,
    },
    breaches: groupBreaches([...limits.breaches, ...(total > 0 ? risk.breaches : risk.breaches.filter((b) => b.code === "NO_STOP"))]),
    issues,
  };
}

/** One line for all holdings without a stop, instead of one each; loss limits first. */
function groupBreaches(breaches: RiskBreach[]): RiskBreach[] {
  const noStop = breaches.filter((b) => b.code === "NO_STOP").map((b) => b.key);
  const rest = breaches.filter((b) => b.code !== "NO_STOP");
  if (noStop.length === 1) rest.push({ code: "NO_STOP", key: noStop[0]!, message: `${noStop[0]} has no stop: its risk is open-ended` });
  if (noStop.length > 1) rest.push({ code: "NO_STOP", key: "portfolio", message: `${noStop.length} holdings have no stop, so their risk is open-ended: ${noStop.join(", ")}` });
  return rest;
}

// ---------------------------------------------------------------- watchlists

export interface WatchItemView {
  symbol: string;
  name: string | null;
  sector: string | null;
  cap: string | null;
  close: number | null;
  closeDate: string | null;
  stale: boolean;
  dayChangePct: number | null;
  /** Change over the last 21 sessions (about a month). */
  monthChangePct: number | null;
  swing: Recommendation | null;
  positional: Recommendation | null;
  /** Alert levels in today's prices, and the session they were set in. */
  alertAbove: number | null;
  alertBelow: number | null;
  basisDate: string | null;
  /** The last close is at or beyond a level. */
  aboveReached: boolean;
  belowReached: boolean;
}

export interface WatchlistView {
  id: number;
  name: string;
  items: WatchItemView[];
}

export function buildWatchlists(d: WatchlistData): WatchlistView[] {
  return d.lists.map((l) => ({
    id: l.id,
    name: l.name,
    items: l.items.map((i) => {
      const ev = d.events.get(i.symbol) ?? [];
      const bars = adjustCloses(d.recent.get(i.symbol) ?? [], ev);
      const last = bars.at(-1) ?? null;
      const current = last != null && d.session != null && last.date >= d.session;
      const f = d.facts.get(i.symbol);
      const above = i.alertAbove != null && i.basisDate ? adjustLevel(i.alertAbove, i.basisDate, ev) : null;
      const below = i.alertBelow != null && i.basisDate ? adjustLevel(i.alertBelow, i.basisDate, ev) : null;
      return {
        symbol: i.symbol, name: f?.name ?? null, sector: f?.sector ?? null, cap: f?.cap ?? null,
        close: last?.close ?? null, closeDate: last?.date ?? null, stale: !current,
        dayChangePct: current ? change(last?.close, bars.at(-2)?.close) : null,
        monthChangePct: bars.length >= 22 ? change(last?.close, bars.at(-22)!.close) : null,
        swing: f?.swing ?? null, positional: f?.positional ?? null,
        alertAbove: above, alertBelow: below, basisDate: i.basisDate,
        aboveReached: last != null && above != null && last.close >= above,
        belowReached: last != null && below != null && last.close <= below,
      };
    }),
  }));
}

export const SECTOR_FALLBACK = NOT_CLASSIFIED;
