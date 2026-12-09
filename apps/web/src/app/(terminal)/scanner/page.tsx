import type { Metadata } from "next";
import { PageHeader } from "@/components/Panel";
import { Scanner } from "@/components/Scanner";
import { Term } from "@/components/Term";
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
    <div>
      <PageHeader
        title="Scanner"
        lede={
          <>
            Every stock scored at the close of {formatDate(status.session)}, with its swing and positional calls and their <Term k="score">scores</Term> out of
            100. Blocked means a <Term k="hardFilters">hard filter</Term> stops any call, whatever the score. Tap a column to sort by it.
          </>
        }
      />
      <Scanner rows={rows} />
    </div>
  );
}
