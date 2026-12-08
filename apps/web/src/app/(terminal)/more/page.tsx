import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { loadUnreadAlerts } from "@/lib/server/data";

export const metadata: Metadata = { title: "More" };

const LINKS: Array<{ href: Route; title: string; text: string }> = [
  { href: "/portfolio", title: "Portfolio", text: "Your holdings from the trades you enter: profit and loss, allocation, and risk against your limits." },
  { href: "/watchlists", title: "Watchlists", text: "Stocks you follow, with their calls, recent moves and your alert levels." },
  { href: "/alerts", title: "Alerts", text: "What changed at the close for the stocks you hold and watch, and for the market." },
  { href: "/backtests", title: "Backtests", text: "How the swing and positional rules did on past sessions, after costs, against Nifty 50." },
  { href: "/methodology", title: "Methodology", text: "Data sources and delays, how scores and calls are made, trade plans, and the portal's limits." },
  { href: "/settings", title: "Settings", text: "Your trading capital, the risk limits the portfolio is checked against, and which alerts you get." },
];

/** The phone menu: pages that do not fit the tab bar, and signing out. */
export default async function MorePage() {
  const unread = await loadUnreadAlerts();
  return (
    <div className="mx-auto max-w-xl space-y-3">
      <h1 className="text-2xl text-ink">More</h1>
      <ul className="panel">
        {LINKS.map((l) => (
          <li key={l.href} className="border-t border-line first:border-t-0">
            <Link href={l.href} className="block px-4 py-3 hover:bg-raised/50">
              <span className="font-cond text-[17px] font-semibold text-ink">{l.title}</span>
              {l.href === "/alerts" && unread ? (
                <span className="num ml-2 rounded-full bg-gold px-1.5 text-2xs leading-5 font-semibold text-bg">{unread > 99 ? "99+" : unread} new</span>
              ) : null}
              <span className="mt-0.5 block text-sm text-ink-2">{l.text}</span>
            </Link>
          </li>
        ))}
      </ul>
      <form method="post" action="/api/session" className="panel px-4 py-3">
        <input type="hidden" name="intent" value="logout" />
        <button type="submit" className="link text-sm text-ink-2">
          Sign out of this device
        </button>
      </form>
      <p className="px-1 text-xs leading-5 text-ink-3">
        Research and paper trading only. Not investment advice, not a SEBI-registered service, and no orders are placed. Prices are NSE
        end-of-day closes, not real time.
      </p>
    </div>
  );
}
