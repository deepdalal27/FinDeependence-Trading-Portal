import type { Recommendation } from "@fd/quant";
import { REC_LABEL, REC_TONE, TONE_TEXT } from "@/lib/format";

/** The shape repeats the meaning of the colour: triangles up for buys, down for sells, a bar for hold. */
function RecIcon({ rec }: { rec: Recommendation }) {
  const common = { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": true } as const;
  switch (rec) {
    case "STRONG_BUY":
      return <svg {...common}><path d="M5 1 9.5 9h-9z" fill="currentColor" /></svg>;
    case "BUY":
      return <svg {...common}><path d="M5 2.2 8.6 8.5H1.4z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>;
    case "SELL":
      return <svg {...common}><path d="M5 9 9.5 1h-9z" fill="currentColor" /></svg>;
    case "REDUCE":
      return <svg {...common}><path d="M5 7.8 8.6 1.5H1.4z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>;
    case "HOLD":
      return <svg {...common}><rect x="1" y="4" width="8" height="2.2" rx="1" fill="currentColor" /></svg>;
    case "AVOID":
      return <svg {...common}><circle cx="5" cy="5" r="3.8" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2.4 7.6 7.6 2.4" stroke="currentColor" strokeWidth="1.4" /></svg>;
    default:
      return <svg {...common}><circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" /></svg>;
  }
}

export function Rec({ rec, className = "" }: { rec: Recommendation; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${TONE_TEXT[REC_TONE[rec]]} ${className}`}>
      <RecIcon rec={rec} />
      {REC_LABEL[rec]}
    </span>
  );
}
