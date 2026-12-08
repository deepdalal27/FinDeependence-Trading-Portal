import Link from "next/link";
import type { RegimeNow, Status } from "@/lib/server/queries";
import { REGIME_LABEL, REGIME_TONE, TONE_TEXT, daysSince, formatDate, formatIstTime, score } from "@/lib/format";
import { Wordmark } from "./Logo";

/** Data older than this many calendar days is flagged stale (a long weekend plus a holiday stays fresh). */
const STALE_DAYS = 4;

/**
 * What the pages show and how old it is: the session analysed (end of day, never live), the market regime on it,
 * when the analytics ran, and when this page was built (pages are rebuilt at most hourly, and after each data load).
 * Unread alerts get a link to the Alerts page.
 */
export function StatusBar({ status, regime, builtAt, alerts = null }: { status: Status | null; regime: RegimeNow | null; builtAt: Date; alerts?: number | null }) {
  const session = status?.session ?? null;
  const stale = session != null && daysSince(session, builtAt) > STALE_DAYS;
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-bg/92 backdrop-blur">
      <div className="flex min-h-12 flex-wrap items-center gap-x-5 gap-y-1 px-3 py-2 text-[13px] sm:px-4 lg:px-6">
        <span className="lg:hidden">
          <Wordmark />
        </span>
        {session ? (
          <span className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${stale ? "bg-down" : "bg-ink-3"}`} aria-hidden="true" />
            <span className="text-ink-3">{stale ? "Stale:" : "End of day"}</span>
            <span className="num text-ink">{formatDate(session, { weekday: true })}</span>
          </span>
        ) : (
          <span className="text-ink-3">No data loaded</span>
        )}
        {regime ? (
          <span className="flex items-center gap-1.5">
            <span className="text-ink-3">Market</span>
            <span className={`font-medium ${TONE_TEXT[REGIME_TONE[regime.label] ?? "muted"]}`}>{REGIME_LABEL[regime.label] ?? regime.label}</span>
            <span className="num text-ink-2">{score(regime.score)}</span>
          </span>
        ) : null}
        {status?.analyticsAt ? (
          <span className="hidden text-ink-3 md:inline">
            Analysed <span className="num text-ink-2">{formatIstTime(status.analyticsAt, true)}</span>
          </span>
        ) : null}
        <span className="ml-auto hidden text-ink-3 xl:inline">
          Page built <span className="num text-ink-2">{formatIstTime(builtAt)}</span>
        </span>
        {alerts ? (
          <Link href="/alerts" className="ml-auto rounded-full border border-gold/50 bg-gold-soft px-2.5 py-0.5 text-xs text-gold hover:border-gold xl:ml-0">
            <span className="num">{alerts > 99 ? "99+" : alerts}</span> new alert{alerts === 1 ? "" : "s"}
          </Link>
        ) : null}
      </div>
    </header>
  );
}

export function DevDataBanner() {
  return (
    <div role="note" className="border-b border-warn/40 bg-warn/10 px-3 py-2 text-[13px] text-warn sm:px-4 lg:px-6">
      Development data: made-up stocks and prices for building the app. Nothing here is market data.
    </div>
  );
}
