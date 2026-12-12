import Link from "next/link";
import type { ReactNode } from "react";
import { LogoRound } from "./Logo";

/** The frame of the pages anyone can open (welcome, plans, invite links): the logo, two links and the disclosure. */
export function PublicShell({ children, current }: { children: ReactNode; current?: "welcome" | "plans" }) {
  const link = (href: "/welcome" | "/plans", label: string, on: boolean) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={`rounded-lg px-3 py-2 text-sm transition-colors ${on ? "text-ink" : "text-ink-2 hover:text-ink"}`}>
      {label}
    </Link>
  );
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 pt-5 sm:px-8">
        <Link href="/welcome" className="flex items-center gap-3 rounded-full" aria-label="FinDeependence: welcome">
          <LogoRound size={52} priority />
          <span className="hidden font-display text-[17px] font-semibold text-ink sm:inline">FinDeependence</span>
        </Link>
        <nav aria-label="Site" className="flex items-center gap-1">
          {link("/welcome", "About", current === "welcome")}
          {link("/plans", "Plans", current === "plans")}
          <Link href="/login" className="btn btn-primary ml-2">
            Sign in
          </Link>
        </nav>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="mx-auto w-full max-w-6xl px-5 pt-14 pb-10 sm:px-8">
        <div className="border-t border-line pt-6 text-xs leading-5 text-ink-3">
          <p className="max-w-[90ch]">
            FinDeependence is a private research and paper-trading tool, open by invitation only. It is not registered with SEBI as a research analyst or
            investment adviser, nothing in it is investment advice or a recommendation to you, and it places no orders. Prices are end of day, or delayed 1 to
            3 minutes where marked live. Strategies are labelled with how far they have been tested; past results do not promise future ones.
          </p>
        </div>
      </footer>
    </div>
  );
}
