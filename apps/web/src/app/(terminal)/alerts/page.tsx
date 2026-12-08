import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { MarkAllReadButton } from "@/components/forms";
import { Panel } from "@/components/Panel";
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
  CALL: "Change of call",
  REGIME: "Market regime",
  BREAKOUT: "Breakout",
  BREAKDOWN: "Breakdown",
  VOLUME: "Unusual volume",
};

/** The edge of each alert by how much it matters; the most important also say so in words. */
const SEVERITY = {
  2: { edge: "border-l-down", words: "Important" },
  1: { edge: "border-l-gold", words: "Worth a look" },
  0: { edge: "border-l-line-strong", words: "For information" },
} as const;

function sourceText(a: AlertRow): string {
  if (a.source === "HOLDING") return "Your holding";
  if (a.source === "MARKET") return "The market";
  const lists = Array.isArray(a.detail.lists) ? (a.detail.lists as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const one = typeof a.detail.listName === "string" ? [a.detail.listName] : [];
  const names = lists.length ? lists : one;
  return names.length ? `On ${names.join(", ")}` : "Watched";
}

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
    <li className={`border-t border-l-2 border-t-line px-4 py-3 first:border-t-0 ${sev.edge} ${a.read ? "" : "bg-raised/40"}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="sr-only">{sev.words}: </span>
        {a.symbol ? (
          <Link href={stockHref(a.symbol)} className={`text-[15px] leading-5 hover:text-gold ${a.read ? "text-ink-2" : "font-medium text-ink"}`}>
            {a.title}
          </Link>
        ) : (
          <span className={`text-[15px] leading-5 ${a.read ? "text-ink-2" : "font-medium text-ink"}`}>{a.title}</span>
        )}
        {a.severity === 2 ? (
          <span className="text-2xs font-semibold text-down" aria-hidden="true">
            Important
          </span>
        ) : null}
        {a.read ? null : <span className="rounded-full bg-gold-soft px-1.5 text-2xs leading-4 text-gold">New</span>}
      </div>
      <p className="mt-1 text-sm leading-5 text-ink-2">{a.message}</p>
      <p className="mt-1 flex flex-wrap gap-x-3 text-2xs text-ink-3">
        <span>{KIND_LABEL[a.kind] ?? a.kind}</span>
        <span>{sourceText(a)}</span>
        {a.name ? <span>{a.name}</span> : null}
        {a.sentByTelegram ? <span>Sent by Telegram</span> : null}
      </p>
    </li>
  );
}

/** Marks a rule switched off in Settings. */
function Off({ on }: { on: boolean }) {
  return on ? null : <span className="ml-2 rounded-full border border-warn/50 px-1.5 text-2xs leading-4 text-warn">Off</span>;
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
  const allOff = !settings.stopsAndTargets && !settings.watchLevels && !settings.callChanges && !settings.regime && !settings.breakouts && !settings.unusualVolume;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header className="space-y-1">
        <h1 className="text-2xl text-ink">Alerts</h1>
        <p className="text-sm text-ink-2">
          What changed at the close for the stocks you hold and watch, and for the market. The checks run once after each daily data load
          (weekdays after 20:47 IST) on closing prices: nothing watches prices during the session.
        </p>
        <p className="text-xs text-ink-3">
          {runs.checkedAt ? `Last checked ${formatIstTime(runs.checkedAt, true)}. ` : "The checks have not run yet. "}
          {telegramText(runs)}
        </p>
      </header>

      {allOff ? (
        <p role="note" className="panel border-warn/40 px-4 py-3 text-sm text-warn">
          Every alert is switched off in{" "}
          <Link href="/settings#alerts" className="link">
            Settings
          </Link>
          , so the daily load adds none.
        </p>
      ) : null}

      {groups.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-2">
              {unread ? `${unread} new of ${alerts.length}` : `${alerts.length} alert${alerts.length === 1 ? "" : "s"}, all read`}, from the last {ALERT_DAYS} days.
            </p>
            <MarkAllReadButton unread={unread} />
          </div>
          {groups.map(([session, rows]) => (
            <Panel key={session} title={`Close of ${formatDate(session, { weekday: true })}`} aside={`${rows.length} alert${rows.length === 1 ? "" : "s"}`}>
              <ul>
                {rows.map((a) => (
                  <AlertItem key={a.id} a={a} />
                ))}
              </ul>
            </Panel>
          ))}
          <p className="px-1 text-2xs leading-4 text-ink-3">
            A red edge marks what to act on: a stop reached, a holding&apos;s breakdown or downgrade to Reduce, Sell or Avoid, or a bearish
            market. Gold is worth a look; grey is for information. Prices are NSE end-of-day closes, adjusted for splits and bonuses.
          </p>
        </>
      ) : (
        <Panel title="No alerts yet">
          <div className="space-y-2 px-4 pb-4 text-sm text-ink-2">
            <p>
              Alerts come from the stocks in your{" "}
              <Link href="/portfolio" className="link">
                portfolio
              </Link>{" "}
              and{" "}
              <Link href="/watchlists" className="link">
                watchlists
              </Link>
              , and from the market as a whole. Set a stop and a target on a holding, or alert levels on a watched stock, and the next daily
              load checks them.
            </p>
          </div>
        </Panel>
      )}

      <Panel
        title="What is checked"
        aside={
          <Link href="/settings#alerts" className="link">
            Change in Settings
          </Link>
        }
        source="Not covered: company announcements, results and other changes in fundamentals (the portal has no feed of them yet), and moves during the session."
      >
        <dl className="grid gap-x-6 gap-y-3 px-4 pb-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-ink">
              Stops and targets
              <Off on={settings.stopsAndTargets} />
            </dt>
            <dd className="text-ink-2">
              A holding closes at or below the stop, or at or above the target, you set for it. A stop touched during the day that the close
              recovers does not count.
            </dd>
          </div>
          <div>
            <dt className="text-ink">
              Watchlist levels
              <Off on={settings.watchLevels} />
            </dt>
            <dd className="text-ink-2">A watched stock closes at or beyond a level you set for it on a list.</dd>
          </div>
          <div>
            <dt className="text-ink">
              Changes of call
              <Off on={settings.callChanges} />
            </dt>
            <dd className="text-ink-2">
              The call on a stock you hold or watch changes, for example the swing call from Buy to Hold. Changes to or from Insufficient data
              are left out.
            </dd>
          </div>
          <div>
            <dt className="text-ink">
              Market regime
              <Off on={settings.regime} />
            </dt>
            <dd className="text-ink-2">The market turns bullish, sideways or bearish, which changes the calls the portal can make.</dd>
          </div>
          <div>
            <dt className="text-ink">
              Breakouts and breakdowns
              <Off on={settings.breakouts} />
            </dt>
            <dd className="text-ink-2">
              A close beyond the 52-week high or low, or beyond the 20-session high or low on at least 1.5 times the average volume.
            </dd>
          </div>
          <div>
            <dt className="text-ink">
              Unusual volume
              <Off on={settings.unusualVolume} />
            </dt>
            <dd className="text-ink-2">
              A session&apos;s volume at least {settings.volumeMultiple} times its 20-session average, unless the stock broke out the same day.
            </dd>
          </div>
        </dl>
        <p className="px-4 pb-4 text-xs leading-5 text-ink-3">
          To keep the list short, a level alerts once when the close first reaches it, and again only after the close moves back or you change
          the level. A stock with no close for the session is not checked, so no alert comes from an old price.
        </p>
      </Panel>
    </div>
  );
}
