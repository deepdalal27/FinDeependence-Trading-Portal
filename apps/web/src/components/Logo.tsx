/**
 * The FinDeependence logo as the brand uses it: the round badge, a white disc with the charcoal "Fin Deependence",
 * the green leaves, the teal rising line and "Freedom with finance". It is the same picture in both themes. The files
 * under /brand are the brand kit's own artwork laid out exactly like the round logo Deep shared, at four widths, so
 * the browser picks the sharpest one for the size on screen and the pixel density (the proxy lets /brand through,
 * because the sign-in page shows the logo before a session exists). It loads lazily unless `priority` is set, so the
 * copy CSS hides (the sidebar's on a phone, the header's on a computer) is never fetched.
 */

const WIDTHS = [128, 256, 512, 768] as const;

export function LogoRound({ size, className = "", priority = false }: { size: number; className?: string; priority?: boolean }) {
  return (
    <img
      src="/brand/fd-round-256.webp"
      srcSet={WIDTHS.map((w) => `/brand/fd-round-${w}.webp ${w}w`).join(", ")}
      sizes={`${size}px`}
      width={size}
      height={size}
      alt="FinDeependence: freedom with finance"
      decoding="async"
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : undefined}
      className={`block shrink-0 rounded-full shadow-[0_0_0_1px_var(--color-line),0_6px_18px_-8px_rgb(0_0_0/0.35)] ${className}`}
    />
  );
}

const LEAF =
  "M128.3 43.1C149.9 64.2 154.4 101.9 184.5 115C198.4 119.9 223 119.5 234.1 109.1C235.2 81.1 197.6 54.4 187.2 46.6C224.3 54 240.5 81 248.4 114.9C255.7 111.3 249.8 78.6 244 69C230.8 41.9 202.7 28.3 172.4 28.2C161.6 27.9 126.4 28.3 128.3 43.1ZM270.5 89.2C261.9 93.9 251.2 96.7 258.7 108.4C260.8 104.9 264.3 99.9 268 98.5C265.6 103.3 260.9 107.6 259.4 113.1C258.9 119.7 273 122.6 277.9 120.2C290.9 117.7 295.1 100.3 301.8 90.4C297.2 81.3 277.5 81.9 270.5 89.2Z";

/** The leaves and the rising line on their own, for tight spots such as the guide card on Today. */
export function LogoMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={`shrink-0 ${className}`}>
      <g transform="translate(-18.27 2.32) scale(0.2394)">
        <path fill="var(--color-leaf)" d={LEAF} />
      </g>
      <polyline points="9,53 22,45 33,48 47,37 56,36" fill="none" stroke="var(--color-teal)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9" cy="53" r="3" fill="var(--color-teal)" />
      <circle cx="56" cy="36" r="3" fill="var(--color-teal)" />
    </svg>
  );
}
