/**
 * StockScans sync on the owner's own computer: reads companies' statements, quarterly results, ratios, shareholding
 * and peers from StockScans with the owner's own StockScans login, and stores each as a fundamentals bundle in the
 * portal's database (fundamental_bundles, source STOCKSCANS_MCP), where the daily analytics use it even while the
 * computer is off.
 *
 * Why on the computer: StockScans lets "an MCP app on your computer" connect, and refuses the hosted portal. So the
 * sign-in is the one desktop apps use (RFC 8252): a page on 127.0.0.1 receives StockScans' answer, the owner clicks
 * Allow once, and the client and tokens are kept in a file only the owner's account reads
 * (~/.findeependence/stockscans.json, or FD_STOCKSCANS_FILE). Nothing here signs in for the owner.
 *
 * Which companies: the same rules as every fundamentals source (fundamentals-due.ts): holdings, watchlists and the
 * latest BUY calls first, then companies never read, most traded first, then the oldest reads.
 *
 * Limits: StockScans allows 60 tool calls a minute across all of the owner's apps; this paces itself to
 * `callsPerMinute` (40 by default), about 6 calls a company, and stops for the day when StockScans says the day's
 * allowance is used up. A refused token is renewed once; if StockScans refuses the renewal, an alert in the portal
 * asks the owner to sign in again. The log shows counts only, never a company or a figure.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { addMonths, istDate, type DataQualityIssue, type FundamentalsBundle } from "@fd/core";
import {
  authorizationRequest, DEFAULT_STOCKSCANS_MCP_URL, discoverOAuthServer, encodeBundlePayload, exchangeCode, isInvalidGrant, issuerMatches,
  McpHttpToolCaller, McpToolError, ProviderResponseError, RateLimiter, refreshTokens, registerWebClient, RegistrationRefusedError, StockScansProvider,
  type FetchFn, type OAuthClientInformationFull, type OAuthServer, type OAuthTokens, type ToolCaller,
} from "@fd/data";
import {
  addSystemAlerts, listActiveSymbolsByLiquidity, readBundleMeta, readFocusSymbols, readFundamentalReads, readMonthEndCloses, recordFundamentalReads,
  upsertBundles, type BundleMeta, type FundamentalRead, type NewAlert,
} from "@fd/db";
import { dueInOrder, FUNDAMENTALS_REFRESH_DAYS } from "./fundamentals-due.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

export const STOCKSCANS_SOURCE = "STOCKSCANS_MCP";
/** Bump when reading or assembly changes: every company is then read again, whatever its last outcome. */
export const STOCKSCANS_READER_VERSION = 1;
/** The name the owner sees on StockScans' Allow page and in its list of connected apps. */
export const SYNC_CLIENT_NAME = "FinDeependence sync (on your computer)";
/** The loopback port the sign-in listens on; fixed, so the registered address stays the same between sign-ins. */
export const SYNC_SIGN_IN_PORT = 53917;

const REFRESH_MARGIN_MS = 90_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const MONTH_END_YEARS = 6;
const SIGN_IN_COMMAND = "pnpm ingest stockscans-sync --sign-in";

// ---------------------------------------------------------------- the local connection file

/** What the sync keeps on the computer between runs. */
export interface SavedConnection {
  v: 1;
  mcpUrl: string;
  redirectUri: string;
  client: OAuthClientInformationFull;
  /** null after StockScans refused a renewal: the owner signs in again. */
  tokens: OAuthTokens | null;
  expiresAt: string | null;
  savedAt: string;
}

export interface ConnectionFile {
  readonly path: string;
  read(): SavedConnection | null;
  write(c: SavedConnection): void;
}

export const defaultConnectionPath = () => process.env.FD_STOCKSCANS_FILE || join(homedir(), ".findeependence", "stockscans.json");

/** The connection file: written whole through a temporary file, readable by the owner's account only. */
export function connectionFile(path = defaultConnectionPath()): ConnectionFile {
  return {
    path,
    read() {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
      const c = JSON.parse(text) as SavedConnection;
      return c?.v === 1 && c.client?.client_id ? c : null;
    },
    write(c) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
      renameSync(tmp, path);
      try {
        chmodSync(path, 0o600); // Windows keeps the file in the owner's profile; the mode is for other systems
      } catch {
        /* not supported here */
      }
    },
  };
}

/** The owner has to sign in (again): there are no tokens, or StockScans refused to renew them. */
export class SignInNeededError extends Error {
  constructor(message = `StockScans is not signed in on this computer. Run: ${SIGN_IN_COMMAND}`) {
    super(message);
    this.name = "SignInNeededError";
  }
}

/**
 * StockScans' MCP address: the one given, else STOCKSCANS_MCP_URL (a local stand-in), else StockScans' own. An empty
 * value, as `STOCKSCANS_MCP_URL=` in a .env copied from .env.example, counts as not set.
 */
export const stockScansMcpUrl = (given?: string | null) => given || process.env.STOCKSCANS_MCP_URL || DEFAULT_STOCKSCANS_MCP_URL;

const expiryOf = (t: OAuthTokens, now: Date) => (t.expires_in ? new Date(now.getTime() + Number(t.expires_in) * 1000).toISOString() : null);

// ---------------------------------------------------------------- signing in

export interface SignInOptions {
  file: ConnectionFile;
  mcpUrl?: string;
  fetchFn?: FetchFn;
  /** The loopback port; 0 picks a free one (tests). */
  port?: number;
  /** Opens the sign-in page in the owner's browser; the address is also printed, to open by hand. */
  openUrl?: (url: string) => void;
  log?: (m: string) => void;
  timeoutMs?: number;
  now?: () => Date;
}

/** Opens an address in the default browser of Windows, macOS or Linux. */
export async function openInBrowser(url: string): Promise<void> {
  const { spawn } = await import("node:child_process");
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
}

const page = (title: string, text: string) =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;line-height:1.5"><h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body></html>`;

/**
 * The one-time sign-in: registers this computer's sync with StockScans (once), opens StockScans' Allow page, and
 * waits for StockScans to send the owner back to 127.0.0.1. Resolves once the tokens are saved.
 */
export async function signInToStockScans(o: SignInOptions): Promise<{ redirectUri: string; registered: boolean }> {
  const log = o.log ?? (() => {});
  const now = () => o.now?.() ?? new Date();
  const mcpUrl = stockScansMcpUrl(o.mcpUrl);
  const server = await discoverOAuthServer(mcpUrl, o.fetchFn);

  let settle!: { resolve: (v: URLSearchParams) => void; reject: (e: Error) => void };
  const answered = new Promise<URLSearchParams>((resolve, reject) => (settle = { resolve, reject }));
  let expectedState = "";
  const http = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    // an answer for another sign-in (an old tab) is turned away; this one keeps waiting
    if (!expectedState || url.searchParams.get("state") !== expectedState) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(page("This sign-in link is out of date", "Go back to the window running the sync and use the address it shows now."));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      url.searchParams.get("error")
        ? page("StockScans was not connected", "You can close this tab. The window running the sync says what happened.")
        : page("StockScans is connected", "You can close this tab. The sync on this computer can now read StockScans for the portal."),
    );
    settle.resolve(url.searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(o.port ?? SYNC_SIGN_IN_PORT, "127.0.0.1", () => resolve());
  });
  const port = (http.address() as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  try {
    const saved = o.file.read();
    let client = saved && saved.mcpUrl === mcpUrl && saved.redirectUri === redirectUri ? saved.client : null;
    const registered = !client;
    if (!client) {
      try {
        client = await registerWebClient(server, redirectUri, SYNC_CLIENT_NAME, o.fetchFn ?? fetch);
      } catch (e) {
        if (e instanceof RegistrationRefusedError) throw new Error(`StockScans refused to register this computer's sync: ${e.message}`);
        throw e;
      }
      // kept at once, so a sign-in that is not finished does not register another client next time
      o.file.write({ v: 1, mcpUrl, redirectUri, client, tokens: saved?.tokens ?? null, expiresAt: saved?.expiresAt ?? null, savedAt: now().toISOString() });
    }
    expectedState = randomBytes(24).toString("base64url");
    const { url, codeVerifier } = await authorizationRequest(server, client, redirectUri, expectedState);
    log("Opening StockScans in your browser. Sign in there if asked, then click Allow.");
    log(`If no browser opens, open this address yourself: ${url}`);
    (o.openUrl ?? ((u) => void openInBrowser(u)))(url);

    const timeoutMs = o.timeoutMs ?? 10 * 60_000;
    let timer: NodeJS.Timeout | undefined;
    const params = await Promise.race([
      answered,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`No answer from StockScans within ${Math.round(timeoutMs / 60_000)} minutes. Run the sign-in again.`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    const error = params.get("error");
    if (error) throw new Error(`StockScans did not connect: ${params.get("error_description") || error}`);
    if (!issuerMatches(server, params.get("iss"))) throw new Error("The answer did not come from StockScans' sign-in server; nothing was saved.");
    const code = params.get("code");
    if (!code) throw new Error("StockScans answered without a sign-in code; nothing was saved.");
    const tokens = await exchangeCode(server, client, code, codeVerifier, redirectUri, o.fetchFn);
    o.file.write({ v: 1, mcpUrl, redirectUri, client, tokens, expiresAt: expiryOf(tokens, now()), savedAt: now().toISOString() });
    log(`StockScans is connected. The sign-in is kept in ${o.file.path} (readable by your account only).`);
    return { redirectUri, registered };
  } finally {
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
}

// ---------------------------------------------------------------- tokens

/** A usable access token from the file, renewed when it runs out within 90 seconds or when `force`. */
export async function syncAccessToken(file: ConnectionFile, server: OAuthServer, fetchFn: FetchFn | undefined, now: Date, force = false): Promise<string> {
  const saved = file.read();
  if (!saved?.tokens) throw new SignInNeededError();
  const t = saved.tokens;
  if (!force && (saved.expiresAt == null || Date.parse(saved.expiresAt) - now.getTime() > REFRESH_MARGIN_MS)) return t.access_token;
  if (!t.refresh_token) {
    file.write({ ...saved, tokens: null, expiresAt: null, savedAt: now.toISOString() });
    throw new SignInNeededError(`StockScans' access ran out and it gave no way to renew it. Run: ${SIGN_IN_COMMAND}`);
  }
  let next: OAuthTokens;
  try {
    next = await refreshTokens(server, saved.client, t.refresh_token, fetchFn);
  } catch (e) {
    if (isInvalidGrant(e)) {
      file.write({ ...saved, tokens: null, expiresAt: null, savedAt: now.toISOString() });
      throw new SignInNeededError(`StockScans ended this computer's access (signed out or removed on StockScans). Run: ${SIGN_IN_COMMAND}`);
    }
    throw e;
  }
  const tokens = { ...next, refresh_token: next.refresh_token ?? t.refresh_token };
  file.write({ ...saved, tokens, expiresAt: expiryOf(next, now), savedAt: now.toISOString() });
  return tokens.access_token;
}

// ---------------------------------------------------------------- reading companies

type Problem = "limit" | "busy" | "refused" | "not_found" | "failed";

/** StockScans' own wording on the free plan: "You've used today's free StockScans usage. It resets at midnight". */
export const LIMIT_TEXT = /quota|daily limit|limit (?:reached|exceeded|exhausted)|exhausted|allowance|used today'?s|today'?s (?:free )?usage|resets at midnight/i;

/** What a StockScans failure means for the run. */
export function problemOf(e: unknown): Problem {
  const text = e instanceof Error ? e.message : String(e);
  if (LIMIT_TEXT.test(text)) return "limit";
  if (e instanceof McpToolError && e.status === 429) return "busy";
  if (e instanceof McpToolError && (e.status === 401 || e.status === 403)) return "refused";
  if (e instanceof ProviderResponseError && /not found|no compan|unknown|could not (?:find|resolve)/i.test(text)) return "not_found";
  return "failed";
}

/** The same, for a part of a bundle that failed (the provider keeps the error's text in the issue). */
const partProblem = (i: DataQualityIssue): Problem | null => {
  if (i.code !== "FETCH_FAILED") return null;
  if (LIMIT_TEXT.test(i.message)) return "limit";
  if (/\b429\b|too many requests/i.test(i.message)) return "busy";
  if (/\b40[13]\b|invalid_token|unauthori[sz]ed/i.test(i.message)) return "refused";
  return null;
};

/** The latest period end among the bundle's statements. */
export function latestPeriodOf(b: FundamentalsBundle): string | null {
  const ends = [...(b.annual?.periods ?? []), ...(b.quarterly?.periods ?? [])].map((p) => p.periodEnd).filter((d): d is string => !!d);
  return ends.sort().at(-1) ?? null;
}

/** A fingerprint of what the bundle says, not when it was read: an unchanged company is not written again. */
export function bundleFingerprint(b: FundamentalsBundle): string {
  const json = JSON.stringify(b, (k, v) => (k === "retrievedAt" || k === "ingestionRunId" ? undefined : v));
  return `stockscans:v${STOCKSCANS_READER_VERSION}:${createHash("sha1").update(json).digest("hex")}`;
}

const signInAlert = (now: Date, why: string): NewAlert => ({
  key: `DATA:stockscans-sync:sign-in:${istDate(now)}`,
  session: istDate(now), kind: "DATA", symbol: null, source: "SYSTEM", severity: 2,
  title: "StockScans needs you to sign in again on your computer",
  message: `Company results from StockScans stop updating until you do. ${why} On the computer that runs the sync, sign in again (double-click "StockScans sign-in.cmd" where it was set up, or run ${SIGN_IN_COMMAND} in the portal's folder) and click Allow.`,
  detail: null,
});

export interface SyncOptions {
  file: ConnectionFile;
  mcpUrl?: string;
  /** For the OAuth calls (renewing tokens). */
  fetchFn?: FetchFn;
  /** Makes the MCP client for an access token; tests pass a stand-in. */
  caller?: (token: string) => ToolCaller;
  maxMinutes?: number;
  maxCompanies?: number;
  /** Only these companies (still subject to the refresh rules unless `force`). */
  symbols?: readonly string[];
  force?: boolean;
  /** StockScans allows 60 a minute across all the owner's apps; the sync leaves room for the others. */
  callsPerMinute?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Outcome = "stored" | "kept" | "no_data" | "failed";

/** Companies whose bundle from another source was stored within the refresh window (3 days for the focus list, else 14). */
export function coveredElsewhere(bundles: ReadonlyMap<string, BundleMeta>, focus: ReadonlySet<string>, now: Date): Set<string> {
  const out = new Set<string>();
  for (const [symbol, b] of bundles) {
    if (b.source === STOCKSCANS_SOURCE || b.source === "NSE_FILINGS") continue;
    const days = focus.has(symbol) ? FUNDAMENTALS_REFRESH_DAYS.focus : FUNDAMENTALS_REFRESH_DAYS.other;
    if (now.getTime() - new Date(b.assembledAt).getTime() < days * 86_400_000 - 3_600_000) out.add(symbol);
  }
  return out;
}

export async function runStockScansSync(deps: JobDeps, opts: SyncOptions): Promise<JobStats> {
  const log = deps.log ?? (() => {});
  const now = () => deps.now?.() ?? new Date();
  const mcpUrl = stockScansMcpUrl(opts.mcpUrl);
  if (!opts.file.read()?.tokens) throw new SignInNeededError();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxMinutes = opts.maxMinutes ?? 30;

  return inRun(deps, "fundamentals-stockscans", { maxMinutes, symbols: opts.symbols?.length ?? null }, async (runId, stats, issues, meta) => {
    const db = deps.db;
    const deadline = Math.min(Date.now() + maxMinutes * 60_000, deps.budget?.deadline ?? Infinity);
    Object.assign(stats, { due: 0, read: 0, stored: 0, unchanged: 0, kept: 0, noData: 0, failures: 0, partial: 0, alerts: 0 });

    const universe = opts.symbols ? [...opts.symbols] : await listActiveSymbolsByLiquidity(db);
    const focusList = await readFocusSymbols(db);
    const reads = await readFundamentalReads(db, STOCKSCANS_SOURCE);
    const bundles = await readBundleMeta(db);
    // A company another source (DalalOS) stored within the refresh window is left alone: StockScans' daily allowance
    // goes to companies nothing has read lately. Companies named with --symbols, or --force, are read anyway.
    const covered = opts.force || opts.symbols ? new Set<string>() : coveredElsewhere(bundles, new Set(focusList), now());
    const ordered = dueInOrder(universe, focusList, reads, STOCKSCANS_READER_VERSION, now(), opts.force).filter((s) => !covered.has(s));
    stats.coveredElsewhere = covered.size;
    const queue = opts.maxCompanies ? ordered.slice(0, opts.maxCompanies) : ordered;
    stats.due = ordered.length;
    if (!queue.length) {
      log("stockscans-sync: nothing due");
      return;
    }

    let server: OAuthServer | null = null;
    const oauth = async () => (server ??= await discoverOAuthServer(mcpUrl, opts.fetchFn));
    const perSecond = Math.max(0.1, Math.min(60, opts.callsPerMinute ?? 40) / 60);
    const makeCaller =
      opts.caller ??
      ((token: string) =>
        new McpHttpToolCaller({
          serverId: "stockscans", url: mcpUrl, headers: { Authorization: `Bearer ${token}` }, clientName: "findeependence-sync",
          timeoutMs: 60_000, retries: 2, limiter: new RateLimiter(perSecond, 1),
        }));
    let caller: ToolCaller | null = null;
    let calls = 0;
    const counting = (c: ToolCaller): ToolCaller => ({ serverId: c.serverId, callTool: (n, a) => (calls++, c.callTool(n, a)), close: () => c.close?.() ?? Promise.resolve() });
    const connect = async (force: boolean) => {
      const saved = opts.file.read();
      // a token that is still fresh needs no discovery of StockScans' sign-in server
      const needsRenewal = force || !saved?.tokens || (saved.expiresAt != null && Date.parse(saved.expiresAt) - now().getTime() <= REFRESH_MARGIN_MS);
      const token = needsRenewal ? await syncAccessToken(opts.file, await oauth(), opts.fetchFn, now(), force) : saved!.tokens!.access_token;
      await caller?.close?.().catch(() => undefined);
      caller = counting(makeCaller(token));
      return new StockScansProvider(caller, { now, ingestionRunId: runId });
    };

    const pending: FundamentalRead[] = [];
    const flush = async () => {
      if (pending.length) await recordFundamentalReads(db, STOCKSCANS_SOURCE, pending.splice(0), runId);
    };
    const stop = (why: string) => {
      meta.stopReason = "SOURCE_UNAVAILABLE";
      log(`stockscans-sync: stopped: ${why}`);
    };

    try {
      let provider = await connect(false);
      let consecutiveFailures = 0;
      let renewedFor: string | null = null;
      let waitedForLimit = false;

      for (let i = 0; i < queue.length; i++) {
        if (Date.now() >= deadline) {
          meta.stopReason = "TIME_BUDGET_REACHED";
          stats.remaining = queue.length - i;
          log(`stockscans-sync: time budget reached with ${queue.length - i} of ${queue.length} due left; the next run goes on`);
          break;
        }
        const symbol = queue[i]!;
        const at = now().toISOString();
        const done = async (outcome: Outcome) => {
          pending.push({ symbol, attemptedAt: at, outcome, readerVersion: STOCKSCANS_READER_VERSION });
          if (pending.length >= 25) await flush();
        };

        let problem: Problem | null = null;
        let got: Awaited<ReturnType<StockScansProvider["getFundamentalsBundle"]>> | null = null;
        try {
          got = await provider.getFundamentalsBundle(symbol);
          // a part that failed for the day's limit, a slow-down or a refused token: the whole company waits
          problem = got.issues.map(partProblem).find((p) => p != null) ?? null;
        } catch (e) {
          problem = problemOf(e);
          if (problem === "failed") issues.push({ entity: "FUNDAMENTAL", key: symbol, date: null, code: "STOCKSCANS_READ_FAILED", severity: "WARNING", message: (e as Error).message.slice(0, 300) });
        }

        if (problem === "limit") {
          stop("StockScans says today's allowance is used up (it resets at midnight IST); the next run goes on");
          break;
        }
        if (problem === "refused") {
          if (renewedFor === symbol) {
            stats.alerts! += await addSystemAlerts(db, [signInAlert(now(), "StockScans refused the renewed access.")], runId);
            stop("StockScans refused the renewed access; an alert in the portal asks you to sign in again");
            break;
          }
          renewedFor = symbol;
          try {
            provider = await connect(true);
          } catch (e) {
            if (e instanceof SignInNeededError) {
              stats.alerts! += await addSystemAlerts(db, [signInAlert(now(), e.message.split(". Run:")[0] + ".")], runId);
              stop(e.message);
              break;
            }
            throw e;
          }
          i--;
          continue;
        }
        if (problem === "busy") {
          if (!waitedForLimit) {
            waitedForLimit = true;
            log("stockscans-sync: StockScans asked to slow down; waiting a minute");
            await sleep(60_000);
            i--;
            continue;
          }
          stop("StockScans asked to slow down twice; the next run goes on");
          break;
        }
        if (problem === "not_found") {
          stats.noData!++;
          await done("no_data");
          consecutiveFailures = 0;
          continue;
        }
        if (problem === "failed" || !got) {
          stats.failures!++;
          await done("failed");
          if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            stop(`${MAX_CONSECUTIVE_FAILURES} companies in a row could not be read; the next run goes on`);
            break;
          }
          continue;
        }
        consecutiveFailures = 0;
        stats.read!++;

        const bundle: FundamentalsBundle = { ...got.bundle, symbol };
        if (!bundle.annual || !bundle.annual.periods.length) {
          stats.noData!++;
          await done("no_data");
          continue;
        }
        if (got.issues.some((x) => x.code === "FETCH_FAILED")) stats.partial!++;
        for (const x of got.issues) issues.push({ ...x, key: symbol });

        const latestPeriod = latestPeriodOf(bundle);
        const stored = bundles.get(symbol);
        // another source's bundle with later results stays (e.g. a filing StockScans has not taken in yet)
        if (stored && stored.source !== STOCKSCANS_SOURCE && stored.latestPeriod && latestPeriod && stored.latestPeriod > latestPeriod) {
          stats.kept!++;
          await done("kept");
          continue;
        }
        const fingerprint = bundleFingerprint(bundle);
        if (stored?.source === STOCKSCANS_SOURCE && stored.fingerprint === fingerprint) {
          stats.unchanged!++;
          await done("stored");
          continue;
        }
        const monthEnds = (await readMonthEndCloses(db, [symbol], addMonths(istDate(now()), -12 * MONTH_END_YEARS))).get(symbol) ?? [];
        await upsertBundles(
          db,
          [{ symbol, assembledAt: at, fingerprint, basis: bundle.annual.basis, layout: bundle.annual.layout, latestPeriod, payload: encodeBundlePayload(bundle, monthEnds), source: STOCKSCANS_SOURCE }],
          runId,
        );
        stats.stored!++;
        await done("stored");
      }
    } catch (e) {
      if (e instanceof SignInNeededError) {
        stats.alerts! += await addSystemAlerts(db, [signInAlert(now(), e.message.split(". Run:")[0] + ".")], runId);
        stop(e.message);
      } else throw e;
    } finally {
      await flush();
      stats.calls = calls;
      await (caller as ToolCaller | null)?.close?.().catch(() => undefined);
    }
  });
}
