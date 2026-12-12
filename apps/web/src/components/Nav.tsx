"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ACCOUNT, MEMBER_TABS, NAV, NAV_GROUPS, SETTINGS, TABS, audienceClass, badge, type NavItem } from "@/lib/nav";
import { NavIcon } from "./icons";


const active = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

/** The unread count in words for screen readers, and as the badge shows it (at most "99+"). */
const unreadText = (n: number) => `${n} unread alert${n === 1 ? "" : "s"}`;

function SideLink({ item, path, alerts }: { item: NavItem; path: string; alerts: number | null }) {
  const on = active(path, item.href);
  return (
    <Link
      href={item.href}
      aria-current={on ? "page" : undefined}
      className={`group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[14.5px] transition-colors ${
        on ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/55 hover:text-ink"
      }`}
    >
      {on ? <span className="absolute top-2 bottom-2 -left-3 w-[3px] rounded-r bg-gold" aria-hidden="true" /> : null}
      <NavIcon name={item.icon} className={on ? "text-gold" : "text-ink-3 group-hover:text-ink-2"} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.href === "/alerts" && alerts ? (
        <>
          <span className="num rounded-full bg-gold-fill px-1.5 text-2xs leading-5 font-semibold text-on-gold" aria-hidden="true">
            {badge(alerts)}
          </span>
          <span className="sr-only">, {unreadText(alerts)}</span>
        </>
      ) : null}
    </Link>
  );
}

/** The desktop sidebar's links, in their groups. `alerts`: unread alerts, shown on the Alerts link (null: not known). */
export function SideNav({ alerts = null }: { alerts?: number | null }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {NAV_GROUPS.map((g) => (
        <div key={g.title ?? "main"} className={audienceClass(g.audience)}>
          {g.title ? <p className="mb-1.5 px-3 text-2xs font-medium text-ink-3">{g.title}</p> : null}
          <ul className="flex flex-col gap-0.5">
            {g.items.map((item) => (
              <li key={item.href} className={audienceClass(item.audience)}>
                <SideLink item={item} path={path} alerts={alerts} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Settings (the owner's) or the account page (a member's) sits at the foot of the sidebar, apart from the research pages. */
export function SettingsLink() {
  const path = usePathname();
  return (
    <>
      <div className="owner-only">
        <SideLink item={SETTINGS} path={path} alerts={null} />
      </div>
      <div className="member-only">
        <SideLink item={ACCOUNT} path={path} alerts={null} />
      </div>
    </>
  );
}

/** Phone tab bar: the four pages used most and More (which carries a dot while alerts are unread). */
export function TabBar({ alerts = null }: { alerts?: number | null }) {
  const path = usePathname();
  // A member's bar swaps the owner's tabs for others (globals.css hides the reader's other set).
  const tabs = TABS.flatMap((href, i) => {
    const owner = NAV.find((n) => n.href === href)!;
    if (MEMBER_TABS[i] === href) return [{ item: owner, cls: "" }];
    return [
      { item: owner, cls: "owner-only" },
      { item: NAV.find((n) => n.href === MEMBER_TABS[i])!, cls: "member-only" },
    ];
  });
  // More is lit on its own page and on the pages it lists; a stock page belongs to no tab.
  const inMore = path === "/more" || NAV.some((n) => !TABS.includes(n.href) && !MEMBER_TABS.includes(n.href) && active(path, n.href));
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
      <ul className="grid grid-cols-5">
        {tabs.map(({ item: t, cls }) => {
          const on = active(path, t.href);
          return (
            <li key={t.href} className={cls}>
              <Link href={t.href} aria-current={on ? "page" : undefined} className={`flex flex-col items-center gap-1 pt-2 pb-1.5 text-[11.5px] ${on ? "text-gold" : "text-ink-3"}`}>
                <NavIcon name={t.icon} size={22} />
                {t.short}
              </Link>
            </li>
          );
        })}
        <li>
          <Link href="/more" aria-current={inMore && path === "/more" ? "page" : undefined} className={`flex flex-col items-center gap-1 pt-2 pb-1.5 text-[11.5px] ${inMore ? "text-gold" : "text-ink-3"}`}>
            <span className="relative">
              <NavIcon name="more" size={22} />
              {alerts ? <span className="absolute -top-0.5 -right-1 h-2.5 w-2.5 rounded-full bg-gold ring-2 ring-panel" aria-hidden="true" /> : null}
            </span>
            More
            {alerts ? <span className="sr-only">, {unreadText(alerts)}</span> : null}
          </Link>
        </li>
      </ul>
    </nav>
  );
}
