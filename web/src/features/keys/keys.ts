import { escaped } from '@/lib/format';
import { brief, keysOn } from '@/lib/palette';
import { prefs, setPref } from '@/lib/prefs';
import { targetHash } from '@/lib/router';
import { ALGORITHMS, ENGINE_COMMANDS, ENGINES, enginesStore } from '@/lib/server-info';
import { Store } from '@/lib/store';
import { DIFF_THEMES, THEMES } from '@/lib/theme';
import { walkQueue } from '../repo/queue';
import { addPaletteItems, paletteOpen } from '../shell/palette';
import { helpOpen } from '../shell/help';
import { ask, type KeyActions, pageActions, say } from './registry';

// ---------- keyboard ----------
//
// The keys work as vim's normal mode whenever the focus is not in a text box
// or a list box; Escape leaves one. A page has two panes, the left column
// and the main one, and h and l go from one to the other. In a list the
// cursor is the focus: the rows of the repository page, the links of a left
// column, its file tree. A diff and the Commits tab go by the scroll
// position, which the pull request page does itself through its actions
// (registry.ts). KEYS lists every command; the help is drawn from it.

type Run = (n: number, counted: boolean) => void;

// KEYS are the commands: their keys, where they work, what they do, and
// what runs them, given the count typed before and whether there was one.
export const KEYS: [string, 'all' | 'list' | 'pr', string, Run][] = [
  ['j', 'all', 'Next item: pull request, file, commit, link of the left column', (n) => act('step', n)],
  ['k', 'all', 'Previous item', (n) => act('step', -n)],
  ['gg', 'all', 'First item, or item n; the top of a pull request', (n, counted) => act('goTo', counted ? n : 1, !counted)],
  ['G', 'all', 'Last item, or item n', (n, counted) => act('goTo', counted ? n : Infinity, false)],
  ['C-d', 'all', 'Half a screen down', () => act('half', 1)],
  ['C-u', 'all', 'Half a screen up', () => act('half', -1)],
  ['h', 'all', 'To the left column: the views, the files, the revisions, the stack; in Conversations, the list of threads', () => act('toSide')],
  ['l', 'all', 'Back to the main pane', () => act('toMain')],
  ['za', 'all', 'Open or close the file, the patch of a commit in Commits, the commits of a revision, a section of the list, the sidebar', () => act('fold', 'a')],
  ['zo', 'all', 'Open it', () => act('fold', 'o')],
  ['zc', 'all', 'Close it', () => act('fold', 'c')],
  ['zR', 'all', 'Open every file, every section, or the commits of every revision', () => act('foldAll', true)],
  ['zM', 'all', 'Close them all', () => act('foldAll', false)],
  ['gt', 'all', 'Next tab: Changes and Commits; in the left column Files and Revisions; on the list the next repository; n gt the nth',
    (n, counted) => act('tab', counted ? n : 0, 1)],
  ['gT', 'all', 'Previous tab', (n) => act('tab', 0, -n)],
  ['/', 'all', 'Search: the text of the diff, Enter for the next hit, Shift-Enter the one before; path: and a path finds a file; filter the list or the file tree', () => act('search')],
  ['C-f', 'pr', 'Search the text of the diff, as /; again in the search, the browser\'s own find (Cmd-F on a Mac)', () => act('search')],
  [':', 'all', 'Command line', () => ask(':', { done: command, placeholder: 'w, q, e owner/repo#123, set; h lists them' })],
  ['C-o', 'all', 'Back', () => history.back()],
  ['C-i', 'all', 'Forward', () => history.forward()],
  ['?', 'all', 'These keys', () => helpOpen.set(true)],
  ['x', 'list', 'Select the pull request with the focus, or clear it, to act on the ones selected at once; Shift-click a row picks the rows up to it', () => act('select')],
  [']]', 'list', 'Next page', () => act('pageTo', 'next')],
  ['[[', 'list', 'Previous page', () => act('pageTo', 'prev')],
  [']c', 'pr', 'Next hunk', (n) => act('hunk', n)],
  ['[c', 'pr', 'Previous hunk', (n) => act('hunk', -n)],
  ['v', 'pr', 'Viewed: tick the file, or clear it', () => act('viewed')],
  [']u', 'pr', 'Next file not viewed, round past the last one; in the Files tab, its row', (n) => act('unviewed', n)],
  ['[u', 'pr', 'Previous file not viewed', (n) => act('unviewed', -n)],
  ['gm', 'pr', 'Mine: only the files you own as code owner, yourself or through a team, in the tree and the diff; again, all of them', () => act('mine')],
  [']p', 'pr', 'Next pull request of its inbox section, in the order and with the filters of the inbox it was opened from; never on to another section', () => walkQueue(1)],
  ['[p', 'pr', 'Previous pull request of its inbox section', () => walkQueue(-1)],
  ['gx', 'pr', 'GitHub: open the current file there, at the line at the top of the screen', () => act('gitHub')],
  ['V', 'pr', 'By commit: mark the commit viewed and go to the next one not viewed, or clear its mark', () => act('commitViewed')],
  [']r J', 'pr', 'Next push: what it changed; in a commit, the next commit', (n) => act('push', n)],
  ['[r K', 'pr', 'Previous push, or commit', (n) => act('push', -n)],
  ['n', 'pr', 'Next match of the search, or hit of the text', (n) => act('again', n)],
  ['N', 'pr', 'Previous match', (n) => act('again', -n)],
  ['gs', 'pr', 'This pull request or the whole stack', () => act('stackView')],
  ['gc', 'pr', 'Conversations: the review threads, to read and answer, j and k through them; again, back to the code', () => act('talk')],
  ['go', 'pr', 'Open the file in your editor, in your local clone, at the line at the top of the screen', () => act('openInEditor')],
  ['-', 'pr', 'Up: from a commit to its revisions, from a pull request to the list', () => act('up')],
  ['c', 'pr', 'Compare: pick the two revisions, or a preset', () => act('compare')],
];

// COMPARE_KEYS are the keys of the Compare menu, which reads its own.
export const COMPARE_KEYS: [string, string][] = [
  ['j k', 'Next or previous revision'],
  ['f', 'Make it the left side (From)'],
  ['t', 'Make it the right side (To)'],
  ['Space', 'Tick the radio with the focus'],
  ['Enter', 'Compare'],
  ['Esc', 'Close'],
  ['c', 'Close, as Esc does'],
];

export const COMMANDS: [string, string][] = [
  [':w', 'Mark the revision on the right reviewed, or the stack shown; on the list, save the view: :w name, :w! name to replace'],
  [':wq', 'Mark it reviewed and go up; also :x'],
  [':q', 'Go up, as -'],
  [':e owner/repo#123', 'Open a pull request or a repository; :e alone syncs this one, :e! rebuilds every revision'],
  [':filter name, name', 'Turn those saved file filters on, the repository\'s before the global one of that name: a file shows only when every filter on and the filter box keep it; :filter alone turns every one off'],
  [':12', 'Item 12'],
  [':set', 'split, nosplit, ws, nows (hide whitespace), nocomments, comments (hide the changes made only to comments), pinfn (keep the function being read in sight), threads=all|open|none, nobots, nogroupowners, nogroupgen (leave the files in place), mine (only the files you own as code owner), autonext (Viewed goes on to the next file not viewed), idle=7 (days without activity that make a pull request idle on the list, 0 for never), engine=delta, algo=histogram, theme=dark, difftheme=dracula; alone, list them'],
  [':colo dracula', 'The diff theme'],
  [':h', 'These keys'],
];

export const NATIVE: [string, string][] = [
  ['Enter', 'Open what has the focus; on a file, open or close it'],
  ['Tab', 'Every other control, Shift-Tab back; Space and Enter use it'],
  ['Esc', 'Leave a text box or a list box, close a picker, drop a count; on the list, select none'],
  ['C-Enter', 'In the box of a review comment, save the draft (Cmd-Enter on a Mac)'],
  ['C-k', 'The command palette: run an action, go to a file or a revision, open a pull request or a repository (Cmd-K on a Mac)'],
];

// The palette lists under Actions the keys that work on the page shown, and
// the commands that act with no argument, each with its key: picking one
// runs it as typing it does.
const PALETTE_COMMANDS = new Set([':w', ':wq', ':q']);
addPaletteItems(() => [
  ...keysOn(KEYS, onWhat()).map(([keys, , what, run]) => ({
    id: `key ${keys}`, group: 'Actions', label: brief(what), title: what, keywords: [what], key: keys, run: () => run(1, false),
  })),
  ...COMMANDS.filter(([c]) => PALETTE_COMMANDS.has(c)).map(([c, what]) => ({
    id: `command ${c}`, group: 'Actions', label: brief(what), title: what, keywords: [what], key: c, run: () => command(c.slice(1)),
  })),
]);

const CTRL_KEYS = new Set(['C-d', 'C-u', 'C-o', 'C-i']);
const PREFIXES = new Set(['g', 'z', '[', ']']);
let count = ''; // the count typed so far
let prefix = ''; // the first key of a two-key command

// showcmd is the keys typed half way, as vim's showcmd.
export const showcmd = new Store('');
const showKeys = () => showcmd.set(count + prefix);
export const resetKeys = () => {
  count = '';
  prefix = '';
  showKeys();
};

// act runs an action of the page, or the default one when the page has
// none.
function act<K extends keyof KeyActions>(name: K, ...args: Parameters<KeyActions[K]>) {
  const page = pageActions()[name] as ((...a: unknown[]) => unknown) | undefined;
  const fallback = defaults[name] as ((...a: unknown[]) => unknown) | undefined;
  (page || fallback)?.(...args);
}

// isTextBox tells whether keys typed in t go into it rather than run commands.
const isTextBox = (t: EventTarget | null) => t instanceof Element && ((t as HTMLElement).isContentEditable
  || t.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"])'));

// A dialog, a menu or a popover open holds the keys: they are its own.
const inOverlay = (t: EventTarget | null) => t instanceof Element
  && Boolean(t.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [cmdk-root]'));

export function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  if (escaped(e)) {
    escape(e);
    return;
  }
  const target = e.target as HTMLElement;
  // Ctrl-F searches the diff shown; in a text box, the command line's
  // search among them, it is the browser's find.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    if (!isTextBox(target) && !inOverlay(target) && !paletteOpen.get() && !helpOpen.get() && pageActions().findText?.()) e.preventDefault();
    return;
  }
  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && target?.matches?.('[data-nav-item], section[data-file], [data-enter]')) {
    if (pageActions().enter?.(target)) e.preventDefault();
    return;
  }
  if (e.key.length !== 1 || isTextBox(e.target) || inOverlay(e.target) || paletteOpen.get() || helpOpen.get()) return;
  // AltGr types [ and ] on many layouts; Windows tells it as Ctrl and Alt.
  const altGr = e.getModifierState('AltGraph') || (e.ctrlKey && e.altKey);
  if (e.metaKey || (e.altKey && !altGr && /^[a-z0-9]$/i.test(e.key))) return;
  const key = e.ctrlKey && !altGr ? `C-${e.key}` : e.key;
  if (key.startsWith('C-') && !CTRL_KEYS.has(key)) return;
  say('');
  if (!prefix && /^[0-9]$/.test(key) && (count || key !== '0')) {
    count = (count + key).slice(0, 4);
  } else if (!prefix && PREFIXES.has(key)) {
    prefix = key;
  } else {
    const seq = prefix + key;
    const n = Number(count) || 1;
    const counted = count !== '';
    const bound = KEYS.find(([keys, where]) => keys.split(' ').includes(seq) && (where === 'all' || where === onWhat()));
    resetKeys();
    // A first key that starts nothing lets the second one go alone.
    if (!bound) {
      if (seq !== key) onKey(e);
      return;
    }
    e.preventDefault();
    bound[3](n, counted);
    return;
  }
  e.preventDefault();
  showKeys();
}

// escape drops the keys typed half way and leaves a text box, keeping its
// text: the keys go back to the page.
function escape(e: KeyboardEvent) {
  resetKeys();
  if (isTextBox(e.target) && e.target === document.activeElement && !inOverlay(e.target)) {
    e.preventDefault();
    (e.target as HTMLElement).blur();
  } else if (!inOverlay(e.target) && !paletteOpen.get() && !helpOpen.get() && pageActions().escape?.()) {
    e.preventDefault();
  }
}

const onWhat = () => (location.hash.startsWith('#/pr/') ? 'pr' : location.hash.startsWith('#/r/') ? 'list' : 'home');

// ---------- the default actions, by the DOM conventions of registry.ts ----------

// shown tells whether x is drawn.
const shown = (x: Element) => (x as HTMLElement).offsetParent !== null && !x.closest('details:not([open]) > :not(summary), [hidden], [inert]');
// keyFocus is what has the focus when the keyboard put it there. A click
// leaves the cursor where the page is read.
const keyFocus = () => (document.activeElement?.matches?.(':focus-visible') ? (document.activeElement as HTMLElement) : null);
const topbar = () => (document.querySelector('header.sticky') as HTMLElement | null)?.offsetHeight || 56;
const cmdlineHeight = () => (document.querySelector('[data-cmdline]') as HTMLElement | null)?.offsetHeight || 0;

const SIDE_ITEMS = '[data-nav-item], [data-sidebar="menu-button"]';

// pane is the box the cursor moves in: the side pane when the focus is in
// it, else the main one.
function pane(): { box: HTMLElement; side: boolean } {
  const at = keyFocus() || (document.activeElement as HTMLElement | null);
  const side = at?.closest<HTMLElement>('[data-pane="side"], [data-slot="sidebar"]');
  if (side) return { box: side, side: true };
  return { box: document.querySelector<HTMLElement>('[data-pane="main"]') || document.querySelector<HTMLElement>('main') || document.body, side: false };
}

const itemsOf = (p: { box: HTMLElement; side: boolean }) =>
  [...p.box.querySelectorAll<HTMLElement>(p.side ? SIDE_ITEMS : '[data-nav-item]')].filter(shown);

// scrollBox is the box that scrolls x, or null for the window.
function scrollBox(x: HTMLElement): HTMLElement | null {
  for (let p = x.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

// focusItem puts the focus on an item and scrolls it into view, clear of
// the top bar and the command line.
function focusItem(item: HTMLElement) {
  item.focus({ preventScroll: true });
  const box = scrollBox(item);
  const r = item.getBoundingClientRect();
  const top = box ? box.getBoundingClientRect().top : topbar() + 8;
  const bottom = box ? Math.min(box.getBoundingClientRect().bottom, innerHeight - cmdlineHeight()) : innerHeight - cmdlineHeight() - 8;
  const by = r.top < top ? r.top - top : r.bottom > bottom ? r.bottom - bottom : 0;
  if (!by) return;
  if (box) box.scrollTop += by;
  else window.scrollBy(0, by);
}

// moveFocus moves the focus n items on from the item that has it, or holds
// it; from anywhere else it goes to the first item on screen.
function moveFocus(items: HTMLElement[], n: number) {
  if (!items.length) return;
  const at = document.activeElement as HTMLElement;
  let i = items.indexOf(at);
  if (i < 0) i = items.findIndex((x) => x.contains(at) || at?.contains?.(x));
  if (i >= 0) i += n;
  else {
    i = items.findIndex((x) => x.getBoundingClientRect().top >= topbar());
    if (i < 0) i = items.length - 1;
  }
  focusItem(items[Math.max(0, Math.min(i, items.length - 1))]);
}

// lastMain is the item of the main pane the focus was on last, where l goes
// back to.
let lastMain: HTMLElement | null = null;
document.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement;
  if (t?.matches?.('[data-nav-item]') && !t.closest('[data-pane="side"], [data-slot="sidebar"]')) lastMain = t;
});

const clickToggle = (item: HTMLElement) => (item.querySelector<HTMLElement>('[data-fold-toggle]') || item).click();

const defaults: Partial<KeyActions> = {
  step: (n) => moveFocus(itemsOf(pane()), n),
  goTo: (n, top) => {
    const p = pane();
    const items = itemsOf(p);
    if (top && !p.side && !items.length) {
      window.scrollTo({ top: 0 });
      return;
    }
    const item = items[Math.max(1, Math.min(n, items.length)) - 1];
    if (item) focusItem(item);
  },
  half: (dir) => {
    const p = pane();
    const box = p.side ? (p.box.querySelector<HTMLElement>('[data-sidebar="content"]') || p.box) : null;
    const h = box ? box.clientHeight : innerHeight;
    if (box) box.scrollBy({ top: (dir * h) / 2 });
    else window.scrollBy({ top: (dir * h) / 2 });
    const items = itemsOf(p);
    if (!items.length) return;
    const at = items.includes(document.activeElement as HTMLElement) ? (document.activeElement as HTMLElement) : null;
    const y = at ? at.getBoundingClientRect().top + (dir * h) / 2 : topbar();
    const off = (x: HTMLElement) => Math.abs(x.getBoundingClientRect().top - y);
    focusItem(items.reduce((a, b) => (off(b) < off(a) ? b : a)));
  },
  toSide: () => {
    const side = document.querySelector<HTMLElement>('[data-pane="side"]') || document.querySelector<HTMLElement>('[data-slot="sidebar"]');
    if (!side || side.contains(document.activeElement)) return;
    // A folded sidebar opens first.
    const wrapper = document.querySelector('[data-slot="sidebar"][data-state="collapsed"]');
    if (wrapper && !document.querySelector('[data-pane="side"]')) document.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.click();
    requestAnimationFrame(() => {
      const items = [...side.querySelectorAll<HTMLElement>(SIDE_ITEMS)].filter(shown);
      const lit = items.find((x) => x.matches('[data-active="true"], [aria-current], [aria-selected="true"]')) || items[0];
      if (lit) focusItem(lit);
    });
  },
  toMain: () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (lastMain?.isConnected && shown(lastMain)) focusItem(lastMain);
    else moveFocus(itemsOf({ box: document.querySelector<HTMLElement>('[data-pane="main"]') || document.body, side: false }), 0);
  },
  fold: (how) => {
    const at = (keyFocus() || document.activeElement) as HTMLElement | null;
    if (at?.closest('[data-slot="sidebar"]') && !at.closest('[data-fold-item]')) {
      document.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.click();
      return;
    }
    const item = at?.closest<HTMLElement>('[data-fold-item]') || document.querySelector<HTMLElement>('[data-pane="main"] [data-fold-item]');
    if (!item) return;
    const open = item.getAttribute('aria-expanded') === 'true';
    if (how === 'a' || (how === 'o') !== open) clickToggle(item);
  },
  foldAll: (open) => {
    const box = document.querySelector('[data-pane="main"]') || document.body;
    for (const item of box.querySelectorAll<HTMLElement>('[data-fold-item]')) {
      if ((item.getAttribute('aria-expanded') === 'true') !== open) clickToggle(item);
    }
  },
  tab: (nth, dir) => {
    const p = pane();
    let tabs = [...p.box.querySelectorAll<HTMLElement>('[role="tab"]')].filter(shown);
    // On the list, the tabs are the watched repositories.
    if (tabs.length < 2 && onWhat() !== 'pr') tabs = [...document.querySelectorAll<HTMLElement>('[data-slot="sidebar"] a[href^="#/r/"]')];
    if (tabs.length < 2) {
      say(onWhat() === 'pr' ? 'No tabs here' : tabs.length ? 'Only one repository is watched' : 'No repository is watched', true);
      return;
    }
    const on = Math.max(0, tabs.findIndex((t) => t.matches('[data-state="active"], [aria-selected="true"], [aria-current], [data-active="true"]')));
    const to = tabs[nth ? Math.min(nth, tabs.length) - 1 : (((on + dir) % tabs.length) + tabs.length) % tabs.length];
    to.click();
    to.focus?.();
  },
  search: () => {
    const p = pane();
    const box = p.box.querySelector<HTMLInputElement>('[data-search]') || document.querySelector<HTMLInputElement>('[data-pane="main"] [data-search], [data-search]');
    if (box) {
      box.focus();
      box.select?.();
    } else paletteOpen.set(true);
  },
  again: () => say('No previous search', true),
  pageTo: (rel) => {
    const a = document.querySelector<HTMLElement>(`[data-pane="main"] a[rel="${rel}"], main a[rel="${rel}"]`);
    if (a) a.click();
    else say(rel === 'next' ? 'This is the last page' : 'This is the first page', true);
  },
  up: () => {
    const m = /^#\/pr\/([^/]+)\/([^/?]+)/.exec(location.hash);
    if (m) location.hash = `#/r/${m[1]}/${m[2]}`;
  },
  quit: () => act('up'),
  item: (n) => act('goTo', n, false),
  write: () => say('Nothing to write here', true),
  filter: () => say(':filter works on the files of a diff', true),
  select: () => say('Nothing to select here', true),
  edit: () => location.reload(),
};

// ---------- the command line ----------

// command runs what the command line got: :w marks reviewed, or saves the
// filters of the list; :q goes up and :wq does both; :e opens a pull request
// or a repository, or syncs the one shown; :filter turns saved file filters
// on, or every one off; :12 goes to item 12; :set
// changes the options and :colo the diff theme; :h shows the keys.
export async function command(text: string) {
  const t = text.trim();
  if (!t) return;
  if (/^\d+$/.test(t)) {
    act('item', Number(t));
    return;
  }
  const [, name, bang, arg = ''] = /^(\w+)(!?)\s*(.*)$/.exec(t) || [];
  switch (name) {
    case 'w': {
      const w = pageActions().write || defaults.write!;
      await w(arg, Boolean(bang));
      return;
    }
    case 'wq':
    case 'x': {
      const w = pageActions().write;
      if (!w) {
        defaults.write!(arg, Boolean(bang));
        return;
      }
      const ok = await w(arg, Boolean(bang));
      if (ok !== (false as unknown)) act('up');
      return;
    }
    case 'q':
      act('quit');
      return;
    case 'e':
      if (arg) {
        const hash = targetHash(arg);
        if (hash) location.hash = hash;
        else say(`Not a pull request or a repository: ${arg}`, true);
      } else {
        act('edit', '', Boolean(bang));
      }
      return;
    case 'filter':
      act('filter', arg);
      return;
    case 'set':
    case 'se':
      setOptions(arg);
      return;
    case 'colo':
    case 'colorscheme':
      setOptions(arg ? `difftheme=${arg}` : 'difftheme');
      return;
    case 'h':
    case 'help':
      helpOpen.set(true);
      return;
    default:
      say(`Not a command: ${t}`, true);
  }
}

// OPTIONS are what :set changes: on and off ones, and ones that take a value
// from a list. iwhite is vim's own name for hiding whitespace; comments is
// on while the comment changes show. A page that wants more than the
// preference changed handles it in its set action.
type Option = { list?: readonly (readonly [string, string])[]; num?: true; get: () => string | boolean; set: (v: string | boolean) => void };
const THREAD_MODES = [['open', 'Open'], ['all', 'All'], ['none', 'None']] as const;
const OPTIONS: Record<string, Option> = {
  split: { get: () => prefs.get().split, set: (on) => setPref('split', Boolean(on)) },
  ws: { get: () => prefs.get().ws, set: (on) => setPref('ws', Boolean(on)) },
  comments: { get: () => !prefs.get().hideComments, set: (on) => setPref('hideComments', !on) },
  pinfn: { get: () => prefs.get().pinFn, set: (on) => setPref('pinFn', Boolean(on)) },
  threads: { list: THREAD_MODES, get: () => prefs.get().threads, set: (v) => setPref('threads', v as 'open') },
  bots: { get: () => !prefs.get().botsHidden, set: (on) => setPref('botsHidden', !on) },
  groupowners: { get: () => !prefs.get().ownersInPlace, set: (on) => setPref('ownersInPlace', !on) },
  groupgen: { get: () => !prefs.get().genInPlace, set: (on) => setPref('genInPlace', !on) },
  autonext: { get: () => prefs.get().autonext, set: (on) => setPref('autonext', Boolean(on)) },
  idle: { num: true, get: () => String(prefs.get().idleDays), set: (v) => setPref('idleDays', Number(v)) },
  engine: {
    list: ENGINES,
    get: () => prefs.get().engine,
    set: (v) => (enginesStore.get()[v as string] ? setPref('engine', v as 'builtin') : say(`${ENGINE_COMMANDS[v as string]} is not installed`, true)),
  },
  algo: { list: ALGORITHMS, get: () => prefs.get().algo, set: (v) => setPref('algo', v as 'myers') },
  theme: { list: THEMES, get: () => prefs.get().theme, set: (v) => setPref('theme', v as 'dark') },
  difftheme: { list: DIFF_THEMES, get: () => prefs.get().diffTheme, set: (v) => setPref('diffTheme', v as string) },
};
const OPTION_NAMES: Record<string, string> = { iwhite: 'ws' };

const setOption = (name: string, value: string | boolean) => {
  if (name !== 'theme' && name !== 'difftheme' && pageActions().set?.(name, value)) return;
  OPTIONS[name].set(value);
};

// setOptions runs :set: name turns an option on, noname off, name! the other
// way, name=value sets one that takes a value, and name? or a bare one that
// takes a value tells it.
export function setOptions(arg: string) {
  const show = (name: string) => (OPTIONS[name].list || OPTIONS[name].num ? `${name}=${OPTIONS[name].get()}` : `${OPTIONS[name].get() ? '' : 'no'}${name}`);
  if (!arg) {
    say(Object.keys(OPTIONS).map(show).join('  '));
    return;
  }
  for (const word of arg.split(/\s+/)) {
    const [, no, key, op, value] = /^(no)?([a-z]+)(!|\?|=(.*))?$/.exec(word) || [];
    const name = OPTION_NAMES[key] || key;
    const o = OPTIONS[name];
    if (!o || (no && (o.list || o.num))) {
      say(`Unknown option: ${word}`, true);
      return;
    }
    if (op === '?' || ((o.list || o.num) && !op)) {
      say(show(name));
    } else if (o.num) {
      if (!/^\d{1,4}$/.test(value ?? '')) {
        say(`Invalid argument: ${word}; a number of days, 0 for never`, true);
        return;
      }
      setOption(name, String(Number(value)));
    } else if (o.list) {
      if (!o.list.some(([v]) => v === value)) {
        say(`Invalid argument: ${word}; one of ${o.list.map(([v]) => v).join(', ')}`, true);
        return;
      }
      setOption(name, value);
    } else if (op && op !== '!') {
      say(`Invalid argument: ${word}`, true);
      return;
    } else {
      setOption(name, op === '!' ? !o.get() : !no);
    }
  }
}

// HINTS are the keys the idle command line shows on each kind of page: the
// few a review goes by, and ? for the rest.
export const HINTS: Record<string, [string, string][]> = {
  home: [['C-k', 'open a repository or pull request'], ['?', 'all keys']],
  list: [['j k', 'move'], ['Enter', 'open'], ['za', 'fold section'], ['/', 'filter'], [']] [[', 'pages'], ['h', 'views'], ['?', 'all keys']],
  pr: [['J K', 'pushes'], ['c', 'compare'], [']c [c', 'hunks'], [']u [u', 'not viewed'], ['v', 'viewed'], ['gc', 'conversations'], [':w', 'mark reviewed'], ['?', 'all keys']],
  room: [['j k', 'threads'], ['/', 'filter'], ['h l', 'list, thread'], ['gc', 'back to the code'], ['?', 'all keys']],
  commits: [['j k', 'commits'], ['Enter', 'open'], ['J K', 'pushes'], ['c', 'compare'], [']c [c', 'hunks'], ['h', 'revisions'], [':w', 'mark reviewed'],
    ['?', 'all keys']],
  commit: [['J K', 'commits'], ['-', 'revisions'], [']c [c', 'hunks'], [']u [u', 'not viewed'], ['v', 'viewed'], ['?', 'all keys']],
  bycommit: [['J K', 'commits'], ['V', 'commit viewed, next'], ['-', 'back to the range'], [']c [c', 'hunks'], [']u [u', 'not viewed'], ['v', 'file viewed'],
    [':w', 'mark reviewed'], ['?', 'all keys']],
  stack: [['gs', 'this pull request'], [']c [c', 'hunks'], [']u [u', 'not viewed'], ['v', 'viewed'], [':w', 'mark stack reviewed'], ['?', 'all keys']],
  compose: [['C-Enter', 'save draft'], ['Esc', 'back to the diff, text kept']],
  why: [['Esc', 'back to the diff']],
};

export const hintMode = () => {
  const page = pageActions().hintMode?.();
  // A pull request still loading says home; its keys are the page's.
  if (page && HINTS[page] && !(page === 'home' && onWhat() === 'pr')) return page;
  return onWhat();
};
