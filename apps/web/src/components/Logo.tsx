/**
 * The FinDeependence logo, redrawn as vectors from the brand kit's logo: white lettering for the dark theme, the
 * original charcoal lettering for the light one, with the green leaves and the teal rising line in both. The lockups
 * are files under /brand (cached once, shared by every page; the sign-in page needs them before a session exists, so
 * the proxy lets /brand through). Both drawings are in the page and CSS shows the one for the theme on screen, so the
 * right logo is there from the first paint.
 */

function Themed({ file, alt, width, height, className }: { file: string; alt: string; width: number; height: number; className: string }) {
  return (
    <>
      <img src={`/brand/${file}.svg`} alt={alt} width={width} height={height} className={`block light:hidden ${className}`} />
      <img src={`/brand/${file}-light.svg`} alt={alt} width={width} height={height} className={`hidden light:block ${className}`} />
    </>
  );
}

/** "Fin" and the leaves over "Deependence", with the rising line: the sidebar and the phone header. */
export function LogoCompact({ height = 64, className = "" }: { height?: number; className?: string }) {
  return <Themed file="fd-compact" alt="FinDeependence" width={Math.round((height * 580) / 262)} height={height} className={className} />;
}

/** The full lockup with "Freedom with finance": the sign-in page. */
export function LogoLockup({ height = 120, className = "" }: { height?: number; className?: string }) {
  return <Themed file="fd-lockup" alt="FinDeependence: freedom with finance" width={Math.round((height * 580) / 316)} height={height} className={className} />;
}

const LEAF =
  "M128.3 43.1C149.9 64.2 154.4 101.9 184.5 115C198.4 119.9 223 119.5 234.1 109.1C235.2 81.1 197.6 54.4 187.2 46.6C224.3 54 240.5 81 248.4 114.9C255.7 111.3 249.8 78.6 244 69C230.8 41.9 202.7 28.3 172.4 28.2C161.6 27.9 126.4 28.3 128.3 43.1ZM270.5 89.2C261.9 93.9 251.2 96.7 258.7 108.4C260.8 104.9 264.3 99.9 268 98.5C265.6 103.3 260.9 107.6 259.4 113.1C258.9 119.7 273 122.6 277.9 120.2C290.9 117.7 295.1 100.3 301.8 90.4C297.2 81.3 277.5 81.9 270.5 89.2Z";

/** The leaves and the rising line on their own, for tight spots (the app icon is the same drawing). */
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
