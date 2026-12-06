import type { IsoDate } from "@fd/core";
import { addMonths, istDate } from "@fd/core";
import { isNum } from "../series.js";
import { metric, type Metric } from "./metric.js";
import type { FundamentalView } from "./view.js";

/** A corporate action that changes the share count without changing ownership (bonus issue, split). */
export interface ShareAction {
  exDate: IsoDate;
  /** Price multiplier, as in CorporateAction: 0.5 for a 1:1 bonus or a 2-for-1 split. */
  adjustmentFactor: number;
  actionType?: string;
}

const COUNT_CHANGING = new Set(["BONUS", "SPLIT"]);

/** Bonus issues and splits only (or every action when the caller gave no types). */
export function shareCountActions(actions: readonly ShareAction[]): ShareAction[] {
  return actions.filter((a) => a.adjustmentFactor > 0 && a.adjustmentFactor !== 1 && (a.actionType == null || COUNT_CHANGING.has(a.actionType)));
}

/**
 * Multiplier that converts a per-share figure on `from`'s share basis to `to`'s basis.
 * A 1:1 bonus between the dates halves EPS: 0.5. Going backwards in time inverts it.
 */
export function perShareBasisFactor(from: IsoDate, to: IsoDate, actions: readonly ShareAction[]): number {
  let f = 1;
  for (const a of shareCountActions(actions)) {
    if (from < a.exDate && a.exDate <= to) f *= a.adjustmentFactor;
    else if (to < a.exDate && a.exDate <= from) f /= a.adjustmentFactor;
  }
  return f;
}

/** Promoter and institutional holding, pledge and share-count dilution. */
export function ownershipMetrics(v: FundamentalView, actions: readonly ShareAction[] | null): Metric[] {
  const qs = v.shareholding;
  const q = qs.at(-1) ?? null;
  const monthIndex = (d: IsoDate) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
  const ya = q?.periodEnd ? qs.find((x) => x.periodEnd != null && monthIndex(x.periodEnd) === monthIndex(q.periodEnd!) - 12) ?? null : null;
  const level = (key: string, label: string, pick: (x: NonNullable<typeof q>) => number | null) =>
    metric({ key, section: "ownership", label, unit: "pct", period: q?.label ?? null, basis: "reported", value: q ? pick(q) : null, formula: "as filed (quarterly shareholding pattern)", reason: "shareholding not available" });
  const delta = (key: string, label: string, pick: (x: NonNullable<typeof q>) => number | null) => {
    const a = q ? pick(q) : null;
    const b = ya ? pick(ya) : null;
    return metric({ key, section: "ownership", label, unit: "pp", period: q && ya ? `${ya.label}→${q.label}` : null, value: isNum(a) && isNum(b) ? a - b : null, formula: "latest quarter − four quarters earlier", reason: "needs the shareholding four quarters earlier" });
  };
  const out: Metric[] = [
    level("promoterPct", "Promoter holding", (x) => x.promoterPct),
    delta("promoterChange1yPp", "Promoter holding change, 1 year", (x) => x.promoterPct),
    level("fiiPct", "Foreign institutional holding", (x) => x.fiiPct),
    delta("fiiChange1yPp", "Foreign institutional change, 1 year", (x) => x.fiiPct),
    level("diiPct", "Domestic institutional holding", (x) => x.diiPct),
    delta("diiChange1yPp", "Domestic institutional change, 1 year", (x) => x.diiPct),
    metric({
      key: "pledgePct", section: "ownership", label: "Promoter shares pledged", unit: "pct", period: "latest", basis: "reported",
      value: v.pledge?.nowPct ?? null, formula: "pledged ÷ promoter shares, as filed", reason: "pledge data not available",
      note: v.pledge && isNum(v.pledge.yearAgoPct) ? `a year ago: ${v.pledge.yearAgoPct.toFixed(2)}%` : null,
    }),
  ];

  // Dilution: share count now vs two years ago, after undoing bonus issues and splits.
  const s = v.snapshot;
  let dilution: number | null = null;
  let reason = "share counts not available";
  let note: string | null = null;
  if (s && isNum(s.sharesOutstanding) && isNum(s.sharesTwoYearsBack) && s.sharesTwoYearsBack > 0 && v.snapshotDate) {
    const then = addMonths(v.snapshotDate, -24);
    const ratio = s.sharesOutstanding / s.sharesTwoYearsBack;
    if (actions) {
      const f = perShareBasisFactor(then, v.snapshotDate, actions);
      dilution = (s.sharesOutstanding / (s.sharesTwoYearsBack / f) - 1) * 100;
      if (f !== 1) note = `adjusted for bonus issues and splits (×${(1 / f).toFixed(2)})`;
    } else if (ratio >= 1.9) {
      reason = "share count changed sharply; corporate-action data not supplied to tell a bonus or split from issuance";
    } else {
      dilution = (ratio - 1) * 100;
      note = "not adjusted for bonus issues or splits (corporate-action data not supplied)";
    }
  }
  out.push(
    metric({
      key: "shareCountChange2yPct", section: "ownership", label: "Share count change, 2 years", unit: "pct",
      period: v.snapshotDate ? `to ${v.snapshotDate}` : null, value: dilution,
      formula: "shares now ÷ shares two years ago (bonus- and split-adjusted) − 1", reason, note,
    }),
  );
  return out;
}

export const snapshotDateOf = (iso: string): IsoDate => istDate(new Date(iso));
