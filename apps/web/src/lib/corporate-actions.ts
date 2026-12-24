import type { CorporateActionRow } from "./server/queries";

/** "Rs 12.50" or "Re 1" per share as the exchange words the purpose; null when it states no single amount. */
export function dividendAmount(purpose: string): number | null {
  const all = [...purpose.matchAll(/(?:rs\.?|re\.?|₹|inr)\s*\.?\s*(\d+(?:\.\d+)?)/gi)].map((m) => Number(m[1]));
  return all.length === 1 && Number.isFinite(all[0]) && all[0]! > 0 ? all[0]! : null;
}

/** The dividends that went ex in the year to `asOf`, added up; null when any of them states no amount. */
export function dividendsLastYear(actions: readonly CorporateActionRow[], asOf: string): { total: number; count: number } | null {
  const from = `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`;
  const divs = actions.filter((a) => a.actionType === "DIVIDEND" && a.exDate > from && a.exDate <= asOf);
  const amounts = divs.map((d) => dividendAmount(d.purpose));
  if (!divs.length || amounts.some((x) => x == null)) return null;
  return { total: amounts.reduce<number>((a, x) => a + x!, 0), count: divs.length };
}
