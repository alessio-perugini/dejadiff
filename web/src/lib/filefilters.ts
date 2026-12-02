// Saved file filters: texts of the file tree's filter box that the user
// named, kept on the server for every repository or for one (the scope),
// each {name, query, default} as a saved view of the list is. The menu
// beside the box lists the repository's first, then the global ones, and
// turns each on or off: the filters on chain, a file showing only when
// every one of them keeps it and the box's own text does. Every default of
// the repository and every global one it does not keep off turn on as a
// diff opens. This holds what the page decides about them, apart from the
// DOM, so node --test runs it.

import { num, plural } from './format.ts';
import type { SavedFilter } from './types';

export type FilterScope = 'repo' | 'global';

// FileFilter is a saved file filter with the scope it is saved in.
export interface FileFilter extends SavedFilter {
  scope: FilterScope;
}

// FilterOn names a saved file filter that is on: its scope and its name.
// The page keeps these rather than the filters, so that a filter whose text
// changes stays on with its new text.
export interface FilterOn {
  scope: FilterScope;
  name: string;
}

// OffMap is what each repository keeps off of the global defaults, by
// owner/repo in lower case, as names of global filters.
export type OffMap = Record<string, string[]>;

// fileFilterList lists the filters of the menu: the repository's, then the
// global ones, each in the order saved.
export const fileFilterList = (repo: SavedFilter[], global: SavedFilter[]): FileFilter[] => [
  ...repo.map((f) => ({ ...f, scope: 'repo' as const })),
  ...global.map((f) => ({ ...f, scope: 'global' as const })),
];

// pathFilter reads the words of the file filter: a file stays when a path of
// it, old or new, holds a word or matches it as a glob, and leaves when it
// matches a word after a !. A glob has *, which stops at a slash, ** and ?,
// and matches the file or a folder it is in, as in .gitignore: *_test.go
// the tests, api/*.go the Go files right in a folder api, vendor/ or
// *vendor* everything under one, /api/* under the top one. Case does not
// count. It is null when the filter keeps every file.
export function pathFilter(query: string | null | undefined): ((paths: string[]) => boolean) | null {
  const keep: ((p: string) => boolean)[] = [];
  const drop: ((p: string) => boolean)[] = [];
  for (const word of (query || '').trim().toLowerCase().split(/\s+/)) {
    const not = word.startsWith('!');
    const term = not ? word.slice(1) : word;
    if (term) (not ? drop : keep).push(pathTest(term));
  }
  if (!keep.length && !drop.length) return null;
  return (paths) => {
    const lower = paths.map((p) => p.toLowerCase());
    const any = (test: (p: string) => boolean) => lower.some(test);
    return (!keep.length || keep.some(any)) && !drop.some(any);
  };
}

// pathTest tests a path, in lower case, against one word of the filter.
const GLOB = new Map([['**/', '(?:.*/)?'], ['**', '.*'], ['*', '[^/]*'], ['?', '[^/]']]);
function pathTest(term: string) {
  if (!/[*?]/.test(term)) return (p: string) => p.includes(term);
  const source = term.replace(/^\//, '').split(/(\*\*\/?|\*|\?)/).map((part) => GLOB.get(part) ?? part.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('');
  const re = new RegExp(`${term.startsWith('/') ? '^' : '(?:^|/)'}${source}(?:/|$)`);
  return (p: string) => re.test(p);
}

// chainFilter chains texts of the filter box: a file stays when each of
// them keeps it, every text read on its own as pathFilter reads it, so that
// a plain word of one keeps a file that matches any plain word of that one
// alone. It is null when they all keep every file.
export function chainFilter(queries: (string | null | undefined)[]) {
  const keeps = queries.map(pathFilter).filter((k) => k !== null);
  if (!keeps.length) return null;
  return (paths: string[]) => keeps.every((keep) => keep(paths));
}

// sameName finds a filter of a scope's list by its name, case aside, as the
// server tells them apart.
const sameName = (name: string) => (f: { name: string }) => f.name.toLowerCase() === name.trim().toLowerCase();

// isFilter finds a filter or a filter on of the same scope and name.
const isFilter = (f: FilterOn) => (g: FilterOn) => g.scope === f.scope && sameName(f.name)(g);

// isOn tells whether a filter is on.
export const isOn = (on: FilterOn[], f: FilterOn) => on.some(isFilter(f));

// filtersOn are the filters of the menu that are on, in the menu's order:
// one on that is no longer saved is left out.
export const filtersOn = (list: FileFilter[], on: FilterOn[]) => list.filter((f) => isOn(on, f));

// toggled is on with a filter turned on, last, or off while it is on.
export const toggled = (on: FilterOn[], f: FilterOn): FilterOn[] =>
  isOn(on, f) ? on.filter((g) => !isFilter(f)(g)) : [...on, { scope: f.scope, name: f.name }];

// keptOff tells whether a repository keeps a global default off, by the
// names it keeps off.
export const keptOff = (off: string[], name: string) => off.some((n) => sameName(name)({ name: n }));

// defaultsOn are the filters that turn on as a diff opens: every default of
// the repository, and every global one it does not keep off.
export const defaultsOn = (list: FileFilter[], off: string[]): FilterOn[] =>
  list.filter((f) => f.default && (f.scope === 'repo' || !keptOff(off, f.name))).map((f) => ({ scope: f.scope, name: f.name }));

// sameOn tells whether two sets of filters on are the same, in any order.
export const sameOn = (a: FilterOn[], b: FilterOn[]) => a.length === b.length && a.every((f) => isOn(b, f));

// onRenamed is on with a filter of a scope named anew, if it is on.
export const onRenamed = (on: FilterOn[], scope: FilterScope, from: string, to: string) =>
  on.map((f) => (isFilter({ scope, name: from })(f) ? { scope, name: to.trim() } : f));

// onDropped is on without a filter of a scope.
export const onDropped = (on: FilterOn[], scope: FilterScope, name: string) => on.filter((f) => !isFilter({ scope, name })(f));

// offToggled is what a repository keeps off with a global default kept off
// too, when off is true, or turning on there again.
export const offToggled = (off: string[], name: string, keep: boolean) =>
  keep ? (keptOff(off, name) ? off : [...off, name]) : off.filter((n) => !sameName(name)({ name: n }));

// offRenamed is what every repository keeps off with a global filter named
// anew.
export const offRenamed = (off: OffMap, from: string, to: string): OffMap =>
  Object.fromEntries(Object.entries(off).map(([repo, names]) => [repo, names.map((n) => (sameName(from)({ name: n }) ? to.trim() : n))]));

// filterNamed is the filter of a name, case aside, as :filter names it: the
// repository's first, then the global one.
export function filterNamed(list: FileFilter[], name: string) {
  const key = name.trim().toLowerCase();
  return key ? list.find((f) => f.name.toLowerCase() === key) : undefined;
}

// filtersNamed reads the names :filter takes, a comma between two, as names
// may hold spaces: the filters they name, each once, and the names of none.
export function filtersNamed(list: FileFilter[], names: string) {
  const found: FileFilter[] = [];
  const missing: string[] = [];
  for (const name of names.split(',').map((n) => n.trim()).filter(Boolean)) {
    const f = filterNamed(list, name);
    if (!f) missing.push(name);
    else if (!found.includes(f)) found.push(f);
  }
  return { found, missing };
}

// nameTaken tells whether a scope's list has a filter of that name other
// than the one named except, which a rename keeps.
export const nameTaken = (list: SavedFilter[], name: string, except = '') =>
  list.some((f) => sameName(name)(f) && !sameName(except)(f));

// savedAs is a scope's list with the text saved under a name: it replaces
// the text of the filter of that name, or comes last.
export function savedAs(list: SavedFilter[], name: string, query: string): SavedFilter[] {
  const i = list.findIndex(sameName(name));
  return i < 0 ? [...list, { name: name.trim(), query: query.trim() }] : list.with(i, { ...list[i], query: query.trim() });
}

// renamed is a scope's list with a filter named anew.
export const renamed = (list: SavedFilter[], from: string, to: string) => list.map((f) => (f.name === from ? { ...f, name: to.trim() } : f));

// dropped is a scope's list without the filter of a name.
export const dropped = (list: SavedFilter[], name: string) => list.filter((f) => f.name !== name);

// defaulted is a scope's list with the filter of a name a default, or not
// on false; the others stay as they are, as any number are defaults.
export const defaulted = (list: SavedFilter[], name: string, on: boolean): SavedFilter[] =>
  list.map((f) => (f.name !== name ? f : on ? { name: f.name, query: f.query, default: true } : { name: f.name, query: f.query }));

// hidesText is what the tree's head says of the saved filters on: their
// names and how many of the diff's files they hide together, "No tests
// hides 12 of 40 files", "No tests + No generated hide 30 of 40 files".
export const hidesText = (names: string[], hidden: number, total: number) =>
  `${names.join(' + ')} ${names.length === 1 ? 'hides' : 'hide'} ${hidden ? num(hidden) : 'none'} of ${plural(total, 'file')}`;

// triageChips decides the tree's triage chips from where each file stands
// in the review (place) and whether the file filters and Mine keep it
// (keep): how many files kept stand at each place, the places that get a
// chip, in the order given, and the one pressed. A place gets a chip while
// a file kept stands there, and the one pressed while any file of the diff
// does, though the filters leave none of them, so that it can be pressed
// off; one no file stands at any more is let go.
export function triageChips<T>(files: readonly T[], place: (f: T) => string, keep: (f: T) => boolean, order: readonly string[], pressed: string | null | undefined) {
  const all: Record<string, number> = {};
  const n: Record<string, number> = {};
  for (const f of files) {
    const k = place(f);
    all[k] = (all[k] || 0) + 1;
    if (keep(f)) n[k] = (n[k] || 0) + 1;
  }
  const at = pressed && all[pressed] ? pressed : null;
  return { n, pressed: at, shown: order.filter((k) => n[k] || k === at) };
}
