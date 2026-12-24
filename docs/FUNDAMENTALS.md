# Fundamental research engine (Phase 3c)

Two readers fill the same typed records. `packages/data/src/nse/filings` reads the companies' own results filings
with NSE (XBRL), their shareholding patterns and promoter pledges (below, "Exchange filings"); it is no longer run
automatically, because NSE's website terms forbid automated data collection (9 December 2026, see
[DATA_PIPELINE.md](DATA_PIPELINE.md#sources-and-nses-terms)). `packages/data/src/stockscans` reads StockScans'
financial statements, ratios, shareholding and peers with the owner's sign-in: the source the daily calls are to use
next. `packages/quant/src/fundamentals` turns
either into growth, profitability, financial health, quality, lender, ownership and valuation metrics, a DCF where
the history supports one, and red flags. The engine is pure functions with no I/O, so every number can be
recomputed from the inputs.

Every metric carries its value **or the reason it is missing**, its formula, the period it covers, whether it is
*reported* by the source or *calculated* here, and notes where a reading needs care (an exceptional item, a
closing balance used for want of an opening one). A missing input gives a missing metric, never a zero.

`analyzeFundamentals(bundle, { price, corporateActions, priceHistory, asOf })` returns `INSUFFICIENT_DATA`, with
the reasons, when there are no annual statements, fewer than two fiscal years, no revenue or PAT in the latest
year, or when the latest annual statements are more than 18 months older than the analysis date.

## StockScans: data and how it is read

| StockScans tool | Used for |
|---|---|
| `getFinancialStatements` | Annual P&L, balance sheet and cash flow (up to 12 years, plus a TTM column); quarterly P&L (8–12 quarters) |
| `getRatios` | Share count now and 1–2 years back, sector and industry, latest dividend, the source's own P/E medians |
| `getShareholding` | Promoter, FII, DII and public holding for 8 quarters; promoter pledge now, a quarter ago and a year ago |
| `getPeers` | The industry peer table (market cap, P/E, P/B, EV/EBITDA, growth, margins, returns) |
| `getFinancials` | Bank asset quality: gross and net NPA, NIM, CASA, capital adequacy (standalone) |

**Consolidated first.** Consolidated statements are used when the company publishes them; otherwise standalone,
and the report says which (`basis`). Bank asset-quality ratios are standalone, as banks report them.

**Layouts.** StockScans gives lenders a different statement layout (interest expended, financing profit,
deposits, advances). The parser records the layout: `INDUSTRIAL`, `BANK`, `NBFC` or `INSURER`. Each gets only the
metrics that mean something for it (below).

**What the recorded responses showed** (five companies, retrieved 6 Dec 2026), and how the parser handles it:

- A printed **0 can mean "not available"**. For lines that cannot really be zero (revenue, expenses, depreciation,
  total assets, total liabilities, equity capital) a 0 is read as missing. A 0 in the TTM column where the latest
  fiscal year is non-zero is also read as missing (HDFC Bank's TTM depreciation). Each case is logged as a
  `ZERO_AS_MISSING` data-quality note.
- **Other income includes exceptional items**, which are also shown on their own line. Core figures (ROCE,
  interest cover, core P/E) take exceptional items out.
- **Borrowings include lease liabilities** (Ind AS 116), so debt to equity, net debt and enterprise value include
  leases.
- **EPS is restated** for later bonus issues and splits (it is on the share basis of the retrieval date). The share
  counts in `getRatios`' history are **not** restated. Both are handled with the exchange's corporate-action factors.
- **Definitions differ between StockScans tools.** `getRatios` ROCE averages opening and closing capital employed
  (Polycab 34.6%); `getFinancials` ROE and ROCE use closing balances (22.6% and 31.5%). This engine averages and
  matches `getRatios`; the closing-balance versions reproduce `getFinancials` exactly. `getRatios` ROE uses profit
  attributable to owners (24.5%) where this engine uses consolidated PAT (24.8%). `getRatios` P/B and current
  ratio use a later half-year balance sheet; this engine uses the latest fiscal year.
- Lines the parser does not map are logged (`UNMAPPED_LINE_ITEM`), never dropped silently. Ratio rows the source
  prints (margins, growth %) are kept as *reported*, separate from the line items.
- **Accounting identities are checked** on every period: operating profit + other income − interest −
  depreciation = PBT (lenders: financing profit + other income − depreciation = PBT), PBT − tax = PAT, and the
  balance sheet balances. Mismatches beyond rounding are flagged. All five recorded companies pass.

StockScans is reached with the owner's own sign-in. StockScans refuses the hosted portal but lets an app on the
owner's computer connect, so a sync there reads the bundles each evening and stores them in the portal's database
(source STOCKSCANS_MCP), where the daily calls use them ([DATA_PIPELINE.md](DATA_PIPELINE.md#stockscans-sync-on-the-owners-computer)).
DalalOS is a second source on its free plan (source DALALOS_API, mapped in `packages/data/src/dalalos`:
about 275 companies a month, 3 years of history, no shareholding; see
[DATA_PIPELINE.md](DATA_PIPELINE.md#dalalos-fundamentals-free-plan)). With three years, growth over five years and
the five-year quality checks say "not enough history" for its companies.
Upstox's fundamentals API is an optional third source (source UPSTOX_API, mapped in `packages/data/src/upstox`:
Upstox gives total equity only, so `totalEquity` stands in for capital + reserves; EPS is restated to today's share
basis from Upstox's implied share counts and the stored bonus and split actions; a quarter's category is used only
when its year adds up to the full statement's line within 1%).

## Exchange filings (the daily pipeline's source)

*Not run since 9 December 2026: NSE's website terms forbid systematic or automated data collection, and the owner
chose NSE's official feeds and StockScans only. This section describes the reader, which is kept and tested on
synthetic files; the filings of the first 26 companies stored before then stay in the database.*

Listed companies file their quarterly results with NSE as XBRL: the old results format up to the quarter to
December 2024, and SEBI's integrated filing from the quarter to March 2025. Both use the same element names, so one
parser reads them (`readResultsFiling`). The listings and files are public and free; the job `pnpm ingest filings`
(a step of the daily load) reads them from GitHub's runners. Amounts are filed in rupees and stored in ₹ crore.

**Which filings are read, per company** (`selectFilings` in `apps/ingest/src/filings.ts`):

- **One basis:** consolidated, unless the company's consolidated results stopped more than a year before its
  standalone ones; then standalone. The bundle records which.
- **Three years of quarters and six fiscal years** (the fourth-quarter filing carries the year): enough for TTM, the
  year-earlier quarter, the trend, and five-year growth. Banks also get two years of standalone quarters, because
  their NPA and capital ratios are filed only there.
- **The latest revision** of each period replaces the original; the period keeps the original's filing date, which
  is when the market first saw it (point in time).
- New filings of every company are listed with each daily load (with two days of overlap); a company's whole
  history is read once, most traded companies first (`--filings-backfill`, and the workflow "Company filings
  backfill"). A file that cannot be fetched is tried again on the next run; one that is missing (404) or cannot be
  parsed is recorded as failed, with the reason.

**How a filing becomes periods** (`results.ts`, `assemble.ts`):

- **Layouts by file:** industrial (`INDAS_`), banks (`BANKING_`, Indian GAAP lines: interest earned and expended,
  operating expenses, provisions, deposits, advances) and NBFCs (`NBFC_INDAS_`). Insurers' filings are not mapped.
- **Contexts:** the quarter, the year to date and the balance date. A context's own dates are sometimes wrong (a
  year-to-date context dated as the quarter); the reporting-period facts inside each context are trusted instead.
  Many files of 2018 to 2023 (most fourth-quarter results, and banks' results) name these contexts in their figures
  without writing them. They are read by the names NSE's filing utility gives them ("One": the quarter, "Four": the
  year to date; "D": a period, "I": the balance date), dated from the filing: the reporting date, the fiscal year's
  start, and the quarter's three months when the filing does not give the quarter's start. Other unwritten
  contexts are not read.
- A filing gives its **quarter**, and its **year to date** when that is longer (half year, nine months, the year).
  The balance sheet and the cash flow go with the year to date: second- and fourth-quarter filings carry them, so
  the balance sheet is half-yearly. A fourth quarter filed only as part of the year is **derived** as the year less
  the nine months (flow lines only), and marked so in the period's reported figures.
- **Profit is the owners' share** (profit attributable to owners of the parent), which matches EPS; profit including
  non-controlling interests is kept beside it. Cash-flow outflows are filed as positive numbers and keep that sign.
- **Checks:** a filing whose amounts are in the wrong unit (profit ÷ EPS implies a share count 50 times or more away
  from the paid-up count, as when lakhs are typed as rupees) is rejected (`UNIT_MISMATCH`). The share count (paid-up
  capital ÷ face value) is left out, and the figures kept, when it is not a listed company's (outside 10^4 to
  5 × 10^11 shares, or a face value that is not a round amount) or when profit ÷ EPS misses it by more than half or
  double (`SHARE_COUNT_UNCLEAR`; seen in real filings: a figure typed as the face value, a paid-up value off by a stray
  scale). The comparison is skipped when EPS and profit differ in sign, as distributions on perpetual securities can
  make them. One whose profit and loss or balance sheet does not add up, or that has no revenue line, is kept and its
  period carries the warning (`PNL_IDENTITY`, `BALANCE_SHEET_IDENTITY`, `NO_REVENUE`).
- **Bank ratios** are filed as fractions (gross NPA 0.0111 = 1.11%). They are kept only when plausible: CET1 between
  4% and 60% (or, without CET1, gross NPA at least 0.05%) and net NPA not above gross; otherwise they are dropped
  with a `LENDER_RATIO_SCALE` note (one bank filed CET1 divided by 100 twice). Consolidated bank filings fill these
  ratios with zeros, which are read as missing. Banks file CET1 and Additional Tier 1 but rarely the total capital
  adequacy ratio, so the low-capital red flag is assessed only when it is filed. The return on assets is per quarter
  and not used.
- **EPS is restated** to the share basis at assembly for bonus issues and splits after the filing date, with the
  exchange's corporate-action factors (the figure as filed is kept). **Shares outstanding** are paid-up equity
  capital ÷ face value from the latest filing, and a year and two years earlier, restated the same way. A count that
  doubles or halves in two years with no bonus or split on record is treated as a missing corporate action: the
  earlier counts are left out rather than flagged as dilution.
- **Shareholding:** promoter and public holding from NSE's shareholding-pattern listing (quarter ends only; event
  filings in between are skipped). Foreign and domestic institutional holding are not read from filings yet.
- **Pledges:** NSE's list of promoter pledges for all companies, matched to symbols by company name without case,
  punctuation or "Limited" (a name two companies share matches neither). Stored when the figures change, so a year
  of runs gives the pledge a year ago.
- **Not in filings:** dividend per share (the engine falls back to the dividends paid in the cash-flow statement),
  the peer table, the source's own P/E medians, NIM and CASA.

**Stored** (migration 0008): `filings` (every listed filing and its status), `financial_periods` (statement lines
per period), `shareholding_quarters`, `pledge_snapshots`, `filing_backfill` (which companies' histories are done)
and `fundamental_bundles`: each company's assembled bundle with six years of month-end closes as traded (for its
own P/E history), gzip-compressed, about 5 KB. A bundle is assembled again when its filings, holdings, pledges or
bonus and split records change, when the assembly code changes, and at least every 90 days.

**In the daily calls:** after the filings step, the analytics decodes each scored stock's bundle and runs this
engine at the latest close (unadjusted, as traded; the P/E history uses closes adjusted for later splits and
bonuses). The quality and valuation components feed the positional (25% of the weight) and investment (60%)
composites, and a critical red flag blocks every horizon ([SCORING.md](SCORING.md)). Swing calls do not use
fundamentals. A stock whose filings have not been read gets no investment call and says so.

**Checked:** synthetic filings in both formats through the whole path, filing to call (unit tests); and on
GitHub's runners against real filings (`filings.live.test.ts` and the NSE live check): Polycab's FY24
consolidated profit attributable to owners ₹1,784.05 crore and basic EPS ₹118.93 as filed; SBI's standalone NPA
and CET1 ratios in range; shareholding and the pledge list.

## Point in time

Analysis "as of" a past date must use only what was public then, or backtests flatter themselves.

- A period counts once its results were **due** under SEBI LODR: **45 days** after a quarter, **60 days** after the
  fiscal year (the fourth quarter comes with the annual results). The shareholding pattern counts **21 days**
  after the quarter. This is conservative: a company that reports early is not used until the deadline.
- Retrieval-time facts (share count, dividend, the source's P/E medians, the peer table, the pledge figures) are
  used only when the analysis date is no more than 7 days before they were retrieved.
- Without `asOf`, everything in the bundle is used (the live case). A reference price dated 8 or more days before
  the data was retrieved makes the analysis point-in-time at the price date.
- **Limits.** Sources restate history (mergers, accounting changes); this is point-in-time in *timing*, not "as
  first reported". Sector and industry are today's classification; no history is available.
- **Test:** on the 15th of every month from January 2023 to November 2026, for Polycab, HDFC Bank and Castrol,
  every figure published after the date is replaced with nonsense, and the report must not change at all. An engine
  that leaks quarterly results or the retrieval-time share count fails this test (checked by planting both leaks).

**Trailing twelve months (TTM)** is the sum of the last four consecutive public quarters (flow lines only).
When four are not available it falls back to the source's TTM column (only when current), then to the latest
fiscal year, and says which (`trailing.source`).

## Metrics

Returns use the **average** of opening and closing balances; when the prior year is missing, the closing balance,
with a note. Growth against a zero or negative base is not computed. A CAGR needs the fiscal year exactly N years
before the latest one, and positive values at both ends.

### Growth (all layouts; EBITDA only for non-financial companies)

| Metric | Definition |
|---|---|
| Revenue, EBITDA, PAT, EPS CAGR | 3 and 5 years (10 years for revenue and PAT) on fiscal years |
| YoY growth | Latest fiscal year vs the one before |
| TTM growth | Last four quarters vs the four before |
| Quarter YoY growth | Latest quarter vs the same quarter a year earlier |
| Revenue growth QoQ | Latest quarter vs the previous one (seasonal; shown with a note) |
| EBITDA margin change | Latest quarter vs the same quarter a year earlier, in percentage points |
| Revenue up-years | Fiscal years of the last five with revenue above the year before |

### Profitability and efficiency

| Metric | Definition |
|---|---|
| Gross margin | (revenue − material cost − manufacturing cost) ÷ revenue |
| EBITDA margin | operating profit before other income ÷ revenue; also on TTM |
| EBIT margin | (EBITDA − depreciation) ÷ revenue |
| Net margin | PAT ÷ revenue (total income for lenders) |
| Effective tax rate | tax ÷ PBT |
| ROE | PAT ÷ average equity (equity capital + reserves); not shown when equity is negative |
| ROA | PAT ÷ average total assets |
| ROCE | core EBIT ÷ average (equity + borrowings incl. leases); core EBIT = PBT − exceptional items + finance cost |
| ROIC | operating EBIT × (1 − tax rate) ÷ average (equity + borrowings − cash); treasury investments stay in the base |
| Asset turnover | revenue ÷ average total assets |

### Financial health (non-financial companies)

| Metric | Definition |
|---|---|
| Debt to equity | borrowings incl. leases ÷ equity |
| Net debt; net debt to EBITDA | borrowings − cash (liquid investments outside cash equivalents are not netted) |
| Interest coverage | core EBIT ÷ finance cost, so a one-off gain cannot make debt look serviceable |
| Current ratio | current assets ÷ current liabilities |
| Operating and free cash flow | FCF = operating cash flow − capex + asset-sale proceeds |
| Cash conversion | operating cash flow ÷ EBITDA; operating cash flow ÷ PAT over 3 years |
| Capex to revenue | capex ÷ revenue |
| Working capital | receivable days on revenue; inventory and payable days on cost of goods; cash conversion cycle; each with the prior year |

### Quality and consistency (five years)

ROCE median and low, EBITDA margin median and standard deviation, operating cash flow ÷ PAT, capex ÷ operating
cash flow, and years of falling revenue (a cyclicality proxy).

### Lenders (banks and NBFCs)

Assets to equity; for banks, loan book growth and 3-year CAGR, deposit growth and credit-deposit ratio; for NBFCs,
balance-sheet growth as a stand-in for the loan book (the source does not separate NBFC loans). Gross and net
NPA, NIM, CASA and capital adequacy as reported, with the one-year change in gross NPA and NIM. Leverage, interest
cover, working capital and the DCF do not apply to lenders. Credit cost and provisioning coverage are not in the
source and are listed as not assessed.

### Insurers

Growth in income, PAT and EPS, returns on equity and assets, book value and ownership. Embedded value, solvency,
persistency and combined ratio are not in the source and are listed as not assessed.

### Ownership

Promoter, FII and DII holding with one-year changes, the promoter pledge, and **share-count change over two
years after undoing bonus issues and splits** (using the exchange's adjustment factors). Without corporate-action
data, a share count that roughly doubled is left blank rather than called dilution.

## Valuation

Needs a reference price: the **unadjusted close** on its date. The retrieval-time share count and the restated
EPS are both converted to the price date's share basis with the bonus and split factors, so a bonus between the
two dates cannot double or halve a multiple.

| Metric | Definition |
|---|---|
| Market capitalisation | price × shares |
| P/E | price ÷ TTM EPS; blank when trailing earnings are not positive. Notes when exceptional items are material (≥ 10% of PBT) |
| Core P/E | price ÷ latest fiscal-year EPS without exceptional items, net of the year's tax rate |
| P/B | market cap ÷ latest equity |
| PEG | P/E ÷ 3-year EPS CAGR (past growth, not a forecast) |
| Earnings, dividend and FCF yield | TTM EPS ÷ price; latest dividend ÷ market cap; latest FCF ÷ market cap |
| EV, EV/EBITDA, EV/sales, price/sales | EV = market cap + borrowings incl. leases − cash; on TTM EBITDA and revenue (non-financial only) |
| Relative | P/E vs the source's own 5-year median and industry median; P/E, P/B and EV/EBITDA vs the peer median (the company excluded; needs 3 peers with values) |
| Own P/E history | month-end adjusted closes ÷ the trailing EPS public at each month end; median, range and the current percentile once 24 months exist |

## DCF

A discounted cash flow on free cash flow to the firm, run only for non-financial companies and only when the
history supports it: five fiscal years of FCF, positive in at least three, with a positive three-year average.

- **FCF** = operating cash flow − capex + asset sales. Under Ind AS, interest paid usually sits in financing cash
  flow, so this approximates cash flow to the firm; it is discounted at a firm-level rate and net debt is
  subtracted to reach equity.
- **Defaults** (each can be overridden, and every assumption is returned with the result): discount rate 12%,
  terminal growth 5%, 10 explicit years, base FCF = the three-year average, first-year growth = the 5-year revenue
  CAGR (3-year if shorter) bounded to 0–20%, fading in a straight line to the terminal rate.
- **Outputs:** enterprise and equity value, value per share, upside vs the price, the share of value from the
  terminal value, and a **reverse DCF**: the first-year growth the market price implies, found by bisection.
- When net debt exceeds the modelled business value, there is no per-share value; the arithmetic is still shown.
- Every DCF result says: *"Model estimate under the stated assumptions; not a price target or a forecast."*

Example, Polycab at ₹7,349 (4 Dec 2026): base FCF ₹1,213 Cr, first-year growth 20% (the revenue CAGR of 26.9%
capped), giving ₹2,222 a share with 57% of the value in the terminal value. The reverse DCF says the price implies
about 54% first-year growth fading to 5%. The gap says how much growth the market is pricing in, not that the
stock is worth ₹2,222: DCF values move a lot with their assumptions, which is why both directions are shown.

## Red flags

Each flag lists the **facts** it rests on (figure, period) separately from its **interpretation**, which is a
judgement and is worded as one. Severities are INFO, WARNING and CRITICAL; flags are sorted most severe first.
All thresholds are configurable.

| Flag | Rule (defaults) |
|---|---|
| Stale financials | Latest fiscal year ended more than 18 months before the analysis date (also makes the report INSUFFICIENT_DATA) |
| Negative net worth | Equity ≤ 0 (critical) |
| Loss-making | TTM PAT < 0 |
| One-off earnings | Exceptional items ≥ 10% of PBT; critical when PBT without them is not positive |
| Weak cash conversion | Operating cash flow ÷ PAT over 3 years < 70%; critical when the 3-year cash flow is negative |
| Receivables / inventory build-up | Receivable days up more than 20 (inventory days more than 30) in a year, and the balance growing 15 points faster than revenue |
| Debt surge | Borrowings up more than 50% in a year, with debt to equity above 0.5 |
| High leverage | Debt to equity above 1.5 or net debt to EBITDA above 3 (critical above 3 or 5) |
| Weak interest cover | Interest cover below 3 (critical below 1.5), on core EBIT |
| Low current ratio | Below 1 (info: normal for some businesses) |
| Other-income dependence | Other income excluding exceptional items above 25% of PBT (info) |
| Low tax rate | Below 15% in at least two of the last three years, all three profitable (info) |
| Negative FCF streak | FCF negative in 3 of the last 5 years (info) |
| Dilution | Share count up more than 5% in two years after bonus and split adjustment (critical above 20%) |
| Promoter pledge | Any pledge (info), 10% (warning), 25% (critical); a rise of 5 points in a year is at least a warning |
| Promoter selling | Holding down 1 point in a year (info), 2 points (warning) |
| High NPA | Gross NPA 5% (critical 8%) or net NPA 2% (critical 4%) |
| Rising NPA | Gross NPA up 0.5 points in a year |
| Low capital | Capital adequacy below 13% for banks (critical 11.5%), 18% for NBFCs (critical 15%) |
| NIM compression | NIM down 0.3 points in a year (info) |

**Not assessed, and listed on every report:** related-party transactions, auditor qualifications, contingent
liabilities, and management and governance quality. They need annual-report text that the structured data does
not carry. The engine does not pretend to have checked them.

## How it is checked

- **Real companies** from recorded StockScans responses: Polycab (industrial, net cash), Vodafone Idea (negative
  net worth, one-off gain), HDFC Bank (bank, 1:1 bonus in August 2025), Bajaj Finance (NBFC) and Castrol India
  (calendar-year, standalone). Expected values are independent hand calculations from the recorded tables. Where
  StockScans prints the same ratio with the same definition, it matches: Polycab ROCE 34.6%, interest cover 15.87,
  P/E 34.92, market cap ₹1,10,757 Cr; closing-balance ROE and ROCE reproduce `getFinancials`. Vodafone Idea's
  reported profit is flagged as resting entirely on an exceptional gain, and its interest cover is −0.1 on core
  EBIT, not the 2.6 that the one-off gain would suggest.
- **Rules** on small synthetic companies: each red flag at and just around its threshold, the DCF against the
  Gordon growth formula and a hand-worked three-year case, the reverse DCF recovering the growth it was built
  with, the SEBI deadlines to the day, the P/E band, bonus and split conversion, and core EPS.
- **No look-ahead**, as described above.

## Known limits

- Fundamentals reach the daily calls only for companies the StockScans sync (on the owner's computer), DalalOS
  (about 275 a month on its free plan, most traded first) or Upstox has read: the exchange filings are no longer collected automatically (NSE's website terms). On StockScans' free
  plan the day's usage ran out after about 100 calls (10 December 2026), so the sync reads about 15 to 20 companies
  a day: holdings, watchlists and the latest BUY calls first, then the most traded. The whole universe takes months.
- From filings: no foreign or domestic institutional holding yet, no dividend per share, no NIM or CASA for banks,
  and the balance sheet only every half year.
- Point-in-time in timing only; restated history is used as restated.
- NBFC loan book approximated by total assets; credit costs and provisioning coverage not available.
- Liquid investments outside cash equivalents are not netted from debt; ROIC keeps treasury investments in the
  capital base. Both are noted on the metrics.
- Segment data, concall commentary and announcements are not used yet; they belong to the research layer (Phase 7).
- These metrics describe the past. They feed the composite score (Phase 4) with weights that are hypotheses until
  the backtests (Phase 6) test them out of sample.
