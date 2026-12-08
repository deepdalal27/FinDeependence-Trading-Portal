import { describe, expect, it } from "vitest";
import { SESSION_DAYS, authConfig, createSessionToken, passwordMatches, safeNextPath, verifySessionToken } from "./auth";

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
