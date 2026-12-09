import { describe, expect, it } from "vitest";
import {
  companyNameKey, createNseFilingsClient, FILINGS_PAGE, fromIntegratedRow, fromOldResultRow, fromPledgeRow, fromShpRow, listCompanyFilings,
  listIntegratedFilingsBetween, nseDate, nseInstant, NseHttpError, type HttpGet,
} from "./client.js";

const X = "https://nsearchives.nseindia.in/corporate/xbrl/";

describe("listing rows", () => {
  it("reads dates and IST timestamps", () => {
    expect(nseDate("30-SEP-2026")).toBe("2026-09-30");
    expect(nseDate("01-Oct-2024")).toBe("2024-10-01");
    expect(nseDate("-")).toBeNull();
    expect(nseInstant("30-Jul-2026 17:17:53")).toBe("2026-07-30T11:47:53.000Z");
  });

  it("maps old-format results and integrated filings to one listing shape", () => {
    expect(fromOldResultRow({
      symbol: "TESTCO", fromDate: "01-Jan-2024", toDate: "31-Mar-2024", consolidated: "Consolidated", audited: "Audited", broadCastDate: "10-May-2024 15:30:00",
      filingDate: "10-May-2024 15:20:00", xbrl: `${X}INDAS_1.xml`, reInd: "N",
    })).toEqual({
      symbol: "TESTCO", format: "RESULTS", basis: "CONSOLIDATED", periodStart: "2024-01-01", periodEnd: "2024-03-31", audited: true,
      filedAt: "2024-05-10T10:00:00.000Z", revision: false, xbrl: `${X}INDAS_1.xml`,
    });
    expect(fromOldResultRow({ symbol: "TESTCO", toDate: "31-Mar-2024", consolidated: "Non-Consolidated", audited: "Un-Audited", xbrl: `${X}INDAS_2.xml` }))
      .toMatchObject({ basis: "STANDALONE", audited: false, filedAt: null });
    expect(fromIntegratedRow({
      symbol: "TESTCO", qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", type_Sub: "Revision", consolidated: "Standalone", audited: "Un-Audited",
      broadcast_Date: "30-Oct-2026 18:01:02", creation_Date: "30-Oct-2026 17:59:00", xbrl: `${X}INTEGRATED_FILING_INDAS_9_WEB.xml`,
    })).toEqual({
      symbol: "TESTCO", format: "INTEGRATED", basis: "STANDALONE", periodStart: null, periodEnd: "2026-09-30", audited: false, filedAt: "2026-10-30T12:31:02.000Z",
      revision: true, xbrl: `${X}INTEGRATED_FILING_INDAS_9_WEB.xml`,
    });
    // governance filings, and links outside NSE's archive, are not results
    expect(fromIntegratedRow({ symbol: "TESTCO", qe_Date: "30-SEP-2026", type: "Integrated Filing- Governance", xbrl: `${X}G.xml` })).toBeNull();
    expect(fromIntegratedRow({ symbol: "TESTCO", qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", xbrl: "https://example.com/a.xml" })).toBeNull();
    expect(fromOldResultRow({ symbol: "TESTCO", toDate: "31-Mar-2024", xbrl: "-" })).toBeNull();
  });

  it("maps shareholding and pledge rows", () => {
    expect(fromShpRow({ symbol: "TESTCO", date: "30-SEP-2026", submissionDate: "15-OCT-2026", pr_and_prgrp: "54.12", public_val: "45.88", xbrl: `${X}SHP_1.xml`, revisedData: "N" }))
      .toEqual({ symbol: "TESTCO", periodEnd: "2026-09-30", filedAt: "2026-10-14T18:30:00.000Z", promoterPct: 54.12, publicPct: 45.88, xbrl: `${X}SHP_1.xml`, revised: false });
    expect(fromPledgeRow({ comName: "Testco Limited", shp: "30-Sep-2026", broadcastDt: "20-Oct-2026 11:00:00", percPromoterShares: "12.50", percPromoterHolding: "54.12", percSharesPledged: "6.77", totIssuedShares: "50000000" }))
      .toEqual({ companyName: "Testco Limited", asOf: "2026-09-30", filedAt: "2026-10-20T05:30:00.000Z", promoterPledgedPct: 12.5, promoterPct: 54.12, allPledgedPct: 6.77, totalShares: 50_000_000 });
    expect(fromPledgeRow({ comName: "Testco Limited", percPromoterShares: "-" })!.promoterPledgedPct).toBeNull();
  });

  it("compares company names loosely", () => {
    expect(companyNameKey("Larsen & Toubro Limited")).toBe(companyNameKey("LARSEN AND TOUBRO LTD."));
    expect(companyNameKey("Tata Motors Ltd")).toBe("tata motors");
    expect(companyNameKey("Tata Motors Ltd")).not.toBe(companyNameKey("Tata Steel Ltd"));
  });
});

/** A fake NSE: the filings page sets a cookie; the APIs want it; `routes` answer the rest. */
function fakeNse(routes: Record<string, unknown>, opts: { refuseFirstApiCall?: boolean } = {}) {
  const calls: Array<{ url: string; cookie: string | undefined }> = [];
  let refused = false;
  let sessions = 0;
  const get: HttpGet = async (url, headers) => {
    calls.push({ url, cookie: headers.Cookie });
    if (url === FILINGS_PAGE) {
      sessions++;
      return { status: 200, body: "<html></html>", setCookies: [`nsit=s${sessions}; Path=/; HttpOnly`] };
    }
    if (url.includes("/api/")) {
      if (!headers.Cookie?.includes("nsit=")) return { status: 401, body: "", setCookies: [] };
      if (opts.refuseFirstApiCall && !refused) {
        refused = true;
        return { status: 403, body: "", setCookies: [] };
      }
    }
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return { status: 404, body: "not found", setCookies: [] };
    const v = routes[key];
    return { status: 200, body: typeof v === "string" ? v : JSON.stringify(v), setCookies: [] };
  };
  return { get, calls, sessions: () => sessions };
}

const fast = { apiPerSecond: 1000, archivePerSecond: 1000, retries: 2 };

describe("NSE filings client", () => {
  it("opens a session for the cookies, sends them, and opens a new one when they are refused", async () => {
    const nse = fakeNse({
      "corporates-financial-results?index=equities&symbol=TESTCO": [{ symbol: "TESTCO", fromDate: "01-Jan-2024", toDate: "31-Mar-2024", consolidated: "Consolidated", xbrl: `${X}INDAS_1.xml` }],
      "integrated-filing-results?index=equities&symbol=TESTCO": { data: [{ symbol: "TESTCO", qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", consolidated: "Consolidated", xbrl: `${X}INTEGRATED_FILING_INDAS_2.xml` }] },
    }, { refuseFirstApiCall: true });
    const client = createNseFilingsClient({ get: nse.get, ...fast });
    const list = await listCompanyFilings(client, "TESTCO");
    expect(list.map((l) => [l.format, l.periodEnd])).toEqual([["RESULTS", "2024-03-31"], ["INTEGRATED", "2026-09-30"]]);
    expect(nse.sessions()).toBe(2); // the 403 reset the session
    expect(nse.calls.filter((c) => c.url.includes("/api/")).every((c) => c.cookie?.includes("nsit="))).toBe(true);
    expect(client.stats).toMatchObject({ apiCalls: 3, sessions: 2 });
  });

  it("pages through the integrated filings of all companies", async () => {
    const row = (i: number) => ({ symbol: `CO${i}`, qe_Date: "30-SEP-2026", type: "Integrated Filing- Financials", consolidated: "Consolidated", xbrl: `${X}INTEGRATED_FILING_INDAS_${i}.xml` });
    const nse = fakeNse({
      "page=1": { data: [row(1), row(2)], totalCount: 5 },
      "page=2": { data: [row(3), row(4)], totalCount: 5 },
      "page=3": { data: [row(5)], totalCount: 5 },
    });
    const client = createNseFilingsClient({ get: nse.get, ...fast });
    const list = await listIntegratedFilingsBetween(client, "2026-11-01", "2026-11-15", 2);
    expect(list.map((l) => l.symbol)).toEqual(["CO1", "CO2", "CO3", "CO4", "CO5"]);
    expect(nse.calls.some((c) => c.url.includes("from_date=01-11-2026&to_date=15-11-2026&size=2&page=3"))).toBe(true);
  });

  it("gets XBRL files without a session and reports a missing one as HTTP 404", async () => {
    const nse = fakeNse({ "INDAS_1.xml": "<xbrl/>" });
    const client = createNseFilingsClient({ get: nse.get, ...fast });
    expect(await client.file(`${X}INDAS_1.xml`)).toBe("<xbrl/>");
    await expect(client.file(`${X}INDAS_404.xml`)).rejects.toMatchObject({ status: 404 });
    await expect(client.file(`${X}INDAS_404.xml`)).rejects.toBeInstanceOf(NseHttpError);
    expect(nse.sessions()).toBe(0);
  });
});
