/**
 * Company filings into fundamentals, from NSE's public filing listings and the XBRL files they point to (free).
 *
 * Each run:
 *  1. Recent filings of every listed company since the last run (integrated filings, late old-format results,
 *     shareholding patterns), and the latest promoter-pledge disclosures.
 *  2. Backfill: the filing history of up to `backfill` more companies, most traded first (resumable).
 *  3. Reads the filings that are due and stores each period's statement lines.
 *  4. Assembles the fundamentals bundle of every company whose filings, holdings, pledges or share-scaling
 *     corporate actions changed.
 * The log gives counts only: the repository's Actions logs are public.
 */
import { createHash } from "node:crypto";
import { addDays, addMonths, istDate, type DataQualityIssue, type IsoDate } from "@fd/core";
import {
  ASSEMBLER_VERSION, assembleBundle, companyNameKey, createNseFilingsClient, encodeBundlePayload, listCompanyFilings, listCompanyShareholding,
  listIntegratedFilingsBetween, listOldResultsBetween, listPledges, listShareholdingBetween, NseHttpError, periodsFromFiling, readResultsFiling,
  UnsupportedFilingError, XbrlParseError, type FilingListing, type FilingPeriodKind, type NseFilingsClient, type PeriodRecord, type ShareholdingListing,
} from "@fd/data";
import {
  bundleSources, extendWatermark, getWatermark, listActiveSymbolsByLiquidity, markBackfill, markFiling, readBackfill, readBundleStates,
  readClassificationsNearest, readFilingsOf, readFinancialPeriods, readMonthEndCloses, readPendingFilings, readPledges, readScalingActions,
  readShareholding, recordFilings, upsertBundles, upsertFinancialPeriods, upsertPledges, upsertShareholding,
  type FilingInput, type ShareholdingInput, type StoredFiling,
} from "@fd/db";
import { budgetStop, inRun, markStopped, type JobDeps, type JobStats } from "./jobs.js";

/** Quarters read per company: the last three years (TTM, a year earlier, and the trend). */
export const QUARTER_MONTHS = 36;
/** Fiscal years read per company (from the annual, fourth-quarter filings): growth over five years needs six. */
export const FISCAL_YEARS = 6;
/** Banks' standalone quarters read for asset quality (their consolidated results carry no NPA ratios). */
export const BANK_STANDALONE_MONTHS = 24;
/** Shareholding patterns stored per company: four years (the fundamentals use the last twelve quarters). */
const HOLDING_MONTHS = 48;
/** Skipped filings (another basis, older periods) are stored for this many months back; older ones are not. */
const SKIPPED_KEPT_MONTHS = 24;
/** Days the recent-filings listing re-reads before the last run's end (late broadcasts). */
const FEED_OVERLAP_DAYS = 2;
/** A first run, or one after a long gap, lists at most this many days back (the backfill covers older filings). */
const FEED_MAX_DAYS = 31;
/** Recent filings still pending after this many days are left to the backfill. */
const PENDING_DAYS = 60;
/** Years of month-end closes stored with each bundle (the P/E history). */
const MONTH_END_YEARS = 6;
/** A bundle is assembled again at least this often (its month-end closes). */
const REASSEMBLE_DAYS = 90;
/** Companies assembled per batch of reads. */
const ASSEMBLE_CHUNK = 100;
/** Consecutive failures after which the job stops calling NSE. */
const MAX_CONSECUTIVE_FAILURES = 15;

export interface FilingsOptions {
  /** Companies whose filing history is listed and read this run, most traded first. Default 0. */
  backfill?: number;
  /** Skip the recent-filings listings (backfill only). */
  skipFeed?: boolean;
  /** NSE client (tests pass one over a fake HTTP). */
  client?: NseFilingsClient;
}

export interface FilingSelection {
  status: Map<string, "PENDING" | "SKIPPED">;
  /** First time each filing's period was public (an original's date for its revision). */
  firstFiled: Map<string, string | null>;
  basis: "CONSOLIDATED" | "STANDALONE" | null;
  fiscalYearEndMonth: number;
}

/**
 * Which of a company's listed filings to read: the latest filing of each period (a revision replaces the original)
 * on the company's basis (consolidated unless it stopped a year before standalone), for the last three years of
 * quarters and six fiscal years; banks also their standalone quarters for two years (NPA ratios).
 */
export function selectFilings(listings: readonly FilingListing[]): FilingSelection {
  const all = [...new Map(listings.map((l) => [l.xbrl, l])).values()];
  const groups = new Map<string, FilingListing[]>();
  for (const l of all) {
    const k = `${l.basis}|${l.periodEnd}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(l);
  }
  const chosen: FilingListing[] = [];
  const firstFiled = new Map<string, string | null>();
  for (const g of groups.values()) {
    g.sort((a, b) => (a.filedAt ?? "").localeCompare(b.filedAt ?? "") || Number(a.revision) - Number(b.revision));
    chosen.push(g.at(-1)!);
    const first = g.map((x) => x.filedAt).filter((x): x is string => !!x).sort()[0] ?? null;
    for (const x of g) firstFiled.set(x.xbrl, first);
  }
  const latestOf = (b: FilingListing["basis"]) => chosen.filter((l) => l.basis === b).map((l) => l.periodEnd).sort().at(-1) ?? null;
  const c = latestOf("CONSOLIDATED");
  const s = latestOf("STANDALONE");
  const basis = !c ? (s ? "STANDALONE" : null) : !s || c >= addMonths(s, -12) ? "CONSOLIDATED" : "STANDALONE";
  // The fiscal year ends in the month most audited results end in (annual results are audited; ties go to March).
  const audited = new Map<number, number>();
  for (const l of chosen) if (l.audited && l.basis === basis) audited.set(Number(l.periodEnd.slice(5, 7)), (audited.get(Number(l.periodEnd.slice(5, 7))) ?? 0) + 1);
  const most = Math.max(0, ...audited.values());
  const fiscalYearEndMonth = !most || audited.get(3) === most ? 3 : [...audited].find(([, n]) => n === most)![0];
  const bank = all.some((l) => /BANKING/i.test(l.xbrl));
  const latest = basis === "CONSOLIDATED" ? c : s;
  const status = new Map<string, "PENDING" | "SKIPPED">(all.map((l) => [l.xbrl, "SKIPPED"]));
  if (latest) {
    for (const l of chosen) {
      const recent = l.periodEnd >= addMonths(latest, -QUARTER_MONTHS);
      const yearEnd = Number(l.periodEnd.slice(5, 7)) === fiscalYearEndMonth && l.periodEnd >= addMonths(latest, -12 * FISCAL_YEARS - 3);
      if (l.basis === basis && (recent || yearEnd)) status.set(l.xbrl, "PENDING");
      else if (bank && l.basis === "STANDALONE" && l.periodEnd >= addMonths(latest, -BANK_STANDALONE_MONTHS)) status.set(l.xbrl, "PENDING");
    }
  }
  return { status, firstFiled, basis, fiscalYearEndMonth };
}

/** Shareholding patterns are kept for quarter ends only (event-driven filings in between are skipped). */
const quarterEnd = (d: IsoDate) => ["03-31", "06-30", "09-30", "12-31"].includes(d.slice(5));

const toFilingInput = (l: FilingListing, status: "PENDING" | "SKIPPED"): FilingInput => ({
  symbol: l.symbol, format: l.format, basis: l.basis, periodStart: l.periodStart, periodEnd: l.periodEnd, audited: l.audited, revision: l.revision,
  filedAt: l.filedAt, xbrlUrl: l.xbrl, status,
});

const toShareholding = (s: ShareholdingListing): ShareholdingInput => ({
  symbol: s.symbol, periodEnd: s.periodEnd, filedAt: s.filedAt, promoterPct: s.promoterPct, publicPct: s.publicPct, xbrlUrl: s.xbrl,
});

export function bundleFingerprint(sources: string): string {
  return createHash("sha1").update(`v${ASSEMBLER_VERSION}|${sources}`).digest("hex");
}

export async function ingestFilings(deps: JobDeps, opts: FilingsOptions = {}): Promise<JobStats> {
  return inRun(deps, "filings", { backfill: opts.backfill ?? 0, skipFeed: !!opts.skipFeed }, async (runId, stats, issues, meta) => {
    const { db } = deps;
    const now = deps.now?.() ?? new Date();
    const today = istDate(now);
    const client = opts.client ?? createNseFilingsClient({ log: deps.log });
    const issue = (key: string, code: string, message: string, severity: DataQualityIssue["severity"] = "WARNING", date: IsoDate | null = null) =>
      issues.push({ entity: "FUNDAMENTAL", key, date, code, severity, message });
    Object.assign(stats, {
      feedFilings: 0, filingsNew: 0, companiesListed: 0, filingsRead: 0, filingsFailed: 0, filingsRetry: 0, periods: 0, shareholdingRows: 0,
      pledgeRows: 0, pledgesUnmatched: 0, bundles: 0, bundlesEmpty: 0,
    });

    const cls = await readClassificationsNearest(db, today);
    const listed = cls.rows.filter((c) => c.listed);
    const universe = new Set(listed.map((c) => c.symbol));
    if (!universe.size) {
      issue("classification", "NO_UNIVERSE", "No stock classification stored: run `classify` first", "ERROR");
      return;
    }
    let consecutive = 0;
    const failedCall = (key: string, err: unknown) => {
      consecutive++;
      stats.failures!++;
      issue(key, "FETCH_FAILED", (err as Error).message.slice(0, 300), "ERROR");
    };
    const sourceDown = () => consecutive >= MAX_CONSECUTIVE_FAILURES;

    // ---- reading one filing ----
    const readFiling = async (f: StoredFiling, firstFiledAt: string | null): Promise<void> => {
      try {
        const xml = await client.file(f.xbrlUrl);
        consecutive = 0;
        const parsed = readResultsFiling(xml, f.xbrlUrl);
        const errors = parsed.issues.filter((i) => i.severity === "ERROR");
        if (errors.length) {
          await markFiling(db, f.id, "FAILED", { error: errors.map((e) => e.code).join(", "), layout: parsed.layout }, runId);
          issue(f.symbol, errors[0]!.code, errors[0]!.message, "WARNING", f.periodEnd);
          stats.filingsFailed!++;
          return;
        }
        const rows = periodsFromFiling({ symbol: f.symbol, format: f.format, basis: f.basis, filedAt: firstFiledAt ?? f.filedAt, xbrl: f.xbrlUrl, audited: f.audited }, parsed);
        if (!rows.length) {
          await markFiling(db, f.id, "FAILED", { error: "no quarter, half-year, nine-month or annual period", layout: parsed.layout }, runId);
          stats.filingsFailed!++;
          return;
        }
        stats.periods! += await upsertFinancialPeriods(db, rows.map((r) => ({ ...r, values: r.values as Record<string, number>, extra: { ...r.extra } })), runId);
        await markFiling(db, f.id, "PARSED", { layout: parsed.layout, error: parsed.issues.length ? parsed.issues.map((i) => i.code).join(", ") : null }, runId);
        stats.filingsRead!++;
      } catch (err) {
        if (err instanceof NseHttpError && err.status === 404) {
          await markFiling(db, f.id, "FAILED", { error: "file not found (404)" }, runId);
          stats.filingsFailed!++;
          consecutive = 0;
        } else if (err instanceof UnsupportedFilingError || err instanceof XbrlParseError) {
          await markFiling(db, f.id, "FAILED", { error: err.message.slice(0, 300) }, runId);
          issue(f.symbol, "FILING_UNREADABLE", err.message.slice(0, 300), "WARNING", f.periodEnd);
          stats.filingsFailed!++;
          consecutive = 0;
        } else {
          // left PENDING: the next run tries again
          stats.filingsRetry!++;
          failedCall(f.symbol, err);
        }
      }
    };

    // ---- 1. recent filings of every company ----
    if (!opts.skipFeed) {
      try {
        const mark = await getWatermark(db, "nse-filings", "feed");
        const from = mark?.latestDate ? maxDate(addDays(mark.latestDate, -FEED_OVERLAP_DAYS), addDays(today, -FEED_MAX_DAYS)) : addDays(today, -7);
        const feed = [...(await listIntegratedFilingsBetween(client, from, today)), ...(await listOldResultsBetween(client, from, today))].filter((l) => universe.has(l.symbol));
        stats.feedFilings = feed.length;
        // Standalone results are read when the company has no consolidated results for the period, and always for banks.
        const symbols = [...new Set(feed.map((l) => l.symbol))];
        const consolidated = new Set([...feed, ...(await readFilingsOf(db, symbols))].filter((l) => l.basis === "CONSOLIDATED").map((l) => `${l.symbol}|${l.periodEnd}`));
        const wanted = (l: FilingListing) => l.basis === "CONSOLIDATED" || /BANKING/i.test(l.xbrl) || !consolidated.has(`${l.symbol}|${l.periodEnd}`);
        stats.filingsNew! += await recordFilings(db, feed.map((l) => toFilingInput(l, wanted(l) ? "PENDING" : "SKIPPED")), runId);
        const holdings = (await listShareholdingBetween(client, from, today)).filter((s) => universe.has(s.symbol) && quarterEnd(s.periodEnd));
        stats.shareholdingRows! += await upsertShareholding(db, holdings.map(toShareholding), runId);
        // Pledges: the all-companies list names companies, not symbols; matched on the classification's names.
        const byName = new Map<string, string | null>();
        for (const c of listed) {
          if (!c.name) continue;
          const k = companyNameKey(c.name);
          byName.set(k, byName.has(k) ? null : c.symbol); // a name two companies share matches neither
        }
        const pledges = await listPledges(client);
        const pledgeRows = pledges.flatMap((p) => {
          const symbol = byName.get(companyNameKey(p.companyName));
          if (!symbol || !p.asOf) {
            stats.pledgesUnmatched!++;
            return [];
          }
          return [{ symbol, asOf: p.asOf, promoterPledgedPct: p.promoterPledgedPct, promoterPct: p.promoterPct, allPledgedPct: p.allPledgedPct, totalShares: p.totalShares, filedAt: p.filedAt }];
        });
        stats.pledgeRows = await upsertPledges(db, pledgeRows, now.toISOString(), runId);
        await extendWatermark(db, "nse-filings", "feed", from, today);
        consecutive = 0;
      } catch (err) {
        failedCall("feed", err);
      }
      const pending = await readPendingFilings(db, { filedSince: addDays(today, -PENDING_DAYS) });
      for (let i = 0; i < pending.length; i++) {
        const stop = (await budgetStop(deps, i)) ?? (sourceDown() ? "SOURCE_UNAVAILABLE" : null);
        if (stop) {
          markStopped(deps, "filings", meta, stats, stop, pending.length - i, pending.length);
          break;
        }
        await readFiling(pending[i]!, null);
      }
    }

    // ---- 2. backfill: whole filing histories, most traded companies first ----
    const want = opts.backfill ?? 0;
    if (want > 0 && !meta.stopReason) {
      const done = await readBackfill(db);
      const byLiquidity = (await listActiveSymbolsByLiquidity(db)).filter((s) => universe.has(s));
      const order = [...new Set([...byLiquidity, ...[...universe].sort()])].filter((s) => !done.get(s)?.doneAt);
      const batch = order.slice(0, want);
      for (let n = 0; n < batch.length; n++) {
        const symbol = batch[n]!;
        const stop = (await budgetStop(deps, n)) ?? (sourceDown() ? "SOURCE_UNAVAILABLE" : null);
        if (stop) {
          markStopped(deps, "filings backfill", meta, stats, stop, batch.length - n, batch.length);
          break;
        }
        try {
          const listings = await listCompanyFilings(client, symbol);
          const sel = selectFilings(listings);
          // Stored: the filings to read, and the skipped ones of the last two years (the recent-filings step looks
          // them up). Older skipped filings are only counted: about two thirds of a company's listings.
          const kept = listings.filter((l) => sel.status.get(l.xbrl) === "PENDING" || l.periodEnd >= addMonths(today, -SKIPPED_KEPT_MONTHS));
          stats.filingsNew! += await recordFilings(db, kept.map((l) => toFilingInput(l, sel.status.get(l.xbrl) ?? "SKIPPED")), runId);
          const holdings = (await listCompanyShareholding(client, symbol)).filter((s) => quarterEnd(s.periodEnd) && s.periodEnd >= addMonths(today, -HOLDING_MONTHS));
          stats.shareholdingRows! += await upsertShareholding(db, holdings.map(toShareholding), runId);
          consecutive = 0;
          const pending = await readPendingFilings(db, { symbols: [symbol] });
          for (const f of pending) {
            if (sourceDown()) break;
            await readFiling(f, sel.firstFiled.get(f.xbrlUrl) ?? null);
          }
          const left = (await readPendingFilings(db, { symbols: [symbol] })).length;
          await markBackfill(db, symbol, { listedAt: now.toISOString(), filings: listings.length, doneAt: left ? null : now.toISOString(), error: null });
          stats.companiesListed!++;
        } catch (err) {
          failedCall(symbol, err);
          await markBackfill(db, symbol, { error: (err as Error).message.slice(0, 300) });
        }
      }
      stats.backfillRemaining = Math.max(0, order.length - (stats.companiesListed as number));
    }

    // ---- 3. bundles of the companies whose inputs changed ----
    const sources = await bundleSources(db);
    const states = await readBundleStates(db);
    const stale = now.getTime() - REASSEMBLE_DAYS * 86_400_000;
    const todo = [...sources].filter(([symbol, src]) => {
      const st = states.get(symbol);
      return !st || st.fingerprint !== bundleFingerprint(src) || Date.parse(st.assembledAt) < stale;
    });
    const names = new Map(cls.rows.map((c) => [c.symbol, c]));
    const fromMonthEnds = addMonths(today, -12 * MONTH_END_YEARS);
    for (let i = 0; i < todo.length; i += ASSEMBLE_CHUNK) {
      const chunk = todo.slice(i, i + ASSEMBLE_CHUNK);
      const symbols = chunk.map(([s]) => s);
      const [periods, holdings, pledges, actions, closes] = await Promise.all([
        readFinancialPeriods(db, symbols), readShareholding(db, symbols), readPledges(db, symbols), readScalingActions(db, symbols), readMonthEndCloses(db, symbols, fromMonthEnds),
      ]);
      const rows = [];
      for (const [symbol, src] of chunk) {
        const c = names.get(symbol);
        const a = assembleBundle({
          symbol, companyName: c?.name ?? null, sector: c?.sector ?? null, industry: null,
          periods: (periods.get(symbol) ?? []).map((p) => ({ ...p, kind: p.kind as FilingPeriodKind, extra: p.extra as unknown as PeriodRecord["extra"] }) as PeriodRecord),
          shareholding: holdings.get(symbol) ?? [], pledges: pledges.get(symbol) ?? [], actions: actions.get(symbol) ?? [], now, runId,
        });
        if (!a.bundle.annual && !a.bundle.quarterly) {
          stats.bundlesEmpty!++;
          continue;
        }
        rows.push({
          symbol, assembledAt: now.toISOString(), fingerprint: bundleFingerprint(src), basis: a.basis, layout: a.layout, latestPeriod: a.latestPeriod,
          payload: encodeBundlePayload(a.bundle, closes.get(symbol) ?? []),
        });
      }
      stats.bundles! += await upsertBundles(db, rows, runId);
    }

    stats.apiCalls = client.stats.apiCalls;
    stats.fileCalls = client.stats.fileCalls;
    stats.downloadedMb = Math.round(client.stats.bytes / 1e5) / 10;
    deps.log?.(
      `filings: ${stats.feedFilings} recent filings listed (${stats.filingsNew} new), ${stats.companiesListed} companies backfilled; ` +
        `${stats.filingsRead} read, ${stats.filingsFailed} unusable, ${stats.filingsRetry} to retry; ${stats.periods} periods, ` +
        `${stats.shareholdingRows} shareholding rows, ${stats.pledgeRows} pledge rows; ${stats.bundles} bundles assembled`,
    );
  });
}

function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}
