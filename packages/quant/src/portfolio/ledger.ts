/**
 * The user's own portfolio (Phase 8): holdings and profit and loss from a ledger of trades entered by hand, and the
 * portfolio's value at each session close. The portal places no orders.
 *
 * Average-cost method: a buy's cost, charges included, is averaged into the holding; a sale realises the difference
 * between its price and that average, less its charges. Trades are put in today's share terms first (quantity ÷ and
 * price × the factor of every later split or bonus), so they compare with the adjusted price history.
 */
import type { IsoDate } from "@fd/core";

export type TradeSide = "BUY" | "SELL";

export interface LedgerTrade {
  id?: number;
  symbol: string;
  side: TradeSide;
  date: IsoDate;
  /** Shares, as traded. */
  quantity: number;
  /** ₹ per share, as traded. */
  price: number;
  /** Brokerage, taxes and fees, ₹. */
  charges?: number;
}

export interface ScalingEvent {
  exDate: IsoDate;
  /** Price factor of a split or bonus (0.5 for 1:2), as stored with corporate actions. */
  adjustmentFactor: number;
}

export interface AdjustedTrade extends LedgerTrade {
  /** Product of the factors of the splits and bonuses after the trade (1: none). */
  factor: number;
  enteredQuantity: number;
  enteredPrice: number;
}

/** A trade in today's share terms. An action on the trade date itself is already in the traded price. */
export function adjustTrade(t: LedgerTrade, events: readonly ScalingEvent[] = []): AdjustedTrade {
  let factor = 1;
  for (const e of events) if (t.date < e.exDate && e.adjustmentFactor > 0) factor *= e.adjustmentFactor;
  return { ...t, quantity: t.quantity / factor, price: t.price * factor, factor, enteredQuantity: t.quantity, enteredPrice: t.price };
}

/**
 * A price level the user set on `basisDate` (a stop, target or alert level, in that day's prices), in today's
 * prices: multiplied by the factor of every split or bonus after that day.
 */
export function adjustLevel(level: number, basisDate: IsoDate, events: readonly ScalingEvent[] = []): number {
  let factor = 1;
  for (const e of events) if (basisDate < e.exDate && e.adjustmentFactor > 0) factor *= e.adjustmentFactor;
  return level * factor;
}

export interface OpenPosition {
  symbol: string;
  /** Shares held now, in today's terms (fractions can come from bonuses). */
  shares: number;
  /** ₹ per share, buy charges included. */
  averageCost: number;
  costBasis: number;
  /** Realised on this stock over the whole ledger, after charges. */
  realisedPnl: number;
  /** First buy of the holding as it stands (after the stock was last fully sold). */
  openedOn: IsoDate;
  lastTradeOn: IsoDate;
}

export interface LedgerIssue {
  tradeId?: number;
  symbol: string;
  date: IsoDate;
  message: string;
}

export interface Ledger {
  trades: AdjustedTrade[];
  open: OpenPosition[];
  /** Realised by stock (open and closed holdings), after charges. */
  realisedBySymbol: Map<string, number>;
  realisedPnl: number;
  charges: number;
  /** Cash the trades moved: sales less purchases, after charges (negative when more was bought). */
  cashFlow: number;
  issues: LedgerIssue[];
}

/** Below this many shares a holding counts as closed (rounding from bonus factors). */
const EPS = 1e-6;

/** Oldest first; trades on the same day keep the order they were entered in. */
function chronological<T extends LedgerTrade>(trades: readonly T[]): T[] {
  return trades
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : (a.t.id ?? a.i) - (b.t.id ?? b.i)))
    .map((x) => x.t);
}

export function buildLedger(trades: readonly LedgerTrade[], events: ReadonlyMap<string, readonly ScalingEvent[]> = new Map()): Ledger {
  const adjusted = chronological(trades).map((t) => adjustTrade(t, events.get(t.symbol) ?? []));
  const state = new Map<string, { shares: number; avg: number; openedOn: IsoDate; lastTradeOn: IsoDate }>();
  const realisedBySymbol = new Map<string, number>();
  const issues: LedgerIssue[] = [];
  let charges = 0;
  let cashFlow = 0;

  for (const t of adjusted) {
    const fee = t.charges ?? 0;
    charges += fee;
    const s = state.get(t.symbol);
    if (t.side === "BUY") {
      cashFlow -= t.quantity * t.price + fee;
      if (!s || s.shares < EPS) {
        state.set(t.symbol, { shares: t.quantity, avg: (t.quantity * t.price + fee) / t.quantity, openedOn: t.date, lastTradeOn: t.date });
      } else {
        const shares = s.shares + t.quantity;
        state.set(t.symbol, { ...s, shares, avg: (s.shares * s.avg + t.quantity * t.price + fee) / shares, lastTradeOn: t.date });
      }
      continue;
    }
    const held = s?.shares ?? 0;
    const sold = Math.min(t.quantity, held);
    if (t.quantity > held + EPS) {
      issues.push({
        tradeId: t.id, symbol: t.symbol, date: t.date,
        message: held < EPS
          ? `a sale of ${t.symbol} on ${t.date} with no shares held: it is left out of the holdings and the profit and loss`
          : `a sale of ${round(t.quantity)} ${t.symbol} on ${t.date} with only ${round(held)} held: the extra ${round(t.quantity - held)} are left out`,
      });
    }
    if (sold < EPS) {
      charges -= fee;
      continue;
    }
    // Charges of an oversized sale are counted in proportion to the shares actually held.
    const fair = fee * (sold / t.quantity);
    charges -= fee - fair;
    cashFlow += sold * t.price - fair;
    const pnl = sold * (t.price - s!.avg) - fair;
    realisedBySymbol.set(t.symbol, (realisedBySymbol.get(t.symbol) ?? 0) + pnl);
    state.set(t.symbol, { ...s!, shares: held - sold, lastTradeOn: t.date });
  }

  const open: OpenPosition[] = [...state]
    .filter(([, s]) => s.shares >= EPS)
    .map(([symbol, s]) => ({
      symbol, shares: s.shares, averageCost: s.avg, costBasis: s.shares * s.avg, realisedPnl: realisedBySymbol.get(symbol) ?? 0,
      openedOn: s.openedOn, lastTradeOn: s.lastTradeOn,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
  const realisedPnl = [...realisedBySymbol.values()].reduce((a, b) => a + b, 0);
  return { trades: adjusted, open, realisedBySymbol, realisedPnl, charges, cashFlow, issues };
}

const round = (x: number) => (Math.abs(x - Math.round(x)) < 1e-6 ? String(Math.round(x)) : x.toFixed(2));

export interface ValuePoint {
  date: IsoDate;
  /** Cash plus holdings at the close. */
  value: number;
  /** Holdings at the close. */
  holdings: number;
  cash: number;
}

/**
 * The portfolio's value at each session close in `calendar` from the session of the first trade: `capital`, less
 * purchases, plus sales (after charges), plus the holdings at that close. A trade on a day without a session counts
 * from the next session. A stock with no close that session keeps its last one, or its trade price before its first
 * stored close. `trades` must be in today's terms (from `buildLedger`), as must `closes`.
 */
export function valueHistory(
  trades: readonly AdjustedTrade[],
  closes: ReadonlyMap<string, ReadonlyArray<{ date: IsoDate; close: number }>>,
  calendar: readonly IsoDate[],
  capital: number,
): ValuePoint[] {
  const ordered = chronological(trades);
  if (!ordered.length) return [];
  const closeOn = new Map<string, Map<IsoDate, number>>();
  for (const [symbol, list] of closes) closeOn.set(symbol, new Map(list.map((c) => [c.date, c.close])));
  const shares = new Map<string, number>();
  const last = new Map<string, number>();
  let cash = capital;
  let k = 0;
  const out: ValuePoint[] = [];
  const firstSession = calendar.findIndex((d) => d >= ordered[0]!.date);
  if (firstSession < 0) return [];
  for (let i = firstSession; i < calendar.length; i++) {
    const d = calendar[i]!;
    while (k < ordered.length && ordered[k]!.date <= d) {
      const t = ordered[k++]!;
      const fee = t.charges ?? 0;
      const held = shares.get(t.symbol) ?? 0;
      if (t.side === "BUY") {
        shares.set(t.symbol, held + t.quantity);
        cash -= t.quantity * t.price + fee;
      } else {
        const sold = Math.min(t.quantity, held);
        if (sold > EPS) {
          shares.set(t.symbol, held - sold);
          cash += sold * t.price - fee * (sold / t.quantity);
        }
      }
      if (!last.has(t.symbol)) last.set(t.symbol, t.price);
    }
    let holdings = 0;
    for (const [symbol, n] of shares) {
      const c = closeOn.get(symbol)?.get(d);
      if (c != null && Number.isFinite(c)) last.set(symbol, c);
      if (n > EPS) holdings += n * (last.get(symbol) ?? 0);
    }
    out.push({ date: d, value: cash + holdings, holdings, cash });
  }
  return out;
}

export interface Concentration {
  /** Largest holding, and the five largest together, as % of the holdings' value. */
  topPct: number | null;
  top5Pct: number | null;
  /** 1 ÷ Σ weight²: how many equal holdings would spread the money as evenly (null without holdings). */
  effectiveHoldings: number | null;
}

export function concentration(values: readonly number[]): Concentration {
  const v = values.filter((x) => x > 0).sort((a, b) => b - a);
  const total = v.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return { topPct: null, top5Pct: null, effectiveHoldings: null };
  const w = v.map((x) => x / total);
  return {
    topPct: 100 * w[0]!,
    top5Pct: 100 * w.slice(0, 5).reduce((a, b) => a + b, 0),
    effectiveHoldings: 1 / w.reduce((a, b) => a + b * b, 0),
  };
}
