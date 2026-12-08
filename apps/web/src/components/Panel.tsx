import type { ReactNode } from "react";

/** A section of a page: a title, the content, and where its numbers come from. */
export function Panel({
  title,
  aside,
  source,
  children,
  className = "",
  id,
}: {
  title: ReactNode;
  aside?: ReactNode;
  source?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`panel flex min-w-0 flex-col ${className}`}>
      <header className="flex items-baseline justify-between gap-3 px-4 pt-3 pb-2">
        <h2 className="text-base leading-6 text-ink">{title}</h2>
        {aside ? <div className="shrink-0 text-xs text-ink-3">{aside}</div> : null}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
      {source ? <footer className="border-t border-line px-4 py-2 text-2xs text-ink-3">{source}</footer> : null}
    </section>
  );
}

/** Shown in place of content that has no data yet, with what fills it. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-sm text-ink-3">{children}</p>;
}
