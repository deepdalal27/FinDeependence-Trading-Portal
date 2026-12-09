/**
 * Stock classification from files NSE publishes for download:
 *  - NSE Indices' constituent lists (niftyindices.com/IndexConstituent/*.csv, with NSE's archive server as a
 *    mirror): which index each stock is in, and its sector. The column is headed "Industry" but holds NSE's sector
 *    level (about 22 values such as "Financial Services" or "Capital Goods"), so it is stored as the sector.
 *  - NSE's list of listed equities (nsearchives.nseindia.com/content/equities/EQUITY_L.csv): name, ISIN, series,
 *    listing date and face value of every listed equity.
 * niftyindices.com sometimes refuses GitHub's runners (HTTP 403 on 2026-12-06 after serving them minutes earlier),
 * so every file has a mirror that is tried next, and the snapshot records which address served each file.
 *
 * Market-cap category comes from index membership, the exchange's own current grouping:
 *   Nifty 100 → LARGE, Nifty Midcap 150 → MID, Nifty Smallcap 250 → SMALL, Nifty Microcap 250 → MICRO.
 * These indices rank by free-float market cap with eligibility rules (listing age, liquidity), so they are close
 * to, not the same as, SEBI's full-market-cap categories (AMFI's list). A stock outside the Total Market index
 * (recent listing, low free float or liquidity, or smaller than the top 750) is UNKNOWN, never guessed.
 *
 * The files describe today only. The pipeline keeps a dated history from the first download on, so analysis of
 * an earlier date can use the classification that was current then (see the instrument_classifications table).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DataQualityIssue, IsoDate, MarketCapCategory, Provenance } from "@fd/core";
import { istDate } from "@fd/core";
import { z } from "zod";
import { withRetry } from "../mcp/limiter.js";

const INDICES_BASE = "https://www.niftyindices.com/IndexConstituent";
const NSE_ARCHIVE_INDICES = "https://nsearchives.nseindia.com/content/indices";

export type CapCategory = Exclude<MarketCapCategory, "UNKNOWN">;

export interface ConstituentListSource {
  key: string;
  index: string;
  /** Where NSE Indices publishes the list. */
  url: string;
  /** The same file elsewhere, tried in order when the first address fails. */
  mirrors: readonly string[];
  /** Nominal number of constituents (a different count is reported, not fatal). */
  size: number;
  cap?: CapCategory;
}

const list = (key: string, index: string, file: string, size: number, cap?: CapCategory): ConstituentListSource => ({
  key, index, url: `${INDICES_BASE}/${file}`, mirrors: [`${NSE_ARCHIVE_INDICES}/${file}`], size, ...(cap ? { cap } : {}),
});

export const CONSTITUENT_LISTS: readonly ConstituentListSource[] = [
  list("nifty50", "Nifty 50", "ind_nifty50list.csv", 50),
  list("nifty100", "Nifty 100", "ind_nifty100list.csv", 100, "LARGE"),
  list("midcap150", "Nifty Midcap 150", "ind_niftymidcap150list.csv", 150, "MID"),
  list("smallcap250", "Nifty Smallcap 250", "ind_niftysmallcap250list.csv", 250, "SMALL"),
  list("microcap250", "Nifty Microcap 250", "ind_niftymicrocap250_list.csv", 250, "MICRO"),
  list("totalmarket", "Nifty Total Market", "ind_niftytotalmarket_list.csv", 750),
];

export const EQUITY_LIST_URL = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv";
export const EQUITY_LIST_MIRRORS: readonly string[] = ["https://archives.nseindia.com/content/equities/EQUITY_L.csv"];

/** Raised when a file is not in the expected format: the job keeps the previous classification. */
export class ClassificationFormatError extends Error {
  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "ClassificationFormatError";
  }
}

/** Raised when no address of a file could be downloaded and read; lists what each one answered. */
export class ClassificationDownloadError extends Error {
  constructor(
    readonly file: string,
    readonly attempts: ReadonlyArray<{ url: string; error: string }>,
  ) {
    super(`${file}: no address served it (${attempts.map((a) => `${a.url}: ${a.error}`).join("; ")})`);
    this.name = "ClassificationDownloadError";
  }
}

// ---------- CSV ----------

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF, an optional byte-order mark. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

const SYMBOL = /^[A-Z0-9][A-Z0-9&_.-]*$/;
const ISIN = /^IN[A-Z0-9]{10}$/;

const issue = (key: string, code: string, severity: DataQualityIssue["severity"], message: string): DataQualityIssue => ({
  entity: "CLASSIFICATION", key, date: null, code, severity, message,
});

/** A row that could not be used, with its 1-based line number in the file. */
interface BadRow {
  line: number;
  detail: string;
}

/** Above this share of unusable rows the file's format has probably changed, and nothing from it is used. */
export const MAX_BAD_ROW_SHARE = 0.05;

/**
 * Rows as records keyed by the header. A changed header throws; a row with the wrong number of fields is
 * returned as null so the caller can report and skip it.
 */
function records(file: string, text: string, expectedHeader: readonly string[]): Array<{ line: number; record: Record<string, string> | null }> {
  const [header, ...rows] = parseCsv(text);
  const got = (header ?? []).map((h) => h.trim());
  if (got.length !== expectedHeader.length || got.some((h, i) => h !== expectedHeader[i])) {
    throw new ClassificationFormatError(file, `unexpected header "${got.join(",")}" (expected "${expectedHeader.join(",")}")`);
  }
  return rows.map((r, n) => ({ line: n + 2, record: r.length === got.length ? Object.fromEntries(got.map((h, i) => [h, r[i]!.trim()])) : null }));
}

/** Throws when too many rows were unusable (a format change); otherwise reports each one and lets the file through. */
function settleBadRows(file: string, bad: readonly BadRow[], total: number, issues: DataQualityIssue[]): void {
  if (bad.length === 0) return;
  if (bad.length > total * MAX_BAD_ROW_SHARE) {
    throw new ClassificationFormatError(file, `${bad.length} of ${total} rows unusable; first: row ${bad[0]!.line}: ${bad[0]!.detail}`);
  }
  for (const b of bad) issues.push(issue(`${file} row ${b.line}`, "ROW_SKIPPED", "WARNING", `${file} row ${b.line} skipped: ${b.detail}`));
}

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * An ISIN as published, or null when it is malformed. Invisible characters, spaces and lower case are repaired
 * (and reported as INFO); anything else is reported as a WARNING and the stock is kept without an ISIN.
 */
function readIsin(file: string, line: number, symbol: string, raw: string, issues: DataQualityIssue[]): string | null {
  if (ISIN.test(raw)) return raw;
  const repaired = raw.replace(ZERO_WIDTH, "").replace(/\s+/g, "").toUpperCase();
  if (ISIN.test(repaired)) {
    issues.push(issue(symbol, "ISIN_REPAIRED", "INFO", `${file} row ${line}: ISIN ${JSON.stringify(raw)} read as ${repaired}`));
    return repaired;
  }
  issues.push(issue(symbol, "INVALID_ISIN", "WARNING", `${file} row ${line}: ISIN ${JSON.stringify(raw)} is not a valid ISIN; kept the stock without one`));
  return null;
}

// ---------- files ----------

export const CONSTITUENT_HEADER = ["Company Name", "Industry", "Symbol", "Series", "ISIN Code"] as const;

const ConstituentRow = z.object({
  "Company Name": z.string().min(1),
  Industry: z.string().min(1),
  Symbol: z.string().regex(SYMBOL),
  Series: z.string().min(1),
  "ISIN Code": z.string(),
});

export interface Constituent {
  name: string;
  /** NSE's sector level (the file's "Industry" column). */
  sector: string;
  symbol: string;
  series: string;
  /** Null when the published ISIN is malformed (reported as INVALID_ISIN). */
  isin: string | null;
}

/**
 * Reads one constituent list. Unusable rows (wrong field count, bad symbol, no name or sector) are skipped and a
 * malformed ISIN is dropped, each reported in `issues`; a changed header or more than MAX_BAD_ROW_SHARE of
 * unusable rows throws ClassificationFormatError.
 */
export function parseConstituentList(file: string, text: string, issues: DataQualityIssue[] = []): Constituent[] {
  const rows = records(file, text, CONSTITUENT_HEADER);
  const out: Constituent[] = [];
  const bad: BadRow[] = [];
  const found: DataQualityIssue[] = [];
  for (const { line, record } of rows) {
    if (!record) {
      bad.push({ line, detail: `wrong number of fields (expected ${CONSTITUENT_HEADER.length})` });
      continue;
    }
    const p = ConstituentRow.safeParse(record);
    if (!p.success) {
      bad.push({ line, detail: p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") });
      continue;
    }
    const v = p.data;
    out.push({ name: v["Company Name"], sector: v.Industry, symbol: v.Symbol, series: v.Series, isin: readIsin(file, line, v.Symbol, v["ISIN Code"], found) });
  }
  settleBadRows(file, bad, rows.length, issues);
  issues.push(...found);
  return out;
}

export const EQUITY_LIST_HEADER = ["SYMBOL", "NAME OF COMPANY", "SERIES", "DATE OF LISTING", "PAID UP VALUE", "MARKET LOT", "ISIN NUMBER", "FACE VALUE"] as const;

const MONTHS: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };

/** "06-OCT-2008" → "2008-10-06"; null when the text is not such a date. */
export function parseNseListingDate(text: string): IsoDate | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(text.trim());
  const mo = m ? MONTHS[m[2]!.toUpperCase()] : undefined;
  if (!m || !mo) return null;
  const iso = `${m[3]}-${mo}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

const positiveNumber = (s: string): number | null => {
  const n = Number(s);
  return s !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

export interface ListedEquity {
  symbol: string;
  name: string;
  series: string;
  listingDate: IsoDate | null;
  faceValue: number | null;
  isin: string | null;
}

/** Reads NSE's equity list; unusable rows are skipped and reported as for the constituent lists. */
export function parseEquityList(text: string, issues: DataQualityIssue[] = []): ListedEquity[] {
  const file = "EQUITY_L.csv";
  const rows = records(file, text, EQUITY_LIST_HEADER);
  const out: ListedEquity[] = [];
  const bad: BadRow[] = [];
  for (const { line, record: r } of rows) {
    if (!r) {
      bad.push({ line, detail: `wrong number of fields (expected ${EQUITY_LIST_HEADER.length})` });
      continue;
    }
    const symbol = r.SYMBOL!;
    if (!SYMBOL.test(symbol)) {
      bad.push({ line, detail: `unexpected symbol ${JSON.stringify(symbol)}` });
      continue;
    }
    const isin = r["ISIN NUMBER"]!;
    out.push({
      symbol,
      name: r["NAME OF COMPANY"]!,
      series: r.SERIES!,
      listingDate: parseNseListingDate(r["DATE OF LISTING"]!),
      faceValue: positiveNumber(r["FACE VALUE"]!),
      isin: ISIN.test(isin) ? isin : null,
    });
  }
  settleBadRows(file, bad, rows.length, issues);
  return out;
}

// ---------- classification ----------

export interface StockClassification {
  symbol: string;
  name: string | null;
  isin: string | null;
  /** Series in NSE's equity list (EQ; BE and BZ trade for trade). Null for a constituent missing from that list. */
  series: string | null;
  listingDate: IsoDate | null;
  faceValue: number | null;
  /** NSE sector from the constituent lists; null outside the Total Market index. */
  sector: string | null;
  marketCapCategory: MarketCapCategory;
  /** Index memberships, in the order of CONSTITUENT_LISTS, plus the derived Nifty Next 50 and Nifty 500. */
  indices: string[];
}

export interface ClassificationSnapshot {
  asOf: IsoDate;
  stocks: StockClassification[];
  /** Constituents per list, as downloaded. */
  listSizes: Record<string, number>;
  /** The address that served each file (a mirror when the first address failed). */
  sources: Record<string, string>;
  issues: DataQualityIssue[];
  provenance: Provenance;
}

/**
 * Combines the downloaded files into one classification per stock. Checks the lists against each other
 * (each stock in at most one size list, size lists inside the Total Market, one sector per stock) and reports
 * what does not fit instead of guessing.
 */
export function buildClassification(
  lists: ReadonlyMap<string, readonly Constituent[]>,
  equities: readonly ListedEquity[],
  provenance: Provenance,
  parseIssues: readonly DataQualityIssue[] = [],
  sources: Record<string, string> = {},
): ClassificationSnapshot {
  const asOf = istDate(new Date(provenance.retrievedAt));
  const issues: DataQualityIssue[] = [...parseIssues];
  const listSizes: Record<string, number> = {};
  const member = new Map<string, Set<string>>(); // symbol → index names
  const cap = new Map<string, CapCategory>();
  const capConflict = new Set<string>();
  const sector = new Map<string, string>();
  const fromLists = new Map<string, Constituent>();

  for (const src of CONSTITUENT_LISTS) {
    const rows = lists.get(src.key);
    if (!rows) throw new Error(`constituent list ${src.key} missing`);
    listSizes[src.index] = rows.length;
    if (rows.length !== src.size) {
      issues.push(issue(src.key, "LIST_SIZE_UNEXPECTED", "WARNING", `${src.index} lists ${rows.length} stocks; nominally ${src.size}`));
    }
    for (const c of rows) {
      if (!member.has(c.symbol)) member.set(c.symbol, new Set());
      member.get(c.symbol)!.add(src.index);
      if (!fromLists.has(c.symbol)) fromLists.set(c.symbol, c);
      const had = sector.get(c.symbol);
      if (had && had !== c.sector) issues.push(issue(c.symbol, "SECTOR_CONFLICT", "WARNING", `${c.symbol} is "${had}" in one list and "${c.sector}" in ${src.index}; kept "${had}"`));
      else sector.set(c.symbol, c.sector);
      if (src.cap) {
        const prev = cap.get(c.symbol);
        if (prev && prev !== src.cap) {
          issues.push(issue(c.symbol, "OVERLAPPING_SIZE_LISTS", "ERROR", `${c.symbol} is in two size lists (${prev}, ${src.cap}); category left UNKNOWN`));
          capConflict.add(c.symbol);
        } else cap.set(c.symbol, src.cap);
      }
    }
  }

  const category = (symbol: string): MarketCapCategory => (capConflict.has(symbol) ? "UNKNOWN" : (cap.get(symbol) ?? "UNKNOWN"));
  const total = new Set(lists.get("totalmarket")!.map((c) => c.symbol));
  const nifty50 = new Set(lists.get("nifty50")!.map((c) => c.symbol));
  for (const [symbol, c] of cap) {
    if (!total.has(symbol)) issues.push(issue(symbol, "NOT_IN_TOTAL_MARKET", "WARNING", `${symbol} is in a size list (${c}) but not in the Nifty Total Market list`));
  }
  for (const symbol of nifty50) {
    if (cap.get(symbol) !== "LARGE") issues.push(issue(symbol, "NIFTY50_NOT_IN_NIFTY100", "WARNING", `${symbol} is in the Nifty 50 list but not in the Nifty 100 list`));
  }

  /** Memberships: the size lists, Nifty Next 50 (Nifty 100 less Nifty 50), Nifty 500 (the large, mid and small lists), Total Market. */
  const indicesOf = (symbol: string): string[] => {
    const m = member.get(symbol);
    if (!m) return [];
    const out: string[] = [];
    for (const src of CONSTITUENT_LISTS) {
      if (src.key === "totalmarket" || !m.has(src.index)) continue;
      out.push(src.index);
      if (src.key === "nifty100" && !nifty50.has(symbol)) out.push("Nifty Next 50");
    }
    const c = category(symbol);
    if (c === "LARGE" || c === "MID" || c === "SMALL") out.push("Nifty 500");
    if (m.has("Nifty Total Market")) out.push("Nifty Total Market");
    return out;
  };

  const stocks = new Map<string, StockClassification>();
  const seenEquity = new Set<string>();
  for (const e of equities) {
    if (seenEquity.has(e.symbol)) {
      issues.push(issue(e.symbol, "DUPLICATE_SYMBOL", "WARNING", `${e.symbol} appears more than once in NSE's equity list; kept the first row`));
      continue;
    }
    seenEquity.add(e.symbol);
    const c = fromLists.get(e.symbol);
    if (c?.isin && e.isin && c.isin !== e.isin) issues.push(issue(e.symbol, "ISIN_CONFLICT", "WARNING", `${e.symbol}: ISIN ${e.isin} in the equity list, ${c.isin} in the index lists`));
    stocks.set(e.symbol, {
      symbol: e.symbol, name: e.name, isin: e.isin ?? c?.isin ?? null, series: e.series, listingDate: e.listingDate, faceValue: e.faceValue,
      sector: sector.get(e.symbol) ?? null, marketCapCategory: category(e.symbol), indices: indicesOf(e.symbol),
    });
  }
  for (const [symbol, c] of fromLists) {
    if (stocks.has(symbol)) continue;
    issues.push(issue(symbol, "NOT_IN_EQUITY_LIST", "INFO", `${symbol} is an index constituent but not in NSE's equity list (renamed or newly listed between the two files)`));
    stocks.set(symbol, {
      symbol, name: c.name, isin: c.isin, series: null, listingDate: null, faceValue: null,
      sector: sector.get(symbol) ?? null, marketCapCategory: category(symbol), indices: indicesOf(symbol),
    });
  }
  return { asOf, stocks: [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)), listSizes, sources, issues, provenance };
}

// ---------- download ----------

export type FetchText = (url: string) => Promise<string>;

/** Plainly named, never posing as a browser. Unused since 9 December 2026 (NSE website terms). */
const CLIENT_UA = "FinDeependence-portal/1.0";

export class HttpStatusError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`HTTP ${status} from ${url}`);
    this.name = "HttpStatusError";
  }
}

async function fetchWithNode(url: string, timeoutMs: number): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": CLIENT_UA, Accept: "text/csv,text/plain,*/*" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new HttpStatusError(url, res.status);
  return res.text();
}

const execFileAsync = promisify(execFile);

/**
 * Same request through curl. Some exchange sites refuse Node's HTTP client but serve curl (seen with NSE). The
 * status is read from curl's report, so a 404 is an HttpStatusError here too.
 */
async function fetchWithCurl(url: string, timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(
    "curl",
    ["-sS", "-L", "--compressed", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", CLIENT_UA, "-w", "\n%{http_code}", url],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const cut = stdout.lastIndexOf("\n");
  const status = Number(stdout.slice(cut + 1).trim());
  if (!(status >= 200 && status < 300)) throw new HttpStatusError(url, status || 0);
  return stdout.slice(0, cut);
}

/**
 * Downloads a public file: Node's fetch first, curl if the site refuses it (and curl from then on, so a refusing
 * site is not asked twice for every file); transient failures are retried, a 404 is not.
 */
export function createPublicFileFetcher(opts: { timeoutMs?: number; retries?: number } = {}): FetchText {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let curlOnly = false;
  return (url) =>
    withRetry(
      async () => {
        if (curlOnly) return fetchWithCurl(url, timeoutMs);
        try {
          return await fetchWithNode(url, timeoutMs);
        } catch (err) {
          if (err instanceof HttpStatusError && err.status !== 403 && err.status !== 401) throw err;
          const text = await fetchWithCurl(url, timeoutMs);
          if (err instanceof HttpStatusError) curlOnly = true;
          return text;
        }
      },
      { retries: opts.retries ?? 3, baseDelayMs: 1000, maxDelayMs: 8000, isRetryable: (e) => !(e instanceof HttpStatusError && e.status === 404) },
    );
}

/** Downloads a file's bytes (zipped archives). */
export type FetchBytes = (url: string) => Promise<Uint8Array>;

async function fetchBytesWithNode(url: string, timeoutMs: number): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { "User-Agent": CLIENT_UA, Accept: "application/zip,application/octet-stream,*/*" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new HttpStatusError(url, res.status);
  return new Uint8Array(await res.arrayBuffer());
}

/** Same request through curl, into a temporary file (the status comes from curl's report). */
async function fetchBytesWithCurl(url: string, timeoutMs: number): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "fd-fetch-"));
  const file = join(dir, "body");
  try {
    const { stdout } = await execFileAsync("curl", ["-sS", "-L", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", CLIENT_UA, "-o", file, "-w", "%{http_code}", url]);
    const status = Number(stdout.trim());
    if (!(status >= 200 && status < 300)) throw new HttpStatusError(url, status || 0);
    return new Uint8Array(await readFile(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** As createPublicFileFetcher, for binary files. */
export function createPublicBinaryFetcher(opts: { timeoutMs?: number; retries?: number } = {}): FetchBytes {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let curlOnly = false;
  return (url) =>
    withRetry(
      async () => {
        if (curlOnly) return fetchBytesWithCurl(url, timeoutMs);
        try {
          return await fetchBytesWithNode(url, timeoutMs);
        } catch (err) {
          if (err instanceof HttpStatusError && err.status !== 403 && err.status !== 401) throw err;
          const bytes = await fetchBytesWithCurl(url, timeoutMs);
          if (err instanceof HttpStatusError) curlOnly = true;
          return bytes;
        }
      },
      { retries: opts.retries ?? 3, baseDelayMs: 1000, maxDelayMs: 8000, isRetryable: (e) => !(e instanceof HttpStatusError && e.status === 404) },
    );
}

/**
 * Downloads and reads one file from the first address that works. When every address fails, a format error is
 * rethrown as is if that is all they gave (the file changed), otherwise the failures are listed together.
 */
async function firstWorking<T>(fetchText: FetchText, urls: readonly string[], read: (file: string, text: string) => T): Promise<{ value: T; url: string }> {
  const attempts: Array<{ url: string; error: unknown }> = [];
  for (const url of urls) {
    try {
      return { value: read(url.split("/").pop()!, await fetchText(url)), url };
    } catch (error) {
      attempts.push({ url, error });
    }
  }
  if (attempts.every((a) => a.error instanceof ClassificationFormatError)) throw attempts[0]!.error;
  const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n").find((l) => l.trim()) ?? "failed";
  throw new ClassificationDownloadError(urls[0]!.split("/").pop()!, attempts.map((a) => ({ url: a.url, error: firstLine(a.error) })));
}

/** Downloads every list and the equity file (each from its first working address), then builds the classification. */
export async function fetchClassification(fetchText: FetchText, ctx: { now?: () => Date; ingestionRunId?: string | null } = {}): Promise<ClassificationSnapshot> {
  const lists = new Map<string, Constituent[]>();
  const parseIssues: DataQualityIssue[] = [];
  const sources: Record<string, string> = {};
  for (const src of CONSTITUENT_LISTS) {
    const got = await firstWorking(fetchText, [src.url, ...src.mirrors], (file, text) => {
      const found: DataQualityIssue[] = [];
      return { rows: parseConstituentList(file, text, found), found };
    });
    lists.set(src.key, got.value.rows);
    parseIssues.push(...got.value.found);
    sources[src.index] = got.url;
  }
  const eq = await firstWorking(fetchText, [EQUITY_LIST_URL, ...EQUITY_LIST_MIRRORS], (_file, text) => {
    const found: DataQualityIssue[] = [];
    return { rows: parseEquityList(text, found), found };
  });
  parseIssues.push(...eq.value.found);
  sources["Equity list"] = eq.url;
  const hosts = [...new Set(Object.values(sources).map((u) => new URL(u).host))].sort();
  const provenance: Provenance = {
    source: "NSE_PUBLIC_FILES",
    tool: `index constituent lists and EQUITY_L.csv from ${hosts.join(", ")}`,
    retrievedAt: (ctx.now?.() ?? new Date()).toISOString(),
    exchangeTimestamp: null,
    ingestionRunId: ctx.ingestionRunId ?? null,
  };
  return buildClassification(lists, eq.value.rows, provenance, parseIssues, sources);
}
