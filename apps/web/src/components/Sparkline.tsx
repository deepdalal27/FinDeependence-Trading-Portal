/** A word-sized line of closes, oldest to newest, scaled to its own range, in the teal of price lines. */
export function Sparkline({ values, width = 72, height = 22, label }: { values: number[]; width?: number; height?: number; label: string }) {
  if (values.length < 2) return <span className="inline-block" style={{ width, height }} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * (width - 4) + 2;
  const y = (v: number) => height - 2 - ((v - min) / span) * (height - 4);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const last = values.at(-1)!;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="shrink-0">
      <title>{label}</title>
      <path d={d} fill="none" stroke="var(--color-teal)" strokeOpacity="0.85" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(values.length - 1)} cy={y(last)} r="2.4" fill="var(--color-teal)" />
    </svg>
  );
}
