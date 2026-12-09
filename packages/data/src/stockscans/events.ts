/**
 * Parsers for StockScans' `getLatestResult` and `getCorporateEvents` answers (Markdown), for the stock pages' panel.
 *
 * The latest-result table is parsed into numbers. Corporate events are kept as the source words them (its sentences
 * and tables as text), because their layout varies with the events a company has; only dates are read, for sorting
 * and to mark upcoming ones.
 */
import type { IsoDate, Provenance } from "@fd/core";
import { ProviderResponseError } from "../mcp/types.js";
import { parseMarkdownTables, parseNumberCell, type MarkdownTable } from "./markdown.js";

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "30 Oct 2026" (or "5 Jun 2026") → "2026-10-30"; null for anything else. */
export function parseDayMonthYear(s: string | null | undefined): IsoDate | null {
  const m = /^\s*(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})\s*$/.exec(s ?? "");
  if (!m) return null;
  const month = MONTHS[m[2]!.toLowerCase()];
  const day = Number(m[1]);
  if (!month || day < 1 || day > 31) return null;
  return `${m[3]}-${month}-${String(day).padStart(2, "0")}` as IsoDate;
}

/** Text without Markdown bold, italics and code marks. */
const plain = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/^_(.*)_$/, "$1").trim();

/** The company's page on stockscans.in, which the answers print under their heading. */
function companyLink(text: string): string | null {
  const m = /^\s*(https:\/\/(?:www\.)?stockscans\.in\/\S+)\s*$/m.exec(text);
  return m ? m[1]! : null;
}

/** Footnotes, which the answers print in italics on a line of their own. */
function footnotes(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^_[^_].*_$/.test(l))
    .map(plain);
}

/** Only links to StockScans' own sites are kept: the app shows them as links and must not pass on anything else. */
export function isStockScansUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (u.hostname === "stockscans.in" || u.hostname.endsWith(".stockscans.in"));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- latest result

export type ResultUnit = "cr" | "pct" | "inr" | "number";

export interface ResultLine {
  label: string;
  /** cr: ₹ crore; pct: a margin or ratio in percent; inr: ₹ per share; number: anything else. */
  unit: ResultUnit;
  /** One value per period, in the order of `periods`; null where the source shows none. */
  values: Array<number | null>;
  /** Change on the previous quarter and on the same quarter a year before, as the source states it ("+6.8%", "-89bps"). */
  qoq: string | null;
  yoy: string | null;
}

export interface LatestResult {
  companyName: string | null;
  ticker: string | null;
  /** "Q2 FY27". */
  quarter: string;
  /** "consolidated" or "standalone", as the source labels the figures; null when it does not say. */
  basis: string | null;
  declared: IsoDate | null;
  /** The period columns, newest first: the quarter, the one before, the year-ago one. */
  periods: string[];
  lines: ResultLine[];
  /** Results filing, investor presentation, transcript: links on StockScans' document host. */
  documents: Array<{ label: string; url: string }>;
  link: string | null;
  notes: string[];
  provenance: Provenance;
}

const change = (cell: string | undefined) => {
  const s = plain(cell ?? "");
  return s === "" || /^(—|–|-|na|n\/a|nm)$/i.test(s) ? null : s;
};

function unitOf(label: string, cells: string[], header: string): ResultUnit {
  if (cells.some((c) => /%\s*$/.test(c)) || /margin|%|ratio\b/i.test(label)) return "pct";
  if (/\beps\b|per share|₹\s*$/i.test(label)) return "inr";
  return /cr\b/i.test(header) ? "cr" : "number";
}

/** The table with the period columns and QoQ / YoY changes. */
function resultTable(tables: MarkdownTable[]): MarkdownTable | null {
  return tables.find((t) => t.columns.some((c) => /^qoq$/i.test(c)) && t.columns.some((c) => /^yoy$/i.test(c))) ?? null;
}

/** Parses one getLatestResult answer. Throws when it holds no result (for example, a company with none declared). */
export function parseLatestResult(text: string, provenance: Provenance): LatestResult {
  const head = /^##\s+Latest result:\s*(.+?)\s*(?:\(([^)]+)\))?\s*—\s*(.+?)\s*\((?:NSE|BSE):([A-Za-z0-9&._-]+)\)\s*$/m.exec(text);
  const table = resultTable(parseMarkdownTables(text));
  if (!head || !table) throw new ProviderResponseError("getLatestResult", `no result in the answer: ${text.slice(0, 200)}`);
  const qoqAt = table.columns.findIndex((c) => /^qoq$/i.test(c));
  const yoyAt = table.columns.findIndex((c) => /^yoy$/i.test(c));
  const periods = table.columns.slice(1, qoqAt);
  const lines: ResultLine[] = table.rows
    .filter((r) => plain(r[0] ?? "") !== "")
    .map((r) => {
      const cells = r.slice(1, qoqAt);
      return {
        label: plain(r[0]!),
        unit: unitOf(r[0]!, cells, table.columns[0] ?? ""),
        values: periods.map((_, i) => parseNumberCell(cells[i])),
        qoq: change(r[qoqAt]),
        yoy: change(r[yoyAt]),
      };
    });
  const documents: Array<{ label: string; url: string }> = [];
  for (const m of text.matchAll(/^\s*[-*]\s*([^:\n]+?):\s*(https:\/\/\S+)\s*$/gm)) {
    if (isStockScansUrl(m[2]!)) documents.push({ label: plain(m[1]!), url: m[2]! });
  }
  const declared = /^\s*Declared:\s*(.+?)\.?\s*$/m.exec(text);
  return {
    companyName: head[3]!.trim(),
    ticker: head[4]!,
    quarter: head[1]!.trim(),
    basis: head[2]?.trim().toLowerCase() ?? null,
    declared: parseDayMonthYear(declared?.[1]),
    periods,
    lines,
    documents,
    link: companyLink(text),
    notes: footnotes(text),
    provenance,
  };
}

// ---------------------------------------------------------------- corporate events

export interface EventsTable {
  /** The heading above the table ("Corporate actions"). */
  title: string | null;
  columns: string[];
  /** Cells as the source words them, Markdown removed. */
  rows: string[][];
  /** The date in each row's first date column (the record date in the source's layout), or null. */
  dates: Array<IsoDate | null>;
}

export interface CorporateEvents {
  companyName: string | null;
  ticker: string | null;
  /** The start of the look-back window the source used. */
  since: IsoDate | null;
  /** The source's sentences outside the tables: results board meetings, dividends in the last 12 months. */
  facts: string[];
  tables: EventsTable[];
  link: string | null;
  notes: string[];
  provenance: Provenance;
}

/** Parses one getCorporateEvents answer. Throws when it is not one. */
export function parseCorporateEvents(text: string, provenance: Provenance): CorporateEvents {
  const head = /^##\s+Corporate events(?:\s+since\s+(.+?))?\s*—\s*(.+?)\s*\((?:NSE|BSE):([A-Za-z0-9&._-]+)\)\s*$/m.exec(text);
  if (!head) throw new ProviderResponseError("getCorporateEvents", `no events heading in the answer: ${text.slice(0, 200)}`);
  const tables: EventsTable[] = parseMarkdownTables(text).map((t) => {
    const rows = t.rows.map((r) => r.map(plain));
    const dateCol = t.columns.findIndex((c) => /date/i.test(c));
    return {
      title: t.heading && !/^Corporate events/i.test(t.heading) ? plain(t.heading) : null,
      columns: t.columns.map(plain),
      rows,
      dates: rows.map((r) => (dateCol >= 0 ? parseDayMonthYear(r[dateCol]) : null)),
    };
  });
  const facts = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("|") && !/^_[^_].*_$/.test(l) && !/^https?:\/\//.test(l) && !/^Companies:/.test(l))
    .map(plain)
    .filter((l) => l !== "");
  return {
    companyName: head[2]!.trim(),
    ticker: head[3]!,
    since: parseDayMonthYear(head[1]),
    facts,
    tables,
    link: companyLink(text),
    notes: footnotes(text),
    provenance,
  };
}
