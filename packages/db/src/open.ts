/** Macro readings and news headlines from open data (packages/data/src/open): storage and the reads the jobs need. */
import type { IsoDate } from "@fd/core";
import { and, eq, gte, inArray, max, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { macroPoints, newsItems, newsMentions } from "./schema.js";

export interface MacroPointRow {
  series: string;
  date: IsoDate;
  value: number;
  source: string;
  tool: string;
}

const BATCH = 500;

/** Stores readings; one already stored is replaced only when its value changed (the sources revise). Returns the rows written. */
export async function upsertMacroPoints(db: Db, rows: readonly MacroPointRow[], retrievedAt: string, runId: string): Promise<number> {
  const unique = [...new Map(rows.map((r) => [`${r.series}|${r.date}`, r])).values()];
  let written = 0;
  for (let i = 0; i < unique.length; i += BATCH) {
    const out = await db
      .insert(macroPoints)
      .values(unique.slice(i, i + BATCH).map((r) => ({ ...r, retrievedAt, runId })))
      .onConflictDoUpdate({
        target: [macroPoints.series, macroPoints.date],
        set: { value: sql`excluded.value`, source: sql`excluded.source`, tool: sql`excluded.tool`, retrievedAt: sql`excluded.retrieved_at`, runId: sql`excluded.run_id` },
        setWhere: sql`${macroPoints.value} is distinct from excluded.value`,
      })
      .returning({ d: macroPoints.date });
    written += out.length;
  }
  return written;
}

/** The latest stored day of each macro series. */
export async function latestMacroDates(db: Db): Promise<Map<string, IsoDate>> {
  const rows = await db.select({ series: macroPoints.series, d: max(macroPoints.date) }).from(macroPoints).groupBy(macroPoints.series);
  return new Map(rows.flatMap((r) => (r.d ? [[r.series, r.d as IsoDate] as const] : [])));
}

export interface NewsRow {
  url: string;
  domain: string;
  outlet: string;
  title: string;
  publishedAt: string;
  macro: boolean;
  mentions: Array<{ symbol: string; adverse: string | null }>;
}

/** Stores headlines not stored yet (by link), each with the companies it names. Returns how many were new. */
export async function storeNews(db: Db, rows: readonly NewsRow[], from: { source: string; tool: string; retrievedAt: string; runId: string }): Promise<number> {
  const unique = [...new Map(rows.map((r) => [r.url, r])).values()];
  let stored = 0;
  for (let i = 0; i < unique.length; i += BATCH) {
    const batch = unique.slice(i, i + BATCH);
    stored += await db.transaction(async (tx) => {
      const added = await tx
        .insert(newsItems)
        .values(batch.map(({ mentions: _m, ...r }) => ({ ...r, ...from })))
        .onConflictDoNothing({ target: newsItems.url })
        .returning({ id: newsItems.id, url: newsItems.url });
      const byUrl = new Map(batch.map((r) => [r.url, r]));
      const mentions = added.flatMap((a) => byUrl.get(a.url)!.mentions.map((m) => ({ newsId: a.id, symbol: m.symbol, adverse: m.adverse })));
      for (let j = 0; j < mentions.length; j += BATCH) await tx.insert(newsMentions).values(mentions.slice(j, j + BATCH)).onConflictDoNothing();
      return added.length;
    });
  }
  return stored;
}

/**
 * Applies changed matching rules to the headlines already stored since `since`: `judge` says again which companies each
 * names. Only the matches are rewritten (they follow from the title); the headlines stay. Returns how many changed.
 */
export async function rematchNews(db: Db, since: string, judge: (n: { title: string; domain: string }) => { macro: boolean; mentions: NewsRow["mentions"] }): Promise<number> {
  const items = await db.select({ id: newsItems.id, title: newsItems.title, domain: newsItems.domain, macro: newsItems.macro }).from(newsItems).where(gte(newsItems.publishedAt, since));
  const had = new Map<number, string[]>();
  const key = (m: { symbol: string; adverse: string | null }) => `${m.symbol}|${m.adverse ?? ""}`;
  for (const m of await db
    .select({ id: newsMentions.newsId, symbol: newsMentions.symbol, adverse: newsMentions.adverse })
    .from(newsMentions)
    .innerJoin(newsItems, eq(newsItems.id, newsMentions.newsId))
    .where(gte(newsItems.publishedAt, since))) had.set(m.id, [...(had.get(m.id) ?? []), key(m)]);
  const changed = items.flatMap((n) => {
    const now = judge(n);
    const same = n.macro === now.macro && (had.get(n.id) ?? []).sort().join() === now.mentions.map(key).sort().join();
    return same ? [] : [{ id: n.id, ...now }];
  });
  for (let i = 0; i < changed.length; i += BATCH) {
    const batch = changed.slice(i, i + BATCH);
    await db.transaction(async (tx) => {
      await tx.delete(newsMentions).where(inArray(newsMentions.newsId, batch.map((c) => c.id)));
      for (const macro of [true, false]) {
        const ids = batch.filter((c) => c.macro === macro).map((c) => c.id);
        if (ids.length) await tx.update(newsItems).set({ macro }).where(inArray(newsItems.id, ids));
      }
      const mentions = batch.flatMap((c) => c.mentions.map((m) => ({ newsId: c.id, ...m })));
      for (let j = 0; j < mentions.length; j += BATCH) await tx.insert(newsMentions).values(mentions.slice(j, j + BATCH));
    });
  }
  return changed.length;
}

export interface CompanyNews {
  /** Headlines naming the company in the window. */
  headlines: number;
  /** The ones reporting a seriously adverse event, newest first. */
  adverse: Array<{ tag: string; domain: string; outlet: string; title: string; publishedAt: string }>;
}

/** Per company, the headlines since `since`: how many, and the seriously adverse ones. */
export async function readCompanyNews(db: Db, since: string): Promise<Map<string, CompanyNews>> {
  const out = new Map<string, CompanyNews>();
  const counts = await db
    .select({ symbol: newsMentions.symbol, n: sql<number>`count(*)::int` })
    .from(newsMentions)
    .innerJoin(newsItems, eq(newsItems.id, newsMentions.newsId))
    .where(gte(newsItems.publishedAt, since))
    .groupBy(newsMentions.symbol);
  for (const c of counts) out.set(c.symbol, { headlines: c.n, adverse: [] });
  const adverse = await db
    .select({ symbol: newsMentions.symbol, tag: newsMentions.adverse, domain: newsItems.domain, outlet: newsItems.outlet, title: newsItems.title, publishedAt: newsItems.publishedAt })
    .from(newsMentions)
    .innerJoin(newsItems, eq(newsItems.id, newsMentions.newsId))
    .where(and(gte(newsItems.publishedAt, since), sql`${newsMentions.adverse} is not null`))
    .orderBy(sql`${newsItems.publishedAt} desc`);
  for (const { symbol, tag, ...a } of adverse) out.get(symbol)?.adverse.push({ tag: tag!, ...a });
  return out;
}

/** Counts of macro readings by series, for reports. */
export async function readMacroPoints(db: Db, series: readonly string[], from: IsoDate): Promise<Array<{ series: string; date: IsoDate; value: number }>> {
  if (!series.length) return [];
  return db
    .select({ series: macroPoints.series, date: macroPoints.date, value: macroPoints.value })
    .from(macroPoints)
    .where(and(inArray(macroPoints.series, [...series]), gte(macroPoints.date, from)))
    .orderBy(macroPoints.series, macroPoints.date);
}
