import { createHash, randomBytes } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./types";

/**
 * Invited members (invite-only access): invites, accounts, sign-in checks and access changes. Plain functions on a
 * database handle, tested against an in-memory Postgres; the routes and actions check who is asking and call these.
 * Members can read the research pages only. Their rows are never deleted: removing access sets `disabled_at`.
 */

export type Result<T = object> = ({ ok: true; message: string } & T) | { ok: false; message: string };
const fail = (message: string) => ({ ok: false as const, message });

export const INVITE_DAYS = 7;
/** A private circle, not a mailing list. */
export const MAX_MEMBERS = 50;
export const MAX_OPEN_INVITES = 20;

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

/** Postgres timestamps to the second (sessions carry whole seconds). */
const toSeconds = (now: Date) => new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
const asIso = (v: unknown): string => new Date(v as string).toISOString();
const asIsoOrNull = (v: unknown): string | null => (v == null ? null : asIso(v));

// ---------------------------------------------------------------- validation

export const normaliseEmail = (raw: string) => raw.trim().toLowerCase();

const email = z
  .string({ error: "Enter an email address." })
  .transform(normaliseEmail)
  .pipe(z.string().min(3, "Enter an email address.").max(200, "That email address is too long.").regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a full email address, such as name@example.com."));

const personName = z
  .string({ error: "Enter the person's name." })
  .transform((s) => s.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1, "Enter the person's name.").max(80, "Use a shorter name (80 characters at most)."))
  .refine((s) => ![...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f), "Use letters, numbers and spaces in the name.");

export const inviteInput = z.object({ name: personName, email });
export const nameInput = personName;

/** The first problem in a failed parse, as a sentence. */
export const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the details and try again.";

// ---------------------------------------------------------------- invites

/** Invite links carry 32 random bytes; only their SHA-256 is stored. */
export const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface PersonRow {
  id: number;
  name: string;
  email: string;
  createdAt: string;
  lastSignInAt: string | null;
  disabledAt: string | null;
}

export interface InviteRow {
  id: number;
  name: string;
  email: string;
  createdAt: string;
  expiresAt: string;
}

/**
 * A new invite for `input` (name and email), valid INVITE_DAYS. Returns the secret for the link, shown once. An open
 * invite for the same email is replaced. Refused when the email already has an account.
 */
export async function createInvite(db: Db, raw: { name: unknown; email: unknown }, now = new Date()): Promise<Result<{ token: string; invite: InviteRow }>> {
  const parsed = inviteInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const { name, email: mail } = parsed.data;
  const [existing] = await rows<{ disabled_at: unknown }>(db, sql`SELECT disabled_at FROM members WHERE email = ${mail}`);
  if (existing) {
    return fail(existing.disabled_at ? `${mail} had access that you turned off. Turn it back on in the list of people instead.` : `${mail} already has an account.`);
  }
  const [counts] = await rows<{ members: number; open: number }>(
    db,
    sql`SELECT (SELECT count(*)::int FROM members) AS members,
               (SELECT count(*)::int FROM member_invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ${now.toISOString()} AND email <> ${mail}) AS open`,
  );
  if ((counts?.members ?? 0) >= MAX_MEMBERS) return fail(`The portal has ${MAX_MEMBERS} members, the most it allows.`);
  if ((counts?.open ?? 0) >= MAX_OPEN_INVITES) return fail(`${MAX_OPEN_INVITES} invites are waiting to be used. Cancel some before making more.`);

  const token = randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + INVITE_DAYS * 86_400_000).toISOString();
  const invite = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await t.execute(sql`UPDATE member_invites SET revoked_at = ${now.toISOString()} WHERE email = ${mail} AND used_at IS NULL AND revoked_at IS NULL`);
    const [row] = await rows<{ id: number; created_at: unknown; expires_at: unknown }>(
      t,
      sql`INSERT INTO member_invites (token_hash, email, name, created_at, expires_at)
          VALUES (${tokenHash(token)}, ${mail}, ${name}, ${now.toISOString()}, ${expires})
          RETURNING id, created_at, expires_at`,
    );
    return { id: row!.id, name, email: mail, createdAt: asIso(row!.created_at), expiresAt: asIso(row!.expires_at) };
  });
  return { ok: true, message: `Invite made for ${name}.`, token, invite };
}

export type InviteState =
  | { state: "open"; id: number; name: string; email: string; expiresAt: string }
  | { state: "used" | "expired" | "cancelled" | "unknown" };

/** What an invite link leads to. */
export async function findInvite(db: Db, token: string, now = new Date()): Promise<InviteState> {
  if (!TOKEN.test(token)) return { state: "unknown" };
  const [row] = await rows<{ id: number; name: string; email: string; expires_at: unknown; used_at: unknown; revoked_at: unknown }>(
    db,
    sql`SELECT id, name, email, expires_at, used_at, revoked_at FROM member_invites WHERE token_hash = ${tokenHash(token)}`,
  );
  if (!row) return { state: "unknown" };
  if (row.used_at) return { state: "used" };
  if (row.revoked_at) return { state: "cancelled" };
  if (new Date(row.expires_at as string).getTime() <= now.getTime()) return { state: "expired" };
  return { state: "open", id: row.id, name: row.name, email: row.email, expiresAt: asIso(row.expires_at) };
}

/**
 * Turns an open invite into an account with the name and password hash given (the password is checked and hashed by
 * the caller). One use only: the invite's row is locked while the account is made.
 */
export type AcceptProblem = "name" | "invalid" | "used" | "cancelled" | "expired" | "taken";

export const ACCEPT_MESSAGES: Record<AcceptProblem, string> = {
  name: "Enter your name (80 characters at most).",
  invalid: "This invite link is not valid. Ask the person who invited you for a new one.",
  used: "This invite has been used already. Sign in with your email and password.",
  cancelled: "This invite was cancelled. Ask the person who invited you for a new one.",
  expired: "This invite has expired. Ask the person who invited you for a new one.",
  taken: "This email already has an account. Sign in instead.",
};

export async function acceptInvite(
  db: Db,
  token: string,
  rawName: unknown,
  passwordHash: string,
  now = new Date(),
): Promise<{ ok: true; memberId: number } | { ok: false; problem: AcceptProblem }> {
  const no = (problem: AcceptProblem) => ({ ok: false as const, problem });
  const name = nameInput.safeParse(rawName);
  if (!name.success) return no("name");
  if (!TOKEN.test(token)) return no("invalid");
  const at = toSeconds(now);
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const [inv] = await rows<{ id: number; email: string; expires_at: unknown; used_at: unknown; revoked_at: unknown }>(
      t,
      sql`SELECT id, email, expires_at, used_at, revoked_at FROM member_invites WHERE token_hash = ${tokenHash(token)} FOR UPDATE`,
    );
    if (!inv) return no("invalid");
    if (inv.used_at) return no("used");
    if (inv.revoked_at) return no("cancelled");
    if (new Date(inv.expires_at as string).getTime() <= now.getTime()) return no("expired");
    const [taken] = await rows<{ id: number }>(t, sql`SELECT id FROM members WHERE email = ${inv.email}`);
    if (taken) return no("taken");
    const [m] = await rows<{ id: number }>(
      t,
      sql`INSERT INTO members (email, name, password_hash, created_at, sessions_from, last_sign_in_at)
          VALUES (${inv.email}, ${name.data}, ${passwordHash}, ${at}, ${at}, ${at}) RETURNING id`,
    );
    await t.execute(sql`UPDATE member_invites SET used_at = ${at}, member_id = ${m!.id} WHERE id = ${inv.id}`);
    return { ok: true as const, memberId: m!.id };
  });
}

/** Cancels an open invite; its link stops working. */
export async function cancelInvite(db: Db, id: number, now = new Date()): Promise<Result> {
  const done = await rows<{ name: string }>(
    db,
    sql`UPDATE member_invites SET revoked_at = ${now.toISOString()} WHERE id = ${id} AND used_at IS NULL AND revoked_at IS NULL RETURNING name`,
  );
  return done[0] ? { ok: true, message: `Invite for ${done[0].name} cancelled.` } : fail("That invite is no longer open.");
}

// ---------------------------------------------------------------- members

/** The account for a sign-in attempt, or null when no member has that email. */
export async function memberForSignIn(db: Db, rawEmail: string): Promise<{ id: number; passwordHash: string; disabled: boolean } | null> {
  const [row] = await rows<{ id: number; password_hash: string; disabled_at: unknown }>(
    db,
    sql`SELECT id, password_hash, disabled_at FROM members WHERE email = ${normaliseEmail(rawEmail)}`,
  );
  return row ? { id: row.id, passwordHash: row.password_hash, disabled: row.disabled_at != null } : null;
}

export async function recordSignIn(db: Db, id: number, now = new Date()): Promise<void> {
  await db.execute(sql`UPDATE members SET last_sign_in_at = ${now.toISOString()} WHERE id = ${id}`);
}

/** Whether a member may use the portal now, and the earliest session start still accepted (unix seconds). */
export interface SessionState {
  enabled: boolean;
  sessionsFrom: number;
}

export async function memberSessionState(db: Db, id: number): Promise<SessionState | null> {
  const [row] = await rows<{ disabled_at: unknown; sessions_from: unknown }>(db, sql`SELECT disabled_at, sessions_from FROM members WHERE id = ${id}`);
  if (!row) return null;
  return { enabled: row.disabled_at == null, sessionsFrom: Math.floor(new Date(row.sessions_from as string).getTime() / 1000) };
}

/** A member's session is good while the member exists, is enabled, and the session began after the last change. */
export const sessionAccepted = (state: SessionState | null, issuedAt: number) => state != null && state.enabled && issuedAt >= state.sessionsFrom;

export async function getMember(db: Db, id: number): Promise<{ id: number; name: string; email: string; createdAt: string; passwordHash: string } | null> {
  const [row] = await rows<{ id: number; name: string; email: string; created_at: unknown; password_hash: string }>(
    db,
    sql`SELECT id, name, email, created_at, password_hash FROM members WHERE id = ${id} AND disabled_at IS NULL`,
  );
  return row ? { id: row.id, name: row.name, email: row.email, createdAt: asIso(row.created_at), passwordHash: row.password_hash } : null;
}

/**
 * Saves a new password hash. Every session that began before now stops working; the caller gives the member a new
 * one. Returns the second the change took effect.
 */
export async function changePassword(db: Db, id: number, passwordHash: string, now = new Date()): Promise<number> {
  const at = toSeconds(now);
  await db.execute(sql`UPDATE members SET password_hash = ${passwordHash}, sessions_from = ${at} WHERE id = ${id}`);
  return Math.floor(Date.parse(at) / 1000);
}

/** Turns a member's access off (signing them out everywhere) or back on. */
export async function setMemberAccess(db: Db, id: number, enabled: boolean, now = new Date()): Promise<Result> {
  const at = toSeconds(now);
  const done = enabled
    ? await rows<{ name: string }>(db, sql`UPDATE members SET disabled_at = NULL WHERE id = ${id} AND disabled_at IS NOT NULL RETURNING name`)
    : await rows<{ name: string }>(db, sql`UPDATE members SET disabled_at = ${at}, sessions_from = ${at} WHERE id = ${id} AND disabled_at IS NULL RETURNING name`);
  if (!done[0]) return fail("Nothing changed: the list was out of date. It has been reloaded.");
  return { ok: true, message: enabled ? `${done[0].name} can sign in again.` : `${done[0].name} can no longer sign in, and was signed out.` };
}

/** Everyone with an account, and the invites still waiting to be used. */
export async function listPeople(db: Db, now = new Date()): Promise<{ members: PersonRow[]; invites: InviteRow[] }> {
  const members = await rows<{ id: number; name: string; email: string; created_at: unknown; last_sign_in_at: unknown; disabled_at: unknown }>(
    db,
    sql`SELECT id, name, email, created_at, last_sign_in_at, disabled_at FROM members ORDER BY disabled_at IS NOT NULL, lower(name), id`,
  );
  const invites = await rows<{ id: number; name: string; email: string; created_at: unknown; expires_at: unknown }>(
    db,
    sql`SELECT id, name, email, created_at, expires_at FROM member_invites
        WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ${now.toISOString()} ORDER BY created_at DESC`,
  );
  return {
    members: members.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      createdAt: asIso(m.created_at),
      lastSignInAt: asIsoOrNull(m.last_sign_in_at),
      disabledAt: asIsoOrNull(m.disabled_at),
    })),
    invites: invites.map((i) => ({ id: i.id, name: i.name, email: i.email, createdAt: asIso(i.created_at), expiresAt: asIso(i.expires_at) })),
  };
}
