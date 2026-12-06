import { compareDates, type CorporateAction, type DailyBar, type DataQualityIssue, type IndexBar, type IsoDate } from "@fd/core";
import { actionsOn, isPriceScalingAction, isUnadjustedPriceEvent } from "./corporate-actions.js";

export interface ValidationOptions {
  /** Close-to-close move beyond which a jump must be explained (default 20%, NSE's widest common band). */
  jumpThreshold?: number;
  /** Exchange sessions (from index history) used to detect missing observations. */
  sessions?: readonly IsoDate[];
  /**
   * The last stored bar before this batch (same symbol and series). Used only for checks across the boundary,
   * so a daily append of one new bar is still compared with the previous session; it is never returned in `clean`.
   */
  context?: DailyBar | null;
}

export interface ValidationResult<T> {
  clean: T[];
  issues: DataQualityIssue[];
}

const issue = (
  entity: DataQualityIssue["entity"],
  key: string,
  date: IsoDate | null,
  code: string,
  severity: DataQualityIssue["severity"],
  message: string,
): DataQualityIssue => ({ entity, key, date, code, severity, message });

/** Row-level checks. Returns issues; an ERROR means the bar must not be stored. */
export function checkDailyBar(bar: DailyBar): DataQualityIssue[] {
  const out: DataQualityIssue[] = [];
  const k = `${bar.symbol}:${bar.series}`;
  const prices = [bar.open, bar.high, bar.low, bar.close];
  if (prices.some((p) => !(p > 0))) {
    out.push(issue("DAILY_BAR", k, bar.date, "NON_POSITIVE_PRICE", "ERROR", "Open/high/low/close must be > 0"));
    return out;
  }
  const tol = 1e-6 * bar.high;
  if (bar.low - tol > Math.min(bar.open, bar.close) || bar.high + tol < Math.max(bar.open, bar.close) || bar.low > bar.high) {
    out.push(
      issue("DAILY_BAR", k, bar.date, "OHLC_INCONSISTENT", "ERROR", `O=${bar.open} H=${bar.high} L=${bar.low} C=${bar.close}`),
    );
  }
  if (bar.vwap != null && (bar.vwap < bar.low * 0.995 || bar.vwap > bar.high * 1.005)) {
    out.push(issue("DAILY_BAR", k, bar.date, "VWAP_OUTSIDE_RANGE", "WARNING", `VWAP ${bar.vwap.toFixed(2)} outside [low, high]`));
  }
  if (bar.volume === 0) {
    out.push(issue("DAILY_BAR", k, bar.date, "ZERO_VOLUME", "INFO", "No shares traded"));
  }
  return out;
}

/**
 * Series-level validation for one symbol+series: removes duplicates and invalid rows, flags
 * unexplained jumps (checked against corporate actions), unadjusted price events and missing sessions.
 */
export function validateDailySeries(
  input: readonly DailyBar[],
  actions: readonly CorporateAction[] = [],
  opts: ValidationOptions = {},
): ValidationResult<DailyBar> {
  const threshold = opts.jumpThreshold ?? 0.2;
  const issues: DataQualityIssue[] = [];
  const byDate = new Map<string, DailyBar>();
  for (const b of input) {
    const prev = byDate.get(b.date);
    if (prev) {
      const same = prev.close === b.close && prev.volume === b.volume;
      issues.push(
        issue("DAILY_BAR", `${b.symbol}:${b.series}`, b.date, same ? "DUPLICATE" : "CONFLICTING_DUPLICATE", same ? "INFO" : "ERROR",
          same ? "Duplicate row dropped" : "Two different rows for the same session; kept the later one"),
      );
    }
    byDate.set(b.date, b);
  }
  const sorted = [...byDate.values()].sort((a, b) => compareDates(a.date, b.date));
  const clean: DailyBar[] = [];
  for (const b of sorted) {
    const rowIssues = checkDailyBar(b);
    issues.push(...rowIssues);
    if (!rowIssues.some((i) => i.severity === "ERROR")) clean.push(b);
  }

  const ctx = opts.context;
  const seq = ctx && clean.length > 0 && compareDates(ctx.date, clean[0]!.date) < 0 ? [ctx, ...clean] : clean;
  for (let i = 1; i < seq.length; i++) {
    const prev = seq[i - 1]!;
    const cur = seq[i]!;
    const k = `${cur.symbol}:${cur.series}`;
    const move = cur.close / prev.close - 1;
    const onDay = actionsOn(actions, cur.date);
    // an action whose ex-date fell on a day with no bar for this symbol still explains the next bar's gap
    const between = actions.filter((a) => compareDates(a.exDate, prev.date) > 0 && compareDates(a.exDate, cur.date) <= 0);
    const scaling = between.filter(isPriceScalingAction);
    if (Math.abs(move) > threshold) {
      if (scaling.length > 0) {
        const f = scaling.reduce((acc, a) => acc * a.adjustmentFactor, 1);
        const adjMove = cur.close / (prev.close * f) - 1;
        issues.push(
          issue("DAILY_BAR", k, cur.date, "JUMP_EXPLAINED_BY_CA", "INFO",
            `${(move * 100).toFixed(1)}% raw move; ${scaling.map((a) => a.purpose).join(", ")}; adjusted move ${(adjMove * 100).toFixed(1)}%`),
        );
        if (Math.abs(adjMove) > threshold) {
          issues.push(issue("DAILY_BAR", k, cur.date, "UNEXPLAINED_JUMP", "WARNING",
            `Still ${(adjMove * 100).toFixed(1)}% after applying the corporate-action factor`));
        }
      } else {
        issues.push(issue("DAILY_BAR", k, cur.date, "UNEXPLAINED_JUMP", "WARNING",
          `${(move * 100).toFixed(1)}% close-to-close move with no split/bonus on record`));
      }
    }
    for (const a of onDay.filter(isUnadjustedPriceEvent)) {
      issues.push(issue("CORPORATE_ACTION", k, cur.date, "UNADJUSTED_PRICE_EVENT", "WARNING",
        `${a.purpose}: the source gives no adjustment factor, so prices across this date are not comparable`));
    }
  }

  if (opts.sessions && clean.length > 0) {
    const first = seq[0]!.date;
    const last = seq[seq.length - 1]!.date;
    const have = new Set(seq.map((b) => b.date));
    const missing = opts.sessions.filter((d) => compareDates(d, first) >= 0 && compareDates(d, last) <= 0 && !have.has(d));
    if (missing.length > 0) {
      issues.push(issue("DAILY_BAR", `${clean[0]!.symbol}:${clean[0]!.series}`, null, "MISSING_SESSIONS", "INFO",
        `${missing.length} exchange session(s) with no bar (no trades or suspension): ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " …" : ""}`));
    }
  }
  return { clean, issues };
}

export function validateIndexSeries(input: readonly IndexBar[]): ValidationResult<IndexBar> {
  const issues: DataQualityIssue[] = [];
  const byDate = new Map<string, IndexBar>();
  for (const b of input) byDate.set(b.date, b);
  const clean: IndexBar[] = [];
  for (const b of [...byDate.values()].sort((a, c) => compareDates(a.date, c.date))) {
    if (!(b.close > 0)) {
      issues.push(issue("INDEX_BAR", b.indexName, b.date, "NON_POSITIVE_CLOSE", "ERROR", "Index close must be > 0"));
      continue;
    }
    if (b.high != null && b.low != null && (b.low > b.high || b.close > b.high * 1.0001 || b.close < b.low * 0.9999)) {
      issues.push(issue("INDEX_BAR", b.indexName, b.date, "OHLC_INCONSISTENT", "WARNING", `H=${b.high} L=${b.low} C=${b.close}`));
    }
    if (b.volume == null && b.turnoverCr == null) {
      issues.push(issue("INDEX_BAR", b.indexName, b.date, "VOLUME_NOT_PUBLISHED", "INFO", "Volume/turnover missing (published as 0)"));
    }
    clean.push(b);
  }
  return { clean, issues };
}

/** The exchange session calendar, derived from a benchmark index's actual trading dates (no hardcoded holidays). */
export function sessionsFromIndexBars(bars: readonly IndexBar[]): IsoDate[] {
  return [...new Set(bars.map((b) => b.date))].sort(compareDates);
}
