import { compareDates, type CorporateAction, type DailyBar, type IsoDate } from "@fd/core";

/**
 * Parses the price-adjustment factor implied by an NSE corporate-action purpose text.
 *  - "Bonus 1:1"  (1 new for every 1 held) → 1/(1+1) = 0.5
 *  - "Bonus 3:2"  (3 new for every 2 held) → 2/(3+2) = 0.4
 *  - "Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share" → 2/10 = 0.2
 * Returns null when the text has no recognisable split/bonus terms.
 */
export function parseCorporateActionFactor(purpose: string): number | null {
  const bonus = /bonus\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/i.exec(purpose);
  if (bonus) {
    const a = Number(bonus[1]);
    const b = Number(bonus[2]);
    return a > 0 && b > 0 ? b / (a + b) : null;
  }
  const split = /(?:split|sub-?division).*?from\s*(?:rs\.?|re\.?|₹)?\s*(\d+(?:\.\d+)?).*?to\s*(?:rs\.?|re\.?|₹)?\s*(\d+(?:\.\d+)?)/i.exec(
    purpose,
  );
  if (split) {
    const from = Number(split[1]);
    const to = Number(split[2]);
    return from > 0 && to > 0 ? to / from : null;
  }
  return null;
}

/** Actions that change the price scale and are corrected by a multiplicative factor. */
export function isPriceScalingAction(a: CorporateAction): boolean {
  return (a.actionType === "SPLIT" || a.actionType === "BONUS") && a.adjustmentFactor !== 1;
}

/**
 * Actions with a real price effect that the source does NOT give a factor for (demergers, rights issues).
 * Series crossing these dates are discontinuous and must be flagged, not silently adjusted.
 */
export function isUnadjustedPriceEvent(a: CorporateAction): boolean {
  return a.actionType === "DEMERGER" || a.actionType === "RIGHTS";
}

export interface AdjustedBar extends DailyBar {
  /** Cumulative factor applied to this bar's prices (1 = unadjusted). Volume is divided by it. */
  adjFactor: number;
}

/**
 * Split/bonus adjustment ("price-return" basis): every bar BEFORE an ex-date is multiplied by that action's
 * factor, cumulatively, so the whole series is comparable with today's share count. Dividends are not
 * adjusted (documented methodology). Stored data stays unadjusted; this is applied on read.
 */
export function adjustForCorporateActions(bars: readonly DailyBar[], actions: readonly CorporateAction[]): AdjustedBar[] {
  const scaling = actions.filter(isPriceScalingAction).sort((a, b) => compareDates(a.exDate, b.exDate));
  return bars.map((bar) => {
    let f = 1;
    for (const a of scaling) if (compareDates(bar.date, a.exDate) < 0) f *= a.adjustmentFactor;
    if (f === 1) return { ...bar, adjFactor: 1 };
    return {
      ...bar,
      open: bar.open * f,
      high: bar.high * f,
      low: bar.low * f,
      close: bar.close * f,
      prevClose: bar.prevClose == null ? null : bar.prevClose * f,
      last: bar.last == null ? null : bar.last * f,
      vwap: bar.vwap == null ? null : bar.vwap * f,
      volume: Math.round(bar.volume / f),
      deliveryQty: bar.deliveryQty == null ? null : Math.round(bar.deliveryQty / f),
      adjFactor: f,
    };
  });
}

/** Ex-dates (by symbol) that explain a price discontinuity. */
export function actionsOn(actions: readonly CorporateAction[], date: IsoDate): CorporateAction[] {
  return actions.filter((a) => a.exDate === date);
}
