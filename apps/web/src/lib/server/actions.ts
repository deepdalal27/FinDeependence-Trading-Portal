"use server";

import { refresh, revalidatePath } from "next/cache";
import { headers } from "next/headers";
import * as a from "./alerts";
import { getDb } from "./db";
import { forgetMember } from "./member-gate";
import * as m from "./members";
import { currentSession } from "./session";
import type { Db } from "./types";
import * as u from "./userdata";

/**
 * The forms' server actions, all the owner's (portfolio, watchlists, alerts, settings and people). Each one checks the
 * session itself (an action can be called by a direct POST, so the sign-in wall in front of the pages is not enough):
 * an invited member's session is refused. Each validates what was sent and returns the outcome in words.
 */

export type FormState = {
  ok: boolean;
  message: string;
  /** Counts successes, so a form can clear its fields after one. */
  done: number;
  /** On failure, what was typed, so nothing is lost. */
  values?: Record<string, string>;
  /** A new invite's link, shown once. */
  link?: string;
} | null;

const text = (fd: FormData, key: string): string | undefined => {
  const v = fd.get(key);
  return typeof v === "string" ? v : undefined;
};

const fields = (fd: FormData, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, text(fd, k)]));

/** A positive whole number from a hidden field (a row id), or NaN. */
const id = (fd: FormData, key: string) => {
  const s = text(fd, key) ?? "";
  return /^\d{1,9}$/.test(s) ? Number(s) : Number.NaN;
};

function pgCode(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = err?.code ?? err?.cause?.code;
  return typeof code === "string" ? code : undefined;
}

function explain(e: unknown): string {
  const code = pgCode(e);
  if (code === "42P01") return "The tables for this are not in the database yet. The next daily data load adds them.";
  if (code === "23505") return "That was saved a moment ago already. Reload the page.";
  if (code === "42501") return "The site's database login may not save this yet. The daily data load allows it when it adds the tables: run the load once more.";
  const cause = (e as { cause?: { message?: unknown } } | null)?.cause?.message;
  console.error("[actions] write failed:", code ?? "", typeof cause === "string" ? cause : e instanceof Error ? e.name : "");
  return "The database did not save this. Try again in a minute.";
}

async function run(prev: FormState, fd: FormData, keys: readonly string[], fn: (db: Db) => Promise<u.Result | { ok: true; message: string; link: string }>): Promise<FormState> {
  const values = Object.fromEntries(keys.map((k) => [k, (text(fd, k) ?? "").slice(0, 300)]));
  const done = prev?.done ?? 0;
  const fail = (message: string): FormState => ({ ok: false, message, done, values });
  const session = await currentSession();
  if (!session) return fail("You are signed out. Sign in again, then repeat this.");
  if (session.kind !== "owner") return fail("Only the portal's owner can change this.");
  const db = getDb();
  if (!db) return fail("The database is not connected.");
  let result: u.Result;
  try {
    result = await fn(db);
  } catch (e) {
    return fail(explain(e));
  }
  if (!result.ok) return fail(result.message);
  refresh();
  const link = "link" in result && typeof result.link === "string" ? result.link : undefined;
  return { ok: true, message: result.message, done: done + 1, ...(link ? { link } : {}) };
}

const invalid = (message: string): u.Result => ({ ok: false, message });

// ---------------------------------------------------------------- portfolio

const TRADE_FIELDS = ["symbol", "side", "date", "quantity", "price", "charges", "note"] as const;

export async function addTradeAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, TRADE_FIELDS, async (db) => {
    const p = u.tradeInput.safeParse(fields(fd, TRADE_FIELDS));
    return p.success ? u.addTrade(db, p.data) : invalid(u.firstIssue(p.error));
  });
}

export async function deleteTradeAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], (db) => u.deleteTrade(db, id(fd, "id")));
}

const PLAN_FIELDS = ["symbol", "stop", "target"] as const;

export async function setPlanAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, PLAN_FIELDS, async (db) => {
    const p = u.planInput.safeParse(fields(fd, PLAN_FIELDS));
    return p.success ? u.setPlan(db, p.data) : invalid(u.firstIssue(p.error));
  });
}

// ---------------------------------------------------------------- watchlists

export async function createWatchlistAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, ["name"], (db) => u.createWatchlist(db, text(fd, "name") ?? ""));
}

export async function renameWatchlistAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, ["name"], (db) => u.renameWatchlist(db, id(fd, "watchlistId"), text(fd, "name") ?? ""));
}

export async function deleteWatchlistAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], (db) => u.deleteWatchlist(db, id(fd, "watchlistId")));
}

export async function addToWatchlistAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, ["symbol"], (db) => u.addToWatchlist(db, id(fd, "watchlistId"), text(fd, "symbol") ?? ""));
}

export async function removeFromWatchlistAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], (db) => u.removeFromWatchlist(db, id(fd, "watchlistId"), text(fd, "symbol") ?? ""));
}

const ALERT_FIELDS = ["watchlistId", "symbol", "above", "below"] as const;

export async function setItemAlertsAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, ["above", "below"], async (db) => {
    const p = u.itemAlertsInput.safeParse(fields(fd, ALERT_FIELDS));
    return p.success ? u.setItemAlerts(db, p.data) : invalid(u.firstIssue(p.error));
  });
}

// ---------------------------------------------------------------- settings

const RISK_FIELDS = Object.keys(u.riskInput.shape) as Array<keyof typeof u.riskInput.shape>;

export async function saveRiskSettingsAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, RISK_FIELDS, async (db) => {
    const p = u.riskInput.safeParse(fields(fd, RISK_FIELDS));
    return p.success ? u.saveRiskSettings(db, p.data) : invalid(u.firstIssue(p.error));
  });
}

export async function resetRiskSettingsAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], (db) => u.resetRiskSettings(db));
}

// ---------------------------------------------------------------- alerts

export async function markAllAlertsReadAction(prev: FormState, fd: FormData): Promise<FormState> {
  const state = await run(prev, fd, [], (db) => a.markAllAlertsRead(db));
  // Every page shows the unread count in its menu, and most pages are kept for up to an hour: rebuild them.
  if (state?.ok) revalidatePath("/", "layout");
  return state;
}

export async function saveAlertSettingsAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, a.ALERT_FIELDS, async (db) => {
    const p = a.alertSettingsInput.safeParse(fields(fd, a.ALERT_FIELDS));
    return p.success ? a.saveAlertSettings(db, p.data) : invalid(u.firstIssue(p.error));
  });
}

// ---------------------------------------------------------------- people (invite-only access)

/** This site's address as the browser reached it, for invite links. */
async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function createInviteAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, ["name", "email"], async (db) => {
    const r = await m.createInvite(db, { name: text(fd, "name"), email: text(fd, "email") });
    if (!r.ok) return r;
    return { ok: true, message: `${r.message} Copy the link and send it to ${r.invite.name} yourself: it is shown only now and works once, for ${m.INVITE_DAYS} days.`, link: `${await siteOrigin()}/invite/${r.token}` };
  });
}

export async function cancelInviteAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], (db) => {
    const n = id(fd, "id");
    return Number.isNaN(n) ? Promise.resolve(invalid("That invite was not found.")) : m.cancelInvite(db, n);
  });
}

export async function setMemberAccessAction(prev: FormState, fd: FormData): Promise<FormState> {
  return run(prev, fd, [], async (db) => {
    const n = id(fd, "id");
    if (Number.isNaN(n)) return invalid("That person was not found.");
    const r = await m.setMemberAccess(db, n, text(fd, "enabled") === "1");
    forgetMember(n);
    return r;
  });
}
