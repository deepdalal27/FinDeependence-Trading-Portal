/**
 * When a company's fundamentals are read again, shared by every fundamentals source (Upstox, StockScans): holdings,
 * watchlists and the latest BUY calls every 3 days; the rest every 14 days, so new results arrive within two weeks;
 * a company the source has nothing for after 30 days; a failed read after 20 hours. A new reader version reads
 * every company again.
 */
import type { FundamentalRead } from "@fd/db";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const FUNDAMENTALS_REFRESH_DAYS = { focus: 3, other: 14, nothing: 30 } as const;
const FAILED_RETRY_HOURS = 20;

/** Whether a company is due for a read from a fundamentals source, from its last read there. */
export function fundamentalsDue(read: FundamentalRead | undefined, focus: boolean, now: Date, readerVersion: number): boolean {
  if (!read || read.readerVersion !== readerVersion) return true;
  const age = now.getTime() - new Date(read.attemptedAt).getTime();
  switch (read.outcome) {
    case "stored":
    case "kept":
      // an hour's slack, so a daily run a little earlier than yesterday's still counts the day
      return age >= (focus ? FUNDAMENTALS_REFRESH_DAYS.focus : FUNDAMENTALS_REFRESH_DAYS.other) * DAY - HOUR;
    case "no_isin":
    case "no_data":
      return age >= FUNDAMENTALS_REFRESH_DAYS.nothing * DAY;
    default:
      return age >= FAILED_RETRY_HOURS * HOUR;
  }
}

/**
 * The companies due, in reading order: the focus list (in its own order) first, then companies never read (in the
 * universe's order, most traded first), then the rest, longest since their last read first.
 */
export function dueInOrder(
  universe: readonly string[],
  focusList: readonly string[],
  reads: ReadonlyMap<string, FundamentalRead>,
  readerVersion: number,
  now: Date,
  force = false,
): string[] {
  const focus = new Set(focusList);
  const inUniverse = new Set(universe);
  const neverRead = (s: string) => !reads.has(s) || reads.get(s)!.readerVersion !== readerVersion;
  const due = (s: string) => force || fundamentalsDue(reads.get(s), focus.has(s), now, readerVersion);
  return [
    ...focusList.filter((s) => inUniverse.has(s)),
    ...universe.filter((s) => !focus.has(s) && neverRead(s)),
    ...universe.filter((s) => !focus.has(s) && !neverRead(s)).sort((a, b) => reads.get(a)!.attemptedAt.localeCompare(reads.get(b)!.attemptedAt)),
  ].filter(due);
}
