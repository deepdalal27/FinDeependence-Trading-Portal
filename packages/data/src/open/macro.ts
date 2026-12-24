/**
 * Macro readings from official open data, read without a key (checked 24 December 2026):
 *
 * - European Central Bank, data-api.ecb.europa.eu: euro reference rates (about 14:15 CET on working days). Free reuse
 *   with the source quoted and the figures unmodified (ECB "usage policy"). It publishes rupees and dollars per euro;
 *   rupees per dollar is their ratio, a calculation of ours and labelled as one.
 * - US Treasury, home.treasury.gov: daily par yield curve (public domain).
 * - Brent crude: the US Energy Information Administration's daily Europe Brent spot price (public domain), in the
 *   `datasets/oil-prices` repository's CSV (PDDL), because EIA's own API needs a key.
 * - Bank for International Settlements, data.bis.org bulk downloads: India's policy (repo) rate as reported by the
 *   RBI, and consumer-price inflation. Free use with the BIS cited. They lag by weeks, so every reading keeps its date.
 *
 * Each parser takes the source's text and returns dated numbers only: a missing or "NaN" value is skipped, never zero.
 */
import { createInflateRaw } from "node:zlib";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { IsoDate } from "@fd/core";
import { ZipFormatError } from "../zip.js";

export const MACRO_SERIES = {
  USDINR: { source: "ECB", tool: "EXR.D.INR+USD.EUR.SP00.A" },
  US_10Y: { source: "US_TREASURY", tool: "daily_treasury_yield_curve/BC_10YEAR" },
  US_2Y: { source: "US_TREASURY", tool: "daily_treasury_yield_curve/BC_2YEAR" },
  BRENT_USD: { source: "EIA", tool: "datasets/oil-prices/brent-daily.csv" },
  INDIA_REPO_RATE: { source: "BIS", tool: "WS_CBPOL/D.IN" },
  INDIA_CPI_YOY: { source: "BIS", tool: "WS_LONG_CPI/M.IN.771" },
} as const;
export type MacroSeriesId = keyof typeof MACRO_SERIES;

export interface MacroPoint {
  series: MacroSeriesId;
  /** The day the reading is for; a monthly reading carries the month's last day. */
  date: IsoDate;
  value: number;
}

export type FetchOpenFile = (url: string) => Promise<Uint8Array>;

const UA = "FinDeependence-portal/1.0";

export class OpenDataError extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
    this.name = "OpenDataError";
  }
}

/** GET a public file; one retry after a network error or an HTTP 5xx. */
export function createOpenFileFetcher(opts: { fetchFn?: typeof fetch; timeoutMs?: number; retryDelayMs?: number } = {}): FetchOpenFile {
  const fetchFn = opts.fetchFn ?? fetch;
  const once = async (url: string): Promise<Uint8Array> => {
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) });
    } catch (e) {
      throw new OpenDataError(`request failed (${(e as Error).name})`);
    }
    if (!res.ok) throw new OpenDataError(`HTTP ${res.status}`, res.status);
    return new Uint8Array(await res.arrayBuffer());
  };
  return async (url) => {
    try {
      return await once(url);
    } catch (e) {
      if (!(e instanceof OpenDataError) || (e.status != null && e.status < 500)) throw e;
      await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 3000));
      return once(url);
    }
  };
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A number as the sources write it; null for "", "NaN", "." and anything else that is not a finite number. */
function num(s: string | undefined): number | null {
  const t = (s ?? "").trim();
  if (!/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** One CSV line into cells, with quoted cells and doubled quotes. */
export function csvCells(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cell);
      cell = "";
    } else cell += ch;
  }
  out.push(cell);
  return out;
}

const column = (header: string[], name: string, source: string) => {
  const i = header.findIndex((h) => h === name || h.startsWith(`${name}:`));
  if (i < 0) throw new OpenDataError(`${source}: no ${name} column`);
  return i;
};

// ---------------------------------------------------------------- ECB: rupees per dollar

export const ecbUrl = (from: IsoDate) => `https://data-api.ecb.europa.eu/service/data/EXR/D.INR+USD.EUR.SP00.A?startPeriod=${from}&format=csvdata`;

/** Rupees per dollar = (rupees per euro) / (dollars per euro), on days the ECB publishes both. */
export function parseEcbUsdInr(csv: string): MacroPoint[] {
  const lines = csv.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const header = csvCells(lines[0]!);
  const [cur, day, val] = [column(header, "CURRENCY", "ECB"), column(header, "TIME_PERIOD", "ECB"), column(header, "OBS_VALUE", "ECB")];
  const inr = new Map<string, number>();
  const usd = new Map<string, number>();
  for (const l of lines.slice(1)) {
    const c = csvCells(l);
    const v = num(c[val]);
    if (v == null || v <= 0 || !DAY.test(c[day] ?? "")) continue;
    if (c[cur] === "INR") inr.set(c[day]!, v);
    else if (c[cur] === "USD") usd.set(c[day]!, v);
  }
  return [...inr].filter(([d]) => usd.has(d)).map(([d, v]) => ({ series: "USDINR" as const, date: d as IsoDate, value: v / usd.get(d)! })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ---------------------------------------------------------------- US Treasury: 2- and 10-year yields

export const treasuryUrl = (year: number) =>
  `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${year}`;

export function parseTreasuryYields(xml: string): MacroPoint[] {
  const out: MacroPoint[] = [];
  for (const m of xml.matchAll(/<m:properties>([\s\S]*?)<\/m:properties>/g)) {
    const day = /<d:NEW_DATE[^>]*>(\d{4}-\d{2}-\d{2})T/.exec(m[1]!)?.[1];
    if (!day) continue;
    for (const [tag, series] of [["BC_2YEAR", "US_2Y"], ["BC_10YEAR", "US_10Y"]] as const) {
      const v = num(new RegExp(`<d:${tag}[^>]*>([^<]*)</d:${tag}>`).exec(m[1]!)?.[1]);
      if (v != null) out.push({ series, date: day as IsoDate, value: v });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Brent crude

export const BRENT_URL = "https://raw.githubusercontent.com/datasets/oil-prices/main/data/brent-daily.csv";

export function parseBrent(csv: string, from: IsoDate): MacroPoint[] {
  return csv.split(/\r?\n/).flatMap((l) => {
    const [day, v] = l.split(",");
    const value = num(v);
    return DAY.test(day ?? "") && day! >= from && value != null && value > 0 ? [{ series: "BRENT_USD" as const, date: day as IsoDate, value }] : [];
  });
}

// ---------------------------------------------------------------- BIS: India's repo rate and inflation

export const BIS_POLICY_URL = "https://data.bis.org/static/bulk/WS_CBPOL_csv_flat.zip";
export const BIS_CPI_URL = "https://data.bis.org/static/bulk/WS_LONG_CPI_csv_flat.zip";

/**
 * The lines of a ZIP archive's only file, unpacked as a stream: the BIS policy-rate file is 4 MB zipped and nearly
 * 500 MB unpacked, too much to hold at once.
 */
export async function* zippedLines(bytes: Uint8Array): AsyncGenerator<string> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) throw new ZipFormatError("no file at the start of the archive");
  if (buf.readUInt16LE(8) !== 8) throw new ZipFormatError("only deflated files are read as a stream");
  const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
  const inflate = createInflateRaw();
  // The bytes after the file (the archive's directory) are ignored by the inflater once the file ends.
  const source = Readable.from([buf.subarray(start)]);
  source.pipe(inflate);
  yield* createInterface({ input: inflate, crlfDelay: Infinity });
}

const lastDayOfMonth = (ym: string): IsoDate => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) as IsoDate;
};

/** The daily policy rate the RBI reports for India. Days the file marks as missing (weekends) are left out. */
export async function parseBisRepoRate(lines: AsyncIterable<string>, from: IsoDate): Promise<MacroPoint[]> {
  return parseBis(lines, "INDIA_REPO_RATE", (get) => get("FREQ").startsWith("D:") && DAY.test(get("TIME_PERIOD")) && get("TIME_PERIOD") >= from, (d) => d as IsoDate);
}

/** Consumer-price inflation for India: the change on the same month a year before, in percent. */
export async function parseBisCpi(lines: AsyncIterable<string>, from: IsoDate): Promise<MacroPoint[]> {
  return parseBis(
    lines, "INDIA_CPI_YOY",
    (get) => get("FREQ").startsWith("M:") && get("UNIT_MEASURE").startsWith("771:") && /^\d{4}-\d{2}$/.test(get("TIME_PERIOD")) && get("TIME_PERIOD") >= from.slice(0, 7),
    lastDayOfMonth,
  );
}

async function parseBis(lines: AsyncIterable<string>, series: MacroSeriesId, keep: (get: (col: string) => string) => boolean, dateOf: (period: string) => IsoDate): Promise<MacroPoint[]> {
  const out: MacroPoint[] = [];
  let cols: Map<string, number> | null = null;
  for await (const line of lines) {
    if (!cols) {
      const header = csvCells(line);
      cols = new Map(["FREQ", "REF_AREA", "UNIT_MEASURE", "TIME_PERIOD", "OBS_VALUE"].map((c) => [c, column(header, c, "BIS")]));
      continue;
    }
    if (!line.includes("IN: India")) continue;
    const cells = csvCells(line);
    const get = (c: string) => cells[cols!.get(c)!] ?? "";
    if (!get("REF_AREA").startsWith("IN:") || !keep(get)) continue;
    const value = num(get("OBS_VALUE"));
    if (value != null) out.push({ series, date: dateOf(get("TIME_PERIOD")), value });
  }
  if (!cols) throw new OpenDataError("BIS: the file is empty");
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ---------------------------------------------------------------- readers

/** The readings of one source since `from`. A source that answers with nothing usable is an error, never an empty success. */
export async function fetchMacro(source: "ECB" | "US_TREASURY" | "EIA" | "BIS", from: IsoDate, today: IsoDate, get: FetchOpenFile): Promise<MacroPoint[]> {
  const points = await (async () => {
    switch (source) {
      case "ECB":
        return parseEcbUsdInr(text(await get(ecbUrl(from))));
      case "EIA":
        return parseBrent(text(await get(BRENT_URL)), from);
      case "US_TREASURY": {
        const out: MacroPoint[] = [];
        for (let y = Number(from.slice(0, 4)); y <= Number(today.slice(0, 4)); y++) out.push(...parseTreasuryYields(text(await get(treasuryUrl(y)))));
        return out.filter((p) => p.date >= from);
      }
      case "BIS":
        return [...(await parseBisRepoRate(zippedLines(await get(BIS_POLICY_URL)), from)), ...(await parseBisCpi(zippedLines(await get(BIS_CPI_URL)), from))];
    }
  })();
  return points.filter((p) => p.date <= today);
}
