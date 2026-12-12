import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type DbHandle } from "@fd/db";
import type { Db } from "./types";
import * as m from "./members";

let h: DbHandle;
let db: Db;
const NOW = new Date("2026-12-12T07:00:00Z");
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  db = h.db as unknown as Db;
}, 60_000);
afterAll(async () => {
  await h?.close();
});

describe("invites", () => {
  it("checks the name and email", async () => {
    expect(await m.createInvite(db, { name: " ", email: "a@b.in" }, NOW)).toEqual({ ok: false, message: "Enter the person's name." });
    expect(await m.createInvite(db, { name: "Asha", email: "asha" }, NOW)).toMatchObject({ ok: false, message: expect.stringContaining("full email address") });
    expect(await m.createInvite(db, { name: "A\u0007", email: "a@b.in" }, NOW)).toMatchObject({ ok: false });
  });

  it("makes a one-time link, keeps only its hash, and replaces an open invite for the same email", async () => {
    const first = await m.createInvite(db, { name: "Asha  Rao", email: " Asha@Example.IN " }, NOW);
    if (!first.ok) throw new Error(first.message);
    expect(first.invite).toMatchObject({ name: "Asha Rao", email: "asha@example.in" });
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = (await db.execute("select token_hash from member_invites") as unknown as { rows: Array<{ token_hash: string }> }).rows;
    expect(stored.map((r) => r.token_hash)).toEqual([m.tokenHash(first.token)]);

    const second = await m.createInvite(db, { name: "Asha Rao", email: "asha@example.in" }, NOW);
    if (!second.ok) throw new Error(second.message);
    expect(await m.findInvite(db, first.token, NOW)).toEqual({ state: "cancelled" });
    expect(await m.findInvite(db, second.token, NOW)).toMatchObject({ state: "open", name: "Asha Rao", email: "asha@example.in" });
    expect(await m.findInvite(db, second.token, later(m.INVITE_DAYS))).toEqual({ state: "expired" });
    expect(await m.findInvite(db, "x".repeat(43), NOW)).toEqual({ state: "unknown" });
    expect(await m.findInvite(db, "../etc", NOW)).toEqual({ state: "unknown" });

    const people = await m.listPeople(db, NOW);
    expect(people.invites.map((i) => i.email)).toEqual(["asha@example.in"]);
    expect(people.members).toEqual([]);
  });
});

describe("accepting an invite", () => {
  it("makes the account once, then refuses the link", async () => {
    const inv = await m.createInvite(db, { name: "Ravi", email: "ravi@example.in" }, NOW);
    if (!inv.ok) throw new Error(inv.message);
    expect(await m.acceptInvite(db, inv.token, "", "scrypt$hash", NOW)).toEqual({ ok: false, problem: "name" });
    expect(await m.acceptInvite(db, inv.token, "Ravi K", "scrypt$hash", later(8))).toEqual({ ok: false, problem: "expired" });
    const done = await m.acceptInvite(db, inv.token, "Ravi K", "scrypt$hash", NOW);
    if (!done.ok) throw new Error(done.problem);
    expect(await m.acceptInvite(db, inv.token, "Ravi K", "scrypt$hash", NOW)).toEqual({ ok: false, problem: "used" });
    expect(await m.findInvite(db, inv.token, NOW)).toEqual({ state: "used" });

    expect(await m.memberForSignIn(db, " RAVI@example.in")).toEqual({ id: done.memberId, passwordHash: "scrypt$hash", disabled: false });
    expect(await m.memberForSignIn(db, "nobody@example.in")).toBeNull();
    expect(await m.getMember(db, done.memberId)).toMatchObject({ name: "Ravi K", email: "ravi@example.in" });

    // the email now has an account: no second invite
    expect(await m.createInvite(db, { name: "Ravi", email: "ravi@example.in" }, NOW)).toEqual({ ok: false, message: "ravi@example.in already has an account." });
  });

  it("refuses a cancelled invite", async () => {
    const inv = await m.createInvite(db, { name: "Meera", email: "meera@example.in" }, NOW);
    if (!inv.ok) throw new Error(inv.message);
    expect(await m.cancelInvite(db, inv.invite.id, NOW)).toEqual({ ok: true, message: "Invite for Meera cancelled." });
    expect(await m.cancelInvite(db, inv.invite.id, NOW)).toEqual({ ok: false, message: "That invite is no longer open." });
    expect(await m.acceptInvite(db, inv.token, "Meera", "scrypt$hash", NOW)).toEqual({ ok: false, problem: "cancelled" });
  });
});

describe("sessions and access", () => {
  it("ends older sessions on a password change, and all of them when access is removed", async () => {
    const inv = await m.createInvite(db, { name: "Kiran", email: "kiran@example.in" }, NOW);
    if (!inv.ok) throw new Error(inv.message);
    const done = await m.acceptInvite(db, inv.token, "Kiran", "scrypt$old", NOW);
    if (!done.ok) throw new Error(done.problem);
    const id = done.memberId;
    const signedIn = Math.floor(NOW.getTime() / 1000);
    expect(m.sessionAccepted(await m.memberSessionState(db, id), signedIn)).toBe(true);

    const at = await m.changePassword(db, id, "scrypt$new", later(1));
    expect(m.sessionAccepted(await m.memberSessionState(db, id), signedIn)).toBe(false);
    expect(m.sessionAccepted(await m.memberSessionState(db, id), at)).toBe(true);
    expect((await m.memberForSignIn(db, "kiran@example.in"))?.passwordHash).toBe("scrypt$new");

    expect(await m.setMemberAccess(db, id, false, later(2))).toEqual({ ok: true, message: "Kiran can no longer sign in, and was signed out." });
    expect(m.sessionAccepted(await m.memberSessionState(db, id), at)).toBe(false);
    expect((await m.memberForSignIn(db, "kiran@example.in"))?.disabled).toBe(true);
    expect(await m.getMember(db, id)).toBeNull();
    expect(await m.createInvite(db, { name: "Kiran", email: "kiran@example.in" }, NOW)).toMatchObject({ ok: false, message: expect.stringContaining("turned off") });
    expect(await m.setMemberAccess(db, id, false, later(2))).toMatchObject({ ok: false });

    expect(await m.setMemberAccess(db, id, true, later(3))).toEqual({ ok: true, message: "Kiran can sign in again." });
    // the sessions ended by the removal stay ended; a new sign-in works
    expect(m.sessionAccepted(await m.memberSessionState(db, id), at)).toBe(false);
    expect(m.sessionAccepted(await m.memberSessionState(db, id), Math.floor(later(3).getTime() / 1000))).toBe(true);
    expect(m.sessionAccepted(await m.memberSessionState(db, 9999), at)).toBe(false);

    const people = await m.listPeople(db, NOW);
    expect(people.members.map((p) => [p.name, p.disabledAt != null])).toEqual([
      ["Kiran", false],
      ["Ravi K", false],
    ]);
  });
});
