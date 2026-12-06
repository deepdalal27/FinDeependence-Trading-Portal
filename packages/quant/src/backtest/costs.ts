/**
 * Trading costs of NSE cash-equity delivery trades, for backtests (Phase 6): brokerage, statutory charges and
 * slippage. Statutory rates change: each default records where it came from and when, and every backtest reports
 * the settings it used.
 */

export interface CostSettings {
  /** Brokerage per executed order, ₹, capped at `brokeragePctCap` percent of the order value (null: no cap). */
  brokeragePerOrder: number;
  brokeragePctCap: number | null;
  /** Securities Transaction Tax, percent of value, on each side of a delivery trade. */
  sttPct: number;
  /** Exchange transaction charges, percent of value, each side. */
  exchangePct: number;
  /** SEBI turnover fee, percent of value, each side (₹10 a crore = 0.0001%). */
  sebiPct: number;
  /** Stamp duty, percent of value, on purchases only. */
  stampBuyPct: number;
  /** GST, percent, on brokerage + exchange charges + SEBI fee. */
  gstPct: number;
  /** Depository charge per stock per day with a sale, ₹ including GST. */
  dpPerSell: number;
  /**
   * Slippage, percent of price, against the trader on every order that fills at the market (an open, a triggered
   * stop, a close). Limit orders fill at their limit or better and pay none, but the price must trade through the
   * limit (see the simulator).
   */
  slippagePct: number;
}

/**
 * NSE equity delivery, as listed on a large discount broker's public charges page (zerodha.com/charges, read
 * 2026-12-06): STT 0.1% each side, NSE transaction charges 0.00307%, SEBI ₹10 a crore, stamp duty 0.015% on buys,
 * GST 18% on brokerage + transaction + SEBI charges, DP ₹15.34 per stock sold (₹3.50 CDSL + ₹9.50 broker + GST).
 * Brokerage: that broker charges nothing for delivery, but many charge ₹20 an order or 0.1%, whichever is lower;
 * the default takes the costlier assumption. Slippage 0.1% a market order: an assumption, not a measurement.
 */
export const DEFAULT_COSTS: CostSettings = {
  brokeragePerOrder: 20,
  brokeragePctCap: 0.1,
  sttPct: 0.1,
  exchangePct: 0.00307,
  sebiPct: 0.0001,
  stampBuyPct: 0.015,
  gstPct: 18,
  dpPerSell: 15.34,
  slippagePct: 0.1,
};

export interface CostBreakdown {
  value: number;
  brokerage: number;
  stt: number;
  exchange: number;
  sebi: number;
  stamp: number;
  gst: number;
  dp: number;
  total: number;
}

/** Charges on one order (slippage is in the fill price, not here). */
export function orderCosts(side: "BUY" | "SELL", price: number, shares: number, settings: Partial<CostSettings> = {}): CostBreakdown {
  const s = { ...DEFAULT_COSTS, ...settings };
  const value = price * shares;
  const pct = (p: number) => (value * p) / 100;
  const brokerage = value > 0 ? (s.brokeragePctCap == null ? s.brokeragePerOrder : Math.min(s.brokeragePerOrder, pct(s.brokeragePctCap))) : 0;
  const stt = pct(s.sttPct);
  const exchange = pct(s.exchangePct);
  const sebi = pct(s.sebiPct);
  const stamp = side === "BUY" ? pct(s.stampBuyPct) : 0;
  const gst = ((brokerage + exchange + sebi) * s.gstPct) / 100;
  const dp = side === "SELL" && value > 0 ? s.dpPerSell : 0;
  return { value, brokerage, stt, exchange, sebi, stamp, gst, dp, total: brokerage + stt + exchange + sebi + stamp + gst + dp };
}

/** A market fill: the price moved against the trader by the slippage. */
export function withSlippage(side: "BUY" | "SELL", price: number, settings: Partial<CostSettings> = {}): number {
  const slip = (settings.slippagePct ?? DEFAULT_COSTS.slippagePct) / 100;
  return side === "BUY" ? price * (1 + slip) : price * (1 - slip);
}
