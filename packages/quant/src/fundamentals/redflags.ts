/**
 * Red flags: objective tests on reported and calculated figures. Each flag carries the facts it rests on
 * separately from its interpretation, which is a judgement and is worded as one.
 */
import { addMonths } from "@fd/core";
import { freeCashFlow, workingCapitalDays } from "./health.js";
import { isNum } from "../series.js";
import { growthPct, type Metric, type MetricUnit } from "./metric.js";
import { equityOf, lastYears, latest, priorYear, type FundamentalView } from "./view.js";

export type FlagSeverity = "INFO" | "WARNING" | "CRITICAL";

export interface Fact {
  label: string;
  value: number | null;
  unit: MetricUnit;
  period: string | null;
}

export interface RedFlag {
  code: string;
  severity: FlagSeverity;
  title: string;
  facts: Fact[];
  /** An analytical reading of the facts, not a fact itself. */
  interpretation: string;
}

export const DEFAULT_RED_FLAG_THRESHOLDS = {
  pledgeInfoPct: 0,
  pledgeWarnPct: 10,
  pledgeCriticalPct: 25,
  pledgeRisePp: 5,
  promoterSellInfoPp: 1,
  promoterSellWarnPp: 2,
  cashConversionWarnPct: 70,
  receivableDaysJump: 20,
  inventoryDaysJump: 30,
  workingCapitalGrowthGapPp: 15,
  debtSurgePct: 50,
  debtSurgeMinDebtToEquity: 0.5,
  debtToEquityWarn: 1.5,
  debtToEquityCritical: 3,
  netDebtToEbitdaWarn: 3,
  netDebtToEbitdaCritical: 5,
  interestCoverWarn: 3,
  interestCoverCritical: 1.5,
  dilutionWarnPct: 5,
  dilutionCriticalPct: 20,
  exceptionalShareOfPbt: 0.1,
  otherIncomeShareOfPbt: 0.25,
  lowTaxRatePct: 15,
  gnpaWarnPct: 5,
  gnpaCriticalPct: 8,
  nnpaWarnPct: 2,
  nnpaCriticalPct: 4,
  gnpaRisePp: 0.5,
  bankCarWarnPct: 13,
  bankCarCriticalPct: 11.5,
  nbfcCarWarnPct: 18,
  nbfcCarCriticalPct: 15,
  nimDropPp: 0.3,
  staleAfterMonths: 18,
};
export type RedFlagThresholds = typeof DEFAULT_RED_FLAG_THRESHOLDS;

/** Checks that need text the structured feeds do not carry. Listed in every report as not assessed. */
export const NOT_ASSESSED = [
  { item: "Related-party transactions", reason: "Needs annual-report notes; not in the structured financial data." },
  { item: "Auditor qualifications and emphasis of matter", reason: "Needs the auditor's report; not in the structured financial data." },
  { item: "Contingent liabilities", reason: "Needs annual-report notes; not in the structured financial data." },
  { item: "Management and governance quality", reason: "Qualitative; needs filings, announcements and research, not scored here." },
] as const;

const fact = (label: string, value: number | null | undefined, unit: MetricUnit, period: string | null): Fact => ({ label, value: isNum(value) ? value : null, unit, period });
const worse = (a: FlagSeverity | null, b: FlagSeverity | null): FlagSeverity | null => {
  const rank = { INFO: 1, WARNING: 2, CRITICAL: 3 } as const;
  if (!a) return b;
  if (!b) return a;
  return rank[a] >= rank[b] ? a : b;
};

export function redFlags(v: FundamentalView, m: ReadonlyMap<string, Metric>, t: RedFlagThresholds = DEFAULT_RED_FLAG_THRESHOLDS): RedFlag[] {
  const flags: RedFlag[] = [];
  const last = latest(v);
  const val = (key: string) => m.get(key)?.value ?? null;
  const add = (f: RedFlag) => flags.push(f);
  const lender = v.layout === "BANK" || v.layout === "NBFC";
  const industrial = v.layout === "INDUSTRIAL";

  if (last && v.asOf && last.periodEnd < addMonths(v.asOf, -t.staleAfterMonths)) {
    add({
      code: "STALE_FINANCIALS", severity: "WARNING", title: "Latest annual results are old",
      facts: [fact("Latest fiscal year end", null, "count", last.label)],
      interpretation: `The latest annual statements (${last.label}) are more than ${t.staleAfterMonths} months old; newer results may exist but are missing from the data.`,
    });
  }

  if (last) {
    const equity = equityOf(last.v);
    if (isNum(equity) && equity <= 0) {
      add({
        code: "NEGATIVE_NET_WORTH", severity: "CRITICAL", title: "Negative net worth",
        facts: [fact("Shareholders' equity", equity, "inr_cr", last.label), fact("Reserves", last.v.reserves, "inr_cr", last.label)],
        interpretation: "Accumulated losses exceed share capital. Lenders and the company's own survival plans, not earnings, drive the equity value.",
      });
    }
  }

  const ttm = v.ttm;
  if (ttm && isNum(ttm.v.pat) && ttm.v.pat < 0) {
    add({
      code: "LOSS_MAKING", severity: "WARNING", title: "Loss-making",
      facts: [fact("PAT", ttm.v.pat, "inr_cr", ttm.label)],
      interpretation: "The company lost money over the latest twelve months; earnings-based valuation does not apply.",
    });
  }

  if (last && isNum(last.v.exceptionalItems) && isNum(last.v.pbt) && last.v.pbt !== 0) {
    const exc = last.v.exceptionalItems;
    const pbt = last.v.pbt;
    if (Math.abs(exc) >= t.exceptionalShareOfPbt * Math.abs(pbt)) {
      const profitOnlyFromOneOff = pbt > 0 && pbt - exc <= 0;
      add({
        code: "ONE_OFF_EARNINGS", severity: profitOnlyFromOneOff ? "CRITICAL" : "WARNING", title: "Profit includes large exceptional items",
        facts: [fact("Exceptional items", exc, "inr_cr", last.label), fact("PBT", pbt, "inr_cr", last.label), fact("PBT excluding exceptional items", pbt - exc, "inr_cr", last.label)],
        interpretation: profitOnlyFromOneOff
          ? "The reported profit exists only because of a one-off gain; the underlying business made a loss. Use core earnings, not reported P/E."
          : "One-off items move reported profit materially; judge the business on core earnings.",
      });
    }
  }

  if (industrial) {
    const conv = m.get("cfoToPat3yPct");
    const three = lastYears(v, 3);
    const cfo3 = three.length === 3 && three.every((y) => isNum(y.v.cfo)) ? three.reduce((a, y) => a + y.v.cfo!, 0) : null;
    if (conv && isNum(conv.value) && conv.value < t.cashConversionWarnPct) {
      add({
        code: "WEAK_CASH_CONVERSION", severity: isNum(cfo3) && cfo3 < 0 ? "CRITICAL" : "WARNING", title: "Profits are not turning into cash",
        facts: [fact("Operating cash flow ÷ PAT, 3 years", conv.value, "pct", conv.period), fact("Operating cash flow, 3 years", cfo3, "inr_cr", conv.period)],
        interpretation: "Reported profit has run ahead of cash for three years. Growth in working capital can explain it; aggressive revenue recognition can too.",
      });
    }

    if (last) {
      const prev = priorYear(v, last);
      if (prev) {
        const d = workingCapitalDays(last.v);
        const dp = workingCapitalDays(prev.v);
        const revGrowth = growthPct(prev.v.revenue, last.v.revenue);
        const check = (code: string, title: string, now: number | null, before: number | null, jump: number, balNow: number | null, balBefore: number | null, what: string) => {
          const balGrowth = growthPct(balBefore, balNow);
          if (isNum(now) && isNum(before) && now - before > jump && isNum(balGrowth) && isNum(revGrowth) && balGrowth - revGrowth > t.workingCapitalGrowthGapPp) {
            add({
              code, severity: "WARNING", title,
              facts: [fact(`${what} days`, now, "days", last.label), fact(`${what} days`, before, "days", prev.label), fact(`${what} growth`, balGrowth, "pct", `${prev.label}→${last.label}`), fact("Revenue growth", revGrowth, "pct", `${prev.label}→${last.label}`)],
              interpretation: `${what} grew much faster than revenue. It can mean looser credit terms, slow-moving stock or booked sales that are not being collected.`,
            });
          }
        };
        check("RECEIVABLES_BUILDUP", "Receivables rising faster than sales", d.receivable, dp.receivable, t.receivableDaysJump, last.v.receivables, prev.v.receivables, "Receivable");
        check("INVENTORY_BUILDUP", "Inventory rising faster than sales", d.inventory, dp.inventory, t.inventoryDaysJump, last.v.inventories, prev.v.inventories, "Inventory");

        const debtGrowth = growthPct(prev.v.totalBorrowings, last.v.totalBorrowings);
        const de = val("debtToEquity");
        if (isNum(debtGrowth) && debtGrowth > t.debtSurgePct && isNum(de) && de > t.debtSurgeMinDebtToEquity) {
          add({
            code: "DEBT_SURGE", severity: "WARNING", title: "Borrowings jumped",
            facts: [fact("Borrowings growth", debtGrowth, "pct", `${prev.label}→${last.label}`), fact("Debt to equity", de, "x", last.label)],
            interpretation: "Debt rose sharply in one year to a meaningful level. Check what it funded: capacity, an acquisition, or losses and working capital.",
          });
        }
      }
    }

    const de = val("debtToEquity");
    const nde = val("netDebtToEbitda");
    const sevDe: FlagSeverity | null = isNum(de) ? (de > t.debtToEquityCritical ? "CRITICAL" : de > t.debtToEquityWarn ? "WARNING" : null) : null;
    const sevNd: FlagSeverity | null = isNum(nde) ? (nde > t.netDebtToEbitdaCritical ? "CRITICAL" : nde > t.netDebtToEbitdaWarn ? "WARNING" : null) : null;
    const sevLev = worse(sevDe, sevNd);
    if (sevLev) {
      add({
        code: "HIGH_LEVERAGE", severity: sevLev, title: "High debt",
        facts: [fact("Debt to equity", de, "x", m.get("debtToEquity")?.period ?? null), fact("Net debt to EBITDA", nde, "x", m.get("netDebtToEbitda")?.period ?? null)],
        interpretation: "Debt is high against equity or earnings, which leaves less room if profits fall or rates rise.",
      });
    }
    const ic = val("interestCoverage");
    if (isNum(ic) && ic < t.interestCoverWarn) {
      add({
        code: "WEAK_INTEREST_COVER", severity: ic < t.interestCoverCritical ? "CRITICAL" : "WARNING", title: "Thin interest cover",
        facts: [fact("Interest coverage", ic, "x", m.get("interestCoverage")?.period ?? null)],
        interpretation: "Operating profit only just covers interest; a small fall in profit would make debt service hard.",
      });
    }
    const cr = val("currentRatio");
    if (isNum(cr) && cr < 1) {
      add({
        code: "LOW_CURRENT_RATIO", severity: "INFO", title: "Current liabilities exceed current assets",
        facts: [fact("Current ratio", cr, "x", m.get("currentRatio")?.period ?? null)],
        interpretation: "Short-term obligations exceed short-term assets. Normal for some businesses (advance-paid, FMCG); a strain for others.",
      });
    }
    if (last && isNum(last.v.pbt) && last.v.pbt > 0 && isNum(last.v.otherIncome)) {
      const core = last.v.otherIncome - (isNum(last.v.exceptionalItems) ? last.v.exceptionalItems : 0);
      if (core / last.v.pbt > t.otherIncomeShareOfPbt) {
        add({
          code: "OTHER_INCOME_DEPENDENCE", severity: "INFO", title: "Much of profit is other income",
          facts: [fact("Other income excluding exceptional items", core, "inr_cr", last.label), fact("PBT", last.v.pbt, "inr_cr", last.label)],
          interpretation: "A large part of pre-tax profit comes from treasury or non-operating income rather than the core business.",
        });
      }
    }
    const recent = lastYears(v, 3).filter((y) => isNum(y.v.pbt) && y.v.pbt > 0 && isNum(y.v.tax));
    const low = recent.filter((y) => (y.v.tax! / y.v.pbt!) * 100 < t.lowTaxRatePct);
    if (recent.length === 3 && low.length >= 2) {
      add({
        code: "LOW_TAX_RATE", severity: "INFO", title: "Unusually low tax rate",
        facts: low.map((y) => fact("Effective tax rate", (y.v.tax! / y.v.pbt!) * 100, "pct", y.label)),
        interpretation: "Tax paid is well below the ~25% corporate rate in most recent years. Tax holidays (SEZ, carried-forward losses) can explain it; they also expire.",
      });
    }
    const five = lastYears(v, 5);
    const fcfs = five.map((y) => freeCashFlow(y.v));
    const negatives = fcfs.filter((f) => isNum(f) && f < 0).length;
    if (five.length === 5 && fcfs.every(isNum) && negatives >= 3) {
      add({
        code: "NEGATIVE_FCF_STREAK", severity: "INFO", title: "Free cash flow mostly negative",
        facts: five.map((y, i) => fact("Free cash flow", fcfs[i], "inr_cr", y.label)),
        interpretation: "Capex has exceeded operating cash flow in most of the last five years. Fine during a planned expansion; a concern if it persists.",
      });
    }
  }

  const dil = val("shareCountChange2yPct");
  if (isNum(dil) && dil > t.dilutionWarnPct) {
    add({
      code: "DILUTION", severity: dil > t.dilutionCriticalPct ? "CRITICAL" : "WARNING", title: "Share count rising",
      facts: [fact("Share count change, 2 years", dil, "pct", m.get("shareCountChange2yPct")?.period ?? null)],
      interpretation: lender
        ? "The lender issued new shares; capital raising is normal for growing lenders but dilutes existing holders."
        : "New shares (issuance, conversions or large ESOPs) dilute existing holders' claim on earnings.",
    });
  }

  const pledge = v.pledge;
  if (pledge && isNum(pledge.nowPct) && pledge.nowPct > t.pledgeInfoPct) {
    const rising = isNum(pledge.yearAgoPct) && pledge.nowPct - pledge.yearAgoPct >= t.pledgeRisePp;
    let sev: FlagSeverity = pledge.nowPct >= t.pledgeCriticalPct ? "CRITICAL" : pledge.nowPct >= t.pledgeWarnPct ? "WARNING" : "INFO";
    if (rising) sev = worse(sev, "WARNING")!;
    add({
      code: "PROMOTER_PLEDGE", severity: sev, title: "Promoter shares pledged",
      facts: [fact("Pledged, % of promoter shares", pledge.nowPct, "pct", "latest"), fact("A year ago", pledge.yearAgoPct, "pct", "a year ago")],
      interpretation: "Pledged shares can be sold by lenders if the price falls, which can force selling and signals promoter funding needs.",
    });
  }
  const pc = val("promoterChange1yPp");
  if (isNum(pc) && -pc >= t.promoterSellInfoPp) {
    add({
      code: "PROMOTER_SELLING", severity: -pc >= t.promoterSellWarnPp ? "WARNING" : "INFO", title: "Promoter holding fell",
      facts: [fact("Promoter holding change, 1 year", pc, "pp", m.get("promoterChange1yPp")?.period ?? null), fact("Promoter holding", val("promoterPct"), "pct", m.get("promoterPct")?.period ?? null)],
      interpretation: "Promoters own less than a year ago. Sales to meet listing norms or for estate planning are benign; sustained selling can signal a weaker view of prospects.",
    });
  }

  if (lender) {
    const g = val("gnpaPct");
    const n = val("nnpaPct");
    const sevG: FlagSeverity | null = isNum(g) ? (g >= t.gnpaCriticalPct ? "CRITICAL" : g >= t.gnpaWarnPct ? "WARNING" : null) : null;
    const sevN: FlagSeverity | null = isNum(n) ? (n >= t.nnpaCriticalPct ? "CRITICAL" : n >= t.nnpaWarnPct ? "WARNING" : null) : null;
    const sev = worse(sevG, sevN);
    if (sev) {
      add({
        code: "HIGH_NPA", severity: sev, title: "High bad loans",
        facts: [fact("Gross NPA", g, "pct", m.get("gnpaPct")?.period ?? null), fact("Net NPA", n, "pct", m.get("nnpaPct")?.period ?? null)],
        interpretation: "A high share of loans is non-performing, which weighs on earnings through provisions and on capital.",
      });
    }
    const gc = val("gnpaChangeYoyPp");
    if (isNum(gc) && gc >= t.gnpaRisePp) {
      add({
        code: "RISING_NPA", severity: "WARNING", title: "Bad loans rising",
        facts: [fact("Gross NPA change, 1 year", gc, "pp", m.get("gnpaChangeYoyPp")?.period ?? null)],
        interpretation: "Asset quality is deteriorating; credit costs usually follow.",
      });
    }
    const car = val("carPct");
    const [warn, crit] = v.layout === "BANK" ? [t.bankCarWarnPct, t.bankCarCriticalPct] : [t.nbfcCarWarnPct, t.nbfcCarCriticalPct];
    if (isNum(car) && car < warn) {
      add({
        code: "LOW_CAPITAL", severity: car < crit ? "CRITICAL" : "WARNING", title: "Thin capital buffer",
        facts: [fact("Capital adequacy ratio", car, "pct", m.get("carPct")?.period ?? null)],
        interpretation: "Capital is close to the regulatory minimum; growth may need fresh equity (dilution) or slow down.",
      });
    }
    const nim = val("nimChangeYoyPp");
    if (isNum(nim) && nim <= -t.nimDropPp) {
      add({
        code: "NIM_COMPRESSION", severity: "INFO", title: "Margins narrowing",
        facts: [fact("Net interest margin change, 1 year", nim, "pp", m.get("nimChangeYoyPp")?.period ?? null)],
        interpretation: "The spread between lending and funding rates has narrowed, which slows earnings growth unless volumes make up for it.",
      });
    }
  }

  const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;
  return flags.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
