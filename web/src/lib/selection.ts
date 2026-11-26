// The selection of rows of the inbox, to act on several pull requests at
// once. A selection is a set of pull request numbers; the rows shown are
// their numbers in the order the page draws them.

// toggled is sel with n added, or taken out when it is in.
export function toggled(sel: ReadonlySet<number>, n: number): Set<number> {
  const next = new Set(sel);
  if (!next.delete(n)) next.add(n);
  return next;
}

// ranged is sel with the rows of shown from anchor to n, both ends in,
// selected when on and taken out when not: a Shift-click. With no anchor
// shown, it is n alone that changes.
export function ranged(sel: ReadonlySet<number>, shown: readonly number[], anchor: number | null, n: number, on: boolean): Set<number> {
  const to = shown.indexOf(n);
  const from = anchor === null ? -1 : shown.indexOf(anchor);
  const next = new Set(sel);
  const span = to < 0 ? [n] : from < 0 ? [n] : shown.slice(Math.min(from, to), Math.max(from, to) + 1);
  for (const x of span) {
    if (on) next.add(x);
    else next.delete(x);
  }
  return next;
}

// kept is sel without the rows no longer shown, after the list was sorted,
// filtered or folded again; sel itself when it lost none.
export function kept(sel: ReadonlySet<number>, shown: readonly number[]): ReadonlySet<number> {
  const here = new Set(shown);
  return [...sel].every((n) => here.has(n)) ? sel : new Set([...sel].filter((n) => here.has(n)));
}

// coverage is how much of the rows shown the selection holds, for the
// checkbox that selects them all.
export function coverage(sel: ReadonlySet<number>, shown: readonly number[]): 'none' | 'some' | 'all' {
  const n = shown.filter((x) => sel.has(x)).length;
  return n === 0 ? 'none' : n === shown.length ? 'all' : 'some';
}

// Split is the rows an action applies to and the ones it skips.
export interface Split<T> {
  apply: T[];
  skip: T[];
}

// split parts rows by whether the action applies to each.
export function split<T>(rows: readonly T[], applies: (row: T) => boolean): Split<T> {
  const out: Split<T> = { apply: [], skip: [] };
  for (const r of rows) (applies(r) ? out.apply : out.skip).push(r);
  return out;
}

// choices parts rows by each of the choices of a menu, in the order of
// order, given the keys of the choices each row offers: every choice that
// at least one row offers, with the rows it applies to and those it skips.
export function choices<T>(rows: readonly T[], order: readonly string[], offers: (row: T) => readonly string[]): [string, Split<T>][] {
  const offered = new Map(rows.map((r) => [r, new Set(offers(r))]));
  return order
    .map((key): [string, Split<T>] => [key, split(rows, (r) => offered.get(r)!.has(key))])
    .filter(([, s]) => s.apply.length > 0);
}

// skipped says what an action left out, for its message: '' when it left
// out none, else ", skipped 2 not snoozed".
export const skipped = (n: number, why: string) => (n ? `, skipped ${n} ${why}` : '');
