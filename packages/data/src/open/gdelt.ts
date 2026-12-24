/**
 * News headlines from the GDELT Project's Article List (data.gdeltproject.org/gdeltv3/gal): the title, link, outlet
 * and time of news articles worldwide, in one file per minute, most of them in the first minutes of each quarter
 * hour. GDELT's terms allow unlimited use for any purpose with a citation and a link to it. Its search API limits
 * requests per address and refuses GitHub's shared ones, so the files are read instead, as GDELT asks heavy users to.
 *
 * Only the title, link, outlet and time are kept: no description, picture or article text.
 */
import { gunzipSync } from "node:zlib";
import type { FetchOpenFile } from "./macro.js";
import { OpenDataError } from "./macro.js";

/** Indian news outlets whose headlines are read, by domain (their subdomains count too). */
export const NEWS_OUTLETS: Readonly<Record<string, string>> = {
  "economictimes.indiatimes.com": "The Economic Times",
  "livemint.com": "Mint",
  "moneycontrol.com": "Moneycontrol",
  "business-standard.com": "Business Standard",
  "thehindubusinessline.com": "BusinessLine",
  "financialexpress.com": "The Financial Express",
  "businesstoday.in": "Business Today",
  "ndtvprofit.com": "NDTV Profit",
  "cnbctv18.com": "CNBC-TV18",
  "zeebiz.com": "Zee Business",
  "outlookbusiness.com": "Outlook Business",
  "fortuneindia.com": "Fortune India",
  "goodreturns.in": "Goodreturns",
  "equitybulls.com": "Equity Bulls",
  "thehindu.com": "The Hindu",
  "indianexpress.com": "The Indian Express",
  "hindustantimes.com": "Hindustan Times",
  "timesofindia.indiatimes.com": "The Times of India",
  "ndtv.com": "NDTV",
  "indiatoday.in": "India Today",
  "news18.com": "News18",
  "firstpost.com": "Firstpost",
  "freepressjournal.in": "The Free Press Journal",
  "theprint.in": "ThePrint",
  "aninews.in": "ANI",
  "devdiscourse.com": "Devdiscourse",
  "telegraphindia.com": "The Telegraph",
  "deccanherald.com": "Deccan Herald",
  "newindianexpress.com": "The New Indian Express",
  "tribuneindia.com": "The Tribune",
  "reuters.com": "Reuters",
};

export interface NewsArticle {
  url: string;
  domain: string;
  outlet: string;
  title: string;
  /** GDELT's time for the article: its own publication time when stated, otherwise when GDELT first saw it (UTC). */
  publishedAt: string;
}

export const galUrl = (minute: Date) => `https://data.gdeltproject.org/gdeltv3/gal/${minute.toISOString().slice(0, 16).replace(/[-:T]/g, "")}00.gal.json.gz`;

/** The outlet a host belongs to, or null when it is not on the list. */
export function outletOf(host: string): { domain: string; outlet: string } | null {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const domain = parts.slice(i).join(".");
    if (Object.hasOwn(NEWS_OUTLETS, domain)) return { domain, outlet: NEWS_OUTLETS[domain]! };
  }
  return null;
}

/** An article's address without tracking parameters and fragments, or null when it is not an https page of its outlet. */
export function cleanUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.port) return null;
    u.protocol = "https:";
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|from$|source$)/i.test(k)) u.searchParams.delete(k);
    return u.href.length <= 600 ? u.href : null;
  } catch {
    return null;
  }
}

/** A title as plain text on one line, without the outlet's name at the end; null when nothing usable is left. */
export function cleanTitle(raw: string, outlet: string): string | null {
  let t = raw
    .replace(/&amp;/g, "&").replace(/&(?:#39|#x27|apos);/gi, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")
    .replace(/<[^>]*>/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tail = /^(.{20,}?)\s+[|–—-]\s+([^|–—]{2,40})$/.exec(t);
  if (tail && (tail[2]!.toLowerCase().includes(outlet.toLowerCase().replace(/^the /, "")) || /news|today|times|express|market|stock/i.test(tail[2]!) && tail[2]!.split(" ").length <= 3 && t.includes("|"))) t = tail[1]!;
  return t.length >= 15 ? t.slice(0, 300) : null;
}

/** The English articles of one file that come from the listed outlets. A line that cannot be read is skipped and counted. */
export function parseArticleList(gz: Uint8Array): { articles: NewsArticle[]; read: number; unreadable: number } {
  let body: string;
  try {
    body = gunzipSync(gz).toString("utf8");
  } catch (e) {
    throw new OpenDataError(`GDELT: not a readable gzip file (${(e as Error).message})`);
  }
  const articles: NewsArticle[] = [];
  let read = 0;
  let unreadable = 0;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    read++;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      unreadable++;
      continue;
    }
    if (r.lang !== "en" || typeof r.url !== "string" || typeof r.title !== "string" || typeof r.date !== "string") continue;
    const url = cleanUrl(r.url);
    const at = Date.parse(r.date);
    if (!url || !Number.isFinite(at)) continue;
    const from = outletOf(new URL(url).hostname);
    const title = from && cleanTitle(r.title, from.outlet);
    if (from && title) articles.push({ url, ...from, title, publishedAt: new Date(at).toISOString() });
  }
  return { articles, read, unreadable };
}

export interface GalRead {
  articles: NewsArticle[];
  /** Files found, of the minutes asked: most minutes have none. */
  files: number;
  read: number;
  unreadable: number;
  /** Files that exist but could not be read (network or format). */
  failed: number;
}

/** Reads every file from `from` up to (not including) `to`, a few at a time. A minute without a file is normal (HTTP 404). */
export async function readArticleLists(from: Date, to: Date, get: FetchOpenFile, opts: { concurrency?: number; stop?: () => boolean } = {}): Promise<GalRead & { through: Date }> {
  const minutes: Date[] = [];
  for (let t = Math.floor(from.getTime() / 60_000) * 60_000; t < to.getTime(); t += 60_000) minutes.push(new Date(t));
  const out = { articles: [] as NewsArticle[], files: 0, read: 0, unreadable: 0, failed: 0 };
  const seen = new Set<string>();
  const size = opts.concurrency ?? 6;
  let through = from;
  for (let i = 0; i < minutes.length; i += size) {
    if (opts.stop?.()) break;
    const batch = minutes.slice(i, i + size);
    const got = await Promise.all(batch.map(async (m) => {
      try {
        return parseArticleList(await get(galUrl(m)));
      } catch (e) {
        if (e instanceof OpenDataError && e.status === 404) return null;
        return "failed" as const;
      }
    }));
    for (const g of got) {
      if (g === null) continue;
      if (g === "failed") {
        out.failed++;
        continue;
      }
      out.files++;
      out.read += g.read;
      out.unreadable += g.unreadable;
      for (const a of g.articles) {
        if (seen.has(a.url)) continue;
        seen.add(a.url);
        out.articles.push(a);
      }
    }
    through = new Date(batch.at(-1)!.getTime() + 60_000);
  }
  return { ...out, through };
}
