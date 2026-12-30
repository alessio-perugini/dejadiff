import { hidesComments } from './comments';
import { local, Store, useStore } from './store';

// Prefs are the reader's choices that stick, in localStorage under the keys
// of the old page. setPref changes one and saves it.
export interface Prefs {
  notify: boolean;
  split: boolean;
  ws: boolean;
  // Hide comments: the server leaves out the changes made only to comments
  // (lib/comments.ts), unless difftastic draws the files.
  hideComments: boolean;
  // Keep the function in sight: the built-in view pins, under a file's
  // header, the function the code being read is in.
  pinFn: boolean;
  algo: 'myers' | 'histogram';
  engine: 'builtin' | 'difftastic' | 'delta';
  theme: 'system' | 'light' | 'dark';
  diffTheme: string;
  genInPlace: boolean;
  ownersInPlace: boolean;
  // Mine: the files of a pull request shown are only those you own as code
  // owner, yourself or through a team.
  mine: boolean;
  // Viewed goes on to the next file not viewed, as ]u does.
  autonext: boolean;
  // The sidebar folded on the list and on a pull request, apart.
  sidebarHidden: boolean;
  prSidebarHidden: boolean;
  // The list: one list by the sort rather than sections by status, the
  // sections folded, and the closed pull requests shown.
  flat: boolean;
  folded: string[];
  closedOpen: boolean;
  // The tab the left column of a pull request shows: its files or its revisions.
  sideTab: string;
  // The review threads the files show: the open ones, all or none, and
  // those only apps wrote.
  threads: 'open' | 'all' | 'none';
  botsHidden: boolean;
  // The editor a line of a diff opens in (lib/editor.ts), and the link of
  // the Custom one, with {path} and {line} in it.
  editor: 'vscode' | 'cursor' | 'jetbrains' | 'custom';
  editorTemplate: string;
  // The days without activity that make an open pull request idle on the
  // list (the server's idle), 0 for never.
  idleDays: number;
}

const KEYS: Record<keyof Prefs, [string, unknown]> = {
  notify: ['dejadiff:notify', false],
  split: ['dejadiff:split', false],
  ws: ['dejadiff:ws', false],
  hideComments: ['dejadiff:hide-comments', false],
  pinFn: ['dejadiff:pin-fn', false],
  algo: ['dejadiff:algo', 'myers'],
  engine: ['dejadiff:engine', 'builtin'],
  theme: ['dejadiff:theme', 'system'],
  diffTheme: ['dejadiff:diff-theme', 'auto'],
  genInPlace: ['dejadiff:generated-in-place', false],
  ownersInPlace: ['dejadiff:owners-in-place', false],
  mine: ['dejadiff:mine', false],
  autonext: ['dejadiff:autonext', false],
  sidebarHidden: ['dejadiff:sidebar-hidden', false],
  prSidebarHidden: ['dejadiff:pr-sidebar-hidden', true],
  flat: ['dejadiff:flat', false],
  folded: ['dejadiff:folded', ['seen', 'mine', 'draft', 'snoozed']],
  closedOpen: ['dejadiff:closed-open', false],
  sideTab: ['dejadiff:side-tab', 'files'],
  threads: ['dejadiff:threads', 'open'],
  botsHidden: ['dejadiff:bots-hidden', false],
  editor: ['dejadiff:editor', 'vscode'],
  editorTemplate: ['dejadiff:editor-template', ''],
  idleDays: ['dejadiff:idle-days', 7],
};

function load(): Prefs {
  const p = {} as Record<string, unknown>;
  for (const [name, [key, fallback]] of Object.entries(KEYS)) p[name] = local.get(key, fallback);
  // The old page had more page themes; the high contrast and dimmed ones
  // fall back to the light or dark they were made from.
  if (typeof p.theme === 'string' && !['system', 'light', 'dark'].includes(p.theme)) p.theme = p.theme.startsWith('dark') ? 'dark' : 'light';
  return p as unknown as Prefs;
}

export const prefs = new Store<Prefs>(load());

export function setPref<K extends keyof Prefs>(name: K, value: Prefs[K]) {
  prefs.set((p) => ({ ...p, [name]: value }));
  const [key, fallback] = KEYS[name];
  try {
    if (JSON.stringify(value) === JSON.stringify(fallback)) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: preferences just don't stick
  }
}

export const usePrefs = () => useStore(prefs);
export const usePref = <K extends keyof Prefs>(name: K) => useStore(prefs, (p) => p[name]);

// diffParams are the options of a diff the server makes, as a query: the
// file list's counts and moves change with them, not only the patches.
export function diffParams() {
  const p = prefs.get();
  const params = new URLSearchParams();
  if (p.ws) params.set('ws', '1');
  if (hidesComments(p)) params.set('nocom', '1');
  if (p.algo !== 'myers') params.set('algo', p.algo);
  return params;
}
