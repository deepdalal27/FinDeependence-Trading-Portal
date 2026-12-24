import { gzipSync } from "node:zlib";
import { OpenDataError, writeZip, type ToolCaller } from "@fd/data";
import { openDb, readMacroPoints, schema, type DbHandle } from "@fd/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JobDeps } from "./jobs.js";
import { recentNews, runMacro, runNews } from "./open-data.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
const NOW = new Date("2026-01-08T14:00:00Z");

const zip = (rows: string[]) => writeZip([{ name: "x.csv", data: rows.join("\n") }]);
const macroGet = (over: Record<string, string> = {}) => async (url: string): Promise<Uint8Array> => {
  if (url.includes("ecb.europa.eu")) {
    if (over.ecb) throw new OpenDataError(over.ecb, 500);
    return Buffer.from("CURRENCY,TIME_PERIOD,OBS_VALUE\nINR,2026-01-07,100\nUSD,2026-01-07,1.25");
  }
  if (url.includes("treasury.gov")) return Buffer.from('<m:properties><d:NEW_DATE>2026-01-07T00:00:00</d:NEW_DATE><d:BC_2YEAR>4.1</d:BC_2YEAR><d:BC_10YEAR>4.6</d:BC_10YEAR></m:properties>');
  if (url.includes("brent")) return Buffer.from("Date,Price\n2026-01-07,61.5");
  if (url.includes("CBPOL")) return zip(["FREQ:F,REF_AREA:R,UNIT_MEASURE:U,TIME_PERIOD:T,OBS_VALUE:V", "D: Daily,IN: India,368: Per cent,2025-12-01,5.5"]);
  return zip(["FREQ:F,REF_AREA:R,UNIT_MEASURE:U,TIME_PERIOD:T,OBS_VALUE:V", 'M: Monthly,IN: India,"771: Year-on-year changes, in per cent",2025-11,4.2']);
};

const row = (path: string, title: string, host = "www.livemint.com", date = "2026-01-08T10:00:00Z") => ({ url: `https://${host}/${path}`, title, date, lang: "en" });
/** One file at 10:01 UTC on 8 January with the given articles; every other minute has none. */
const newsGet = (rows: unknown[], stamp = "202601081001") => {
  const asked: string[] = [];
  return { asked, get: async (url: string): Promise<Uint8Array> => {
    asked.push(url);
    if (url.includes(stamp)) return gzipSync(rows.map((r) => JSON.stringify(r)).join("\n"));
    throw new OpenDataError("HTTP 404", 404);
  } };
};

describe("open data jobs", () => {
  let h: DbHandle;
  let deps: JobDeps;
  beforeAll(async () => {
    h = await openDb({ url: null, dataDir: "memory" });
    deps = { db: h.db, bhavcopy: noCalls, live: noCalls, now: () => NOW };
    await h.db.insert(schema.instruments).values([["DEMOCAB", "Demo Cables Ltd"], ["ORBIT", "Orbit Mills Limited"], ["NONAME", null]].map(([symbol, name]) => ({
      exchange: "NSE", symbol: symbol!, series: "EQ", name, source: "TEST", tool: "test", retrievedAt: NOW.toISOString(),
    })));
  }, 60_000);
  afterAll(async () => h?.close());
  beforeEach(async () => {
    for (const t of [schema.newsMentions, schema.newsItems, schema.macroPoints, schema.ingestionWatermarks, schema.ingestionRuns]) await h.db.delete(t);
  });

  it("stores each macro series with its source, and reads the large BIS files only every few days", async () => {
    expect(await runMacro(deps, { get: macroGet() })).toMatchObject({ status: "SUCCEEDED", points: 6 });
    const rows = await readMacroPoints(h.db, ["USDINR", "INDIA_REPO_RATE", "INDIA_CPI_YOY"], "2025-01-01");
    expect(rows).toEqual([{ series: "INDIA_CPI_YOY", date: "2025-11-30", value: 4.2 }, { series: "INDIA_REPO_RATE", date: "2025-12-01", value: 5.5 }, { series: "USDINR", date: "2026-01-07", value: 80 }]);
    const asked: string[] = [];
    const get = macroGet();
    const again = await runMacro(deps, { get: (u) => (asked.push(u), get(u)) });
    expect(again).toMatchObject({ status: "SUCCEEDED", points: 0 }); // nothing changed, nothing rewritten
    expect(asked.some((u) => u.includes("bis.org"))).toBe(false);
  });

  it("one macro source failing leaves the others stored and says which", async () => {
    expect(await runMacro(deps, { get: macroGet({ ecb: "HTTP 500" }) })).toMatchObject({ status: "PARTIAL", points: 5, failures: 1 });
  });

  it("keeps headlines that name a company or are about the economy, once each", async () => {
    const { get } = newsGet([
      row("1", "Demo Cables shares jump on order win"), row("1", "Demo Cables shares jump on order win"),
      row("2", "RBI holds repo rate, rupee steady"), row("3", "Ten recipes for winter"), row("4", "RBI rate decision and your horoscope today"),
    ]);
    expect(await runNews(deps, { get })).toMatchObject({ status: "SUCCEEDED", files: 1, kept: 2, stored: 2, adverse: 0 });
    const items = await h.db.select().from(schema.newsItems);
    expect(items.map((i) => [i.title, i.macro]).sort()).toEqual([["Demo Cables shares jump on order win", false], ["RBI holds repo rate, rupee steady", true]]);
    expect(await h.db.select().from(schema.newsMentions)).toMatchObject([{ symbol: "DEMOCAB", adverse: null }]);
  });

  it("goes on from the last run instead of reading ten days again", async () => {
    await runNews(deps, { get: newsGet([row("1", "Demo Cables shares jump on order win")]).get });
    const later = { ...deps, now: () => new Date(NOW.getTime() + 3 * 3_600_000) };
    const second = newsGet([row("5", "Orbit Mills Q3 profit rises")], "202601081501");
    expect(await runNews(later, { get: second.get })).toMatchObject({ stored: 1 });
    expect(second.asked.length).toBe(4 * 60); // three hours on, one hour again
  });

  it("applies changed matching rules to the headlines already stored, once", async () => {
    await runNews(deps, { get: newsGet([row("1", "Demo Cables shares jump on order win"), row("2", "Orbit Mills Q3 profit rises"), row("3", "RBI holds repo rate, rupee steady")]).get });
    // as older rules would have left it: a wrong company, a wrong tag, and no note of which rules were used
    const items = await h.db.select().from(schema.newsItems);
    const id = (t: string) => items.find((i) => i.title.startsWith(t))!.id;
    await h.db.insert(schema.newsMentions).values([{ newsId: id("Demo"), symbol: "ORBIT", adverse: "RAID" }, { newsId: id("RBI"), symbol: "DEMOCAB", adverse: null }]);
    await h.db.update(schema.ingestionRuns).set({ stats: { throughMs: NOW.getTime() - 20 * 60_000 } });
    const later = { ...deps, now: () => new Date(NOW.getTime() + 3 * 3_600_000) };
    expect(await runNews(later, { get: newsGet([], "202601081501").get })).toMatchObject({ rematched: 2 });
    expect((await h.db.select().from(schema.newsMentions)).map((x) => [x.newsId, x.symbol, x.adverse]).sort()).toEqual([[id("Demo"), "DEMOCAB", null], [id("Orbit"), "ORBIT", null]].sort());
    expect(await h.db.select().from(schema.newsItems)).toHaveLength(3); // no headline is removed
    const third = await runNews({ ...deps, now: () => new Date(NOW.getTime() + 4 * 3_600_000) }, { get: newsGet([], "202601081601").get });
    expect(third).not.toHaveProperty("rematched");
  });

  it("no file at all is a failure, not a quiet day, and the next run starts from the same place", async () => {
    await expect(runNews(deps, { get: newsGet([], "none").get })).rejects.toThrow(/no article list/);
    expect(await recentNews(deps)).toBeNull();
  });

  it("gives the scores what each company's headlines report", async () => {
    await runNews(deps, { get: newsGet([
      row("1", "NCLT admits insolvency plea against Orbit Mills"), row("2", "NCLT admits insolvency petition against Orbit Mills", "www.moneycontrol.com"), row("3", "Demo Cables shares jump on order win"),
    ]).get });
    const news = (await recentNews(deps))!;
    expect(news.covered.has("DEMOCAB")).toBe(true);
    expect(news.covered.has("NONAME")).toBe(false);
    expect(news.bySymbol.get("DEMOCAB")).toEqual({ headlines: 1, adverse: [] });
    expect(news.bySymbol.get("ORBIT")).toMatchObject({ headlines: 2, adverse: [{ tag: "INSOLVENCY" }, { tag: "INSOLVENCY" }] });
    expect(await recentNews({ ...deps, now: () => new Date(NOW.getTime() + 5 * 86_400_000) })).toBeNull(); // too old to say anything
  });
});
