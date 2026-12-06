import type { CompanyLayout, FundamentalsBundle, IsoDate, Provenance, StatementBasis } from "@fd/core";
import { addDays, addMonths } from "@fd/core";
import { runDcf, notApplicable, type DcfAssumptions, type DcfResult } from "./dcf.js";
import { growthMetrics } from "./growth.js";
import { freeCashFlow, healthMetrics, netDebt, qualityMetrics } from "./health.js";
import { lenderMetrics } from "./lenders.js";
import { metric, type Metric, type MetricSection } from "./metric.js";
import { ownershipMetrics, perShareBasisFactor, type ShareAction } from "./ownership.js";
import { DEFAULT_RED_FLAG_THRESHOLDS, NOT_ASSESSED, redFlags, type RedFlag, type RedFlagThresholds } from "./redflags.js";
import { profitabilityMetrics } from "./returns.js";
import {
  earningsTimeline,
  peBand,
  statementsDateOf,
  valuationContext,
  valuationMetrics,
  type ClosePoint,
  type PeBand,
  type ReferencePrice,
} from "./valuation.js";
import { buildView, latest, type TrailingYear } from "./view.js";

export interface FundamentalOptions {
  /**
   * Analyse as the market could have known it on this date. Default: everything in the bundle, unless the price
   * is dated 8 or more days before the data was retrieved; then the price date.
   */
  asOf?: IsoDate | null;
  /** Reference price for valuation: unadjusted close on its date. Without it, valuation is skipped. */
  price?: ReferencePrice | null;
  /** Bonus issues and splits (from the exchange's corporate actions); null when unknown. */
  corporateActions?: readonly ShareAction[] | null;
  /** Closes adjusted to the latest share basis, for the stock's own P/E history. */
  priceHistory?: readonly ClosePoint[];
  /** DCF assumption overrides, or false to skip the DCF. */
  dcf?: Partial<DcfAssumptions> | false;
  thresholds?: Partial<RedFlagThresholds>;
}

export interface FundamentalReport {
  symbol: string;
  companyName: string | null;
  sector: string | null;
  industry: string | null;
  layout: CompanyLayout;
  basis: StatementBasis;
  asOf: IsoDate | null;
  status: "OK" | "INSUFFICIENT_DATA";
  /** Why the status is INSUFFICIENT_DATA (empty when OK). */
  insufficient: string[];
  latestFiscalYear: string | null;
  latestQuarter: string | null;
  trailing: Pick<TrailingYear, "label" | "source"> | null;
  metrics: Record<string, Metric>;
  /** Metric keys per section, in display order. */
  sections: Partial<Record<MetricSection, string[]>>;
  peBand: PeBand | null;
  dcf: DcfResult;
  redFlags: RedFlag[];
  notAssessed: Array<{ item: string; reason: string }>;
  sources: Provenance[];
  disclaimer: string;
}

export const FUNDAMENTAL_DISCLAIMER =
  "Decision support, not investment advice. Reported figures come from the named source; calculated figures show their formulas. Data can be restated or wrong at source.";

/** A price this many days or more before the data was retrieved makes the analysis point-in-time at the price date. */
const HISTORICAL_PRICE_DAYS = 8;

export function analyzeFundamentals(bundle: FundamentalsBundle, opts: FundamentalOptions = {}): FundamentalReport {
  // Without asOf the whole bundle is used, which is right for a current price. A price from well before the
  // data was retrieved implies a historical analysis, so it gets the point-in-time view of its own date.
  const retrieved = statementsDateOf(bundle.annual?.provenance.retrievedAt);
  const historicalPrice = opts.price && retrieved && opts.price.date <= addDays(retrieved, -HISTORICAL_PRICE_DAYS) ? opts.price.date : null;
  const asOf = opts.asOf ?? historicalPrice;
  const v = buildView(bundle, asOf);
  const thresholds = { ...DEFAULT_RED_FLAG_THRESHOLDS, ...opts.thresholds };
  const actions = opts.corporateActions ?? null;
  const last = latest(v);

  const insufficient: string[] = [];
  if (!bundle.annual) insufficient.push("no annual statements");
  else if (v.years.length < 2) insufficient.push("fewer than two fiscal years of statements");
  if (last && (last.v.revenue == null || last.v.pat == null)) insufficient.push(`${last.label} lacks revenue or PAT`);
  const reference = asOf ?? opts.price?.date ?? null;
  if (last && reference && last.periodEnd < addMonths(reference, -thresholds.staleAfterMonths)) {
    insufficient.push(`latest annual statements (${last.label}) are more than ${thresholds.staleAfterMonths} months old`);
  }

  const list: Metric[] = [
    ...growthMetrics(v),
    ...profitabilityMetrics(v),
    ...healthMetrics(v),
    ...qualityMetrics(v),
    ...lenderMetrics(v),
    ...ownershipMetrics(v, actions),
  ];
  const byKey = new Map(list.map((x) => [x.key, x]));

  let band: PeBand | null = null;
  let dcf: DcfResult = notApplicable("NOT_APPLICABLE", "DCF is computed for non-financial companies only");
  if (opts.price) {
    const statementsDate = statementsDateOf(bundle.annual?.provenance.retrievedAt);
    const ctx = valuationContext(v, statementsDate, opts.price, actions ?? []);
    for (const x of valuationMetrics(v, ctx, byKey.get("epsCagr3y")?.value ?? null)) {
      list.push(x);
      byKey.set(x.key, x);
    }
    if (opts.priceHistory && opts.priceHistory.length) {
      const lastClose = opts.priceHistory.at(-1)!.date;
      band = peBand(opts.priceHistory, earningsTimeline(v), statementsDate ? perShareBasisFactor(statementsDate, lastClose, actions ?? []) : 1);
      const add = (m: Metric) => {
        list.push(m);
        byKey.set(m.key, m);
      };
      add(metric({ key: "peOwnHistoryMedian", section: "valuation", label: "P/E, own history median", unit: "x", period: `${band.months} month-ends`, value: band.median, formula: "median month-end price ÷ trailing EPS known at the time", reason: "needs 24 month-ends with positive earnings" }));
      add(metric({ key: "peOwnHistoryPercentile", section: "valuation", label: "P/E percentile in own history", unit: "pct", period: `${band.months} month-ends`, value: band.percentile, formula: "share of month-ends with P/E at or below the latest", reason: "needs 24 month-ends with positive earnings" }));
    }
    if (opts.dcf !== false && v.layout === "INDUSTRIAL") {
      dcf = runDcf(
        {
          fcfHistoryCr: v.years.map((y) => freeCashFlow(y.v)),
          revenueCagr5yPct: byKey.get("revenueCagr5y")?.value ?? null,
          revenueCagr3yPct: byKey.get("revenueCagr3y")?.value ?? null,
          netDebtCr: last ? netDebt(last.v) : null,
          shares: ctx.shares,
          price: opts.price.close,
          marketEvCr: ctx.enterpriseValueCr,
        },
        opts.dcf || {},
      );
    }
  } else if (v.layout === "INDUSTRIAL") {
    dcf = notApplicable("INSUFFICIENT_DATA", "no reference price supplied");
  }

  const sections: Partial<Record<MetricSection, string[]>> = {};
  for (const x of list) (sections[x.section] ??= []).push(x.key);

  const notAssessed: Array<{ item: string; reason: string }> = NOT_ASSESSED.map((n) => ({ ...n }));
  if (v.layout === "INSURER") {
    notAssessed.push({ item: "Insurer metrics (embedded value, solvency, persistency, combined ratio)", reason: "Not in the structured data; only earnings, book value and ownership are analysed." });
  }
  if (v.layout === "BANK" || v.layout === "NBFC") {
    notAssessed.push({ item: "Credit cost and provisioning coverage", reason: "Not separated in the source's lender statements." });
  }

  const sources = [bundle.annual, bundle.quarterly, bundle.snapshot, bundle.shareholding, bundle.assetQuality, bundle.peers]
    .filter((x): x is NonNullable<typeof x> => x != null)
    .map((x) => x.provenance);

  return {
    symbol: bundle.symbol,
    companyName: bundle.annual?.companyName ?? bundle.snapshot?.companyName ?? null,
    sector: v.snapshot?.sector ?? bundle.snapshot?.sector ?? null,
    industry: v.snapshot?.industry ?? bundle.snapshot?.industry ?? null,
    layout: v.layout,
    basis: v.basis,
    asOf,
    status: insufficient.length ? "INSUFFICIENT_DATA" : "OK",
    insufficient,
    latestFiscalYear: last?.label ?? null,
    latestQuarter: v.quarters.at(-1)?.label ?? null,
    trailing: v.ttm ? { label: v.ttm.label, source: v.ttm.source } : null,
    metrics: Object.fromEntries(list.map((x) => [x.key, x])),
    sections,
    peBand: band,
    dcf,
    redFlags: redFlags({ ...v, asOf: reference }, byKey, thresholds),
    notAssessed,
    sources,
    disclaimer: FUNDAMENTAL_DISCLAIMER,
  };
}
