"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import {
  addToWatchlistAction,
  addTradeAction,
  createWatchlistAction,
  renameWatchlistAction,
  resetRiskSettingsAction,
  saveRiskSettingsAction,
  setItemAlertsAction,
  setPlanAction,
  type FormState,
} from "@/lib/server/actions";

/**
 * The forms of the portfolio, watchlist and settings pages. Each sends a server action and shows its outcome in
 * words; a failed form keeps what was typed, a successful one clears.
 */

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

export const inputClass =
  "w-full min-w-0 rounded border border-line-strong bg-bg px-2.5 py-2 text-[15px] text-ink outline-none placeholder:text-ink-3/70 focus:border-gold";

/** What was typed into a failed form (so it is shown again), or the field's normal starting value. */
const typed = (state: FormState, key: string, fallback = "") => (state && !state.ok ? (state.values?.[key] ?? fallback) : fallback);

/** A number as a form shows it: Indian grouping, no trailing zeros. */
export const fieldNumber = (v: number | null | undefined, digits = 2) =>
  v == null || !Number.isFinite(v) ? "" : v.toLocaleString("en-IN", { maximumFractionDigits: digits, useGrouping: true });

export function Field({ label, hint, children, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1 block text-xs text-ink-2">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-2xs text-ink-3">{hint}</span> : null}
    </label>
  );
}

function Submit({ pending, children, busy = "Saving…" }: { pending: boolean; children: ReactNode; busy?: string }) {
  return (
    <button type="submit" disabled={pending} className="rounded bg-gold px-3.5 py-2 text-sm font-medium text-bg hover:bg-gold/90 disabled:opacity-60">
      {pending ? busy : children}
    </button>
  );
}

export function Outcome({ state, className = "" }: { state: FormState; className?: string }) {
  if (!state?.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-up" : "text-down"} ${className}`}>
      {state.ok ? "✓ " : ""}
      {state.message}
    </p>
  );
}

/**
 * A delete that asks twice: the first tap arms it for five seconds, the second sends it. No browser dialog, and no
 * loss from a stray tap on a phone.
 */
export function ConfirmButton({
  action,
  hidden,
  label,
  confirm,
  className = "",
}: {
  action: Action;
  hidden: Record<string, string | number>;
  label: string;
  confirm: string;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  // Armed for the success count it was armed at, so a success disarms it (a reset stays on the page).
  const done = state?.done ?? 0;
  const [armedAt, setArmedAt] = useState<number | null>(null);
  const armed = armedAt === done;
  useEffect(() => {
    if (armedAt == null) return;
    const t = setTimeout(() => setArmedAt(null), 5000);
    return () => clearTimeout(t);
  }, [armedAt]);
  return (
    <form action={formAction} className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={String(v)} />
      ))}
      {armed || pending ? (
        <button type="submit" disabled={pending} className="rounded border border-down/60 px-2 py-1 text-xs text-down hover:bg-down-soft disabled:opacity-60">
          {pending ? "Working…" : confirm}
        </button>
      ) : (
        <button type="button" onClick={() => setArmedAt(done)} className="rounded px-1 py-1 text-xs text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink">
          {label}
        </button>
      )}
      {state && !state.ok ? (
        <span role="alert" className="text-xs text-down">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}

// ---------------------------------------------------------------- portfolio

export function AddTradeForm({ today }: { today: string }) {
  const [state, action, pending] = useActionState(addTradeAction, null);
  const side = typed(state, "side", "BUY");
  return (
    <form action={action} className="space-y-3">
      <div key={state?.done ?? 0} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <fieldset className="col-span-2 sm:col-span-3 lg:col-span-6">
          <legend className="mb-1 text-xs text-ink-2">Trade</legend>
          <div className="inline-flex rounded border border-line-strong p-0.5">
            {(["BUY", "SELL"] as const).map((s) => (
              <label key={s} className="cursor-pointer">
                <input type="radio" name="side" value={s} defaultChecked={side === s} className="peer sr-only" />
                <span className="block rounded px-4 py-1.5 text-sm text-ink-2 peer-checked:bg-raised peer-checked:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-gold">
                  {s === "BUY" ? "Bought" : "Sold"}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Stock (NSE symbol)">
          <input name="symbol" required maxLength={30} defaultValue={typed(state, "symbol")} placeholder="INFY" autoCapitalize="characters" autoComplete="off" spellCheck={false} className={`${inputClass} uppercase`} />
        </Field>
        <Field label="Trade date">
          <input name="date" type="date" required max={today} min="2000-01-01" defaultValue={typed(state, "date", today)} className={inputClass} />
        </Field>
        <Field label="Quantity">
          <input name="quantity" required inputMode="numeric" defaultValue={typed(state, "quantity")} placeholder="100" autoComplete="off" className={`${inputClass} num`} />
        </Field>
        <Field label="Price a share, ₹">
          <input name="price" required inputMode="decimal" defaultValue={typed(state, "price")} placeholder="1,520.50" autoComplete="off" className={`${inputClass} num`} />
        </Field>
        <Field label="Charges, ₹" hint="Brokerage, taxes and fees. Optional.">
          <input name="charges" inputMode="decimal" defaultValue={typed(state, "charges")} placeholder="0" autoComplete="off" className={`${inputClass} num`} />
        </Field>
        <Field label="Note" hint="Optional, for your own reference.">
          <input name="note" maxLength={200} defaultValue={typed(state, "note")} autoComplete="off" className={inputClass} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending} busy="Adding…">
          Add trade
        </Submit>
        <Outcome state={state} />
      </div>
      <p className="text-2xs leading-4 text-ink-3">
        Enter the quantity and price as on your contract note. Later splits and bonuses are applied for you, as on the rest of the portal.
      </p>
    </form>
  );
}

export function PlanForm({ symbol, stop, target, signalStop }: { symbol: string; stop: number | null; target: number | null; signalStop: number | null }) {
  const [state, action, pending] = useActionState(setPlanAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="symbol" value={symbol} />
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Field label="Stop, ₹" hint={signalStop != null ? `Swing signal's stop: ${fieldNumber(signalStop)}` : undefined}>
          <input name="stop" inputMode="decimal" defaultValue={typed(state, "stop", fieldNumber(stop))} autoComplete="off" className={`${inputClass} num`} />
        </Field>
        <Field label="Target, ₹">
          <input name="target" inputMode="decimal" defaultValue={typed(state, "target", fieldNumber(target))} autoComplete="off" className={`${inputClass} num`} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending}>Save</Submit>
        <span className="text-2xs text-ink-3">Leave both empty to clear them.</span>
        <Outcome state={state} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- watchlists

export function CreateWatchlistForm() {
  const [state, action, pending] = useActionState(createWatchlistAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <Field label="New list" className="w-full max-w-xs">
        <input key={state?.done ?? 0} name="name" required maxLength={40} defaultValue={typed(state, "name")} placeholder="Breakout candidates" autoComplete="off" className={inputClass} />
      </Field>
      <Submit pending={pending} busy="Creating…">
        Create list
      </Submit>
      <Outcome state={state} className="w-full" />
    </form>
  );
}

export function RenameWatchlistForm({ watchlistId, name }: { watchlistId: number; name: string }) {
  const [state, action, pending] = useActionState(renameWatchlistAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="watchlistId" value={watchlistId} />
      <Field label="Name" className="w-full max-w-xs">
        <input name="name" required maxLength={40} defaultValue={typed(state, "name", name)} autoComplete="off" className={inputClass} />
      </Field>
      <Submit pending={pending}>Rename</Submit>
      <Outcome state={state} className="w-full" />
    </form>
  );
}

export function AddToWatchlistForm({ watchlistId }: { watchlistId: number }) {
  const [state, action, pending] = useActionState(addToWatchlistAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="watchlistId" value={watchlistId} />
      <Field label="Add a stock (NSE symbol)" className="w-40">
        <input key={state?.done ?? 0} name="symbol" required maxLength={30} defaultValue={typed(state, "symbol")} placeholder="TCS" autoCapitalize="characters" autoComplete="off" spellCheck={false} className={`${inputClass} uppercase`} />
      </Field>
      <Submit pending={pending} busy="Adding…">
        Add
      </Submit>
      <Outcome state={state} className="w-full" />
    </form>
  );
}

export function ItemAlertsForm({ watchlistId, symbol, above, below }: { watchlistId: number; symbol: string; above: number | null; below: number | null }) {
  const [state, action, pending] = useActionState(setItemAlertsAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="watchlistId" value={watchlistId} />
      <input type="hidden" name="symbol" value={symbol} />
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Field label="Alert at or above, ₹">
          <input name="above" inputMode="decimal" defaultValue={typed(state, "above", fieldNumber(above))} autoComplete="off" className={`${inputClass} num`} />
        </Field>
        <Field label="Alert at or below, ₹">
          <input name="below" inputMode="decimal" defaultValue={typed(state, "below", fieldNumber(below))} autoComplete="off" className={`${inputClass} num`} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending}>Save levels</Submit>
        <span className="text-2xs text-ink-3">Leave both empty to clear them.</span>
        <Outcome state={state} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- settings

export interface RiskField {
  name: string;
  label: string;
  unit: string;
  hint: string;
  value: number;
  fallback: number;
}

export function RiskSettingsForm({ fields }: { fields: RiskField[] }) {
  const [state, action, pending] = useActionState(saveRiskSettingsAction, null);
  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
        {fields.map((f) => (
          <Field key={f.name} label={`${f.label}, ${f.unit}`} hint={`${f.hint} Default ${fieldNumber(f.fallback)}.`}>
            <input name={f.name} required inputMode="decimal" defaultValue={typed(state, f.name, fieldNumber(f.value, 4))} autoComplete="off" className={`${inputClass} num`} />
          </Field>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending}>Save settings</Submit>
        <Outcome state={state} />
      </div>
    </form>
  );
}

export function ResetRiskButton() {
  return <ConfirmButton action={resetRiskSettingsAction} hidden={{}} label="Reset to the defaults" confirm="Tap again to reset" />;
}
