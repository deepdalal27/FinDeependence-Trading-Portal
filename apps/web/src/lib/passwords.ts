/**
 * Members' passwords, stored as scrypt hashes with their parameters and a random salt:
 * "scrypt$<N>$<r>$<p>$<salt>$<hash>" (base64url). The parameters travel with each hash, so they can be raised later
 * without breaking older passwords.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

export const MEMBER_PASSWORD_MIN = 10;
export const MEMBER_PASSWORD_MAX = 200;

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
/** scrypt needs 128 * N * r bytes; Node's default ceiling (32 MiB) is exactly that, so leave room. */
const MAX_MEMORY = 64 * 1024 * 1024;

function scrypt(password: string, salt: Buffer, opts: ScryptOptions & { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, KEY_LENGTH, { ...opts, maxmem: MAX_MEMORY }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join("$");
}

/** True when `password` matches `stored`. A malformed hash never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  // Only parameters this code would write (or stronger within reason), so a tampered row cannot exhaust memory.
  if (![n, r, p].every(Number.isSafeInteger) || n < 2 ** 14 || n > 2 ** 17 || (n & (n - 1)) !== 0 || r < 8 || r > 16 || p < 1 || p > 4) return false;
  const salt = Buffer.from(parts[4]!, "base64url");
  const want = Buffer.from(parts[5]!, "base64url");
  if (salt.length < 16 || want.length !== KEY_LENGTH) return false;
  const got = await scrypt(password, salt, { N: n, r, p });
  return timingSafeEqual(got, want);
}

/** A hash to check against when no member has the email given, so a wrong email takes as long as a wrong password. */
let decoy: Promise<string> | null = null;
export function decoyHash(): Promise<string> {
  decoy ??= hashPassword(randomBytes(18).toString("base64url"));
  return decoy;
}

export type PasswordProblem = "short" | "long" | "spaces" | "mismatch";

export const PASSWORD_MESSAGES: Record<PasswordProblem, string> = {
  short: `Use at least ${MEMBER_PASSWORD_MIN} characters for the password.`,
  long: `Use at most ${MEMBER_PASSWORD_MAX} characters for the password.`,
  spaces: "Leave out spaces at the start and end of the password.",
  mismatch: "The two passwords are not the same.",
};

/** Why a new password is refused, or null when it is fine. */
export function passwordProblem(password: string, confirm?: string): PasswordProblem | null {
  if (password.length < MEMBER_PASSWORD_MIN) return "short";
  if (password.length > MEMBER_PASSWORD_MAX) return "long";
  if (password.trim() !== password) return "spaces";
  if (confirm !== undefined && confirm !== password) return "mismatch";
  return null;
}
