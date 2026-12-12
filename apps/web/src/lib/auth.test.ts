import { describe, expect, it } from "vitest";
import { SESSION_DAYS, authConfig, createMemberToken, createSessionToken, passwordMatches, readSession, safeNextPath, verifySessionToken } from "./auth";

const cfg = { password: "correct horse battery", secret: "s".repeat(40) };
const NOW = Date.UTC(2026, 11, 8, 10, 0, 0);

describe("authConfig", () => {
  it("fails closed without both settings or with short ones", () => {
    expect(authConfig({})).toBeNull();
    expect(authConfig({ PORTAL_PASSWORD: cfg.password })).toBeNull();
    expect(authConfig({ PORTAL_PASSWORD: "short", SESSION_SECRET: cfg.secret })).toBeNull();
    expect(authConfig({ PORTAL_PASSWORD: cfg.password, SESSION_SECRET: "too-short-secret" })).toBeNull();
    expect(authConfig({ PORTAL_PASSWORD: cfg.password, SESSION_SECRET: cfg.secret })).toEqual(cfg);
  });
});

describe("session tokens", () => {
  it("verifies its own token until it expires", () => {
    const token = createSessionToken(cfg, NOW);
    expect(verifySessionToken(cfg, token, NOW)).toBe(true);
    expect(verifySessionToken(cfg, token, NOW + (SESSION_DAYS * 86_400 - 60) * 1000)).toBe(true);
    expect(verifySessionToken(cfg, token, NOW + SESSION_DAYS * 86_400 * 1000)).toBe(false);
  });

  it("rejects a changed expiry, signature or format", () => {
    const token = createSessionToken(cfg, NOW);
    const [v, exp, sig] = token.split(".");
    expect(verifySessionToken(cfg, `${v}.${Number(exp) + 86_400}.${sig}`, NOW)).toBe(false);
    expect(verifySessionToken(cfg, `${v}.${exp}.${sig!.slice(0, -2)}AA`, NOW)).toBe(false);
    expect(verifySessionToken(cfg, `v2.${exp}.${sig}`, NOW)).toBe(false);
    expect(verifySessionToken(cfg, `${v}.${exp}`, NOW)).toBe(false);
    expect(verifySessionToken(cfg, "", NOW)).toBe(false);
    expect(verifySessionToken(cfg, null, NOW)).toBe(false);
  });

  it("is invalidated by a new secret or a new password", () => {
    const token = createSessionToken(cfg, NOW);
    expect(verifySessionToken({ ...cfg, secret: "t".repeat(40) }, token, NOW)).toBe(false);
    expect(verifySessionToken({ ...cfg, password: "another long password" }, token, NOW)).toBe(false);
  });
});

describe("passwordMatches", () => {
  it("accepts only the exact password", () => {
    expect(passwordMatches(cfg, cfg.password)).toBe(true);
    expect(passwordMatches(cfg, `${cfg.password} `)).toBe(false);
    expect(passwordMatches(cfg, "")).toBe(false);
  });
});

describe("safeNextPath", () => {
  it("keeps paths on this site", () => {
    expect(safeNextPath("/stock/TCS")).toBe("/stock/TCS");
    expect(safeNextPath("/scanner?q=bank")).toBe("/scanner?q=bank");
  });

  it("sends anything else home", () => {
    for (const bad of [null, undefined, "", "stock", "//evil.example", "/\\evil.example", "https://evil.example", "/ok\tpath", "/ok\npath", `/${"a".repeat(400)}`]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });
});

describe("member sessions", () => {
  it("name the member and when the session began", () => {
    const token = createMemberToken(cfg, 7, NOW);
    expect(token).toMatch(/^m1\.7\.\d+\.\d+\.[A-Za-z0-9_-]+$/);
    expect(readSession(cfg, token, NOW)).toEqual({ kind: "member", memberId: 7, issuedAt: NOW / 1000 });
    expect(readSession(cfg, createSessionToken(cfg, NOW), NOW)).toEqual({ kind: "owner" });
    expect(readSession(cfg, null, NOW)).toBeNull();
  });

  it("expire, and refuse a changed member, start, expiry or signature", () => {
    const token = createMemberToken(cfg, 7, NOW);
    const [v, id, iat, exp, sig] = token.split(".");
    expect(readSession(cfg, token, NOW + SESSION_DAYS * 86_400 * 1000)).toBeNull();
    expect(readSession(cfg, [v, 8, iat, exp, sig].join("."), NOW)).toBeNull();
    expect(readSession(cfg, [v, id, Number(iat) + 60, exp, sig].join("."), NOW)).toBeNull();
    expect(readSession(cfg, [v, id, iat, Number(exp) + 86_400, sig].join("."), NOW)).toBeNull();
    expect(readSession(cfg, [v, id, iat, exp, `${sig!.slice(0, -2)}AA`].join("."), NOW)).toBeNull();
    expect(readSession(cfg, ["v1", id, iat, exp, sig].join("."), NOW)).toBeNull();
    expect(readSession({ ...cfg, secret: "t".repeat(40) }, token, NOW)).toBeNull();
  });

  it("do not let a member's token pass as the owner's, or the other way round", () => {
    const member = createMemberToken(cfg, 1, NOW);
    expect(verifySessionToken(cfg, member, NOW)).toBe(false);
    const owner = createSessionToken(cfg, NOW);
    expect(readSession(cfg, `m1.1.${owner.split(".")[1]}.${owner.split(".")[1]}.${owner.split(".")[2]}`, NOW)).toBeNull();
  });

  it("refuse a member id that is not a positive whole number", () => {
    expect(() => createMemberToken(cfg, 0, NOW)).toThrow();
    expect(() => createMemberToken(cfg, 1.5, NOW)).toThrow();
  });
});
