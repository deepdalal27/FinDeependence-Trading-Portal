/**
 * Opt-in check against NSE's real company filings (`pnpm test:live`, run on GitHub's runners): the listings answer
 * from the machine the pipeline runs on, and real XBRL files read into the statement lines, bank ratios and
 * holdings the fundamentals use. Reference figures were read from the same public filings in December 2026.
 */
import { describe, expect, it } from "vitest";
import { periodsFromFiling } from "./assemble.js";
import { companyNameKey, createNseFilingsClient, listCompanyFilings, listCompanyShareholding, listIntegratedFilingsBetween, listPledges, type FilingListing } from "./client.js";
import { readResultsFiling } from "./results.js";

const run = process.env.LIVE_MCP_TESTS === "1" ? describe : describe.skip;

run("NSE company filings (live)", () => {
  const client = createNseFilingsClient({ log: console.log, timeoutMs: 30_000 });
  const T = 180_000; // per test: a few calls, a few seconds each at most
  const latestOf = (ls: FilingListing[]) => [...ls].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd) || (a.filedAt ?? "").localeCompare(b.filedAt ?? "")).at(-1)!;
  const read = async (l: FilingListing) => {
    const t0 = Date.now();
    const parsed = readResultsFiling(await client.file(l.xbrl), l.xbrl);
    console.log(`${l.symbol} ${l.basis} ${l.periodEnd} (${l.format}): ${parsed.layout}, ${parsed.issues.length} issues [${parsed.issues.map((i) => i.code).join(", ")}] in ${Date.now() - t0} ms`);
    return parsed;
  };

  it("lists a manufacturer's filings and reads its FY24 consolidated results (Polycab)", async () => {
    const t0 = Date.now();
    const ls = await listCompanyFilings(client, "POLYCAB");
    console.log(`first listing (with the session page) in ${Date.now() - t0} ms`);
    console.log(`POLYCAB: ${ls.length} filings listed (${ls.filter((l) => l.format === "INTEGRATED").length} integrated), periods ${ls.map((l) => l.periodEnd).sort()[0]} to ${latestOf(ls).periodEnd}`);
    expect(ls.length).toBeGreaterThan(20);
    expect(ls.some((l) => l.format === "INTEGRATED")).toBe(true);
    expect(ls.every((l) => l.xbrl.startsWith("https://"))).toBe(true);

    const fy24 = latestOf(ls.filter((l) => l.basis === "CONSOLIDATED" && l.periodEnd === "2024-03-31"));
    const parsed = await read(fy24);
    expect(parsed.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    expect([parsed.layout, parsed.basis, parsed.fiscalYearEnd]).toEqual(["INDUSTRIAL", "CONSOLIDATED", "2024-03-31"]);
    const year = periodsFromFiling(fy24, parsed).find((p) => p.kind === "FY")!;
    // FY24 as filed: profit attributable to owners ₹1,784.05 crore, basic EPS ₹118.93, 15.02 crore shares
    expect(year.values.pat!).toBeCloseTo(1784.05, 1);
    expect(year.values.eps!).toBeCloseTo(118.93, 2);
    expect(parsed.shares!).toBeCloseTo(150_236_000, -5);
    expect(year.values.revenue!).toBeGreaterThan(15_000);
    expect(year.values.cfo).not.toBeUndefined(); // the year's cash flow comes with the annual filing
    expect(year.values.totalAssets).not.toBeUndefined();

    const latest = latestOf(ls.filter((l) => l.basis === "CONSOLIDATED"));
    const now = await read(latest);
    expect(now.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    expect(now.current?.values.revenue ?? 0).toBeGreaterThan(0);
  }, T);

  it("reads a bank's NPA and capital ratios from its standalone results (SBI)", async () => {
    const ls = await listCompanyFilings(client, "SBIN");
    const latest = latestOf(ls.filter((l) => l.basis === "STANDALONE"));
    const parsed = await read(latest);
    expect(parsed.layout).toBe("BANK");
    expect(parsed.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    const r = parsed.lender!;
    console.log(`SBIN ${latest.periodEnd}: GNPA ${r?.gnpaPct}%, NNPA ${r?.nnpaPct}%, CET1 ${r?.cet1Pct}%, Tier 1 ${r?.tier1Pct}%`);
    expect(r).not.toBeNull();
    expect(r.gnpaPct!).toBeGreaterThan(0.3);
    expect(r.gnpaPct!).toBeLessThan(10);
    expect(r.nnpaPct!).toBeLessThanOrEqual(r.gnpaPct!);
    expect(r.cet1Pct!).toBeGreaterThan(8);
    expect(r.cet1Pct!).toBeLessThan(25);
  }, T);

  it("lists shareholding patterns and every company's promoter pledges", async () => {
    const sh = (await listCompanyShareholding(client, "POLYCAB")).filter((s) => /-(03-31|06-30|09-30|12-31)$/.test(s.periodEnd));
    const last = [...sh].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).at(-1)!;
    console.log(`POLYCAB: ${sh.length} quarterly shareholding patterns, latest ${last.periodEnd}: promoters ${last.promoterPct}%`);
    expect(sh.length).toBeGreaterThan(8);
    expect(last.promoterPct!).toBeGreaterThan(50);
    expect(last.promoterPct!).toBeLessThan(80);
    expect(last.promoterPct! + last.publicPct!).toBeCloseTo(100, 0);

    const pledges = await listPledges(client);
    const dated = pledges.filter((p) => p.asOf && p.promoterPledgedPct != null);
    console.log(`pledges: ${pledges.length} companies, ${dated.length} dated with a figure, ${pledges.filter((p) => (p.promoterPledgedPct ?? 0) > 0).length} with promoter shares pledged`);
    expect(pledges.length).toBeGreaterThan(1000);
    expect(dated.length / pledges.length).toBeGreaterThan(0.9);
    // names are matched to symbols without case, punctuation or "Limited"
    expect(new Set(pledges.map((p) => companyNameKey(p.companyName))).size).toBeGreaterThan(pledges.length * 0.98);
  }, T);

  it("lists every company's integrated filings over a fortnight, page by page", async () => {
    const rows = await listIntegratedFilingsBetween(client, "2026-11-01", "2026-11-15");
    console.log(`integrated filings 1–15 Nov 2026: ${rows.length} (${new Set(rows.map((r) => r.symbol)).size} companies), ${client.stats.apiCalls} API calls so far`);
    expect(rows.length).toBeGreaterThan(1000);
    expect(rows.every((r) => r.periodEnd <= "2026-11-15" && r.format === "INTEGRATED")).toBe(true);
  }, T);
});
