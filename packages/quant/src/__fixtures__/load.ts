import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PriceBar } from "../engine.js";
import type { Series } from "../series.js";

const here = dirname(fileURLToPath(import.meta.url));

/** StockScans' own indicator values (TradingView conventions), warm from history before the first row. */
export interface StockScansRow extends PriceBar {
  rsi14: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  atr14: number;
  bb20Upper: number;
  bb20Middle: number;
  bb20Lower: number;
}

/** Real POLYCAB daily bars with StockScans' own indicator values (see __fixtures__/README.md). */
export function loadPolycab(): StockScansRow[] {
  const [header, ...lines] = readFileSync(join(here, "polycab-stockscans-1d.csv"), "utf8").trim().split("\n");
  const keys = header!.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    const row: Record<string, string | number> = {};
    keys.forEach((k, i) => (row[k] = k === "date" ? cells[i]! : Number(cells[i])));
    return row as unknown as StockScansRow;
  });
}

export interface Reference {
  meta: Record<string, string>;
  synthetic: { date: string[]; open: number[]; high: number[]; low: number[]; close: number[]; volume: number[]; tradedValue: number[]; bench: number[] };
  expected: { polycab: Record<string, Series>; synthetic: Record<string, Series> };
}

/** TA-Lib and loop-based reference values from scripts/gen_reference.py. */
export function loadReference(): Reference {
  return JSON.parse(readFileSync(join(here, "reference.json"), "utf8")) as Reference;
}
