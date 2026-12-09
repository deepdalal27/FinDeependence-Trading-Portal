/**
 * Alerts (Phase 8b): what changed at the latest session for the stocks the user holds or watches, and for the
 * market. Checked once after each daily load, on end-of-day closes. The checks during the session, on NSE's delayed
 * live prices, are in live.ts.
 *
 * How noise is kept down:
 * - A level (a holding's stop or target, a watchlist level) alerts when a close first reaches it, then stays quiet
 *   while the close stays there. It alerts again only after the close has moved back, or when the level is changed.
 *   The state of each rule is kept between runs.
 * - Every alert carries a key made of its rule and session, so running twice on one session adds nothing.
 * - A stock with no bar for the session (it did not trade, or its data is late) is not checked, so no alert comes
 *   from an old price.
 * - A break of the 20-session high or low counts only on volume (1.5 times the average); a 52-week high or low
 *   always counts. A breakout already reports its volume, so the same stock is not also reported for volume.
 * - A change of call counts when the call before the session differs from the call after it. First calls and
 *   changes to or from insufficient data are left out.
 */
import { formatInr, formatNumber, type IsoDate } from "@fd/core";
import type { PriceBar } from "../engine.js";
import { findBreakouts, type Breakout } from "../priceaction.js";
import { RECOMMENDATION_LABELS, type Recommendation } from "../signals/signal.js";
import { relativeVolume } from "../volume.js";

export const ALERT_KINDS = ["STOP", "TARGET", "ABOVE", "BELOW", "ENTRY", "CALL", "REGIME", "BREAKOUT", "BREAKDOWN", "VOLUME"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
/** Where the rule comes from: a holding (its stop and target), a watchlist, or the market as a whole. */
export type AlertSource = "HOLDING" | "WATCHLIST" | "MARKET";
/** 2: act on it (a stop reached, a breakdown or downgrade of a holding, a bearish market); 1: worth a look; 0: for information. */
export type AlertSeverity = 0 | 1 | 2;

/** Which alerts are on. The Settings page saves them under the key "alerts". */
export interface AlertSettings {
  /** A holding's close at or below the stop, or at or above the target, the user set for it. */
  stopsAndTargets: boolean;
  /** A watched stock's close at or beyond a level set for it on a list. */
  watchLevels: boolean;
  /** A change of the swing or positional call on a stock held or watched. */
  callChanges: boolean;
  /** The market regime changing, for example from sideways to bearish. */
  regime: boolean;
  /** A close through a 52-week high or low, or through a 20-session high or low on volume, of a stock held or watched. */
  breakouts: boolean;
  /** A session's volume at least `volumeMultiple` times the 20-session average, on a stock held or watched. */
  unusualVolume: boolean;
  volumeMultiple: number;
  /**
   * Also check during the session, on NSE's delayed live prices (live.ts): the stops and targets and the watchlist
   * levels (each where its own switch is on), and a watched stock reaching the entry zone of its buy call.
   */
  duringSession: boolean;
  /** Also send each load's new alerts as a Telegram message, where the bot is set up on GitHub. */
  telegram: boolean;
}

export const DEFAULT_ALERT_SETTINGS: Readonly<AlertSettings> = Object.freeze({
  stopsAndTargets: true,
  watchLevels: true,
  callChanges: true,
  regime: true,
  breakouts: true,
  unusualVolume: true,
  volumeMultiple: 2,
  duringSession: true,
  telegram: true,
});

export const VOLUME_MULTIPLE_RANGE = { min: 1.5, max: 10 } as const;

const SWITCHES = ["stopsAndTargets", "watchLevels", "callChanges", "regime", "breakouts", "unusualVolume", "duringSession", "telegram"] as const;

/** Stored settings (any shape, possibly from an older version) over the defaults; anything invalid keeps its default. */
export function alertSettingsFrom(stored: unknown): AlertSettings {
  const s = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const out: AlertSettings = { ...DEFAULT_ALERT_SETTINGS };
  for (const k of SWITCHES) if (typeof s[k] === "boolean") out[k] = s[k];
  const vm = s.volumeMultiple;
  if (typeof vm === "number" && Number.isFinite(vm) && vm >= VOLUME_MULTIPLE_RANGE.min && vm <= VOLUME_MULTIPLE_RANGE.max) out.volumeMultiple = vm;
  return out;
}

export interface AlertEvent {
  /** The rule and the session: unique, so a repeated run adds nothing. */
  key: string;
  session: IsoDate;
  kind: AlertKind;
  /** Null for the market regime. */
  symbol: string | null;
  source: AlertSource;
  severity: AlertSeverity;
  title: string;
  message: string;
  detail: Record<string, unknown>;
}

/** Whether a level rule's condition held at its last check, and the level it was checked against. */
export interface AlertRuleState {
  key: string;
  active: boolean;
  level: number | null;
}

/** One entry of the signal log for the session (the log can hold more than one per stock and horizon). */
export interface CallLogEntry {
  id: number;
  symbol: string;
  horizon: string;
  previous: string | null;
  recommendation: string;
  /** The change in words, as the signal log keeps it. */
  change?: string | null;
}

export interface AlertInput {
  /** The latest analysed session. */
  session: IsoDate;
  settings: AlertSettings;
  /** Open holdings, with the user's stop and target in today's share terms (null: none set). */
  holdings: ReadonlyArray<{ symbol: string; stop: number | null; target: number | null }>;
  /** Watchlist entries, with their levels in today's share terms (null: none set). */
  watch: ReadonlyArray<{ listId: number; listName: string; symbol: string; above: number | null; below: number | null }>;
  /** Daily bars in today's share terms, oldest first, of every stock held or watched (a year covers the 52-week levels). */
  bars: ReadonlyMap<string, readonly PriceBar[]>;
  /** The signal log's entries for the session, for the stocks held or watched. */
  calls?: readonly CallLogEntry[];
  /** The market regime at the latest analysed session and at the session before it. */
  regime?: { date: IsoDate; label: string; score?: number | null; previous: string | null } | null;
  /** The state of each level rule from the previous run, by key. */
  state?: ReadonlyMap<string, { active: boolean; level: number | null }>;
}

export interface AlertResult {
  /** New alerts, most important first. */
  events: AlertEvent[];
  /** The state of every level rule checked in this run. */
  state: AlertRuleState[];
  /** Every level rule that exists now, checked or not: the state of any other rule can go. */
  ruleKeys: string[];
  /** Stocks held or watched with no bar for the session: not checked. */
  stale: string[];
}

const NOT_A_CALL = "INSUFFICIENT_DATA";
const SEVERE_CALLS = new Set(["REDUCE", "SELL", "AVOID"]);
const KIND_ORDER = new Map<AlertKind, number>(ALERT_KINDS.map((k, i) => [k, i]));
const HORIZON_WORD: Record<string, string> = { SWING: "swing", POSITIONAL: "positional", INVESTMENT: "investment" };
const REGIME_WORD: Record<string, string> = { BULLISH: "bullish", BEARISH: "bearish", SIDEWAYS: "sideways" };
/** What the regime does to the calls (signals: market cap). */
const REGIME_EFFECT: Record<string, string> = {
  BEARISH: "While it is bearish, no stock gets a buy call.",
  SIDEWAYS: "While it is sideways, no stock gets a strong buy call.",
  BULLISH: "The market no longer caps buy calls.",
};

const callLabel = (r: string) => RECOMMENDATION_LABELS[r as Recommendation] ?? r;
/** The signal log's reasons end without a full stop; a message ends with one. */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const sameLevel = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
const pctFrom = (value: number, base: number) => (base > 0 ? ((value - base) / base) * 100 : null);
const signed = (x: number | null, decimals = 1) => (x == null ? "" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${formatNumber(Math.abs(x), decimals)}%`);

export function evaluateAlerts(input: AlertInput): AlertResult {
  const { session, settings } = input;
  const prior = input.state ?? new Map<string, { active: boolean; level: number | null }>();
  const events: AlertEvent[] = [];
  const state: AlertRuleState[] = [];
  const ruleKeys: string[] = [];

  const held = new Set(input.holdings.map((h) => h.symbol));
  const listsOf = new Map<string, string[]>();
  for (const w of input.watch) listsOf.set(w.symbol, [...(listsOf.get(w.symbol) ?? []), w.listName]);
  const subjects = [...new Set([...held, ...listsOf.keys()])].sort();
  const sourceOf = (symbol: string): AlertSource => (held.has(symbol) ? "HOLDING" : "WATCHLIST");
  const where = (symbol: string) => (held.has(symbol) ? {} : { lists: [...new Set(listsOf.get(symbol) ?? [])] });

  /** The stock's bars when its last one is the session's, else null (not checked). */
  const today = new Map<string, readonly PriceBar[]>();
  const stale: string[] = [];
  for (const s of subjects) {
    const bars = input.bars.get(s);
    if (bars?.length && bars.at(-1)!.date === session) today.set(s, bars);
    else stale.push(s);
  }
  const closeOf = (s: string) => today.get(s)!.at(-1)!.close;
  const prevCloseOf = (s: string) => today.get(s)!.at(-2)?.close ?? null;

  /** Records the rule's state and says whether the close has newly reached the level. */
  const reachedNow = (key: string, reached: boolean, level: number): boolean => {
    const before = prior.get(key);
    state.push({ key, active: reached, level });
    return reached && !(before?.active && sameLevel(before.level, level));
  };

  // ---- a holding's stop and target
  for (const h of input.holdings) {
    const rules = [
      { kind: "STOP" as const, level: h.stop },
      { kind: "TARGET" as const, level: h.target },
    ];
    for (const r of rules) {
      if (r.level == null || !(r.level > 0)) continue;
      const key = `${r.kind}:${h.symbol}`;
      ruleKeys.push(key);
      if (!settings.stopsAndTargets || !today.has(h.symbol)) continue;
      const close = closeOf(h.symbol);
      const reached = r.kind === "STOP" ? close <= r.level : close >= r.level;
      if (!reachedNow(key, reached, r.level)) continue;
      const away = pctFrom(close, r.level);
      events.push({
        key: `${key}:${session}`, session, kind: r.kind, symbol: h.symbol, source: "HOLDING",
        severity: r.kind === "STOP" ? 2 : 1,
        title: r.kind === "STOP" ? `${h.symbol} closed at or below your stop` : `${h.symbol} reached your target`,
        message: r.kind === "STOP"
          ? `Closed at ${formatInr(close)}, at or below your stop of ${formatInr(r.level)}${away != null && away < 0 ? ` (${signed(away)})` : ""}.`
          : `Closed at ${formatInr(close)}, at or above your target of ${formatInr(r.level)}${away != null && away > 0 ? ` (${signed(away)})` : ""}.`,
        detail: { close, level: r.level, prevClose: prevCloseOf(h.symbol) },
      });
    }
  }

  // ---- a watchlist's levels
  for (const w of input.watch) {
    const rules = [
      { kind: "ABOVE" as const, level: w.above },
      { kind: "BELOW" as const, level: w.below },
    ];
    for (const r of rules) {
      if (r.level == null || !(r.level > 0)) continue;
      const key = `${r.kind}:${w.listId}:${w.symbol}`;
      ruleKeys.push(key);
      if (!settings.watchLevels || !today.has(w.symbol)) continue;
      const close = closeOf(w.symbol);
      const reached = r.kind === "ABOVE" ? close >= r.level : close <= r.level;
      if (!reachedNow(key, reached, r.level)) continue;
      events.push({
        key: `${key}:${session}`, session, kind: r.kind, symbol: w.symbol, source: "WATCHLIST", severity: 1,
        title: r.kind === "ABOVE" ? `${w.symbol} rose to your alert level` : `${w.symbol} fell to your alert level`,
        message: `Closed at ${formatInr(close)}, at or ${r.kind === "ABOVE" ? "above" : "below"} your level of ${formatInr(r.level)} on ${w.listName}.`,
        detail: { close, level: r.level, prevClose: prevCloseOf(w.symbol), listId: w.listId, listName: w.listName },
      });
    }
  }

  // ---- changes of call: the call before the session's first entry against the session's last one
  if (settings.callChanges && input.calls?.length) {
    const groups = new Map<string, CallLogEntry[]>();
    for (const c of input.calls) {
      if (!held.has(c.symbol) && !listsOf.has(c.symbol)) continue;
      const k = `${c.symbol}\u0000${c.horizon}`;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    for (const list of groups.values()) {
      const ordered = [...list].sort((a, b) => a.id - b.id);
      const first = ordered[0]!;
      const last = ordered.at(-1)!;
      const from = first.previous;
      const to = last.recommendation;
      if (from == null || from === to || from === NOT_A_CALL || to === NOT_A_CALL) continue;
      const source = sourceOf(last.symbol);
      const horizon = HORIZON_WORD[last.horizon] ?? last.horizon.toLowerCase();
      events.push({
        key: `CALL:${last.horizon}:${last.symbol}:${session}`, session, kind: "CALL", symbol: last.symbol, source,
        severity: source === "HOLDING" && SEVERE_CALLS.has(to) ? 2 : 1,
        title: `${last.symbol}: ${horizon} call changed from ${callLabel(from).toLowerCase()} to ${callLabel(to).toLowerCase()}`,
        message: last.change?.trim() ? sentence(last.change.trim()) : `The ${horizon} call changed from ${callLabel(from)} to ${callLabel(to)}.`,
        detail: { horizon: last.horizon, previous: from, recommendation: to, ...where(last.symbol) },
      });
    }
  }

  // ---- the market regime
  const g = input.regime;
  if (settings.regime && g && g.date === session && g.previous && g.previous !== g.label && g.previous !== NOT_A_CALL && g.label !== NOT_A_CALL) {
    const word = REGIME_WORD[g.label] ?? g.label.toLowerCase();
    events.push({
      key: `REGIME:${session}`, session, kind: "REGIME", symbol: null, source: "MARKET",
      severity: g.label === "BEARISH" ? 2 : 1,
      title: `Market regime turned ${word}`,
      message: `The market regime (Nifty 50's trend and breadth) changed from ${REGIME_WORD[g.previous] ?? g.previous.toLowerCase()} to ${word}${g.score != null ? `, score ${formatNumber(g.score, 0)}` : ""}. ${REGIME_EFFECT[g.label] ?? ""}`.trim(),
      detail: { label: g.label, previous: g.previous, score: g.score ?? null },
    });
  }

  // ---- breakouts, breakdowns and unusual volume of the stocks held or watched
  if (settings.breakouts || settings.unusualVolume) {
    for (const [symbol, bars] of today) {
      const n = bars.length;
      const close = bars[n - 1]!.close;
      const prev = n >= 2 ? bars[n - 2]!.close : null;
      const dayChange = prev != null ? pctFrom(close, prev) : null;
      const source = sourceOf(symbol);
      let broke = false;
      if (settings.breakouts && n >= 22) {
        const breaks = findBreakouts(bars).filter((b) => b.index === n - 1 && (b.against === "52w" || b.volumeConfirmed === true));
        for (const direction of ["up", "down"] as const) {
          const mine = breaks.filter((b) => b.direction === direction);
          const b: Breakout | undefined = mine.find((x) => x.against === "52w") ?? mine[0];
          if (!b) continue;
          broke = true;
          const up = direction === "up";
          const what = b.against === "52w" ? `52-week ${up ? "high" : "low"}` : `20-session ${up ? "high" : "low"}`;
          const volume = b.volumeRatio == null ? "" : b.volumeConfirmed ? `, on ${formatNumber(b.volumeRatio, 1)} times its average volume` : `, on ${formatNumber(b.volumeRatio, 1)} times its average volume (light for a breakout)`;
          events.push({
            key: `${up ? "BREAKOUT" : "BREAKDOWN"}:${symbol}:${session}`, session, kind: up ? "BREAKOUT" : "BREAKDOWN", symbol, source,
            severity: !up && source === "HOLDING" ? 2 : 1,
            title: `${symbol} ${up ? "broke out above" : "broke down below"} its ${what}`,
            message: `Closed at ${formatInr(close)} ${up ? "above" : "below"} ${formatInr(b.level)}${volume}${dayChange != null ? `; ${signed(dayChange)} on the day` : ""}.`,
            detail: { close, level: b.level, against: b.against, volumeRatio: b.volumeRatio, prevClose: prev, ...where(symbol) },
          });
        }
      }
      if (settings.unusualVolume && !broke && n >= 21) {
        const rv = relativeVolume(bars.map((x) => x.volume), 20)[n - 1];
        if (rv != null && Number.isFinite(rv) && rv >= settings.volumeMultiple) {
          events.push({
            key: `VOLUME:${symbol}:${session}`, session, kind: "VOLUME", symbol, source,
            severity: source === "HOLDING" ? 1 : 0,
            title: `${symbol} traded ${formatNumber(rv, 1)} times its usual volume`,
            message: `Closed at ${formatInr(close)}${dayChange != null ? `, ${signed(dayChange)} on the day` : ""}, on ${formatNumber(rv, 1)} times the average volume of the previous 20 sessions.`,
            detail: { close, volumeRatio: rv, prevClose: prev, ...where(symbol) },
          });
        }
      }
    }
  }

  events.sort(compareAlerts);
  return { events, state, ruleKeys, stale };
}

const SOURCE_ORDER: Record<AlertSource, number> = { HOLDING: 0, MARKET: 1, WATCHLIST: 2 };

/** Most important first: by severity, then holdings before the market before watchlists, then by kind and stock. */
export function compareAlerts(a: AlertEvent, b: AlertEvent): number {
  return (
    b.severity - a.severity ||
    SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
    KIND_ORDER.get(a.kind)! - KIND_ORDER.get(b.kind)! ||
    (a.symbol ?? "").localeCompare(b.symbol ?? "")
  );
}
