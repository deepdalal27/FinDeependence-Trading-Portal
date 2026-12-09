import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, schema, type DbHandle } from "@fd/db";
import { DEFAULT_ALERT_SETTINGS } from "@fd/quant";
import type { Db } from "./types";
import * as a from "./alerts";

/** The pages' reads of the alerts that the daily load stores (apps/ingest/src/alerts.ts writes them). */
const prov = { source: "test", tool: "test", retrievedAt: "2026-12-08T00:00:00Z" };

let h: DbHandle;
/** The web package sees drizzle's types twice (CommonJS and ESM); at run time they are the same objects. */
let db: Db;

const alert = (key: string, session: string, extra: Partial<typeof schema.alertEvents.$inferInsert> = {}) => ({
  key,
  session,
  kind: "VOLUME",
  symbol: "AAA",
  source: "WATCHLIST",
  severity: 0,
  title: `${key} title`,
  message: `${key} message`,
  detail: { lists: ["Swing ideas"] },
  ...extra,
});

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  db = h.db as unknown as Db;
  await h.db.insert(schema.instrumentClassifications).values({ symbol: "AAA", validFrom: "2026-01-01", listed: true, name: "Alpha Ltd", marketCapCategory: "LARGE", ...prov });
}, 60_000);
afterAll(async () => {
  await h?.close();
});

describe("alerts for the pages", () => {
  it("count nothing, list nothing and report no runs before the first daily load", async () => {
    expect(await a.alertTablesReady(db)).toBe(true);
    expect(await a.countUnreadAlerts(db)).toBe(0);
    expect(await a.getAlerts(db)).toEqual([]);
    expect(await a.getAlertRuns(db)).toEqual({ checkedAt: null, liveCheckedAt: null, telegram: null, telegramAt: null, lastSentAt: null });
    expect(await a.getAlertSettings(db)).toEqual({ settings: { ...DEFAULT_ALERT_SETTINGS }, saved: false });
  });

  it("list the last 90 days, newest session and most important first, and count those unread", async () => {
    await h.db.insert(schema.alertEvents).values([
      alert("OLD", "2026-08-01"),
      alert("VOL", "2026-12-07"),
      alert("STOP", "2026-12-07", { kind: "STOP", source: "HOLDING", severity: 2, detail: { close: 94, level: 95 }, notifiedAt: "2026-12-07T15:40:00Z" }),
      alert("REGIME", "2026-12-07", { kind: "REGIME", symbol: null, source: "MARKET", severity: 1, detail: { label: "SIDEWAYS", previous: "BULLISH" } }),
      alert("EARLIER", "2026-12-04", { readAt: "2026-12-05T04:00:00Z" }),
    ]);
    const rows = await a.getAlerts(db);
    expect(rows.map((r) => r.title)).toEqual(["STOP title", "REGIME title", "VOL title", "EARLIER title"]);
    expect(rows[0]).toMatchObject({ session: "2026-12-07", kind: "STOP", symbol: "AAA", name: "Alpha Ltd", source: "HOLDING", severity: 2, read: false, sentByTelegram: true });
    expect(rows[0]!.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(rows[1]).toMatchObject({ symbol: null, name: null, source: "MARKET", detail: { label: "SIDEWAYS", previous: "BULLISH" } });
    expect(rows[3]).toMatchObject({ read: true, sentByTelegram: false });
    // OLD is more than 90 days before the latest session: neither listed nor counted.
    expect(await a.countUnreadAlerts(db)).toBe(3);
  });

  it("mark every alert read, including any too old to list", async () => {
    expect(await a.markAllAlertsRead(db)).toEqual({ ok: true, message: "Marked 4 alerts read." });
    expect(await a.countUnreadAlerts(db)).toBe(0);
    expect((await a.getAlerts(db)).every((r) => r.read)).toBe(true);
    expect(await a.markAllAlertsRead(db)).toEqual({ ok: true, message: "There were no unread alerts." });
  });

  it("report when the checks and the Telegram message last ran", async () => {
    await h.db.insert(schema.ingestionRuns).values([
      { kind: "alerts", status: "SUCCEEDED", stats: { newAlerts: 3 }, startedAt: "2026-12-07T15:30:00Z", finishedAt: "2026-12-07T15:31:00Z" },
      { kind: "alerts", status: "FAILED", stats: {}, startedAt: "2026-12-08T15:30:00Z", finishedAt: "2026-12-08T15:31:00Z" },
      { kind: "notify", status: "SUCCEEDED", stats: { telegram: 1, sent: 3 }, startedAt: "2026-12-07T15:31:00Z", finishedAt: "2026-12-07T15:32:00Z" },
      { kind: "notify", status: "SUCCEEDED", stats: { telegram: 0, sent: 0 }, startedAt: "2026-12-08T02:20:00Z", finishedAt: "2026-12-08T02:21:00Z" },
      // checks during the session: one that could not reach every stock still counts as a check, a failed one does not
      { kind: "live-alerts", status: "PARTIAL", stats: { checked: 2 }, startedAt: "2026-12-08T07:22:00Z", finishedAt: "2026-12-08T07:23:00Z" },
      { kind: "live-alerts", status: "FAILED", stats: {}, startedAt: "2026-12-08T07:37:00Z", finishedAt: "2026-12-08T07:38:00Z" },
    ]);
    expect(await a.getAlertRuns(db)).toEqual({
      checkedAt: "2026-12-07T15:31:00Z",
      liveCheckedAt: "2026-12-08T07:23:00Z",
      telegram: "nothing new",
      telegramAt: "2026-12-08T02:21:00Z",
      lastSentAt: "2026-12-07T15:32:00Z",
    });
    // A send that failed shows as failed until a later run succeeds; one still running does not count.
    await h.db.insert(schema.ingestionRuns).values([
      { kind: "notify", status: "FAILED", stats: { failures: 0 }, error: "Telegram refused the message (HTTP 400)", startedAt: "2026-12-08T15:31:00Z", finishedAt: "2026-12-08T15:32:00Z" },
      { kind: "notify", status: "RUNNING", stats: {}, startedAt: "2026-12-08T17:44:00Z" },
    ]);
    expect(await a.getAlertRuns(db)).toMatchObject({ telegram: "failed", telegramAt: "2026-12-08T15:32:00Z", lastSentAt: "2026-12-07T15:32:00Z" });
  });

  it("save the switches over the defaults, and refuse a volume multiple out of range", async () => {
    const parsed = a.alertSettingsInput.parse({ regime: "on", volumeMultiple: "3" });
    expect(parsed).toEqual({ stopsAndTargets: false, watchLevels: false, callChanges: false, regime: true, breakouts: false, unusualVolume: false, duringSession: false, telegram: false, volumeMultiple: 3 });
    expect(await a.saveAlertSettings(db, parsed)).toEqual({ ok: true, message: "Saved the alert settings. They apply from the next check." });
    expect(await a.getAlertSettings(db)).toEqual({ settings: parsed, saved: true });
    for (const volumeMultiple of ["", "1", "11", "abc"]) {
      expect(a.alertSettingsInput.safeParse({ volumeMultiple }).success, volumeMultiple).toBe(false);
    }
  });

  it("count as unknown, not as an error, before the daily load adds the tables or when the count fails", async () => {
    const failing = (code: string) => ({ execute: async () => Promise.reject(Object.assign(new Error("failed"), { cause: { code } })) }) as unknown as Db;
    expect(await a.countUnreadAlerts(failing("42P01"))).toBeNull();
    expect(await a.countUnreadAlerts(failing("57P01"))).toBeNull();
  });
});
