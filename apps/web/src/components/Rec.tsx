import type { Recommendation } from "@fd/quant";
import { REC_LABEL, REC_TONE, TONE_TEXT } from "@/lib/format";

/** The shape repeats the meaning of the colour: triangles up for buys, down for exits, a bar for hold. */
function RecIcon({ rec }: { rec: Recommendation }) {
  const common = { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": true, className: "shrink-0" } as const;
  switch (rec) {
    case "STRONG_BUY":
      return <svg {...common}><path d="M5 1 9.5 9h-9z" fill="currentColor" /></svg>;
    case "BUY":
      return <svg {...common}><path d="M5 2.2 8.6 8.5H1.4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>;
    case "SELL":
      return <svg {...common}><path d="M5 9 9.5 1h-9z" fill="currentColor" /></svg>;
    case "REDUCE":
      return <svg {...common}><path d="M5 7.8 8.6 1.5H1.4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>;
    case "HOLD":
      return <svg {...common}><rect x="1" y="3.9" width="8" height="2.2" rx="1.1" fill="currentColor" /></svg>;
    case "AVOID":
      return <svg {...common}><circle cx="5" cy="5" r="3.8" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2.4 7.6 7.6 2.4" stroke="currentColor" strokeWidth="1.4" /></svg>;
    default:
      return <svg {...common}><circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" /></svg>;
  }
}

/** Strong calls are solid, the rest soft: the strength of a call reads before its words do. */
const CHIP: Record<Recommendation, string> = {
  STRONG_BUY: "bg-up text-[#04241a]",
  BUY: "bg-up-soft text-up ring-1 ring-inset ring-up/30",
  HOLD: "bg-hold-soft text-ink-2 ring-1 ring-inset ring-line-strong",
  REDUCE: "bg-down-soft text-down ring-1 ring-inset ring-down/30",
  SELL: "bg-down text-[#2b0904]",
  AVOID: "bg-warn-soft text-warn ring-1 ring-inset ring-warn/30",
  INSUFFICIENT_DATA: "bg-raised text-ink-3 ring-1 ring-inset ring-line-strong",
};

/** A call as a chip; `plain` for a call inside a line of text. */
export function Rec({ rec, className = "", plain = false }: { rec: Recommendation; className?: string; plain?: boolean }) {
  if (plain)
    return (
      <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${TONE_TEXT[REC_TONE[rec]]} ${className}`}>
        <RecIcon rec={rec} />
        {REC_LABEL[rec]}
      </span>
    );
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-[3px] text-xs leading-4 font-semibold whitespace-nowrap ${CHIP[rec]} ${className}`}>
      <RecIcon rec={rec} />
      {REC_LABEL[rec]}
    </span>
  );
}
