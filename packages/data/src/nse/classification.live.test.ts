/**
 * Opt-in check against the real files (`pnpm test:live`, run on GitHub's runners): NSE's index constituent lists
 * and equity list download from the machine the pipeline runs on, parse, and agree with each other.
 */
import { describe, expect, it } from "vitest";
import { CONSTITUENT_LISTS, createPublicFileFetcher, EQUITY_LIST_MIRRORS, EQUITY_LIST_URL, fetchClassification } from "./classification.js";

const run = process.env.LIVE_MCP_TESTS === "1" ? describe : describe.skip;

run("NSE classification files (live)", () => {
  it("download, parse and fit together", async () => {
    const snap = await fetchClassification(createPublicFileFetcher());
    for (const src of CONSTITUENT_LISTS) expect(Math.abs(snap.listSizes[src.index]! - src.size), src.index).toBeLessThanOrEqual(5);
    expect(snap.stocks.length).toBeGreaterThan(2000);
    expect(snap.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    const byCap = new Map<string, number>();
    const bySector = new Map<string, number>();
    for (const s of snap.stocks) {
      byCap.set(s.marketCapCategory, (byCap.get(s.marketCapCategory) ?? 0) + 1);
      if (s.sector) bySector.set(s.sector, (bySector.get(s.sector) ?? 0) + 1);
    }
    expect(byCap.get("LARGE")).toBeGreaterThanOrEqual(95);
    expect(bySector.size).toBeGreaterThanOrEqual(15);
    expect(bySector.size).toBeLessThanOrEqual(30);
    console.log(JSON.stringify({ asOf: snap.asOf, sources: snap.sources, listSizes: snap.listSizes, byCap: Object.fromEntries(byCap), bySector: Object.fromEntries([...bySector].sort()), issues: snap.issues.length, issueCodes: [...new Set(snap.issues.map((i) => i.code))] }, null, 2));
    // What the files got wrong, so a change in them is visible in the run's log.
    for (const i of snap.issues.filter((x) => x.severity !== "INFO").slice(0, 30)) console.log(`${i.severity} ${i.code} ${i.key}: ${i.message}`);
  });

  // Diagnostic, no assertion: which addresses (first choice and mirrors) answer this machine right now.
  it("report which address of each file answers", async () => {
    const fetchText = createPublicFileFetcher({ retries: 0, timeoutMs: 20_000 });
    for (const url of [...CONSTITUENT_LISTS.flatMap((s) => [s.url, ...s.mirrors]), EQUITY_LIST_URL, ...EQUITY_LIST_MIRRORS]) {
      const t0 = Date.now();
      try {
        const text = await fetchText(url);
        console.log(`OK ${url}: ${text.length} bytes in ${Date.now() - t0} ms, header ${JSON.stringify(text.replace(/^\uFEFF/, "").split(/\r?\n/)[0]?.slice(0, 90))}`);
      } catch (e) {
        console.log(`FAILED ${url}: ${(e instanceof Error ? e.message : String(e)).split("\n").find((l) => l.trim())}`);
      }
    }
  }, 300_000);
});
