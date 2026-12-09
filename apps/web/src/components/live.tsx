"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { formatInr } from "@fd/core";
import { NA, TONE_TEXT, level, pct, price, toneOf } from "@/lib/format";
import {
  LIVE_POLL_MS,
  MAX_LIVE_SYMBOLS,
  isNewerThanSession,
  liveFreshness,
  liveQueryString,
  placeInPlan,
  pollDelay,
  type LiveIndex,
  type LivePrice,
  type LiveSnapshot,
  type PlanLevels,
} from "@/lib/live";

/**
 * Delayed live prices on top of the end-of-day pages. A `LiveFeed` asks /api/live for what its part of the page
 * shows, once when the page opens and then every minute during the session while the page is visible; the pieces
 * below read what the feeds of the page have brought, and fall back to the stored close when there is nothing newer
 * (before the open, in the evening once the day's closes are loaded, or when NSE's feed is down).
 */

// ---------------------------------------------------------------- the page's live values

interface LiveState {
  quotes: Readonly<Record<string, LivePrice>>;
  indices: Readonly<Record<string, LiveIndex>>;
  /** The feed's message when the last answer said it could not be reached. */
  error: string | null;
}

const EMPTY: LiveState = Object.freeze({ quotes: {}, indices: {}, error: null });
let state: LiveState = EMPTY;
const listeners = new Set<() => void>();

function publish(snapshot: LiveSnapshot) {
  const quotes = { ...state.quotes };
  for (const [s, q] of Object.entries(snapshot.quotes)) quotes[s] = q;
  const indices = { ...state.indices };
  for (const i of snapshot.indices) indices[i.name] = i;
  state = { quotes, indices, error: snapshot.error };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

function useLiveState<T>(select: (s: LiveState) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => select(state),
    () => select(EMPTY),
  );
}

/**
 * Keeps the live values of some stocks and indices up to date while the page is open. Renders nothing; several on
 * one page each ask for their own part.
 */
export function LiveFeed({ symbols = [], indices = [] }: { symbols?: readonly string[]; indices?: readonly string[] }) {
  const query = liveQueryString([...new Set(symbols)].slice(0, MAX_LIVE_SYMBOLS), indices);

  useEffect(() => {
    if (!query) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    let latest: LiveSnapshot | null = null;

    const load = async () => {
      clearTimeout(timer);
      // a hidden page asks again when it is shown
      if (document.visibilityState !== "visible") return;
      asked = Date.now();
      try {
        const res = await fetch(`/api/live?${query}`, { cache: "no-store" });
        if (!res.ok || !(res.headers.get("content-type") ?? "").includes("application/json")) throw new Error(`HTTP ${res.status}`);
        latest = (await res.json()) as LiveSnapshot;
        if (alive) publish(latest);
      } catch {
        // the server could not be asked (offline, or signed out): the page keeps what it shows
      }
      if (alive) timer = setTimeout(load, pollDelay(new Date(), latest));
    };
    const onShow = () => {
      if (document.visibilityState === "visible" && Date.now() - asked > LIVE_POLL_MS - 5_000) void load();
    };

    void load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [query]);

  return null;
}

/** The stock's live price when it is newer than the stored session, else null. */
export function useLiveQuote(symbol: string, session: string | null | undefined): LivePrice | null {
  const q = useLiveState((s) => s.quotes[symbol.toUpperCase()]);
  return q && isNewerThanSession(q.at, session) ? q : null;
}

function useLiveIndex(name: string, session: string | null | undefined): LiveIndex | null {
  const v = useLiveState((s) => s.indices[name]);
  return v && isNewerThanSession(v.at, session) ? v : null;
}

const useFeedError = () => useLiveState((s) => s.error);

// ---------------------------------------------------------------- pieces

const DOT: Record<string, string> = { live: "bg-teal", lagging: "bg-warn", closed: "bg-ink-3", unknown: "bg-ink-3" };

function Dot({ tone }: { tone: string }) {
  return <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${DOT[tone] ?? "bg-ink-3"}`} aria-hidden="true" />;
}

const arrow = (v: number | null) => (v == null ? "" : v > 0 ? "▲ " : v < 0 ? "▼ " : "");
const PLACE_TEXT = { up: "text-up", down: "text-down", hold: "text-ink-2" } as const;
/** "12:28 IST" out of the freshness text, for tight spots. */
const shortTime = (text: string) => text.replace(/[,;].*$/, "");

/**
 * The stock page's line under the header: today's delayed price, the day's range, when NSE published it, and where
 * it sits in each plan. Nothing before the open or once the day's close is stored; a note when the feed is down.
 */
export function LiveQuoteStrip({
  symbol,
  session,
  plans = [],
}: {
  symbol: string;
  session: string | null;
  plans?: ReadonlyArray<{ label: string; levels: PlanLevels }>;
}) {
  return (
    <>
      <LiveFeed symbols={[symbol]} />
      <QuoteStrip symbol={symbol} session={session} plans={plans} />
    </>
  );
}

function QuoteStrip({ symbol, session, plans }: { symbol: string; session: string | null; plans: ReadonlyArray<{ label: string; levels: PlanLevels }> }) {
  const q = useLiveQuote(symbol, session);
  const error = useFeedError();
  if (!q) return error ? <p className="text-xs text-ink-3">Live price not available. {error}</p> : null;
  const fresh = liveFreshness(q.at);
  return (
    <section aria-label="Today's price, delayed" className="rounded-panel border border-line bg-panel px-4 py-3 text-sm sm:px-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-2 text-xs text-ink-2">
          <Dot tone={fresh.tone} />
          Today
        </span>
        <span className="num text-[20px] leading-7 font-semibold text-ink">{price(q.last)}</span>
        <span className={`num font-medium ${TONE_TEXT[toneOf(q.pctChange)]}`}>
          {arrow(q.pctChange)}
          {q.change == null ? NA : level(Math.abs(q.change))} ({pct(q.pctChange)})
        </span>
        {q.low != null && q.high != null ? (
          <span className="num text-xs text-ink-3">
            Day {level(q.low)} to {level(q.high)}
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-ink-3">NSE live feed, {fresh.text}. The chart and the calls use closing prices only.</p>
      {plans.length ? (
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {plans.map((p) => {
            const at = placeInPlan(q.last, p.levels);
            return (
              <li key={p.label}>
                <span className="text-ink-3">{p.label} plan: </span>
                <span className={PLACE_TEXT[at.tone]}>{at.text}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** "Now ₹X (−0.4%): in the entry zone" under a trade plan, when a live price newer than the plan's session exists. */
export function LivePlanLine({ symbol, session, levels }: { symbol: string; session: string | null; levels: PlanLevels }) {
  const q = useLiveQuote(symbol, session);
  if (!q) return null;
  const at = placeInPlan(q.last, levels);
  const fresh = liveFreshness(q.at);
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-xs text-ink-3">
      <Dot tone={fresh.tone} />
      <span>
        Now <span className="num font-medium text-ink">{price(q.last)}</span> <span className={`num ${TONE_TEXT[toneOf(q.pctChange)]}`}>({pct(q.pctChange)})</span>:{" "}
        <span className={PLACE_TEXT[at.tone]}>{at.text}</span>
      </span>
      <span className="num text-2xs">{shortTime(fresh.text)}</span>
    </p>
  );
}

/** An index's level: live when newer than the stored session, else the close. */
export function LiveIndexLevel({ name, session, close }: { name: string; session: string | null; close: number | null }) {
  const v = useLiveIndex(name, session);
  return <>{level(v ? v.last : close)}</>;
}

/** An index's change on the day: NSE's live change when newer than the stored session, else the change of closes. */
export function LiveIndexDay({ name, session, day, plain = false }: { name: string; session: string | null; day: number | null; plain?: boolean }) {
  const v = useLiveIndex(name, session);
  const d = v ? v.pctChange : day;
  return <span className={`num text-sm font-medium ${plain ? "text-ink-2" : TONE_TEXT[toneOf(d)]}`}>{d == null ? NA : `${arrow(d)}${pct(d)}`}</span>;
}

/** The index board's caption: the time of the live values when there are any newer than the closes, else the closes'. */
export function LiveBoardAside({ session, closeLabel }: { session: string | null; closeLabel: string }) {
  const at = useLiveState((s) => Object.values(s.indices).find((i) => isNewerThanSession(i.at, session))?.at ?? null);
  if (!at) return <>{closeLabel}</>;
  const fresh = liveFreshness(at);
  return (
    <span className="inline-flex items-center gap-1.5">
      <Dot tone={fresh.tone} />
      {fresh.tone === "closed" ? `Last ${shortTime(fresh.text)}` : `Live ${shortTime(fresh.text)}`}
    </span>
  );
}

/** A stock's price in a table: the live price, with its time, when newer than the stored session; else `fallback`. */
export function LivePriceCell({ symbol, session, close, fallback }: { symbol: string; session: string | null; close: number | null; fallback?: ReactNode }) {
  const q = useLiveQuote(symbol, session);
  if (!q) return <>{fallback ?? <span className="num font-medium text-ink">{price(close)}</span>}</>;
  const fresh = liveFreshness(q.at);
  return (
    <>
      <span className="num font-medium text-ink">{price(q.last)}</span>
      <span className="flex items-center justify-end gap-1 text-2xs text-ink-3 md:justify-start">
        <Dot tone={fresh.tone} />
        <span className="num">{shortTime(fresh.text)}</span>
      </span>
    </>
  );
}

/** A stock's change on the day: the live change when newer than the stored session, else the change of closes. */
export function LiveDayCell({ symbol, session, dayChangePct }: { symbol: string; session: string | null; dayChangePct: number | null }) {
  const q = useLiveQuote(symbol, session);
  const d = q ? q.pctChange : dayChangePct;
  return <span className={`num ${TONE_TEXT[toneOf(d)]}`}>{pct(d, 1)}</span>;
}

export interface LiveHolding {
  symbol: string;
  shares: number;
  close: number | null;
  stop: number | null;
  target: number | null;
}

/**
 * Today's move of the holdings at live prices: what they are worth now, the change since the previous close, and
 * any stop or target the live price has reached. Shown only while there are live prices newer than the stored
 * session; the tiles and tables stay on closes.
 */
export function LiveHoldingsToday({ holdings, session }: { holdings: readonly LiveHolding[]; session: string | null }) {
  return (
    <>
      <LiveFeed symbols={holdings.map((h) => h.symbol)} />
      <HoldingsToday holdings={holdings} session={session} />
    </>
  );
}

function HoldingsToday({ holdings, session }: { holdings: readonly LiveHolding[]; session: string | null }) {
  const quotes = useLiveState((s) => s.quotes);
  const error = useFeedError();
  const rows = holdings.map((h) => {
    const q = quotes[h.symbol];
    return { h, q: q && isNewerThanSession(q.at, session) ? q : null };
  });
  const priced = rows.filter((r): r is { h: LiveHolding; q: LivePrice } => r.q != null);
  if (!priced.length) return error ? <p className="text-xs text-ink-3">Live prices not available. {error}</p> : null;

  const value = rows.reduce((a, r) => a + r.h.shares * (r.q?.last ?? r.h.close ?? 0), 0);
  const change = priced.reduce((a, r) => a + (r.q.change == null ? 0 : r.h.shares * r.q.change), 0);
  const before = value - change;
  const changePct = before > 0 ? (change / before) * 100 : null;
  const newest =
    priced
      .map((r) => r.q.at)
      .filter((t): t is string => t != null)
      .sort()
      .at(-1) ?? null;
  const fresh = liveFreshness(newest);
  const stopHit = (r: { h: LiveHolding; q: LivePrice }) => r.h.stop != null && r.q.last <= r.h.stop;
  const targetHit = (r: { h: LiveHolding; q: LivePrice }) => r.h.target != null && r.q.last >= r.h.target;
  const flagged = priced.filter((r) => stopHit(r) || targetHit(r));
  const rupees = (v: number) => formatInr(v, 0);

  return (
    <section aria-label="Holdings at today's prices, delayed" className="rounded-panel border border-line bg-panel px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <span className="inline-flex items-center gap-2 text-xs text-ink-2">
          <Dot tone={fresh.tone} />
          Today at NSE&apos;s live prices
        </span>
        <span className="text-sm text-ink-3">
          Holdings <span className="num font-semibold text-ink">{rupees(value)}</span>
        </span>
        <span className="text-sm text-ink-3">
          Since the previous close{" "}
          <span className={`num font-semibold ${TONE_TEXT[toneOf(change)]}`}>
            {change > 0 ? "+" : ""}
            {rupees(change)} ({pct(changePct)})
          </span>
        </span>
      </div>
      <p className="mt-1 text-xs text-ink-3">
        As of {fresh.text}. {priced.length} of {holdings.length} holdings priced
        {priced.length < holdings.length ? ", the rest at their last close" : ""}. The tiles and tables below stay on closing prices.
      </p>
      {flagged.length ? (
        <ul className="mt-2 space-y-0.5 text-xs">
          {flagged.map((r) => (
            <li key={r.h.symbol} className={stopHit(r) ? "text-down" : "text-up"}>
              <span className="font-semibold">{r.h.symbol}</span> at <span className="num">{price(r.q.last)}</span>:{" "}
              {stopHit(r) ? `at or below your stop of ${price(r.h.stop)}` : `at or above your target of ${price(r.h.target)}`}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
