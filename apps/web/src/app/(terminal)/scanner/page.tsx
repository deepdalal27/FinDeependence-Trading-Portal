import type { Metadata } from "next";
import { Scanner } from "@/components/Scanner";
import { NoDatabase, NoSession } from "@/components/states";
import { formatDate } from "@/lib/format";
import { loadScannerRows, loadStatus } from "@/lib/server/data";

export const metadata: Metadata = { title: "Scanner" };
export const revalidate = 3600;

export default async function ScannerPage() {
  const status = await loadStatus();
  if (!status) return <NoDatabase />;
  if (!status.session) return <NoSession />;
  const rows = (await loadScannerRows()) ?? [];
  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-2xl text-ink">Scanner</h1>
        <p className="mt-1 max-w-[80ch] text-sm text-ink-2">
          Every stock the analytics scored on {formatDate(status.session)}, with its calls and scores (0 to 100). Blocked means a hard filter stops any call, whatever
          the score. Returns are price only; relative volume is the latest session against the stock&apos;s recent average.
        </p>
      </div>
      <Scanner rows={rows} />
    </div>
  );
}
