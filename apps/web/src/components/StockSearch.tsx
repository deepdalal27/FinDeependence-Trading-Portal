"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { NAV, type NavItem } from "@/lib/nav";
import { NavIcon } from "./icons";

type Sym = [symbol: string, name: string | null, sector: string | null];
type Hit = { kind: "stock"; s: Sym } | { kind: "page"; p: NavItem };

const RECENT_KEY = "fd:recent-stocks";
const MAX_STOCKS = 10;

/** Loaded once per visit, when the box is first opened. */
let cached: Sym[] | null = null;
let inflight: Promise<Sym[]> | null = null;
function loadSymbols(): Promise<Sym[]> {
  if (cached) return Promise.resolve(cached);
  inflight ??= fetch("/api/symbols", { credentials: "same-origin" })
    .then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.json() as Promise<{ symbols: Sym[] }>;
    })
    .then((j) => (cached = j.symbols))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

const cleanName = (n: string | null) => (n ?? "").replace(/ Limited$| Ltd\.?$/i, "");

/** Lower is a better match; -1 is no match. Symbols first, then names by word. */
function rank(q: string, [sym, name]: Sym): number {
  const n = (name ?? "").toUpperCase();
  if (sym === q) return 0;
  if (sym.startsWith(q)) return 1;
  if (n.startsWith(q)) return 2;
  if (n.split(/[\s&.-]+/).some((w) => w.startsWith(q))) return 3;
  if (sym.includes(q)) return 4;
  if (n.includes(q)) return 5;
  return -1;
}

function readRecent(): Sym[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? (v.filter((x) => Array.isArray(x) && typeof x[0] === "string").slice(0, 6) as Sym[]) : [];
  } catch {
    return [];
  }
}

/**
 * Find a stock or a page from anywhere: the box in the top bar, or "/" and Ctrl+K (⌘K on a Mac). The stock list is
 * fetched once, when the box first opens, and searched in the browser.
 */
export function StockSearch() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [list, setList] = useState<Sym[] | null>(cached);
  const [failed, setFailed] = useState(false);
  const [sel, setSel] = useState(0);
  const [recent, setRecent] = useState<Sym[]>([]);

  const show = useCallback(() => {
    const d = dialog.current;
    if (!d || d.open) return;
    setQ("");
    setSel(0);
    setRecent(readRecent());
    d.showModal();
    setOpen(true);
    setFailed(false);
    loadSymbols().then(setList, () => setFailed(true));
  }, []);

  const hide = useCallback(() => {
    dialog.current?.close();
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        show();
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show]);

  const hits: Hit[] = useMemo(() => {
    const query = q.trim().toUpperCase();
    if (!query) return recent.map((s) => ({ kind: "stock" as const, s }));
    const stocks = (list ?? [])
      .map((s) => ({ s, r: rank(query, s) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.s[0].length - b.s[0].length || a.s[0].localeCompare(b.s[0]))
      .slice(0, MAX_STOCKS)
      .map(({ s }) => ({ kind: "stock" as const, s }));
    const pages = NAV.filter((p) => p.label.toUpperCase().split(/\s+/).some((w) => w.startsWith(query)) || p.label.toUpperCase().startsWith(query))
      .slice(0, 3)
      .map((p) => ({ kind: "page" as const, p }));
    return [...stocks, ...pages];
  }, [q, list, recent]);

  const go = (h: Hit) => {
    if (h.kind === "stock") {
      const [sym] = h.s;
      try {
        const next = [h.s, ...readRecent().filter((r) => r[0] !== sym)].slice(0, 6);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        // Private browsing: no recent list, nothing else lost.
      }
      router.push(`/stock/${encodeURIComponent(sym)}` as Route);
    } else router.push(h.p.href);
    hide();
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((i) => Math.min(hits.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      const h = hits[sel];
      if (h) {
        e.preventDefault();
        go(h);
      }
    }
  };

  const query = q.trim();
  const firstPage = hits.findIndex((h) => h.kind === "page");

  return (
    <>
      <button
        type="button"
        onClick={show}
        className="hidden h-10 w-full max-w-[360px] items-center gap-2.5 rounded-lg border border-line bg-well px-3 text-left text-sm text-ink-3 transition-colors hover:border-line-strong hover:text-ink-2 lg:flex"
      >
        <NavIcon name="search" size={18} />
        <span className="flex-1">Search stocks and pages</span>
        <kbd className="kbd">/</kbd>
      </button>
      <button
        type="button"
        onClick={show}
        aria-label="Search stocks and pages"
        className="grid h-10 w-10 place-items-center rounded-lg text-ink-2 hover:bg-raised hover:text-ink lg:hidden"
      >
        <NavIcon name="search" size={21} />
      </button>

      <dialog
        ref={dialog}
        aria-label="Search stocks and pages"
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) hide();
        }}
        className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none bg-panel p-0 text-ink backdrop:bg-[#04080f]/70 backdrop:backdrop-blur-[2px] sm:inset-x-0 sm:top-[10vh] sm:mx-auto sm:h-auto sm:max-h-[72vh] sm:w-[min(640px,calc(100vw-2rem))] sm:rounded-[14px] sm:border sm:border-line-strong sm:shadow-[var(--shadow-pop)]"
      >
        {open ? (
          <div className="flex h-full max-h-[inherit] flex-col">
            <div className="flex items-center gap-3 border-b border-line px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3 sm:pt-3">
              <NavIcon name="search" size={20} className="text-ink-3" />
              <input
                ref={input}
                autoFocus
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setSel(0);
                }}
                onKeyDown={onInputKey}
                placeholder="Symbol or company, such as TCS or Infosys"
                role="combobox"
                aria-expanded="true"
                aria-controls="search-results"
                aria-activedescendant={hits[sel] ? `search-opt-${sel}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="go"
                className="h-10 min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-3"
              />
              <button type="button" onClick={hide} className="rounded-md px-2 py-1 text-sm text-ink-2 hover:bg-raised hover:text-ink">
                Close
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
              {!query && hits.length ? <p className="px-3 pt-1 pb-1.5 text-2xs text-ink-3">Recently opened</p> : null}
              {query && !list && !failed ? <p className="px-3 py-6 text-sm text-ink-3">Loading the stock list…</p> : null}
              {failed && !list ? (
                <p className="px-3 py-6 text-sm text-ink-2">
                  The stock list did not load. Check the connection, then{" "}
                  <button type="button" className="link" onClick={() => loadSymbols().then(setList, () => setFailed(true))}>
                    try again
                  </button>
                  .
                </p>
              ) : null}
              {query && list && !hits.length ? (
                <p className="px-3 py-6 text-sm text-ink-2">
                  No stock or page matches &ldquo;{query}&rdquo;. Try the NSE symbol, such as RELIANCE, or the first word of the company name.
                </p>
              ) : null}
              {!query && !hits.length ? (
                <p className="px-3 py-6 text-sm leading-6 text-ink-2">
                  Type a few letters of an NSE symbol or a company name. Use the arrow keys and Enter, or tap a result.
                </p>
              ) : null}
              <ul id="search-results" role="listbox" aria-label="Results">
                {hits.map((h, i) => (
                  <li
                    key={h.kind === "stock" ? `s-${h.s[0]}` : `p-${h.p.href}`}
                    id={`search-opt-${i}`}
                    role="option"
                    aria-selected={i === sel}
                    onMouseMove={() => setSel(i)}
                    onClick={() => go(h)}
                    className={`${i === firstPage ? "mt-2 border-t border-line pt-2" : ""}`}
                  >
                    <div className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 ${i === sel ? "bg-raised" : ""}`}>
                      {h.kind === "stock" ? (
                        <>
                          <span className="w-28 shrink-0 font-display text-[15px] font-semibold tracking-tight text-ink">{h.s[0]}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-ink-2">{cleanName(h.s[1]) || "—"}</span>
                            {h.s[2] ? <span className="block truncate text-2xs text-ink-3">{h.s[2]}</span> : null}
                          </span>
                        </>
                      ) : (
                        <>
                          <NavIcon name={h.p.icon} size={18} className="text-ink-3" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm text-ink">{h.p.label}</span>
                            <span className="block truncate text-2xs text-ink-3">{h.p.blurb}</span>
                          </span>
                        </>
                      )}
                      {i === sel ? <NavIcon name="arrow" size={16} className="text-gold" /> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <p className="hidden border-t border-line px-4 py-2 text-2xs text-ink-3 sm:block">
              <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> to move, <kbd className="kbd">Enter</kbd> to open, <kbd className="kbd">Esc</kbd> to close
            </p>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
