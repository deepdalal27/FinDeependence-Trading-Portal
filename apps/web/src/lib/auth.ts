/**
 * Sign-in for a private, single-user terminal. One password (PORTAL_PASSWORD) and a signing secret (SESSION_SECRET),
 * both set only in the host's environment, never in the repository. A session is a signed cookie holding its expiry;
 * the signing key depends on the password too, so changing the password signs everyone out.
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
