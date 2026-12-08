import type { Metadata } from "next";
import { DEFAULT_RISK_SETTINGS, type RiskSettings } from "@fd/quant";
import { ResetRiskButton, RiskSettingsForm, type RiskField } from "@/components/forms";
import { Panel } from "@/components/Panel";
import { NoDatabase, UserTablesMissing } from "@/components/states";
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

export default async function SettingsPage() {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await userTablesReady(db))) return <UserTablesMissing page="settings" />;
  const { settings, saved } = await getRiskSettings(db);
  const fields: RiskField[] = FIELDS.map((f) => ({ ...f, value: settings[f.name], fallback: DEFAULT_RISK_SETTINGS[f.name] }));

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1 className="text-2xl text-ink">Settings</h1>
        <p className="text-sm text-ink-3">Your capital and the limits your portfolio is checked against.</p>
      </header>
      <Panel
        title="Risk limits"
        aside={saved ? "Saved" : "Using the defaults"}
        source="The defaults are common starting points, not advice. Limits report a breach; they never block anything, and the portal places no orders."
      >
        <div className="space-y-4 px-4 pb-4">
          <RiskSettingsForm fields={fields} />
          {saved ? <ResetRiskButton /> : null}
        </div>
      </Panel>
    </div>
  );
}
