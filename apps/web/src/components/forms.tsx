"use client";

import { useActionState, useEffect, useId, useState, type ReactNode } from "react";
import {
  addToWatchlistAction,
  addTradeAction,
  cancelInviteAction,
  createInviteAction,
  setMemberAccessAction,
  createWatchlistAction,
  markAllAlertsReadAction,
  renameWatchlistAction,
  resetRiskSettingsAction,
  saveAlertSettingsAction,
  saveRiskSettingsAction,
  setItemAlertsAction,
  setPlanAction,
  type FormState,
} from "@/lib/server/actions";

/**
 * The forms of the portfolio, watchlist, alerts and settings pages. Each sends a server action and shows its outcome in
 * words; a failed form keeps what was typed, a successful one clears.
 */

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

/** Every text field of the portal (the .field style in globals.css). */
export const inputClass = "field";

/** What was typed into a failed form (so it is shown again), or the field's normal starting value. */
const typed = (state: FormState, key: string, fallback = "") => (state && !state.ok ? (state.values?.[key] ?? fallback) : fallback);

/** A number as a form shows it: Indian grouping, no trailing zeros. */
export const fieldNumber = (v: number | null | undefined, digits = 2) =>
  v == null || !Number.isFinite(v) ? "" : v.toLocaleString("en-IN", { maximumFractionDigits: digits, useGrouping: true });

export function Field({ label, hint, children, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1.5 block text-xs font-medium text-ink-2">{label}</span>
      {children}
      {hint ? <span className="mt-1.5 block text-2xs text-ink-3">{hint}</span> : null}
    </label>
  );
}

function Submit({ pending, children, busy = "Saving…" }: { pending: boolean; children: ReactNode; busy?: string }) {
  return (
    <button type="submit" disabled={pending} className="btn btn-primary">
      {pending ? busy : children}
    </button>
  );
}

export function Outcome({ state, className = "" }: { state: FormState; className?: string }) {
  if (!state?.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm font-medium ${state.ok ? "text-up" : "text-down"} ${className}`}>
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
        <button type="submit" disabled={pending} className="rounded-control border border-down/60 px-2.5 py-1 text-xs font-medium text-down transition-colors hover:bg-down-soft disabled:opacity-60">
          {pending ? "Working…" : confirm}
        </button>
      ) : (
        <button type="button" onClick={() => setArmedAt(done)} className="rounded-control px-1.5 py-1 text-xs text-ink-3 underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink hover:decoration-gold">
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

/** `symbol`: the stock to start with, when the form is opened from a stock's page. */
export function AddTradeForm({ today, symbol = "" }: { today: string; symbol?: string }) {
  const [state, action, pending] = useActionState(addTradeAction, null);
  const side = typed(state, "side", "BUY");
  return (
    <form action={action} className="space-y-3">
      <div key={state?.done ?? 0} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <fieldset className="col-span-2 sm:col-span-3 lg:col-span-6">
          <legend className="mb-1.5 text-xs font-medium text-ink-2">Trade</legend>
          <div className="seg">
            {(["BUY", "SELL"] as const).map((s) => (
              <label key={s} className="cursor-pointer">
                <input type="radio" name="side" value={s} defaultChecked={side === s} className="peer sr-only" />
                <span className="block rounded-[7px] px-5 py-1.5 text-sm text-ink-3 transition-colors peer-checked:bg-raised peer-checked:font-medium peer-checked:text-ink peer-checked:shadow-[inset_0_0_0_1px_var(--color-line-strong)] peer-focus-visible:outline-2 peer-focus-visible:outline-gold hover:text-ink">
                  {s === "BUY" ? "Bought" : "Sold"}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Stock (NSE symbol)">
          <input name="symbol" required maxLength={30} defaultValue={typed(state, "symbol", state?.ok ? "" : symbol)} placeholder="INFY" autoCapitalize="characters" autoComplete="off" spellCheck={false} className={`${inputClass} uppercase`} />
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
      <p className="text-2xs text-ink-3">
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
      <Field label="Add a stock (NSE symbol)" className="w-52">
        <input key={state?.done ?? 0} name="symbol" required maxLength={30} defaultValue={typed(state, "symbol")} placeholder="TCS" autoCapitalize="characters" autoComplete="off" spellCheck={false} className={`${inputClass} uppercase`} />
      </Field>
      <Submit pending={pending} busy="Adding…">
        Add
      </Submit>
      <Outcome state={state} className="w-full" />
    </form>
  );
}

/** One tap to put a stock on a list, from the "Add to a watchlist" link on its page. */
export function QuickAddToWatchlist({ watchlistId, symbol, name }: { watchlistId: number; symbol: string; name: string }) {
  const [state, action, pending] = useActionState(addToWatchlistAction, null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <input type="hidden" name="watchlistId" value={watchlistId} />
      <input type="hidden" name="symbol" value={symbol} />
      <Submit pending={pending} busy="Adding…">
        Add to {name}
      </Submit>
      {state && !state.ok ? <Outcome state={state} /> : null}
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

// ---------------------------------------------------------------- alerts

/** Shown while alerts are unread; after marking, it stays to say what was done. */
export function MarkAllReadButton({ unread }: { unread: number }) {
  const [state, action, pending] = useActionState(markAllAlertsReadAction, null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      {unread > 0 ? (
        <button type="submit" disabled={pending} className="btn btn-quiet">
          {pending ? "Marking…" : "Mark all as read"}
        </button>
      ) : null}
      <Outcome state={state} />
    </form>
  );
}

export interface AlertSwitch {
  name: string;
  label: string;
  hint: ReactNode;
  on: boolean;
}

/** An on/off switch (a checkbox underneath, so it posts like one) named by its label alone; the hint describes it. */
function Switch({ s, checked }: { s: AlertSwitch; checked: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        type="checkbox"
        role="switch"
        name={s.name}
        defaultChecked={checked}
        aria-describedby={`${id}-hint`}
        className="relative mt-px h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full border border-line-strong bg-well transition-colors before:absolute before:top-[3px] before:left-[3px] before:h-3 before:w-3 before:rounded-full before:bg-ink-3 before:transition-transform checked:border-gold-fill checked:bg-gold-fill checked:before:translate-x-4 checked:before:bg-on-gold"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-[15px] leading-5 text-ink">
          {s.label}
        </label>
        <p id={`${id}-hint`} className="mt-1 text-2xs text-ink-3">
          {s.hint}
        </p>
      </div>
    </div>
  );
}

/**
 * The alert switches. `volume` is the unusual-volume switch, shown with its multiple; `telegram` the switch for the
 * Telegram message, shown last with what happened to the last one.
 */
export function AlertSettingsForm({
  switches,
  volume,
  volumeMultiple,
  volumeRange,
  live,
  telegram,
}: {
  switches: AlertSwitch[];
  volume: AlertSwitch;
  volumeMultiple: number;
  volumeRange: { min: number; max: number; fallback: number };
  /** Checks during the session as well as after the daily load. */
  live: AlertSwitch;
  telegram: AlertSwitch;
}) {
  const [state, action, pending] = useActionState(saveAlertSettingsAction, null);
  const failed = !!state && !state.ok;
  const checked = (sw: AlertSwitch) => (failed ? state.values?.[sw.name] === "on" : sw.on);
  return (
    <form action={action} className="space-y-5">
      <fieldset className="grid gap-x-10 gap-y-5 md:grid-cols-2">
        <legend className="sr-only">What to check</legend>
        {switches.map((sw) => (
          <Switch key={sw.name} s={sw} checked={checked(sw)} />
        ))}
        <div className="space-y-2">
          <Switch s={volume} checked={checked(volume)} />
          <Field label="Times the 20-session average" hint={`From ${volumeRange.min} to ${volumeRange.max}. Default ${volumeRange.fallback}.`} className="ml-12 max-w-60">
            <input name="volumeMultiple" required inputMode="decimal" defaultValue={typed(state, "volumeMultiple", fieldNumber(volumeMultiple))} autoComplete="off" className={`${inputClass} num`} />
          </Field>
        </div>
      </fieldset>
      <fieldset className="grid gap-x-10 gap-y-5 border-t border-line pt-5 md:grid-cols-2">
        <legend className="sr-only">When to check, and Telegram</legend>
        <Switch s={live} checked={checked(live)} />
        <Switch s={telegram} checked={checked(telegram)} />
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending}>Save alert settings</Submit>
        <Outcome state={state} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- people (invite-only access)

/** Makes an invite and shows its link once, with a button to copy it. */
export function InviteForm() {
  const [state, action, pending] = useActionState(createInviteAction, null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [state?.link]);
  const copy = async () => {
    if (!state?.link) return;
    try {
      await navigator.clipboard.writeText(state.link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <form action={action} className="space-y-4">
      <div key={state?.done ?? 0} className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <Field label="Name" hint="As they will see it on their account page.">
          <input name="name" required maxLength={80} autoComplete="off" defaultValue={typed(state, "name")} className={inputClass} />
        </Field>
        <Field label="Email" hint="They sign in with this address. The portal sends no email: you send the link.">
          <input name="email" type="email" required maxLength={200} autoComplete="off" defaultValue={typed(state, "email")} className={inputClass} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Submit pending={pending} busy="Making the link…">
          Make invite link
        </Submit>
        <Outcome state={state} />
      </div>
      {state?.ok && state.link ? (
        <div className="rounded-panel border border-gold/45 bg-raised/50 p-3.5">
          <p className="mb-2 text-xs font-medium text-ink-2">Invite link</p>
          <div className="flex flex-wrap items-center gap-2">
            <input readOnly value={state.link} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" className={`${inputClass} min-w-0 flex-1 text-xs`} />
            <button type="button" onClick={copy} className="btn btn-quiet">
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

export function CancelInviteButton({ id }: { id: number }) {
  return <ConfirmButton action={cancelInviteAction} hidden={{ id }} label="Cancel invite" confirm="Tap again to cancel it" />;
}

export function MemberAccessButton({ id, enabled }: { id: number; enabled: boolean }) {
  return enabled ? (
    <ConfirmButton action={setMemberAccessAction} hidden={{ id, enabled: 0 }} label="Remove access" confirm="Tap again to remove access" />
  ) : (
    <ConfirmButton action={setMemberAccessAction} hidden={{ id, enabled: 1 }} label="Give access again" confirm="Tap again to give access" />
  );
}
