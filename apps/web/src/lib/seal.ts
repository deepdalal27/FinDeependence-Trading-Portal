/**
 * Sealing for the secrets the web app keeps (the StockScans sign-in, and the sign-in in progress in a cookie):
 * AES-256-GCM under a key derived with HKDF-SHA256 from SESSION_SECRET and a purpose, so a copy of the database alone
 * reveals nothing and each purpose has its own key. The additional data binds a sealed value to where it is kept,
 * so one cannot be moved to another column or cookie. Format: "s1.<iv>.<ciphertext and tag>", base64url.
 *
 * Changing SESSION_SECRET makes every sealed value unreadable: the connection then has to be made again.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const SALT = Buffer.from("findeependence-seal-v1", "utf8");

export function sealKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), SALT, Buffer.from(purpose, "utf8"), 32));
}

export function seal(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `s1.${iv.toString("base64url")}.${body.toString("base64url")}`;
}

/** The plaintext, or null when the value is missing, malformed, tampered with or sealed under another key or place. */
export function unseal(key: Buffer, sealed: string | null | undefined, aad: string): string | null {
  if (!sealed) return null;
  const parts = sealed.split(".");
  if (parts.length !== 3 || parts[0] !== "s1") return null;
  try {
    const iv = Buffer.from(parts[1]!, "base64url");
    const body = Buffer.from(parts[2]!, "base64url");
    if (iv.length !== 12 || body.length < 17) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
