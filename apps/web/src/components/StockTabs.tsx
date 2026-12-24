"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface StockTab {
  id: string;
  label: string;
  /** A small count beside the label, e.g. the number of headlines. */
  count?: number;
  content: ReactNode;
}

/**
 * The sections of a stock page behind one row of tabs. Every section is in the page (searchable, and rendered on the
 * server); one shows at a time. A link to a tab's id, or to anything inside a tab, opens that tab.
 */
export function StockTabs({ tabs }: { tabs: StockTab[] }) {
  const [active, setActive] = useState(tabs[0]!.id);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = () => {
      let id = "";
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return;
      }
      const target = id ? document.getElementById(id) : null;
      const panel = target?.closest<HTMLElement>("[data-stock-tab]");
      if (!target || !panel || !root.current?.contains(panel)) return;
      setActive(panel.dataset.stockTab!);
      if (target instanceof HTMLDetailsElement) target.open = true;
      // after the tab is shown: a hidden element has no place to scroll to
      requestAnimationFrame(() => (target === panel ? root.current : target)?.scrollIntoView({ block: "start" }));
    };
    open();
    window.addEventListener("hashchange", open);
    // A link to the hash already in the address fires no hashchange: open the tab on the click itself.
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href^='#']");
      if (a && a.getAttribute("href") === window.location.hash) open();
    };
    document.addEventListener("click", click);
    return () => {
      window.removeEventListener("hashchange", open);
      document.removeEventListener("click", click);
    };
  }, []);

  // On a phone the row of tabs is wider than the screen: keep the open one in sight.
  useEffect(() => {
    const tab = document.getElementById(`tab-${active}`);
    const bar = tab?.parentElement;
    if (tab && bar) bar.scrollLeft = tab.offsetLeft - bar.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
  }, [active]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === active);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next == null) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length]!;
    setActive(t.id);
    document.getElementById(`tab-${t.id}`)?.focus();
  };

  return (
    <div ref={root} className="scroll-mt-20">
      <div role="tablist" aria-label="About this stock" onKeyDown={onKey} className="mb-4 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={t.id}
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(t.id)}
              className={`-mb-px min-h-11 shrink-0 border-b-2 px-3 text-sm whitespace-nowrap transition-colors sm:px-4 ${on ? "border-gold font-semibold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {t.label}
              {t.count ? <span className="num ml-1.5 rounded-full bg-raised px-1.5 py-px text-2xs font-normal text-ink-2">{t.count}</span> : null}
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={t.id} data-stock-tab={t.id} role="tabpanel" aria-labelledby={`tab-${t.id}`} hidden={t.id !== active} className="space-y-4 lg:space-y-5">
          {t.content}
        </div>
      ))}
    </div>
  );
}
