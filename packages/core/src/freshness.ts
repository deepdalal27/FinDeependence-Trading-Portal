import { isWithinRegularSessionHours } from "./time.js";

export type FreshnessStatus =
  | "DELAYED_LIVE" // session is open and data is within the expected 1–3 minute delay budget
  | "LAGGING" // session is open but data is older than the delay budget
  | "LAST_CLOSE" // market closed; data is the last published value
  | "STALE" // older than the staleness limit for its kind
  | "UNKNOWN"; // no exchange timestamp available

export interface Freshness {
  status: FreshnessStatus;
  exchangeTimestamp: string | null;
  retrievedAt: string;
  ageMinutes: number | null;
  label: string;
}

export interface FreshnessPolicy {
  /** Max age of a live snapshot during market hours before it is LAGGING. NSE feed is delayed 1–3 min. */
  liveBudgetMinutes: number;
  /** Max age (any time) before data is STALE. Default covers a long weekend plus a holiday. */
  staleAfterMinutes: number;
}

export const DEFAULT_LIVE_POLICY: FreshnessPolicy = { liveBudgetMinutes: 5, staleAfterMinutes: 4 * 24 * 60 };

/** Classifies a snapshot's freshness. Never calls delayed data "real-time". */
export function classifyFreshness(
  exchangeTimestamp: Date | null,
  retrievedAt: Date,
  now: Date = new Date(),
  policy: FreshnessPolicy = DEFAULT_LIVE_POLICY,
): Freshness {
  const base = { exchangeTimestamp: exchangeTimestamp?.toISOString() ?? null, retrievedAt: retrievedAt.toISOString() };
  if (!exchangeTimestamp) {
    return { ...base, status: "UNKNOWN", ageMinutes: null, label: "No exchange timestamp" };
  }
  const ageMinutes = Math.max(0, (now.getTime() - exchangeTimestamp.getTime()) / 60_000);
  if (ageMinutes > policy.staleAfterMinutes) {
    return { ...base, status: "STALE", ageMinutes, label: `Stale (${Math.round(ageMinutes / 60)} h old)` };
  }
  if (isWithinRegularSessionHours(now)) {
    return ageMinutes <= policy.liveBudgetMinutes
      ? { ...base, status: "DELAYED_LIVE", ageMinutes, label: `Delayed ~${Math.max(1, Math.round(ageMinutes))} min` }
      : { ...base, status: "LAGGING", ageMinutes, label: `Lagging (${Math.round(ageMinutes)} min old)` };
  }
  return { ...base, status: "LAST_CLOSE", ageMinutes, label: "Market closed — last published value" };
}
