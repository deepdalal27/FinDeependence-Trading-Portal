import type { Metadata } from "next";
import Link from "next/link";
import { DEFAULT_ALERT_SETTINGS, DEFAULT_RISK_SETTINGS, VOLUME_MULTIPLE_RANGE, type AlertSettings, type RiskSettings } from "@fd/quant";
import { AlertSettingsForm, ResetRiskButton, RiskSettingsForm, type AlertSwitch, type RiskField } from "@/components/forms";
import { PageHeader, Panel } from "@/components/Panel";
import { NoDatabase, UserTablesMissing } from "@/components/states";
import { ThemeChoices } from "@/components/ThemeMenu";
import { formatIstTime } from "@/lib/format";
import { getAlertRuns, getAlertSettings, type AlertRuns } from "@/lib/server/alerts";
import { getDb } from "@/lib/server/db";
import { getRiskSettings, userTablesReady } from "@/lib/server/userdata";

export const metadata: Metadata = { title: "Settings" };
// The user's own data: read on every visit, never cached.
export const dynamic = "force-dynamic";

const FIELDS: Array<Omit<RiskField, "value" | "fallback"> & { name: keyof RiskSettings }> = [
  { name: "capital", label: "Trading capital", unit: "₹", hint: "The money set aside for trading: the portfolio's cash starts from it." },
  { name: "maxPositionPct", label: "Largest position", unit: "% of total", hint: "A holding above this is reported." },
  { name: "maxSectorPct", label: "Largest sector", unit: "% of total", hint: "A sector above this is reported." },
  { name: "maxOpenRiskPct", label: "Total risk to stops", unit: "% of total", hint: "Loss if every holding fell to its stop." },
  { name: "dailyLossLimitPct", label: "Daily loss limit", unit: "%", hint: "A fall of the total value in one session at or above this is reported." },
  { name: "maxDrawdownPct", label: "Drawdown limit", unit: "%", hint: "A fall from the highest total value at or above this is reported." },
  { name: "highCorrelation", label: "High correlation", unit: "0 to 1", hint: "Pairs of holdings whose daily returns move together this much are reported." },
];

type Switch = keyof Omit<AlertSettings, "volumeMultiple">;

const SWITCHES: Array<{ name: Switch; label: string; hint: string }> = [
  { name: "stopsAndTargets", label: "Stops and targets of your holdings", hint: "A close at or below the stop, or at or above the target, set on the Portfolio page." },
  { name: "watchLevels", label: "Levels on your watchlists", hint: "A close at or beyond the levels set on a watched stock." },
  { name: "callChanges", label: "Changes of call", hint: "The call on a stock you hold or watch changes, for example from Buy to Hold." },
  { name: "regime", label: "Market mood", hint: "The market turns to an uptrend, sideways or a downtrend (bullish, sideways or bearish)." },
  { name: "breakouts", label: "Breakouts and breakdowns", hint: "A close beyond the 52-week high or low, or the 20-session high or low on 1.5 times the average volume." },
];

function liveHint(r: AlertRuns): string {
  const base =
    "About every 15 minutes from 09:22 to 15:22 IST on weekdays, at NSE's live prices (delayed 1–3 minutes): your stops and targets, your watchlist levels, and a watched stock reaching the entry zone of its buy call. GitHub can start a check a few minutes late.";
  return r.liveCheckedAt ? `${base} Last checked ${formatIstTime(r.liveCheckedAt, true)}.` : `${base} Not checked yet.`;
}

function telegramHint(r: AlertRuns): string {
  const base = "New alerts in one message: after each daily load, and during the session as they come.";
  switch (r.telegram) {
    case "not set up":
      return `${base} Not set up yet: the bot's token and chat id go in the repository's GitHub secrets (docs/WEB.md, Alerts).`;
    case "failed":
      return `${base} The last message could not be sent (${formatIstTime(r.telegramAt, true)}); the next load tries again.`;
    case "sent":
    case "nothing new":
    case "off":
      return r.lastSentAt ? `${base} Last message ${formatIstTime(r.lastSentAt, true)}.` : `${base} No message sent yet.`;
    default:
      return `${base} It runs after the next daily load.`;
  }
}

export default async function SettingsPage() {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await userTablesReady(db))) return <UserTablesMissing page="settings" />;
  const [{ settings, saved }, alerts, runs] = await Promise.all([getRiskSettings(db), getAlertSettings(db), getAlertRuns(db)]);
  const fields: RiskField[] = FIELDS.map((f) => ({ ...f, value: settings[f.name], fallback: DEFAULT_RISK_SETTINGS[f.name] }));
  const on = (name: Switch) => alerts.settings[name];
  const switches: AlertSwitch[] = SWITCHES.map((sw) => ({ ...sw, on: on(sw.name) }));

  return (
    <div className="max-w-5xl space-y-4 lg:space-y-5">
      <PageHeader title="Settings" lede="How the portal looks, your capital, the limits your portfolio is checked against, and which alerts you get." />
      <Panel
        id="appearance"
        className="scroll-mt-20"
        title="Appearance"
        lede="Choose the theme that is easiest on your eyes. It changes at once, and the button at the top of every page switches it too."
        source="Saved in this browser only, so your phone and your computer can each have their own."
      >
        <div className="px-4 pb-5 sm:px-5">
          <ThemeChoices />
        </div>
      </Panel>
      <Panel
        id="risk"
        className="scroll-mt-20"
        title="Risk limits"
        lede="Your portfolio is checked against these after every close. A breach is reported on the Portfolio page."
        aside={saved ? "Saved" : "Using the defaults"}
        source="The defaults are common starting points, not advice. Limits report a breach; they never block anything, and the portal places no orders."
      >
        <div className="space-y-3 px-4 pb-5 sm:px-5">
          <RiskSettingsForm fields={fields} />
          {saved ? (
            <div className="-ml-1.5">
              <ResetRiskButton />
            </div>
          ) : null}
        </div>
      </Panel>
      <Panel
        id="alerts"
        className="scroll-mt-20"
        title="Alerts"
        lede="Choose what is checked. Each alert appears on the Alerts page, and on Telegram if you switch it on."
        aside={alerts.saved ? "Saved" : "Using the defaults: all on"}
        source={
          <>
            Checked after each daily data load (weekdays after 20:47 IST) on closing prices and, with the switch for market hours on, about
            every 15 minutes in market hours on NSE&apos;s delayed live prices.{" "}
            {runs.checkedAt ? `End of day: last checked ${formatIstTime(runs.checkedAt, true)}.` : "Not checked yet."}{" "}
            <Link href="/alerts" className="link">
              See the alerts
            </Link>
          </>
        }
      >
        <div className="px-4 pb-5 sm:px-5">
          <AlertSettingsForm
            switches={switches}
            volume={{ name: "unusualVolume", label: "Unusual volume", hint: "A session's volume at least this many times the 20-session average.", on: on("unusualVolume") }}
            volumeMultiple={alerts.settings.volumeMultiple}
            volumeRange={{ ...VOLUME_MULTIPLE_RANGE, fallback: DEFAULT_ALERT_SETTINGS.volumeMultiple }}
            live={{ name: "duringSession", label: "Check during market hours too", hint: liveHint(runs), on: on("duringSession") }}
            telegram={{ name: "telegram", label: "Send them to Telegram too", hint: telegramHint(runs), on: on("telegram") }}
          />
        </div>
      </Panel>
    </div>
  );
}
