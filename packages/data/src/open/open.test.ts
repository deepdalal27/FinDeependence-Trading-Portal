import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { writeZip } from "../zip.js";
import { cleanTitle, cleanUrl, galUrl, outletOf, parseArticleList, readArticleLists } from "./gdelt.js";
import { csvCells, createOpenFileFetcher, fetchMacro, OpenDataError, parseBisCpi, parseBisRepoRate, parseBrent, parseEcbUsdInr, parseTreasuryYields, zippedLines } from "./macro.js";
import { adverseTag, baseName, createHeadlineMatcher, isMacroHeadline, isPricePage } from "./match.js";

const ECB = [
  "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE_COMPL",
  'EXR.D.INR.EUR.SP00.A,D,INR,EUR,SP00,A,2026-01-05,100,A,"ECB rate, Indian rupee/Euro"',
  'EXR.D.INR.EUR.SP00.A,D,INR,EUR,SP00,A,2026-01-06,NaN,A,"ECB rate, Indian rupee/Euro"',
  'EXR.D.INR.EUR.SP00.A,D,INR,EUR,SP00,A,2026-01-07,99,A,"ECB rate, Indian rupee/Euro"',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-01-05,1.25,A,"ECB rate, US dollar/Euro"',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-01-06,1.25,A,"ECB rate, US dollar/Euro"',
].join("\n");
const TREASURY = (day: string, two: string, ten: string) =>
  `<entry><content type="application/xml"><m:properties><d:NEW_DATE m:type="Edm.DateTime">${day}T00:00:00</d:NEW_DATE><d:BC_2YEAR m:type="Edm.Double">${two}</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">${ten}</d:BC_10YEAR></m:properties></content></entry>`;
const POLICY = [
  "STRUCTURE,STRUCTURE_ID,ACTION,FREQ:Frequency,REF_AREA:Reference area,TIME_PERIOD:Time period or range,OBS_VALUE:Observation Value,UNIT_MEASURE:Unit of measure",
  "dataflow,BIS:X,I,D: Daily,US: United States,2026-01-05,4,368: Per cent per year",
  "dataflow,BIS:X,I,D: Daily,IN: India,2026-01-05,6.5,368: Per cent per year",
  "dataflow,BIS:X,I,D: Daily,IN: India,2026-01-06,NaN,368: Per cent per year",
  "dataflow,BIS:X,I,M: Monthly,IN: India,2026-01,6.5,368: Per cent per year",
].join("\n");
const CPI = [
  "STRUCTURE,STRUCTURE_ID,ACTION,FREQ:Frequency,REF_AREA:Reference area,UNIT_MEASURE:Unit of measure,TIME_PERIOD:Time period or range,OBS_VALUE:Observation Value",
  'dataflow,BIS:X,I,M: Monthly,IN: India,"771: Year-on-year changes, in per cent",2026-02,4.5',
  'dataflow,BIS:X,I,M: Monthly,IN: India,"628: Index, 2010 = 100",2026-02,250',
].join("\n");
const lines = async function* (s: string) {
  yield* s.split("\n");
};

describe("macro sources", () => {
  it("reads quoted CSV cells", () => {
    expect(csvCells('a,"b, c","say ""hi""",')).toEqual(["a", "b, c", 'say "hi"', ""]);
  });

  it("works out rupees per dollar only on days with both rates, and never turns a missing value into zero", () => {
    expect(parseEcbUsdInr(ECB)).toEqual([{ series: "USDINR", date: "2026-01-05", value: 80 }]);
    expect(() => parseEcbUsdInr("<html>\n<p>")).toThrow(/no CURRENCY column/);
  });

  it("reads Treasury yields, skipping a blank one", () => {
    expect(parseTreasuryYields(TREASURY("2026-01-05", "4.1", "4.6") + TREASURY("2026-01-06", "", "4.7"))).toEqual([
      { series: "US_2Y", date: "2026-01-05", value: 4.1 }, { series: "US_10Y", date: "2026-01-05", value: 4.6 }, { series: "US_10Y", date: "2026-01-06", value: 4.7 },
    ]);
  });

  it("reads Brent from the asked day", () => {
    expect(parseBrent("Date,Price\n2025-12-31,60\n2026-01-02,61.5\n2026-01-03,\n", "2026-01-01")).toEqual([{ series: "BRENT_USD", date: "2026-01-02", value: 61.5 }]);
  });

  it("reads India's repo rate and inflation from the BIS files", async () => {
    expect(await parseBisRepoRate(lines(POLICY), "2026-01-01")).toEqual([{ series: "INDIA_REPO_RATE", date: "2026-01-05", value: 6.5 }]);
    expect(await parseBisCpi(lines(CPI), "2026-01-01")).toEqual([{ series: "INDIA_CPI_YOY", date: "2026-02-28", value: 4.5 }]);
  });

  it("streams a zipped file, and refuses anything else", async () => {
    const out: string[] = [];
    for await (const l of zippedLines(writeZip([{ name: "x.csv", data: POLICY }]))) out.push(l);
    expect(out).toEqual(POLICY.split("\n"));
    await expect((async () => {
      for await (const _ of zippedLines(Buffer.from("<html>not a zip, an error page</html>"))) void _;
    })()).rejects.toThrow(/not a readable ZIP/);
  });

  it("fetches a source whole, leaving out days after today", async () => {
    const get = async (url: string) => Buffer.from(url.includes("ecb") ? ECB : url.includes("treasury") ? TREASURY("2026-01-05", "4.1", "4.6") + TREASURY("2026-01-09", "4", "4") : "");
    expect(await fetchMacro("US_TREASURY", "2026-01-01", "2026-01-06", get)).toHaveLength(2);
    expect(await fetchMacro("ECB", "2026-01-01", "2026-01-06", get)).toHaveLength(1);
  });

  it("retries a server error once, and not a refusal", async () => {
    let n = 0;
    const flaky = createOpenFileFetcher({ retryDelayMs: 0, fetchFn: (async () => new Response(n++ ? "ok" : "", { status: n > 1 ? 200 : 503 })) as typeof fetch });
    expect(new TextDecoder().decode(await flaky("https://x.test/a"))).toBe("ok");
    n = 0;
    const refused = createOpenFileFetcher({ retryDelayMs: 0, fetchFn: (async () => (n++, new Response("", { status: 404 }))) as typeof fetch });
    await expect(refused("https://x.test/a")).rejects.toMatchObject({ status: 404 });
    expect(n).toBe(1);
  });
});

const article = (o: Record<string, unknown>) => ({ date: "2026-01-05T06:01:00.000Z", url: "https://www.livemint.com/a", domain: "livemint.com", title: "Demo Cables shares rise after strong results", lang: "en", desc: "never kept", ...o });
const file = (...rows: unknown[]) => gzipSync(rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n"));

describe("GDELT's article list", () => {
  it("names a minute's file in UTC", () => {
    expect(galUrl(new Date("2026-01-05T06:01:42Z"))).toBe("https://data.gdeltproject.org/gdeltv3/gal/20260105060100.gal.json.gz");
  });

  it("keeps English articles from the listed outlets, without their description", () => {
    const got = parseArticleList(file(
      article({}),
      article({ url: "http://m.economictimes.indiatimes.com/x?utm_source=y&id=3#top" }),
      article({ url: "https://livemint.com.evil.test/a" }),
      article({ lang: "hi", url: "https://www.livemint.com/b" }),
      article({ url: "javascript:alert(1)" }),
      "{broken",
    ));
    expect(got).toMatchObject({ read: 6, unreadable: 1 });
    expect(got.articles.map((a) => a.url)).toEqual(["https://www.livemint.com/a", "https://m.economictimes.indiatimes.com/x?id=3"]);
    expect(got.articles[0]).toEqual({ url: "https://www.livemint.com/a", domain: "livemint.com", outlet: "Mint", title: "Demo Cables shares rise after strong results", publishedAt: "2026-01-05T06:01:00.000Z" });
  });

  it("cleans titles and addresses", () => {
    expect(outletOf("www.notlivemint.com")).toBeNull();
    expect(cleanUrl("https://user:pw@livemint.com/a")).toBeNull();
    expect(cleanTitle("M&amp;M shares rise 3% on strong\n sales | Mint", "Mint")).toBe("M&M shares rise 3% on strong sales");
    expect(cleanTitle("Demo Cables Q2 results: profit up - what to expect", "Mint")).toBe("Demo Cables Q2 results: profit up - what to expect");
    expect(cleanTitle("Home", "Mint")).toBeNull();
  });

  it("reads a span of minutes, taking a missing file as normal and a failure as a failure", async () => {
    const get = async (url: string) => {
      if (url.includes("0601")) return file(article({}));
      if (url.includes("0602")) return file(article({}), article({ url: "https://www.livemint.com/c" }));
      if (url.includes("0603")) throw new OpenDataError("HTTP 500", 500);
      throw new OpenDataError("HTTP 404", 404);
    };
    const got = await readArticleLists(new Date("2026-01-05T06:00:30Z"), new Date("2026-01-05T06:10:00Z"), get);
    expect(got).toMatchObject({ files: 2, failed: 1 });
    expect(got.articles).toHaveLength(2);
    expect(got.through.toISOString()).toBe("2026-01-05T06:10:00.000Z");
  });
});

describe("which company a headline names", () => {
  const m = createHeadlineMatcher([
    { symbol: "DEMOCAB", name: "Demo Cables Limited" }, { symbol: "LT", name: "Larsen & Toubro Limited" }, { symbol: "LTF", name: "L&T Finance Limited" }, { symbol: "TRENT", name: "Trent Limited" },
    { symbol: "SAIL", name: "Steel Authority of India Limited" }, { symbol: "BANKINDIA", name: "Bank of India" }, { symbol: "SBIN", name: "State Bank of India" }, { symbol: "INFY", name: "Infosys Limited" },
    { symbol: "TMCV", name: "Tata Motors Limited" }, { symbol: "TMPV", name: "Tata Motors Passenger Vehicles Limited" }, { symbol: "BSE", name: "BSE Limited" }, { symbol: "TITAN", name: "Titan Company Limited" },
    { symbol: "TWO1", name: "Same Name Limited" }, { symbol: "TWO2", name: "Same Name Ltd" },
  ]);
  const of = (t: string) => m.match(t).map((x) => x.symbol);

  it("strips what kind of firm it is", () => {
    expect(baseName("The Federal Bank  Limited")).toBe("Federal Bank");
    expect(baseName("Data Patterns (India) Limited")).toBe("Data Patterns");
    expect(baseName("FORCE MOTORS LTD")).toBe("FORCE MOTORS");
  });

  it("matches full names, and the longest one only", () => {
    expect(of("Demo Cables bags order worth Rs 500 crore")).toEqual(["DEMOCAB"]);
    expect(of("L&T Finance Q2 profit rises 12%")).toEqual(["LTF"]);
    expect(of("L&T bags large order in Middle East")).toEqual(["LT"]);
    expect(of("Tata Motors Passenger Vehicles raises prices")).toEqual(["TMPV"]);
    expect(of("Tata Motors shares in focus")).toEqual(["TMCV"]);
  });

  it("does not take a longer body for a listed one", () => {
    expect(of("Reserve Bank of India keeps repo rate unchanged")).toEqual([]);
    expect(of("State Bank of India raises Rs 5,000 crore")).toEqual(["SBIN"]);
    expect(of("Bank of India Q2 results: net profit up")).toEqual(["BANKINDIA"]);
    expect(of("BSE Sensex, Nifty end higher; shares of banks lead")).toEqual([]);
  });

  it("asks for a market word where a name is a common word", () => {
    expect(of("Trent Boult takes five wickets as shares of glory go to bowlers")).toEqual([]);
    expect(of("Trent shares slip 4% after quarterly update")).toEqual(["TRENT"]);
    expect(of("Navy ships sail to Gulf as crude shares rally")).toEqual([]);
    expect(of("SAIL shares gain 3%")).toEqual(["SAIL"]);
    expect(of("Titan of industry passes away, investors mourn")).toEqual([]);
    expect(of("Infosys co-founder writes a book on parenting")).toEqual([]);
    expect(of("Infosys Q3 results on January 14")).toEqual(["INFY"]);
  });

  it("leaves out a name two companies share", () => {
    expect(of("Same Name shares jump 10%")).toEqual([]);
  });

  const tag = (t: string) => {
    const [x] = m.match(t);
    return x ? adverseTag(t, x) : "NO MATCH";
  };
  it("marks a seriously adverse event only when the company is on the receiving end", () => {
    expect(tag("NCLT admits insolvency plea against Demo Cables")).toBe("INSOLVENCY");
    expect(tag("State Bank of India files insolvency plea against Orbit Mills")).toBeNull();
    expect(tag("Demo Cables wins bid for insolvency-bound Orbit Mills")).toBeNull();
    expect(tag("Demo Cables defaults on bond repayment")).toBe("DEFAULT");
    expect(tag("Demo Cables auditor resigns citing lack of information")).toBe("AUDITOR");
    expect(tag("SEBI bars Demo Cables promoters from market")).toBe("REGULATOR");
    expect(tag("Demo Cables shares crash after forensic audit finds fund diversion")).toBe("FRAUD");
    expect(tag("Demo Cables denies accounting fraud allegations")).toBeNull();
    expect(tag("Demo Cables shares fall 5% as profit drops")).toBeNull();
  });

  it("a raid or an arrest counts only when it is the company's own", () => {
    expect(tag("ED raids Demo Cables in money laundering probe")).toBe("RAID");
    expect(tag("ED searches premises linked to Demo Cables")).toBe("RAID");
    expect(tag("Demo Cables shares crash after ED raids its offices")).toBe("RAID");
    expect(tag("Demo Cables MD A. Person arrested by CBI")).toBe("RAID");
    expect(tag("Two arrested after firing outside Demo Cables office")).toBeNull();
    expect(tag("Demo Cables firing case: main accused arrested")).toBeNull();
    expect(tag("ED raids a tycoon: inside the ₹900 crore Demo Cables loan fraud probe")).toBeNull();
    expect(tag("Demo Cables denies ED raid rumours")).toBeNull();
    expect(tag("Demo Cables shares crash amid ED raid; company calls reports baseless")).toBeNull();
  });

  it("fraud against a company is not fraud by it", () => {
    expect(tag("Cybercriminals siphon off ₹92 crore from Demo Cables accounts")).toBeNull();
    expect(tag("Demo Cables loses ₹5 crore as funds are siphoned by a clerk")).toBeNull();
    expect(tag("Forensic audit of Demo Cables ordered")).toBe("FRAUD");
  });

  it("a shortened name must still be a name", () => {
    const n = createHeadlineMatcher([{ symbol: "BANKX", name: "Bank of India" }, { symbol: "BIRX", name: "Birla Corporation Limited" }, { symbol: "URBX", name: "Urban Company Limited" }]);
    const names = (t: string) => n.match(t).map((x) => x.symbol);
    expect(names("Bank of America raises stake in lender, shares jump")).toEqual([]);
    expect(names("Aditya Birla Renewables to raise ₹2,100 crore")).toEqual([]);
    expect(names("₹76 crore sanctioned under urban mission")).toEqual([]);
    expect(names("Bank of India shares gain 2%")).toEqual(["BANKX"]);
    expect(names("Birla Corporation Q3 profit rises")).toEqual(["BIRX"]);
  });

  it("price and forum pages are not news", () => {
    expect(isPricePage("Demo Cables Share Price, Demo Cables Stock Price, Demo Cables Ltd. Stock Price, Share Price, Live BSE/NSE")).toBe(true);
    expect(isPricePage("demo cables Forum Discussion on Market View, Business sectors")).toBe(true);
    expect(isPricePage("Demo Cables Ltd Share Price Today,, DEMOCAB Share Price NSE, BSE")).toBe(true);
    expect(isPricePage("Why is Demo Cables share price rising today?")).toBe(false);
  });

  it("tells economy headlines from others", () => {
    expect(isMacroHeadline("RBI holds repo rate at 5.5%, flags inflation risks")).toBe(true);
    expect(isMacroHeadline("Rupee slips 12 paise against US dollar")).toBe(true);
    expect(isMacroHeadline("Best phones under Rs 20,000 this week")).toBe(false);
  });
});
