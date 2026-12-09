import type { ReactNode } from "react";

/** A section of a page: a title (with an optional "what is this?"), the content, and where its numbers come from. */
export function Panel({
  title,
  info,
  aside,
  source,
  children,
  className = "",
  id,
  lede,
}: {
  title: ReactNode;
  /** An explanation next to the title, usually an <Info> tip. */
  info?: ReactNode;
  aside?: ReactNode;
  /** One plain sentence under the title saying what the section shows. */
  lede?: ReactNode;
  source?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`panel flex min-w-0 flex-col ${className}`}>
      <header className="px-4 pt-3.5 pb-2.5 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex min-w-0 items-center gap-2 text-[17px] leading-6 text-ink">
            {title}
            {info}
          </h2>
          {aside ? <div className="shrink-0 text-xs text-ink-3">{aside}</div> : null}
        </div>
        {lede ? <p className="mt-0.5 max-w-[68ch] text-xs text-ink-3">{lede}</p> : null}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
      {source ? <footer className="mt-auto border-t border-line px-4 py-2.5 text-2xs text-ink-3 sm:px-5">{source}</footer> : null}
    </section>
  );
}

/** Shown in place of content that has no data yet, with what fills it. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-7 text-sm text-ink-3 sm:px-5">{children}</p>;
}

/** The title block of a page: what it is, and a plain sentence on what it is for. */
export function PageHeader({ title, lede, aside, eyebrow, className = "" }: { title: ReactNode; lede?: ReactNode; aside?: ReactNode; eyebrow?: ReactNode; className?: string }) {
  return (
    <header className={`mb-5 flex flex-wrap items-end justify-between gap-x-8 gap-y-3 lg:mb-6 ${className}`}>
      <div className="min-w-0 max-w-3xl">
        {eyebrow ? <div className="mb-1.5 text-sm text-ink-3">{eyebrow}</div> : null}
        <h1 className="text-[28px] leading-[34px] text-ink sm:text-[32px] sm:leading-[38px]">{title}</h1>
        {lede ? <p className="mt-2 max-w-[70ch] text-[15px] leading-6 text-ink-2">{lede}</p> : null}
      </div>
      {aside ? <div className="min-w-0 shrink-0">{aside}</div> : null}
    </header>
  );
}

/** A 0–100 reading drawn as a bar, with the value in words beside it for anyone who cannot see the colour. */
export function Meter({ value, tone = "neutral", className = "", label }: { value: number | null | undefined; tone?: "up" | "down" | "hold" | "warn" | "neutral" | "teal"; className?: string; label: string }) {
  const v = value == null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
  const fill = { up: "bg-up", down: "bg-down", hold: "bg-hold", warn: "bg-warn", neutral: "bg-ink-2", teal: "bg-teal" }[tone];
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v ?? undefined} className={`relative block h-1.5 overflow-hidden rounded-full bg-raised ${className}`}>
      {v != null ? <span className={`absolute inset-y-0 left-0 rounded-full ${fill}`} style={{ width: `${v}%` }} /> : null}
    </span>
  );
}
