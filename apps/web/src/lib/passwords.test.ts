import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords";

describe("member passwords", () => {
  it("hash with a fresh salt and verify only the right password", async () => {
    const a = await hashPassword("a long enough phrase");
    const b = await hashPassword("a long enough phrase");
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword("a long enough phrase", a)).toBe(true);
    expect(await verifyPassword("a long enough phrase!", a)).toBe(false);
    expect(await verifyPassword("", a)).toBe(false);
  });

  it("never match a malformed or tampered hash", async () => {
    const a = await hashPassword("another phrase here");
    const parts = a.split("$");
    expect(await verifyPassword("another phrase here", "plain")).toBe(false);
    expect(await verifyPassword("another phrase here", ["scrypt", 2 ** 22, ...parts.slice(2)].join("$"))).toBe(false);
    expect(await verifyPassword("another phrase here", [...parts.slice(0, 5), "AAAA"].join("$"))).toBe(false);
  });

  it("explain a weak new password", () => {
    expect(passwordProblem("short")).toBe("short");
    expect(passwordProblem(" padded password ")).toBe("spaces");
    expect(passwordProblem("x".repeat(201))).toBe("long");
    expect(passwordProblem("good password", "other password")).toBe("mismatch");
    expect(passwordProblem("good password", "good password")).toBeNull();
  });
});
