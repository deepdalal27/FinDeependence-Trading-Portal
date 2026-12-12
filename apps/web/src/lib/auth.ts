/**
 * Sign-in for a private, invite-only terminal. The owner signs in with one password (PORTAL_PASSWORD); a signing
 * secret (SESSION_SECRET) signs every session. Both are set only in the host's environment, never in the repository.
 *
 * - The owner's session is a signed cookie holding its expiry: "v1.<expiry>.<signature>". The signing key depends on
 *   the password too, so changing the password signs the owner out everywhere.
 * - An invited member's session also names the member and when it started: "m1.<id>.<issued>.<expiry>.<signature>".
 *   The signature alone does not let a member in: the member must still exist, be enabled, and not have changed the
 *   password since the session began (lib/server/members.ts checks that).
 *
 * Without both settings nobody can sign in: the app fails closed.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "fd_session";
export const SESSION_DAYS = 30;
export const MIN_PASSWORD_LENGTH = 12;
export const MIN_SECRET_LENGTH = 32;

export interface AuthConfig {
  password: string;
  secret: string;
}

type Env = Record<string, string | undefined>;

/** The sign-in settings, or null when either is missing or too short (then nobody can sign in). */
export function authConfig(env: Env = process.env): AuthConfig | null {
  const password = env.PORTAL_PASSWORD ?? "";
  const secret = env.SESSION_SECRET ?? "";
  if (password.length < MIN_PASSWORD_LENGTH || secret.length < MIN_SECRET_LENGTH) return null;
  return { password, secret };
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

function signingKey(cfg: AuthConfig): Buffer {
  return createHmac("sha256", cfg.secret).update("fd-session-v1:").update(sha256(cfg.password)).digest();
}

const sign = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** A session token valid for SESSION_DAYS: "v1.<expiry in unix seconds>.<signature>". */
export function createSessionToken(cfg: AuthConfig, now: number = Date.now()): string {
  const payload = `v1.${Math.floor(now / 1000) + SESSION_DAYS * 86_400}`;
  return `${payload}.${sign(signingKey(cfg), payload)}`;
}

export function verifySessionToken(cfg: AuthConfig, token: string | null | undefined, now: number = Date.now()): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1]!)) return false;
  if (Number(parts[1]) * 1000 <= now) return false;
  const expected = Buffer.from(sign(signingKey(cfg), `v1.${parts[1]}`));
  const got = Buffer.from(parts[2]!);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const memberKey = (cfg: AuthConfig) => createHmac("sha256", cfg.secret).update("fd-member-session-v1").digest();

/** Who a valid session belongs to. `issuedAt` is in unix seconds. */
export type Session = { kind: "owner" } | { kind: "member"; memberId: number; issuedAt: number };

/** A member's session token valid for SESSION_DAYS: "m1.<member id>.<issued>.<expiry>.<signature>". */
export function createMemberToken(cfg: AuthConfig, memberId: number, now: number = Date.now()): string {
  if (!Number.isSafeInteger(memberId) || memberId <= 0) throw new Error("member id must be a positive integer");
  const iat = Math.floor(now / 1000);
  const payload = `m1.${memberId}.${iat}.${iat + SESSION_DAYS * 86_400}`;
  return `${payload}.${sign(memberKey(cfg), payload)}`;
}

/**
 * Who the cookie's session belongs to, or null when it is missing, changed, expired or of an unknown kind. For a
 * member this checks the signature and expiry only: the caller must still check the member (lib/server/members.ts).
 */
export function readSession(cfg: AuthConfig, token: string | null | undefined, now: number = Date.now()): Session | null {
  if (!token) return null;
  if (token.startsWith("v1.")) return verifySessionToken(cfg, token, now) ? { kind: "owner" } : null;
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "m1" || !parts.slice(1, 4).every((p) => /^\d{1,12}$/.test(p))) return null;
  const [id, iat, exp] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (id <= 0 || exp * 1000 <= now || iat > exp) return null;
  const expected = Buffer.from(sign(memberKey(cfg), parts.slice(0, 4).join(".")));
  const got = Buffer.from(parts[4]!);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  return { kind: "member", memberId: id, issuedAt: iat };
}

/**
 * A cookie the page's head script reads to hide what is the owner's alone (menus, links) before the first paint.
 * It only changes what is drawn: every owner-only page, action and endpoint checks the signed session itself.
 */
export const ROLE_COOKIE = "fd_role";

/** Constant-time comparison (of digests, so lengths never leak). */
export function passwordMatches(cfg: AuthConfig, attempt: string): boolean {
  return timingSafeEqual(sha256(attempt), sha256(cfg.password));
}

/**
 * Where to go after signing in: only a path on this site ("/stock/TCS"), never another origin ("//evil.example",
 * "https://…", "/\\evil").
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || hasControlCharacter(raw)) return "/";
  return raw.length > 300 ? "/" : raw;
}

/** Tabs, line breaks and other control characters, which browsers strip or treat specially in URLs. */
const hasControlCharacter = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
