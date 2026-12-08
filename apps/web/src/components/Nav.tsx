"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Route } from "next";

export const NAV: Array<{ href: Route; label: string; short: string; mobile: boolean }> = [
  { href: "/", label: "Command center", short: "Today", mobile: true },
  { href: "/ideas", label: "Trade ideas", short: "Ideas", mobile: true },
  { href: "/scanner", label: "Scanner", short: "Scanner", mobile: true },
  { href: "/markets", label: "Markets", short: "Markets", mobile: true },
  { href: "/portfolio", label: "Portfolio", short: "Portfolio", mobile: false },
  { href: "/watchlists", label: "Watchlists", short: "Watchlists", mobile: false },
  { href: "/backtests", label: "Backtests", short: "Backtests", mobile: false },
  { href: "/methodology", label: "Methodology", short: "Methodology", mobile: false },
  { href: "/settings", label: "Settings", short: "Settings", mobile: false },
];

/** Pages reached from More on a phone. */
const UNDER_MORE = ["/more", ...NAV.filter((n) => !n.mobile).map((n) => n.href as string)];

const active = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

function Icon({ name }: { name: string }) {
  const p = { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
  switch (name) {
    case "/":
      return <svg {...p}><path d="M3 10.5 10 4l7 6.5" /><path d="M5 9v7h10V9" /></svg>;
    case "/ideas":
      return <svg {...p}><path d="M10 3v14" /><path d="M6 6h8" /><rect x="6.5" y="8.5" width="7" height="3" rx="0.8" /><path d="M6 14h8" /></svg>;
    case "/scanner":
      return <svg {...p}><circle cx="9" cy="9" r="5" /><path d="m13 13 4 4" /></svg>;
    case "/markets":
      return <svg {...p}><path d="M3 16h14" /><path d="M5 13l3-4 3 2 4-6" /></svg>;
    default:
      return <svg {...p}><circle cx="5" cy="10" r="1" /><circle cx="10" cy="10" r="1" /><circle cx="15" cy="10" r="1" /></svg>;
  }
}

/** Desktop rail links. */
export function RailNav() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {NAV.map((item) => {
        const on = active(path, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={on ? "page" : undefined}
            className={`relative rounded px-3 py-2 text-[15px] transition-colors ${on ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised/60 hover:text-ink"}`}
          >
            {on ? <span className="absolute top-2 bottom-2 left-0 w-0.5 rounded bg-gold" aria-hidden="true" /> : null}
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Phone tab bar: the four pages used most, the rest under More. */
export function TabBar() {
  const path = usePathname();
  const tabs = [...NAV.filter((n) => n.mobile), { href: "/more" as Route, label: "More", short: "More", mobile: true }];
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      <ul className="grid grid-cols-5">
        {tabs.map((t) => {
          const on = t.href === "/more" ? UNDER_MORE.some((href) => active(path, href)) : active(path, t.href);
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${on ? "text-gold" : "text-ink-3"}`}
              >
                <Icon name={t.href === "/more" ? "more" : t.href} />
                {t.short}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
