/** A dated observation: a bar, an index level, anything with an ISO date. */
export interface Dated {
  date: string;
}

/**
 * Inner join of two date-sorted series on date. Relative strength, beta and correlation are only meaningful on
 * sessions both series traded, so mismatched calendars (a suspended stock, an index holiday) are dropped, never
 * filled.
 */
export function alignByDate<A extends Dated, B extends Dated>(a: readonly A[], b: readonly B[]): Array<[A, B]> {
  const byDate = new Map<string, B>();
  for (const x of b) byDate.set(x.date, x);
  const out: Array<[A, B]> = [];
  for (const x of a) {
    const y = byDate.get(x.date);
    if (y) out.push([x, y]);
  }
  return out;
}
