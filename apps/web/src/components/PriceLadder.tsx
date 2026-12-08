import { price } from "@/lib/format";

export interface LadderLevels {
  stop: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  close: number | null;
  target1: number | null;
  target2: number | null;
}

/**
 * A trade plan drawn to scale on one line: the stop (red tick, the loss side shaded), the entry zone (gold band),
 * the last close (white diamond) and the two targets (green ticks, the gain side shaded). How far the stop sits
 * against how far the targets reach is the risk/reward, visible at a glance. For a holder's plan there is no entry
 * zone: the risk and reward are measured from the close.
 */
export function PriceLadder({ levels, height = 26, className = "" }: { levels: LadderLevels; height?: number; className?: string }) {
  const { stop, entryLow, entryHigh, close, target1, target2 } = levels;
  const pts = [stop, entryLow, entryHigh, close, target1, target2].filter((v): v is number => v != null && Number.isFinite(v));
  if (stop == null || pts.length < 3) return null;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const pad = (hi - lo) * 0.04 || 1;
  const W = 300;
  const x = (v: number) => ((v - (lo - pad)) / (hi - lo + 2 * pad)) * W;
  const mid = height / 2;
  const base = entryLow ?? close ?? stop;
  const top = entryHigh ?? close ?? base;
  const reach = target2 ?? target1;
  const label = [
    `Stop ${price(stop)}`,
    entryLow != null ? `entry ${price(entryLow)} to ${price(entryHigh)}` : null,
    close != null ? `last close ${price(close)}` : null,
    target1 != null ? `first target ${price(target1)}` : null,
    target2 != null ? `second target ${price(target2)}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} className={`block h-[26px] w-full ${className}`}>
      <title>{label}</title>
      <line x1="0" x2={W} y1={mid} y2={mid} stroke="var(--color-line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {/* loss side: stop to entry */}
      <rect x={x(stop)} y={mid - 3} width={Math.max(0, x(base) - x(stop))} height="6" fill="var(--color-down-soft)" />
      {/* gain side: entry to the furthest target */}
      {reach != null ? <rect x={x(top)} y={mid - 3} width={Math.max(0, x(reach) - x(top))} height="6" fill="var(--color-up-soft)" /> : null}
      {entryLow != null && entryHigh != null ? (
        <rect
          x={x(entryLow)}
          y={mid - 7}
          width={Math.max(2, x(entryHigh) - x(entryLow))}
          height="14"
          rx="1.5"
          fill="var(--color-gold-soft)"
          stroke="var(--color-gold)"
          strokeWidth="1.25"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      <line x1={x(stop)} x2={x(stop)} y1={mid - 9} y2={mid + 9} stroke="var(--color-down)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      {target1 != null ? (
        <line x1={x(target1)} x2={x(target1)} y1={mid - 7} y2={mid + 7} stroke="var(--color-up)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      ) : null}
      {target2 != null ? (
        <line x1={x(target2)} x2={x(target2)} y1={mid - 9} y2={mid + 9} stroke="var(--color-up)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      ) : null}
      {close != null ? (
        // A diamond drawn as a rotated square would stretch with the viewBox; a narrow polygon keeps its look.
        <polygon
          points={`${x(close)},${mid - 6} ${x(close) + 3.2},${mid} ${x(close)},${mid + 6} ${x(close) - 3.2},${mid}`}
          fill="var(--color-ink)"
          stroke="var(--color-bg)"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
    </svg>
  );
}
