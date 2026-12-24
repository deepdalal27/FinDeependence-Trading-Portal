/**
 * Macro readings and news headlines from open data (packages/data/src/open), before the analytics.
 *
 * Macro: rupees per dollar (ECB), US 2- and 10-year yields (US Treasury), Brent (EIA), India's repo rate and
 * inflation (BIS). Five years on the first run, then only recent days. One source failing never stops the others.
 *
 * News: GDELT's article list since the last run (ten days on the first), kept only when a listed company is named or
 * a business outlet writes about the economy. The log (public) shows counts only.
 */
import { addDays, addMonths, istDate, type IsoDate } from "@fd/core";
import {
  adverseTag, BUSINESS_OUTLETS, createOpenFileFetcher, createHeadlineMatcher, fetchMacro, isMacroHeadline, isPricePage, MATCHER_VERSION, MACRO_SERIES, readArticleLists,
  type CompanyName, type FetchOpenFile, type HeadlineMatcher, type MacroSeriesId, type NewsArticle,
} from "@fd/data";
import {
  extendWatermark, getWatermark, lastFinishedRun, latestMacroDates, readClassificationsNearest, readCompanyNews, schema, rematchNews, storeNews, upsertMacroPoints, type Db, type NewsRow,
} from "@fd/db";
import type { NewsEvents } from "@fd/quant";
import { isNotNull } from "drizzle-orm";
import { budgetStop, inRun, markStopped, type JobDeps, type JobStats } from "./jobs.js";

const MACRO_YEARS = 5;
/** Days read again behind the latest stored reading: the sources publish late and revise. */
const MACRO_OVERLAP_DAYS = 14;
/** The BIS files are large and change about once a week. */
const BIS_REFRESH_DAYS = 3;

export async function runMacro(deps: JobDeps, opts: { get?: FetchOpenFile } = {}): Promise<JobStats> {
  const get = opts.get ?? createOpenFileFetcher();
  const now = deps.now?.() ?? new Date();
  const today = istDate(now);
  return inRun(deps, "macro", {}, async (runId, stats, issues) => {
    stats.points = 0;
    const latest = await latestMacroDates(deps.db);
    const start = addMonths(today, -12 * MACRO_YEARS);
    for (const source of ["ECB", "US_TREASURY", "EIA", "BIS"] as const) {
      const ids = (Object.keys(MACRO_SERIES) as MacroSeriesId[]).filter((id) => MACRO_SERIES[id].source === source);
      const checked = await getWatermark(deps.db, "macro", source);
      if (source === "BIS" && checked?.latestDate && checked.latestDate > addDays(today, -BIS_REFRESH_DAYS)) continue;
      // The oldest of the source's series decides how far back to read; one never stored needs the full history.
      const from = ids.map((id) => latest.get(id)).reduce<IsoDate>((a, d) => (d == null ? start : a < addDays(d, -MACRO_OVERLAP_DAYS) ? a : addDays(d, -MACRO_OVERLAP_DAYS)), today);
      try {
        const points = await fetchMacro(source, from, today, get);
        const missing = ids.filter((id) => !points.some((p) => p.series === id));
        if (missing.length) throw new Error(`no readings for ${missing.join(", ")} since ${from}`);
        stats.points += await upsertMacroPoints(deps.db, points.map((p) => ({ ...p, source, tool: MACRO_SERIES[p.series].tool })), now.toISOString(), runId);
        await extendWatermark(deps.db, "macro", source, today, today);
      } catch (e) {
        stats.failures!++;
        const message = (e as Error).message.slice(0, 200);
        issues.push({ entity: "INGESTION", key: `macro:${source}`, date: null, code: "FETCH_FAILED", severity: "ERROR", message });
        deps.log?.(`macro: ${source} FAILED: ${message}`);
      }
    }
  });
}

// ---------------------------------------------------------------- news

/** The window of headlines the adverse-event filter looks at, and the first run's reach. */
export const NEWS_WINDOW_DAYS = 10;
/** A file can appear some minutes after its minute: the last ones are left for the next run. */
const NEWS_DELAY_MIN = 20;
/** Read again behind the last run, for files that appeared late. */
const NEWS_OVERLAP_MIN = 60;
/** A load older than this says nothing about recent events. */
const NEWS_CURRENT_DAYS = 4;

/** Company names from the latest classification, then the instrument list for any it lacks. */
async function companyNames(db: Db, today: IsoDate): Promise<CompanyName[]> {
  const names = new Map<string, string>();
  for (const r of await db.select({ symbol: schema.instruments.symbol, name: schema.instruments.name }).from(schema.instruments).where(isNotNull(schema.instruments.name))) names.set(r.symbol, r.name!);
  for (const c of (await readClassificationsNearest(db, today)).rows) if (c.listed && c.name) names.set(c.symbol, c.name);
  return [...names].map(([symbol, name]) => ({ symbol, name }));
}

/** Which companies a headline names, and whether it is about the economy. */
export function judgeHeadline(a: { title: string; domain: string }, matcher: HeadlineMatcher): Pick<NewsRow, "macro" | "mentions"> {
  if (isPricePage(a.title)) return { macro: false, mentions: [] };
  const mentions = matcher.match(a.title).map((m) => ({ symbol: m.symbol, adverse: adverseTag(a.title, m) }));
  const macro = BUSINESS_OUTLETS.has(a.domain) && isMacroHeadline(a.title);
  // A long list of names is a market round-up: it says nothing about any one of them.
  return { macro, mentions: mentions.length > 4 ? [] : mentions };
}

/** What is kept of an article, or null when it names no listed company and is not about the economy. */
export function toNewsRow(a: NewsArticle, matcher: HeadlineMatcher): NewsRow | null {
  const j = judgeHeadline(a, matcher);
  return j.mentions.length || j.macro ? { ...a, ...j } : null;
}

export async function runNews(deps: JobDeps, opts: { get?: FetchOpenFile } = {}): Promise<JobStats> {
  const get = opts.get ?? createOpenFileFetcher({ timeoutMs: 40_000 });
  const now = deps.now?.() ?? new Date();
  const last = await lastFinishedRun(deps.db, "news");
  const lastThrough = Number((last?.stats as { throughMs?: unknown } | null)?.throughMs ?? NaN);
  return inRun(deps, "news", {}, async (runId, stats, issues, meta) => {
    const oldest = now.getTime() - NEWS_WINDOW_DAYS * 86_400_000;
    const from = new Date(Number.isFinite(lastThrough) ? Math.max(oldest, lastThrough - NEWS_OVERLAP_MIN * 60_000) : oldest);
    const to = new Date(now.getTime() - NEWS_DELAY_MIN * 60_000);
    // kept whatever happens below, so a stopped or failed run is taken up from the same place
    if (Number.isFinite(lastThrough)) stats.throughMs = lastThrough;
    const lastRules = (last?.stats as { matcher?: unknown } | null)?.matcher;
    if (typeof lastRules === "number") stats.matcher = lastRules;
    const stop = await budgetStop(deps, 0);
    if (stop) {
      markStopped(deps, "news", meta, stats, stop, 1, 1);
      return;
    }
    const matcher = createHeadlineMatcher(await companyNames(deps.db, istDate(now)));
    stats.companies = matcher.symbols.size;
    if (last && lastRules !== MATCHER_VERSION) stats.rematched = await rematchNews(deps.db, new Date(now.getTime() - 90 * 86_400_000).toISOString(), (n) => judgeHeadline(n, matcher));
    stats.matcher = MATCHER_VERSION;
    const got = await readArticleLists(from, to, get, { stop: () => deps.budget?.deadline != null && Date.now() >= deps.budget.deadline });
    Object.assign(stats, { files: got.files, read: got.read, fromOutlets: got.articles.length, unreadable: got.unreadable });
    if (!got.files) throw new Error(`GDELT: no article list between ${from.toISOString()} and ${to.toISOString()} (${got.failed} failed)`);
    if (got.failed) {
      stats.failures = got.failed;
      issues.push({ entity: "INGESTION", key: "news", date: null, code: "FETCH_FAILED", severity: "WARNING", message: `${got.failed} of GDELT's files could not be read` });
    }
    const rows = got.articles.flatMap((a) => toNewsRow(a, matcher) ?? []);
    stats.kept = rows.length;
    stats.stored = await storeNews(deps.db, rows, { source: "GDELT", tool: "gdeltv3/gal", retrievedAt: now.toISOString(), runId });
    stats.adverse = rows.reduce((n, r) => n + r.mentions.filter((m) => m.adverse).length, 0);
    stats.throughMs = got.through.getTime();
    if (got.through < to) markStopped(deps, "news", meta, stats, "TIME_BUDGET_REACHED", Math.round((to.getTime() - got.through.getTime()) / 60_000), Math.round((to.getTime() - from.getTime()) / 60_000));
  });
}

/** The recent headlines per company for the scores, or null when no news load is recent enough to say anything. */
export async function recentNews(deps: Pick<JobDeps, "db" | "now">): Promise<NewsEvents | null> {
  const now = deps.now?.() ?? new Date();
  const last = await lastFinishedRun(deps.db, "news");
  const through = Number((last?.stats as { throughMs?: unknown } | null)?.throughMs ?? NaN);
  if (!Number.isFinite(through) || now.getTime() - through > NEWS_CURRENT_DAYS * 86_400_000) return null;
  const since = new Date(now.getTime() - NEWS_WINDOW_DAYS * 86_400_000);
  const matcher = createHeadlineMatcher(await companyNames(deps.db, istDate(now)));
  return { since: istDate(since), days: NEWS_WINDOW_DAYS, covered: matcher.symbols, bySymbol: await readCompanyNews(deps.db, since.toISOString()) };
}
