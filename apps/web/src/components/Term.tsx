import { useId, type CSSProperties, type ReactNode } from "react";
import { GLOSSARY, type TermKey } from "@/lib/glossary";

/**
 * A word with its plain-language meaning one tap away. The explanation is a native popover (no script, works in a
 * server component): a tap or click opens it, a tap outside or Escape closes it. Spans only, so it can sit inside a
 * heading, a paragraph or a table cell; never inside a link or a button.
 */
function useTipId() {
  return `tip${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

function Pop({ id, k, extra }: { id: string; k: TermKey; extra?: ReactNode }) {
  const g = GLOSSARY[k];
  return (
    <span id={id} popover="auto" className="tip-pop" style={{ positionAnchor: `--${id}` } as CSSProperties}>
      <span className="block font-display text-[15px] font-semibold text-ink">{g.term}</span>
      <span className="mt-1 block">{g.text}</span>
      {extra ? <span className="mt-2 block text-ink-2">{extra}</span> : null}
      <a href={`/guide#${k}`} className="link mt-2.5 inline-block text-xs text-ink-2">
        More in the beginner&apos;s guide
      </a>
    </span>
  );
}

/** The term itself, underlined with dots, opens its meaning (`bare`: styled by the caller, such as a chip). */
export function Term({ k, children, className = "", extra, bare = false }: { k: TermKey; children?: ReactNode; className?: string; extra?: ReactNode; bare?: boolean }) {
  const id = useTipId();
  return (
    <>
      <button type="button" popoverTarget={id} className={`${bare ? "" : "term "}text-left ${className}`} style={{ anchorName: `--${id}` } as CSSProperties}>
        {children ?? GLOSSARY[k].term}
      </button>
      <Pop id={id} k={k} extra={extra} />
    </>
  );
}

/** A small "?" after a label or title, for when underlining the words would be too busy. */
export function Info({ k, className = "", extra }: { k: TermKey; className?: string; extra?: ReactNode }) {
  const id = useTipId();
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-label={`What is ${GLOSSARY[k].term.toLowerCase()}?`}
        className={`inline-grid h-[18px] w-[18px] shrink-0 translate-y-[-1px] place-items-center rounded-full border border-line-strong align-middle font-sans text-[11px] leading-none font-semibold text-ink-3 transition-colors hover:border-gold hover:text-gold ${className}`}
        style={{ anchorName: `--${id}` } as CSSProperties}
      >
        ?
      </button>
      <Pop id={id} k={k} extra={extra} />
    </>
  );
}
