import type { ReactNode } from "react";

/** Line icons drawn for the portal on a 20-unit grid, one stroke weight throughout. Decorative: the label says it. */
export type IconName =
  | "today"
  | "ideas"
  | "scanner"
  | "markets"
  | "portfolio"
  | "watchlists"
  | "alerts"
  | "guide"
  | "method"
  | "backtests"
  | "settings"
  | "more"
  | "search"
  | "signout"
  | "arrow"
  | "close"
  | "sun"
  | "moon"
  | "device"
  | "keyboard"
  | "plus"
  | "check"
  | "help"
  | "refresh"
  | "account";

const PATHS: Record<IconName, ReactNode> = {
  today: (
    <>
      <path d="M3.2 14.2a6.8 6.8 0 0 1 13.6 0" />
      <path d="M10 14.2 13.4 9.6" />
      <circle cx="10" cy="14.2" r="1.1" fill="currentColor" stroke="none" />
      <path d="M3 17h14" />
    </>
  ),
  ideas: (
    <>
      <circle cx="10" cy="10" r="6.8" />
      <circle cx="10" cy="10" r="3" />
      <path d="M10 1.8v3M10 15.2v3M1.8 10h3M15.2 10h3" />
    </>
  ),
  scanner: (
    <>
      <path d="M3 5h14M5.5 10h9M8 15h4" />
    </>
  ),
  markets: (
    <>
      <path d="M6 2.8v14.4M14 2.8v14.4" />
      <rect x="4" y="5.8" width="4" height="6.4" rx="1" fill="var(--color-panel)" />
      <rect x="12" y="8.6" width="4" height="5" rx="1" fill="var(--color-panel)" />
    </>
  ),
  portfolio: (
    <>
      <path d="M10 3.2a6.8 6.8 0 1 0 6.8 6.8H10z" />
      <path d="M12.6 2.9a6.8 6.8 0 0 1 4.5 4.5h-4.5z" />
    </>
  ),
  watchlists: <path d="m10 2.9 2.15 4.36 4.8.7-3.47 3.39.82 4.79L10 13.88l-4.3 2.26.82-4.79-3.47-3.39 4.8-.7z" />,
  alerts: (
    <>
      <path d="M5 13.6V9a5 5 0 0 1 10 0v4.6l1.6 1.8H3.4z" />
      <path d="M8.3 17.6a1.9 1.9 0 0 0 3.4 0" />
    </>
  ),
  guide: (
    <>
      <path d="M4 4.6A1.6 1.6 0 0 1 5.6 3H16v11.4H5.6A1.6 1.6 0 0 0 4 16z" />
      <path d="M4 16a1.6 1.6 0 0 0 1.6 1.6H16" />
      <path d="M7.5 6.8h5" />
    </>
  ),
  method: (
    <>
      <path d="m10 3 7 3.8-7 3.8-7-3.8z" />
      <path d="m3 10.4 7 3.8 7-3.8" />
      <path d="m3 13.8 7 3.8 7-3.8" />
    </>
  ),
  backtests: (
    <>
      <path d="M3.6 10a6.4 6.4 0 1 0 1.9-4.6" />
      <path d="M3.2 3.4v3.4h3.4" />
      <path d="M10 6.6V10l2.6 1.6" />
    </>
  ),
  account: (
    <>
      <circle cx="10" cy="7" r="3.2" />
      <path d="M3.8 16.6a6.2 6.2 0 0 1 12.4 0" />
    </>
  ),
  settings: (
    <>
      <path d="M3.5 6h8.5M15.5 6h1M3.5 14h1M8 14h8.5" />
      <circle cx="13.7" cy="6" r="1.7" />
      <circle cx="6.3" cy="14" r="1.7" />
    </>
  ),
  more: (
    <>
      <rect x="3.2" y="3.2" width="5.4" height="5.4" rx="1.4" />
      <rect x="11.4" y="3.2" width="5.4" height="5.4" rx="1.4" />
      <rect x="3.2" y="11.4" width="5.4" height="5.4" rx="1.4" />
      <rect x="11.4" y="11.4" width="5.4" height="5.4" rx="1.4" />
    </>
  ),
  search: (
    <>
      <circle cx="8.8" cy="8.8" r="5.6" />
      <path d="m13 13 4 4" />
    </>
  ),
  signout: (
    <>
      <path d="M8 3.5H4.8a1.3 1.3 0 0 0-1.3 1.3v10.4a1.3 1.3 0 0 0 1.3 1.3H8" />
      <path d="M12.5 6.5 16 10l-3.5 3.5M16 10H7.5" />
    </>
  ),
  arrow: <path d="M4 10h11.5M11 5.5 15.5 10 11 14.5" />,
  close: <path d="m5 5 10 10M15 5 5 15" />,
  sun: (
    <>
      <circle cx="10" cy="10" r="3.3" />
      <path d="M10 2.4v1.7M10 15.9v1.7M2.4 10h1.7M15.9 10h1.7M4.6 4.6l1.2 1.2M14.2 14.2l1.2 1.2M4.6 15.4l1.2-1.2M14.2 5.8l1.2-1.2" />
    </>
  ),
  moon: <path d="M16.2 12.3A6.7 6.7 0 0 1 7.7 3.8a6.7 6.7 0 1 0 8.5 8.5z" />,
  device: (
    <>
      <rect x="2.6" y="3.4" width="14.8" height="10" rx="1.5" />
      <path d="M7.2 16.8h5.6M10 13.4v3.4" />
      <path d="M10 6.2a2.2 2.2 0 0 0 0 4.4z" fill="currentColor" stroke="none" />
      <circle cx="10" cy="8.4" r="2.2" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.4" y="5.2" width="15.2" height="9.6" rx="1.6" />
      <path d="M5.6 8.4h.9M8.6 8.4h.9M11.6 8.4h.9M14.4 8.4h.1M6.6 11.6h6.8" />
    </>
  ),
  plus: <path d="M10 4.2v11.6M4.2 10h11.6" />,
  check: <path d="m4.6 10.4 3.4 3.4 7.4-7.6" />,
  help: (
    <>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M7.9 8a2.2 2.2 0 0 1 4.3.7c0 1.5-2.2 1.8-2.2 3.3" />
      <circle cx="10" cy="14.3" r="0.95" fill="currentColor" stroke="none" />
    </>
  ),
  refresh: (
    <>
      <path d="M16.6 10a6.6 6.6 0 1 1-1.93-4.67l1.93 1.87" />
      <path d="M16.6 3.4v3.8h-3.8" />
    </>
  ),
};

export function NavIcon({ name, size = 20, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {PATHS[name]}
    </svg>
  );
}

/** ▲ for an uptrend, ▼ for a downtrend, a bar for sideways: the shape says it as well as the colour. */
export function MoodGlyph({ label, className = "" }: { label: string; className?: string }) {
  const p = { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": true, className: `shrink-0 ${className}` } as const;
  if (label === "BULLISH") return <svg {...p}><path d="M5 1.2 9.4 8.8H.6z" fill="currentColor" /></svg>;
  if (label === "BEARISH") return <svg {...p}><path d="M5 8.8 9.4 1.2H.6z" fill="currentColor" /></svg>;
  if (label === "SIDEWAYS") return <svg {...p}><rect x="0.8" y="3.9" width="8.4" height="2.2" rx="1.1" fill="currentColor" /></svg>;
  return <svg {...p}><circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" /></svg>;
}

/** A small "careful" mark for warnings in text (a circled exclamation). */
export function CautionIcon({ className = "" }: { className?: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" className={`mt-[2px] shrink-0 ${className}`}>
      <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7 4v3.6M7 9.6v.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
