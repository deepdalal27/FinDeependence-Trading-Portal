import Link from "next/link";
import type { ReactNode } from "react";
import { LogoRound } from "@/components/Logo";
import { SettingsLink, SideNav, TabBar } from "@/components/Nav";
import { Shortcuts, ShortcutsButton } from "@/components/Shortcuts";
import { DevDataBanner, TopBar } from "@/components/TopBar";
import { UpdateNotice } from "@/components/UpdateNotice";
import { NavIcon } from "@/components/icons";
import { loadRegime, loadStatus, loadUnreadAlerts } from "@/lib/server/data";

export const revalidate = 3600;

export default async function TerminalLayout({ children }: { children: ReactNode }) {
  const [status, regime, alerts] = await Promise.all([loadStatus(), loadRegime(), loadUnreadAlerts()]);
  const builtAt = new Date();
  return (
    <div className="lg:grid lg:grid-cols-[252px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col overflow-y-auto border-r border-line bg-side lg:flex">
        <Link href="/" className="mx-auto mt-5 mb-5 block shrink-0 rounded-full" aria-label="FinDeependence: today">
          <LogoRound size={116} />
        </Link>
        <div className="px-3">
          <SideNav alerts={alerts} />
        </div>
        <div className="mt-auto space-y-1 px-3 pt-6 pb-4">
          <ShortcutsButton />
          <SettingsLink />
          <form method="post" action="/api/session">
            <input type="hidden" name="intent" value="logout" />
            <button type="submit" className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[14.5px] text-ink-2 transition-colors hover:bg-raised/55 hover:text-ink">
              <NavIcon name="signout" className="text-ink-3" />
              Sign out
            </button>
          </form>
          <p className="px-3 pt-3 text-2xs leading-[1.1rem] text-ink-3">Research and paper trading only. Not investment advice, and no orders are placed.</p>
        </div>
      </aside>
      <div className="min-w-0">
        <TopBar status={status} regime={regime} builtAt={builtAt} alerts={alerts} />
        {status?.devData ? <DevDataBanner /> : null}
        <main className="mx-auto w-full max-w-[1440px] px-3 pt-5 pb-28 sm:px-5 lg:px-8 lg:pt-7 lg:pb-14">{children}</main>
      </div>
      <TabBar alerts={alerts} />
      <Shortcuts />
      <UpdateNotice />
    </div>
  );
}
