# Indicator test fixtures

Test data only. Nothing here is read by the application.

## `polycab-stockscans-1d.csv`

260 daily sessions of POLYCAB (NSE, EQ), 2025-11-18 to 2026-12-04, with StockScans' own indicator values.

- Retrieved 2026-12-06 through the StockScans MCP connector, `getPriceHistory` (daily interval, 260 bars, with
  RSI 14, MACD 12/26/9, ATR 14 and Bollinger 20/2 requested).
- Columns: `date, open, high, low, close, volume` (NSE prices, unadjusted; POLYCAB had no split or bonus in this
  window), then StockScans' published `rsi14, macd, macdSignal, macdHist, atr14, bb20Upper, bb20Middle, bb20Lower`.
- StockScans rounds to 0.01 and computes with history before the first row, so `stockscans.test.ts` compares
  only the last 60 sessions, within 0.011.
- Kept because a second implementation we did not write (StockScans follows TradingView's conventions) is the
  strongest check that the formulas match what traders see on their charts. If StockScans' terms ever disallow
  keeping it in a public repository, delete the file and `stockscans.test.ts`; `reference.test.ts` still covers
  every formula against TA-Lib.

## `reference.json`

Expected values written by `packages/quant/scripts/gen_reference.py`, which records the TA-Lib, NumPy and Python
versions it used under `meta`. Two inputs:

- the POLYCAB prices above;
- a synthetic 400-session series generated from a fixed seed (20261206): three drift regimes, opening gaps on
  4 days, a −14% crash day and an +11% rally day, zero volume on 5 days, a volume spike, and a correlated benchmark.

Values are rounded to 12 significant digits; tests compare at a relative tolerance of 1e-9. Regenerate after any
deliberate change to a formula's convention, and say why in the commit.
