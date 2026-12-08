import type { ReactNode } from "react";
import { RailNav, TabBar } from "@/components/Nav";
import { Wordmark } from "@/components/Logo";
import { DevDataBanner, StatusBar } from "@/components/StatusBar";
import { loadRegime, loadStatus, loadUnreadAlerts } from "@/lib/server/data";

export const revalidate = 3600;

export default async function TerminalLayout({ children }: { children: ReactNode }) {
  const [status, regime, alerts] = await Promise.all([loadStatus(), loadRegime(), loadUnreadAlerts()]);
  const builtAt = new Date();
  return (
    <div className="lg:grid lg:grid-cols-[212px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel px-3 py-4 lg:flex">
        <div className="px-3 pb-5">
          <Wordmark />
        </div>
        <RailNav alerts={alerts} />
        <div className="mt-auto space-y-3 px-3 text-2xs leading-4 text-ink-3">
          <p>Research and paper trading only. Not investment advice; no orders are placed.</p>
          <form method="post" action="/api/session">
            <input type="hidden" name="intent" value="logout" />
            <button type="submit" className="link text-xs text-ink-2">
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <div className="min-w-0">
        <StatusBar status={status} regime={regime} builtAt={builtAt} alerts={alerts} />
        {status?.devData ? <DevDataBanner /> : null}
        <main className="mx-auto w-full max-w-[1480px] px-3 pt-4 pb-24 sm:px-4 lg:px-6 lg:pb-10">{children}</main>
      </div>
      <TabBar alerts={alerts} />
    </div>
  );
}
