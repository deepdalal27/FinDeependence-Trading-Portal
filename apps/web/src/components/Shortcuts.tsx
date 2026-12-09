"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { NavIcon } from "./icons";

/** Fired on window to open the list of shortcuts (the search box and the sidebar button send it). */
export const SHORTCUTS_EVENT = "fd:shortcuts";

/** "g" then a letter goes to a page, as in many web tools; the letter is the page's first, where it is free. */
const GO: Array<{ key: string; href: Route; label: string }> = [
  { key: "t", href: "/", label: "Today" },
  { key: "i", href: "/ideas", label: "Trade ideas" },
  { key: "s", href: "/scanner", label: "Scanner" },
  { key: "m", href: "/markets", label: "Markets" },
  { key: "p", href: "/portfolio", label: "Portfolio" },
  { key: "w", href: "/watchlists", label: "Watchlists" },
  { key: "a", href: "/alerts", label: "Alerts" },
  { key: "g", href: "/guide", label: "Beginner's guide" },
  { key: "h", href: "/methodology", label: "How it works" },
  { key: "b", href: "/backtests", label: "Backtests" },
  { key: ",", href: "/settings", label: "Settings" },
];

/** How long after "g" the second key still counts. */
const CHORD_MS = 1500;

const typingIn = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-3">
      {keys.map((k, i) =>
        k === "then" || k === "or" ? (
          <span key={i} className="px-0.5">
            {k}
          </span>
        ) : (
          <kbd key={i} className="kbd">
            {k}
          </kbd>
        ),
      )}
    </span>
  );
}

function Row({ label, keys }: { label: string; keys: string[] }) {
  return (
    <li className="flex items-center justify-between gap-4 py-1.5">
      <span className="text-sm text-ink-2">{label}</span>
      <Keys keys={keys} />
    </li>
  );
}

/**
 * Keyboard shortcuts for people who live in the portal: "g" then a letter to change page, "/" or Ctrl+K to search,
 * "?" for this list. They never fire while typing in a field. The list opens from "?", the sidebar and the search box.
 */
export function Shortcuts() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let armedAt = 0;
    const open = () => {
      const d = dialog.current;
      if (d && !d.open) d.showModal();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target) || document.querySelector("dialog[open]")) {
        armedAt = 0;
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        armedAt = 0;
        open();
        return;
      }
      const chord = armedAt && Date.now() - armedAt < CHORD_MS;
      armedAt = 0;
      if (chord) {
        const to = GO.find((g) => g.key === e.key.toLowerCase());
        if (to) {
          e.preventDefault();
          router.push(to.href);
        }
        return;
      }
      if (e.key === "g" || e.key === "G") armedAt = Date.now();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(SHORTCUTS_EVENT, open);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(SHORTCUTS_EVENT, open);
    };
  }, [router]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="shortcuts-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      className="m-auto w-[min(560px,calc(100vw-2rem))] max-w-none rounded-[14px] border border-line-strong bg-panel p-0 text-ink shadow-[var(--shadow-pop)] backdrop:bg-scrim/60 light:backdrop:bg-scrim/35"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <h2 id="shortcuts-title" className="flex items-center gap-2.5 text-[17px] text-ink">
          <NavIcon name="keyboard" size={20} className="text-gold" />
          Keyboard shortcuts
        </h2>
        <button type="button" onClick={() => dialog.current?.close()} className="rounded-md px-2 py-1 text-sm text-ink-2 hover:bg-raised hover:text-ink">
          Close
        </button>
      </div>
      <div className="grid gap-x-8 gap-y-4 px-5 py-4 sm:grid-cols-2">
        <section>
          <h3 className="mb-1 text-xs font-medium text-ink-3">Find anything</h3>
          <ul>
            <Row label="Search stocks, pages and tasks" keys={["/", "or", "Ctrl", "K"]} />
            <Row label="Move through the results" keys={["↑", "↓"]} />
            <Row label="Open the one picked" keys={["Enter"]} />
            <Row label="Close a window" keys={["Esc"]} />
            <Row label="Show this list" keys={["?"]} />
          </ul>
        </section>
        <section>
          <h3 className="mb-1 text-xs font-medium text-ink-3">Go to a page</h3>
          <ul>
            {GO.map((g) => (
              <Row key={g.key} label={g.label} keys={["g", "then", g.key]} />
            ))}
          </ul>
        </section>
      </div>
      <p className="border-t border-line px-5 py-3 text-2xs text-ink-3">
        Shortcuts do nothing while you type in a box. On a Mac, ⌘ works in place of Ctrl. To switch the theme from the keyboard, search for &ldquo;light&rdquo; or
        &ldquo;dark&rdquo;.
      </p>
    </dialog>
  );
}

/** The sidebar's way in to the list, for people who have not met "?" yet. */
export function ShortcutsButton({ className = "" }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(SHORTCUTS_EVENT))}
      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[14.5px] text-ink-2 transition-colors hover:bg-raised/55 hover:text-ink ${className}`}
    >
      <NavIcon name="keyboard" className="text-ink-3" />
      <span className="flex-1">Keyboard shortcuts</span>
      <kbd className="kbd">?</kbd>
    </button>
  );
}
