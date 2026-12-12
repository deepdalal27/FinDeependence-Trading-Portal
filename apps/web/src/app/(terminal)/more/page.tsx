import type { Metadata } from "next";
import Link from "next/link";
import { LogoRound } from "@/components/Logo";
import { NavIcon } from "@/components/icons";
import { PageHeader } from "@/components/Panel";
import { ACCOUNT, MEMBER_TABS, NAV_GROUPS, SETTINGS, TABS, audienceClass, badge, type NavItem } from "@/lib/nav";
import { loadUnreadAlerts } from "@/lib/server/data";

export const metadata: Metadata = { title: "More" };

function Row({ item, unread }: { item: NavItem; unread?: number | null }) {
  return (
    <li className={`border-t border-line first:border-t-0 ${audienceClass(item.audience)}`}>
      <Link href={item.href} className="flex items-start gap-3.5 px-4 py-3.5 transition-colors hover:bg-raised/50 sm:px-5">
        <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-control border border-line bg-raised/60 text-ink-2">
          <NavIcon name={item.icon} size={19} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="font-display text-[16px] font-semibold text-ink">{item.label}</span>
            {unread ? <span className="num rounded-full bg-gold-fill px-1.5 text-2xs leading-5 font-semibold text-on-gold">{badge(unread)} new</span> : null}
          </span>
          <span className="mt-0.5 block text-sm text-ink-2">{item.blurb}</span>
        </span>
        <NavIcon name="arrow" size={16} className="mt-2.5 text-ink-3" />
      </Link>
    </li>
  );
}

/**
 * The phone menu: the logo at full size (the phone header only has room for a small one), then every page that does not
 * fit the tab bar, by group, then settings and signing out.
 */
export default async function MorePage() {
  const unread = await loadUnreadAlerts();
  // A page in a member's tab bar but not the owner's (the Scanner) is an owner's row here; Row hides each row from the
  // other audience, and a group with nothing left for a member is hidden whole.
  const groups = NAV_GROUPS.map((g) => {
    const items = g.items
      .filter((i) => !TABS.includes(i.href))
      .map((i): NavItem => (MEMBER_TABS.includes(i.href) ? { ...i, audience: "owner" } : i));
    return { ...g, items, audience: g.audience ?? (items.every((i) => i.audience === "owner") ? ("owner" as const) : undefined) };
  }).filter((g) => g.items.length);
  return (
    <div className="max-w-xl space-y-5">
      <div className="flex justify-center pt-1 lg:hidden">
        <LogoRound size={136} />
      </div>
      <PageHeader title="More" lede="Every page of the portal that is not in the tab bar." />
      {groups.map((g) => (
        <section key={g.title ?? "main"} aria-label={g.title ?? "Market pages"} className={audienceClass(g.audience)}>
          {g.title ? <h2 className="mb-2 px-1 text-sm text-ink-3">{g.title}</h2> : null}
          <ul className="panel overflow-hidden">
            {g.items.map((i) => (
              <Row key={i.href} item={i} unread={i.href === "/alerts" ? unread : null} />
            ))}
          </ul>
        </section>
      ))}
      <ul className="panel overflow-hidden">
        <Row item={SETTINGS} />
        <Row item={ACCOUNT} />
        <li className="border-t border-line">
          <form method="post" action="/api/session">
            <input type="hidden" name="intent" value="logout" />
            <button type="submit" className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-raised/50 sm:px-5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control border border-line bg-raised/60 text-ink-2">
                <NavIcon name="signout" size={19} />
              </span>
              <span className="font-display text-[16px] font-semibold text-ink">Sign out of this device</span>
            </button>
          </form>
        </li>
      </ul>
      <p className="px-1 text-xs leading-5 text-ink-3">
        Research and paper trading only. Not investment advice, not a SEBI-registered service, and no orders are placed. Prices are NSE
        end-of-day closes, not real time.
      </p>
    </div>
  );
}
