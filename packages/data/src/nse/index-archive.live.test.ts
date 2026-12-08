/**
 * Opt-in check against the real files (`pnpm test:live`, run on GitHub's runners): NSE's daily index files
 * download from the machine the pipeline runs on, in the expected format, for recent and older sessions, and a
 * day without a session has no file.
 */
import type { DataQualityIssue } from "@fd/core";
import { describe, expect, it } from "vitest";
import { createPublicFileFetcher } from "./classification.js";
import { fetchIndexCloseFile, indexNameKey, parseIndexCloseFile } from "./index-archive.js";

const run = process.env.LIVE_MCP_TESTS === "1" ? describe : describe.skip;

run("NSE daily index files (live)", () => {
  const fetchText = createPublicFileFetcher({ retries: 2 });
  const read = async (date: string) => {
    const t0 = Date.now();
    const got = await fetchIndexCloseFile(fetchText, date);
    if (!got) return null;
    const issues: DataQualityIssue[] = [];
    const bars = parseIndexCloseFile(date, got.text, { date, retrievedAt: new Date().toISOString() }, issues);
    console.log(`${date}: ${got.url} ${got.text.length} bytes in ${Date.now() - t0} ms, ${bars.length} indices, ${issues.length} issues; header ${JSON.stringify(got.text.split(/\r?\n/)[0])}`);
    for (const i of issues.slice(0, 10)) console.log(`  ${i.severity} ${i.code} ${i.key}: ${i.message}`);
    const byKey = new Map(bars.map((b) => [indexNameKey(b.indexName), b]));
    return { bars, issues, byName: { get: (n: string) => byKey.get(indexNameKey(n)), has: (n: string) => byKey.has(indexNameKey(n)) } };
  };

  it("reads a recent session's file, with the values NSE published", async () => {
    const f = (await read("2026-04-17"))!;
    expect(f).not.toBeNull();
    expect(f.bars.length).toBeGreaterThan(100);
    // values as read from the same file through another route on 2026-12-06
    expect(f.byName.get("Nifty 50")).toMatchObject({ open: 24165.9, high: 24371.9, low: 24096.05, close: 24353.55, pe: 21.38, pb: 3.33, divYield: 1.28 });
    expect(f.byName.get("Nifty Bank")!.close).toBe(56565.7);
    expect(f.byName.get("India VIX")).toMatchObject({ close: 17.21, volume: null, pe: null });
  });

  it("reads older sessions back to 2020 in the same format", async () => {
    for (const date of ["2024-12-05", "2023-06-01", "2022-01-03", "2021-01-04", "2020-12-01"]) {
      const f = await read(date);
      expect(f, date).not.toBeNull();
      expect(f!.issues.filter((i) => i.code !== "ARCHIVE_NO_CLOSE"), date).toEqual([]);
      const nifty = f!.byName.get("Nifty 50");
      expect(nifty?.close, date).toBeGreaterThan(5000);
      // names compared as the loader compares them (without case or spacing); print any other spelling
      for (const name of ["Nifty Bank", "India VIX", "Nifty IT", "NIFTY Midcap 100", "Nifty Smallcap 250"]) {
        expect(f!.byName.has(name), `${date} ${name}`).toBe(true);
        if (f!.byName.get(name)!.indexName !== name) console.log(`  ${date}: "${name}" is spelt "${f!.byName.get(name)!.indexName}"`);
      }
    }
  });

  it("has no file for a holiday or a weekend", async () => {
    expect(await fetchIndexCloseFile(fetchText, "2026-01-26")).toBeNull(); // Republic Day, a Monday
    expect(await fetchIndexCloseFile(fetchText, "2026-04-18")).toBeNull(); // a Saturday
  });
});
