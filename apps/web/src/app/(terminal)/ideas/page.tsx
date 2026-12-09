import type { Metadata } from "next";
import { IdeasBrowser } from "@/components/IdeasBrowser";
import { NoDatabase, NoSession } from "@/components/states";
import { formatDate, int } from "@/lib/format";
import { loadBacktestVerdicts, loadCallCounts, loadIdeas, loadStatus } from "@/lib/server/data";
import { BUY_CALLS, EXIT_CALLS } from "@/lib/server/queries";
import { verdictFor } from "@/lib/verdict";

export const metadata: Metadata = { title: "Trade ideas" };
export const revalidate = 3600;

/** Sells and reduces per horizon sent to the page; there can be well over a thousand. */
const EXIT_LIMIT = 150;

export default async function IdeasPage() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  if (!status.session) return <NoSession />;
  const [buys, swingExits, positionalExits, counts, verdicts] = await Promise.all([
    loadIdeas({ horizons: ["SWING", "POSITIONAL"], recommendations: BUY_CALLS }),
    loadIdeas({ horizons: ["SWING"], recommendations: EXIT_CALLS, limit: EXIT_LIMIT }),
    loadIdeas({ horizons: ["POSITIONAL"], recommendations: EXIT_CALLS, limit: EXIT_LIMIT }),
    loadCallCounts(),
    loadBacktestVerdicts(),
  ]);
  const exits = (h: string) => (counts ?? []).filter((c) => c.horizon === h && EXIT_CALLS.includes(c.recommendation)).reduce((a, c) => a + c.n, 0);
  const rows = [...(buys ?? []), ...(swingExits ?? []), ...(positionalExits ?? [])];
  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-2xl text-ink">Trade ideas</h1>
        <p className="mt-1 max-w-[80ch] text-sm text-ink-2">
          Calls from the end-of-day analysis of {formatDate(status.session)}: {int(buys?.length ?? 0)} buys across both horizons. Confidence is how much of the evidence
          agrees, not a probability of profit. Investment-horizon calls, made where a company's results filings have been read, are on each stock's page. Paper trading only.
        </p>
      </div>
      <IdeasBrowser
        rows={rows}
        verdicts={{ SWING: verdictFor(verdicts?.find((v) => v.horizon === "SWING")), POSITIONAL: verdictFor(verdicts?.find((v) => v.horizon === "POSITIONAL")) }}
        exitShown={{
          SWING: { shown: swingExits?.length ?? 0, total: exits("SWING") },
          POSITIONAL: { shown: positionalExits?.length ?? 0, total: exits("POSITIONAL") },
        }}
      />
    </div>
  );
}
