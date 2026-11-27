// What the command palette keeps of its items for the text typed, and in
// what order. It is one list in groups, filtered by what is typed, with no
// prefixes: Actions first, then Files and Revisions, then the groups a page
// adds, in the order it adds them.

export interface Rankable {
  group: string;
  label: string;
  // key is the key that does the same, as KEYS writes it: 'v', ']r J', ':w'.
  key?: string;
  keywords?: readonly string[];
  // later sorts it after the others of its group that match as well: a file
  // already viewed.
  later?: boolean;
  // fuzzy matches the letters typed in order too, as a fuzzy finder does a
  // path: srvgo finds server.go. A sentence would match most anything.
  fuzzy?: boolean;
}

export const FIRST_GROUPS = ['Actions', 'Files', 'Revisions'];

// A group shows this many items at most: typing narrows it.
export const GROUP_CAP = 200;

// atWord tells whether term is in s where a word of s starts.
function atWord(s: string, term: string) {
  for (let i = s.indexOf(term); i >= 0; i = s.indexOf(term, i + 1)) if (i === 0 || !/[a-z0-9]/.test(s[i - 1])) return true;
  return false;
}

// tier is how well a term matches an item: 0 its key, in its case since K
// is not k, 1 a part of the last segment of its label (a file's name), 2 a
// part of its label, or of a keyword where a word starts (a keyword says
// more than the label, and would match too much otherwise), 3 its letters
// in order in the label of a fuzzy item; any case but the key's. -1 when it
// does not match.
export function tier(typed: string, it: Rankable): number {
  if (it.key?.split(' ').includes(typed)) return 0;
  const term = typed.toLowerCase();
  const label = it.label.toLowerCase();
  if (label.slice(label.lastIndexOf('/') + 1).includes(term)) return 1;
  if (label.includes(term) || it.keywords?.some((k) => atWord(k.toLowerCase(), term))) return 2;
  if (!it.fuzzy) return -1;
  let i = 0;
  for (const c of label) if (c === term[i]) i++;
  return i === term.length ? 3 : -1;
}

// ranked are the items that match every word of the query, best matched
// first, those to come later after the others of their tier, else in their
// order.
export function ranked<T extends Rankable>(items: readonly T[], query: string): T[] {
  const terms = query.split(/\s+/).filter(Boolean);
  const scored: [T, number, number][] = [];
  items.forEach((it, i) => {
    let worst = 0;
    for (const t of terms) {
      const n = tier(t, it);
      if (n < 0) return;
      worst = Math.max(worst, n);
    }
    scored.push([it, worst, i]);
  });
  scored.sort(([a, ta, ia], [b, tb, ib]) => ta - tb || Number(Boolean(a.later)) - Number(Boolean(b.later)) || ia - ib);
  return scored.map(([it]) => it);
}

// grouped are the items that match the query by group, in the palette's
// order of groups, each one ranked and cut at GROUP_CAP.
export function grouped<T extends Rankable>(items: readonly T[], query: string): [string, T[]][] {
  const order = [...new Set([...FIRST_GROUPS, ...items.map((it) => it.group)])];
  const by = new Map<string, T[]>(order.map((g) => [g, []]));
  for (const it of ranked(items, query)) by.get(it.group)!.push(it);
  return order.flatMap((g) => (by.get(g)!.length ? [[g, by.get(g)!.slice(0, GROUP_CAP)] as [string, T[]]] : []));
}

// keysOn are the rows of a table of keys, as KEYS, that work on a page:
// those of everywhere, and those of its kind ('list', 'pr').
export const keysOn = <R extends readonly [string, string, ...unknown[]]>(rows: readonly R[], where: string) =>
  rows.filter((r) => r[1] === 'all' || r[1] === where);

// brief is what a key does, as the palette names it: what the help says up
// to its first semicolon.
export const brief = (what: string) => what.split(';')[0];

// keyLabel is a key as the help and the palette show it: Ctrl-d for C-d.
export const keyLabel = (k: string) => k.replace(/^C-/, 'Ctrl-');
