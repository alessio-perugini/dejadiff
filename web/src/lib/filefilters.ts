// Saved file filters: texts of the file tree's filter box that the user
// named, kept on the server for every repository or for one (the scope),
// each {name, query, default} as a saved view of the list is. The menu
// beside the box lists the repository's first, then the global ones; the
// default of the repository, else the global one, fills an empty box as a
// diff opens. This holds what the page decides about them, apart from the
// DOM, so node --test runs it.

import { num, plural } from './format.ts';
import type { SavedFilter } from './types';

export type FilterScope = 'repo' | 'global';

// FileFilter is a saved file filter with the scope it is saved in.
export interface FileFilter extends SavedFilter {
  scope: FilterScope;
}

// fileFilterList lists the filters of the menu: the repository's, then the
// global ones, each in the order saved.
export const fileFilterList = (repo: SavedFilter[], global: SavedFilter[]): FileFilter[] => [
  ...repo.map((f) => ({ ...f, scope: 'repo' as const })),
  ...global.map((f) => ({ ...f, scope: 'global' as const })),
];

// filterWords is a text of the filter box as its filter reads it: its
// words, in lower case, one space apart. Two texts of the same words filter
// the same files.
export const filterWords = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');

// defaultFilter is the filter that fills an empty box: the repository's
// default, which wins over the global one.
export const defaultFilter = (list: FileFilter[]) => list.find((f) => f.default && f.scope === 'repo') || list.find((f) => f.default && f.scope === 'global');

// filterInUse is the saved filter the box holds the text of, the
// repository's first, or undefined while it holds none or a text of its own.
export function filterInUse(list: FileFilter[], query: string) {
  const words = filterWords(query);
  return words ? list.find((f) => filterWords(f.query) === words) : undefined;
}

// filterNamed is the filter of a name, case aside, as :filter names it: the
// repository's first, then the global one.
export function filterNamed(list: FileFilter[], name: string) {
  const key = name.trim().toLowerCase();
  return key ? list.find((f) => f.name.toLowerCase() === key) : undefined;
}

// sameName finds a filter of a scope's list by its name, case aside, as the
// server tells them apart.
const sameName = (name: string) => (f: SavedFilter) => f.name.toLowerCase() === name.trim().toLowerCase();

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

// defaulted is a scope's list with the filter of a name its default, the
// others not, or with none on false: a scope has one default at most.
export const defaulted = (list: SavedFilter[], name: string, on: boolean): SavedFilter[] =>
  list.map((f) => (on && f.name === name ? { name: f.name, query: f.query, default: true } : { name: f.name, query: f.query }));

// hidesText is what the tree's head says of a saved filter in use: its name
// and how many of the diff's files it hides, "No tests hides 12 of 40 files".
export const hidesText = (name: string, hidden: number, total: number) => `${name} hides ${hidden ? num(hidden) : 'none'} of ${plural(total, 'file')}`;
