/**
 * NSE's daily file of index closing values, `ind_close_all_DDMMYYYY.csv` on NSE's archive server: one row per
 * index (about 150) with open, high, low, close, volume, turnover, P/E, P/B and dividend yield for one session.
 * It extends index history before the bhavcopy MCP's two-year window (Phase 6b: longer backtests).
 *
 * Format (checked 2026-12-06 on the file for 17-04-2026): header "Index Name, Index Date, Open Index Value, High
 * Index Value, Low Index Value, Closing Index Value, Points Change, Change(%), Volume, Turnover (Rs. Cr.), P/E,
 * P/B, Div Yield"; dates DD-MM-YYYY; numbers may start with a dot (".65"); "-" where nothing is published (India
 * VIX has no volume or valuation; some indices have no open, high or low). "-" is read as null, never 0, and so is
 * a volume or turnover of 0. Index names are NSE's, as the bhavcopy MCP's historical names ("Nifty 50",
 * "NIFTY Midcap 100", "India VIX").
 *
 * There is no file for a day without a session: the server answers 404.
 */
import type { DataQualityIssue, IndexBar, IsoDate } from "@fd/core";
import { HttpStatusError, parseCsv, type FetchText } from "./classification.js";

export const INDEX_CLOSE_BASES: readonly string[] = ["https://nsearchives.nseindia.com/content/indices", "https://archives.nseindia.com/content/indices"];
export const INDEX_CLOSE_TOOL = "ind_close_all";

const HEADER = [
  "indexname", "indexdate", "openindexvalue", "highindexvalue", "lowindexvalue", "closingindexvalue", "pointschange", "change", "volume", "turnoverrscr",
  "pe", "pb", "divyield",
] as const;

/** Raised when a file is not the expected CSV (a changed format, or an error page in its place). */
export class IndexArchiveFormatError extends Error {
  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "IndexArchiveFormatError";
  }
}

export function indexCloseFileName(date: IsoDate): string {
  const [y, m, d] = date.split("-");
  return `ind_close_all_${d}${m}${y}.csv`;
}

export const indexCloseUrls = (date: IsoDate): string[] => INDEX_CLOSE_BASES.map((b) => `${b}/${indexCloseFileName(date)}`);

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** "17-04-2026" or "17-Apr-2026" → "2026-04-17"; anything else → null. */
export function parseArchiveDate(raw: string): IsoDate | null {
  const m = /^(\d{1,2})-(\d{2}|[A-Za-z]{3})-(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const month = /^\d+$/.test(m[2]!) ? m[2]! : MONTHS[m[2]!.toLowerCase()];
  if (!month) return null;
  const iso = `${m[3]}-${month}-${m[1]!.padStart(2, "0")}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== iso ? null : iso;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Index names compared without case or spacing ("NIFTY Midcap 100" = "Nifty Midcap 100"). */
export const indexNameKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export interface IndexCloseParseOptions {
  /** The session the file is for: rows dated otherwise are reported and skipped. */
  date: IsoDate;
  retrievedAt: string;
  ingestionRunId?: string | null;
  /** Maps an index name in the file to the name to store, or null to skip the row (default: keep every row). */
  wanted?: (name: string) => string | null;
}

/** Reads one file. Rows that cannot be read are reported as issues and skipped; a wrong header throws. */
export function parseIndexCloseFile(file: string, text: string, opts: IndexCloseParseOptions, issues: DataQualityIssue[] = []): IndexBar[] {
  const body = text.replace(/^\uFEFF/, "");
  if (/^\s*</.test(body)) throw new IndexArchiveFormatError(file, "an HTML page, not the CSV file");
  const rows = parseCsv(body).filter((r) => r.some((c) => c.trim() !== ""));
  if (!rows.length) throw new IndexArchiveFormatError(file, "empty file");
  const header = rows[0]!.map(norm);
  if (header.length < HEADER.length || HEADER.some((h, i) => header[i] !== h)) {
    throw new IndexArchiveFormatError(file, `unexpected header: ${rows[0]!.join(",").slice(0, 200)}`);
  }
  const out: IndexBar[] = [];
  const note = (key: string, code: string, message: string, severity: DataQualityIssue["severity"] = "WARNING") =>
    issues.push({ entity: "INDEX_BAR", key, date: opts.date, code, severity, message: `${file}: ${message}` });
  let monthFirst = 0;
  for (const cells of rows.slice(1)) {
    const name = (cells[0] ?? "").trim();
    if (!name) continue;
    const stored = opts.wanted ? opts.wanted(name) : name;
    if (!stored) continue;
    if (cells.length !== header.length) {
      // a stray comma shifts every value after it: never read such a row
      note(stored, "ARCHIVE_BAD_ROW", `${cells.length} columns, expected ${header.length}: skipped`);
      continue;
    }
    let date = parseArchiveDate(cells[1] ?? "");
    if (date !== opts.date && monthFirstDate(cells[1] ?? "") === opts.date) {
      // Some files write the date month first (04-06-2023 in the file of 6 April 2023). The file's name gives the
      // date, so a row that matches it read month first is that session's.
      date = opts.date;
      monthFirst++;
    }
    if (date !== opts.date) {
      note(stored, "ARCHIVE_DATE_MISMATCH", `row dated ${JSON.stringify(cells[1] ?? "")}, expected ${opts.date}: skipped`);
      continue;
    }
    const num = (i: number): number | null | undefined => {
      const raw = (cells[i] ?? "").trim();
      if (raw === "" || raw === "-") return null;
      const n = Number(raw.replace(/,/g, ""));
      return Number.isFinite(n) ? n : undefined;
    };
    const values = [2, 3, 4, 5, 8, 9, 10, 11, 12].map(num);
    const bad = values.findIndex((v) => v === undefined);
    if (bad >= 0) {
      note(stored, "ARCHIVE_BAD_NUMBER", `unreadable number in column ${[2, 3, 4, 5, 8, 9, 10, 11, 12][bad]! + 1}: skipped`);
      continue;
    }
    const [open, high, low, close, volume, turnoverCr, pe, pb, divYield] = values as Array<number | null>;
    if (close == null) {
      note(stored, "ARCHIVE_NO_CLOSE", "no closing value: skipped");
      continue;
    }
    out.push({
      indexName: stored, date, open: open ?? null, high: high ?? null, low: low ?? null, close,
      // a volume or turnover of 0 is a placeholder, as in the bhavcopy feed: not published
      volume: volume ? volume : null, turnoverCr: turnoverCr ? turnoverCr : null,
      pe: pe ?? null, pb: pb ?? null, divYield: divYield ?? null,
      provenance: { source: "NSE_PUBLIC_FILES", tool: INDEX_CLOSE_TOOL, retrievedAt: opts.retrievedAt, exchangeTimestamp: null, ingestionRunId: opts.ingestionRunId ?? null },
    });
  }
  if (monthFirst) note("ind_close_all", "ARCHIVE_DATE_ORDER", `${monthFirst} row(s) dated month first (MM-DD-YYYY); read as the file's date`, "INFO");
  return out;
}

/** A numeric date read month first (MM-DD-YYYY), or null. */
function monthFirstDate(raw: string): IsoDate | null {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(raw.trim());
  return m ? parseArchiveDate(`${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}-${m[3]}`) : null;
}

/**
 * Downloads the file for one session from the first address that has it. Returns null when none has it and at
 * least one answered 404 (no session that day, or not published yet: the job checks that against the stored stock
 * sessions); other failures are thrown, listing each address.
 */
export async function fetchIndexCloseFile(fetchText: FetchText, date: IsoDate): Promise<{ url: string; text: string } | null> {
  const failures: string[] = [];
  let missing = 0;
  const urls = indexCloseUrls(date);
  for (const url of urls) {
    try {
      return { url, text: await fetchText(url) };
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 404) missing++;
      else failures.push(`${url}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  if (missing > 0) return null;
  throw new Error(`${indexCloseFileName(date)}: ${failures.join("; ")}`);
}
