/**
 * NSE's company-filing listings (www.nseindia.com/api) and the XBRL files they point to (nsearchives.nseindia.in).
 * Public disclosures by listed companies; no sign-in.
 *
 * Found from GitHub's runners (December 2026): the site's home page refuses scripts (HTTP 403), but the
 * corporate-filings page answers curl and Python and sets the cookies the JSON APIs need; Node's own HTTP client
 * gets no answer at all (the request stalls until it times out), so requests go through curl. The APIs answer in
 * about half a second; calls are spaced out here (one at a time, a few a second) to stay a polite, low-volume client.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { istDate, parseNseTimestamp, type IsoDate } from "@fd/core";
import { RateLimiter, withRetry } from "../../mcp/limiter.js";

/**
 * The client names itself plainly. It once sent a browser's User-Agent; posing as a browser to get past a site's bot
 * checks is not done here. Since 9 December 2026 nothing calls this client (NSE's website terms forbid automated
 * collection), and NSE answers a plainly named client with 403 anyway.
 */
const CLIENT_UA = "FinDeependence-portal/1.0";
const SITE = "https://www.nseindia.com";
export const FILINGS_PAGE = `${SITE}/companies-listing/corporate-filings-financial-results`;

export class NseHttpError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`HTTP ${status} from ${url}`);
    this.name = "NseHttpError";
  }
}

export interface HttpResponse {
  status: number;
  body: string;
  setCookies: string[];
}

/** One GET: the transport is replaceable for tests. */
export type HttpGet = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpResponse>;

export const nodeGet: HttpGet = async (url, headers, timeoutMs) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  return { status: res.status, body: await res.text(), setCookies: res.headers.getSetCookie?.() ?? [] };
};

const execFileAsync = promisify(execFile);

/** The same GET through curl (NSE's site stalls Node's client but serves curl). */
export const curlGet: HttpGet = async (url, headers, timeoutMs) => {
  const args = ["-sS", "-L", "--compressed", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-D", "-", "-w", "\n%{http_code}"];
  for (const [k, v] of Object.entries(headers)) args.push("-H", `${k}: ${v}`);
  args.push(url);
  const { stdout } = await execFileAsync("curl", args, { maxBuffer: 64 * 1024 * 1024 });
  const cut = stdout.lastIndexOf("\n");
  const status = Number(stdout.slice(cut + 1).trim()) || 0;
  const raw = stdout.slice(0, cut);
  // With -L there is one header block per response; the body follows the last one.
  let rest = raw;
  const setCookies: string[] = [];
  for (;;) {
    const m = /^HTTP\/[\d.]+ \d+[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n/.exec(rest);
    if (!m) break;
    for (const line of m[1]!.split(/\r?\n/)) if (/^set-cookie:/i.test(line)) setCookies.push(line.slice(11).trim());
    rest = rest.slice(m[0].length);
  }
  return { status, body: rest, setCookies };
};

/** curl, or Node's fetch on a machine without curl. */
export const defaultGet: HttpGet = async (url, headers, timeoutMs) => {
  try {
    return await curlGet(url, headers, timeoutMs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return nodeGet(url, headers, timeoutMs);
    throw e;
  }
};

export interface NseFilingsClientOptions {
  /** The transport (default: curl, see above). */
  get?: HttpGet;
  /** Calls per second to www.nseindia.com (default 3) and to the archive (default 5). */
  apiPerSecond?: number;
  archivePerSecond?: number;
  timeoutMs?: number;
  retries?: number;
  log?: (msg: string) => void;
}

export interface NseFilingsClient {
  /** GET a JSON API path ("/api/…"). */
  api<T = unknown>(pathAndQuery: string): Promise<T>;
  /** GET a file from NSE's archive (XBRL). */
  file(url: string): Promise<string>;
  readonly stats: { apiCalls: number; fileCalls: number; bytes: number; sessions: number };
}

export function createNseFilingsClient(opts: NseFilingsClientOptions = {}): NseFilingsClient {
  const get = opts.get ?? defaultGet;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const apiLimiter = new RateLimiter(opts.apiPerSecond ?? 3, 1);
  const fileLimiter = new RateLimiter(opts.archivePerSecond ?? 5, 2);
  const cookies = new Map<string, string>();
  const stats = { apiCalls: 0, fileCalls: 0, bytes: 0, sessions: 0 };
  let session: Promise<void> | null = null;

  const keep = (setCookies: string[]) => {
    for (const c of setCookies) {
      const pair = c.split(";")[0]!;
      const eq = pair.indexOf("=");
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };
  const headers = (accept: string, referer: string) => ({
    "User-Agent": CLIENT_UA,
    Accept: accept,
    "Accept-Language": "en-US,en;q=0.9",
    Referer: referer,
    ...(cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
  });

  const openSession = async () => {
    cookies.clear();
    const res = await get(FILINGS_PAGE, headers("text/html,application/xhtml+xml,*/*;q=0.8", `${SITE}/`), timeoutMs);
    if (res.status < 200 || res.status >= 300) throw new NseHttpError(FILINGS_PAGE, res.status);
    keep(res.setCookies);
    stats.sessions++;
  };
  const ensureSession = () => (session ??= openSession().catch((e) => {
    session = null;
    throw e;
  }));

  const retryable = (e: unknown) => !(e instanceof NseHttpError) || e.status === 0 || e.status === 401 || e.status === 403 || e.status === 429 || e.status >= 500;

  return {
    stats,
    api: <T>(pathAndQuery: string) =>
      withRetry(
        async () => {
          await ensureSession();
          const url = `${SITE}${pathAndQuery}`;
          const res = await apiLimiter.schedule(() => get(url, headers("application/json, text/plain, */*", FILINGS_PAGE), timeoutMs));
          stats.apiCalls++;
          stats.bytes += res.body.length;
          keep(res.setCookies);
          if (res.status === 401 || res.status === 403) {
            session = null; // cookies expired: a new session on the next try
            throw new NseHttpError(url, res.status);
          }
          if (res.status < 200 || res.status >= 300) throw new NseHttpError(url, res.status);
          try {
            return JSON.parse(res.body) as T;
          } catch {
            throw new NseHttpError(url, 0);
          }
        },
        { retries: opts.retries ?? 4, baseDelayMs: 1500, maxDelayMs: 15_000, isRetryable: retryable },
      ),
    file: (url: string) =>
      withRetry(
        async () => {
          const res = await fileLimiter.schedule(() => get(url, { "User-Agent": CLIENT_UA, Accept: "application/xml,text/xml,*/*" }, timeoutMs));
          stats.fileCalls++;
          stats.bytes += res.body.length;
          if (res.status < 200 || res.status >= 300) throw new NseHttpError(url, res.status);
          return res.body;
        },
        { retries: opts.retries ?? 3, baseDelayMs: 1000, maxDelayMs: 8000, isRetryable: (e) => retryable(e) && !(e instanceof NseHttpError && e.status === 404) },
      ),
  };
}

// ---------------------------------------------------------------- listings

/** "30-SEP-2026", "01-Oct-2024" → ISO date (null when not a date). */
export function nseDate(text: string | null | undefined): IsoDate | null {
  const d = parseNseTimestamp((text ?? "").trim().slice(0, 11));
  return d ? istDate(d) : null;
}

/** "30-Jul-2026 17:17:53" (IST) → ISO instant (null when not a timestamp). */
export function nseInstant(text: string | null | undefined): string | null {
  const d = parseNseTimestamp((text ?? "").trim());
  return d ? d.toISOString() : null;
}

const ddmmyyyy = (d: IsoDate) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

/** One results filing as the listings describe it, in either format. */
export interface FilingListing {
  symbol: string;
  format: "RESULTS" | "INTEGRATED";
  basis: "CONSOLIDATED" | "STANDALONE";
  periodStart: IsoDate | null;
  periodEnd: IsoDate;
  audited: boolean | null;
  /** When the market saw it (broadcast time), else when it was filed. */
  filedAt: string | null;
  revision: boolean;
  xbrl: string;
}

interface OldResultRow {
  symbol?: string;
  fromDate?: string;
  toDate?: string;
  consolidated?: string;
  audited?: string;
  broadCastDate?: string | null;
  filingDate?: string | null;
  xbrl?: string | null;
  reInd?: string | null;
}

interface IntegratedRow {
  symbol?: string;
  qe_Date?: string;
  type?: string;
  type_Sub?: string;
  consolidated?: string;
  audited?: string;
  creation_Date?: string | null;
  broadcast_Date?: string | null;
  xbrl?: string | null;
}

const xbrlUrl = (u: string | null | undefined) => (u && /^https:\/\/[^/]*nseindia\.(in|com)\/.+\.xml$/i.test(u.trim()) ? u.trim() : null);
const auditedOf = (a: string | undefined) => (a ? /^audited/i.test(a.trim()) : null);

export function fromOldResultRow(r: OldResultRow): FilingListing | null {
  const periodEnd = nseDate(r.toDate);
  const xbrl = xbrlUrl(r.xbrl);
  if (!r.symbol || !periodEnd || !xbrl) return null;
  return {
    symbol: r.symbol.trim(),
    format: "RESULTS",
    basis: /^consolidated/i.test(r.consolidated ?? "") ? "CONSOLIDATED" : "STANDALONE",
    periodStart: nseDate(r.fromDate),
    periodEnd,
    audited: auditedOf(r.audited),
    filedAt: nseInstant(r.broadCastDate) ?? nseInstant(r.filingDate),
    revision: (r.reInd ?? "N").toUpperCase() === "Y",
    xbrl,
  };
}

export function fromIntegratedRow(r: IntegratedRow): FilingListing | null {
  const periodEnd = nseDate(r.qe_Date);
  const xbrl = xbrlUrl(r.xbrl);
  if (!r.symbol || !periodEnd || !xbrl || !/financ/i.test(r.type ?? "Financ")) return null;
  return {
    symbol: r.symbol.trim(),
    format: "INTEGRATED",
    basis: /^consolidated/i.test(r.consolidated ?? "") ? "CONSOLIDATED" : "STANDALONE",
    periodStart: null,
    periodEnd,
    audited: auditedOf(r.audited),
    filedAt: nseInstant(r.broadcast_Date) ?? nseInstant(r.creation_Date),
    revision: /revis/i.test(r.type_Sub ?? ""),
    xbrl,
  };
}

const enc = encodeURIComponent;

/** Every results filing of one company, both formats. */
export async function listCompanyFilings(client: NseFilingsClient, symbol: string): Promise<FilingListing[]> {
  const old = await client.api<OldResultRow[]>(`/api/corporates-financial-results?index=equities&symbol=${enc(symbol)}&period=Quarterly`);
  const integrated = await client.api<{ data?: IntegratedRow[] }>(`/api/integrated-filing-results?index=equities&symbol=${enc(symbol)}`);
  const rows = [
    ...(Array.isArray(old) ? old.map(fromOldResultRow) : []),
    ...((integrated?.data ?? []).map(fromIntegratedRow)),
  ];
  return rows.filter((x): x is FilingListing => x != null && x.symbol.toUpperCase() === symbol.toUpperCase());
}

/** Integrated financial filings of all companies broadcast between two dates (both inclusive), all pages. */
export async function listIntegratedFilingsBetween(client: NseFilingsClient, from: IsoDate, to: IsoDate, pageSize = 500): Promise<FilingListing[]> {
  const out: FilingListing[] = [];
  const base = `/api/integrated-filing-results?index=equities&type=${enc("Integrated Filing- Financials")}&from_date=${ddmmyyyy(from)}&to_date=${ddmmyyyy(to)}&size=${pageSize}`;
  let total = Infinity;
  let seen = 0;
  for (let page = 1; seen < total && page <= 100; page++) {
    const res = await client.api<{ data?: IntegratedRow[]; totalCount?: number }>(`${base}&page=${page}`);
    const rows = res?.data ?? [];
    total = typeof res?.totalCount === "number" ? res.totalCount : rows.length;
    seen += rows.length;
    for (const r of rows) {
      const x = fromIntegratedRow(r);
      if (x) out.push(x);
    }
    if (!rows.length) break;
  }
  // a filing that moved between pages while they were read is listed once
  return [...new Map(out.map((x) => [x.xbrl, x])).values()];
}

/** Old-format results filed between two dates (late filers of periods up to December 2024). */
export async function listOldResultsBetween(client: NseFilingsClient, from: IsoDate, to: IsoDate): Promise<FilingListing[]> {
  const rows = await client.api<OldResultRow[]>(`/api/corporates-financial-results?index=equities&period=Quarterly&from_date=${ddmmyyyy(from)}&to_date=${ddmmyyyy(to)}`);
  return (Array.isArray(rows) ? rows : []).map(fromOldResultRow).filter((x): x is FilingListing => x != null);
}

// ---------------------------------------------------------------- shareholding and pledges

export interface ShareholdingListing {
  symbol: string;
  periodEnd: IsoDate;
  filedAt: string | null;
  promoterPct: number | null;
  publicPct: number | null;
  xbrl: string | null;
  revised: boolean;
}

interface ShpRow {
  symbol?: string;
  date?: string;
  submissionDate?: string;
  broadcastDate?: string;
  pr_and_prgrp?: string | number | null;
  public_val?: string | number | null;
  xbrl?: string | null;
  revisedData?: string | null;
}

const num = (x: string | number | null | undefined): number | null => {
  if (x == null) return null;
  const t = String(x).replace(/,/g, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
};

export function fromShpRow(r: ShpRow): ShareholdingListing | null {
  const periodEnd = nseDate(r.date);
  if (!r.symbol || !periodEnd) return null;
  return {
    symbol: r.symbol.trim(),
    periodEnd,
    filedAt: nseInstant(r.broadcastDate) ?? nseInstant(r.submissionDate),
    promoterPct: num(r.pr_and_prgrp),
    publicPct: num(r.public_val),
    xbrl: xbrlUrl(r.xbrl),
    revised: (r.revisedData ?? "N").toUpperCase() === "Y",
  };
}

export async function listCompanyShareholding(client: NseFilingsClient, symbol: string): Promise<ShareholdingListing[]> {
  const rows = await client.api<ShpRow[]>(`/api/corporate-share-holdings-master?index=equities&symbol=${enc(symbol)}`);
  return (Array.isArray(rows) ? rows : []).map(fromShpRow).filter((x): x is ShareholdingListing => x != null && x.symbol.toUpperCase() === symbol.toUpperCase());
}

export async function listShareholdingBetween(client: NseFilingsClient, from: IsoDate, to: IsoDate): Promise<ShareholdingListing[]> {
  const rows = await client.api<ShpRow[]>(`/api/corporate-share-holdings-master?index=equities&from_date=${ddmmyyyy(from)}&to_date=${ddmmyyyy(to)}`);
  return (Array.isArray(rows) ? rows : []).map(fromShpRow).filter((x): x is ShareholdingListing => x != null);
}

export interface PledgeListing {
  /** The company name as NSE prints it: the all-companies listing has no symbol. */
  companyName: string;
  /** Shareholding date the figures refer to. */
  asOf: IsoDate | null;
  filedAt: string | null;
  /** Promoter shares encumbered, % of promoter shares. */
  promoterPledgedPct: number | null;
  /** Promoter holding, % of all shares. */
  promoterPct: number | null;
  /** All pledged shares the depositories report, % of all shares. */
  allPledgedPct: number | null;
  totalShares: number | null;
}

interface PledgeRow {
  comName?: string;
  shp?: string;
  broadcastDt?: string;
  percPromoterShares?: string;
  percPromoterHolding?: string;
  percSharesPledged?: string;
  totIssuedShares?: string;
}

export function fromPledgeRow(r: PledgeRow): PledgeListing | null {
  if (!r.comName) return null;
  return {
    companyName: r.comName.trim(),
    asOf: nseDate(r.shp),
    filedAt: nseInstant(r.broadcastDt),
    promoterPledgedPct: num(r.percPromoterShares),
    promoterPct: num(r.percPromoterHolding),
    allPledgedPct: num(r.percSharesPledged),
    totalShares: num(r.totIssuedShares),
  };
}

/** The latest pledge disclosure of every company with one (about 1,500 rows in one answer). */
export async function listPledges(client: NseFilingsClient): Promise<PledgeListing[]> {
  const res = await client.api<{ data?: PledgeRow[] }>(`/api/corporate-pledgedata?index=equities`);
  return (res?.data ?? []).map(fromPledgeRow).filter((x): x is PledgeListing => x != null);
}

/** Company names compared loosely: case, punctuation and "Limited"/"Ltd" do not matter. */
export function companyNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\blimited\b|\bltd\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface BoardMeeting {
  symbol: string;
  date: IsoDate;
  purpose: string;
}

/** Upcoming board meetings NSE lists (results dates among them). */
export async function listBoardMeetings(client: NseFilingsClient): Promise<BoardMeeting[]> {
  const rows = await client.api<Array<{ symbol?: string; date?: string; purpose?: string; bm_desc?: string }>>(`/api/event-calendar?index=equities`);
  return (Array.isArray(rows) ? rows : [])
    .map((r) => ({ symbol: (r.symbol ?? "").trim(), date: nseDate(r.date), purpose: `${r.purpose ?? ""}${r.bm_desc ? `: ${r.bm_desc}` : ""}` }))
    .filter((x): x is BoardMeeting => !!x.symbol && x.date != null);
}
