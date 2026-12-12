import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, schema, type DbHandle } from "@fd/db";
import { createMemberToken, createSessionToken } from "@/lib/auth";
import * as actions from "./actions";
import type { FormState } from "./actions";

/**
 * The server actions check the session themselves: an action can be called by a direct POST, so the sign-in wall in
 * front of the pages is not the only guard. Next's request scope is replaced by a cookie set here.
 */
const ctx = vi.hoisted(() => {
  const saved = { password: process.env.PORTAL_PASSWORD, secret: process.env.SESSION_SECRET };
  process.env.PORTAL_PASSWORD = "test-password-for-actions";
  process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef0123";
  return { cookie: undefined as string | undefined, db: null as unknown, refreshed: 0, revalidated: [] as string[], saved };
});
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "fd_session" && ctx.cookie ? { name, value: ctx.cookie } : undefined) }),
  headers: async () => new Headers({ host: "portal.test", "x-forwarded-proto": "https" }),
}));
vi.mock("next/cache", () => ({
  refresh: () => void ctx.refreshed++,
  revalidatePath: (path: string, type?: string) => void ctx.revalidated.push(`${path} ${type ?? ""}`.trim()),
}));
vi.mock("./db", () => ({ getDb: () => ctx.db }));

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
};
const session = () => createSessionToken({ password: process.env.PORTAL_PASSWORD!, secret: process.env.SESSION_SECRET! });
const prov = { source: "test", tool: "test", retrievedAt: "2026-12-08T00:00:00Z" };

let h: DbHandle;
const count = async () => {
  const r = (await h.db.execute(
    "select (select count(*) from portfolio_trades) + (select count(*) from holding_plans) + (select count(*) from watchlists) + (select count(*) from user_settings) as n",
  )) as unknown as { rows: Array<{ n: number | string }> };
  return Number(r.rows[0]!.n);
};

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  await h.db.insert(schema.instrumentClassifications).values({ symbol: "AAA", validFrom: "2026-01-01", listed: true, name: "Alpha", marketCapCategory: "LARGE", ...prov });
  await h.db.insert(schema.alertEvents).values({
    key: "VOLUME:AAA:2026-12-07", session: "2026-12-07", kind: "VOLUME", symbol: "AAA", source: "WATCHLIST", severity: 0,
    title: "AAA traded 3.0 times its usual volume", message: "Closed at ₹100.00.", detail: {},
  });
}, 60_000);
afterAll(async () => {
  await h?.close();
  for (const [k, v] of [["PORTAL_PASSWORD", ctx.saved.password], ["SESSION_SECRET", ctx.saved.secret]] as const) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(() => {
  ctx.db = h.db;
  ctx.cookie = undefined;
  ctx.refreshed = 0;
  ctx.revalidated = [];
});
const unread = async () => {
  const r = (await h.db.execute("select count(*)::int as n from alert_events where read_at is null")) as unknown as { rows: Array<{ n: number }> };
  return r.rows[0]!.n;
};

const TRADE = { symbol: "AAA", side: "BUY", date: "2026-11-02", quantity: "10", price: "100" };

describe("server actions", () => {
  it("do nothing without a valid session", async () => {
    type Action = (prev: FormState, fd: FormData) => Promise<FormState>;
    const calls: Array<[string, Record<string, string>]> = [
      ["addTradeAction", TRADE],
      ["deleteTradeAction", { id: "1" }],
      ["setPlanAction", { symbol: "AAA", stop: "90" }],
      ["createWatchlistAction", { name: "List" }],
      ["renameWatchlistAction", { watchlistId: "1", name: "Other" }],
      ["deleteWatchlistAction", { watchlistId: "1" }],
      ["addToWatchlistAction", { watchlistId: "1", symbol: "AAA" }],
      ["removeFromWatchlistAction", { watchlistId: "1", symbol: "AAA" }],
      ["setItemAlertsAction", { watchlistId: "1", symbol: "AAA", above: "120" }],
      ["saveRiskSettingsAction", { capital: "500000", maxPositionPct: "10", maxSectorPct: "25", maxOpenRiskPct: "6", dailyLossLimitPct: "2", maxDrawdownPct: "10", highCorrelation: "0.8" }],
      ["resetRiskSettingsAction", {}],
      ["markAllAlertsReadAction", {}],
      ["saveAlertSettingsAction", { stopsAndTargets: "on", volumeMultiple: "3" }],
    ];
    for (const cookie of [undefined, "v1.9999999999.forged", `${session().slice(0, -2)}xx`]) {
      ctx.cookie = cookie;
      for (const [name, fields] of calls) {
        const action = (actions as unknown as Record<string, Action>)[name]!;
        const r = await action(null, form(fields));
        expect(r, `${name} with ${cookie}`).toMatchObject({ ok: false, message: "You are signed out. Sign in again, then repeat this." });
      }
    }
    expect(await count()).toBe(0);
    expect(await unread()).toBe(1);
    expect(ctx.refreshed).toBe(0);
    expect(ctx.revalidated).toEqual([]);
  });

  it("save for a signed-in session, refresh the page and count successes", async () => {
    ctx.cookie = session();
    const first = await actions.addTradeAction(null, form(TRADE));
    expect(first).toEqual({ ok: true, message: "Added: bought 10 AAA on 2026-11-02.", done: 1 });
    expect(ctx.refreshed).toBe(1);
    const second = await actions.addTradeAction(first, form({ ...TRADE, side: "SELL", quantity: "4" }));
    expect(second).toMatchObject({ ok: true, done: 2 });
    expect(await count()).toBe(2);
  });

  it("keep what was typed when a form fails", async () => {
    ctx.cookie = session();
    const r = await actions.addTradeAction({ ok: true, message: "", done: 3 }, form({ ...TRADE, symbol: "ZZZ", note: "typed" }));
    expect(r).toEqual({
      ok: false,
      message: "ZZZ is not a stock the portal has data for. Check the NSE symbol.",
      done: 3,
      values: { symbol: "ZZZ", side: "BUY", date: "2026-11-02", quantity: "10", price: "100", charges: "", note: "typed" },
    });
    expect(ctx.refreshed).toBe(0);
  });

  it("explain a missing database, missing tables and a refused write", async () => {
    ctx.cookie = session();
    ctx.db = null;
    expect(await actions.createWatchlistAction(null, form({ name: "X" }))).toMatchObject({ ok: false, message: "The database is not connected." });
    const failing = (code: string) => ({ execute: async () => Promise.reject(Object.assign(new Error("failed"), { cause: { code, message: "no" } })) });
    ctx.db = failing("42P01");
    expect((await actions.createWatchlistAction(null, form({ name: "X" })))?.message).toBe("The tables for this are not in the database yet. The next daily data load adds them.");
    ctx.db = failing("42501");
    expect((await actions.createWatchlistAction(null, form({ name: "X" })))?.message).toMatch(/^The site's database login may not save this yet/);
    ctx.db = failing("57P01");
    expect((await actions.createWatchlistAction(null, form({ name: "X" })))?.message).toBe("The database did not save this. Try again in a minute.");
  });

  it("refuse a malformed row id", async () => {
    ctx.cookie = session();
    for (const id of ["", "-1", "1.5", "1e3", "1; drop table portfolio_trades"]) {
      expect(await actions.deleteTradeAction(null, form({ id })), id).toMatchObject({ ok: false, message: "No such trade." });
    }
  });

  it("mark the alerts read and rebuild every page, whose menus show the unread count", async () => {
    ctx.cookie = session();
    expect(await actions.markAllAlertsReadAction(null, form({}))).toEqual({ ok: true, message: "Marked 1 alert read.", done: 1 });
    expect(await unread()).toBe(0);
    expect(ctx.revalidated).toEqual(["/ layout"]);
    expect(await actions.markAllAlertsReadAction(null, form({}))).toMatchObject({ ok: true, message: "There were no unread alerts." });
  });

  it("save the alert switches: an unticked box is off, and a bad volume multiple keeps what was typed", async () => {
    ctx.cookie = session();
    const saved = await actions.saveAlertSettingsAction(null, form({ stopsAndTargets: "on", regime: "on", duringSession: "on", telegram: "on", volumeMultiple: "2.5×" }));
    expect(saved).toEqual({ ok: true, message: "Saved the alert settings. They apply from the next check.", done: 1 });
    const r = (await h.db.execute("select value from user_settings where key = 'alerts'")) as unknown as { rows: Array<{ value: unknown }> };
    expect(r.rows[0]!.value).toEqual({
      stopsAndTargets: true, watchLevels: false, callChanges: false, regime: true, breakouts: false, unusualVolume: false, volumeMultiple: 2.5, duringSession: true, telegram: true,
    });
    const bad = await actions.saveAlertSettingsAction(saved, form({ unusualVolume: "on", volumeMultiple: "20" }));
    expect(bad).toMatchObject({ ok: false, message: "The volume multiple must be between 1.5 and 10.", done: 1 });
    expect(bad?.values).toMatchObject({ unusualVolume: "on", volumeMultiple: "20", telegram: "" });
  });
});

describe("invited members", () => {
  const cfg = () => ({ password: process.env.PORTAL_PASSWORD!, secret: process.env.SESSION_SECRET! });

  it("may not use the owner's actions", async () => {
    await h.db.execute("insert into members (id, email, name, password_hash) values (900, 'm@example.in', 'Member', 'scrypt$x')");
    ctx.cookie = createMemberToken(cfg(), 900, Date.now() + 2_000);
    const before = await count();
    expect(await actions.addTradeAction(null, form(TRADE))).toMatchObject({ ok: false, message: "Only the portal's owner can change this." });
    expect(await actions.createInviteAction(null, form({ name: "X", email: "x@example.in" }))).toMatchObject({ ok: false, message: "Only the portal's owner can change this." });
    expect(await actions.setMemberAccessAction(null, form({ id: "900", enabled: "0" }))).toMatchObject({ ok: false });
    expect(await count()).toBe(before);
    // an unknown member is signed out, not let in
    ctx.cookie = createMemberToken(cfg(), 901);
    expect(await actions.addTradeAction(null, form(TRADE))).toMatchObject({ ok: false, message: "You are signed out. Sign in again, then repeat this." });
  });

  it("are invited, listed and turned off by the owner", async () => {
    ctx.cookie = session();
    const made = await actions.createInviteAction(null, form({ name: "Neha", email: "neha@example.in" }));
    expect(made).toMatchObject({ ok: true, done: 1 });
    expect(made?.link).toMatch(/^https:\/\/portal\.test\/invite\/[A-Za-z0-9_-]{43}$/);
    const r = (await h.db.execute("select id from member_invites where email = 'neha@example.in'")) as unknown as { rows: Array<{ id: number }> };
    expect(await actions.cancelInviteAction(null, form({ id: String(r.rows[0]!.id) }))).toMatchObject({ ok: true, message: "Invite for Neha cancelled." });
    expect(await actions.setMemberAccessAction(null, form({ id: "900", enabled: "0" }))).toMatchObject({ ok: true, message: "Member can no longer sign in, and was signed out." });
    expect(await actions.setMemberAccessAction(null, form({ id: "x", enabled: "1" }))).toMatchObject({ ok: false, message: "That person was not found." });
  });
});
