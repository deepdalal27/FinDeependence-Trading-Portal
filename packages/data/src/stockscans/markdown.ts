/**
 * StockScans MCP tools answer in Markdown (tables, headings) and CSV code blocks rather than JSON.
 * These parsers turn that text into typed rows. They are strict about structure and lenient about
 * number formatting; a cell we cannot read becomes null (never 0).
 */

export interface MarkdownTable {
  /** Nearest preceding heading (## / ###), if any. */
  heading: string | null;
  columns: string[];
  rows: string[][];
}

const isSeparator = (line: string) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line.trim());
const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

export function parseMarkdownTables(md: string): MarkdownTable[] {
  const lines = md.split(/\r?\n/);
  const tables: MarkdownTable[] = [];
  let heading: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const h = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (h) {
      heading = h[1]!.trim();
      continue;
    }
    if (line.trim().startsWith("|") && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      const columns = splitRow(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j]!.trim().startsWith("|")) {
        rows.push(splitRow(lines[j]!));
        j++;
      }
      tables.push({ heading, columns, rows });
      i = j - 1;
    }
  }
  return tables;
}

/**
 * Reads numbers as StockScans prints them: "12,204", "₹110,757 Cr", "+38.8%", "-289", "0.02", "7,349.00".
 * Returns null for "—", "-", "", "NA", "n/a" and anything that is not a single number.
 * Percent signs are dropped (value stays in percent units); "Cr" is dropped (value stays in crore).
 */
export function parseNumberCell(cell: string | null | undefined): number | null {
  if (cell == null) return null;
  let s = cell.replace(/\*\*/g, "").trim();
  if (s === "" || /^(—|–|-|na|n\/a|nm|null)$/i.test(s)) return null;
  s = s.replace(/₹|rs\.?|cr\b|crore|%|x$/gi, "").replace(/,/g, "").trim();
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Extracts the first ```csv fenced block and parses it with a header row. Empty cells become null. */
export function parseCsvBlock(text: string): { columns: string[]; rows: Array<Record<string, string | null>> } | null {
  const m = /```csv\s*\n([\s\S]*?)```/i.exec(text);
  if (!m) return null;
  const lines = m[1]!.trim().split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return null;
  const columns = lines[0]!.split(",").map((c) => c.trim());
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(",");
    const row: Record<string, string | null> = {};
    columns.forEach((c, idx) => {
      const v = cells[idx]?.trim() ?? "";
      row[c] = v === "" ? null : v;
    });
    return row;
  });
  return { columns, rows };
}

/** Finds a table whose heading or first column header matches. */
export function findTable(tables: MarkdownTable[], match: RegExp): MarkdownTable | null {
  return tables.find((t) => (t.heading && match.test(t.heading)) || match.test(t.columns.join(" "))) ?? null;
}

/** Converts a "periods as rows" table into records keyed by column header, with numbers parsed. */
export function tableToRecords(t: MarkdownTable): Array<Record<string, string | number | null>> {
  return t.rows.map((r) => {
    const rec: Record<string, string | number | null> = {};
    t.columns.forEach((c, i) => {
      const raw = r[i] ?? "";
      rec[c] = i === 0 ? raw : parseNumberCell(raw);
    });
    return rec;
  });
}
