/**
 * Opt-in check against the real files (`pnpm test:live`, run on GitHub's runners): NSE's daily bhavcopy archive
 * downloads from the machine the pipeline runs on, in both formats, with the values NSE published, and its list of
 * symbol changes reads. Values below were read from the same files on 2026-12-08.
 */
import type { DataQualityIssue } from "@fd/core";
import { describe, expect, it } from "vitest";
import { createPublicBinaryFetcher, createPublicFileFetcher } from "./classification.js";
import { fetchBhavcopyArchive, parseBhavcopyArchive, parseSymbolChanges, SYMBOL_CHANGE_URLS, symbolResolver, unzipBhavcopyArchive } from "./bhavcopy-archive.js";

const run = process.env.LIVE_MCP_TESTS === "1" ? describe : describe.skip;

run("NSE bhavcopy archive (live)", () => {
  const fetchBytes = createPublicBinaryFetcher({ retries: 2 });
  const read = async (date: string) => {
    const t0 = Date.now();
    const got = await fetchBhavcopyArchive(fetchBytes, date);
    if (!got) return null;
    const issues: DataQualityIssue[] = [];
    const r = parseBhavcopyArchive(got.name, unzipBhavcopyArchive(got.name, got.bytes), { date }, issues);
    console.log(`${date}: ${got.url} ${got.bytes.length} bytes in ${Date.now() - t0} ms, ${r.format}, ${r.bars.length} equities, ${r.otherRows} other rows, ${r.untraded} untraded, ${issues.length} issues`);
    for (const i of issues.slice(0, 10)) console.log(`  ${i.severity} ${i.code} ${i.key}: ${i.message}`);
    return { ...r, issues, bySymbol: new Map(r.bars.map((b) => [b.symbol, b])) };
  };

  it("reads a session in the older format, with stocks since merged away", async () => {
    const f = (await read("2022-01-06"))!;
    expect(f.format).toBe("CM_BHAV");
    expect(f.issues.length).toBeLessThan(5); // printed above: rows NSE published that do not form a bar
    expect(f.bars.length).toBeGreaterThan(1500);
    expect(f.bySymbol.get("HDFC")).toMatchObject({ series: "EQ", isin: "INE001A01036", open: 2646.35, high: 2654.75, low: 2603.5, close: 2620.4, volume: 4616700 });
    expect(f.bySymbol.get("MINDTREE")!.close).toBe(4611.6);
    expect(f.bySymbol.get("LTI")!.close).toBe(7191.25);
  });

  it("reads a session in the UDiFF format", async () => {
    const f = (await read("2024-07-08"))!;
    expect(f.format).toBe("UDIFF");
    expect(f.issues.length).toBeLessThan(5);
    expect(f.bars.length).toBeGreaterThan(1800);
    expect(f.bySymbol.get("TASTYBITE")).toMatchObject({ series: "EQ", isin: "INE488B01017", open: 10400.1, high: 10534.5, low: 10191, close: 10273.2, volume: 2793 });
  });

  it("has no file for a day without a session", async () => {
    expect(await fetchBhavcopyArchive(fetchBytes, "2026-01-26")).toBeNull(); // Republic Day, a Monday
    expect(await fetchBhavcopyArchive(fetchBytes, "2022-01-26")).toBeNull();
  });

  it("reads NSE's list of symbol changes", async () => {
    const text = await createPublicFileFetcher({ retries: 2 })(SYMBOL_CHANGE_URLS[0]!);
    const issues: DataQualityIssue[] = [];
    const changes = parseSymbolChanges("symbolchange.csv", text, issues);
    console.log(`symbol changes: ${changes.length}, ${issues.length} unreadable rows`);
    expect(changes.length).toBeGreaterThan(1000);
    const resolve = symbolResolver(changes);
    expect(resolve("LTI", "2022-01-06")).toBe("LTM"); // LTI → LTIM (Dec 2022) → LTM (Feb 2026)
    expect(resolve("ADANITRANS", "2023-01-02")).toBe("ADANIENSOL");
    expect(resolve("ZOMATO", "2024-01-01")).toBe("ETERNAL");
  });
});
