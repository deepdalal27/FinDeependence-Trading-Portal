import type { Route } from "next";
import type { IconName } from "@/components/icons";

/** The portal's pages as the menus show them (plain data, shared by the server and the browser). */
export interface NavItem {
  href: Route;
  label: string;
  /** The tab bar's one-word name. */
  short: string;
  icon: IconName;
  /** What the page is for, in a line (the phone's More page and the search box show it). */
  blurb: string;
  /** Who sees it in the menus: the owner only, an invited member only, or everyone (unset). */
  audience?: "owner" | "member";
}

/** The class that hides an item from the other audience (globals.css, "Who sees what"). */
export const audienceClass = (a: NavItem["audience"]) => (a === "owner" ? "owner-only" : a === "member" ? "member-only" : "");

/** The pages, in the groups the sidebar shows them. */
export const NAV_GROUPS: Array<{ title: string | null; items: NavItem[]; audience?: NavItem["audience"] }> = [
  {
    title: null,
    items: [
      { href: "/", label: "Today", short: "Today", icon: "today", blurb: "Market mood, the best ideas, risks and what changed at the close." },
      { href: "/ideas", label: "Trade ideas", short: "Ideas", icon: "ideas", blurb: "Every buy and exit call with its full plan: entry, stop and targets." },
      { href: "/scanner", label: "Scanner", short: "Scanner", icon: "scanner", blurb: "All covered stocks with their scores and calls, to filter and sort." },
      { href: "/markets", label: "Markets", short: "Markets", icon: "markets", blurb: "Indices, sectors and the day's biggest movers." },
    ],
  },
  {
    title: "Your money",
    audience: "owner",
    items: [
      { href: "/portfolio", label: "Portfolio", short: "Portfolio", icon: "portfolio", blurb: "Your holdings from the trades you enter: profit, allocation and risk.", audience: "owner" },
      { href: "/watchlists", label: "Watchlists", short: "Watchlists", icon: "watchlists", blurb: "Stocks you follow, with their calls and your price alerts.", audience: "owner" },
      { href: "/alerts", label: "Alerts", short: "Alerts", icon: "alerts", blurb: "What changed at the close for your stocks and the market.", audience: "owner" },
    ],
  },
  {
    title: "Learn",
    items: [
      { href: "/guide", label: "Beginner's guide", short: "Guide", icon: "guide", blurb: "How to read the portal in ten minutes, and what every term means." },
      { href: "/methodology", label: "How it works", short: "How it works", icon: "method", blurb: "Data sources and delays, how scores and calls are made, and the limits." },
      { href: "/backtests", label: "Backtests", short: "Backtests", icon: "backtests", blurb: "How the rules did on past prices, after costs, against Nifty 50." },
    ],
  },
];

export const SETTINGS: NavItem = {
  href: "/settings",
  label: "Settings",
  short: "Settings",
  icon: "settings",
  blurb: "Light or dark theme, your capital, risk limits, alerts and the people you invite.",
  audience: "owner",
};

/** An invited member's own page (in place of Settings). */
export const ACCOUNT: NavItem = {
  href: "/account",
  label: "Your account",
  short: "Account",
  icon: "account",
  blurb: "Your name and email, the theme, and your password.",
  audience: "member",
};

export const NAV: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS, ACCOUNT];

/** The phone's tab bar: the pages used most; the rest are under More. A member gets the Scanner for Portfolio. */
export const TABS: Route[] = ["/", "/ideas", "/markets", "/portfolio"];
export const MEMBER_TABS: Route[] = ["/", "/ideas", "/markets", "/scanner"];

/** Whether the page is in the menus of the reader whose role the page's root carries ("member" or none). */
export const visibleTo = (item: NavItem, member: boolean) => (member ? item.audience !== "owner" : item.audience !== "member");

/** An unread count as a badge shows it: at most "99+". */
export const badge = (n: number) => (n > 99 ? "99+" : String(n));
