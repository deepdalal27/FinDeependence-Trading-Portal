import type { Metadata } from "next";
import { IdeasBrowser } from "@/components/IdeasBrowser";
import { PageHeader } from "@/components/Panel";
import { Term } from "@/components/Term";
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
    <div>
      <PageHeader
        title="Trade ideas"
        lede={
          <>
            Every buy, sell and reduce call from the close of {formatDate(status.session)}: {int(buys?.length ?? 0)} buys across both holding periods, each
            with its plan. <Term k="confidence" /> is how much of the evidence agrees, not a probability of profit. Investment calls, made where a
            company&apos;s results filings have been read, are on each stock&apos;s page. Paper trading only.
          </>
        }
      />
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
