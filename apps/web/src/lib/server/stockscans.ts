import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { adjustPriceBars } from "@fd/data/corporate-actions";
import {
  DEFAULT_STOCKSCANS_MCP_URL,
  McpHttpToolCaller,
  McpToolError,
  ProviderResponseError,
  RateLimiter,
  RegistrationRefusedError,
  StockScansProvider,
  authorizationRequest,
  discoverOAuthServer,
  exchangeCode,
  isInvalidGrant,
  issuerMatches,
  refreshTokens,
  registerWebClient,
  revokeToken,
  type FetchFn,
  type OAuthClientInformationFull,
  type OAuthServer,
  type OAuthTokens,
  type ToolCaller,
} from "@fd/data/stockscans";
import { analyzeFundamentals, type ShareAction } from "@fd/quant";
import { seal, sealKey, unseal } from "@/lib/seal";
import type { ConnectOutcome, StockScansAnswer, StockScansProblem } from "@/lib/stockscans";
import type { Db } from "./types";

/**
 * The user's own StockScans account, connected to the portal the way MCP clients connect (OAuth: the user signs in
 * on StockScans and allows access). The portal keeps only the sign-in: the registered client and the tokens, sealed
 * with a key derived from SESSION_SECRET (lib/seal.ts), in `oauth_connections`. On a stock page, StockScans' figures
 * are read when the user asks and passed straight to the page: not stored, not cached.
 */

export const PROVIDER = "stockscans";
/** The name StockScans shows the user when asking whether to allow access. */
export const CLIENT_NAME = "FinDeependence portal (private)";
/** The cookie that carries the sign-in in progress (state and PKCE verifier), sealed; only the callback reads it. */
export const PENDING_COOKIE = "fd_stockscans_auth";
export const PENDING_COOKIE_PATH = "/api/stockscans";
export const PENDING_MAX_AGE_S = 15 * 60;
/** A token this close to running out is refreshed before use. */
const REFRESH_MARGIN_MS = 90_000;
/** Calls per read: statements (2), ratios, shareholding, peers, latest result, events, and a bank's asset quality. */
export const CALLS_PER_READ = 8;
/** StockScans allows 60 calls a minute across the user's apps: at most this many reads a minute per server instance. */
const READS_PER_MINUTE = 5;

export interface StockScansDeps {
  db: Db;
  /** SESSION_SECRET: the sealing keys derive from it. */
  secret: string;
  mcpUrl?: string;
  /** Tests: a stand-in for StockScans' sign-in endpoints. */
  fetchFn?: FetchFn;
  /** Tests: a stand-in for StockScans' MCP server, given the access token. */
  caller?: (accessToken: string) => ToolCaller;
  now?: () => Date;
}

export class StockScansError extends Error {
  constructor(
    readonly problem: StockScansProblem,
    message: string,
  ) {
    super(message);
    this.name = "StockScansError";
  }
}

const mcpUrlOf = (d: StockScansDeps) => d.mcpUrl || process.env.STOCKSCANS_MCP_URL || DEFAULT_STOCKSCANS_MCP_URL;
const nowOf = (d: StockScansDeps) => (d.now ? d.now() : new Date());
const keys = (secret: string) => ({
  client: sealKey(secret, "oauth-client"),
  tokens: sealKey(secret, "oauth-tokens"),
  pending: sealKey(secret, "oauth-pending"),
});
const AAD_CLIENT = `oauth_connections:${PROVIDER}:client`;
const AAD_TOKENS = `oauth_connections:${PROVIDER}:tokens`;
const AAD_PENDING = `cookie:${PENDING_COOKIE}`;

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

/** Postgres "undefined_table": migration 0009 has not reached this database yet. */
const missingTable = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === "42P01" || (e as { cause?: { code?: string } })?.cause?.code === "42P01";

// ---------------------------------------------------------------- the authorization server (public metadata)

let discovered: { mcpUrl: string; at: number; server: OAuthServer } | null = null;

/** StockScans' sign-in endpoints, looked up once an hour per server instance (public metadata, not StockScans data). */
async function oauthServer(d: StockScansDeps): Promise<OAuthServer> {
  const mcpUrl = mcpUrlOf(d);
  const t = Date.now();
  if (discovered && discovered.mcpUrl === mcpUrl && t - discovered.at < 3_600_000 && !d.fetchFn) return discovered.server;
  try {
    const server = await discoverOAuthServer(mcpUrl, d.fetchFn);
    if (!d.fetchFn) discovered = { mcpUrl, at: t, server };
    return server;
  } catch (err) {
    console.warn("[stockscans] sign-in endpoints not found:", (err as Error).message.slice(0, 200));
    throw new StockScansError("unavailable", "StockScans' sign-in could not be reached just now.");
  }
}

// ---------------------------------------------------------------- the stored connection

interface ConnectionRow {
  redirectUri: string;
  client: string;
  tokens: string | null;
  scope: string | null;
  expiresAt: string | null;
  connectedAt: string | null;
  refreshedAt: string | null;
  problem: string | null;
}

interface StoredTokens {
  access_token: string;
  refresh_token: string | null;
  token_type: string;
}

const utc = (col: string) => sql.raw(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
const SELECT_ROW = sql`select redirect_uri as "redirectUri", client, tokens, scope, ${utc("expires_at")} as "expiresAt",
  ${utc("connected_at")} as "connectedAt", ${utc("refreshed_at")} as "refreshedAt", problem
  from oauth_connections where provider = ${PROVIDER}`;

async function readRow(db: Db, lock = false): Promise<ConnectionRow | null> {
  const [r] = await rows<ConnectionRow>(db, lock ? sql`${SELECT_ROW} for update` : SELECT_ROW);
  return r ?? null;
}

export type ConnectionStatus =
  | { state: "not_ready" }
  | { state: "not_connected" }
  | { state: "connected"; connectedAt: string | null; refreshedAt: string | null; scope: string | null }
  | { state: "problem"; problem: string };

/** For Settings: read from the plain columns, nothing unsealed. */
export async function stockScansStatus(db: Db): Promise<ConnectionStatus> {
  let r: ConnectionRow | null;
  try {
    r = await readRow(db);
  } catch (e) {
    if (missingTable(e)) return { state: "not_ready" };
    throw e;
  }
  if (r?.problem) return { state: "problem", problem: r.problem };
  if (!r?.tokens) return { state: "not_connected" };
  return { state: "connected", connectedAt: r.connectedAt, refreshedAt: r.refreshedAt, scope: r.scope };
}

function storedClient(d: StockScansDeps, r: ConnectionRow | null, redirectUri: string): OAuthClientInformationFull | null {
  if (!r || r.redirectUri !== redirectUri) return null;
  const raw = unseal(keys(d.secret).client, r.client, AAD_CLIENT);
  return raw ? (JSON.parse(raw) as OAuthClientInformationFull) : null;
}

function storedTokens(d: StockScansDeps, r: ConnectionRow | null): StoredTokens | null {
  const raw = unseal(keys(d.secret).tokens, r?.tokens, AAD_TOKENS);
  return raw ? (JSON.parse(raw) as StoredTokens) : null;
}

async function saveTokens(d: StockScansDeps, db: Db, t: OAuthTokens, kind: "connected" | "refreshed", keepRefresh: string | null = null): Promise<StoredTokens> {
  const now = nowOf(d);
  const stored: StoredTokens = { access_token: t.access_token, refresh_token: t.refresh_token ?? keepRefresh, token_type: t.token_type };
  const sealed = seal(keys(d.secret).tokens, JSON.stringify(stored), AAD_TOKENS);
  const expires = t.expires_in != null ? new Date(now.getTime() + t.expires_in * 1000).toISOString() : null;
  const at = now.toISOString();
  await db.execute(sql`update oauth_connections set tokens = ${sealed}, scope = coalesce(${t.scope ?? null}, scope), expires_at = ${expires},
    connected_at = case when ${kind} = 'connected' then ${at}::timestamptz else connected_at end,
    refreshed_at = case when ${kind} = 'refreshed' then ${at}::timestamptz else refreshed_at end,
    problem = null, updated_at = now() where provider = ${PROVIDER}`);
  return stored;
}

/** The connection no longer works: forget the tokens and say why in Settings. */
async function markProblem(db: Db, problem: string): Promise<void> {
  await db.execute(sql`update oauth_connections set tokens = null, expires_at = null, problem = ${problem}, updated_at = now() where provider = ${PROVIDER}`);
}

// ---------------------------------------------------------------- connect, callback, disconnect

interface Pending {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  /** Unix milliseconds. */
  at: number;
}

/**
 * Starts a connection: registers the portal with StockScans for this redirect address when it is not registered
 * yet, and returns StockScans' sign-in address plus the sealed cookie that the callback checks.
 */
export async function beginConnect(d: StockScansDeps, redirectUri: string): Promise<{ url: string; cookie: string }> {
  let row: ConnectionRow | null;
  try {
    row = await readRow(d.db);
  } catch (e) {
    if (missingTable(e)) throw new StockScansError("not_ready", "The portal's database is not ready for connections yet.");
    throw e;
  }
  const server = await oauthServer(d);
  let client = storedClient(d, row, redirectUri);
  if (!client) {
    try {
      client = await registerWebClient(server, redirectUri, CLIENT_NAME, d.fetchFn);
    } catch (err) {
      console.warn("[stockscans] client registration failed:", (err as Error).message.slice(0, 200));
      if (err instanceof RegistrationRefusedError) throw new StockScansError("refused", err.message.slice(0, 300));
      throw new StockScansError("unavailable", "StockScans' sign-in could not be reached just now.");
    }
    // a new client: tokens issued to an earlier one are dropped
    const sealedClient = seal(keys(d.secret).client, JSON.stringify(client), AAD_CLIENT);
    await d.db.execute(sql`insert into oauth_connections (provider, redirect_uri, client) values (${PROVIDER}, ${redirectUri}, ${sealedClient})
      on conflict (provider) do update set redirect_uri = excluded.redirect_uri, client = excluded.client, tokens = null, scope = null,
      expires_at = null, connected_at = null, refreshed_at = null, problem = null, updated_at = now()`);
  }
  const state = randomBytes(24).toString("base64url");
  const { url, codeVerifier } = await authorizationRequest(server, client, redirectUri, state);
  const pending: Pending = { state, codeVerifier, redirectUri, at: nowOf(d).getTime() };
  return { url, cookie: seal(keys(d.secret).pending, JSON.stringify(pending), AAD_PENDING) };
}

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface CallbackParams {
  code: string | null;
  state: string | null;
  iss: string | null;
  error: string | null;
}

/** Finishes a connection when StockScans sends the user back: checks state and issuer, then exchanges the code. */
export async function finishConnect(d: StockScansDeps, p: CallbackParams, cookie: string | undefined): Promise<ConnectOutcome> {
  const raw = unseal(keys(d.secret).pending, cookie, AAD_PENDING);
  const pending = raw ? (JSON.parse(raw) as Pending) : null;
  if (!pending || nowOf(d).getTime() - pending.at > PENDING_MAX_AGE_S * 1000) return "expired";
  if (!p.state || !sameText(p.state, pending.state)) return "expired";
  if (p.error) return p.error === "access_denied" ? "denied" : "failed";
  if (!p.code) return "failed";
  let server: OAuthServer;
  try {
    server = await oauthServer(d);
  } catch {
    return "unavailable";
  }
  if (!issuerMatches(server, p.iss)) {
    console.warn("[stockscans] callback from an unexpected issuer refused");
    return "failed";
  }
  const client = storedClient(d, await readRow(d.db), pending.redirectUri);
  if (!client) return "failed";
  try {
    const tokens = await exchangeCode(server, client, p.code, pending.codeVerifier, pending.redirectUri, d.fetchFn);
    await saveTokens(d, d.db, tokens, "connected");
    return "connected";
  } catch (err) {
    console.warn("[stockscans] code exchange failed:", (err as Error).message.slice(0, 200));
    return "failed";
  }
}

/** Disconnects: asks StockScans to withdraw the tokens (best effort) and forgets them; the client registration stays. */
export async function disconnect(d: StockScansDeps): Promise<void> {
  const row = await readRow(d.db);
  const tokens = storedTokens(d, row);
  const client = row ? storedClient(d, row, row.redirectUri) : null;
  if (tokens && client) {
    try {
      const server = await oauthServer(d);
      if (tokens.refresh_token) await revokeToken(server, client, tokens.refresh_token, "refresh_token", d.fetchFn);
      await revokeToken(server, client, tokens.access_token, "access_token", d.fetchFn);
    } catch {
      // the tokens are forgotten here whatever StockScans answers
    }
  }
  await d.db.execute(sql`update oauth_connections set tokens = null, scope = null, expires_at = null, connected_at = null, refreshed_at = null,
    problem = null, updated_at = now() where provider = ${PROVIDER}`);
}

// ---------------------------------------------------------------- access tokens

const RECONNECT = "StockScans no longer accepts the portal's access (you may have signed out there or withdrawn it). Connect again.";

/**
 * A usable access token. Refreshes happen inside a transaction holding the row's lock, so two pages refreshing at
 * once use one refresh token once (StockScans may refuse a reused one and end the connection). `failed`: a token the
 * MCP server just refused, refreshed unless another request already replaced it.
 */
async function accessToken(d: StockScansDeps, failed: string | null = null): Promise<string> {
  let row: ConnectionRow | null;
  try {
    row = await readRow(d.db);
  } catch (e) {
    if (missingTable(e)) throw new StockScansError("not_ready", "The portal's database is not ready for StockScans yet.");
    throw e;
  }
  if (row?.problem) throw new StockScansError("reconnect", RECONNECT);
  const current = storedTokens(d, row);
  if (!row || !current) throw new StockScansError(row?.tokens ? "reconnect" : "not_connected", row?.tokens ? RECONNECT : "StockScans is not connected yet.");
  const fresh = (r: ConnectionRow, t: StoredTokens) =>
    t.access_token !== failed && (r.expiresAt == null || Date.parse(r.expiresAt) - nowOf(d).getTime() > REFRESH_MARGIN_MS);
  if (fresh(row, current)) return current.access_token;

  // A failure is returned, not thrown, from inside the transaction: a throw would roll back the problem written there.
  const outcome = await d.db.transaction(async (tx): Promise<{ token: string } | { error: StockScansError }> => {
    const txDb = tx as unknown as Db;
    const reconnect = { error: new StockScansError("reconnect", RECONNECT) };
    const locked = await readRow(txDb, true);
    const t = storedTokens(d, locked);
    if (!locked || !t) return reconnect;
    if (fresh(locked, t)) return { token: t.access_token }; // another request refreshed it meanwhile
    if (!t.refresh_token) {
      await markProblem(txDb, "StockScans' access ran out and it gave no way to renew it. Connect again.");
      return reconnect;
    }
    const client = storedClient(d, locked, locked.redirectUri);
    if (!client) return reconnect;
    let server: OAuthServer;
    try {
      server = await oauthServer(d);
    } catch (err) {
      return { error: err as StockScansError };
    }
    try {
      const next = await refreshTokens(server, client, t.refresh_token, d.fetchFn);
      return { token: (await saveTokens(d, txDb, next, "refreshed", t.refresh_token)).access_token };
    } catch (err) {
      if (isInvalidGrant(err)) {
        await markProblem(txDb, RECONNECT);
        return reconnect;
      }
      console.warn("[stockscans] token refresh failed:", (err as Error).message.slice(0, 200));
      return { error: new StockScansError("unavailable", "StockScans could not renew the portal's access just now.") };
    }
  });
  if ("error" in outcome) throw outcome.error;
  return outcome.token;
}

// ---------------------------------------------------------------- reading a company

const recentReads: number[] = [];

/** At most READS_PER_MINUTE reads a minute per server instance, so a burst of clicks stays inside StockScans' limit. */
function takeReadSlot(now: number): boolean {
  while (recentReads.length && now - recentReads[0]! >= 60_000) recentReads.shift();
  if (recentReads.length >= READS_PER_MINUTE) return false;
  recentReads.push(now);
  return true;
}

/** Tests: forget the reads counted so far. */
export function resetReadSlots(): void {
  recentReads.length = 0;
}

const refusedToken = (e: unknown) => e instanceof McpToolError && (e.status === 401 || e.status === 403);

function problemOf(e: unknown): { problem: StockScansProblem; message: string } {
  if (e instanceof StockScansError) return { problem: e.problem, message: e.message };
  const text = e instanceof Error ? e.message : String(e);
  // StockScans' free plan says "You've used today's free StockScans usage. It resets at midnight"
  if (/quota|daily limit|limit (?:reached|exceeded|exhausted)|exhausted|used today'?s|today'?s (?:free )?usage|resets at midnight/i.test(text)) {
    return { problem: "limit", message: "StockScans says today's allowance for your account is used up. It resets at midnight IST." };
  }
  if (e instanceof McpToolError && e.status === 429) {
    return { problem: "busy", message: "StockScans asked the portal to slow down. Wait a minute and try again." };
  }
  if (e instanceof ProviderResponseError && /not found|no compan|unknown|could not (?:find|resolve)/i.test(text)) {
    return { problem: "not_found", message: "StockScans does not list this company." };
  }
  return { problem: "unavailable", message: "StockScans could not be read just now. Try again in a minute." };
}

function makeCaller(d: StockScansDeps, token: string): ToolCaller {
  if (d.caller) return d.caller(token);
  return new McpHttpToolCaller({
    serverId: "stockscans",
    url: mcpUrlOf(d),
    headers: { Authorization: `Bearer ${token}` },
    clientName: "findeependence-portal",
    // a person is waiting: fail within the function's time, retry a dropped connection once
    timeoutMs: 25_000,
    retries: 1,
    limiter: new RateLimiter(4, 3),
  });
}

export interface StoredPrices {
  /** NSE's latest stored close, as traded. */
  price: { close: number; date: string } | null;
  /** Month-end closes adjusted for later splits and bonus issues, for the stock's own P/E history. */
  history: Array<{ date: string; close: number }>;
  actions: ShareAction[];
}

/** The portal's own stored prices for the valuation: about 70 month-end rows and the stock's share actions. */
export async function storedPrices(db: Db, symbol: string): Promise<StoredPrices> {
  const [closes, acts] = await Promise.all([
    rows<{ date: string; close: number }>(db, sql`
      select date::text as "date", close from (
        select distinct on (date_trunc('month', date)) date, close from daily_bars
        where symbol = ${symbol} and series = 'EQ' and date >= current_date - interval '6 years'
        order by date_trunc('month', date), date desc
      ) m order by date`),
    rows<{ exDate: string; actionType: string | null; adjustmentFactor: number | null }>(db, sql`
      select ex_date::text as "exDate", action_type as "actionType", adjustment_factor as "adjustmentFactor"
      from corporate_actions where symbol = ${symbol} and action_type in ('SPLIT', 'BONUS') order by ex_date`),
  ]);
  const actions: ShareAction[] = acts
    .filter((a) => a.adjustmentFactor != null && a.adjustmentFactor > 0 && a.adjustmentFactor !== 1)
    .map((a) => ({ exDate: a.exDate, adjustmentFactor: a.adjustmentFactor!, actionType: a.actionType ?? undefined }));
  const last = closes.at(-1);
  const bars = closes.map((c) => ({ date: c.date, open: c.close, high: c.close, low: c.close, close: c.close, volume: 0 }));
  return {
    price: last ? { close: last.close, date: last.date } : null,
    history: adjustPriceBars(bars, actions).map((b) => ({ date: b.date, close: b.close })),
    actions,
  };
}

const settledError = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? r.reason : null);

/**
 * Reads one company from StockScans for the user, now: latest result, corporate events and the statements behind the
 * portal's fundamental analysis. Nothing read is stored. Never throws: a problem comes back as `ok: false`.
 */
export async function readStockScansCompany(d: StockScansDeps, symbol: string): Promise<StockScansAnswer> {
  const fail = (e: unknown): StockScansAnswer => ({ ok: false, ...problemOf(e) });
  let token: string;
  try {
    token = await accessToken(d);
  } catch (e) {
    return fail(e);
  }
  if (!takeReadSlot(Date.now())) {
    return { ok: false, problem: "busy", message: "Several companies were read from StockScans in the last minute. Wait a minute and try again." };
  }
  const prices = storedPrices(d.db, symbol).catch(() => null);

  const readAll = async (accessTokenValue: string) => {
    const caller = makeCaller(d, accessTokenValue);
    const provider = new StockScansProvider(caller, { now: () => nowOf(d) });
    try {
      return await Promise.allSettled([provider.getFundamentalsBundle(symbol, { parallel: true }), provider.getLatestResult(symbol), provider.getCorporateEvents(symbol)]);
    } finally {
      await caller.close?.().catch(() => undefined);
    }
  };

  let settled = await readAll(token);
  if (settled.every((r) => refusedToken(settledError(r)))) {
    try {
      token = await accessToken(d, token);
    } catch (e) {
      return fail(e);
    }
    settled = await readAll(token);
    if (settled.every((r) => refusedToken(settledError(r)))) {
      await markProblem(d.db, RECONNECT);
      return fail(new StockScansError("reconnect", RECONNECT));
    }
  }
  const [bundleR, resultR, eventsR] = settled;
  if (bundleR.status === "rejected" && resultR.status === "rejected" && eventsR.status === "rejected") {
    console.warn("[stockscans] read failed:", String((bundleR.reason as Error)?.message ?? bundleR.reason).slice(0, 200));
    return fail(bundleR.reason);
  }

  const gaps: string[] = [];
  const stored = await prices;
  let report = null;
  if (bundleR.status === "fulfilled") {
    const { bundle, issues } = bundleR.value;
    for (const i of issues) if (i.code === "FETCH_FAILED") gaps.push(`Part of the company data could not be read (${i.message.split(":")[0]}).`);
    try {
      report = analyzeFundamentals(bundle, {
        price: stored?.price ?? null,
        priceHistory: stored?.history ?? [],
        corporateActions: stored?.actions ?? null,
      });
    } catch (err) {
      console.warn("[stockscans] analysis failed:", (err as Error).message.slice(0, 200));
      gaps.push("The financial statements could not be analysed.");
    }
  } else gaps.push(`The financial statements could not be read (${problemOf(bundleR.reason).message})`);
  if (resultR.status === "rejected") gaps.push("The latest quarterly result could not be read.");
  if (eventsR.status === "rejected") gaps.push("The corporate actions could not be read.");
  if (!stored?.price) gaps.push("No stored NSE close for this stock, so valuation is left out.");

  const result = resultR.status === "fulfilled" ? resultR.value : null;
  const events = eventsR.status === "fulfilled" ? eventsR.value : null;
  return {
    ok: true,
    symbol,
    companyName: report?.companyName ?? result?.companyName ?? events?.companyName ?? null,
    link: result?.link ?? events?.link ?? null,
    readAt: nowOf(d).toISOString(),
    result,
    events,
    report,
    price: stored?.price ?? null,
    gaps,
  };
}
