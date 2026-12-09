import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { MarkAllReadButton } from "@/components/forms";
import { CautionIcon } from "@/components/icons";
import { PageHeader, Panel } from "@/components/Panel";
import { NoDatabase, UserTablesMissing } from "@/components/states";
import { formatDate, formatIstTime } from "@/lib/format";
import { ALERT_DAYS, alertTablesReady, getAlertRuns, getAlertSettings, getAlerts, type AlertRow, type AlertRuns } from "@/lib/server/alerts";
import { getDb } from "@/lib/server/db";

export const metadata: Metadata = { title: "Alerts" };
// The user's own alerts, and whether they are read: read on every visit, never cached.
export const dynamic = "force-dynamic";

const stockHref = (symbol: string) => `/stock/${encodeURIComponent(symbol)}` as Route;

const KIND_LABEL: Record<string, string> = {
  STOP: "Stop",
  TARGET: "Target",
  ABOVE: "Level above",
  BELOW: "Level below",
  ENTRY: "Entry zone",
  CALL: "Change of call",
  REGIME: "Market regime",
  BREAKOUT: "Breakout",
  BREAKDOWN: "Breakdown",
  VOLUME: "Unusual volume",
};

/** The edge of each alert by how much it matters; the most important also say so in words. */
const SEVERITY = {
  2: { edge: "bg-down", words: "Important" },
  1: { edge: "bg-gold", words: "Worth a look" },
  0: { edge: "bg-line-strong", words: "For information" },
} as const;

function sourceText(a: AlertRow): string {
  if (a.source === "HOLDING") return "Your holding";
  if (a.source === "MARKET") return "The market";
  const lists = Array.isArray(a.detail.lists) ? (a.detail.lists as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const one = typeof a.detail.listName === "string" ? [a.detail.listName] : [];
  const names = lists.length ? lists : one;
  return names.length ? `On ${names.join(", ")}` : "Watched";
}

/** Made during the session at NSE's live price, not at the close. */
const isLive = (a: AlertRow) => a.detail.live === true;

function telegramText(r: AlertRuns): string {
  switch (r.telegram) {
    case "sent":
      return `Telegram: the last load's alerts were sent at ${formatIstTime(r.lastSentAt ?? r.telegramAt, true)}.`;
    case "nothing new":
      return `Telegram: nothing new to send after the last load${r.lastSentAt ? `; the last message went at ${formatIstTime(r.lastSentAt, true)}` : ""}.`;
    case "off":
      return "Telegram: off in Settings.";
    case "not set up":
      return "Telegram: not set up. The bot's token and chat id go in the repository's GitHub secrets (docs/WEB.md, Alerts).";
    case "failed":
      return `Telegram: the last message could not be sent (${formatIstTime(r.telegramAt, true)}); the next load tries again. If it keeps failing, check the bot's two secrets on GitHub.`;
    default:
      return "Telegram: has not run yet.";
  }
}

function AlertItem({ a }: { a: AlertRow }) {
  const sev = SEVERITY[a.severity] ?? SEVERITY[0];
  return (
    <li className={`relative border-t border-line py-3.5 pr-4 pl-5 first:border-t-0 sm:pr-5 sm:pl-6 ${a.read ? "" : "bg-raised/35"}`}>
      <span aria-hidden="true" className={`absolute top-3.5 bottom-3.5 left-0 w-[3px] rounded-r-full ${sev.edge}`} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="sr-only">{sev.words}: </span>
        {a.symbol ? (
          <Link href={stockHref(a.symbol)} className={`text-[15px] leading-5 transition-colors hover:text-gold ${a.read ? "text-ink-2" : "font-semibold text-ink"}`}>
            {a.title}
          </Link>
        ) : (
          <span className={`text-[15px] leading-5 ${a.read ? "text-ink-2" : "font-semibold text-ink"}`}>{a.title}</span>
        )}
        {a.severity === 2 ? (
          <span className="rounded-full bg-down-soft px-2 text-2xs leading-[18px] font-semibold text-down" aria-hidden="true">
            Important
          </span>
        ) : null}
        {a.read ? null : <span className="rounded-full bg-gold-soft px-2 text-2xs leading-[18px] font-semibold text-gold">New</span>}
      </div>
      <p className="mt-1 text-sm leading-5 text-ink-2">{a.message}</p>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-ink-3">
        <span className="rounded-full border border-line-strong px-2 leading-[18px] text-ink-2">{KIND_LABEL[a.kind] ?? a.kind}</span>
        {isLive(a) ? <span>During the session</span> : null}
        <span>{sourceText(a)}</span>
        {a.name ? <span>{a.name}</span> : null}
        {a.sentByTelegram ? <span>Sent by Telegram</span> : null}
      </p>
    </li>
  );
}

/** Marks a rule switched off in Settings. */
function Off({ on }: { on: boolean }) {
  return on ? null : <span className="ml-2 rounded-full border border-warn/50 bg-warn-soft px-2 text-2xs leading-[18px] text-warn">Off</span>;
}

function bySession(rows: AlertRow[]): Array<[string, AlertRow[]]> {
  const groups = new Map<string, AlertRow[]>();
  for (const r of rows) groups.set(r.session, [...(groups.get(r.session) ?? []), r]);
  return [...groups];
}

export default async function AlertsPage() {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await alertTablesReady(db))) return <UserTablesMissing page="alerts" />;
  const [alerts, runs, { settings }] = await Promise.all([getAlerts(db), getAlertRuns(db), getAlertSettings(db)]);
  const unread = alerts.filter((a) => !a.read).length;
  const groups = bySession(alerts);
  const allOff =
    !settings.stopsAndTargets && !settings.watchLevels && !settings.callChanges && !settings.regime && !settings.breakouts && !settings.unusualVolume && !settings.duringSession;

  return (
    <div className="max-w-4xl space-y-4 lg:space-y-5">
      <PageHeader
        className="mb-2!"
        title="Alerts"
        lede="What changed for the stocks you hold and watch, and for the market. Checked each weekday after 20:47 IST on closing prices and, unless switched off in Settings, about every 15 minutes in market hours on NSE's live prices, delayed 1–3 minutes."
      />
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
        <span className="inline-flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${runs.checkedAt ? "bg-teal" : "bg-ink-3"}`} aria-hidden="true" />
          {runs.checkedAt ? `End of day: last checked ${formatIstTime(runs.checkedAt, true)}.` : "The checks have not run yet."}
        </span>
        {settings.duringSession ? (
          <span>{runs.liveCheckedAt ? `During the session: last checked ${formatIstTime(runs.liveCheckedAt, true)}.` : "During the session: not checked yet."}</span>
        ) : null}
        <span>{telegramText(runs)}</span>
      </p>

      {allOff ? (
        <p role="note" className="flex gap-2.5 rounded-panel border border-warn/35 bg-warn-soft px-4 py-3 text-sm text-warn sm:px-5">
          <CautionIcon className="mt-[3px]" />
          <span>
          Every alert is switched off in{" "}
          <Link href="/settings#alerts" className="link">
            Settings
          </Link>
          , so no check adds any.
          </span>
        </p>
      ) : null}

      {groups.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[15px] text-ink-2">
              {unread ? `${unread} new of ${alerts.length}` : `${alerts.length} alert${alerts.length === 1 ? "" : "s"}, all read`}, from the last {ALERT_DAYS} days.
            </p>
            <MarkAllReadButton unread={unread} />
          </div>
          {groups.map(([session, rows]) => (
            <Panel
              key={session}
              title={rows.some(isLive) ? formatDate(session, { weekday: true }) : `Close of ${formatDate(session, { weekday: true })}`}
              aside={`${rows.length} alert${rows.length === 1 ? "" : "s"}`}
            >
              <ul>
                {rows.map((a) => (
                  <AlertItem key={a.id} a={a} />
                ))}
              </ul>
            </Panel>
          ))}
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-2xs text-ink-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-[3px] rounded-full bg-down" aria-hidden="true" />
              Red: act on it (a stop reached, a holding&apos;s breakdown or downgrade to Reduce, Sell or Avoid, or a bearish market)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-[3px] rounded-full bg-gold" aria-hidden="true" />
              Gold: worth a look
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-[3px] rounded-full bg-line-strong" aria-hidden="true" />
              Grey: for information
            </span>
            <span>
              Prices are NSE end-of-day closes, adjusted for splits and bonuses; alerts during the session use NSE&apos;s live prices, delayed 1–3
              minutes.
            </span>
          </p>
        </>
      ) : (
        <Panel title="No alerts yet">
          <div className="space-y-2 px-4 pb-5 text-sm text-ink-2 sm:px-5">
            <p>
              Alerts come from the stocks in your{" "}
              <Link href="/portfolio" className="link">
                portfolio
              </Link>{" "}
              and{" "}
              <Link href="/watchlists" className="link">
                watchlists
              </Link>
              , and from the market as a whole. Set a stop and a target on a holding, or alert levels on a watched stock, and the next check
              looks at them. Add a trade idea to a watchlist to hear when its price reaches the entry zone.
            </p>
          </div>
        </Panel>
      )}

      <Panel
        title="What is checked"
        lede="Seven kinds of alert. Six have their own switch in Settings; entry zones come with the checks during the session."
        aside={
          <Link href="/settings#alerts" className="link">
            Change in Settings
          </Link>
        }
        source="Not covered yet: company announcements, new results and other changes in fundamentals. During the session only stops, targets, watchlist levels and entry zones are checked."
      >
        <dl className="grid gap-x-8 gap-y-4 px-4 pb-4 text-sm sm:grid-cols-2 sm:px-5">
          <div>
            <dt className="font-medium text-ink">
              Stops and targets
              <Off on={settings.stopsAndTargets} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              A holding closes at or below the stop, or at or above the target, you set for it. During the session, the live price reaching
              either one alerts as well.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Watchlist levels
              <Off on={settings.watchLevels} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              A watched stock closes at or beyond a level you set for it on a list, or its live price reaches one during the session.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Changes of call
              <Off on={settings.callChanges} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              The call on a stock you hold or watch changes, for example the swing call from Buy to Hold. Changes to or from Insufficient data
              are left out.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Market regime
              <Off on={settings.regime} />
            </dt>
            <dd className="mt-0.5 text-ink-2">The market turns bullish, sideways or bearish, which changes the calls the portal can make.</dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Breakouts and breakdowns
              <Off on={settings.breakouts} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              A close beyond the 52-week high or low, or beyond the 20-session high or low on at least 1.5 times the average volume.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Unusual volume
              <Off on={settings.unusualVolume} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              A session&apos;s volume at least {settings.volumeMultiple} times its 20-session average, unless the stock broke out the same day.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-ink">
              Entry zones
              <Off on={settings.duringSession} />
            </dt>
            <dd className="mt-0.5 text-ink-2">
              During the session, a stock on your watchlists that you do not hold reaches the entry zone of its swing or positional buy call.
            </dd>
          </div>
        </dl>
        <p className="px-4 pb-5 text-xs leading-5 text-ink-3 sm:px-5">
          To keep the list short, a level alerts once when the close first reaches it, and again only after the close moves back or you change
          the level. A stock with no close for the session is not checked, so no alert comes from an old price. During the session, checks run
          about every 15 minutes from 09:22 to 15:22 IST on weekdays (GitHub can start one a few minutes late), each rule alerts at most once a
          day, and only for a level the price reaches that day: one the previous close was already beyond was covered at the close.
        </p>
      </Panel>
    </div>
  );
}
