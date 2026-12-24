/**
 * Which listed companies a headline is about, and whether it reports something seriously adverse about them.
 *
 * A headline is matched to a company only when it names it: by its full name without "Limited", by a shorter form
 * the press uses, or by a one-word name together with a market word ("Titan shares", "Trent Q3 results"). The longest
 * name wins, so "L&T Finance" is not also "L&T". A company the rules cannot name safely is left out: a missed
 * headline is better than one shown on the wrong stock.
 */

export interface CompanyName {
  symbol: string;
  name: string;
}

/** Forms the press uses that the registered name does not give. `strict` ones need a market word in the headline. */
const PRESS_NAMES: Readonly<Record<string, readonly string[]>> = {
  ADANIPORTS: ["Adani Ports"], APOLLOHOSP: ["Apollo Hospitals"], ASHOKLEY: ["Ashok Leyland"], AUBANK: ["AU Small Finance Bank"], AUROPHARMA: ["Aurobindo Pharma"],
  BAJFINANCE: ["Bajaj Finance"], BHARTIARTL: ["Bharti Airtel", "Airtel"], BPCL: ["BPCL"], BRITANNIA: ["Britannia"], CDSL: ["CDSL"], CGPOWER: ["CG Power"], CHOLAFIN: ["Cholamandalam Investment"],
  CROMPTON: ["Crompton Greaves Consumer"], CUMMINSIND: ["Cummins India"], DIVISLAB: ["Divi's Labs", "Divis Labs"], DIXON: ["Dixon Technologies", "Dixon Tech"], DRREDDY: ["Dr Reddy's", "Dr Reddys", "Dr. Reddy's"],
  EICHERMOT: ["Eicher Motors"], ETERNAL: ["Zomato"], GAIL: ["GAIL"], GLENMARK: ["Glenmark"], GMRAIRPORT: ["GMR Airports"], GODREJCP: ["Godrej Consumer"], GRASIM: ["Grasim"], GROWW: ["Groww"],
  HAL: ["HAL"], HCLTECH: ["HCLTech", "HCL Tech"], HDFCAMC: ["HDFC AMC"], HDFCLIFE: ["HDFC Life"], HEROMOTOCO: ["Hero MotoCorp"], HINDALCO: ["Hindalco"], HINDPETRO: ["HPCL"], HINDUNILVR: ["HUL"],
  HINDZINC: ["Hindustan Zinc"], HYUNDAI: ["Hyundai Motor India", "Hyundai India"], INDHOTEL: ["Indian Hotels", "IHCL"], INDIGO: ["IndiGo"], INDUSINDBK: ["IndusInd Bank"], IOC: ["Indian Oil", "IndianOil", "IOCL"],
  JIOFIN: ["Jio Financial"], JPL: ["Jio Platforms"], KALYANKJIL: ["Kalyan Jewellers"], KOTAKBANK: ["Kotak Bank", "Kotak Mahindra Bank"], KPITTECH: ["KPIT Tech"], LAURUSLABS: ["Laurus Labs"], LICI: ["LIC"], LT: ["L&T"],
  "M&M": ["M&M"], MANAPPURAM: ["Manappuram"], MARUTI: ["Maruti Suzuki", "Maruti"], MAXHEALTH: ["Max Healthcare"], MAZDOCK: ["Mazagon Dock"], MCX: ["MCX"], MOTHERSON: ["Samvardhana Motherson"], MUTHOOTFIN: ["Muthoot Finance"],
  NATIONALUM: ["NALCO"], NAUKRI: ["Info Edge"], NESTLEIND: ["Nestle India"], NTPC: ["NTPC"], NYKAA: ["Nykaa"], OLAELEC: ["Ola Electric"], ONGC: ["ONGC"], PATANJALI: ["Patanjali Foods"], PAYTM: ["Paytm"], PFC: ["PFC"],
  PIDILITIND: ["Pidilite"], PNB: ["PNB"], POLICYBZR: ["PB Fintech", "Policybazaar"], POLYCAB: ["Polycab"], POWERGRID: ["Power Grid", "PowerGrid"], RELIANCE: ["Reliance Industries", "RIL"], SAIL: ["SAIL"], SBILIFE: ["SBI Life"], SBICARD: ["SBI Card", "SBI Cards"], PNBHOUSING: ["PNB Housing"],
  SBIN: ["SBI", "State Bank of India"], SHRIRAMFIN: ["Shriram Finance"], SONACOMS: ["Sona BLW", "Sona Comstar"], SUNPHARMA: ["Sun Pharma"], SUZLON: ["Suzlon"], TATACHEM: ["Tata Chemicals"], TATAPOWER: ["Tata Power"],
  TCS: ["TCS"], TMCV: ["Tata Motors CV"], TMPV: ["Tata Motors PV"], TORNTPHARM: ["Torrent Pharma"], TVSMOTOR: ["TVS Motor"], ULTRACEMCO: ["UltraTech Cement", "UltraTech"], UNIONBANK: ["Union Bank of India", "Union Bank"],
  VBL: ["Varun Beverages"], VMM: ["Vishal Mega Mart"], WAAREEENER: ["Waaree Energies"], ZYDUSLIFE: ["Zydus Life", "Zydus Lifesciences"], BHEL: ["BHEL"], BEL: ["BEL"], BDL: ["BDL"], COALINDIA: ["Coal India"], IDEA: ["Vodafone Idea"],
  ADANIENSOL: ["Adani Energy Solutions"], ADANIGREEN: ["Adani Green"], TITAN: ["Titan"], URBANCO: ["Urban Company"], ENRIN: ["Siemens Energy India"], POWERINDIA: ["Hitachi Energy India"], "GVT&D": ["GE Vernova T&D"],
};

/**
 * Names that share their words with other things (a group, a person, a common word, another firm), so the plain
 * match is not used. Phrases here consume their words, so "SBI Funds" is not read as SBI.
 */
const NOT_THE_COMPANY = [
  "SBI Mutual Fund", "SBI Funds", "SBI Securities", "SBI Caps", "SBI Capital", "SBI Research", "SBI General", "LIC Mutual Fund", "LIC MF", "HDFC Securities", "HDFC Mutual Fund", "ICICI Securities", "ICICI Direct",
  "Kotak Securities", "Kotak Institutional", "Kotak Mutual Fund", "Axis Securities", "Axis Capital", "Axis Mutual Fund", "PNB MetLife", "L&T Mutual Fund", "M&M Fin", "BSE Sensex", "BSE Midcap", "BSE Smallcap", "BSE 500", "BSE, NSE", "NSE, BSE", "BSE and NSE", "NSE and BSE",
  "on BSE", "on the BSE", "BSE SME", "BSE-listed", "BSE listed", "Hyundai Motor Group", "Bank of India's Mutual", "Reserve Bank of India", "Export-Import Bank of India", "Exim Bank of India", "State Bank of India Research",
  "Indian Bank Association", "Indian Banks", "Trent Boult", "Trent Bridge", "Nestle SA", "Siemens AG", "Vedanta Aluminium", "Indian Oil Tankings", "Maruti Nandan",
];

/** One-word names that are ordinary words or widely used names: matched only next to a market word. */
const COMMON_WORDS = new Set(
  ("acc amal antarctica archies arvind astral atul cupid eternal ethos gloster kaya kross linc mazda midwest modison mukand nava nile nitco pakka pds praveg premier raymond redtape sagility sis skipper sonam suraj swiggy symphony take tarc til titan " +
    "trent trident vipul waterbase yogi emami arshiya shalby siemens bosch pfizer vedanta hmt iti itc bse rec ems epl cmi bel hal sail gail pfc mcx lic sbi pnb hul ril bdl nalco maruti airtel indigo zomato paytm groww nykaa meesho ultratech britannia " +
    "resourceful orient page focus force cap").split(" "),
);

/** Words that show a headline is about a company's business or its shares. */
const MARKET_WORD =
  /\b(shares?|stocks?|scrip|q[1-4]|quarter(?:ly)?|results?|profits?|revenue|earnings|ebitda|pat|net loss|dividend|bonus|split|buyback|stake|promoters?|orders?|contracts?|bags|wins|board|ipo|ofs|qip|block deal|bulk deal|target price|rating|brokerages?|upgrade[sd]?|downgrade[sd]?|nifty|sensex|crore|cr|acquisition|acquires?|acquire|merger|demerger|market cap|m-?cap|investors?|sales|margins?|capex|plant|ceo|cfo|md|rs|sebi|nclt|52-week|listing|subsidiary)\b|₹/i;
/** For common words and abbreviations: the market word right after the name, or a possessive. */
const NEXT_WORD =
  /^(?:'s|’s)?\s+(?:ltd|limited|shares?|share price|stocks?|scrip|q[1-4]|board|net|profits?|revenue|results?|earnings|dividend|bags|wins|gets|secures|receives|to (?:acquire|raise|buy|invest|consider|set up)|acquires?|approves|declares|posts|reports|sales|promoters?|m-?cap|market cap|ipo|buyback|stake|arm|subsidiary|signs|inks|launches|plans|jumps?|surges?|falls?|drops?|slips?|gains?|rallies|tanks|rises|climbs|sinks|slumps|plunges|soars|hits)\b/i;

const FIRM = /\s+(?:limited|ltd\.?)$/i;

/** The company's registered name as a headline would write it: no "Limited", no "(India)". */
export function baseName(name: string): string {
  let n = name.replace(/\s+/g, " ").trim().replace(/^the\s+/i, "");
  n = n.replace(/\s*\((?:india|i)\)/gi, "");
  for (;;) {
    const t = n.replace(FIRM, "").trim();
    if (t === n) return n;
    n = t;
  }
}

interface Alias {
  symbol: string | null;
  text: string;
  /** any: the name alone is enough; market: a market word anywhere; next: a market word right after the name. */
  needs: "any" | "market" | "next";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s: string) => s.replace(/[’‘`]/g, "'").replace(/\s+/g, " ");

export interface HeadlineMatcher {
  /** The companies a headline names, with where each name stands in it. */
  match: (title: string) => Array<{ symbol: string; start: number; end: number }>;
  /** The companies whose name the rules can look for. */
  symbols: ReadonlySet<string>;
}

export function createHeadlineMatcher(companies: readonly CompanyName[]): HeadlineMatcher {
  const byText = new Map<string, Alias | null>(); // null: two companies share the text, so it names neither
  const add = (a: Alias) => {
    const key = a.text.toLowerCase();
    const had = byText.get(key);
    if (had === undefined) byText.set(key, a);
    else if (had && had.symbol !== a.symbol) byText.set(key, null);
  };
  const symbols = new Set(companies.map((c) => c.symbol));
  const named = new Set<string>();
  for (const [symbol, names] of Object.entries(PRESS_NAMES)) {
    if (!symbols.has(symbol)) continue;
    named.add(symbol);
    for (const text of names) {
      const one = !text.includes(" ");
      add({ symbol, text, needs: one ? (COMMON_WORDS.has(text.toLowerCase()) || text.length <= 4 ? "next" : "market") : "any" });
    }
  }
  for (const c of companies) {
    const text = baseName(c.name);
    if (text.length < 3) continue;
    named.add(c.symbol);
    const words = text.split(" ");
    if (words.length === 1) {
      add({ symbol: c.symbol, text, needs: COMMON_WORDS.has(text.toLowerCase()) || text.length <= 4 ? "next" : "market" });
      continue;
    }
    add({ symbol: c.symbol, text, needs: "any" });
    // "Tata Steel Industries" is written "Tata Steel": a last word that only says what kind of firm it is may go, when
    // two words are left; it then needs a market word, because what is left may name something else.
    const short = text.replace(/\s+(?:industries|enterprises?|india|international|technologies|laboratories|pharmaceuticals?|company|corporation|corp)$/i, "");
    // ("Bank of India" without "India", and "Birla Corporation" without "Corporation", would name half the market)
    if (short !== text && short.split(" ").length >= 2 && !/\s(?:of|and|&)$/i.test(short)) add({ symbol: c.symbol, text: short, needs: "market" });
  }
  for (const text of NOT_THE_COMPANY) byText.set(text.toLowerCase(), { symbol: null, text, needs: "any" });
  const aliases = [...byText.values()].filter((a): a is Alias => a != null).sort((a, b) => b.text.length - a.text.length);

  // One lookup per word start: aliases grouped by their first word, longest first.
  const byFirst = new Map<string, Array<Alias & { re: RegExp }>>();
  for (const a of aliases) {
    const first = /^[\p{L}\p{N}]+/u.exec(a.text)?.[0].toLowerCase();
    if (!first) continue;
    if (!byFirst.has(first)) byFirst.set(first, []);
    // Upper-case abbreviations must be upper case in the headline too ("SAIL", not "sail").
    const flags = /^[A-Z0-9&]+$/.test(a.text) && a.text.length <= 5 ? "uy" : "iuy";
    byFirst.get(first)!.push({ ...a, re: new RegExp(`${escape(a.text)}(?![\\p{L}\\p{N}&])`, flags) });
  }

  return {
    symbols: named,
    match(raw) {
      const title = norm(raw);
      const market = MARKET_WORD.test(title);
      const out: Array<{ symbol: string; start: number; end: number }> = [];
      for (const m of title.matchAll(/(?<![\p{L}\p{N}&])[\p{L}\p{N}]+/gu)) {
        const start = m.index;
        if (out.some((o) => start < o.end && start >= o.start)) continue;
        for (const a of byFirst.get(m[0].toLowerCase()) ?? []) {
          a.re.lastIndex = start;
          const hit = a.re.exec(title);
          if (!hit) continue;
          const end = start + hit[0].length;
          const ok = a.needs === "any" || (a.needs === "market" ? market : NEXT_WORD.test(title.slice(end)));
          if (!ok) continue;
          // A name that is not a listed company (symbol null) still uses up its words: "Trent Bridge" is never Trent.
          if (!a.symbol) out.push({ symbol: "", start, end });
          else if (!out.some((o) => o.symbol === a.symbol)) out.push({ symbol: a.symbol, start, end });
          break;
        }
      }
      return out.filter((o) => o.symbol);
    },
  };
}

export type NewsTag = "FRAUD" | "INSOLVENCY" | "DEFAULT" | "AUDITOR" | "REGULATOR" | "RAID" | "SUSPENSION";
export const NEWS_TAG_LABEL: Record<NewsTag, string> = {
  FRAUD: "fraud or accounting irregularities", INSOLVENCY: "insolvency proceedings", DEFAULT: "a default on debt", AUDITOR: "its auditor leaving or refusing to sign",
  REGULATOR: "a SEBI bar", RAID: "a search or arrest by an enforcement agency", SUSPENSION: "trading being suspended",
};

/** An agency that raids and arrests, with what it does, as headlines write it. */
const AGENCY = String.raw`(?:ed|enforcement directorate|cbi|sfio|eow|income[ -]tax|i-t|it)(?: dept| department)?`;
/** The company's own people or places: a raid there is a raid on the company. */
const RAID_BEFORE = new RegExp(String.raw`\b${AGENCY} (?:conducts )?(?:raids?|searches|search|arrests)(?: at| on| against)?:?\s+(?:(?:premises|offices?|headquarters)\s+(?:of|linked to)\s+)?$`);
const RAID_AFTER = [
  new RegExp(String.raw`\b(?:after|amid|on|as|following)\s+${AGENCY} (?:conducts )?(?:raids?|searches|search)\b`),
  /^(?:'s)?\s+(?:offices?\s+|premises\s+)?raided\b/,
  /^(?:'s)?\s+(?:md|ceo|cfo|chairman|chairperson|promoters?|director|managing director|founder|co-founder)(?:\s+[\w.]+){0,3}\s+(?:is\s+|was\s+)?arrested\b/,
];

/**
 * What seriously adverse event a headline reports about the company named at `at`, or null. Narrow on purpose: the
 * company must be on the receiving end, right beside the words that say so. A bank that files an insolvency plea or was
 * itself defrauded, a victim of a crime whose suspects are arrested, a buyer of an insolvent firm, a denial and a cleared
 * case are not adverse to it.
 */
export function adverseTag(raw: string, at: { start: number; end: number }): NewsTag | null {
  const t = norm(raw).toLowerCase();
  const before = t.slice(0, at.start);
  const after = t.slice(at.end);
  if (/\b(den(?:y|ies|ied|ying)|refutes?|rejects|rumou?rs?|baseless|clean chit|clears|cleared|quash|quashes|dismiss(?:es|ed)|withdraw[ns]?|settle[sd]?|no evidence|fake|cyber\w*|hack(?:ed|ers?|ing)|heist|exits? insolvency|acquire|acquires|bids?|bidders?|resolution plan|wins)\b/.test(t)) return null;
  const against = /\bagainst\s+(?:[\w.&'-]+\s+){0,2}$/.test(before);
  if (/\binsolvency\b|\bbankruptcy\b|\bcirp\b/.test(t) && (against || /^\s*(?:admitted|faces|slips into|dragged|under|files for)\b/.test(after))) return "INSOLVENCY";
  if (/^(?:'s)?\s+(?:default(?:s|ed)\b|misses (?:debt|loan|bond|coupon|interest))/.test(after)) return "DEFAULT";
  if (/\bauditors?\b/.test(after) && /\b(resign(?:s|ed|ation)?|quits?|disclaimer of opinion|adverse opinion)\b/.test(t)) return "AUDITOR";
  if (/\bsebi (?:bars|bans|debars)\s+$/.test(before) || /^\s*(?:barred|banned|debarred) (?:by sebi|from)/.test(after)) return "REGULATOR";
  if (RAID_BEFORE.test(before) || RAID_AFTER.some((re) => re.test(after))) return "RAID";
  if (/^(?:'s)?\s+(?:[\w-]+\s+){0,2}(?:trading suspended|delisted)\b/.test(after) || /\bsuspends? trading in\s+(?:shares of\s+)?$/.test(before)) return "SUSPENSION";
  const books = String.raw`(?:accounting (?:fraud|irregularities|lapses|discrepanc(?:y|ies))|forensic audit|falsif\w+|fund diversion|diversion of funds)`;
  if (new RegExp(String.raw`^(?:'s)?\s+(?:[^\s:;|]+\s+){0,6}${books}\b`).test(after) || new RegExp(String.raw`\b${books} (?:at|of|in|by)\s+$`).test(before)) return "FRAUD";
  if (/\bclassif(?:y|ies|ied)\b/.test(t) && /\bfraud\b/.test(after)) return "FRAUD";
  return null;
}

/** Pages that list a price or a forum rather than report anything; GDELT lists them as articles. */
const NOT_NEWS = /\bforum discussion on\b|\bstock price, share price\b|\bshare price today\s*,|\bshare price nse, bse\b|\blive (?:nse\/bse|bse\/nse)\b|\bbids offers\b/i;
export const isPricePage = (title: string) => NOT_NEWS.test(title);

/** Raise when the rules above change: the next news load then applies them to the headlines already stored. */
export const MATCHER_VERSION = 2;

/** Words of a headline about the wider economy or the market as a whole. */
const MACRO =
  /\b(rbi|reserve bank of india|repo rate|monetary policy|mpc|cpi|wpi|retail inflation|inflation|gdp|fiscal deficit|current account|trade deficit|forex reserves|rupee|fiis?|fpis?|diis?|foreign (?:portfolio )?investors|gst (?:collections?|council|revenue)|union budget|bond yields?|10-year yield|fed(?:eral reserve)?|fomc|us tariffs?|tariffs?|crude|brent|opec|sensex|nifty|gift nifty|iip|pmi|monsoon|sebi)\b/i;
const MACRO_FALSE = /\b(horoscope|cricket|ipl|movie|recipe|admit card|recruitment|exam|vacanc|lottery|gold rate today in|petrol diesel price today|bank holiday)/i;
/** Whether a headline is about the economy, policy or the market as a whole. Read from business outlets only. */
export const isMacroHeadline = (title: string) => MACRO.test(title) && !MACRO_FALSE.test(title);

export const BUSINESS_OUTLETS = new Set([
  "economictimes.indiatimes.com", "livemint.com", "moneycontrol.com", "business-standard.com", "thehindubusinessline.com", "financialexpress.com", "businesstoday.in", "ndtvprofit.com", "cnbctv18.com", "zeebiz.com", "outlookbusiness.com", "fortuneindia.com", "reuters.com",
]);
