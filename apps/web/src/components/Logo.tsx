/** The mark is the price ladder: a stop below, the entry zone, a target above. */
export function LogoMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 2v16" stroke="var(--color-line-strong)" strokeWidth="1.5" />
      <rect x="5" y="8.5" width="10" height="4" rx="1" fill="var(--color-gold)" />
      <path d="M6.5 3.5h7" stroke="var(--color-up)" strokeWidth="2" strokeLinecap="round" />
      <path d="M6.5 16.5h7" stroke="var(--color-down)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2">
      <LogoMark />
      <span className="font-cond text-[17px] font-semibold tracking-wide text-ink">FinDeependence</span>
    </span>
  );
}
