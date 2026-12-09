import Link from "next/link";
import type { RegimeNow, Status } from "@/lib/server/queries";
import { REGIME_LABEL, REGIME_MEANS, REGIME_TONE, daysSince, formatDate, formatIstTime, score, type Tone } from "@/lib/format";
import { STALE_DAYS } from "@/lib/risks";
import { LogoCompact } from "./Logo";
import { StockSearch } from "./StockSearch";
import { ThemeMenu } from "./ThemeMenu";
import { Term } from "./Term";
import { MoodGlyph, NavIcon } from "./icons";
import { badge } from "@/lib/nav";
import { HideOnPath } from "./HideOnPath";

const MOOD_CHIP: Record<Tone, string> = {
  up: "border-up/35 bg-up-soft text-up",
  down: "border-down/35 bg-down-soft text-down",
  hold: "border-line-strong bg-hold-soft text-ink-2",
  warn: "border-warn/35 bg-warn-soft text-warn",
  muted: "border-line-strong bg-raised text-ink-3",
};

function Freshness({ status, builtAt }: { status: Status | null; builtAt: Date }) {
  const session = status?.session ?? null;
  if (!session) return <span className="text-xs text-ink-3">No data loaded yet</span>;
  const stale = daysSince(session, builtAt) > STALE_DAYS;
  return (
    <Term
      k={stale ? "stale" : "endOfDay"}
      bare
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs whitespace-nowrap transition-colors hover:border-gold/60 ${
        stale ? "border-down/40 bg-down-soft text-down" : "border-line bg-transparent text-ink-2"
      }`}
      extra={
        <>
          Prices up to the close of {formatDate(session, { weekday: true })}. Analysed {formatIstTime(status?.analyticsAt, true)}; this page was built{" "}
          {formatIstTime(builtAt)}.
        </>
      }
    >
      <span className={`h-1.5 w-1.5 rounded-full ${stale ? "bg-down" : "bg-teal"}`} aria-hidden="true" />
      <span>{stale ? "Stale data:" : "Close of"}</span>
      <span className="num font-medium text-ink">{formatDate(session, { weekday: true, year: false })}</span>
    </Term>
  );
}

function Mood({ regime }: { regime: RegimeNow }) {
  const tone = REGIME_TONE[regime.label] ?? "muted";
  return (
    <Term
      k="regime"
      bare
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors hover:brightness-110 ${MOOD_CHIP[tone]}`}
      extra={
        <>
          Now: {REGIME_LABEL[regime.label] ?? regime.label}, score {score(regime.score)} of 100
          {regime.since ? `, since ${formatDate(regime.since)}` : ""}. {REGIME_MEANS[regime.label] ?? ""}
        </>
      }
    >
      <MoodGlyph label={regime.label} />
      <span>{REGIME_LABEL[regime.label] ?? regime.label}</span>
      <span className="num opacity-80">{score(regime.score)}</span>
    </Term>
  );
}

/**
 * The bar over every page: search, how old the data is, the market mood, the theme and unread alerts. On a phone it
 * carries the logo, and the data's date and the mood move to a line under it (not on Today, whose headline already
 * says both).
 */
export function TopBar({ status, regime, builtAt, alerts = null }: { status: Status | null; regime: RegimeNow | null; builtAt: Date; alerts?: number | null }) {
  return (
    <>
      <header className="sticky top-0 z-20 border-b border-line bg-bg/88 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="flex h-14 items-center gap-2 px-3 sm:px-4 lg:h-16 lg:gap-3 lg:px-8">
          <Link href="/" className="order-1 -ml-0.5 rounded-md lg:hidden" aria-label="FinDeependence: today">
            <LogoCompact height={38} />
          </Link>
          <span className="order-2 flex-1 lg:hidden" />
          <div className="order-3 lg:order-2 lg:flex-1">
            <StockSearch />
          </div>
          <div className="order-4 hidden items-center gap-2 lg:flex">
            <Freshness status={status} builtAt={builtAt} />
            {regime ? <Mood regime={regime} /> : null}
          </div>
          <div className="order-5">
            <ThemeMenu />
          </div>
          <Link
            href="/alerts"
            className="relative order-6 grid h-10 w-10 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-raised hover:text-ink"
            aria-label={alerts ? `Alerts: ${alerts} new` : "Alerts"}
          >
            <NavIcon name="alerts" size={21} />
            {alerts ? (
              <span className="num absolute top-1 right-0.5 min-w-[18px] rounded-full bg-gold-fill px-1 text-center text-[11px] leading-[18px] font-semibold text-on-gold ring-2 ring-bg" data-unread={alerts}>
                {badge(alerts)}
              </span>
            ) : null}
          </Link>
        </div>
        <div className="h-px bg-gradient-to-r from-teal/45 via-leaf/30 to-transparent" aria-hidden="true" />
      </header>
      <HideOnPath path="/">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 sm:px-4 lg:hidden">
          <Freshness status={status} builtAt={builtAt} />
          {regime ? <Mood regime={regime} /> : null}
        </div>
      </HideOnPath>
    </>
  );
}

export function DevDataBanner() {
  return (
    <div role="note" className="flex items-start gap-2.5 border-b border-warn/30 bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn sm:px-4 lg:px-8">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="mt-0.5 shrink-0">
        <path d="M8 1.8 14.6 13.6H1.4z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M8 6.2v3.4M8 11.4v.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <span>Development data: made-up stocks and prices for building the app. Nothing here is market data.</span>
    </div>
  );
}
