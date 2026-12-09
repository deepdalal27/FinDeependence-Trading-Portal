import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { AddToWatchlistForm, ConfirmButton, CreateWatchlistForm, ItemAlertsForm, QuickAddToWatchlist, RenameWatchlistForm } from "@/components/forms";
import { NavIcon } from "@/components/icons";
import { LiveDayCell, LiveFeed, LivePriceCell } from "@/components/live";
import { Empty, PageHeader, Panel } from "@/components/Panel";
import { Rec } from "@/components/Rec";
import { NoDatabase, UserTablesMissing } from "@/components/states";
import { Term } from "@/components/Term";
import { NA, TONE_TEXT, formatDate, pct, price, toneOf } from "@/lib/format";
import { buildWatchlists, type WatchItemView, type WatchlistView } from "@/lib/portfolio";
import { deleteWatchlistAction, removeFromWatchlistAction } from "@/lib/server/actions";
import { getDb } from "@/lib/server/db";
import { LIMITS, readWatchlistData, userTablesReady } from "@/lib/server/userdata";

export const metadata: Metadata = { title: "Watchlists" };
// The user's own data: read on every visit, never cached.
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
/** An NSE symbol from the address (a stock page's "Add to a watchlist" link), or nothing. */
const symbolParam = (v: string | undefined) => {
  const s = v?.trim().toUpperCase();
  return s && /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/.test(s) ? s : null;
};
const stockHref = (symbol: string) => `/stock/${encodeURIComponent(symbol)}` as Route;
const editHref = (listId: number, symbol: string) => `/watchlists?list=${listId}&edit=${encodeURIComponent(symbol)}#edit` as Route;

function Levels({ i, listId }: { i: WatchItemView; listId: number }) {
  return (
    <span className="num block text-xs text-ink-2">
      {i.alertAbove == null && i.alertBelow == null ? <span className="block text-ink-3">No alert levels</span> : null}
      {i.alertAbove != null ? (
        <span className={`block ${i.aboveReached ? "text-up" : ""}`}>
          {i.aboveReached ? "▲ reached " : "at or above "}
          {price(i.alertAbove)}
        </span>
      ) : null}
      {i.alertBelow != null ? (
        <span className={`block ${i.belowReached ? "text-down" : ""}`}>
          {i.belowReached ? "▼ reached " : "at or below "}
          {price(i.alertBelow)}
        </span>
      ) : null}
      <Link href={editHref(listId, i.symbol)} className="link text-2xs text-ink-3">
        Set levels
      </Link>
    </span>
  );
}

/** Phone: two columns (stock and close, changes, calls and levels). From md: one row under a header. */
const GRID = "grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-[minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,0.6fr)_minmax(0,0.6fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.9fr)] md:items-start";

function Head() {
  return (
    <div className={`${GRID} hidden border-t border-line px-4 py-2.5 text-xs text-ink-3 sm:px-5 md:grid`} aria-hidden="true">
      <span>Stock</span>
      <span>Price</span>
      <span>Day</span>
      <span>1 month</span>
      <span>Calls</span>
      <span>Alert levels</span>
      <span />
    </div>
  );
}

function Item({ i, list }: { i: WatchItemView; list: WatchlistView }) {
  return (
    <li className={`${GRID} px-4 py-3.5 transition-colors hover:bg-raised/30 sm:px-5`}>
      <div className="min-w-0">
        <Link href={stockHref(i.symbol)} className="font-display text-[16px] font-semibold text-ink transition-colors hover:text-gold">
          {i.symbol}
        </Link>
        <span className="block truncate text-xs text-ink-3">{i.name ?? i.sector ?? ""}</span>
      </div>
      <div className="text-right md:text-left">
        <LivePriceCell
          symbol={i.symbol}
          session={i.closeDate}
          close={i.close}
          fallback={
            <>
              <span className="num font-medium text-ink">{price(i.close)}</span>
              {i.stale ? <span className="block text-2xs text-warn">{i.closeDate ? `close of ${formatDate(i.closeDate, { year: false })}` : "no price"}</span> : null}
            </>
          }
        />
      </div>
      <div className="text-xs">
        <span className="text-ink-3 md:hidden">Day </span>
        <LiveDayCell symbol={i.symbol} session={i.closeDate} dayChangePct={i.dayChangePct} />
      </div>
      <div className="text-right text-xs md:text-left">
        <span className="text-ink-3 md:hidden">1 month </span>
        <span className={`num ${TONE_TEXT[toneOf(i.monthChangePct)]}`}>{pct(i.monthChangePct, 1)}</span>
      </div>
      <div className="flex flex-col gap-0.5 text-xs">
        <span className="whitespace-nowrap">
          <span className="text-ink-3">Swing </span>
          {i.swing ? <Rec rec={i.swing} plain /> : <span className="text-ink-3">{NA}</span>}
        </span>
        <span className="whitespace-nowrap">
          <span className="text-ink-3">Positional </span>
          {i.positional ? <Rec rec={i.positional} plain /> : <span className="text-ink-3">{NA}</span>}
        </span>
      </div>
      <div className="text-right md:text-left">
        <Levels i={i} listId={list.id} />
      </div>
      <div className="col-span-2 -mt-1 -mr-1.5 flex justify-end md:col-span-1 md:mt-0">
        <ConfirmButton action={removeFromWatchlistAction} hidden={{ watchlistId: list.id, symbol: i.symbol }} label="Remove" confirm="Tap again to remove" />
      </div>
    </li>
  );
}

export default async function WatchlistsPage({ searchParams }: PageProps<"/watchlists">) {
  const db = getDb();
  if (!db) return <NoDatabase />;
  if (!(await userTablesReady(db))) return <UserTablesMissing page="watchlists" />;
  const sp = await searchParams;
  const data = await readWatchlistData(db);
  const lists = buildWatchlists(data);
  const editList = lists.find((l) => String(l.id) === one(sp.list));
  const editing = editList?.items.find((i) => i.symbol === one(sp.edit)?.toUpperCase()) ?? null;
  const adding = symbolParam(one(sp.add));

  return (
    <div className="space-y-4 lg:space-y-5">
      <PageHeader
        title="Watchlists"
        lede={
          <>
            Stocks you follow, with the portal&apos;s <Term k="call">calls</Term> and NSE <Term k="endOfDay">end-of-day</Term>{" "}
            {data.session ? `closes of ${formatDate(data.session)}` : "closes"}; during the session, NSE&apos;s live prices (delayed 1–3 minutes). Set a price level on any stock to be alerted when the close, or the live price during the session, reaches it.
          </>
        }
      />

      {adding ? (
        <Panel
          id="add-to-list"
          className="scroll-mt-20 border-gold/50"
          title={`Add ${adding} to a watchlist`}
          aside={
            <Link href="/watchlists" className="link">
              Done
            </Link>
          }
          lede={lists.length ? "Pick a list. You can set price alerts on it afterwards." : "You have no watchlist yet. Create one below, then add it here."}
        >
          {lists.length ? (
            <ul className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 pb-5 sm:px-5">
              {lists.map((l) =>
                l.items.some((i) => i.symbol === adding) ? (
                  <li key={l.id} className="flex items-center gap-1.5 text-sm text-up">
                    <NavIcon name="check" size={17} />
                    On {l.name}
                  </li>
                ) : l.items.length >= LIMITS.itemsPerList ? (
                  <li key={l.id} className="text-sm text-ink-3">
                    {l.name} is full
                  </li>
                ) : (
                  <li key={l.id}>
                    <QuickAddToWatchlist watchlistId={l.id} symbol={adding} name={l.name} />
                  </li>
                ),
              )}
            </ul>
          ) : null}
        </Panel>
      ) : null}

      {editList && editing ? (
        <Panel
          id="edit"
          title={`Alert levels for ${editing.symbol} on ${editList.name}`}
          aside={
            <Link href="/watchlists" className="link">
              Done
            </Link>
          }
          source={`In today's prices (last close ${price(editing.close)}). Later splits and bonuses adjust them for you.`}
        >
          <div className="px-4 pb-5 sm:px-5">
            <ItemAlertsForm watchlistId={editList.id} symbol={editing.symbol} above={editing.alertAbove} below={editing.alertBelow} />
          </div>
        </Panel>
      ) : null}

      <LiveFeed symbols={[...new Set(lists.flatMap((l) => l.items.map((i) => i.symbol)))]} />
      {lists.map((l) => (
        <Panel
          key={l.id}
          title={l.name}
          aside={`${l.items.length} stock${l.items.length === 1 ? "" : "s"}`}
          source="Day and one-month changes are of closes adjusted for splits and bonuses. Calls are not validated."
        >
          {l.items.length ? (
            <>
              <Head />
              <ul className="divide-y divide-line border-t border-line">
                {l.items.map((i) => (
                  <Item key={i.symbol} i={i} list={l} />
                ))}
              </ul>
            </>
          ) : (
            <Empty>This list is empty. Add a stock by its NSE symbol.</Empty>
          )}
          <div className="space-y-4 border-t border-line px-4 py-4 sm:px-5">
            {l.items.length < LIMITS.itemsPerList ? <AddToWatchlistForm watchlistId={l.id} /> : <p className="text-sm text-ink-3">The list is full.</p>}
            <details className="group/manage text-sm">
              <summary className="inline-flex list-none items-center gap-1.5 text-ink-3 transition-colors hover:text-ink">
                Rename or delete this list
                <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true" className="transition-transform group-open/manage:rotate-180">
                  <path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <div className="mt-3 space-y-3">
                <RenameWatchlistForm watchlistId={l.id} name={l.name} />
                <ConfirmButton action={deleteWatchlistAction} hidden={{ watchlistId: l.id }} label={`Delete ${l.name}`} confirm="Tap again to delete the list" />
              </div>
            </details>
          </div>
        </Panel>
      ))}

      {lists.length < LIMITS.watchlists ? (
        <Panel
          id="new-list"
          className="scroll-mt-20"
          title={lists.length ? "Start another list" : "Your first list"}
          lede="Group stocks any way you like: ideas to research, breakouts to watch, a sector."
        >
          <div className="px-4 pb-5 sm:px-5">
            {lists.length ? null : <p className="mb-3 text-sm text-ink-2">Name a list, then add stocks to it by their NSE symbols.</p>}
            <CreateWatchlistForm />
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
