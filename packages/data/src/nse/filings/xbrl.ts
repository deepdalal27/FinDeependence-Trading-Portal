/**
 * A small reader for XBRL instance documents, as listed companies file them with the exchanges (results,
 * integrated filings, shareholding patterns). It reads what those files hold and nothing more: contexts (period
 * and dimension members), units and facts. Facts are named by their local name ("RevenueFromOperations"): the
 * exchanges' taxonomies (in-bse-fin, in-capmkt, in-bse-shp) share element names across versions, so the mapping
 * does not depend on the prefix or the taxonomy date.
 *
 * Dependency-free on purpose: a tokenizer for well-formed XML (comments, processing instructions, CDATA, entities,
 * self-closing elements) is enough for these files and keeps a parsing library out of the data path.
 */
import type { IsoDate } from "@fd/core";

export interface XbrlContext {
  id: string;
  /** Duration contexts: first and last day. */
  start: IsoDate | null;
  end: IsoDate | null;
  /** Instant contexts: the balance date. */
  instant: IsoDate | null;
  /** Dimension (local name) → member (local name, or the typed member's text). Empty for the main contexts. */
  dims: Record<string, string>;
}

export interface XbrlFact {
  /** Local element name, e.g. "RevenueFromOperations". */
  name: string;
  /** Namespace prefix as written in the file ("in-bse-fin", "in-capmkt"). */
  prefix: string;
  contextRef: string;
  unitRef: string | null;
  decimals: string | null;
  /** Text content with entities decoded and surrounding white space trimmed. */
  value: string;
  nil: boolean;
}

export interface XbrlInstance {
  contexts: Map<string, XbrlContext>;
  /** unit id → measure(s) as written, e.g. "iso4217:INR", "iso4217:INR/xbrli:shares". */
  units: Map<string, string>;
  facts: XbrlFact[];
}

export class XbrlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XbrlParseError";
  }
}

interface Node {
  name: string;
  attrs: Record<string, string>;
  children: Node[];
  text: string;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

const localName = (qname: string) => qname.slice(qname.indexOf(":") + 1);
const prefixOf = (qname: string) => (qname.includes(":") ? qname.slice(0, qname.indexOf(":")) : "");

function parseAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) attrs[m[1]!] = decodeEntities(m[3] ?? m[4] ?? "");
  return attrs;
}

/** Builds the element tree. Throws XbrlParseError on mismatched or unclosed tags. */
function parseTree(xml: string): Node {
  const root: Node = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: Node[] = [root];
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      stack.at(-1)!.text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) stack.at(-1)!.text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new XbrlParseError("unterminated comment");
      i = end + 3;
    } else if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new XbrlParseError("unterminated CDATA section");
      stack.at(-1)!.text += xml.slice(lt + 9, end);
      i = end + 3;
    } else if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new XbrlParseError("unterminated processing instruction");
      i = end + 2;
    } else if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new XbrlParseError("unterminated declaration");
      i = end + 1;
    } else {
      // A tag: find its end outside quoted attribute values.
      let j = lt + 1;
      let quote = "";
      for (; j < n; j++) {
        const c = xml[j]!;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (j >= n) throw new XbrlParseError("unterminated tag");
      const body = xml.slice(lt + 1, j);
      i = j + 1;
      if (body[0] === "/") {
        const name = body.slice(1).trim();
        const open = stack.pop();
        if (!open || open === root || open.name !== name) throw new XbrlParseError(`closing tag </${name}> does not match <${open?.name ?? ""}>`);
        continue;
      }
      const selfClosing = body.endsWith("/");
      const inner = selfClosing ? body.slice(0, -1) : body;
      const sp = inner.search(/\s/);
      const name = sp < 0 ? inner : inner.slice(0, sp);
      const node: Node = { name, attrs: sp < 0 ? {} : parseAttrs(inner.slice(sp)), children: [], text: "" };
      stack.at(-1)!.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new XbrlParseError(`unclosed element <${stack.at(-1)!.name}>`);
  return root;
}

const childByLocal = (node: Node, local: string) => node.children.find((c) => localName(c.name) === local);

function* descendants(node: Node): Generator<Node> {
  for (const c of node.children) {
    yield c;
    yield* descendants(c);
  }
}

const date = (s: string | undefined): IsoDate | null => {
  const t = (s ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
};

export function parseXbrl(xml: string): XbrlInstance {
  const doc = parseTree(xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml);
  const top = doc.children.find((c) => localName(c.name) === "xbrl");
  if (!top) throw new XbrlParseError("no xbrl root element");
  const contexts = new Map<string, XbrlContext>();
  const units = new Map<string, string>();
  const facts: XbrlFact[] = [];
  for (const el of top.children) {
    const local = localName(el.name);
    if (local === "context") {
      const id = el.attrs.id ?? "";
      const period = childByLocal(el, "period");
      const dims: Record<string, string> = {};
      for (const d of descendants(el)) {
        const dl = localName(d.name);
        if (dl === "explicitMember" && d.attrs.dimension) dims[localName(d.attrs.dimension)] = localName(d.text.trim());
        else if (dl === "typedMember" && d.attrs.dimension) dims[localName(d.attrs.dimension)] = [...descendants(d)].map((x) => x.text.trim()).join("") || d.text.trim();
      }
      contexts.set(id, {
        id,
        start: date(period && childByLocal(period, "startDate")?.text),
        end: date(period && childByLocal(period, "endDate")?.text),
        instant: date(period && childByLocal(period, "instant")?.text),
        dims,
      });
    } else if (local === "unit") {
      const measures = [...descendants(el)].filter((d) => localName(d.name) === "measure").map((d) => d.text.trim());
      const divide = childByLocal(el, "divide");
      units.set(el.attrs.id ?? "", divide && measures.length === 2 ? `${measures[0]}/${measures[1]}` : measures.join(" "));
    } else if (el.attrs.contextRef != null) {
      const nilAttr = Object.entries(el.attrs).find(([k]) => localName(k) === "nil")?.[1];
      facts.push({
        name: local,
        prefix: prefixOf(el.name),
        contextRef: el.attrs.contextRef,
        unitRef: el.attrs.unitRef ?? null,
        decimals: el.attrs.decimals ?? null,
        value: el.text.trim(),
        nil: nilAttr === "true",
      });
    }
  }
  return { contexts, units, facts };
}

/** Parses a numeric fact value; null for nil, empty or non-numeric text. */
export function factNumber(f: Pick<XbrlFact, "value" | "nil">): number | null {
  if (f.nil) return null;
  const t = f.value.replace(/,/g, "").trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
  const x = Number(t);
  return Number.isFinite(x) ? x : null;
}
