/**
 * Made-up StockScans answers for tests: an imaginary company (Demo Cables Ltd, DEMOCAB) with invented figures, laid
 * out the way StockScans' tools answer. No real StockScans data is kept in this repository.
 */

export const DEMO_ANNUAL = `Companies: "DEMOCAB" → Demo Cables Ltd (companyKey 9001, DEMOCAB).

## Demo Cables Ltd — Consolidated annual financials (₹ Cr)

### Profit & Loss

| ₹ Cr | FY24 | FY25 | FY26 | TTM |
|---|---|---|---|---|
| Revenue | 3,600 | 4,140 | 4,800 | 5,060 |
| Revenue Growth % | — | 15.0% | 15.9% | 12.0% |
| Expenses | 3,168 | 3,612 | 4,176 | 4,390 |
| Operating Profit | 432 | 528 | 624 | 670 |
| OPM % | 12.0% | 12.8% | 13.0% | 13.2% |
| Other Income | 30 | 36 | 40 | 42 |
| Interest Expense | 12 | 10 | 9 | 9 |
| Depreciation | 60 | 70 | 80 | 84 |
| PBT | 390 | 484 | 575 | 619 |
| Tax | 98 | 122 | 145 | 156 |
| PAT | 292 | 362 | 430 | 463 |
| EPS (₹) | 19.47 | 24.13 | 28.67 | 30.87 |

### Balance Sheet

| ₹ Cr | FY24 | FY25 | FY26 |
|---|---|---|---|
| Equity Capital | 150 | 150 | 150 |
| Reserves | 1,850 | 2,140 | 2,480 |
| Total Borrowings | 120 | 100 | 90 |
| Trade Payables | 450 | 500 | 550 |
| Current Liabilities | 700 | 780 | 860 |
| Non Current Liabilities | 80 | 90 | 100 |
| Total Liabilities | 2,900 | 3,260 | 3,680 |
| Inventories | 600 | 680 | 760 |
| Trade Receivables | 520 | 590 | 670 |
| Cash Equivalents | 220 | 260 | 330 |
| Other Current Assets | 160 | 170 | 190 |
| Current Assets | 1,500 | 1,700 | 1,950 |
| Property Plant and Equipment | 1,200 | 1,320 | 1,450 |
| CWIP | 80 | 100 | 120 |
| Investments | 120 | 140 | 160 |
| Non Current Assets | 1,400 | 1,560 | 1,730 |
| Total Assets | 2,900 | 3,260 | 3,680 |

### Cash Flow

| ₹ Cr | FY24 | FY25 | FY26 |
|---|---|---|---|
| Operating Cash Flow | 330 | 410 | 480 |
| Fixed Assets Purchased | -180 | -190 | -210 |
| Investing Cash Flow | -200 | -210 | -240 |
| Dividends Paid | -60 | -72 | -90 |
| Financing Cash Flow | -90 | -160 | -170 |
| Net Cash Flow | 40 | 40 | 70 |
`;

export const DEMO_RESULT = `Companies: "DEMOCAB" → Demo Cables Ltd (companyKey 9001, DEMOCAB).

## Latest result: Q2 FY27 (consolidated) — Demo Cables Ltd (NSE:DEMOCAB)
https://www.stockscans.in/company/NSE:DEMOCAB

Declared: 4 Nov 2026.

| ₹ Cr | Q2 FY27 | Q1 FY27 | Q2 FY26 | QoQ | YoY |
|---|---|---|---|---|---|
| Revenue | 1,250 | 1,100 | 1,000 | +13.6% | +25.0% |
| EBITDA (operating profit) | 150 | 121 | 110 | +24.0% | +36.4% |
| PBT | 120 | 95 | 88 | +26.3% | +36.4% |
| PAT | 90 | 71 | — | +26.8% | — |
| EBITDA margin | 12.00% | 11.00% | 11.00% | +100bps | +100bps |
| Net margin | 7.20% | 6.45% | — | +75bps | — |
| EPS ₹ | 6.00 | 4.73 | 4.40 | +26.8% | +36.4% |

Filings for this quarter:
- Results filing: https://assets.stockscans.in/docs/demo-results.pdf
- Investor presentation: https://assets.stockscans.in/docs/demo-deck.pdf
- Concall transcript: https://elsewhere.example.com/transcript.pdf

_Margin changes in basis points. EBITDA = operating profit before other income, depreciation, interest and tax._`;

export const DEMO_EVENTS = `Companies: "DEMOCAB" → Demo Cables Ltd (companyKey 9001, DEMOCAB).

## Corporate events since 09 Nov 2025 — Demo Cables Ltd (NSE:DEMOCAB)
https://www.stockscans.in/company/NSE:DEMOCAB

Past results board meetings (2): 04 Nov 2026, 05 Aug 2026.

Dividends with record date in the last 12 months: **₹2/share** across 1 payout.

### Corporate actions

| Record date | Event | Details | Announced |
|---|---|---|---|
| 15 Jan 2027 | Bonus | 1:1 bonus issue | 04 Nov 2026 |
| 12 Jun 2026 | Dividend | Final dividend ₹2/share | 05 May 2026 |
| — | Buyback | Tender offer, details awaited | 04 Nov 2026 |

_Record date decides who is entitled to a dividend, bonus, split or rights issue._`;
