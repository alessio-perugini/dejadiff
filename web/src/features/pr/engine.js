// @ts-nocheck
/* The pull request page and its diff, ported from the old app.js.

   The page is drawn as the old one was, imperatively, around a page object
   (current) whose render* functions draw its parts again in place: the diff
   builds its files and their lines lazily, near the screen, which keeps a
   diff of 2,000 files under half a second. PRPage.tsx mounts it in its
   container (mountPR) and routes to it (openPR). The markup takes the
   classes of pr.css and styles/diff.css, which map the old tokens to the
   theme. */

import syntax from '@/lib/syntax.js';
import { prefs as prefStore, setPref } from '@/lib/prefs';
import { hidesComments } from '@/lib/comments';
import { local } from '@/lib/store';
import { enginesStore, emojiStore } from '@/lib/server-info';
import { viewerOf, logins } from '@/lib/viewer';
import { targetHash } from '@/lib/router';
import { effectiveDiffTheme } from '@/lib/theme';
import { DELTA_SYNTAX_OF, THEMES as PAGE_THEMES, DIFF_THEMES as DIFF_THEME_LIST } from './theme-bridge';
import { lastRepoPage as lastRepoStore } from '@/features/home/last';
import { pollUpdates } from '@/features/shell/updates';
import { addPaletteItems } from '@/features/shell/palette';
import { snooze, snoozes, wakes } from '@/lib/snooze';
import { setPageTitle as setShellTitle, crumbsStore } from '@/features/shell/slots';
import { say as saySlot, ask as askSlot, markError } from '@/features/keys/registry';
import { avatarHTML } from '@/components/avatar';
import { hueOf } from '@/lib/hue';
import { absolute, dropElement, keepAttribute } from '@/lib/safehtml';
import { hasSuggestion, hunkLines, insertSuggestion, lineDiff, splitSuggestions } from '@/lib/suggestion';
import { textDiff } from '@/lib/textdiff';
import { followed, linesWhere, revisionOf, spotNote } from '@/lib/threadspot';
import { domCrumb } from './crumb-host';
import { CODEOWNERS_PLACES, ownership as ownershipOf } from '@/lib/owners';
import { keepSection, queueOf } from '@/features/repo/queue';
import { cloneDialog, copyCheckout, EDITOR_NOTE, EDITORS, editorLink, launch, loadClone } from '@/lib/editor';
import { askLanding, loadMergeState } from '@/lib/landing';
import { MERGE_WORDS, mergeOffer, rerunOffer } from '@/lib/merge';
import {
  RD_HOW,
  diffView,
  ICON,
  fileFilterItems,
  fileFilterKey,
  fileFiltersCame,
  fileFiltersOf,
  fileKey,
  filterCommand,
  glyph,
  loadFileFilters,
  nonl,
  pathLabel,
  rangeDiffCounts,
  rangeDiffEntries,
  rangeDiffView,
  searchText,
  setMine,
  showHit,
  sizes,
  readSizes,
} from '@/features/diff/diff.js';

// app is the page's container, which mountPR sets; current the pull request
// page shown, or null.
let app = document.createElement('div');
let current = null;
let loadSeq = 0;
const view = null; // the list page's, which lives elsewhere now
export const isMounted = () => app.isConnected;

// The command line belongs to the keys module: say, ask and markError
// reach it. screenBottom measures it at the foot of the window.
const say = (text, error = false) => saySlot(text, error);
const ask = (mark, how) => askSlot(mark, how);
const cmdline = {
  get offsetHeight() {
    return document.querySelector('[data-cmdline]')?.offsetHeight || 0;
  },
  classList: { toggle: (cls, on) => cls === 'error' && markError(Boolean(on)), contains: () => true },
};
const showHints = () => {};
const resetKeys = () => {};
// lastSearch is the last search, of a file by its path or of the text of
// the diff (text), for n and N; textSearch the hits of the last search of the
// text, of the diff and the filter they were found in.
let lastSearch = { q: '', text: false };
let textSearch = null;
let textSeq = 0;

const labelName = (name) => name.replace(/\s*:([\w+-]+):/g, (_, code) => (emojiStore.get()[code] ? ` ${emojiStore.get()[code]}` : '')).trim() || name;
const labelText = (name) => el('span', { class: 'label-name', 'data-name': name }, labelName(name));
const labelColor = (label) => `--label: #${/^[0-9a-f]{6}$/i.test(label.color) ? label.color : '8c959f'}`;
const setPageTitle = (text) => setShellTitle(text);

// ---------- helpers ----------



// narrowNav matches the windows where the left column of a pull request
// stands above the diff, folded, rather than beside it.
const narrowNav = matchMedia('(max-width: 900px)');

// The left column of a pull request is as wide as the reader drags it,
// between SIDE_MIN and SIDE_MAX, kept across visits; with none kept it is
// --side-w's width (style.css). The width goes on the root, so the
// composer, which keeps clear of the column, follows it.
const SIDE_MIN = 240;
const SIDE_MAX = 640;
const SIDE_KEY = 'dejadiff:side-w';
function setSideWidth(w, keep) {
  const root = document.documentElement.style;
  if (w == null) root.removeProperty('--side-w');
  else root.setProperty('--side-w', `${Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)))}px`);
  if (keep) local.set(SIDE_KEY, w == null ? null : parseInt(root.getPropertyValue('--side-w'), 10));
}
setSideWidth(local.get(SIDE_KEY, null), false);

// sideResizer is the edge of the left column, which a drag widens or
// narrows; the arrows do it from the keys, a double click puts back the
// width it starts with.
function sideResizer(side) {
  const now = () => Math.round(side.getBoundingClientRect().width);
  const handle = el('div', {
    class: 'side-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the left column',
    'aria-valuemin': String(SIDE_MIN), 'aria-valuemax': String(SIDE_MAX), title: 'Drag to resize the column, double-click to reset',
    ondblclick: () => setSideWidth(null, true),
    onkeydown: (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      setSideWidth(now() + (e.key === 'ArrowRight' ? 24 : -24), true);
      handle.setAttribute('aria-valuenow', String(now()));
    },
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const left = side.getBoundingClientRect().left;
      document.documentElement.classList.add('side-resizing');
      const move = (m) => setSideWidth(m.clientX - left, false);
      const up = () => {
        handle.removeEventListener('pointermove', move);
        document.documentElement.classList.remove('side-resizing');
        setSideWidth(now(), true);
        handle.setAttribute('aria-valuenow', String(now()));
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
      handle.addEventListener('pointercancel', up, { once: true });
    },
  });
  return handle;
}

// prefs reads and writes the reader's choices in lib/prefs.ts, under the
// names the old page used: bots is the opposite of botsHidden there.
const prefs = new Proxy({}, {
  get(_, name) {
    const p = prefStore.get();
    if (name === 'bots') return !p.botsHidden;
    return p[name];
  },
  set(_, name, value) {
    if (name === 'bots') setPref('botsHidden', !value);
    else if (name in prefStore.get()) setPref(name, value);
    return true;
  },
});

// THREAD_MODES are which review threads the files show (prefs.threads).
const THREAD_MODES = [['open', 'Open'], ['all', 'All'], ['none', 'None']];

// ENGINES are the diff engines; the external ones render each file on the
// server. engines says which ones are installed.
const ENGINES = [['builtin', 'Built-in'], ['difftastic', 'difftastic'], ['delta', 'delta']];
const ENGINE_COMMANDS = { difftastic: 'difft', delta: 'delta' };
// engines says which are installed, as lib/server-info.ts learnt.
const enginesProxy = new Proxy({}, { get: (_, k) => enginesStore.get()[k] });
const engines = enginesProxy;

// ALGORITHMS are how git pairs the lines of a file (prefs.algo), for the
// built-in view and delta; difftastic pairs them itself.
const ALGORITHMS = [['myers', 'Myers'], ['histogram', 'Histogram']];

// diffParams are the options of a diff the server makes, as a query: the
// file list's counts and moves change with them, not only the patches.
function diffParams() {
  const params = new URLSearchParams();
  if (prefs.ws) params.set('ws', '1');
  if (hidesComments(prefStore.get())) params.set('nocom', '1');
  if (prefs.algo !== 'myers') params.set('algo', prefs.algo);
  return params;
}

// THEMES are the looks of the page and DIFF_THEMES those of the diff, where
// "auto" takes the page's; style.css has their colours and index.html puts
// them on. On a dark one the external engines colour for a dark background.
const THEMES = PAGE_THEMES.map(([k, v]) => [k, v]);
const DIFF_THEMES = DIFF_THEME_LIST.map(([k, v]) => [k, v]);
const DARK_THEMES = new Set(['dark', 'dark-dimmed', 'dark-hc', 'solarized-dark', 'dracula']);
// DELTA_SYNTAX is the syntax theme delta colours code with in each diff theme.
// The Coldark ones keep the most code readable; ansi has delta use the
// terminal's colours, which the theme sets for contrast (--ansi-*).
const DELTA_SYNTAX = DELTA_SYNTAX_OF;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
const short = (sha) => (sha || '').slice(0, 7);
// num writes a count with a thousands separator, the same in every browser.
const num = (n) => n.toLocaleString('en-US');
const plural = (n, word, many = `${word}s`) => `${num(n)} ${n === 1 ? word : many}`;
// escaped tells an Escape meant for the page from one that cancels an input
// method's composition, which Safari and Chrome on macOS also report as Escape.
const escaped = (e) => e.key === 'Escape' && !e.isComposing && e.keyCode !== 229;

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === '') continue;
    node.append(c instanceof Node ? c : String(c));
  }
  return node;
}

function ago(iso) {
  const t = Date.parse(iso);
  if (!(t > 0)) return '';
  const s = (Date.now() - t) / 1000;
  const units = [[31536000, 'year'], [2592000, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [secs, unit] of units) {
    if (s >= secs * 0.95) return `${plural(Math.round(s / secs), unit)} ago`;
  }
  return 'just now';
}

function when(iso) {
  const t = Date.parse(iso);
  return t > 0 ? new Date(t).toLocaleString() : '';
}

async function api(path, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (method !== 'GET') init.headers['Content-Type'] = 'application/json';
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch('/api' + path, init);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const prPath = (pr) => `/prs/${pr.owner}/${pr.repo}/${pr.number}`;

function prHash(pr, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null) qs.set(k, v);
  const s = qs.toString();
  return `#/pr/${pr.owner}/${pr.repo}/${pr.number}${s ? '?' + s : ''}`;
}

const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] || '');
const available = (pr) => (pr.revisions || []).filter((r) => !r.missing);
const headOf = (pr) => (pr.revisions || []).at(-1)?.sha;
const revByN = (pr, n) => (pr.revisions || []).find((r) => r.n === Number(n));
const stateOf = (pr) => (pr.state === 'OPEN' && pr.draft ? 'draft' : (pr.state || 'unknown').toLowerCase());
const errorBox = (msg) => el('div', { class: 'error-box' }, msg);

function stickyOffset() {
  const css = getComputedStyle(document.documentElement);
  return parseFloat(css.getPropertyValue('--topbar-h')) + parseFloat(css.getPropertyValue('--bar-stick'));
}

// The bar of a pull request wraps on a window too narrow for one row: what
// sticks under it, and where the keys put a file, follow its height. Once
// the page goes, the bar takes the height style.css gives it again.
const barSize = new ResizeObserver(([e]) => {
  const root = document.documentElement.style;
  if (e.target.isConnected) root.setProperty('--bar-stick', `${e.target.offsetHeight}px`);
  else root.removeProperty('--bar-stick');
});

// A jump to a file (file tree, j/k) keeps the file under the bars while the
// files around it load and change size, until the reader scrolls, clicks or
// presses a key.
let pinned = null;
const pinKeeper = new ResizeObserver(() => {
  if (pinned?.isConnected) (pinned.matches('section.file') ? scrollToFile : scrollToLine)(pinned);
});
for (const type of ['wheel', 'touchstart', 'mousedown', 'keydown']) {
  window.addEventListener(type, () => {
    pinned = null;
  }, { capture: true, passive: true });
}

function scrollToFile(section) {
  pinned = section;
  section.prepare?.();
  window.scrollTo({ top: window.scrollY + section.getBoundingClientRect().top - stickyOffset() });
}

// scrollToLine puts a row of a diff, or a thread's card, under its file's
// header, a few lines down, and keeps it there as scrollToFile keeps a file.
function scrollToLine(row) {
  pinned = row;
  const head = row.closest('section.file')?.querySelector('.file-head');
  window.scrollTo({ top: window.scrollY + row.getBoundingClientRect().top - stickyOffset() - (head?.offsetHeight || 0) - 3 * sizes.line });
}


// ---------- checks, labels and menus ----------

const CHECKS = {
  SUCCESS: ['checks passing', 'pass', 'The checks of its head pass'],
  FAILURE: ['checks failing', 'fail', 'A check of its head failed'],
  ERROR: ['checks failing', 'fail', 'A check of its head errored'],
  PENDING: ['checks pending', 'wait', 'The checks of its head are still running'],
  EXPECTED: ['checks pending', 'wait', 'A check of its head has not reported yet'],
};

// GLYPHS mark a check or a step by its result.
const GLYPHS = { pass: '✓', fail: '✗', wait: '●', skip: '–' };
const RESULT_WORDS = { fail: 'failing', wait: 'pending', pass: 'passing', skip: 'skipped' };

// ciIcon is the mark of the checks of a pull request on its row: the glyph
// of their state in its colour, named in words to a screen reader and in
// the title. With no checks it is an empty slot of the same width, so the
// titles of the rows start in line.
function ciIcon(ci) {
  const check = CHECKS[ci];
  return check ? el('span', { class: `ci checks-${check[1]}`, role: 'img', 'aria-label': check[0], title: check[2] }, GLYPHS[check[1]])
    : el('span', { class: 'ci', 'aria-hidden': 'true' });
}

// MERGE_CHIPS name what stands before a merge, by GitHub's review decision
// and mergeable: [words, why, state].
const MERGE_CHIPS = {
  APPROVED: ['Approved', 'The reviews it requires approve it', 'approved'],
  CHANGES_REQUESTED: ['Changes requested', 'A reviewer asks for changes', 'changes'],
  CONFLICTING: ['Conflicts', 'It conflicts with its base', 'conflicts'],
};

// mergeChips are the pills beside the state of an open pull request: whether
// its reviews approve it or ask for changes and whether it conflicts with its
// base. They say nothing while a review is still required, or before GitHub
// has computed the merge.
function mergeChips(pr) {
  if (pr.state !== 'OPEN') return [];
  return [pr.reviewDecision, pr.mergeable].map((k) => MERGE_CHIPS[k]).filter(Boolean)
    .map(([words, why, state]) => el('span', { class: `state verdict state-${state}`, title: why }, words));
}

// jiraChips link the Jira tickets the pull request names, by its title, head
// branch and, once read, description, each to its page in a new tab.
function jiraChips(page) {
  return (page.jira || []).map((l) => el('a', {
    class: 'jira-chip', href: l.url, target: '_blank', rel: 'noopener noreferrer', title: `Open ${l.key} in Jira`,
  }, l.key, el('span', { 'aria-hidden': 'true' }, ' ↗')));
}

// checksToggle is the mark of the checks in the header, a button that opens
// and folds the list of them under the header. It keeps one width: the
// counts, once the list is read, are in its title and the list's head.
function checksToggle(page) {
  const check = CHECKS[page.pr.ci];
  if (!check) return null;
  const list = page.checks?.list;
  return el('button', {
    type: 'button',
    class: `ci-toggle checks-${check[1]}`,
    'data-key': 'checks',
    'aria-expanded': String(Boolean(page.checksOpen)),
    'aria-label': list ? `${check[0]}: ${checksSummary(list)}` : check[0],
    title: `${list ? checksSummary(list) : check[2]}; click to ${page.checksOpen ? 'fold' : 'list'} the checks`,
    onclick: () => toggleChecks(page),
  }, el('span', { class: 'ci', 'aria-hidden': 'true' }, GLYPHS[check[1]]),
  el('span', { class: 'ci-words', 'aria-hidden': 'true' }, list ? checksSummary(list) : check[0].replace('checks ', '')),
  el('span', { class: 'chevron', 'aria-hidden': 'true' }));
}

// toggleChecks opens or folds the checks under the header, asking GitHub for
// them the first time.
function toggleChecks(page) {
  page.checksOpen = !page.checksOpen;
  if (page.checksOpen && page.checks === undefined) loadChecks(page);
  renderHeader(page);
}

// loadChecks asks GitHub for the checks of the head, and shows them, or why it
// could not.
async function loadChecks(page) {
  const seq = (page.checksSeq = (page.checksSeq || 0) + 1);
  page.checks = null;
  renderHeader(page);
  let checks;
  try {
    checks = { list: (await api(prPath(page.pr) + '/checks')).checks || [] };
  } catch (err) {
    checks = { error: err.message };
  }
  if (current !== page || page.checksSeq !== seq) return;
  page.checks = checks;
  renderHeader(page);
}

// checksPanel lists the checks of the head under the header, the failing ones
// first, each linked on GitHub, and the steps of an Actions job when asked.
function checksPanel(page) {
  const c = page.checks;
  const head = el('div', { class: 'checks-head' },
    el('span', {}, c?.list ? checksSummary(c.list) : 'Checks'),
    el('button', { type: 'button', class: 'btn small ctl', 'data-key': 'checks-refresh', title: 'Read the checks again from GitHub', onclick: () => loadChecks(page) }, '↻ Refresh'));
  let body;
  if (!c) body = el('p', { class: 'muted' }, 'Loading checks…');
  else if (c.error) body = el('div', { class: 'warn' }, `Could not read the checks from GitHub: ${c.error}`);
  else if (c.list.length === 0) body = el('p', { class: 'muted' }, 'The head has no checks.');
  else body = quietSplit(page, 'checks', c.list, (list) => el('ul', { class: 'checks-list' }, list.map((check) => checkRow(page, check))));
  return el('section', { class: 'checks', 'aria-label': 'Checks' }, head, body);
}

// quietSplit lists the checks or steps that want a look, failing or
// pending, and folds the ones that passed or were skipped under their count:
// a run of passes would bury the one that failed. With none that wants a
// look the fold starts open, and it stays as you leave it while the page
// does, as the panel is drawn again.
function quietSplit(page, key, items, list) {
  const loud = items.filter((x) => x.result === 'fail' || x.result === 'wait');
  const quiet = items.filter((x) => !loud.includes(x));
  page.quietOpen ||= new Map();
  return [loud.length > 0 && list(loud), quiet.length > 0 && el('details', {
    class: 'checks-quiet',
    open: page.quietOpen.get(key) ?? !loud.length,
    ontoggle: (e) => page.quietOpen.set(key, e.target.open),
  }, el('summary', {}, checksSummary(quiet)), list(quiet))];
}

// VERDICTS names the verdict of a reviewer's latest review: in words, by
// its glyph, and by the result whose colour it takes.
const VERDICTS = {
  APPROVED: ['approved', '✓', 'pass'],
  CHANGES_REQUESTED: ['requested changes', '✗', 'fail'],
  COMMENTED: ['commented', '○', 'skip'],
  DISMISSED: ['review dismissed', '–', 'skip'],
};

// loadReviewers asks GitHub who reviewed the pull request and who it waits
// for, and shows them in the header. A failed read keeps the ones shown.
// safeHTML is HTML GitHub rendered from Markdown, as a fragment to insert:
// GitHub sanitized it, and it is sanitized again here all the same, by the
// rules of lib/safehtml. Scripts, frames, forms, styles, SVG, MathML, HTML
// comments and handlers go; a link or a source stays only as http, https or
// mailto, read as the browser would, relative ones taken from github.com, as
// they are written out, or first made absolute by resolve(url, 'link' or
// 'source'), as a Markdown file's are from its place in the repository.
// Links open in a new tab; one to a place in the text itself, as a
// footnote, scrolls to it (see the listener below). A template parses it
// inert: nothing in it runs or loads before it is inserted.
function safeHTML(html, resolve = (url) => url) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  const notes = document.createTreeWalker(t.content, NodeFilter.SHOW_COMMENT);
  const drop = [];
  while (notes.nextNode()) drop.push(notes.currentNode);
  drop.push(...[...t.content.querySelectorAll('*')].filter((n) => dropElement(n.localName, n.getAttribute('type'))));
  drop.forEach((n) => n.remove());
  for (const n of t.content.querySelectorAll('*')) {
    for (const a of [...n.attributes]) {
      if (!keepAttribute(a.name, a.value)) n.removeAttribute(a.name);
    }
    for (const a of ['src', 'poster']) if (n.hasAttribute(a)) n.setAttribute(a, absolute(resolve(n.getAttribute(a), 'source')));
    if (n.tagName === 'A' && n.getAttribute('href') && !n.getAttribute('href').startsWith('#')) {
      n.href = absolute(resolve(n.getAttribute('href'), 'link'));
      n.target = '_blank';
      n.rel = 'noopener noreferrer';
    }
    if (n.tagName === 'IMG') n.loading = 'lazy';
    if (n.tagName === 'INPUT') n.disabled = true; // a task list's box, which only GitHub ticks
  }
  return t.content;
}

// A link to a place in GitHub's text, as a footnote's, scrolls to it in the
// same text, and leaves the address, which routes the page, alone. One
// listener hears them all, the threads drawn under a line as HTML too.
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element && e.target.closest('.md a[href^="#"]');
  if (!a) return;
  e.preventDefault();
  const raw = a.getAttribute('href').slice(1);
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch { /* kept as written */ }
  a.closest('.md').querySelector(`[id="${CSS.escape(id)}"], [name="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
});

// loadConversation asks GitHub for the description of the pull request and
// the comments and reviews under it, for the description's card and the
// Discussion of Conversations. A failed read keeps what was shown, with the error.
async function loadConversation(page) {
  const seq = (page.convSeq = (page.convSeq || 0) + 1);
  let conv;
  try {
    conv = await api(prPath(page.pr) + '/conversation');
  } catch (err) {
    conv = { ...(page.conversation || {}), error: err.message };
  }
  if (current !== page || page.convSeq !== seq) return;
  // What did not change is not drawn again: what the reader unfolded or
  // asked to see whole stays so.
  const same = JSON.stringify(conv) === JSON.stringify(page.conversation);
  // The Markdown tells an edit: the HTML's image links change on each read.
  // The mark of Viewed is drawn there too, with what changed since.
  const sameBody = conv.body === page.conversation?.body && conv.createdAt === page.conversation?.createdAt
    && Boolean(conv.error) === Boolean(page.conversation?.error) && conv.viewed === page.conversation?.viewed
    && JSON.stringify(conv.before) === JSON.stringify(page.conversation?.before);
  page.conversation = conv;
  // The description may name more Jira tickets than the title and branch.
  if (conv.jira && JSON.stringify(conv.jira) !== JSON.stringify(page.jira)) {
    page.jira = conv.jira;
    renderHeader(page);
  }
  if (!sameBody) renderDescription(page);
  if (!same) renderRoom(page);
}

async function loadReviewers(page) {
  const seq = (page.reviewersSeq = (page.reviewersSeq || 0) + 1);
  let reviewers;
  try {
    const got = await api(prPath(page.pr) + '/reviewers');
    reviewers = { list: got.reviewers || [], owners: got.owners };
  } catch (err) {
    reviewers = { list: page.reviewers?.list, owners: page.reviewers?.owners, error: err.message };
  }
  if (current !== page || page.reviewersSeq !== seq) return;
  page.reviewers = reviewers;
  renderHeader(page);
  paintOwnerMarks(page);
}

// reviewersLine says under the header who reviewed the pull request, with
// the verdict of their latest review, and who GitHub still waits for. A
// review of an older revision than the head names that revision.
function reviewersLine(page) {
  const list = page.reviewers?.list;
  if (!list) return null;
  if (list.length === 0) return el('p', { class: 'reviewers' }, el('span', { class: 'muted' }, 'No reviewers yet'));
  const done = list.filter((r) => !r.requested);
  const waiting = list.filter((r) => r.requested);
  return el('p', { class: 'reviewers' },
    done.length > 0 && el('span', { class: 'reviewers-group' }, el('span', { class: 'reviewers-head' }, 'Reviewed by'), done.map((r) => reviewerChip(page, r))),
    waiting.length > 0 && el('span', { class: 'reviewers-group' }, el('span', { class: 'reviewers-head' }, 'Waiting for'), waiting.map((r) => reviewerChip(page, r))));
}

// reviewerChip is a reviewer: the glyph of their verdict, or of the wait,
// their name, and the revision they reviewed when it is not the head. It
// links to their review, and the revision to what they have not seen. On
// your own pull request, one who reviewed an older commit and is not asked
// again has Re-request beside them.
function reviewerChip(page, r) {
  const verdict = VERDICTS[r.state] || [r.state ? r.state.toLowerCase() : '', '', 'skip'];
  const older = Boolean(r.commit) && r.commit !== headOf(page.pr);
  // A commit pushed again is the latest revision of it: what came after.
  const rev = older && (page.pr.revisions || []).findLast((v) => v.sha === r.commit);
  const of = !older ? '' : rev ? ` on r${rev.n}` : ' on an older commit';
  const did = r.state ? `${verdict[0]}${of}${r.at ? ', ' + ago(r.at) : ''}` : '';
  const unknown = older && !rev ? `\nThat commit is not a revision dejadiff has: it can’t show what ${r.login} has not seen` : '';
  const title = (r.requested
    ? `${r.team ? 'Team ' : ''}${r.login}: review requested${did ? `; last ${did}` : ''}`
    : `${r.login}: ${did}`) + unknown;
  const result = r.requested ? 'wait' : verdict[2];
  const asking = page.asking?.login === r.login && !page.asking.error;
  return el('span', { class: 'reviewer-item' }, el(r.url ? 'a' : 'span', {
    class: `reviewer checks-${result}`,
    href: r.url || null,
    target: r.url ? '_blank' : null,
    rel: r.url ? 'noopener' : null,
    title,
    'aria-label': title,
  },
  // Their picture, a team's first letter, with the glyph of their verdict
  // on its corner.
  el('span', { class: 'face' }, r.team ? el('span', { class: 'avatar team hue-avatar', style: `--hue: ${hueOf(r.login)}`, 'aria-hidden': 'true' }, r.login.split('/').pop().charAt(0)) : avatar(r.login),
    el('span', { class: 'ci', 'aria-hidden': 'true' }, r.requested ? GLYPHS.wait : verdict[1])),
  r.team ? el('span', {}, r.login) : el('b', {}, r.login)),
  rev && unseenLink(page, r, rev),
  reRequestable(page, r) && el('button', {
    type: 'button',
    class: 'btn small ctl',
    'data-key': `rerequest-${r.login}`,
    disabled: Boolean(page.asking && !page.asking.error),
    title: `Ask ${r.login} for a review again: GitHub notifies them and waits for them`,
    onclick: () => reRequest(page, r.login),
  }, asking ? 'Asking…' : 'Re-request'));
}

// mine tells whether you opened the pull request, once GitHub said who you are.
const mine = (page) => Boolean(page.me?.login) && page.pr.author?.toLowerCase() === page.me.login.toLowerCase();

// reRequestable tells whether you can ask a reviewer for a review again: on
// your own pull request, one who reviewed an older commit and is not asked
// again.
const reRequestable = (page, r) => Boolean(r.commit) && r.commit !== headOf(page.pr) && !r.requested && mine(page);

// unseenLink is the revision a reviewer reviewed, older than the head, as a
// link to what they have not seen: the compare from it to the latest
// revision, its size in the title when the page knows it already.
function unseenLink(page, r, rev) {
  const latest = available(page.pr).at(-1);
  if (rev.missing || !latest || latest.n <= rev.n) {
    return el('span', { class: 'reviewer-rev', title: `r${rev.n} is no longer on GitHub: dejadiff can’t show what ${r.login} has not seen` }, `r${rev.n}`);
  }
  const size = knownSize(page, rev, latest);
  const title = `What ${r.login} has not seen: r${rev.n} → r${latest.n}${size ? ` · ${size}` : ''}`;
  return el('a', { class: 'reviewer-rev', href: prHash(page.pr, { from: rev.n, to: latest.n }), title, 'aria-label': title }, `r${rev.n}`);
}

// knownSize is how big the compare from one revision to another is, when the
// page has it without asking: the diff of it it keeps, the estimate since
// your review, or the size of a push it compares. Otherwise nothing.
function knownSize(page, from, to) {
  const params = diffParams();
  const query = params.toString();
  params.set('from', from.n);
  params.set('to', to.n);
  const d = page.cache?.get(`${prPath(page.pr)}/diff?${params}`);
  if (d && !d.then) return [plural(d.files?.length || 0, 'file'), effortBrief(d.effort)].filter(Boolean).join(' · ');
  const since = page.pr.sinceReview;
  if (since?.from === from.sha && since.to === to.sha && since.level) return effortBrief(since);
  const pushes = page.cache?.get(`${prPath(page.pr)}/pushes${query ? `?${query}` : ''}`);
  const push = Array.isArray(pushes) && pushes.find((p) => p.n === to.n && p.from === from.n && !p.missing && !p.error);
  return push ? pushSize(push) : '';
}

// reRequest asks GitHub for a reviewer's review again, and shows them waited
// for, or why GitHub would not.
async function reRequest(page, login) {
  page.asking = { login };
  renderHeader(page);
  let got;
  let error;
  try {
    got = await api(prPath(page.pr) + '/reviewers', { method: 'POST', body: { login } });
  } catch (err) {
    error = err.message;
  }
  if (current !== page) return;
  page.asking = error ? { login, error } : null;
  if (got) {
    page.reviewersSeq = (page.reviewersSeq || 0) + 1; // a read on its way is older
    page.reviewers = { list: got.reviewers || [], owners: got.owners };
  }
  renderHeader(page);
  paintOwnerMarks(page);
}

// checksSummary counts the checks by result: 2 failing · 9 passing.
function checksSummary(list) {
  return Object.entries(RESULT_WORDS)
    .map(([result, word]) => [list.filter((c) => c.result === result).length, word])
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(' · ');
}

// PLAIN_DETAILS are what a check or step came to when its glyph says it
// already: only the others, as cancelled or timed out, are written out.
const PLAIN_DETAILS = new Set(['success', 'failure', 'skipped']);
const checkDetail = (x) => !PLAIN_DETAILS.has(x.detail) && el('span', { class: 'check-detail muted' }, x.detail);

// checkRow is one check: its result, its name, linked on GitHub, and what it
// came to when the glyph does not say it. An Actions job that did not pass
// has a button that folds its steps under it, and one that failed a button
// that folds the end of its log.
function checkRow(page, check) {
  const open = Boolean(page.stepsOpen?.has(check.id));
  return el('li', { class: `check checks-${check.result}` },
    el('span', { class: 'check-glyph', role: 'img', 'aria-label': RESULT_WORDS[check.result], title: RESULT_WORDS[check.result] }, GLYPHS[check.result]),
    el('span', { class: 'check-name' }, check.url ? el('a', { href: check.url, target: '_blank', rel: 'noopener' }, check.name) : check.name),
    checkDetail(check),
    check.id && (open || check.result === 'fail' || check.result === 'wait') ? el('button', {
      type: 'button',
      class: 'btn small ctl',
      'data-key': `steps-${check.id}`,
      'aria-expanded': String(open),
      onclick: () => toggleSteps(page, check.id),
    }, open ? 'Hide steps' : 'Steps') : null,
    check.id && check.result === 'fail' && logButton(page, check),
    rerunButtons(page, check),
    page.logOpen?.has(logKey(check)) && logBox(page, check),
    open && stepsList(page, check));
}

// headRev is the latest revision of a pull request, as the actions that
// land it name it: its sha and r3.
const headRev = (pr) => {
  const r = (pr.revisions || []).at(-1);
  return r ? { head: r.sha, rev: `r${r.n}` } : null;
};

// rerunButtons are Re-run on a failed Actions job, and Re-run failed jobs,
// which re-runs every failed job of its workflow run, when more than one
// job failed. Each asks first; once GitHub queued the jobs the checks are
// read again and the pull request synced, which shows them pending.
function rerunButtons(page, check) {
  const offer = rerunOffer(page.checks?.list || []);
  const at = headRev(page.pr);
  if (!offer.jobs.has(check.id) || !at) return null;
  const ask = (kind) => askLanding({
    kind, pr: page.pr, ...at, job: check.id, name: check.name,
    done: () => {
      if (current !== page) return;
      loadChecks(page);
      syncNow(page, false);
    },
  });
  return [el('button', {
    type: 'button', class: 'btn small ctl', 'data-key': `rerun-${check.id}`, title: 'Run this job again on GitHub Actions', onclick: () => ask('rerun'),
  }, 'Re-run'),
  offer.failed && el('button', {
    type: 'button', class: 'btn small ctl', 'data-key': `rerun-failed-${check.id}`,
    title: 'Run every failed job of the workflow run of this job again on GitHub Actions', onclick: () => ask('rerun-failed'),
  }, 'Re-run failed jobs')];
}

// loadMerge asks GitHub what it lets the user do to land an open pull
// request now, for the ⋯ menu to offer Merge, Enable auto-merge and Update
// branch. A failed read offers none of them.
async function loadMerge(page) {
  if (page.pr.state !== 'OPEN') {
    page.merge = null;
    return;
  }
  const seq = (page.mergeSeq = (page.mergeSeq || 0) + 1);
  let state = null;
  try {
    state = await loadMergeState(page.pr);
  } catch {
    // The menu offers no landing; the dialog would say why anyway.
  }
  if (current !== page || page.mergeSeq !== seq) return;
  page.merge = state;
  renderHeader(page);
}

// landings are the actions that land an open pull request, by what GitHub
// lets the user do now: Merge… when it can be merged, Enable auto-merge…
// when it waits on reviews or checks, Update branch… when the base has moved
// on. The ⋯ menu and the command palette offer the same. Each run asks
// first, in the action dialog; the pull request syncs once GitHub took the
// write.
function landings(page) {
  const s = page.merge;
  const at = headRev(page.pr);
  if (!s || !at || page.pr.state !== 'OPEN') return [];
  const offer = mergeOffer(s);
  const done = (state) => {
    if (current !== page) return;
    page.merge = state;
    syncNow(page, false);
  };
  const landing = (key, kind, text, title) => ({ key, text, title, run: () => askLanding({ kind, pr: page.pr, ...at, done }) });
  return [
    offer.action === 'merge' && landing('merge', 'merge', 'Merge…', `Merge ${at.rev} into ${s.base} on GitHub${offer.note ? `. ${offer.note}` : ''}`),
    offer.action === 'auto' && landing('merge', 'merge', 'Enable auto-merge…', `GitHub merges ${at.rev} once it may. ${offer.note}`),
    s.canUpdate && landing('update-branch', 'update', 'Update branch…', `Bring the branch up to date with ${s.base}, by a merge or a rebase`),
  ].filter(Boolean);
}

// landingItems are the ⋯ menu's landings, after a note while auto-merge is
// on.
function landingItems(page, close) {
  const s = page.merge;
  return [
    s?.autoMerge && page.pr.state === 'OPEN' && el('p', { class: 'menu-note' }, `Auto-merge on: ${MERGE_WORDS[s.autoMerge][0].toLowerCase()}`),
    ...landings(page).map((l) => el('button', {
      class: 'menu-item', type: 'button', 'data-key': l.key, title: l.title,
      onclick: () => {
        close();
        l.run();
      },
    }, l.text)),
  ].filter(Boolean);
}

// stepsList is the steps of a job, or the note while they load or fail to.
// The ones that passed or were skipped fold away as the checks do; one that
// failed has a button that folds the end of its log.
function stepsList(page, check) {
  const { id } = check;
  const s = page.steps?.[id];
  if (!s) return el('p', { class: 'muted steps-note' }, 'Loading steps…');
  if (s.error) return el('p', { class: 'warn steps-note' }, `Could not read the steps: ${s.error}`);
  if (s.list.length === 0) return el('p', { class: 'muted steps-note' }, 'The job has no steps.');
  return el('div', { class: 'steps' }, quietSplit(page, `steps-${id}`, s.list, (list) => el('ol', {}, list.map((st) => el('li', { class: `step checks-${st.result}` },
    el('span', { class: 'check-glyph', role: 'img', 'aria-label': RESULT_WORDS[st.result], title: RESULT_WORDS[st.result] }, GLYPHS[st.result]),
    el('span', { class: 'check-name' }, st.name),
    checkDetail(st),
    st.result === 'fail' && logButton(page, check, st),
    page.logOpen?.has(logKey(check, st)) && logBox(page, check, st))))));
}

// logKey names the log of a job, or of one of its steps.
const logKey = (check, step) => (step ? `${check.id}:${step.number}` : String(check.id));

// logButton folds the end of the log of a job, or of one of its steps,
// under it.
function logButton(page, check, step) {
  const key = logKey(check, step);
  const open = Boolean(page.logOpen?.has(key));
  return el('button', {
    type: 'button',
    class: 'btn small ctl',
    'data-key': `log-${key}`,
    'aria-expanded': String(open),
    title: step ? 'Show the last lines of the log of this step' : 'Show the last lines of the log of the step that failed',
    onclick: () => toggleLog(page, check, step),
  }, open ? 'Hide log' : 'Log');
}

// logBox is the end of the log of a job or step, as text, with a link to the
// whole log on GitHub; or the note while it loads, or why there is none.
// The block opens scrolled to its end, where the failure is.
function logBox(page, check, step) {
  const l = page.logs?.[logKey(check, step)];
  const href = check.url && (step ? `${check.url}#step:${step.number}:1` : check.url);
  const link = href && el('a', { href, target: '_blank', rel: 'noopener' }, 'Full log on GitHub');
  let body;
  if (!l) body = el('p', { class: 'muted' }, 'Loading the log…');
  else if (l.error) body = el('p', { class: 'warn' }, `Could not read the log: ${l.error}`);
  else if (l.note) body = el('p', { class: 'muted' }, l.note);
  else if (l.lines.length === 0) body = el('p', { class: 'muted' }, 'The log is empty.');
  else {
    body = el('div', { class: 'check-log' }, el('pre', {}, l.lines.map((line) => el('span', { class: line.startsWith('Error: ') ? 'log-error' : null }, line, '\n'))));
  }
  const what = l?.lines?.length ? `Last ${l.lines.length} lines of ${l.step ? `“${l.step}”` : 'the job'}` : '';
  return el('div', { class: 'check-log-box' }, el('div', { class: 'check-log-head muted' }, el('span', {}, what), link), body);
}

// toggleLog folds the end of the log of a job or step, asking GitHub for it
// the first time.
function toggleLog(page, check, step) {
  const key = logKey(check, step);
  page.logOpen ||= new Set();
  page.logs ||= {};
  if (page.logOpen.delete(key)) return renderHeader(page);
  page.logOpen.add(key);
  if (page.logs[key] === undefined) loadLog(page, check, step);
  renderHeader(page);
}

// loadLog asks GitHub for the end of the log of a job, cut to the step, and
// shows it, or why it could not.
async function loadLog(page, check, step) {
  const key = logKey(check, step);
  page.logs[key] = null;
  renderHeader(page);
  let got;
  try {
    const query = step ? `?step=${encodeURIComponent(step.name)}` : '';
    const res = await api(`${prPath(page.pr)}/checks/${check.id}/log${query}`);
    got = { lines: res.lines || [], step: res.step || '', note: res.note || '' };
  } catch (err) {
    got = { error: err.message };
  }
  if (current !== page) return;
  page.logs[key] = got;
  renderHeader(page);
}

// toggleSteps folds the steps of an Actions job, asking GitHub for them the
// first time.
function toggleSteps(page, id) {
  page.stepsOpen ||= new Set();
  page.steps ||= {};
  if (page.stepsOpen.delete(id)) return renderHeader(page);
  page.stepsOpen.add(id);
  if (page.steps[id] === undefined) loadSteps(page, id);
  renderHeader(page);
}

// loadSteps asks GitHub for the steps of an Actions job, and shows them, or why
// it could not.
async function loadSteps(page, id) {
  page.steps[id] = null;
  renderHeader(page);
  let steps;
  try {
    steps = { list: (await api(`${prPath(page.pr)}/checks/${id}/steps`)).steps || [] };
  } catch (err) {
    steps = { error: err.message };
  }
  if (current !== page) return;
  page.steps[id] = steps;
  renderHeader(page);
}

// labelChip shows a label tinted with its GitHub colour, after prefix; the
// quiet one, on the rows, a dot of its colour and its name.
function labelChip(label, { onclick, title, remove = false, prefix, quiet = false, tabindex } = {}) {
  return el(onclick ? 'button' : 'span', {
    class: quiet ? 'label quiet' : 'label',
    type: onclick ? 'button' : null,
    title: title || label.name,
    style: labelColor(label),
    tabindex,
    onclick,
  }, quiet && el('span', { class: 'label-dot' }), prefix && el('span', { class: 'prefix' }, prefix), labelText(label.name),
  remove && el('span', { class: 'x', 'aria-hidden': 'true' }, '×'));
}

// picker picks labels or authors to filter on from a searchable list: a
// tick keeps the pull requests with one, "not" leaves them out. It lives
// across reloads of the list, like the search box, so it stays open. The
// entries picked come first as it opens, and stay where they are while it
// is open, so that one does not move under the pointer as it is picked. item
// draws an entry, notTitle says what leaving one out does, and onPick(name,
// how) keeps it ('keep'), leaves it out ('leave') or stops filtering by it ('').
function picker({ title, noun, item, notTitle, onPick }) {
  const query = el('input', { type: 'search', class: 'filter-text', placeholder: `Filter ${noun}s`, 'aria-label': `Filter ${noun}s` });
  const list = el('ul', { class: 'picker-list' });
  const summary = el('summary', { class: 'btn ctl', 'data-key': `${noun}s` });
  const picker = el('details', { class: 'picker' }, summary, el('div', { class: 'picker-panel' }, query, list));
  let items = [];
  let kept = [];
  let left = [];
  let first = new Set();
  const renderList = () => {
    const q = query.value.trim().toLowerCase();
    const shown = items.filter((i) => !q || `${i.name} ${labelName(i.name)}`.toLowerCase().includes(q))
      .sort((a, b) => first.has(b.name) - first.has(a.name));
    // A tick applies the filter, and the list redraws under the focus.
    keepFocus(list, () => list.replaceChildren(...shown.map((i) => {
      const out = left.includes(i.name);
      return el('li', {},
        el('label', {},
          el('input', {
            type: 'checkbox',
            checked: kept.includes(i.name),
            'data-key': `${noun}:${i.name}`,
            onchange: (e) => onPick(i.name, e.target.checked ? 'keep' : ''),
          }),
          item(i)),
        el('button', {
          class: `btn small ctl toggle${out ? ' on' : ''}`,
          type: 'button',
          'data-key': `${noun}!:${i.name}`,
          'aria-pressed': String(out),
          title: out ? `Stop leaving out ${labelName(i.name)}` : notTitle(i.name),
          onclick: () => onPick(i.name, out ? '' : 'leave'),
        }, 'not'));
    })));
    if (!shown.length) list.append(el('li', { class: 'muted' }, `No ${noun} matches.`));
  };
  query.addEventListener('input', renderList);
  picker.addEventListener('toggle', () => {
    if (!picker.open) return;
    first = new Set([...kept, ...left]);
    renderList();
    query.focus();
  });
  // Down or Enter goes from the filter box to the entries, j and k or the
  // arrows move among them, / goes back to the box and Escape closes.
  picker.addEventListener('keydown', (e) => {
    if (escaped(e)) {
      picker.open = false;
      summary.focus();
      return;
    }
    const ticks = [...list.querySelectorAll('input')];
    const go = (to) => {
      e.preventDefault();
      to?.focus();
    };
    if (e.target === query) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') go(ticks[0]);
      return;
    }
    const i = ticks.findIndex((t) => t.closest('li').contains(e.target));
    if (i < 0) return;
    if (e.key === 'j' || e.key === 'ArrowDown') go(ticks[i + 1]);
    else if (e.key === 'k' || e.key === 'ArrowUp') go(i > 0 ? ticks[i - 1] : query);
    else if (e.key === '/') go(query);
  });
  picker.update = (all, on, off) => {
    items = all;
    kept = on;
    left = off;
    const n = on.length + off.length;
    summary.replaceChildren(...[title, n > 0 && el('span', { class: 'count' }, n)].filter(Boolean));
    renderList();
  };
  return picker;
}

// Clicking outside an open picker closes it. The path the click took tells,
// as a click in the picker can redraw the entry it landed on.
document.addEventListener('click', (e) => {
  for (const picker of document.querySelectorAll('details.picker[open]')) if (!e.composedPath().includes(picker)) picker.open = false;
});
// So does tabbing out of it. A redraw that drops the focus goes nowhere, and
// leaves it open.
document.addEventListener('focusout', (e) => {
  const picker = e.target.closest?.('details.picker[open]');
  if (picker && e.relatedTarget && !picker.contains(e.relatedTarget)) picker.open = false;
});
// A panel opens rightwards from its button, as the toolbar reads, and
// leftwards from its right edge only where it would run past the window:
// measured as it opens, wherever the toolbar wraps. A panel that opens
// leftwards anyway, Sort's and the ⋯'s, moves right as far as it would
// start left of the 16px gutter: on a phone the head's ⋯ wraps to the
// left of the window, with no room to its left for its panel. The bar's
// menus place their own (fixedPanel), and at 720px and under a toolbar's
// panel takes the toolbar's width (style.css). A panel open as the window
// resizes, a phone turned, is placed again: not closed, as a phone's
// keyboard resizes it too while you type in a panel's search box.
function placePanel(panel) {
  panel.classList.remove('flip');
  panel.style.translate = '';
  panel.classList.toggle('flip', panel.getBoundingClientRect().right > document.documentElement.clientWidth - 16);
  const left = panel.getBoundingClientRect().left;
  if (left < 16) panel.style.translate = `${16 - left}px`;
}
const OPEN_PANEL = 'details.picker[open] > .picker-panel:not(.fixed)';
document.addEventListener('toggle', (e) => {
  if (e.target.open && e.target.matches('details.picker')) e.target.querySelectorAll(':scope > .picker-panel:not(.fixed)').forEach(placePanel);
}, true);
addEventListener('resize', () => document.querySelectorAll(OPEN_PANEL).forEach(placePanel));

// menu is a drop-down of controls with a button that opens it: a
// details.picker, so a click outside it, Tab out of it and Escape close it,
// Escape and close() with the focus back on its button. j and k, or the
// arrows, move among its controls, and Enter ticks the one with the focus.
// A menu whose controls change what it shows is built once and kept open
// while they apply, with an update method that shows the state in place.
function menu({ cls, key, title, label, summary, panel }) {
  const button = el('summary', { class: 'btn ctl', 'data-key': key, title, 'aria-label': label }, summary);
  const box = el('details', { class: `picker ${cls}` }, button, el('div', { class: 'picker-panel panel' }, panel));
  const controls = () => [...box.querySelectorAll('.picker-panel :is(input, button, a[href])')].filter((c) => !c.disabled);
  box.close = () => {
    box.open = false;
    button.focus();
  };
  // Opening it puts the focus on what is picked, or its first control.
  box.addEventListener('toggle', () => box.open && (box.querySelector('.picker-panel input:checked') || controls()[0])?.focus());
  box.addEventListener('keydown', (e) => {
    if (escaped(e)) {
      box.close();
      return;
    }
    if (e.target === button) return;
    const all = controls();
    const i = all.indexOf(e.target);
    const go = (to) => {
      e.preventDefault();
      to?.focus();
    };
    // In a text box of the menu, j and k are letters.
    const typing = e.target.matches('input[type="text"]');
    if ((e.key === 'j' && !typing) || e.key === 'ArrowDown') go(all[i + 1]);
    else if ((e.key === 'k' && !typing) || e.key === 'ArrowUp') go(all[Math.max(i - 1, 0)]);
    else if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      e.target.click();
    }
  });
  return box;
}

// menuCheck is a row of a menu: a tick box or, with a name, a radio button,
// and its text.
function menuCheck({ key, text, title, name, onchange }) {
  const input = el('input', { type: name ? 'radio' : 'checkbox', name, 'data-key': key, onchange: (e) => onchange(e.target.checked) });
  return [el('label', { class: 'menu-item', title }, input, el('span', {}, text)), input];
}

// countSummary is the text of a menu's button and, when any, how many of its
// filters are set.
const countSummary = (text, n) => [text, n > 0 && el('span', { class: 'count' }, n)].filter(Boolean);

// showRepo lists a page of the open pull requests of a repository that pass
// the filters, as an inbox: in sections by review status, what needs you
// first, or as one list by the sort. It draws at once from memory when it
// was shown before, else as the server knows it without GitHub, then as
// GitHub has it now, and last it syncs the pull requests of the page that
// changed. Changing a filter reloads the list in place. A bare address, with
// no filters nor page, opens on the repository's default saved view. The nav
// on the left counts the sections and the saved views, and lists the
// repositories.

// ---------- pull requests seen and reviewed ----------

const needsSync = (p) => !p.tracked || Boolean(p.tracked.syncError) || headOf(p.tracked) !== p.headOid
  || p.tracked.forcePushes !== p.forcePushes || !estimated(p.tracked) || takesReview(p.tracked, p.review);

// takesReview tells whether review, the commit of the user's latest review
// on GitHub that approved or requested changes, is a revision after the one
// marked reviewed, where a sync moves the mark: reviewMark on the server.
function takesReview(tracked, review) {
  const revs = tracked.revisions || [];
  const i = review ? revs.findLastIndex((r) => r.sha === review && !r.missing) : -1;
  return i > revs.findLastIndex((r) => r.sha === tracked.reviewed);
}

// seenState tells how a pull request stands since the user last opened it:
// 'updated' when its branch got pushed to since, 'seen' when it did not and
// 'unopened' when it was never opened. head and forcePushes are the branch
// as last known.
function seenState(tracked, head, forcePushes) {
  const seen = tracked?.seen;
  if (!seen) return 'unopened';
  return seen.head !== head || seen.forcePushes !== forcePushes ? 'updated' : 'seen';
}

function seenTitle(tracked, seen) {
  if (seen === 'updated') return `Pushed to since you opened it ${ago(tracked.seen.at)}`;
  if (seen === 'seen') return `You opened it ${ago(tracked.seen.at)}, nothing pushed since`;
  return 'Not opened yet';
}

const seenTag = (tracked, seen) => seen === 'updated'
  && el('span', { class: 'tag updated', title: seenTitle(tracked, seen) }, 'updated');


const opensTo = (sum, tracked) => (['updated', 'unopened'].includes(sum.status) ? (tracked?.reviewed ? 'seen' : 'unreviewed') : '');

// ---------- review effort ----------
//
// The server estimates how long reviewing a diff takes and its level; the
// page says what the level means.

const EFFORT_MEANING = {
  XS: 'a quick look',
  S: 'one short sitting',
  M: 'one full sitting, the most one review covers well',
  L: 'several sittings, up to half a day',
  XL: 'more than half a day: review it in parts, or ask to split it',
};
const EFFORT_LEVELS = Object.keys(EFFORT_MEANING); // XS to XL
// EFFORT_SHORT is what a level means in a few words, in the effort menu.
const EFFORT_SHORT = { XS: 'a quick look', S: 'one short sitting', M: 'one full sitting', L: 'up to half a day', XL: 'more than half a day' };
const NO_ESTIMATE = 'No review effort estimate yet: dejadiff synced this revision before it estimated effort, '
  + 'and estimates it on its next sync.';

// estimated tells whether the latest revision of a tracked pull request, the
// one the list sizes, has its review effort estimate.
function estimated(pr) {
  const r = (pr.revisions || []).findLast((r) => !r.missing);
  return !r || Boolean(r.effort);
}

const lines = (n) => `${num(n)} ${n === 1 ? 'line' : 'lines'}`;

// readingTime rounds a review's minutes as a person would say them: to five
// minutes from a quarter of an hour, to half hours from an hour. The unit
// goes by the rounded time, so 58 minutes reads "1 hour", not "60 minutes".
function readingTime(minutes) {
  if (minutes < 15) return plural(minutes, 'minute');
  const five = Math.round(minutes / 5) * 5;
  if (five < 60) return `${five} minutes`;
  const hours = Math.round(minutes / 30) / 2;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

// effortTime is readingTime in short, for chips: "~45 min", "~1.5 h".
function effortTime(minutes) {
  if (minutes < 15) return `~${Math.max(1, minutes)} min`;
  const five = Math.round(minutes / 5) * 5;
  if (five < 60) return `~${five} min`;
  return `~${Math.round(minutes / 30) / 2} h`;
}

// effortTitle says what a review effort of what, like "r5 against its
// base", means, and what it counted.
function effortTitle(e, what) {
  const left = [
    e.generated > 0 && `${plural(e.generated, 'generated, vendored or lock file')} (${lines(e.generatedLines)})`,
    e.renames > 0 && plural(e.renames, 'pure rename'),
    e.deletedLines > 0 && `${lines(e.deletedLines)} of deleted files`,
  ].filter(Boolean);
  return [
    `Review effort ${e.level}: ${EFFORT_MEANING[e.level]}`,
    e.minutes > 0 ? `About ${readingTime(e.minutes)} to review ${what}` : `Nothing to read line by line in ${what}`,
    `Counted ${lines(e.additions)} added and ${num(e.deletions)} removed in ${plural(e.files, 'file')}: `
      + 'a removed line counts half, a file a minute',
    e.moved > 0 && `${lines(e.moved)} moved within the diff count once, as removed lines`,
    left.length > 0 && `Left out ${left.join(', ')}`,
  ].filter(Boolean).join('\n');
}

// effortChip shows the review effort of what: its level and, when there is
// anything to read, about how long it takes, unless level asks for the
// level alone, as the list's column has it, the time left to the title. The
// list draws it as text, without the tag (cls), its title led by lead. The
// dot between them is apart, for a card of the list, whose line has dots of
// its own, to leave out.
function effortChip(e, what, { cls = 'tag effort', lead = '', level = false } = {}) {
  return el('span', { class: cls, title: lead + effortTitle(e, what) },
    el('b', {}, e.level), !level && e.minutes > 0 && el('span', { class: 't' }, ' ', el('span', { class: 'sep' }, '·'), ` ${effortTime(e.minutes)}`));
}

// effortBrief is a review effort in a few letters, where a size or a range
// goes with it, as in the Compare menu's presets: "M ~45 min". With
// nothing to read line by line it is the level alone, as effortChip has it.
const effortBrief = (e) => e?.level && (e.minutes > 0 ? `${e.level} ${effortTime(e.minutes)}` : e.level);

// sinceHolds tells whether a tracked pull request's estimate since the
// review holds: for the review and the head it was made with.
const sinceHolds = (pr) => Boolean(pr.reviewed) && pr.sinceReview?.from === pr.reviewed && pr.sinceReview.to === headOf(pr);

// TITLE_PREFIX is the ticket a title starts with, as "PROJ-6065(api):",
// which the list writes apart.
const TITLE_PREFIX = /^([A-Z][A-Z0-9]+-\d+)(\([^)]{1,40}\))?:\s*/;

// titleParts splits the ticket prefix off a title, its scope apart: the
// list's rows show the ticket alone.
function titleParts(title) {
  const m = TITLE_PREFIX.exec(title);
  return m ? [el('span', { class: 'pre' }, m[1], m[2] && el('span', { class: 'scope' }, m[2]), ':'), ' ', title.slice(m[0].length)] : [title];
}

// shortAge is how long ago iso was, in the fewest letters: "now", "5m",
// "3h", "2d", "3w", "4mo", "1y".
function shortAge(iso) {
  const t = Date.parse(iso);
  if (!(t > 0)) return '';
  const s = (Date.now() - t) / 1000;
  const units = [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']];
  for (const [secs, unit] of units) {
    if (s >= secs * 0.95) return `${Math.round(s / secs)}${unit}`;
  }
  return 'now';
}

// avatar is the picture of a GitHub user on a row, from github.com, lazily;
// one GitHub has no picture of, or that fails to load, becomes the first
// letter of the login in a circle of the same size. It is decoration: the
// login is written beside it.
function avatar(login) {
  if (!login || login === 'ghost') return avatarLetter(login);
  return el('img', {
    class: 'avatar',
    src: `https://github.com/${encodeURIComponent(login.replace(/^app\//, ''))}.png?size=48`,
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    referrerpolicy: 'no-referrer',
    'data-login': login,
  });
}

const avatarLetter = (login) => el('span', { class: 'avatar hue-avatar', style: `--hue: ${hueOf(login || '?')}`, 'aria-hidden': 'true' }, (login || '?').replace(/^app\//, '').charAt(0));

// A picture that does not load gives way to its letter. The diff draws the
// threads under its lines as HTML, which keeps no handler: one listener
// hears them all.
document.addEventListener('error', (e) => {
  if (e.target instanceof HTMLImageElement && e.target.matches('img.avatar')) e.target.replaceWith(avatarLetter(e.target.dataset.login));
}, true);

// REVIEW_MARKS are the shapes of reviewMark: a filled circle with a tick
// for a review of the head, its outline for a review of an earlier
// revision, an empty ring for none.

// ---------- pull request page ----------

// PR_ICON is the mark of a pull request at the start of its header.
const PR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="m13 3.5-2.5 2.5 2.5 2.5"/></svg>';

const KIND_LABEL = { initial: 'first push', push: 'pushed', 'force-push': 'force-pushed' };

async function openPR(owner, repo, number) {
  const key = `${owner}/${repo}#${number}`;
  if (current?.key === key) {
    // A revision, a comparison or a commit picked with a click folds the
    // column above the diff, as a file clicked does, so the diff asked for
    // comes up; picked with the keys, the cursor stays in the column.
    if (!current.side?.querySelector(':focus-visible')) current.side?.classList.add('folded');
    if (current.pr) showSelection();
    return;
  }
  const page = (current = { key, pr: null, openRevs: new Set(), cache: null });
  // A diff drawn before GitHub said who you are is drawn again once it has.
  page.viewer = viewerOf(owner, repo).then((me) => {
    page.me = me;
    // Conversations tells your threads once it knows you.
    if (current === page && page.threadPanel) renderRoom(page);
    // Re-request shows on your own pull request once it knows you.
    if (current === page && page.reviewers) renderHeader(page);
    if (current === page && page.blind) load(page, true);
  });
  // The saved file filters are asked for along with the pull request, for
  // the defaults to turn on as the first diff opens.
  page.fileFilters = loadFileFilters(owner, repo).then(() => current === page && fileFiltersCame(page));
  const last = lastRepoStore.get() || '';
  const listHash = last.startsWith(`#/r/${owner}/${repo}?`) ? last : `#/r/${owner}/${repo}`;
  page.listHash = listHash;
  // The title after the number shows once the header has scrolled away
  // (watchTitle); the header fills it in.
  page.crumbTitle = el('span', { class: 'crumb-title' });
  page.crumbStatus = el('button', {
    type: 'button',
    class: 'crumb-status',
    onclick: () => window.scrollTo({ top: 0 }),
  });
  // With the header gone, the switch to Conversations stays in the top bar.
  page.crumbTalk = el('button', { type: 'button', class: 'crumb-talk', onclick: () => setRoom(page, !page.roomOpen) });
  crumbsStore.set([{ label: `${owner}/${repo}`, href: listHash, mono: true },
    { label: domCrumb([el('span', { class: 'crumb-num' }, `#${number}`), page.crumbTitle, page.crumbStatus, page.crumbTalk]) }]);
  setPageTitle(key);
  app.replaceChildren(el('div', { class: 'loading' }, 'Loading'));
  try {
    page.pr = await api(`/prs/${owner}/${repo}/${number}`);
  } catch (err) {
    if (current !== page) return;
    if (err.status !== 404) {
      app.replaceChildren(errorBox(err.message));
      return;
    }
    app.replaceChildren(el('div', { class: 'loading' }, `Tracking ${key}: fetching its push history. The first pull request of a repository downloads the repository, which can take a while`));
    try {
      page.pr = await api('/prs', { method: 'POST', body: { url: key } });
    } catch (err2) {
      if (current === page) app.replaceChildren(errorBox(err2.message));
      return;
    }
  }
  if (current !== page) return;
  page.jira = page.pr.jira;
  // What you had seen before this visit, which the Compare menu's "Since you
  // last looked" goes from: the visit marks the head seen.
  page.lastSeen = page.pr.seen;
  renderPage(page);
  showSelection();
  loadThreads(page);
  loadAI(page);
  loadReviewers(page);
  loadMerge(page);
  loadConversation(page);
  markSeen(page.pr);
  if (Date.now() - Date.parse(page.pr.syncedAt) > 60_000) syncNow(page, false);
  else pullViewed(page, page.pr);
  loadStack(page);
}

// markSeen records the head the page shows as seen, in the repository pages
// kept in memory too, so going back to the list shows it at once: a row
// waiting for you looks read there, in its section until the list moves it.
// It returns the pull request so marked, or nothing when that failed.
async function markSeen(pr) {
  const head = headOf(pr);
  if (!head) return null;
  let marked;
  try {
    marked = await api(prPath(pr) + '/seen', { method: 'POST', body: { head, forcePushes: pr.forcePushes } });
  } catch {
    return null; // the list keeps flagging it until the next time
  }
  pollUpdates(); // the tab's count drops now, not at the next poll
  return marked;
}

// renderPage lays the page out: the header and the stack strip, which scroll
// away; the left column, with a tab for the files of the diff and one for
// the revisions, or the stack; and beside it the bar and the diff.
function renderPage(page) {
  page.header = el('div');
  page.stackStrip = el('div');
  page.revStrip = el('div', { class: 'rev-strip-slot' });
  page.sideTabs = el('div', { class: 'side-tabs', role: 'tablist', 'aria-label': 'Left column' });
  page.tree = el('div', { class: 'tree', id: 'side-files', role: 'tabpanel', 'aria-labelledby': 'side-tab-files' });
  page.timeline = el('div', { class: 'timeline', id: 'side-revs', role: 'tabpanel', 'aria-labelledby': 'side-tab-revs' });
  // The review threads have a room of their own, Conversations, in place
  // of the code: their list down its left, the one picked read whole at its
  // right, over the lines it is on (setRoom).
  page.threadPanel = el('div', { class: 'thread-panel', role: 'region', 'aria-label': 'Review threads' });
  page.reader = el('div', { class: 'cv-reader', role: 'region', 'aria-label': 'The thread picked', onclick: (e) => readerClick(page, e) });
  page.room = el('section', { class: 'cv-room', hidden: true },
    el('div', { class: 'cv-rail' }, page.threadPanel), page.reader);
  // Where the column stands above the diff, below 900px, it starts folded
  // to its row of tabs, so the first screen shows a change: h or a tab
  // opens it, and a file, a revision or a commit picked from it with a
  // click, or l, folds it again (openPR). Beside the diff the fold changes
  // nothing (style.css).
  page.side = el('aside', { class: 'sidebar pr-side folded' }, page.sideTabs, page.tree, page.timeline);
  page.sideScroll = {};
  // The arrows, Home and End move the focus along the tabs, as tabs do;
  // Enter or Space shows the one with the focus.
  page.sideTabs.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    const tabs = [...page.sideTabs.querySelectorAll('[role="tab"]:not(:disabled)')];
    const i = tabs.indexOf(e.target);
    const to = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1)
      : tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    e.preventDefault();
    to?.focus();
  });
  rove(page.tree);
  rove(page.timeline);
  rove(page.threadPanel);
  page.bar = el('div', { class: 'bar' });
  // The description goes over the diff, in a card of its own that folds,
  // and the conversation in a column at the right, which hides.
  page.desc = el('div', { class: 'pr-desc-slot' });
  page.content = el('div', { class: 'content' });
  page.shown = null;
  page.layout = el('div', { class: 'layout' }, page.side, sideResizer(page.side), el('div', { class: 'main' }, page.bar, page.desc, page.content));
  app.replaceChildren(page.header, page.stackStrip, page.revStrip, page.layout, page.room);
  barSize.disconnect();
  barSize.observe(page.bar);
  renderHeader(page);
  renderDescription(page);
}

// clampBox cuts a long text to limit pixels under a fade, with a button
// that shows it all; a text up to a few lines longer stays whole. It
// measures the text drawn: one out of sight, in a folded card or a hidden
// column, stays whole until it is measured again, when it shows.
function clampBox(box, limit = 320) {
  requestAnimationFrame(() => {
    if (!box.isConnected || box.matches('.clamped, .unclamped') || !box.offsetParent || box.scrollHeight <= limit + 48) return;
    box.style.setProperty('--clamp', `${limit}px`);
    box.classList.add('clamped');
    const more = el('button', {
      class: 'show-more',
      type: 'button',
      onclick: () => {
        box.classList.replace('clamped', 'unclamped');
        more.remove();
      },
    }, 'Show more');
    box.after(more);
  });
}

// descViewed tells whether the description was marked Viewed as it is, as
// dejadiff found when it read it; until it is read, whether it was marked at
// all, so that it is drawn folded from the start rather than folding when it
// comes.
const descViewed = (page) => (page.conversation ? Boolean(page.conversation.viewed) : Boolean(page.pr.descViewed));

// setDescViewed marks the description Viewed as the page shows it, its title
// and Markdown, or clears the mark: what an edit since is diffed against. It
// tells whether that worked.
async function setDescViewed(page, on) {
  const conv = page.conversation;
  try {
    page.pr = await api(prPath(page.pr) + '/description/viewed', { method: 'POST', body: { viewed: on, title: page.pr.title, body: conv.body || '' } });
  } catch (err) {
    say(`Could not mark the description viewed: ${err.message}`, true);
    return false;
  }
  if (current === page && page.conversation === conv) page.conversation = { ...conv, viewed: on, before: undefined };
  return true;
}

// descDiff draws what changed in the description since it was marked
// Viewed, from before, the title and Markdown it had then: by line, the
// words changed marked within. It is drawn as text, never as HTML: the
// description is anyone's to write.
function descDiff(page, before) {
  const lines = (rows) => rows.map((r) => r.kind === 'skip'
    ? el('div', { class: 'dd-skip' }, `⋯ ${plural(r.count, 'unchanged line')}`)
    : el('div', { class: `sg-line ${r.kind}` },
      el('span', { class: 'sign', 'aria-hidden': 'true' }, r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '),
      el('span', { class: 'text' }, r.spans.map((sp) => (sp.changed ? el(r.kind === 'add' ? 'ins' : 'del', {}, sp.text) : sp.text)), r.spans.every((sp) => !sp.text) && ' ')));
  const title = textDiff(before.title, page.pr.title, 0);
  const body = textDiff(before.body, page.conversation.body || '');
  return el('div', { class: 'desc-diff' },
    el('p', { class: 'muted' }, `Changes since you marked it Viewed ${ago(before.at)}, as Markdown.`),
    title.length > 0 && el('div', { class: 'dd-part' }, el('h3', {}, 'Title'), el('div', { class: 'dd-lines' }, lines(title))),
    body.length > 0 && el('div', { class: 'dd-part' }, title.length > 0 && el('h3', {}, 'Description'), el('div', { class: 'dd-lines' }, lines(body))),
    !title.length && !body.length && el('p', {}, 'Only its line ends changed.'));
}

// renderDescription draws the description of the pull request over the
// diff, a card of its own, as a document rather than a file: its header
// names it, who wrote it and when, with a link to GitHub, where it is
// edited, and Viewed, which folds it until it changes; a click elsewhere
// on the header folds or unfolds it. Its text is GitHub's rendering, set
// larger than the diff's, a long one cut short until asked for. One that
// changed since it was marked Viewed says so, and Show changes shows how,
// by its Markdown, in place of its text.
function renderDescription(page) {
  const conv = page.conversation;
  const author = conv?.author || page.pr.author;
  const before = conv?.before;
  if (!before) page.descDiff = false;
  const text = !conv ? el('p', { class: 'muted' }, 'Loading the description…')
    : conv.error && conv.bodyHTML == null ? el('p', { class: 'error' }, `Could not read the description from GitHub: ${conv.error}`)
      : page.descDiff ? descDiff(page, before)
        : conv.bodyHTML ? el('div', { class: 'md clampable' }, safeHTML(conv.bodyHTML))
          : el('p', { class: 'muted' }, 'No description provided.');
  const viewed = descViewed(page);
  const card = el('section', { class: `pr-desc${viewed ? ' folded' : ''}`, 'aria-label': 'Description' });
  const fold = (on) => {
    card.classList.toggle('folded', on);
    toggle.setAttribute('aria-expanded', String(!on));
    if (!on && text.matches('.clampable')) clampBox(text);
  };
  const toggle = el('button', {
    class: 'desc-fold ctl',
    type: 'button',
    'data-key': 'desc',
    'aria-expanded': String(!viewed),
    title: 'Fold or unfold the description',
    onclick: (e) => {
      e.stopPropagation();
      fold(!card.classList.contains('folded'));
    },
  }, el('span', { class: 'chevron', 'aria-hidden': 'true' }));
  const box = el('input', {
    type: 'checkbox',
    'data-key': 'desc-viewed',
    disabled: !conv || conv.body == null,
    onchange: async () => {
      const on = box.checked;
      fold(on);
      box.disabled = true;
      if (await setDescViewed(page, on)) {
        if (current === page) renderDescription(page);
        return;
      }
      box.checked = !on;
      box.disabled = false;
      fold(!on);
    },
  });
  box.checked = viewed;
  const changes = before && el('button', {
    class: `btn small toggle desc-changes${page.descDiff ? ' on' : ''}`,
    type: 'button',
    'data-key': 'desc-changes',
    'aria-pressed': String(Boolean(page.descDiff)),
    title: page.descDiff ? 'Show the description as GitHub renders it' : 'Show what changed in its Markdown since you marked it Viewed',
    onclick: () => {
      page.descDiff = !page.descDiff;
      renderDescription(page);
    },
  }, page.descDiff ? 'Show description' : 'Show changes');
  card.append(
    el('div', {
      class: 'desc-head',
      onclick: (e) => !e.target.closest('a, button, label, input') && fold(!card.classList.contains('folded')),
    },
    toggle,
    el('span', { class: 'desc-icon', 'aria-hidden': 'true', html: '<svg viewBox="0 0 16 16"><path d="M4 1.75h5.5L12.25 4.5v9.75H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 7.25h4.25M6 9.5h4.25M6 11.75h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>' }),
    el('h2', { class: 'desc-title' }, 'Description'),
    before && el('span', { class: 'tag desc-changed', title: `Marked Viewed ${ago(before.at)}, ${when(before.at)}` }, 'Changed since you viewed it'),
    conv?.createdAt && el('span', { class: 'desc-by' }, avatar(author), el('b', {}, author), ' opened ',
      el('span', { title: when(conv.createdAt) }, ago(conv.createdAt))),
    el('span', { class: 'spacer' }),
    changes,
    el('a', { class: 'gh', href: page.pr.url, target: '_blank', rel: 'noopener', title: 'The pull request on GitHub, where its description is edited' }, 'GitHub ↗'),
    el('label', { class: 'viewed', title: 'Fold the description until it changes' }, box, 'Viewed')),
    el('div', { class: 'pr-desc-body' }, text));
  keepFocus(page.desc, () => page.desc.replaceChildren(card));
  if (!viewed && text.matches('.clampable')) clampBox(text);
}

// REVIEW_WORDS are what a review did, in the Discussion.
const REVIEW_WORDS = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed', DISMISSED: 'review dismissed' };

// face is a picture with the glyph of a verdict on its corner, as the
// reviewers have it, or the picture alone.
function face(login, result, glyph) {
  return el('span', { class: `face checks-${result || 'none'}` }, avatar(login), glyph && el('span', { class: 'ci', 'aria-hidden': 'true' }, glyph));
}

// renderHeader draws the header: the state, the title and the ⋯ menu, which
// syncs, then who wants to merge what, the revisions and the labels. Drawing
// it would close the menu the reader opened: it waits for the menu to close.
// Every change of the review's drafts draws it, so it shows their count on
// the bar's Submit review first, which does not wait.
function renderHeader(page) {
  showDraftCount(page);
  // Only a menu waits (menu() makes each a details.picker): the folds of the
  // checks list are details too, and keep how they were left across a
  // redraw (quietSplit), so the header draws with them open.
  if (page.header.querySelector('details.picker[open]')) {
    page.headStale = true;
    // An open ⋯ menu still follows a sync that starts or ends under it.
    const actions = page.header.querySelector('details.overflow[open]');
    if (actions) showSyncNote(page, actions);
    return;
  }
  page.headStale = false;
  const { pr, syncing } = page;
  const state = stateOf(pr);
  const revs = pr.revisions || [];
  const forced = revs.filter((r) => r.kind === 'force-push').length;
  setPageTitle(`${pr.title} · ${page.key}`);
  page.crumbTitle.replaceChildren(...titleParts(pr.title));
  page.crumbTitle.title = pr.title;
  drawHeadStatus(page);
  drawCrumbTalk(page);
  const latest = revs.findLast((r) => !r.missing);
  // Sync with GitHub closes the menu before it syncs, so the header shows
  // the sync; the header redraws with the focus kept on the menu's button.
  // While it syncs, the button says so by a dot, and its names in words.
  const actions = menu({
    cls: 'overflow',
    key: 'actions',
    title: syncing ? 'More actions; syncing with GitHub' : 'More actions',
    label: syncing ? 'More actions, syncing with GitHub' : 'More actions',
    summary: el('span', { class: syncing ? 'dots syncing-cue' : 'dots', 'aria-hidden': 'true' }, '⋯'),
    panel: [el('button', {
      class: 'menu-item',
      type: 'button',
      'data-key': 'sync',
      disabled: syncing,
      title: 'Fetch it again from GitHub and rebuild every revision (:e!)',
      onclick: () => {
        actions.close();
        syncNow(page, true);
      },
    }, 'Sync with GitHub'),
    latest && el('button', {
      class: 'menu-item',
      type: 'button',
      'data-key': 'checkout',
      title: `Copies a git command that checks out r${latest.n}, ${short(latest.sha)}, in your clone, from dejadiff's mirror, even once GitHub has dropped the commit`,
      onclick: () => {
        actions.close();
        copyCheckout(pr.owner, pr.repo, pr.number, latest.sha, `r${latest.n}`);
      },
    }, 'Copy checkout command'),
    el('button', {
      class: 'menu-item',
      type: 'button',
      'data-key': 'clone',
      title: `The folder of your own clone of ${pr.owner}/${pr.repo}, for Open in editor`,
      onclick: () => {
        actions.close();
        cloneDialog.set({ owner: pr.owner, repo: pr.repo });
      },
    }, 'Local clone…'),
    el('p', { class: 'menu-note', title: when(pr.syncedAt) }, syncing ? 'syncing…' : `synced ${ago(pr.syncedAt)}`),
    ...landingItems(page, () => actions.close()),
    ...snoozeItems(page, () => actions.close())],
  });
  // The note says how long ago the sync was when the menu opens, not when
  // the header was drawn.
  actions.addEventListener('toggle', () => {
    if (actions.open) showSyncNote(page, actions);
    else if (page.headStale) renderHeader(page);
  });
  // The header is a card, after the reference look: the pull request's
  // mark, its title with its state, its branch into the base, and a grid
  // of what a reviewer reads first, then who reviewed it.
  const field = (label, ...value) => el('div', { class: 'meta-field' }, el('dt', {}, label), el('dd', {}, ...value));
  const checks = checksToggle(page);
  // The header reads top down: the ticket, the title whole, then a line of
  // its state, number, author and branch into the base, then a panel of
  // what a reviewer reads first, each fact in a cell under a small label,
  // with who reviewed it and who is waited for along its foot.
  const [, ticket, scope] = TITLE_PREFIX.exec(pr.title) || [];
  const rest = ticket ? pr.title.replace(TITLE_PREFIX, '') : pr.title;
  keepFocus(page.header, () => page.header.replaceChildren(el('header', { class: 'pr-header' },
    el('div', { class: 'pr-title' },
      el('span', { class: `pr-mark state-${state}`, 'aria-hidden': 'true', html: PR_ICON }),
      el('div', { class: 'pr-title-text' },
        ticket && el('div', { class: 'pr-ticket' }, el('code', {}, ticket), scope && el('span', {}, scope.slice(1, -1))),
        el('h1', { title: pr.title }, rest),
        el('div', { class: 'pr-byline' },
          el('span', { class: `state state-${state}` }, state),
          mergeChips(pr),
          el('span', { class: 'num' }, `#${pr.number}`),
          jiraChips(page),
          el('span', { class: 'by' }, avatar(pr.author), el('b', {}, pr.author || 'ghost')),
          // Its branch into the base, as an arrow; the words are read out.
          el('span', { class: 'branches', title: `${pr.author || 'ghost'} wants to merge ${pr.headRef} into ${pr.baseRef}` },
            el('span', { class: 'muted' }, 'wants to merge '),
            el('code', { class: 'branch' }, pr.headRef), el('span', { class: 'into', 'aria-label': 'into' }, ' → '), el('code', { class: 'branch base' }, pr.baseRef)))),
      el('div', { class: 'pr-actions' },
        modeSwitch(page),
        el('a', { class: 'btn small', href: pr.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub ↗'),
        actions)),
    el('div', { class: 'pr-panel' },
      el('dl', { class: 'pr-meta' },
        // The Revisions tab lists the revisions: the field says how many
        // of them rewrote the branch.
        field('Revisions', el('span', { title: plural(revs.length, 'revision') }, el('b', {}, num(revs.length)),
          el('span', { class: 'muted' }, ` · ${plural(forced, 'force push', 'force pushes')}`))),
        latest?.effort && field('Review effort', effortChip(latest.effort, `r${latest.n} against its base`)),
        checks && field('Checks', checks),
        // A review posted is done, and done recedes: a fact of the grid, with
        // its link, rather than a box over the diff.
        page.posted && field('Your review', el('a', { href: page.posted, target: '_blank', rel: 'noopener' }, 'Posted, see it on GitHub ↗')),
        pr.labels?.length > 0 && field('Labels', el('span', { class: 'labels' }, pr.labels.map((l) => labelChip(l))))),
      el('div', { class: 'pr-sub' }, reviewersLine(page), ownersLine(page), yourThreadsLine(page))),
    page.checksOpen && checksPanel(page),
    pr.syncError && el('div', { class: 'warn' }, `Last sync failed: ${pr.syncError}`),
    page.viewedErrors?.size > 0 && el('div', { class: 'warn' }, `Could not read Viewed from GitHub: ${
      [...page.viewedErrors].map(([n, msg]) => (n === pr.number ? msg : `#${n}: ${msg}`)).join('; ')}`),
    page.threads?.error && el('div', { class: 'warn' }, `Could not read the review threads from GitHub: ${page.threads.error}`),
    page.reviewers?.error && el('div', { class: 'warn' }, `Could not read the reviewers from GitHub: ${page.reviewers.error}`),
    page.asking?.error && el('div', { class: 'warn' }, `Could not ask ${page.asking.login} for a review again: ${page.asking.error}`),
    pendingOnGitHub(page) && el('div', { class: 'warn' },
      'You have a review pending on GitHub: dejadiff can’t post yours until you submit or discard that one there.'))));
  watchTitle(page);
}

// snoozeChoices are the Snooze choices of an open pull request, which keep
// it out of the inbox, the bell and the notifications until its next push,
// a date, its checks passing or its approval, or, while it is snoozed,
// Unsnooze; with the note that heads them in the ⋯ menu. As asleep in
// tracker.go, a snooze on a state wakes on the state the last sync saw.
// Each redraws the header; the menu and the palette list them.
function snoozeChoices(page) {
  const { pr } = page;
  if (pr.state !== 'OPEN') return { note: '', choices: [] };
  const z = pr.snooze;
  const asleep = z?.head && z.head === headOf(pr) && (z.on === 'checks' ? pr.ci !== 'SUCCESS'
    : z.on === 'approved' ? pr.reviewDecision !== 'APPROVED' : !(Date.parse(z.until) <= Date.now()));
  const set = async (head, wake) => {
    try {
      page.pr.snooze = (await snooze(pr, head, wake)).snooze;
    } catch (err) {
      say(`Could not ${head ? 'snooze' : 'unsnooze'} it: ${err.message}`, true);
      return;
    }
    renderHeader(page);
    pollUpdates();
    say(head ? `Snoozed ${wakes(page.pr.snooze)}` : 'Unsnoozed: back in its section of the list');
  };
  if (asleep) {
    return { note: `Snoozed ${wakes(z)}`, choices: [{ key: 'unsnooze', text: 'Unsnooze', title: 'Put it back in its section of the list', run: () => set('') }] };
  }
  return {
    note: 'Snooze: a push wakes it anyway',
    choices: snoozes(pr.ci, pr.reviewDecision).map(([key, text, wake]) => ({
      key: `snooze-${key}`, text, title: 'Keep it out of the list, the bell and the notifications', run: () => set(headOf(pr), wake()),
    })),
  };
}

// snoozeItems end the ⋯ menu of an open pull request: the Snooze choices,
// each closing the menu first.
function snoozeItems(page, close) {
  const { note, choices } = snoozeChoices(page);
  if (!choices.length) return [];
  return [el('p', { class: 'menu-note' }, note), ...choices.map((c) => el('button', {
    class: 'menu-item', type: 'button', 'data-key': c.key, title: c.title, onclick: () => {
      close();
      c.run();
    },
  }, c.text))];
}

// drawHeadStatus puts what decides a review in the breadcrumb, which shows
// it once the header has scrolled away (style.css): the glyph of the checks,
// then how many reviewers approved, asked for changes and are still waited
// for. A click goes back up to the header, where they are listed.
function drawHeadStatus(page) {
  const check = CHECKS[page.pr.ci];
  const list = page.reviewers?.list || [];
  const count = (result) => list.filter((r) => (r.requested ? 'wait' : VERDICTS[r.state]?.[2]) === result).length;
  const reviews = [['pass', 'approved'], ['fail', 'asked for changes'], ['wait', 'still waited for']]
    .map(([result, word]) => [result, count(result), word]).filter(([, n]) => n > 0);
  const words = [check?.[0], ...reviews.map(([, n, word]) => `${plural(n, 'reviewer')} ${word}`)].filter(Boolean);
  page.crumbStatus.hidden = words.length === 0;
  page.crumbStatus.title = `${upFirst(words.join('; '))}. Click to go back to the header`;
  page.crumbStatus.setAttribute('aria-label', page.crumbStatus.title);
  // replaceChildren would write a missing glyph out as text.
  page.crumbStatus.replaceChildren(...[
    check && el('span', { class: `ci checks-${check[1]}`, 'aria-hidden': 'true' }, GLYPHS[check[1]]),
    ...reviews.map(([result, n]) => el('span', { class: `count checks-${result}`, 'aria-hidden': 'true' }, `${GLYPHS[result]} ${num(n)}`)),
  ].filter(Boolean));
}

// showSyncNote says in the ⋯ menu whether the pull request syncs, or how
// long ago it synced, and lets Sync with GitHub be clicked only when it
// does not.
function showSyncNote(page, actions) {
  const note = actions.querySelector('.menu-note');
  note.title = when(page.pr.syncedAt);
  note.textContent = page.syncing ? 'syncing…' : `synced ${ago(page.pr.syncedAt)}`;
  actions.querySelector('[data-key="sync"]').disabled = page.syncing;
}

// watchTitle marks the header gone (data-head-gone) while its title is
// under the top bar or above it, and the breadcrumb then names the pull
// request after its number, muted (style.css). Each drawing of the header
// has a new title, so the watch starts again on it, the one before it
// dropped; the top bar's height is read then. Once the page goes, its title leaves the document and the watch ends itself.
function watchTitle(page) {
  page.titleWatch?.disconnect();
  const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h'));
  page.titleWatch = new IntersectionObserver((entries, watch) => {
    const e = entries.at(-1);
    if (!e.target.isConnected) watch.disconnect();
    else page.header.toggleAttribute('data-head-gone', !e.isIntersecting);
  }, { rootMargin: `-${top}px 0px 0px 0px` });
  page.titleWatch.observe(page.header.querySelector('.pr-title h1'));
}

const revKey = (pr) => (pr.revisions || []).map((r) => r.sha + '@' + (r.base || '') + (r.missing ? '?' : '')).join();
// reviewKey is what the review comments a diff takes go by: the head and its
// merge base, which a forced sync can move without a push.
const reviewKey = (pr) => { const h = reviewHead(pr); return h ? h.sha + '@' + h.base : ''; };
// drawn is what the timeline, the diff and the stack show of a pull request.
const drawn = (pr) => JSON.stringify([pr.revisions, pr.baseRef, pr.state, pr.reviewed, Boolean(pr.syncError)]);

// syncNow brings the pull request up to date. Unless forced, revisions are
// rebuilt only when GitHub has new ones.
async function syncNow(page, force) {
  if (page.syncing) return;
  page.syncing = true;
  renderHeader(page);
  const before = drawn(page.pr);
  const pushes = JSON.stringify(page.pr.revisions);
  const head = reviewKey(page.pr);
  try {
    const pr = await api(prPath(page.pr) + '/sync' + (force ? '?force=1' : ''), { method: 'POST' });
    // New revisions drop the diffs kept, and the patches with them: those of
    // the head carry GitHub's hunks of that head.
    const rebuilt = revKey(pr) !== revKey(page.pr);
    if (rebuilt) {
      page.cache = null;
      page.bodies = new Map();
      page.bodiesSize = 0;
    }
    const moved = headOf(pr) !== headOf(page.pr) || pr.forcePushes !== page.pr.forcePushes;
    // The checks listed are of the head they were read for, in the state
    // it had: a new head or state reads them again, if they are open.
    if (page.checks !== undefined && (headOf(pr) !== headOf(page.pr) || pr.ci !== page.pr.ci)) {
      page.checks = undefined;
      if (page.checksOpen) loadChecks(page);
    }
    page.pr = pr;
    redrawReview(page);
    if (moved && current === page) markSeen(pr);
    if (rebuilt && current === page) loadThreads(page);
    if (current === page) loadReviewers(page);
    if (current === page) loadMerge(page);
    if (current === page) loadConversation(page);
    pullViewed(page, pr);
  } catch (err) {
    page.pr = { ...page.pr, syncError: err.message };
  }
  page.syncing = false;
  if (current !== page) return;
  renderHeader(page);
  // A sync that found nothing new leaves the page as it is: drawing it again
  // would close a menu the reader opened, and the stack asked again would
  // ask GitHub again for the listing the first ask is still waiting for.
  // Only a stack GitHub could not list is asked again.
  if (!force && drawn(page.pr) === before) {
    if (page.stack?.error) loadStack(page);
    return;
  }
  // The Discussion's pushes and reviewed tag come from the pull request,
  // not the conversation, which may not change with them.
  if (JSON.stringify(page.pr.revisions) !== pushes) renderRoom(page);
  else showReviewedTag(page);
  const shown = page.shown;
  showSelection();
  // What a diff takes of review comments goes by the head and its base: a
  // new one draws the diff shown again, when it stays the one shown.
  if (reviewKey(page.pr) !== head && page.shown === shown) load(page, true);
  loadStack(page);
}

// The pull request open syncs when GitHub has anything new for it: a push,
// a comment, a review. checkChanged asks every CHANGES_EVERY while the tab
// is shown, and when it is shown again, passing back the ETag of GitHub's
// last answer, so asking costs no rate limit while nothing changes.
const CHANGES_EVERY = 30_000;
async function checkChanged() {
  const page = current;
  if (!page?.pr || page.syncing || document.visibilityState !== 'visible') return;
  let res;
  try {
    res = await api(prPath(page.pr) + '/changed' + (page.etag ? '?etag=' + encodeURIComponent(page.etag) : ''));
  } catch {
    return; // the server or GitHub is down: the next tick asks again
  }
  if (current !== page) return;
  page.etag = res.etag;
  if (res.changed) syncNow(page, false);
}
setInterval(checkChanged, CHANGES_EVERY);
document.addEventListener('visibilitychange', checkChanged);

async function markReviewed(page, sha) {
  try {
    page.pr = await api(prPath(page.pr) + '/reviewed', { method: 'POST', body: { sha } });
    page.next = null;
    showMark(page);
    const rev = sha && (page.pr.revisions || []).find((r) => r.sha === sha);
    if (rev) showNext(page, `r${rev.n} marked reviewed`);
  } catch (err) {
    alert(err.message);
  }
}

// showNext puts the next pull request of the inbox section, in the inbox's
// order, beside the bar's buttons once this one is reviewed, posted or
// marked, so it is one click or ]p away; or says this was the last one.
// said is the confirmation, which the command line says with it.
async function showNext(page, said) {
  let q;
  try {
    q = await queueOf(page.pr.owner, page.pr.repo, page.pr.number);
  } catch {
    return; // ]p says why
  }
  if (current !== page || !q.index) return;
  page.next = { ...q.next, section: q.section, name: q.name };
  renderBar(page);
  say(q.next ? `${said} · Next: #${q.next.number} ${q.next.title} (]p)` : `${said} · Last in ${q.name}`);
}

// nextLink is the link to the next pull request showNext found, if any.
function nextLink(page) {
  const next = page?.next;
  if (!next) return null;
  if (!next.number) return el('span', { class: 'next-pr muted' }, `Last in ${next.name}`);
  return el('a', {
    class: 'btn small next-pr',
    href: prHash({ ...page.pr, number: next.number }),
    title: `Next in ${next.name}: #${next.number} ${next.title} (]p)`,
    'data-key': 'next-pr',
    onclick: () => keepSection(page.pr.owner, page.pr.repo, next.number, next.section),
  }, `Next: #${next.number} ${next.title}`);
}

// showReviewedTag moves the Discussion's reviewed tag to the push of the
// revision page.pr has marked reviewed, leaving the rest of it, and the
// comments the reader unfolded in it, as they are.
function showReviewedTag(page) {
  for (const li of page.reader?.querySelectorAll('.cv-event.push') || []) {
    li.querySelector('.tag.reviewed')?.remove();
    if (li.dataset.sha === page.pr.reviewed) li.querySelector('.cv-event-what').append(reviewedTag());
  }
}

function reviewedTag() {
  return el('span', { class: 'tag reviewed', title: 'The revision you marked reviewed' }, 'reviewed');
}

// showMark draws the page again for the revision page.pr has marked reviewed,
// the Discussion's reviewed tag with it.
function showMark(page) {
  const member = page.stack?.members.find((m) => m.number === page.pr.number);
  if (member) member.tracked = page.pr;
  if (current === page) {
    showReviewedTag(page);
    const shown = page.shown;
    showSelection();
    // The diff stays the same when the selection does, but the summary
    // over it says what is marked reviewed, and Viewed whether a mark
    // holds for the whole file: it is drawn again, where it was.
    if (page.shown === shown) load(page, true);
  }
}

// Viewed marks live on the server with each tracked pull request: a path and
// the blob the right side of the diff had for it when marked. A file shows as
// viewed in any diff whose right side still has that blob, so a push that
// changes it clears the mark and one that leaves it alone keeps it. That
// holds for a mark made in a diff that shows the whole of the file's
// changes, as GitHub's does (wholeFrom); one made in another diff, a commit
// or a range from a revision you did not mark reviewed, shows only in a diff
// between the same blobs.
const isViewed = (pr, f) => Boolean(f.blob) && Boolean(pr?.viewed?.[f.new]?.includes(f.blob)
  || pr?.rangeViewed?.[f.new]?.includes(`${f.oldBlob}..${f.blob}`));

// wholeFrom tells, as the server does, whether a diff of pr whose left side
// is from shows the whole of each file's changes: from the base, the merge
// base of a revision, or the revision marked reviewed. Those marks go to
// GitHub too.
const wholeFrom = (pr, from) => from === 'base'
  || (Boolean(from) && (from === pr.reviewed || (pr.revisions || []).some((r) => r.base === from)));

// takeMarks puts the Viewed marks of got in every copy of it the page holds.
function takeMarks(page, got) {
  for (const p of new Set([page.pr, ...(page.stack?.members || []).map((m) => m.tracked)])) {
    if (p?.number === got.number) Object.assign(p, { viewed: got.viewed, rangeViewed: got.rangeViewed, nodeId: got.nodeId });
  }
}

// postViewed marks a file of a diff whose left side is from viewed on pr, or
// clears that mark. The page sends them one at a time: each answer holds all
// of pr's marks, which a later one replaces.
async function postViewed(page, pr, f, from, on) {
  takeMarks(page, await api(prPath(pr) + '/viewed', { method: 'POST', body: { path: f.new, blob: f.blob, oldBlob: f.oldBlob, from, viewed: on } }));
}

// pullViewed takes the Viewed marks GitHub has on pr, after the ticks sent
// before, and draws the diff again when they changed what it shows.
function pullViewed(page, pr) {
  const done = viewedQueue.then(() => api(prPath(pr) + '/viewed/sync', { method: 'POST' }));
  viewedQueue = done.catch(() => {});
  done.then((got) => {
    const marksOf = (p) => JSON.stringify([p?.viewed, p?.rangeViewed]);
    const before = marksOf([page.pr, ...(page.stack?.members || []).map((m) => m.tracked)].find((p) => p?.number === got.number));
    takeMarks(page, got);
    const failed = page.viewedErrors?.delete(got.number);
    if (current !== page) return;
    if (failed) renderHeader(page);
    if (marksOf(got) !== before) load(page, true);
  }, (err) => {
    (page.viewedErrors ||= new Map()).set(pr.number, err.message);
    if (current === page) renderHeader(page);
  });
}

// prViewed is what a diff of the pull request, or of one of its commits,
// whose left side is from goes by for Viewed. label names the diff, for a
// mark that holds there only: "r2→r5", "this commit".
const prViewed = (page, from, label) => ({
  whole: wholeFrom(page.pr, from),
  label,
  has: (f) => isViewed(page.pr, f),
  // before tells a file viewed once at another blob: it changed since.
  before: (f) => Boolean(page.pr?.viewed?.[f.new]?.length),
  set: (f, on) => postViewed(page, page.pr, f, from, on),
});

// stackViewed is what the diff of a stack goes by: a file is viewed when a
// member shown has it marked at the blob it has on top of the stack. Viewed
// marks it on the members whose own changes touch it, all of them when none
// is known, and clearing it clears it on every member shown. The diff of a
// stack shows each member whole, from the base or since its review.
const stackViewed = (page, range, from) => ({
  whole: true,
  has: (f) => range.some((m) => isViewed(m.tracked, f)),
  before: (f) => range.some((m) => Boolean(m.tracked?.viewed?.[f.new]?.length)),
  set: async (f, on) => {
    const members = on ? range.filter((m) => !f.prs?.length || f.prs.includes(m.number)) : range;
    for (const m of members) await postViewed(page, m.tracked, f, from.find((r) => r.number === m.number)?.rev.sha || 'base', on);
  },
});

// viewedQueue sends the Viewed ticks of every diff in the order they came.
let viewedQueue = Promise.resolve();

function showSelection() {
  const page = current;
  const q = hashQuery();
  page.sel = q.has('stack') && stacked(page) !== false ? stackSelection(page, q) : selection(page.pr, q);
  renderStackStrip(page);
  renderSideTabs(page);
  renderTimeline(page);
  renderBar(page);
  load(page);
  if (page.sel.stack) {
    markStackSeen(page);
    pullStackViewed(page);
  }
  showHints(); // a commit or the stack has keys of its own
}

// selection reads what to show from the URL: a commit, or a "from" revision
// (or the merge base) and a "to" revision.
function selection(pr, q) {
  const revs = available(pr);
  const commit = q.get('commit');
  if (commit) {
    // A commit stepped through as one of a range's, from and to, keeps the
    // range: its bar steps through the range's commits only.
    const range = commitRange(pr, q.get('from'), q.get('to'));
    if (range && rangeCommits(pr, range).some((c) => c.sha === commit)) return { commit, rev: range.to, range };
    const holds = (r) => (r.commits || []).some((c) => c.sha === commit);
    const rev = revs.find((r) => String(r.n) === q.get('rev') && holds(r)) || revs.slice().reverse().find(holds);
    return { commit, rev: rev?.n };
  }
  if (!revs.length) return { empty: true };
  const has = (n) => revs.some((r) => String(r.n) === n);
  const to = has(q.get('to')) ? Number(q.get('to')) : revs[revs.length - 1].n;
  let from = q.get('from');
  // An unknown revision, or one no older than to, would compare nothing or
  // backwards: compare as with no from.
  if (from !== 'base' && (!has(from) || Number(from) >= to)) from = defaultFrom(pr, revs, to);
  const tab = from === 'base' ? 'files'
    : q.get('tab') === 'commits' ? 'commits'
      : q.get('tab') === 'base' && rebasedPair(pr, from, to) ? 'base' : 'files';
  return { from: from === 'base' ? 'base' : Number(from), to, tab };
}

// rebasedPair tells whether revisions from and to have different merge
// bases: the base branch brought something in between, which the Base tab
// shows.
function rebasedPair(pr, from, to) {
  const [a, b] = [revByN(pr, from), revByN(pr, to)];
  return Boolean(a?.base && b?.base && a.base !== b.base);
}

// keptTab is the tab a move to another pair of revisions keeps: Commits and
// Base, which compare two revisions, while from is one; selection drops
// Base where the pair did not rebase.
const keptTab = (sel, from) => (from !== 'base' && sel.tab !== 'files' ? sel.tab : null);

// defaultFrom compares with the revision marked as reviewed, else with the
// previous one: what changed in the latest push.
function defaultFrom(pr, revs, to) {
  const before = revs.filter((r) => r.n < to);
  const pick = before.filter((r) => r.sha === pr.reviewed).pop() || before.pop();
  return pick ? String(pick.n) : 'base';
}

// renderSideTabs draws the tabs of the left column, Files and Revisions (or
// Stack) with their counts, and shows the one picked. The Commits tab of the
// bar pairs commits and lists no files: the column shows the revisions then.
function renderSideTabs(page) {
  const { pr, sel, stack } = page;
  const noFiles = sel.tab === 'commits';
  // The review threads moved to Conversations: a column left on them shows
  // the files.
  let shown = prefs.sideTab === 'threads' ? 'files' : prefs.sideTab;
  if (noFiles && shown === 'files') shown = 'revs';
  const tab = (id, label, n, title, disabled) => el('button', {
    class: 'ctl',
    type: 'button',
    role: 'tab',
    id: `side-tab-${id}`,
    'aria-controls': `side-${id}`,
    'aria-selected': String(id === shown),
    // The tab shown is the tabs' one stop of Tab; the arrows reach the other.
    tabindex: id === shown ? '0' : '-1',
    'data-key': `side:${id}`,
    title,
    disabled,
    // Folded above the diff, a tab opens the column on it; there the tab
    // shown folds it again.
    onclick: (e) => {
      const folded = page.side.classList.contains('folded');
      if (narrowNav.matches && !folded && id === shown) {
        page.side.classList.add('folded');
        return;
      }
      page.side.classList.remove('folded');
      pickSideTab(page, id, e.currentTarget.matches(':focus-visible'));
    },
  }, label, n != null && el('span', { class: 'n' }, num(n)));
  keepFocus(page.sideTabs, () => page.sideTabs.replaceChildren(...[
    tab('files', 'Files', page.fileCount, noFiles ? 'The Commits tab pairs commits: switch to Changes to list the files' : 'The files of the diff (gt)', noFiles),
    sel.stack ? tab('revs', 'Stack', stack?.members.length, 'The pull requests of the stack (gt)')
      : tab('revs', 'Revisions', (pr.revisions || []).length, 'Every push of the pull request (gt)')]));
  showSideTab(page, shown);
}

// pickSideTab shows a tab of the left column and remembers it. Picked from
// the keyboard, the focus goes on to its lit item, as h puts it there.
function pickSideTab(page, id, focus) {
  prefs.sideTab = id;
  local.set('dejadiff:side-tab', id === 'files' ? null : id);
  renderSideTabs(page);
  const item = focus && sideLit(page.side);
  if (item) focusItem(item);
}

// showSideTab shows a tab of the left column, where it was scrolled to.
function showSideTab(page, id) {
  if (page.sideShown === id) return;
  if (page.sideShown) page.sideScroll[page.sideShown] = page.side.scrollTop;
  page.sideShown = id;
  page.tree.hidden = id !== 'files';
  page.timeline.hidden = id !== 'revs';
  page.side.scrollTop = page.sideScroll[id] || 0;
  revealSelected(page);
  showPushes(page);
}

// ROVING are the links of a list that share its one stop of Tab, the ones j
// and k step through: its files, its revisions and their commits, with the
// line that unfolds the unchanged ones, the members of a stack. Its other
// links, as "Whole pull request at r18" or "from here up", keep a stop each.
const ROVING = '.tree-list a, a.rev-main, .commits a, .commits-more, .tf-item';

// rove makes the links of a list one stop of Tab, the one with tabindex 0,
// and moves that stop to the link the focus goes to; the keys reach the
// others. The list of a big diff would take 2,000 presses of Tab to cross.
function rove(list) {
  list.addEventListener('focusin', (e) => {
    const a = e.target.closest?.(ROVING);
    if (!a || a.tabIndex === 0) return;
    list.querySelector(`:is(${ROVING})[tabindex="0"]`)?.setAttribute('tabindex', '-1');
    a.tabIndex = 0;
  });
}

// roveStop puts the Tab stop of a list just drawn on the link with the
// focus, else on lit, else on its first link.
function roveStop(list, lit) {
  const links = list.querySelectorAll(ROVING);
  for (const a of links) a.tabIndex = -1;
  const at = list.contains(document.activeElement) && document.activeElement.matches(ROVING) ? document.activeElement : lit || links[0];
  if (at) at.tabIndex = 0;
}

// day is the date of a push as the Revisions tab heads it, "Tue 27 Oct" in
// the order of the browser's language.
const day = (iso) => (Date.parse(iso) > 0 ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : '');
// clock is the time of a push: "16:57".
const clock = (iso) => (Date.parse(iso) > 0 ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');

// renderTimeline lists the revisions in the Revisions tab, oldest first, under
// the day of their push; the range compared is banded, and the revision on
// the right opens on its commits each time the selection changes.
function renderTimeline(page) {
  if (page.sel.stack) {
    renderStackTimeline(page);
    return;
  }
  const { pr, sel } = page;
  const revs = pr.revisions || [];
  const selKey = JSON.stringify(sel);
  const opening = page.opened !== selKey;
  if (opening) {
    page.opened = selKey;
    if (sel.rev || sel.to) page.openRevs.add(sel.rev || sel.to);
  }
  const compared = !sel.commit && !sel.empty;
  const banded = (r) => compared && r.n <= sel.to && (sel.from === 'base' || r.n >= sel.from);
  let prev = null;
  let lastDay = '';
  let inBand = false;
  const items = [];
  for (const r of revs) {
    // A day's heading inside the range keeps the band going.
    const d = day(r.at);
    if (d && d !== lastDay) items.push(el('li', { class: `day${inBand && banded(r) ? ' in-range' : ''}` }, d));
    lastDay = d || lastDay;
    inBand = banded(r);
    // A commit shown that the revision before had already unfolds them.
    if (opening && sel.commit && sel.rev === r.n && prev?.commits?.some((c) => c.sha === sel.commit)) page.openRevs.add(`${r.n}:all`);
    items.push(revItem(page, r, prev));
    if (!r.missing) prev = r;
  }
  const scroll = !page.timeline.hidden && page.side.scrollTop;
  keepFocus(page.timeline, () => page.timeline.replaceChildren(el('ol', { class: 'revs' }, items)));
  if (scroll !== false) page.side.scrollTop = scroll;
  roveStop(page.timeline, page.timeline.querySelector('.commits a.current') || page.timeline.querySelector('.is-to a.rev-main'));
  page.revealKey = selKey;
  revealSelected(page);
  showPushes(page);
}

// revealSelected scrolls the left column, and only it, to the revision or
// commit shown, clear of its tabs: once a selection, and only while the
// Revisions tab shows, so the first look at the tab finds it there.
function revealSelected(page) {
  if (page.timeline.hidden || page.revealed === page.revealKey) return;
  page.revealed = page.revealKey;
  const item = page.timeline.querySelector('.commits .current') || page.timeline.querySelector('.is-to');
  if (!item) return;
  const box = page.side.getBoundingClientRect();
  const top = box.top + page.sideTabs.offsetHeight;
  const r = item.getBoundingClientRect();
  if (r.top < top || r.bottom > Math.min(box.bottom, screenBottom())) {
    page.side.scrollTop += r.top - top - 60;
  }
}

// revItem is a revision of the Revisions tab: a line with its number, its
// kind and the time of its push, and, open, what the push changed, what the
// pull request held then and its commits.
function revItem(page, r, prev) {
  const { pr, sel } = page;
  const cls = ['rev', `kind-${r.kind}`];
  const compared = !sel.commit && !sel.empty;
  if (r.missing) cls.push('missing');
  if (compared && sel.to === r.n) cls.push('is-to');
  if (compared && sel.from === r.n) cls.push('is-from');
  // The band from the left revision (or the first) down to the right one.
  if (compared && r.n < sel.to && (sel.from === 'base' || r.n >= sel.from)) cls.push('in-range');
  if (r.missing) {
    return el('li', { class: cls.join(' ') }, el('div', { class: 'rev-line', title: `${short(r.sha)} is no longer on GitHub` },
      el('span', { class: 'rev-n' }, `r${r.n}`), el('span', { class: 'kind' }, 'no longer on GitHub')));
  }
  const commits = r.commits || [];
  const prevShas = new Set((prev?.commits || []).map((c) => c.sha));
  const unchanged = commits.filter((c) => prevShas.has(c.sha));
  const fresh = commits.length - unchanged.length;
  const side = compared && (sel.to === r.n ? 'Right side of the diff' : sel.from === r.n ? 'Left side of the diff' : '');
  const title = side || (prev ? `What changed from r${prev.n} to r${r.n}` : `The pull request at r${r.n}`);
  // The title gains what the push changed once the server says (showPushes).
  const main = el('a', {
    class: 'rev-main',
    href: prHash(pr, { from: prev ? prev.n : 'base', to: r.n }),
    title,
    'data-key': `r${r.n}`,
    'data-push': r.n,
    'data-title': title,
  },
    // The tick rides on the number, so it takes no room from the kind.
    el('span', { class: 'rev-n' }, `r${r.n}`,
      r.sha === pr.reviewed && [' ', el('span', { class: 'rev-tags', title: 'The revision you marked as reviewed' }, '✓')]),
    el('span', { class: 'kind', title: r.rebased ? `New merge base ${short(r.base)}` : null },
      [KIND_LABEL[r.kind] || r.kind, r.rebased && 'rebased'].filter(Boolean).join(', ')),
    el('time', { class: 'rev-when', datetime: r.at, title: when(r.at) }, clock(r.at)));
  const open = page.openRevs.has(r.n);
  const toggle = el('button', {
    class: 'rev-toggle',
    type: 'button',
    tabindex: '-1',
    'aria-expanded': String(open),
    'aria-label': `Commits of r${r.n}`,
    title: `Commits of r${r.n} (za)`,
    'data-key': `r${r.n}+`,
    onclick: () => {
      if (open) page.openRevs.delete(r.n);
      else page.openRevs.add(r.n);
      renderTimeline(page);
    },
  }, el('span', { class: 'chevron' }));
  // Stepping through a range by commit, the right revision's commits the
  // range brought stay in it, and each viewed wears a tick.
  const inRange = sel.range?.to === r.n ? new Set(rangeCommits(pr, sel.range).map((c) => c.sha)) : null;
  const commitItem = (c) => {
    const same = prevShas.has(c.sha);
    const seen = commitViewed(pr, c.sha);
    return el('li', {}, el('a', {
      class: [same && 'same', sel.commit === c.sha && sel.rev === r.n && 'current'].filter(Boolean).join(' '),
      href: inRange?.has(c.sha) ? rangeHash(pr, sel.range, c.sha) : prHash(pr, { commit: c.sha, rev: r.n }),
      'data-key': `r${r.n}@${c.sha}`,
      title: `${c.subject}\n${c.author}, ${when(c.date)}${same ? `\nunchanged since r${prev.n}` : ''}${seen ? '\nviewed' : ''}`,
    }, el('span', { class: 'dot' }), el('code', {}, short(c.sha)), el('span', { class: 'subj' }, c.subject),
      seen && el('span', { class: 'seen-tick', 'aria-label': 'viewed' }, '✓')));
  };
  // What the push brought comes first; the commits the revision before had
  // already fold behind one line under them, as the rest of a long history
  // would push the new ones out of sight. renderTimeline unfolds them when
  // the commit shown is one of them.
  const all = page.openRevs.has(`${r.n}:all`);
  const more = unchanged.length > 0 && el('li', {}, el('button', {
    class: 'commits-more',
    type: 'button',
    'aria-expanded': String(all),
    title: `The ${plural(unchanged.length, 'commit')} r${prev.n} already had`,
    'data-key': `r${r.n}=`,
    onclick: () => {
      if (all) page.openRevs.delete(`${r.n}:all`);
      else page.openRevs.add(`${r.n}:all`);
      renderTimeline(page);
    },
  }, el('span', { class: 'chevron' }), plural(unchanged.length, 'unchanged commit')));
  const detail = open && el('div', { class: 'rev-detail' },
    el('div', {}, el('code', {}, short(r.sha)), r.actor && r.actor !== pr.author && ` · by ${r.actor}`),
    el('div', {}, 'this push: ', el('span', { 'data-push': r.n }, '…')),
    el('div', {}, 'whole pull request: ', el('span', { class: 'add' }, `+${num(r.additions)}`), ' ', el('span', { class: 'del' }, `−${num(r.deletions)}`),
      ' · ', plural(r.files, 'file')),
    // Every commit new is said once: "3 commits, all new since r2". A rebase
    // gives every commit a new sha, so after one none is called new, as in
    // the Compare menu: the kind says it rebased, the range-diff which are.
    commits.length > 0 && el('div', {}, plural(commits.length, 'commit'),
      prev && !r.rebased && (fresh === commits.length ? `, ${fresh === 1 ? '' : 'all '}new since r${prev.n}` : `, ${num(fresh)} new since r${prev.n}`)),
    commits.length > 0 && el('ol', { class: 'commits' },
      commits.filter((c) => !prevShas.has(c.sha)).map(commitItem), more, all && unchanged.map(commitItem)),
    el('a', { class: 'rev-whole', href: prHash(pr, { from: 'base', to: r.n }), title: 'The whole pull request at this revision', 'data-key': `r${r.n}b` },
      `Whole pull request at r${r.n} ›`));
  // Its ⋯ copies how to check it out, from the mirror, where it stays.
  const revMenu = fixedPanel(menu({
    cls: 'rev-more',
    key: `r${r.n}:more`,
    title: `More for r${r.n}`,
    label: `More for r${r.n}`,
    summary: el('span', { class: 'dots', 'aria-hidden': 'true' }, '⋯'),
    panel: [el('button', {
      class: 'menu-item',
      type: 'button',
      'data-key': `r${r.n}:checkout`,
      title: `Copies a git command that checks out r${r.n}, ${short(r.sha)}, in your clone, from dejadiff's mirror, even once GitHub has dropped the commit`,
      onclick: () => {
        revMenu.close();
        copyCheckout(pr.owner, pr.repo, pr.number, r.sha, `r${r.n}`);
      },
    }, 'Copy checkout command')],
  }), 'right');
  revMenu.querySelector('summary').tabIndex = -1;
  return el('li', { class: cls.join(' ') }, el('div', { class: 'rev-line' }, main, revMenu, toggle), detail);
}

// What each push changed is its revision against the one before it that
// GitHub still has, the first one against its base, as the Revisions tab
// pairs them: so a push that only rebased the branch changes no file. The
// server computes it when asked and keeps nothing. pushStatsOf asks for it
// once for each view of the page, since hiding whitespace or comments
// counts other lines: fetchView keeps the answer with the diffs, and a sync that
// brings new revisions drops it.
const pushStatsOf = (page) => {
  const query = diffParams().toString();
  return fetchView(page.cache ||= new Map(), `${prPath(page.pr)}/pushes${query ? `?${query}` : ''}`);
};

// showPushes writes what each push changed where the page shows it: in the
// Compare menu's history and its Latest push preset, and in the Revisions
// tab's lines and their titles. It asks only while the menu is open or the
// tab shows, as it costs a diff a push, and writes in place: drawing the
// bar again would close the menu.
function showPushes(page) {
  if (current !== page || !page.sel || page.sel.stack) return;
  if (page.timeline.hidden && !page.bar.querySelector('details.compare[open]')) return;
  const got = pushStatsOf(page);
  if (!got.then) {
    fillPushes(page, got);
    return;
  }
  fillPushes(page, null);
  if (page.pushesAsked === got) return;
  page.pushesAsked = got;
  got.then(() => showPushes(page), (err) => current === page && page.pushesAsked === got && fillPushes(page, null, err));
}

// fillPushes writes stats, what each push changed, into the places that
// wait for it ([data-push]): "…" while it is on its way, and "could not
// compute", why in the title, when asking failed or for a push the server
// could not compare.
function fillPushes(page, stats, err) {
  const by = new Map((stats || []).map((p) => [p.n, p]));
  for (const x of [...page.bar.querySelectorAll('[data-push]'), ...page.timeline.querySelectorAll('[data-push]')]) {
    const p = by.get(Number(x.dataset.push));
    const known = p && !p.missing && !p.error;
    if (x.matches('.rev-main')) {
      x.title = known ? `${x.dataset.title}\nThis push: ${pushSummary(page.pr, p).textContent}` : x.dataset.title;
      continue;
    }
    const size = x.dataset.as === 'size';
    const why = err?.message || p?.error;
    const what = why ? el('span', { class: 'error', title: why }, 'could not compute')
      : !stats ? '…'
        : known && (size ? pushSize(p) : pushSummary(page.pr, p));
    x.replaceChildren(...[size && what && ' · ', what].filter(Boolean));
  }
}

// pushSummary says what push p changed: "+186 −84 · 4 files", and how many
// files did not replay cleanly onto a new base; or, when it changed no file,
// that it changed no content: the push's kind beside it says it rebased, and
// onto what is in the title. With Hide comments, a push whose files all
// changed nothing but comments says so instead, and the title of one with
// other changes counts the files left out.
function pushSummary(pr, p) {
  const what = p.from ? `what changed from r${p.from} to r${p.n}` : `r${p.n} against its base`;
  const comments = p.commentOnly > 0 && `Hide comments leaves out ${plural(p.commentOnly, 'file')} that change nothing but comments: :set comments shows them`;
  if (p.files === 0 && comments) {
    return el('span', { class: 'push-none', title: `${p.from ? `From r${p.from} to r${p.n}` : `r${p.n} against its base`} changed comments alone.\n${comments}` },
      'comments only');
  }
  if (p.files === 0) {
    const title = p.rebased ? `Only rebased onto ${short(revByN(pr, p.n)?.base)}: going from r${p.from} to r${p.n} changed no content`
      : `No file differs between ${p.from ? `r${p.from}` : 'the base'} and r${p.n}`;
    return el('span', { class: 'push-none', title }, p.rebased ? 'no change in content' : 'no file changes');
  }
  const conflicts = p.conflicts > 0 && `${plural(p.conflicts, 'file')} did not replay cleanly onto the new base`;
  return el('span', { title: [p.effort?.level && effortTitle(p.effort, what), conflicts, comments].filter(Boolean).join('\n') },
    el('span', { class: 'add' }, `+${num(p.additions)}`), ' ', el('span', { class: 'del' }, `−${num(p.deletions)}`), ' · ', plural(p.files, 'file'),
    conflicts && [' · ', el('span', { class: 'push-conflicts' }, plural(p.conflicts, 'conflict'))]);
}

// pushSize is how big push p is, for the Latest push preset: "4 files · M ~45 min".
function pushSize(p) {
  if (p.files === 0) return p.commentOnly > 0 ? 'comments only' : p.rebased ? 'only rebased' : 'no file changes';
  return [plural(p.files, 'file'), effortBrief(p.effort)].filter(Boolean).join(' · ');
}

// renderBar draws the bar over the diff, the focus staying on the control it
// was on. Drawing it would close a menu of it the reader opened, so it waits
// for the menu to close (barMenu), as do the header's.
function renderBar(page) {
  if (page.bar.querySelector('details[open]')) {
    page.barStale = true;
    return;
  }
  page.barStale = false;
  keepFocus(page.bar, () => drawBar(page));
}

// barMenu has a menu of the bar draw the bar once it closes, when a redraw
// waited for it.
function barMenu(page, box) {
  box.addEventListener('toggle', () => !box.open && page.barStale && renderBar(page));
  return box;
}

// fixedPanel opens the panel of a menu of the bar fixed to the window, under
// its button, so that it stays inside the window and scrolls within: placed
// from the button as it opens, at its left edge or its right (align), kept
// 16px inside the window, and placed again while it is open as the window
// scrolls or resizes, or a box around it does, as the left column does under
// the menu of the saved file filters. Drawing the diff again scrolls the
// window, and the View menu stays open through it. before builds what the
// panel shows.
function fixedPanel(box, align, before) {
  const summary = box.querySelector(':scope > summary');
  const panel = box.querySelector(':scope > .picker-panel');
  panel.classList.add('fixed');
  const place = () => {
    const r = summary.getBoundingClientRect();
    const top = r.bottom + 4;
    const width = panel.offsetWidth;
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.max(16, Math.min(align === 'right' ? r.right - width : r.left, innerWidth - width - 16))}px`;
    panel.style.maxHeight = `${screenBottom() - top - 8}px`;
  };
  // It opens placed, rather than where the bar would put it for a frame.
  // When the panel would have too little room under the bar, as while the
  // left column stacks above it on a narrow window, the bar first goes up
  // to where it sticks.
  box.show = () => {
    before?.();
    box.open = true;
    const bar = box.closest('.bar');
    if (bar && screenBottom() - summary.getBoundingClientRect().bottom < Math.min(panel.scrollHeight, innerHeight / 2)) {
      window.scrollBy(0, bar.getBoundingClientRect().top - (stickyOffset() - bar.offsetHeight));
    }
    place();
  };
  summary.addEventListener('click', (e) => {
    e.preventDefault();
    if (box.open) box.open = false;
    else box.show();
  });
  // A scroll does not bubble: the window hears the boxes' as they go down.
  box.addEventListener('toggle', () => {
    for (const type of ['scroll', 'resize']) {
      if (box.open) window.addEventListener(type, place, { passive: true, capture: true });
      else window.removeEventListener(type, place, { capture: true });
    }
  });
  return box;
}

// newCommits are the commits of revision to that revision from does not
// have: new, or rewritten by a rebase.
function newCommits(from, to) {
  const before = new Set((from?.commits || []).map((c) => c.sha));
  return (to?.commits || []).filter((c) => !before.has(c.sha));
}

// commitRange is the range of pushes from and to name, as the URL has them,
// when it is one to step through commit by commit: to a revision GitHub
// still has, from an older one or the base. Null otherwise.
function commitRange(pr, from, to) {
  const revs = available(pr);
  const right = revs.find((r) => String(r.n) === to);
  if (!right) return null;
  if (from === 'base') return { from: 'base', to: right.n };
  const left = revs.find((r) => String(r.n) === from && r.n < right.n);
  return left ? { from: left.n, to: right.n } : null;
}

// rangeCommits are the commits a range of pushes brought, oldest first: the
// right revision's that the left one does not have, all of them from the
// base. A rebase rewrites every commit, so after one they all count.
const rangeCommits = (pr, range) => newCommits(range.from === 'base' ? null : revByN(pr, range.from), revByN(pr, range.to));

const commitViewed = (pr, sha) => Boolean(pr.viewedCommits?.includes(sha));

// rangeHash is the address of commit sha stepped through in range.
const rangeHash = (pr, range, sha) => prHash(pr, { commit: sha, from: range.from, to: range.to });

// firstUnviewed is the first commit of range not marked viewed, else its
// first: where stepping through the range starts.
function firstUnviewed(pr, range) {
  const commits = rangeCommits(pr, range);
  return commits.find((c) => !commitViewed(pr, c.sha)) || commits[0];
}

// markCommitViewed marks commit sha viewed, or clears its mark, and draws
// the bar and the revisions again with it. With next, a commit marked goes
// on to the next one of the range not viewed yet.
async function markCommitViewed(page, sha, on, next = false) {
  try {
    page.pr = await api(`${prPath(page.pr)}/commits/${sha}/viewed`, { method: 'POST', body: { viewed: on } });
  } catch (err) {
    say(`Could not mark ${short(sha)} viewed: ${err.message}`, true);
    return;
  }
  if (current !== page) return;
  const { range } = page.sel;
  if (next && on && range) {
    const commits = rangeCommits(page.pr, range);
    const i = commits.findIndex((c) => c.sha === sha);
    const after = [...commits.slice(i + 1), ...commits.slice(0, i)].find((c) => !commitViewed(page.pr, c.sha));
    if (after) {
      location.hash = rangeHash(page.pr, range, after.sha);
      return;
    }
    say(`All ${plural(commits.length, 'commit')} of ${revName(range.from)}→${revName(range.to)} viewed`);
  }
  renderTimeline(page);
  renderBar(page);
}

// toggleCommitViewed is V: in a commit stepped through as one of a range's,
// it marks the commit viewed and goes on to the next one not viewed yet,
// or clears the mark.
function toggleCommitViewed() {
  const page = current;
  const sel = page?.sel;
  if (!sel?.commit || !sel.range) {
    say('Step through a range by commit (the By commit tab) to mark commits viewed', true);
    return;
  }
  const on = !commitViewed(page.pr, sel.commit);
  markCommitViewed(page, sel.commit, on, on);
}

// barEnd holds the end of the bar, View and the buttons after it, which
// keep to the right as one when the bar wraps, while what comes before them
// keeps to the left.
const barEnd = (...items) => el('div', { class: 'bar-end' }, nextLink(current), ...items);

// drawBar draws the bar of what the page shows: two revisions compared, a
// commit, the whole stack, or nothing left to show. Each but the stack's
// has Submit review: the diff of a stack takes no comments.
function drawBar(page) {
  const { pr, sel } = page;
  drawRevStrip(page);
  const view = viewMenu(page);
  page.reviewButton = null;
  if (sel.stack) {
    renderStackBar(page, view);
    return;
  }
  if (sel.empty) {
    page.bar.replaceChildren(barEnd(view, aiButton(page), reviewButton(page)));
    return;
  }
  if (sel.commit && sel.range) {
    drawRangeCommitBar(page, view);
    return;
  }
  if (sel.commit) {
    const rev = revByN(pr, sel.rev);
    const commits = rev?.commits || [];
    const i = commits.findIndex((c) => c.sha === sel.commit);
    const nav = (j, label) => (j >= 0 && j < commits.length
      ? el('a', { class: 'btn ctl', href: prHash(pr, { commit: commits[j].sha, rev: rev.n }), title: j < i ? 'Previous commit (K)' : 'Next commit (J)', 'data-key': label }, label)
      : el('span', { class: 'btn ctl disabled' }, label));
    // Going back and stepping through the commits only moves the view: they
    // are ghosts, which leaves Submit review the one that changes GitHub.
    page.bar.replaceChildren(
      el('a', { class: 'btn ctl', href: prHash(pr, rev ? { to: rev.n } : {}), 'data-key': 'revisions', title: 'Back to the revisions (-)' }, '← Revisions'),
      el('span', { class: 'bar-title' }, rev ? `r${rev.n} · commit ${i + 1} of ${commits.length}` : 'Commit'),
      nav(i - 1, '‹ Prev'), nav(i + 1, 'Next ›'),
      barEnd(view, aiButton(page), reviewButton(page)));
    return;
  }
  const to = revByN(pr, sel.to);
  const from = sel.from === 'base' ? null : revByN(pr, sel.from);
  // A tab that does not apply is no link, so the keyboard skips it too.
  // Commits counts the commits of the right side, as the Changes tab its
  // files, but merges, which the range-diff leaves out: which are new only
  // the range-diff tells, since a rebase gives every commit a new sha, and
  // its line over the commits says it.
  const tabs = el('nav', { class: 'tabs', 'aria-label': 'What the diff shows' },
    el('a', {
      class: `tab${sel.tab === 'files' ? ' on' : ''}`,
      href: prHash(pr, { from: sel.from, to: sel.to }),
      'aria-current': sel.tab === 'files' ? 'page' : null,
      title: 'The files changed (gt)',
      'data-key': 'files',
    }, 'Changes', sel.tab === 'files' && page.fileCount != null && el('span', { class: 'n' }, num(page.fileCount))),
    el('a', {
      class: `tab${sel.tab === 'commits' ? ' on' : ''}${from ? '' : ' disabled'}`,
      href: from ? prHash(pr, { from: sel.from, to: sel.to, tab: 'commits' }) : null,
      'aria-current': sel.tab === 'commits' ? 'page' : null,
      title: from ? 'Pair the commits of both revisions and show how each one changed, as git range-diff does (gt)'
        : 'Commits pairs the commits of two revisions: compare with a revision, not with the base',
      'data-key': 'commits',
    }, 'Commits', from && el('span', { class: 'n' }, num((to.commits || []).filter((c) => !c.merge).length))),
    byCommitTab(page),
    // Base is there only across a rebase: without one the base brought nothing.
    from && rebasedPair(pr, from.n, to.n) && el('a', {
      class: `tab${sel.tab === 'base' ? ' on' : ''}`,
      href: prHash(pr, { from: sel.from, to: sel.to, tab: 'base' }),
      'aria-current': sel.tab === 'base' ? 'page' : null,
      title: `What the base branch brought, between the merge bases of r${from.n} and r${to.n}, to the files the pull request changes (gt)`,
      'data-key': 'base',
    }, 'Base', sel.tab === 'base' && page.fileCount != null && el('span', { class: 'n' }, num(page.fileCount))));
  page.bar.replaceChildren(compareMenu(page), tabs, barEnd(view, aiButton(page), reviewButton(page), markButton(page, to)));
}

// markButton marks revision to reviewed, or clears the mark it has.
function markButton(page, to) {
  const reviewed = to.sha === page.pr.reviewed;
  return el('button', {
    class: reviewed ? 'btn toggle on' : 'btn primary',
    'data-key': 'mark',
    title: reviewed ? 'Click to clear the mark' : 'From now on, dejadiff opens the changes since this revision (:w)',
    onclick: () => markReviewed(page, reviewed ? '' : to.sha),
  }, reviewed ? `✓ r${to.n} reviewed` : `Mark r${to.n} reviewed`);
}

// byCommitTab steps through the commits the range compared brought, one by
// one, from the first not viewed yet. It counts the ones viewed.
function byCommitTab(page) {
  const { pr, sel } = page;
  const range = { from: sel.from, to: sel.to };
  const commits = rangeCommits(pr, range);
  const viewed = commits.filter((c) => commitViewed(pr, c.sha)).length;
  const start = firstUnviewed(pr, range);
  return el('a', {
    class: `tab${start ? '' : ' disabled'}`,
    href: start ? rangeHash(pr, range, start.sha) : null,
    title: start ? `Step through the ${plural(commits.length, 'commit')} ${revName(sel.from)}→${revName(sel.to)} brought, one by one, and mark each viewed (gt)`
      : 'No commit is new in this range',
    'data-key': 'bycommit',
  }, 'By commit', start && el('span', { class: 'n' }, `${num(viewed)}/${num(commits.length)}`));
}

// drawRangeCommitBar draws the bar of a commit stepped through as one of a
// range's: back to the range, which commit of how many, the commits before
// and after it in the range, and its Viewed. Once every commit of the range
// is viewed, the bar offers to mark the range's right revision reviewed.
function drawRangeCommitBar(page, view) {
  const { pr, sel } = page;
  const { range } = sel;
  const commits = rangeCommits(pr, range);
  const i = commits.findIndex((c) => c.sha === sel.commit);
  const name = `${revName(range.from)}→${revName(range.to)}`;
  const nav = (j, label) => (j >= 0 && j < commits.length
    ? el('a', { class: 'btn ctl', href: rangeHash(pr, range, commits[j].sha), title: j < i ? 'Previous commit (K)' : 'Next commit (J)', 'data-key': label }, label)
    : el('span', { class: 'btn ctl disabled' }, label));
  const viewed = commitViewed(pr, sel.commit);
  const count = commits.filter((c) => commitViewed(pr, c.sha)).length;
  const box = el('button', {
    class: viewed ? 'btn toggle on' : 'btn',
    'data-key': 'commit-viewed',
    title: viewed ? 'Click to clear the mark (V)' : 'Mark this commit viewed and go on to the next one not viewed (V)',
    onclick: () => markCommitViewed(page, sel.commit, !viewed, !viewed),
  }, viewed ? '✓ Commit viewed' : 'Mark commit viewed');
  page.bar.replaceChildren(
    el('a', { class: 'btn ctl', href: prHash(pr, { from: range.from, to: range.to }), 'data-key': 'revisions', title: `Back to the diff of ${name} (-)` }, `← ${name}`),
    el('span', { class: 'bar-title' }, `${name} · commit ${i + 1} of ${commits.length}`),
    nav(i - 1, '‹ Prev'), nav(i + 1, 'Next ›'),
    el('span', { class: 'bar-count', title: 'Commits of the range marked viewed' }, `${num(count)}/${num(commits.length)} viewed`),
    barEnd(view, aiButton(page), reviewButton(page), box, count === commits.length && markButton(page, revByN(pr, range.to))));
}

// drawRevStrip draws the revisions as points on a line under the header,
// the base first, and the two compared joined by a band, so what the diff
// shows reads at a glance. A click on a point shows what that push changed,
// from the revision before it; a drag from one point to another compares
// the two, and a click with Shift moves the left end only. The revision you
// marked as reviewed says so under it. It shows only while two revisions or
// a revision and its base are compared, and there are at least two.
function drawRevStrip(page) {
  const { pr, sel } = page;
  const revs = pr.revisions || [];
  if (sel.stack || sel.commit || sel.empty || revs.length < 2) {
    page.revStrip.replaceChildren();
    return;
  }
  const go = (from, to) => {
    if (from !== sel.from || to !== sel.to) location.hash = prHash(pr, { from, to, tab: keptTab(sel, from) });
  };
  // The revision a click on r shows from: the one before it GitHub still has.
  const before = (n) => available(pr).findLast((r) => r.n < n)?.n ?? 'base';
  const pos = (n) => (n === 'base' ? 0 : revs.findIndex((r) => r.n === n) + 1);
  const at = (n) => `${(100 * pos(n)) / revs.length}%`;
  let drag = null;
  let dragged = false; // the click a drag ends with picks nothing
  const pick = (n, e) => {
    if (n === 'base') go('base', sel.to);
    else if (e.shiftKey) go(n < sel.to ? n : 'base', sel.to);
    else go(before(n), n);
  };
  const point = (n, r) => {
    const reviewed = r && r.sha === pr.reviewed;
    const label = n === 'base' ? 'base' : `r${n}`;
    const kind = !r ? short(revByN(pr, sel.to)?.base || revs[0].base) : r.missing ? 'gone' : [KIND_LABEL[r.kind] || r.kind, r.rebased && 'rebased'].filter(Boolean).join(', ');
    const end = n === sel.to || n === sel.from;
    const b = el('button', {
      type: 'button',
      class: `rs-point${end ? ' end' : ''}${reviewed ? ' reviewed' : ''}`,
      style: `left: ${at(n)}`,
      disabled: r?.missing || null,
      title: n === 'base' ? 'Compare with the base' : `${label}: ${kind}${reviewed ? '; you reviewed it' : ''}. Click for what it changed, drag to another to compare, Shift-click to compare from it`,
      'aria-label': n === 'base' ? 'Compare with the base' : `${label}, ${kind}${reviewed ? ', you reviewed it' : ''}`,
      'aria-pressed': String(end),
      onclick: (e) => !dragged && pick(n, e),
    }, el('i', { 'aria-hidden': 'true' }), el('b', {}, label), el('span', { class: 'rs-kind' }, reviewed ? 'your review' : kind));
    b.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && !b.disabled) drag = { from: n, to: n };
    });
    b.addEventListener('pointerenter', () => {
      if (!drag || b.disabled) return;
      drag.to = n;
      paint(drag.from, drag.to);
    });
    return b;
  };
  const band = el('span', { class: 'rs-band', 'aria-hidden': 'true' });
  const paint = (a, b) => {
    const [lo, hi] = pos(a) <= pos(b) ? [a, b] : [b, a];
    band.style.left = at(lo);
    band.style.width = `${(100 * (pos(hi) - pos(lo))) / revs.length}%`;
  };
  paint(sel.from, sel.to);
  const line = el('div', { class: 'rs-line' }, el('span', { class: 'rs-rail', 'aria-hidden': 'true' }), band,
    point('base', null), revs.map((r) => point(r.n, r)));
  // A drag ends wherever the button goes up: on another point it compares
  // the two, older on the left; elsewhere it puts the band back.
  line.addEventListener('pointerup', () => {
    const d = drag;
    drag = null;
    if (!d || d.from === d.to) return;
    dragged = true;
    setTimeout(() => {
      dragged = false;
    });
    const [lo, hi] = pos(d.from) <= pos(d.to) ? [d.from, d.to] : [d.to, d.from];
    if (hi !== 'base') go(lo, hi);
  });
  line.addEventListener('pointerleave', () => {
    if (!drag) return;
    drag = null;
    paint(sel.from, sel.to);
  });
  page.revStrip.replaceChildren(el('nav', { class: 'rev-strip', 'aria-label': 'Revisions compared' },
    el('span', { class: 'rs-head' }, 'Revisions'), line));
}

// reviewButton is the bar's Submit review, which opens the review dialog,
// with how many drafts wait in it. The bar is built before it shows, so the
// button shows the count itself.
function reviewButton(page) {
  page.reviewButton = el('button', {
    class: 'btn review',
    type: 'button',
    'data-key': 'review',
    title: 'Look over your review, its comments, text and verdict, and post it to GitHub',
    onclick: () => openReview(page),
  });
  showDraftCount(page);
  return page.reviewButton;
}

// showDraftCount shows on the bar's Submit review how many drafts the review
// holds, in place: drawing the bar again would close a menu of it the reader
// opened. The bar of a stack has no such button.
function showDraftCount(page) {
  const button = page.reviewButton;
  if (!button) return;
  const n = draftsOf(page.pr).length;
  button.replaceChildren(...countSummary('Submit review', n));
  button.setAttribute('aria-label', n ? `Submit review, ${plural(n, 'draft')}` : 'Submit review');
}

// showFileCount puts how many files the diff has on the Changes (or Base)
// and Files tabs, the bar's and the left column's, once the diff is loaded;
// null takes it off.
function showFileCount(page, n) {
  page.fileCount = n;
  const bar = page.sel?.tab === 'base' ? 'base' : 'files';
  for (const tab of [page.bar.querySelector(`[data-key="${bar}"]`), page.sideTabs.querySelector('[data-key="side:files"]')]) {
    tab?.querySelector('.n')?.remove();
    if (tab && n != null) tab.append(el('span', { class: 'n' }, num(n)));
  }
}

// viewMenu is the bar's View menu: the layout, whitespace, the review
// threads, how the files are grouped and the diff engine. Its controls apply
// at once and the menu stays open: update shows what is in use in place
// (updateView), and its button wears a dot while any of them is not the
// default. The groupings live here rather than over the file tree, where
// they cost two rows before the first file for a choice made once; each is
// off, its title saying why, while the diff shown has nothing it groups
// (page.groupable, which diffView sets).
function viewMenu(page) {
  const seg = (buttons) => el('div', { class: 'seg' }, buttons.map(([key, text, onclick]) => el('button', { class: 'btn small', type: 'button', 'data-key': key, onclick }, text)));
  const layout = seg([['unified', 'Unified', () => setSplit(page, false)], ['split', 'Split', () => setSplit(page, true)]]);
  const ws = el('input', { type: 'checkbox', 'data-key': 'ws', onchange: (e) => setWs(page, e.target.checked) });
  const comments = el('input', { type: 'checkbox', 'data-key': 'nocomments', onchange: (e) => setHideComments(page, e.target.checked) });
  const algo = seg(ALGORITHMS.map(([name, text]) => [`algo:${name}`, text, () => setAlgo(page, name)]));
  const engine = seg(ENGINES.map(([name, text]) => [`engine:${name}`, text, () => setEngine(page, name)]));
  const threads = seg(THREAD_MODES.map(([mode, text]) => [`threads:${mode}`, text, () => setThreads(page, mode)]));
  const bots = el('input', { type: 'checkbox', 'data-key': 'bots', onchange: (e) => setBots(page, e.target.checked) });
  const owners = el('input', { type: 'checkbox', 'data-key': 'tree:owners', onchange: (e) => setOwnersInPlace(page, !e.target.checked) });
  const generated = el('input', { type: 'checkbox', 'data-key': 'tree:generated', onchange: (e) => setGenInPlace(page, !e.target.checked) });
  const autonext = el('input', { type: 'checkbox', 'data-key': 'autonext', onchange: (e) => setAutonext(page, e.target.checked) });
  const editor = seg(EDITORS.map(([name, text]) => [`editor:${name}`, text, () => {
    prefs.editor = name;
    updateView(page);
  }]));
  const template = el('input', {
    type: 'text',
    class: 'editor-template',
    'data-key': 'editor-template',
    'aria-label': 'Link of the Custom editor',
    placeholder: 'myeditor://open?file={path}&line={line}',
    spellcheck: 'false',
    value: prefs.editorTemplate,
    onchange: (e) => {
      prefs.editorTemplate = e.target.value.trim();
    },
  });
  // A row's sub-line is the :set command that does the same, in the code
  // face, so it reads as something to type rather than one more sentence to
  // read; what the row means beyond its label is in its title.
  const row = (tag, label, set, control, title) => el(tag, { class: 'view-row', title },
    el('span', { class: 'view-label' }, label, set && el('code', { class: 'ex' }, `:set ${set}`)), control);
  const commentsRow = row('label', 'Hide comment changes', 'nocomments', comments);
  const ownersRow = row('label', 'Group files by code owner', 'nogroupowners', owners);
  const generatedRow = row('label', 'Group generated files last', 'nogroupgen', generated);
  const templateRow = row('label', 'Custom link', null, template, 'The link that opens a line: {path} is the file in your clone, {line} the line');
  const dot = el('span', { class: 'dot', title: 'Something differs from the default' });
  const box = fixedPanel(barMenu(page, menu({
    cls: 'view',
    key: 'view',
    title: 'Layout, whitespace, comments, review threads, grouping of the files, diff engine and algorithm, editor',
    summary: [el('span', { class: 'sliders', 'aria-hidden': 'true' }), 'View', dot],
    panel: [row('div', 'Layout', 'split', layout),
      row('label', 'Hide whitespace changes', 'ws', ws),
      commentsRow,
      row('div', 'Review threads', 'threads=all', threads, 'Open shows the open threads, each file counting the resolved ones it leaves out; All shows the resolved ones too, folded to a line; None hides them'),
      row('label', 'Show threads by bots', 'nobots', bots, 'Off, the files leave out the threads only apps wrote, as Copilot’s reviewer'),
      ownersRow,
      generatedRow,
      row('label', 'Go to the next file not viewed after Viewed', 'autonext', autonext,
        'Ticking Viewed, with v or its box, goes on to the next file not ticked, as ]u does'),
      row('div', 'Diff engine', 'engine=difftastic', engine, 'difftastic and delta render each file on the server'),
      row('div', 'Diff algorithm', 'algo=histogram', algo, 'How git pairs the lines of a file. Histogram anchors on lines that are rare in it, such as a signature, rather than on braces and blank lines, so a block that moved or grew reads as one. difftastic pairs lines its own way'),
      row('div', 'Editor', null, editor, 'Where Open in editor and go open a line, in the local clone set from the ⋯ menu'),
      templateRow,
      el('p', { class: 'picker-foot' }, 'Remembered in this browser.')],
  })), 'right');
  box.update = () => {
    for (const b of layout.children) {
      const on = (b.dataset.key === 'split') === prefs.split;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    ws.checked = prefs.ws;
    // difftastic diffs the files on its own: the comments stay, and the box
    // shows off while it draws them.
    const difft = prefs.engine === 'difftastic';
    comments.checked = hidesComments(prefStore.get());
    comments.disabled = difft;
    commentsRow.title = difft ? 'difftastic diffs the files on its own, comments and all: pick another engine to hide them'
      : 'Leaves out the changes made only to comments and blank lines, by the comment style of each file’s extension, from the files, their counts, the effort, moved code and the search; '
        + 'the comment lines of a hunk that changes code too are dimmed';
    for (const b of threads.children) {
      const on = b.dataset.key === `threads:${prefs.threads}`;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    bots.checked = prefs.bots;
    bots.disabled = prefs.threads === 'none';
    owners.checked = !prefs.ownersInPlace;
    generated.checked = !prefs.genInPlace;
    autonext.checked = prefs.autonext;
    const { codeowners, generated: gen } = page.groupable || {};
    owners.disabled = !codeowners;
    ownersRow.title = codeowners ? `Grouped, the files come by code owner, as ${codeowners} says, yours first, in the tree and in the diff`
      : `This diff has no code owners: the base branch has no CODEOWNERS file (${CODEOWNERS_PLACES})`;
    generated.disabled = !gen;
    generatedRow.title = gen ? `This diff has ${plural(gen, 'generated file')}: grouped, they come last${codeowners && !prefs.ownersInPlace ? ' of their owners’ group' : ''}, in the tree and in the diff`
      : 'This diff has no generated files';
    for (const [i, [name]] of ENGINES.entries()) {
      const b = engine.children[i];
      b.classList.toggle('on', prefs.engine === name);
      b.setAttribute('aria-pressed', String(prefs.engine === name));
      b.disabled = !engines[name];
      if (engines[name]) b.removeAttribute('title');
      else b.title = `${ENGINE_COMMANDS[name]} is not installed`;
    }
    for (const b of algo.children) {
      const on = b.dataset.key === `algo:${prefs.algo}`;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    for (const b of editor.children) {
      const on = b.dataset.key === `editor:${prefs.editor}`;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    templateRow.hidden = prefs.editor !== 'custom';
    dot.hidden = !prefs.split && !prefs.ws && !prefs.hideComments && prefs.algo === 'myers' && prefs.engine === 'builtin' && prefs.threads === 'open' && prefs.bots
      && !prefs.ownersInPlace && !prefs.genInPlace && !prefs.autonext;
  };
  box.update();
  page.viewMenu = box;
  return box;
}

// updateView shows the layout, whitespace, threads, groupings and engine in
// use in the View menu, open or not: drawing the bar again would close it.
const updateView = (page) => page?.viewMenu?.update();

// presets are the comparisons the Compare menu offers, in its order: since
// your review, the latest push, since you last looked before this visit, and
// the whole pull request, each to the latest revision. One that does not
// apply says why. The latest push is sized by what that push changed (push),
// which the menu fills in once the server has it.
function presets(page) {
  const { pr } = page;
  const revs = available(pr);
  const latest = revs.at(-1);
  if (!latest) return [];
  const preset = (key, name, from, why, size, push) => ({ key, name, from: why ? null : from, to: latest.n, disabled: Boolean(why), reason: why, size, push });
  const reviewed = reviewedRev(pr);
  const seenHead = page.lastSeen?.head;
  const seen = seenHead && revs.findLast((r) => r.sha === seenHead);
  return [
    preset('review', 'Since your review', reviewed?.n,
      !pr.reviewed ? 'No revision marked reviewed yet'
        : !reviewed ? 'The revision you reviewed is no longer on GitHub'
          : reviewed === latest ? 'You reviewed the latest revision' : '',
      sinceHolds(pr) && effortBrief(pr.sinceReview)),
    preset('latest', 'Latest push', revs.at(-2)?.n ?? 'base', '', null, latest.n),
    preset('seen', 'Since you last looked', seen?.n,
      !seenHead ? 'First visit: nothing to compare with'
        : !seen ? 'The revision you last looked at is no longer on GitHub'
          : seen === latest ? 'Nothing pushed since you last looked' : ''),
    preset('whole', 'Whole pull request', 'base', '', [plural(latest.files, 'file'), effortBrief(latest.effort)].filter(Boolean).join(' · ')),
  ];
}

// selectionName is the name of the first preset that compares what sel
// does, if one does.
const selectionName = (all, sel) => all.find((p) => !p.disabled && p.from === sel.from && p.to === sel.to)?.name;

const revName = (n) => (n === 'base' ? 'base' : `r${n}`);

// compareMenu is the Compare control of the bar. Its button names the two
// revisions compared and the preset they make; its panel offers the presets
// and the history of pushes, newest first, to pick a left side (From) and a
// right one (To), the From only older than the To. What each push changed
// fills in as it opens (showPushes). The page's keys do not run in a menu,
// so it reads its own: j and k move up and down a column, f and t tick From
// and To in the row with the focus, Enter compares, Escape and c close it.
// Comparing closes it first, so the bar draws the new one.
function compareMenu(page) {
  const { pr, sel } = page;
  const all = presets(page);
  const name = selectionName(all, sel);
  const summary = el('summary', { class: 'btn ctl', 'data-key': 'compare', title: 'Pick the revisions to compare (c)' },
    el('span', { class: 'muted verb' }, 'Compare'), el('b', {}, revName(sel.from)), el('span', { class: 'arrow' }, '→'), el('b', {}, revName(sel.to)),
    name && el('span', { class: 'named' }, ` · ${name}`));
  const panel = el('div', { class: 'picker-panel panel compare-pop' });
  const box = barMenu(page, el('details', { class: 'picker compare' }, summary, panel));
  box.close = () => {
    box.open = false;
    summary.focus();
  };
  const apply = (from, to) => {
    box.close();
    location.hash = prHash(pr, { from, to, tab: keptTab(sel, from) });
  };
  // pick is what the radios say, and show draws it: the From radios of the
  // To row and newer ones off, the range banded, the preset it makes lit,
  // the Compare button.
  let pick = { from: sel.from, to: sel.to };
  const avail = available(pr);
  const before = (n) => avail[avail.findIndex((r) => r.n === n) - 1]?.n ?? 'base';
  let rows = [];
  let presetButtons = [];
  let go = null;
  let baseNote = null;
  const show = () => {
    for (const { n, tr, from, to } of rows) {
      if (from) {
        from.disabled = n !== 'base' && n >= pick.to;
        from.checked = n === pick.from;
      }
      if (to) to.checked = n === pick.to;
      tr.classList.toggle('in-range', n === 'base' ? pick.from === 'base' : n <= pick.to && (pick.from === 'base' || n >= pick.from));
    }
    const lit = selectionName(all, pick);
    for (const [b, p] of presetButtons) b.classList.toggle('on', p.name === lit);
    go.textContent = `Compare ${revName(pick.from)} → ${revName(pick.to)}`;
    go.disabled = pick.from === sel.from && pick.to === sel.to;
    baseNote.textContent = `${pr.baseRef} at ${short(revByN(pr, pick.to)?.base)}`;
  };
  const radio = (side, n, label, disabled) => el('input', { type: 'radio', name: side, value: n, 'data-key': `${side}:${revName(n)}`, 'aria-label': label, disabled });
  const build = () => {
    if (panel.childElementCount) return;
    // Who pushed is cut first when the menu is narrow, so the title names them too.
    const pushed = (r) => {
      const by = r.actor && r.actor !== pr.author && r.actor;
      return el('td', { class: 'h-when', title: [when(r.at), by && `Pushed by ${by}`].filter(Boolean).join('\n') },
        `${day(r.at)} ${clock(r.at)}`, by && ` · by ${by}`);
    };
    rows = [...(pr.revisions || [])].reverse().map((r, i, newest) => {
      // A revision GitHub no longer has cannot be compared: its row stays,
      // its radios off for good, out of what show turns on. What its push
      // changed says why, in the column a phone keeps.
      if (r.missing) {
        return { n: r.n, tr: el('tr', { class: 'missing' },
          el('td', { class: 'h-pick' }, radio('from', r.n, `From r${r.n}`, true)), el('td', { class: 'h-pick' }, radio('to', r.n, `To r${r.n}`, true)),
          el('td', { class: 'h-rev' }, `r${r.n}`), el('td', { class: 'h-kind' }, KIND_LABEL[r.kind] || r.kind),
          el('td', { class: 'h-push' }, 'no longer on GitHub'), el('td', { class: 'h-commits' }), pushed(r),
          el('td', { class: 'h-sha' }, el('code', {}, short(r.sha)))) };
      }
      const prev = newest.slice(i + 1).find((x) => !x.missing);
      // A rebase gives every commit a new sha, so after one none is called
      // new: the kind says it rebased, and the range-diff which are new.
      const fresh = prev && !r.rebased ? newCommits(prev, r).length : 0;
      const from = radio('from', r.n, `From r${r.n}`);
      const to = radio('to', r.n, `To r${r.n}`);
      // The new base is in the kind's title, as in the Revisions tab; a
      // rebase that changed nothing else says so under What the push
      // changed, in a few words, since the kind already says it rebased.
      const kind = [KIND_LABEL[r.kind] || r.kind, r.rebased && 'rebased'].filter(Boolean).join(', ');
      const tr = el('tr', {},
        el('td', { class: 'h-pick' }, from), el('td', { class: 'h-pick' }, to),
        el('td', { class: 'h-rev' }, el('b', {}, `r${r.n}`), r === avail.at(-1) && el('span', { class: 'latest' }, ' latest'),
          r.sha === pr.reviewed && el('span', { class: 'reviewed', title: 'The revision you marked as reviewed' }, ' ✓ reviewed')),
        // The kind gives way when the row is too wide for the menu: its title keeps it whole.
        el('td', { class: 'h-kind', title: r.rebased ? `${kind} onto ${short(r.base)}` : kind }, kind),
        el('td', { class: 'h-push', 'data-push': r.n }, '…'),
        // When every commit is new the count is said once, as new.
        el('td', { class: 'h-commits' }, num((r.commits || []).length), prev && fresh > 0
          && (fresh === (r.commits || []).length ? el('span', { class: 'fresh' }, ' new') : [' · ', el('span', { class: 'fresh' }, `${num(fresh)} new`)])),
        pushed(r),
        el('td', { class: 'h-sha' }, el('code', {}, short(r.sha))));
      return { n: r.n, tr, from, to };
    });
    const base = radio('from', 'base', 'From the base');
    baseNote = el('td', { colspan: 5 });
    rows.push({ n: 'base', tr: el('tr', { class: 'base' }, el('td', { class: 'h-pick' }, base), el('td'), el('td', { class: 'h-rev' }, el('b', {}, 'Base')), baseNote), from: base });
    go = el('button', { class: 'btn primary small', type: 'button', 'data-key': 'go', onclick: () => apply(pick.from, pick.to) });
    // A preset that does not apply is only its name, the reason why in its
    // title and description.
    presetButtons = all.map((p) => [el('button', {
      class: 'ctl preset',
      type: 'button',
      'data-key': `preset:${p.key}`,
      disabled: p.disabled,
      title: p.disabled ? p.reason : `Compare ${revName(p.from)} → ${revName(p.to)}`,
      'aria-description': p.disabled ? p.reason : null,
      onclick: () => apply(p.from, p.to),
    }, el('span', { class: 'name' }, p.name),
    !p.disabled && el('span', { class: 'sub' }, `${revName(p.from)} → ${revName(p.to)}`, p.size && ` · ${p.size}`,
      p.push && el('span', { 'data-push': p.push, 'data-as': 'size' }))), p]);
    // How a comparison works is the head's title: the menu opens straight
    // on its presets.
    panel.append(
      el('div', { class: 'pop-head' }, el('b', {
        title: 'Pick the left and the right side, or a preset. The left side is replayed onto the right side’s base first, so only what the author changed shows.',
      }, 'Compare revisions')),
      el('div', { class: 'presets' }, presetButtons.map(([b]) => b)),
      el('table', { class: 'hist' },
        // Each header has its column's class, so that a phone leaves out
        // the header with its cells.
        el('thead', {}, el('tr', {}, [['From', 'h-pick'], ['To', 'h-pick'], ['Revision', 'h-rev'], ['Kind', 'h-kind'], ['What the push changed', 'h-push'],
          ['Commits', 'h-commits'], ['Pushed', 'h-when'], ['Commit', 'h-sha']].map(([h, cls]) => el('th', { class: cls }, h)))),
        el('tbody', {}, rows.map((r) => r.tr))),
      el('div', { class: 'pop-foot' }, el('span', { class: 'hints' }, 'j k move · f from · t to · Enter compare · Esc close'),
        el('span', { class: 'spacer' }), go));
  };
  // Picking a To no newer than the From moves the From to the revision
  // before it, or the base.
  panel.addEventListener('change', (e) => {
    const n = e.target.value === 'base' ? 'base' : Number(e.target.value);
    if (e.target.name === 'to') {
      pick.to = n;
      if (pick.from !== 'base' && pick.from >= n) pick.from = before(n);
    } else {
      pick.from = n;
    }
    show();
  });
  box.addEventListener('toggle', () => {
    if (!box.open) return;
    pick = { from: sel.from, to: sel.to };
    show();
    panel.querySelector('input[name="to"]:checked')?.focus();
    showPushes(page);
  });
  box.addEventListener('keydown', (e) => {
    if (!box.open || e.ctrlKey || e.metaKey || e.altKey) return;
    if (escaped(e) || e.key === 'c') {
      e.preventDefault();
      box.close();
      return;
    }
    const at = e.target.matches('input[type="radio"]') ? e.target : null;
    if (!at) return;
    const tick = (side) => {
      const r = at.closest('tr').querySelector(`input[name="${side}"]`);
      if (r && !r.disabled && !r.checked) {
        r.click();
        // t on a From radio turns it off: the focus goes to the To just ticked.
        if (at.disabled) r.focus();
      }
    };
    if (e.key === 'j' || e.key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const column = [...panel.querySelectorAll(`input[name="${at.name}"]`)].filter((r) => !r.disabled);
      column[column.indexOf(at) + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (e.key === 'f') tick('from');
    else if (e.key === 't') tick('to');
    else if (e.key === 'Enter') apply(pick.from, pick.to);
    else return;
    e.preventDefault();
  });
  return fixedPanel(box, 'left', build);
}

// setSplit, setWs and setEngine change how diffs are drawn, and the diff of
// the page, when it shows one; the View menu shows them, open or not.
function setSplit(page, split) {
  if (prefs.split === split) return;
  prefs.split = split;
  local.set('dejadiff:split', split);
  if (!page?.sel) return;
  updateView(page);
  load(page, true);
}

function setWs(page, ws) {
  prefs.ws = ws;
  local.set('dejadiff:ws', ws);
  if (!page?.sel) return;
  updateView(page);
  load(page);
  // What each push changed is counted without whitespace too.
  showPushes(page);
}

// setHideComments leaves out the changes made only to comments, or brings
// them back: the list's counts, effort and moves change with them, so the
// diff is asked for again, and what each push changed. difftastic diffs the
// files on its own, so the pref waits for another engine, as :set says.
function setHideComments(page, on) {
  if (on && prefs.engine === 'difftastic') say('difftastic diffs the files on its own: comments show until another engine draws them');
  if (prefs.hideComments === on) return;
  prefs.hideComments = on;
  if (!page?.sel) return;
  updateView(page);
  load(page);
  showPushes(page);
}

// setAlgo picks how git pairs lines: the list's counts and moves change
// with it, so the diff is asked for again, and what each push changed.
function setAlgo(page, algo) {
  if (prefs.algo === algo) return;
  prefs.algo = algo;
  local.set('dejadiff:algo', algo);
  if (!page?.sel) return;
  updateView(page);
  load(page);
  showPushes(page);
}

// setThreads picks which review threads the files show, and setBots whether
// those only apps wrote are among them. The files draw their threads again
// in place, their diffs untouched.
function setThreads(page, mode) {
  prefs.threads = mode;
  local.set('dejadiff:threads', mode);
  showThreads(page);
}

function setBots(page, on) {
  prefs.bots = on;
  local.set('dejadiff:bots-hidden', !on);
  showThreads(page);
}

function showThreads(page) {
  if (!page?.sel) return;
  updateView(page);
  drawReview(page);
}

// diffTheme is the diff theme in use: the one picked, or the page's.
const diffTheme = () => effectiveDiffTheme();

// setTheme puts on a theme and a diff theme. The built-in diff only changes
// colours; the external engines colour on the server, so the files are asked
// for again when what they were rendered for changes.
// setTheme picks the page's theme and the diff's, as :set does; the page
// draws the diff again when an external engine colours it otherwise
// (watchTheme in mountPR).
function setTheme(theme, diff) {
  prefs.theme = theme;
  prefs.diffTheme = diff;
}

function setEngine(page, engine) {
  prefs.engine = engine;
  local.set('dejadiff:engine', engine);
  if (!page?.sel) return;
  updateView(page);
  load(page, true);
}

function setGenInPlace(page, inPlace) {
  prefs.genInPlace = inPlace;
  local.set('dejadiff:generated-in-place', inPlace);
  if (!page?.sel) return;
  updateView(page);
  load(page, true);
}

// setAutonext has Viewed go on to the next file not viewed, or stay.
function setAutonext(page, on) {
  prefs.autonext = on;
  updateView(page);
}

function setOwnersInPlace(page, inPlace) {
  prefs.ownersInPlace = inPlace;
  local.set('dejadiff:owners-in-place', inPlace);
  if (!page?.sel) return;
  updateView(page);
  load(page, true);
}

// engineOptions is how the server renders files with an external engine,
// laid out for the room the diff has on screen; null for the built-in view.
function engineOptions(page) {
  if (prefs.engine === 'builtin') return null;
  const probe = el('span', { class: 'mono-probe' }, '0'.repeat(100));
  app.append(probe);
  const charWidth = probe.getBoundingClientRect().width / 100 || 7.2;
  probe.remove();
  const theme = diffTheme();
  return {
    engine: prefs.engine,
    split: prefs.split,
    width: Math.max(60, Math.min(400, Math.floor((page.content.clientWidth - 60) / charWidth))),
    dark: DARK_THEMES.has(theme),
    // delta colours syntax with a theme of its own, one that goes with the
    // diff's; diff themes that share it share its files too.
    syntax: prefs.engine === 'delta' ? DELTA_SYNTAX[theme] : undefined,
  };
}

// load shows the diff of the selection, and its files in the left column.
// The Changes and Files tabs count them once it is loaded.
async function load(page, rerender = false) {
  const { sel } = page;
  // A diff still on its way must not replace these.
  if (sel.stack && !sel.stack.to && !sel.empty) {
    loadSeq++;
    page.shown = null;
    showFileCount(page, null);
    page.content.replaceChildren(stackWaiting(page));
    page.tree.replaceChildren(stackWaiting(page));
    return;
  }
  if (sel.empty) {
    loadSeq++;
    page.shown = null;
    showFileCount(page, null);
    const gone = `No revision of ${sel.stack ? `#${sel.stack.gone}` : 'this pull request'} is available any more.`;
    page.content.replaceChildren(el('div', { class: 'empty' }, gone));
    page.tree.replaceChildren(el('div', { class: 'empty' }, gone));
    return;
  }
  const { url, render } = viewOf(page, sel);
  if (!rerender && page.shown === url) return;
  if (page.shown !== url) showFileCount(page, null);
  page.shown = url;
  // Drawing the same diff again (split, engine, grouping) keeps each file
  // open or closed as it was and starts it at the height it had, so the
  // reader stays on the file they were reading; the file tree keeps where it
  // was scrolled to and the file the keys were on (diffView).
  const sections = rerender ? [...page.content.querySelectorAll('section.file')] : [];
  const previous = new Map(sections.map((sec) => [sec.fileKey, { height: sec.offsetHeight, open: !sec.classList.contains('collapsed') }]));
  const reading = sections.findIndex((sec) => sec.getBoundingClientRect().bottom > stickyOffset());
  const readingKey = reading > 0 ? sections[reading].fileKey : null;
  const at = document.activeElement;
  page.treeKeep = rerender && {
    key: page.tree.contains(at) ? at.dataset.key : null,
    scroll: page.tree.hidden ? null : page.side.scrollTop,
  };
  const seq = ++loadSeq;
  let data = fetchView(page.cache ||= new Map(), url);
  if (data.then) {
    page.content.replaceChildren(el('div', { class: 'loading' }, 'Computing diff'));
    page.tree.replaceChildren(el('div', { class: 'loading' }, 'Computing diff'));
    try {
      data = await data;
    } catch (err) {
      if (seq === loadSeq && current === page) {
        page.shown = null;
        page.content.replaceChildren(errorBox(err.message));
        page.tree.replaceChildren(el('div', { class: 'empty error' }, err.message));
      }
      return;
    }
  }
  if (seq !== loadSeq || current !== page) return;
  // Who you are on GitHub, asked along with the first diff, tells your
  // files. The diff waits a second for it at most: GitHub may be slow, or
  // out of reach, while the diff is all on this machine.
  if (data.codeowners && !page.me) {
    await Promise.race([page.viewer, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (seq !== loadSeq || current !== page) return;
  }
  // It waits as long for the saved file filters while none are known, as
  // their defaults may turn on: they are the server's, which seldom takes
  // that long, and ones that come later turn on then (fileFiltersCame).
  if (data.files && !fileFiltersOf(page)) {
    await Promise.race([page.fileFilters, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (seq !== loadSeq || current !== page) return;
  }
  page.blind = Boolean(data.codeowners && !page.me);
  page.observer?.disconnect(); // the previous diff's lazy loading stops with it
  page.reviewNote = null; // a view that takes comments says so again
  page.aiDiff = null; // and a diff of files what an AI review of it reviews
  page.mine = null; // a diff of files says again whether Mine can apply
  // The Commits tab pairs commits, and lists no files: its left column shows
  // the revisions.
  if (!data.files) page.tree.replaceChildren(el('div', { class: 'empty' }, 'The Commits tab lists no files.'));
  let parts;
  try {
    parts = render(data, previous);
  } catch (err) {
    // Not drawn: the next load of this view draws it again rather than
    // taking it for the one on screen.
    page.shown = null;
    throw err;
  }
  page.content.replaceChildren(...parts.filter(Boolean));
  showFileCount(page, data.files ? data.files.length : null);
  if (!rerender) window.scrollTo({ top: 0 });
  else if (readingKey) scrollToFile([...page.content.querySelectorAll('section.file')].find((sec) => sec.fileKey === readingKey));
  // A thread sent to the diff from Conversations that brought this diff goes on to
  // it; the diff of any other address drops it.
  const go = page.goThread?.hash === location.hash && threadsOf(page).find((t) => t.id === page.goThread.id);
  page.goThread = null;
  if (go) goThread(page, go, false);
}

// viewOf is what load asks the server for to show a selection, and how it
// draws the answer.
function viewOf(page, sel) {
  const { pr } = page;
  const params = diffParams();
  if (sel.stack) return stackDiff(page, sel, params);
  if (sel.commit) {
    return {
      url: `${prPath(pr)}/commits/${sel.commit}?${params}`,
      render: (d, previous) => {
        const comments = commentsOf(page, d);
        return [commitHead(d, reviewNote(page, comments, d)),
          diffView(page, d, { viewed: prViewed(page, d.parent, 'this commit'), previous, what: 'this commit', comments })];
      },
    };
  }
  params.set('from', sel.from);
  params.set('to', sel.to);
  const to = revByN(pr, sel.to);
  const from = sel.from === 'base' ? null : revByN(pr, sel.from);
  if (sel.tab === 'commits') return { url: `${prPath(pr)}/rangediff?${params}`, render: (d) => [rangeDiffView(pr, d.text, from, to)] };
  if (sel.tab === 'base') {
    return {
      url: `${prPath(pr)}/base?${params}`,
      render: (d, previous) => [baseHead(pr, d, from, to), diffView(page, d, {
        viewed: baseViewed(page),
        previous,
        what: `what the base brought from r${from.n} to r${to.n}`,
        empty: 'The base changed none of the files of the pull request.',
        // Its lines are the base's, which take no review comment, as a stack's.
        comments: commentsOf(page, d, true),
      })],
    };
  }
  return {
    url: `${prPath(pr)}/diff?${params}`,
    render: (d, previous) => {
      const comments = commentsOf(page, d);
      return [diffNote(page, from, to, d, reviewNote(page, comments, d)), diffView(page, d, {
        viewed: prViewed(page, from ? from.sha : 'base', from && `r${from.n}→r${to.n}`),
        previous,
        what: from ? `what changed from r${from.n} to r${to.n}` : `r${to.n} against its base`,
        conflicts: d.conflicts,
        comments,
      })];
    },
  };
}

// fetchView asks the server for a view once, for load and prefetch alike: the
// page keeps the last 20 answers, and a request on its way as a promise. A
// sync that brings new revisions drops the cache, and with it what comes back
// for the old one.
function fetchView(cache, url) {
  if (!cache.has(url)) {
    const pending = api(url);
    cache.set(url, pending);
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    pending.then((data) => cache.get(url) === pending && cache.set(url, data), () => cache.get(url) === pending && cache.delete(url));
  }
  return cache.get(url);
}

// prefetch starts loading the view a link of this pull request leads to, for
// the views a server takes long enough on to be felt: the Commits tab and the
// stack's.
function prefetch(a) {
  const page = current;
  const [path, query] = (a.getAttribute('href') || '').split('?');
  if (!page?.pr || path !== prHash(page.pr)) return;
  const q = new URLSearchParams(query || '');
  const sel = q.has('stack') && stacked(page) !== false ? stackSelection(page, q) : selection(page.pr, q);
  if (sel.empty || !(sel.stack ? sel.stack.to : sel.tab === 'commits')) return;
  fetchView(page.cache ||= new Map(), viewOf(page, sel).url);
}

// A click comes some 300 ms after the pointer stops on a link, and pressing
// the button leaves some 80 ms more: time enough to start what it leads to.
let hovered = null;
let hoverTimer = 0;
document.addEventListener('pointerover', (e) => {
  const a = e.target.closest?.('a[href^="#/pr/"]') || null;
  if (a === hovered) return;
  hovered = a;
  clearTimeout(hoverTimer);
  if (a) hoverTimer = setTimeout(() => prefetch(a), 80);
});
document.addEventListener('pointerdown', (e) => {
  const a = e.button === 0 && e.target.closest?.('a[href^="#/pr/"]');
  if (a) prefetch(a);
});


// diffNote is a line over the diff that says only what is out of the
// ordinary: a range that only rebased, and where comments go when not on
// these lines or which open threads are on other files (takes). With
// nothing to say it shows nothing (style.css): the diff starts at once. A
// file that did not replay cleanly says so in its own header.
function diffNote(page, from, to, d, takes) {
  // A rebase that changed comments alone, which Hide comments left out, did
  // change content: the note says what, as the body under it does.
  const rebasedOnly = from && d.rebased && !d.files?.length && (d.commentOnly > 0
    ? el('span', {}, 'Rebased onto ', el('code', {}, short(to.base)), `, changing nothing but comments in ${plural(d.commentOnly, 'file')}`)
    : el('span', {}, 'Only rebased onto ', el('code', {}, short(to.base)), ', no change in content'));
  // A rebase with changes says what the replay left out: the files the base
  // changed in between, and which of them the diff has too.
  const touched = d.baseTouched?.length || 0;
  const rebased = from && d.rebased && d.files?.length > 0 && d.baseFiles > 0 && el('span', { class: 'base-note' },
    'Rebased onto ', el('code', {}, short(to.base)), `: the ${plural(d.baseFiles, 'file')} the base changed in between are left out`,
    touched > 0 && [`, ${touched === 1 ? 'one is' : `${num(touched)} are`} in this diff too, marked `,
      el('span', { class: 'base-mark', role: 'img', 'aria-label': 'base changed too' }, '⟲')]);
  return el('div', { class: 'note facts' }, rebasedOnly, rebased, takes);
}

// baseHead says what the Base view shows, the diff between the merge bases
// of two revisions under the pull request's files, and lists the base
// commits that touched those files, oldest first, each linked to GitHub.
function baseHead(pr, d, from, to) {
  const repo = pr.url.replace(/\/pull\/\d+\/?$/, '');
  const commits = d.commits || [];
  const base = (sha, n) => [el('code', { title: sha }, short(sha)), ` (r${n}'s merge base)`];
  return el('div', { class: 'base-head' },
    el('p', { class: 'muted small' }, 'What the base branch brought from ', base(d.from, from.n), ' to ', base(d.to, to.n),
      ', to the files the pull request changes: ', commits.length ? `${plural(commits.length, 'commit')} touched them.` : 'no commit touched them.'),
    commits.length > 0 && el('ol', { class: 'base-commits' }, commits.map((c) => el('li', {},
      el('a', { href: `${repo}/commit/${c.sha}`, target: '_blank', rel: 'noopener', title: `${c.subject}\n${c.author}, ${when(c.date)}\nOpen on GitHub` },
        el('code', {}, short(c.sha))),
      el('span', { class: 'subj' }, c.subject),
      el('span', { class: 'muted small' }, c.author, ' · ', el('span', { title: when(c.date) }, ago(c.date)))))));
}

// baseViewed keeps the Viewed ticks of the Base view on the page alone: the
// files there are the base's, not the pull request's, so neither dejadiff
// nor GitHub keeps them.
function baseViewed(page) {
  const seen = (page.baseSeen ||= new Set());
  const key = (f) => `${f.old}\0${f.new}\0${f.oldBlob}\0${f.blob}`;
  return {
    whole: false,
    label: 'the base',
    title: 'Marks the file viewed in the Base view, while the page is open: it is the base\'s change, so neither dejadiff nor GitHub keeps it (v)',
    has: (f) => seen.has(key(f)),
    set: async (f, on) => (on ? seen.add(key(f)) : seen.delete(key(f))),
  };
}

// commitHead shows a commit's message and author and, on a line of its own
// after review, what of its diff takes review comments. A long body, as a
// squash's list of commits, shows its first lines and folds the rest under
// a line that unfolds them in place: the diff is what the reader came for.
// The sha is short, as everywhere else, the whole one in its title.
const BODY_LINES = 8;
function commitHead(d, review) {
  const [subject, ...rest] = (d.message || d.subject || '').split('\n');
  const body = rest.join('\n').trim().split('\n');
  // Folding fewer than three lines would save less than the fold's own line.
  const cut = body.length > BODY_LINES + 2 ? BODY_LINES : body.length;
  return el('div', { class: 'commit-head' },
    el('h2', {}, subject),
    body[0] && el('pre', { class: 'commit-body' }, body.slice(0, cut).join('\n')),
    cut < body.length && el('details', { class: 'commit-more' },
      el('summary', {}, `${num(body.length - cut)} more lines`), el('pre', { class: 'commit-body' }, body.slice(cut).join('\n'))),
    el('div', { class: 'muted small' }, d.author, ' · ', el('span', { title: when(d.date) }, ago(d.date)), ' · ',
      el('code', { title: d.sha }, short(d.sha)), d.parent ? '' : ' · root commit'),
    el('p', { class: 'takes-line' }, review));
}

// ---------- stacks ----------
//
// A pull request based on the branch of another one is stacked on it. The
// page keeps the pull requests stacked with this one in page.stack, bottom
// first, each with the member it is stacked on. The whole stack mode
// (stack=<bottom>-<top> in the URL) shows the members from a bottom one up to
// a top one in one diff: each at its latest revision, replayed onto the one
// below it when it is not stacked on its latest, against where the stack
// left the base branch of the bottom, or since review (since=review) against
// the members at the revisions marked reviewed, replayed alike.

// stacked tells whether the pull request is stacked with others, undefined
// until the page knows.
const stacked = (page) => (page.stack ? page.stack.members.length > 1 : undefined);

const stackHash = (pr, bottom, top, params = {}) => prHash(pr, { stack: `${bottom}-${top}`, ...params });
const stackSpan = (range) => (range.length > 1 ? `#${range[0].number} … #${range[range.length - 1].number}` : `#${range[0].number}`);
// stackState names members at a revision each, as the server takes them.
const stackState = (revs) => revs.map((r) => `${r.number}.${r.rev.n}`).join(',');

// reviewedRev is the revision of a pull request marked reviewed, while GitHub still has it.
const reviewedRev = (pr) => (pr.reviewed ? available(pr).findLast((r) => r.sha === pr.reviewed) : undefined);

// stackPath lists the members from the bottom of the stack up to number.
function stackPath(members, number) {
  const byNumber = new Map(members.map((m) => [m.number, m]));
  const path = [];
  for (let m = byNumber.get(number); m; m = byNumber.get(m.stackedOn)) path.unshift(m);
  return path;
}

// stackTop follows the members stacked on number while there is only one:
// the top of its branch of the stack.
function stackTop(members, number) {
  for (;;) {
    const above = members.filter((m) => m.stackedOn === number);
    if (above.length !== 1) return number;
    number = above[0].number;
  }
}

// memberStyle gives each member of the stack a hue of its own, which tags
// the files it touches.
function memberStyle(page, number) {
  const i = Math.max(0, page.stack?.members.findIndex((m) => m.number === number) ?? 0);
  return `--hue: ${Math.round((i * 137.5) % 360)}`;
}

// loadStack asks for the stack, then syncs the members that are new or moved
// since dejadiff saw them, as the list does, and asks again. The first time,
// the stack as the server knows it without GitHub shows meanwhile.
async function loadStack(page) {
  const seq = (page.stackSeq = (page.stackSeq || 0) + 1);
  const live = () => current === page && page.stackSeq === seq;
  const ask = (query = '') => api(`${prPath(page.pr)}/stack${query}`).catch((err) => ({ members: [], error: err.message }));
  if (!page.stack) {
    const known = await ask('?offline=1');
    if (!live()) return;
    // One alone may still be stacked: only GitHub's answer says it is not.
    if (known?.members.length > 1) setStack(page, known, true);
  }
  const stack = await ask();
  if (!live()) return;
  // Without GitHub the stack shown stays as it was, with the error.
  if (stack.error && stacked(page)) {
    setStack(page, { ...page.stack, error: stack.error }, false);
    return;
  }
  // The page syncs this pull request itself.
  const stale = stack.members.length < 2 ? []
    : stack.members.filter((m) => m.number !== page.pr.number && needsSync(m)).map((m) => m.number).slice(0, 100);
  setStack(page, stack, stale.length > 0);
  if (!stale.length) return;
  let errors;
  try {
    ({ errors } = await api(`/repos/${page.pr.owner}/${page.pr.repo}/sync`, { method: 'POST', body: { numbers: stale } }));
  } catch (err) {
    errors = Object.fromEntries(stale.map((n) => [n, err.message]));
  }
  const again = await ask();
  if (!live()) return;
  setStack(page, { ...(again.error ? stack : again), errors }, false);
}

// setStack keeps the stack the server listed and shows it. The diff of a
// stack names the revision of each member, so a member that moved asks for
// another one.
function setStack(page, stack, syncing) {
  page.stack = stack;
  page.stackSyncing = syncing;
  if (hashQuery().has('stack')) showSelection();
  else renderStackStrip(page);
}

// stackSelection reads what to show of the stack from the URL: the members
// from a bottom one up to a top one stacked on it, by default the stack this
// pull request is in, and since when. A stack with a review mark opens on
// what changed since.
function stackSelection(page, q) {
  if (!page.stack) return { stack: { loading: true } };
  const { members } = page.stack;
  const [b, t] = (q.get('stack') || '').split('-').map(Number);
  const path = stackPath(members, members.some((m) => m.number === t) ? t : stackTop(members, page.pr.number));
  const range = path.slice(Math.max(0, path.findIndex((m) => m.number === b)));
  // A member being synced may have moved since the stack was listed.
  const waiting = range.filter((m) => !m.tracked || (page.stackSyncing && m.number !== page.pr.number && needsSync(m)));
  if (waiting.length) return { stack: { range, waiting } };
  const latest = range.map((m) => available(m.tracked).at(-1));
  const gone = range.find((m, i) => !latest[i]);
  if (gone) return { stack: { range, gone: gone.number }, empty: true };
  const to = range.map((m, i) => ({ number: m.number, rev: latest[i] }));
  // Since review, the left side holds the members marked from the bottom
  // up: a member without a mark, and the ones above it, show in full.
  const reviewed = [];
  for (const m of range) {
    const rev = reviewedRev(m.tracked);
    if (!rev) break;
    reviewed.push({ number: m.number, rev });
  }
  const since = reviewed.length > 0 && q.get('since') !== 'base' ? 'review' : 'base';
  const tab = q.get('tab') === 'commits' && since === 'review' ? 'commits' : 'files';
  return { stack: { range, to, from: since === 'review' ? reviewed : [], marked: reviewed.length > 0 }, since, tab };
}

// renderStackStrip shows under the header the pull requests stacked with
// this one, from the bottom to the top of its branch of the stack, and
// switches between this pull request and the whole stack.
function renderStackStrip(page) {
  const { pr, stack, sel } = page;
  // A header with a strip under it is one block with it: the rule between
  // them goes (style.css).
  page.header.classList.toggle('stacked', Boolean(stack?.error || stack?.members.length >= 2));
  if (!stack || stack.members.length < 2) {
    page.stackStrip.replaceChildren(...(stack?.error
      ? [el('div', { class: 'stack-strip muted small' }, `Could not tell whether this pull request is stacked: ${stack.error}`)]
      : []));
    return;
  }
  const { members } = stack;
  const top = stackTop(members, pr.number);
  const path = stackPath(members, top);
  // Where the stack branches, each branch is a stack of its own.
  const fork = members.filter((m) => m.stackedOn === top);
  const me = members.find((m) => m.number === pr.number);
  const others = members.filter((m) => !path.includes(m) && !fork.includes(m));
  const shown = new Set((sel?.stack?.range || []).map((m) => m.number));
  // A member not on the latest revision of the one below has a dashed edge;
  // this pull request's own chip keeps its edge of here, since the tag after
  // the path says it.
  const chip = (m) => el(m.number === pr.number ? 'span' : 'a', {
    class: ['stack-chip', m.number === pr.number && 'here', shown.has(m.number) && 'shown', m.behind && m.number !== pr.number && 'behind'].filter(Boolean).join(' '),
    href: m.number === pr.number ? null : prHash({ owner: pr.owner, repo: pr.repo, number: m.number }),
    'data-key': `#${m.number}`,
    style: memberStyle(page, m.number),
    title: [`#${m.number} ${m.title}`, `${m.author || 'ghost'} wants to merge ${m.headRef} into ${m.baseRef}`,
      m.behind && `Not stacked on the latest revision of #${m.stackedOn}`].filter(Boolean).join('\n'),
  }, `#${m.number}`);
  // The base branch's code is wrapped: as a flex item of the path it would
  // be a block as tall as the line, taller than the inline one of the line
  // above, which is only as tall as its text.
  keepFocus(page.stackStrip, () => page.stackStrip.replaceChildren(el('div', { class: 'stack-strip' },
    el('span', { class: 'stack-label', title: `Pull requests based on each other's branches, from ${path[0].baseRef} up` }, 'Stack'),
    el('span', { class: 'stack-path' }, el('span', {}, el('code', {}, path[0].baseRef)),
      path.map((m) => [el('span', { class: 'stack-sep', 'aria-hidden': 'true' }, '›'), chip(m)]),
      fork.length > 0 && [el('span', { class: 'stack-sep', 'aria-hidden': 'true' }, '›'),
        el('span', { class: 'stack-fork', title: `The stack branches at #${top}: open a branch, or pick one in the whole stack` }, fork.map(chip))],
      // A single one stacked on those branches is shown rather than counted.
      others.length === 1 && [el('span', { class: 'stack-sep', 'aria-hidden': 'true' }, '›'), chip(others[0])]),
    others.length > 1 && el('span', { class: 'muted small', title: 'Pull requests stacked on those branches; the whole stack lists them' },
      `+${others.length} above them`),
    me?.behind && el('span', { class: 'tag behind', title: `#${me.stackedOn} got pushed to since this branch was stacked on it` },
      `not on the latest #${me.stackedOn}`),
    stack.error && el('span', { class: 'small error', title: stack.error }, 'could not refresh the stack from GitHub'),
    el('span', { class: 'spacer' }),
    el('div', { class: 'seg' },
      el('a', { class: `btn small${sel?.stack ? '' : ' on'}`, href: prHash(pr), title: 'This pull request, revision by revision (gs)', 'data-key': 'this' },
        'This pull request'),
      // While the members sync, Whole stack says so by a dot, as the
      // header's ⋯ does: words in the strip would move the bar under it.
      el('a', {
        class: `btn small${sel?.stack ? ' on' : ''}`,
        href: stackHash(pr, path[0].number, top),
        title: [`All the changes of ${stackSpan(path)} in one diff (gs)`, page.stackSyncing && 'Syncing with GitHub'].filter(Boolean).join('\n'),
        'aria-label': page.stackSyncing ? 'Whole stack, syncing with GitHub' : null,
        'data-key': 'stack',
      }, el('span', { class: page.stackSyncing ? 'syncing-cue' : null }, 'Whole stack'))))));
  // On a phone the path scrolls on one row: this pull request's chip starts
  // in view, centred, without the window scrolling as scrollIntoView would.
  const row = page.stackStrip.querySelector('.stack-path');
  const here = row?.querySelector('.stack-chip.here');
  if (here && row.scrollWidth > row.clientWidth) row.scrollLeft = here.offsetLeft - row.offsetLeft - (row.clientWidth - here.offsetWidth) / 2;
}

// renderStackTimeline lists the members of the stack in the Stack tab,
// bottom first, the ones shown joined from the bottom to the top.
function renderStackTimeline(page) {
  const { stack, sel } = page;
  if (!stack) {
    keepFocus(page.timeline, () => page.timeline.replaceChildren(el('div', { class: 'loading' }, 'Loading the stack')));
    return;
  }
  const { members } = stack;
  const { range } = sel.stack;
  const shown = new Set(range.map((m) => m.number));
  const items = members.map((m, i) => {
    const cls = ['rev', 'member'];
    if (shown.has(m.number)) cls.push('shown');
    if (m.number === range[0].number) cls.push('is-from');
    if (m.number === range[range.length - 1].number) cls.push('is-to');
    const next = members[i + 1];
    if (next && shown.has(m.number) && shown.has(next.number) && next.stackedOn === m.number) cls.push('in-range');
    return memberItem(page, m, cls);
  });
  const scroll = !page.timeline.hidden && page.side.scrollTop;
  keepFocus(page.timeline, () => page.timeline.replaceChildren(
    el('div', { class: 'stack-base muted small' }, 'on ', el('code', {}, members[0].baseRef)),
    el('ol', { class: 'revs members' }, items)));
  if (scroll !== false) page.side.scrollTop = scroll;
  roveStop(page.timeline, page.timeline.querySelector('.is-to a.rev-main'));
  page.revealKey = JSON.stringify([...shown, sel.since]);
  revealSelected(page);
}

function memberItem(page, m, cls) {
  const { pr, stack, sel } = page;
  const t = m.tracked;
  const latest = t && available(t).at(-1);
  const seen = seenState(t, m.headOid, m.forcePushes);
  const { range } = sel.stack;
  const [bottom, top] = [range[0].number, range[range.length - 1].number];
  const part = range.length < stack.members.length;
  const upTo = stackPath(stack.members, m.number).some((p) => p.number === bottom) ? bottom : stackPath(stack.members, m.number)[0].number;
  const upFrom = stackPath(stack.members, top).some((p) => p.number === m.number) ? top : stackTop(stack.members, m.number);
  const error = stack.errors?.[m.number] || t?.syncError;
  const failed = t && error && el('span', { class: 'tag behind', title: `Its last sync failed, so the stack holds it as it was before: ${error}` }, 'sync failed');
  const head = el('div', { class: 'rev-head' },
    el('span', { class: 'rev-n' }, `#${m.number}`),
    m.draft && el('span', { class: 'tag draft' }, 'Draft'),
    m.number === pr.number && el('span', { class: 'tag here', title: 'The pull request of this page' }, 'this'),
    m.behind && el('span', { class: 'tag behind', title: `Not stacked on the latest revision of #${m.stackedOn}: the stack replays it onto that one` }, 'behind'),
    failed,
    seenTag(t, seen),
    t?.reviewed && latest && (t.reviewed === latest.sha
      ? el('span', { class: 'tag reviewed', title: 'Its latest revision is marked reviewed' }, '✓ reviewed')
      : el('span', { class: 'tag new', title: 'Pushed after the revision you marked as reviewed' }, 'new since review')));
  // The ends of the stack shown are named only when it leaves members out:
  // the whole stack's bottom and top are the first and the last entry. The
  // tag ends the numbers, to the right, and leaves the head's line to the
  // tags of its state.
  const end = part && (m.number === bottom ? el('span', { class: 'side', title: 'The bottom of the stack shown' }, m.number === top ? 'shown' : 'bottom')
    : m.number === top && el('span', { class: 'side', title: 'The top of the stack shown' }, 'top'));
  const meta = latest
    ? [el('code', {}, `r${latest.n}`), ' · ', plural(latest.files, 'file'), ' · ',
      // The dot before the effort ends the numbers, so that when the line
      // is full the effort moves down alone and no line starts with a dot.
      el('span', { class: 'rev-counts' }, el('span', { class: 'add' }, `+${num(latest.additions)}`), ' ', el('span', { class: 'del' }, `−${num(latest.deletions)}`), latest.effort && ' ·'),
      // The effort is the list's word, not a pill, since every member has
      // one.
      latest.effort && el('span', { class: 'rev-effort' }, effortChip(latest.effort, `#${m.number} r${latest.n} against its base`, { cls: 'effort' }))]
    : t ? 'no revision available'
      : page.stackSyncing ? el('span', { class: 'syncing' }, 'syncing') : error ? el('span', { class: 'error', title: error }, 'sync failed') : 'not synced';
  const main = el('a', {
    class: 'rev-main',
    href: stackHash(pr, upTo, m.number, { since: sel.since }),
    title: upTo === m.number ? `#${m.number} alone` : `The stack from #${upTo} up to #${m.number}`,
    'data-key': `#${m.number}`,
  }, head, el('div', { class: 'member-title' }, m.title), el('div', { class: 'rev-meta' }, meta, end));
  const links = el('div', { class: 'rev-links' },
    el('a', { href: stackHash(pr, m.number, upFrom, { since: sel.since }), title: `The stack from #${m.number} up to #${upFrom}`, 'data-key': `#${m.number}^` },
      'from here up'),
    // The card's head names it, and its tag says which is this one: the
    // link is a verb alone.
    el('a', { href: prHash({ owner: pr.owner, repo: pr.repo, number: m.number }), title: `#${m.number} on its own page, revision by revision`, 'data-key': `#${m.number}o` },
      'Open'));
  return el('li', { class: cls.join(' '), style: memberStyle(page, m.number) }, el('div', { class: 'rev-card' }, main, links));
}

function renderStackBar(page, view) {
  const { pr, sel } = page;
  const { range, to } = sel.stack;
  if (!to || sel.empty) {
    page.bar.replaceChildren(barEnd(view));
    return;
  }
  const href = (patch) => stackHash(pr, range[0].number, range[range.length - 1].number,
    { since: sel.since, tab: sel.tab === 'commits' ? 'commits' : null, ...patch });
  // On a phone All changes is All, its second word read out but not shown,
  // so that the seg and the tabs keep to one row.
  const since = el('div', { class: 'seg' },
    el('a', { class: `btn${sel.since === 'base' ? ' on' : ''}`, href: href({ since: 'base', tab: null }), title: 'All the changes of the stack against its base',
      'data-key': 'all' }, 'All', el('span', { class: 'seg-more' }, ' changes')),
    el('a', {
      class: `btn${sel.since === 'review' ? ' on' : ''}${sel.stack.marked ? '' : ' disabled'}`,
      href: sel.stack.marked ? href({ since: 'review' }) : null,
      title: sel.stack.marked ? 'What changed since the revisions you marked reviewed; a pull request without a mark, and the ones above it, show in full'
        : `Mark #${range[0].number} reviewed first: what you reviewed starts from the bottom of the stack`,
      'data-key': 'since',
    }, 'Since my review'));
  const tabs = el('nav', { class: 'tabs', 'aria-label': 'What the diff shows' },
    el('a', {
      class: `tab${sel.tab === 'files' ? ' on' : ''}`,
      href: href({ tab: null }),
      'aria-current': sel.tab === 'files' ? 'page' : null,
      title: 'The files changed (gt)',
      'data-key': 'files',
    }, 'Changes', page.fileCount != null && el('span', { class: 'n' }, num(page.fileCount))),
    // Commits pairs the commits with the ones you reviewed: from All changes
    // it goes to Since my review too. Without a mark the stack note says why
    // neither is there.
    el('a', {
      class: `tab${sel.tab === 'commits' ? ' on' : ''}${sel.stack.marked ? '' : ' disabled'}`,
      href: sel.stack.marked ? href({ since: 'review', tab: 'commits' }) : null,
      'aria-current': sel.tab === 'commits' ? 'page' : null,
      title: sel.stack.marked ? 'Pair the commits of each pull request with those you reviewed and show how each one changed, as git range-diff does (gt)'
        : 'Commits pairs the commits with those you reviewed: mark the stack reviewed first',
      'data-key': 'commits',
    }, 'Commits'));
  const reviewed = range.every((m, i) => m.tracked.reviewed === to[i].rev.sha);
  const mark = el('button', {
    class: reviewed ? 'btn toggle on' : 'btn primary',
    'data-key': 'mark',
    disabled: page.markingStack,
    title: reviewed ? 'Click to clear the marks of its pull requests'
      : `Mark the latest revision of each of its ${plural(range.length, 'pull request')} reviewed: from now on the stack opens on what changed since (:w)`,
    onclick: () => markStackReviewed(page, range, reviewed ? null : to),
  }, page.markingStack ? 'Marking…' : reviewed ? '✓ Stack reviewed' : 'Mark stack reviewed');
  page.bar.replaceChildren(el('span', { class: 'bar-title stack-span', title: 'The pull requests shown' }, stackSpan(range)),
    since, tabs, barEnd(view, aiButton(page), mark));
}

// markStackReviewed marks the members shown reviewed at the revisions to
// holds, or clears their marks. The diff being read stays; when its address
// does too, as from All changes, it is drawn again where it was read, for
// the stack note says whether there is a mark to go since.
async function markStackReviewed(page, range, to) {
  const { since, tab } = page.sel;
  page.markingStack = true;
  page.next = null;
  renderBar(page);
  let marked = Boolean(to);
  try {
    for (const [i, m] of range.entries()) {
      m.tracked = await api(prPath(m.tracked) + '/reviewed', { method: 'POST', body: { sha: to ? to[i].rev.sha : '' } });
      if (m.number === page.pr.number) page.pr = m.tracked;
    }
  } catch (err) {
    marked = false;
    alert(err.message);
  }
  page.markingStack = false;
  if (current !== page) return;
  if (marked) showNext(page, `${stackSpan(range)} marked reviewed`);
  history.replaceState(null, '', stackHash(page.pr, range[0].number, range[range.length - 1].number,
    { since: to || since === 'base' ? since : null, tab: tab === 'commits' ? tab : null }));
  const shown = page.shown;
  showSelection();
  if (shown && page.shown === shown) load(page, true);
}

// markStackSeen records the members shown as seen: the diff holds each at
// its latest revision.
function markStackSeen(page) {
  const { range, to } = page.sel.stack;
  if (!to) return;
  for (const m of range) {
    const t = m.tracked;
    if (m.marking || seenState(t, headOf(t), t.forcePushes) === 'seen') continue;
    m.marking = true;
    markSeen(t).then((marked) => {
      if (marked) m.tracked = marked;
    });
  }
}

// pullStackViewed takes, once a page, the Viewed marks GitHub has on the
// members of the stack shown; the page took this pull request's.
function pullStackViewed(page) {
  const { range, to } = page.sel.stack;
  if (!to) return;
  page.viewedPulled ||= new Set([page.pr.number]);
  for (const m of range) {
    if (page.viewedPulled.has(m.number)) continue;
    page.viewedPulled.add(m.number);
    pullViewed(page, m.tracked);
  }
}

// stackWaiting tells why the stack is not shown yet.
function stackWaiting(page) {
  const { stack, sel } = page;
  if (sel.stack.loading) return el('div', { class: 'loading' }, 'Loading the stack');
  const names = sel.stack.waiting.map((m) => `#${m.number}`).join(', ');
  if (page.stackSyncing) return el('div', { class: 'loading' }, `Syncing ${names}`);
  const errors = sel.stack.waiting.map((m) => stack.errors?.[m.number] && `#${m.number}: ${stack.errors[m.number]}`).filter(Boolean);
  // Without GitHub there was no sync to fail: its error says why.
  if (!errors.length && stack.error) errors.push(stack.error);
  return errorBox(`Could not sync ${names}${errors.length ? `\n${errors.join('\n')}` : ''}`);
}

// stackDiff is what load asks for and draws in the whole stack mode.
function stackDiff(page, sel, params) {
  const { pr } = page;
  const { range, to, from } = sel.stack;
  params.set('to', stackState(to));
  if (from.length) params.set('from', stackState(from));
  const span = stackSpan(range);
  const path = `/repos/${pr.owner}/${pr.repo}/stack`;
  if (sel.tab === 'commits') return { url: `${path}/rangediff?${params}`, render: (d) => [stackRangeDiffView(page, d)] };
  const byNumber = new Map(range.map((m) => [m.number, m]));
  const prTag = (n, link) => el(link ? 'a' : 'span', {
    class: 'tag pr-tag',
    href: link ? prHash({ owner: pr.owner, repo: pr.repo, number: n }) : null,
    style: memberStyle(page, n),
    title: `Changed by #${n} ${byNumber.get(n)?.title || ''}`,
  }, `#${n}`);
  return {
    url: `${path}/diff?${params}`,
    render: (d, previous) => {
      const comments = commentsOf(page, d, true);
      return [stackNote(page, d, reviewNote(page, comments, d)), diffView(page, d, {
        viewed: stackViewed(page, range, from),
        previous,
        what: from.length ? `what changed in ${span} since your review` : span,
        conflicts: d.conflicts,
        replays: d.replays,
        empty: !from.length ? undefined
          : d.rebased ? 'No changes since your review: the stack only moved to a new base.' : 'No changes since your review.',
        prTag: range.length > 1 ? prTag : null,
        comments,
      })];
    },
  };
}

// stackNote says what the diff of a stack shows as the diff note does: a
// sentence, then a row of short facts, their explanations in their titles:
// the base it is against, or the new one what you reviewed was replayed
// onto; why Since my review is off, while it is; and that the diff takes
// no review comments. The strip and the bar name the stretch shown: the
// sentence counts it, and says what the tags on the files mean in its
// title. Since your review each member is its tag and the revisions it
// went between, here only: the cards of the Stack tab leave them out.
function stackNote(page, d, review) {
  const { range, from, marked } = page.sel.stack;
  const fig = (t) => el('span', { class: 'n' }, t);
  const code = (t) => el('code', {}, t);
  const base = range[0].baseRef;
  const what = range.length > 1 ? fig(plural(range.length, 'pull request')) : el('b', {}, `#${range[0].number}`);
  const tags = range.length > 1 ? 'Each file is tagged with the pull requests that change it.' : null;
  const lines = [];
  if (!from.length) {
    lines.push(el('p', { class: 'sum-line', title: tags }, what, range.length > 1 ? ' at their latest revisions.' : ' at its latest revision.'),
      el('div', { class: 'sum-meta' },
        el('span', { title: `Against where the stack left ${base}` }, 'against ', code(base), ' at ', code(short(d.base))),
        // The bar's Since my review and Commits are off until there is a
        // mark: why is said here, not only in their titles.
        !marked && el('span', { title: `Since my review and Commits pair the members with the revisions you marked reviewed, from #${range[0].number} up` },
          `Since my review needs #${range[0].number} marked reviewed (:w)`),
        review));
  } else {
    const tracked = new Map(range.map((m) => [m.number, m.tracked]));
    lines.push(el('p', { class: 'sum-line', title: tags }, 'What changed in ', what, ' since your review.'),
      el('div', { class: 'sum-meta' },
        d.rebased && el('span', {
          title: `The stack moved to a new base in between (${short(d.fromBase)} → ${short(d.base)}): what you reviewed is replayed onto it first, `
            + `so the changes that came from ${base} are left out.`,
        }, 'replayed onto ', code(short(d.base))),
        review),
      el('ul', { class: 'stack-sides' }, d.members.map((m) => el('li', {},
        el('a', {
          class: 'tag pr-tag',
          href: prHash({ owner: page.pr.owner, repo: page.pr.repo, number: m.number }),
          style: memberStyle(page, m.number),
          title: `#${m.number} ${tracked.get(m.number)?.title || ''}`,
        }, `#${m.number}`),
        !m.from ? 'in full' : m.from === m.to ? `unchanged at r${m.to}` : `r${m.from} → r${m.to}`))));
  }
  const below = new Map(range.slice(1).map((m, i) => [m.number, range[i].number]));
  const behind = d.members.filter((m) => m.behind);
  if (behind.length) {
    lines.push(el('div', { class: 'warn why' },
      behind.map((m) => el('div', {}, `#${m.number} is not stacked on the latest revision of #${below.get(m.number)}: `,
        'its own changes are replayed onto it here, as stacking it again would.')),
      d.replays.length > 0 && [`${plural(d.replays.length, 'file')} did not replay cleanly; there the right side holds git's conflict markers, or the side git kept:`,
        pathList(page, d, d.replays)]));
  }
  const failed = range.filter((m) => page.stack.errors?.[m.number] || m.tracked.syncError);
  if (failed.length) {
    lines.push(el('div', { class: 'warn' }, `The last sync of ${failed.map((m) => `#${m.number}`).join(', ')} failed, `,
      'so the stack holds them as dejadiff last saw them, maybe without their latest push.'));
  }
  if (d.conflicts.length) {
    // As over a pull request's diff, the warning counts them and folds
    // their paths, and what the markers are is its title.
    lines.push(el('div', {
      class: 'warn why',
      title: 'What you reviewed is replayed onto the stack as it is now: there the left side holds git\'s conflict markers',
    }, `${plural(d.conflicts.length, 'file')} of what you reviewed did not replay cleanly`, pathList(page, d, d.conflicts)));
  }
  return el('div', { class: 'note summary' }, lines);
}

// pathList lists the paths of files in a warning: the first three, and the
// others folded under their count, so a long list does not push the diff
// down. A single one more is listed rather than counted. A path the diff
// has, on its new side or its old, goes to that file as its row in the
// tree does.
function pathList(page, d, paths) {
  const item = (path) => {
    const f = d.files?.find((x) => x.new === path || x.old === path);
    return el('li', {}, f ? el('a', {
      href: '#',
      onclick: (e) => {
        e.preventDefault();
        page.tree.querySelector(`[data-key="${CSS.escape(`file:${f.new}`)}"]`)?.click();
      },
    }, path) : path);
  };
  const shown = paths.length <= 4 ? paths : paths.slice(0, 3);
  return [el('ul', {}, shown.map(item)), paths.length > shown.length && el('details', { class: 'more-paths' },
    el('summary', {}, `${num(paths.length - shown.length)} more`), el('ul', {}, paths.slice(shown.length).map(item)))];
}

// stackRangeDiffView shows the range-diff of each member shown, between the
// revision you reviewed and its latest. The strip and the bar name the
// members: each one's heading says the revisions it went between and what
// its range-diff holds, in counts, as the line over a pull request's does.
function stackRangeDiffView(page, d) {
  const { pr } = page;
  const byNumber = new Map(page.sel.stack.range.map((m) => [m.number, m.tracked]));
  return el('div', {}, d.members.map((m) => {
    const tracked = byNumber.get(m.number);
    const rev = (n) => n && revByN(tracked, n);
    // No-break spaces keep the revisions together and each dot after a
    // word, so on a phone no line of the heading starts with a dot.
    const range = m.from ? `r${m.from}\u00a0→\u00a0r${m.to}` : `r${m.to}`;
    return el('section', { class: 'rd-member', style: memberStyle(page, m.number) },
      el('h3', {}, el('a', { href: prHash({ owner: pr.owner, repo: pr.repo, number: m.number }) }, `#${m.number}`), ' ', tracked.title,
        el('span', { class: 'rd-range', title: RD_HOW }, [range, rangeDiffCounts(m.text)].filter(Boolean).join('\u00a0· '))),
      rangeDiffEntries(tracked, m.text, rev(m.from), rev(m.to)));
  }));
}

// ---------- code owners ----------
//
// Which code owners of a diff are you, and so which of its files are
// yours, is lib/owners.ts's ownership.

// ownership is that of a diff on the page, null when its base has no
// CODEOWNERS file. A pull request of yours asks no review of you.
function ownership(page, d) {
  const authors = page.sel.stack ? page.sel.stack.range.map((m) => m.author) : [page.pr.author];
  return ownershipOf(page.me, d.codeowners?.path, authors);
}

// ownerGroups splits the files of a diff by their code owners, each group in
// the order its first file comes: the ones you own, yourself or through a
// team, then the ones of each other set of owners, then the ones nobody owns.
function ownerGroups(owners, files) {
  const yours = { key: 'yours', yours: true, names: [], files: [] };
  const others = new Map();
  for (const f of files) {
    if (owners.yours(f)) {
      yours.files.push(f);
      continue;
    }
    const names = f.owners?.names || [];
    const k = [...names].sort().join(' ');
    if (!others.has(k)) others.set(k, { key: `owners:${k}`, names, files: [] });
    others.get(k).files.push(f);
  }
  const nobody = others.get('');
  others.delete('');
  return [owners.me && yours, ...others.values(), nobody].filter(Boolean);
}

// ownerName is a code owner as the page shows it: a team without its
// organization, which every team of a repository shares (backend for
// @acme/backend); a person or an email address as it is. Titles keep the
// full name.
const ownerName = (n) => n.replace(/^@[^/]+\//, '');

// groupTitle names a group of files by owner, and groupNote says what it holds.
function groupTitle(owners, g) {
  if (g.yours) return owners.authored ? 'Owned by you' : 'Your review';
  return g.names.length ? g.names.map(ownerName).join(', ') : 'No code owner';
}

function groupNote(owners, g) {
  if (!g.yours) {
    return g.names.length ? `Files ${owners.file} gives ${g.names.join(', ')} as code owner${g.names.length > 1 ? 's' : ''}`
      : `Files ${owners.file} gives no code owner: anyone who can approve the pull request can approve them`;
  }
  const { login, teams } = owners.me;
  return [owners.authored ? `Files of your pull request that ${owners.file} gives you as code owner`
    : `Files ${owners.file} gives you as code owner, yourself or through a team: GitHub asks your review of them`,
  `You are @${login}${teams.length ? `, in ${teams.map((t) => `@${t}`).join(', ')}` : ''}`,
  owners.error && `Your teams are not known: ${owners.error}`].filter(Boolean).join('\n');
}

// ---------- code owners' approvals ----------
//
// With the reviewers, the server says for each set of code owners of the
// pull request's whole diff whether one of them approved: approved, waiting,
// or unknown when it can't tell, as for a team whose members the token can't
// read. The header has a chip for each set, and each owner group of the tree
// and the diff the mark of its sets.

const OWNER_STATES = {
  approved: ['✓', 'pass', 'Approved'],
  waiting: [GLYPHS.wait, 'wait', 'Waiting'],
  unknown: ['?', 'skip', 'Can’t tell'],
};

// ownerSetTitle says who a set of owners is, how many files they own, and
// who approved, who GitHub asks, or why dejadiff can't tell.
function ownerSetTitle(path, s) {
  const head = `${s.names.join(', ')}: code owner${s.names.length > 1 ? 's' : ''} of ${plural(s.files, 'file')}, as ${path} says`;
  if (s.state === 'approved') return `${head}\nApproved by ${s.approvedBy.join(', ')}`;
  if (s.state === 'unknown') return `${head}\nSomeone approved, but dejadiff can’t tell whether one of them did:\n${s.why}`;
  return `${head}\nWaiting for one of them to approve; GitHub asks ${s.asked?.length ? s.asked.join(', ') : 'none of them'}`;
}

// ownerChip is a set of code owners in the header: the glyph of its state,
// its owners, and who approved.
function ownerChip(path, s) {
  const [glyph, result] = OWNER_STATES[s.state];
  const title = ownerSetTitle(path, s);
  return el('span', { class: `owner-set checks-${result}`, title, 'aria-label': title },
    el('span', { class: 'ci', 'aria-hidden': 'true' }, glyph), s.names.map(ownerName).join(', '),
    s.state === 'approved' && el('span', { class: 'muted' }, ` by ${s.approvedBy.join(', ')}`));
}

// ownersLine says under the reviewers which sets of code owners approved
// and which still block the merge. Past 3, the approved ones fold behind
// their count until it is clicked. Nothing when the base has no CODEOWNERS.
function ownersLine(page) {
  const o = page.reviewers?.owners;
  if (!o || (!o.error && !o.sets?.length)) return null;
  const head = el('span', { class: 'reviewers-head' }, 'Code owners');
  if (o.error) {
    return el('p', { class: 'reviewers owners' }, head, el('span', { class: 'muted', title: o.error }, 'Can’t tell who approved'));
  }
  const approved = o.sets.filter((s) => s.state === 'approved');
  const fold = approved.length > 3 && !page.ownersOpen;
  const foldTitle = `Approved:\n${approved.map((s) => `${s.names.join(', ')} by ${s.approvedBy.join(', ')}`).join('\n')}`;
  return el('p', { class: 'reviewers owners' }, el('span', { class: 'reviewers-group' }, head,
    o.sets.filter((s) => s.state !== 'approved').map((s) => ownerChip(o.path, s)),
    fold ? el('button', {
      type: 'button',
      class: 'owner-set checks-pass more',
      title: foldTitle,
      onclick: () => {
        page.ownersOpen = true;
        renderHeader(page);
      },
    }, el('span', { class: 'ci', 'aria-hidden': 'true' }, '✓'), `${num(approved.length)} approved`)
      : approved.map((s) => ownerChip(o.path, s))));
}

// TOUCH_ORDER lists your threads touched first, then the ones not, then
// the ones the server could not tell about.
const TOUCH_ORDER = { touched: 0, untouched: 1, unknown: 2 };

// touchOf is how a thread you started stands since your comment, from the
// server's touched (markTouched in addressed.go): its state, its tag and
// what the tag's title says.
function touchOf(page, t) {
  const x = t.touched;
  if (!x) return { state: 'unknown', tag: 'can’t tell', title: 'Started on a commit dejadiff does not have' };
  const latest = (page.pr.revisions || []).findLast((r) => !r.missing)?.n;
  const span = `from r${x.since}${latest && latest !== x.since ? ` to r${latest}` : ''}`;
  if (x.deleted) return { state: 'touched', tag: 'file deleted', title: `The file was deleted ${span}` };
  if (x.changed) return { state: 'touched', tag: 'touched', title: `Its lines, or the 3 around them, changed ${span}${x.path ? `; the file is ${x.path} now` : ''}` };
  if (latest === x.since) return { state: 'untouched', tag: 'not touched', title: `No push since r${x.since}, which it was written on` };
  return { state: 'untouched', tag: 'not touched', title: `Its lines and the 3 around them are the same ${span}${x.path ? `; the file is ${x.path} now` : ''}` };
}

// yourThreadsLine says under the reviewers how many of the open threads
// you started the author touched since your comment: whether a revision
// pushed after it changed their lines. It opens to a list of them, each a
// way to the thread in Conversations.
function yourThreadsLine(page) {
  const me = page.me?.login?.toLowerCase();
  if (!me) return null;
  const mine = threadsOf(page).filter((t) => !t.resolved && t.comments[0]?.author?.toLowerCase() === me)
    .map((t) => ({ t, touch: touchOf(page, t) }))
    .sort((a, b) => TOUCH_ORDER[a.touch.state] - TOUCH_ORDER[b.touch.state]);
  if (mine.length === 0) return null;
  const touched = mine.filter((m) => m.touch.state === 'touched').length;
  const where = (t) => {
    const end = t.originalLine || t.line;
    const start = (t.originalLine ? t.originalStartLine : t.startLine) || end;
    const sign = t.side === 'LEFT' ? '−' : '';
    return t.file || !end ? t.path : `${t.path}:${sign}${start < end ? `${start}–${end}` : end}`;
  };
  return el('details', {
    class: 'your-threads',
    open: page.yourThreadsOpen || null,
    ontoggle: (e) => { page.yourThreadsOpen = e.target.open; },
  },
  el('summary', {}, el('span', { class: 'reviewers-head' }, 'Your threads'), ' ',
    el('b', {}, `${num(touched)} of ${num(mine.length)}`), ` touched since your comment`),
  el('ul', {}, mine.map(({ t, touch }) => el('li', {},
    el('button', {
      type: 'button',
      class: 'yt-item',
      title: `${touch.title}. Open the thread in Conversations`,
      onclick: () => {
        setRoom(page, true);
        pickThread(page, t);
      },
    },
    el('span', { class: `yt-tag ${touch.state}` }, touch.tag),
    el('code', {}, where(t)),
    t.comments[0] && el('span', { class: 'yt-excerpt' }, excerpt(t.comments[0].body)))))));
}

// ownerSetKey names a set of owners as the server's sets and the groups do.
const ownerSetKey = (names) => [...names].sort().join(' ');

// ownerMark is the mark of a group of files by owner, filled by
// paintOwnerMarks: it holds the sets of owners of its files.
function ownerMark(page, files) {
  if (page.sel?.stack) return null;
  const keys = [...new Set(files.filter((f) => f.owners?.names.length).map((f) => ownerSetKey(f.owners.names)))];
  if (!keys.length) return null;
  const mark = el('span', { class: 'owner-mark', 'data-sets': keys.join('\n') });
  paintMark(page, mark);
  return mark;
}

// paintOwnerMarks fills the marks of the groups once the approvals are read.
function paintOwnerMarks(page) {
  if (current !== page) return;
  for (const mark of app.querySelectorAll('.owner-mark')) paintMark(page, mark);
}

// paintMark shows on a group the state of its sets of owners: waiting if
// one waits, else can't tell if one can't, else approved.
function paintMark(page, mark) {
  const o = page.reviewers?.owners;
  const byKey = new Map((o?.sets || []).map((s) => [ownerSetKey(s.names), s]));
  const sets = mark.dataset.sets.split('\n').map((k) => byKey.get(k)).filter(Boolean);
  const state = ['waiting', 'unknown', 'approved'].find((st) => sets.some((s) => s.state === st));
  if (!state) {
    mark.replaceChildren();
    mark.className = 'owner-mark';
    mark.removeAttribute('title');
    return;
  }
  const [glyph, result, word] = OWNER_STATES[state];
  mark.className = `owner-mark ci checks-${result}`;
  mark.title = `${word}\n${sets.map((s) => ownerSetTitle(o.path, s)).join('\n\n')}`;
  mark.setAttribute('aria-label', mark.title);
  mark.textContent = glyph;
}

// ---------- review ----------
//
// A review is written in dejadiff and posted to GitHub in one go, as
// GitHub's own Start a review does. Until then its comments are drafts the
// server keeps with the pull request: on a line of the head, or of its merge
// base on the left side, on a file, or a reply to a review thread. GitHub
// takes a line comment only on a line of its diff of the pull request, a
// changed one or one of the 3 around it: the server gives each file of a
// diff whose right side is the head those lines, as its hunks. The threads
// come live from GitHub and show with their file. One editor, the composer,
// docked at the foot of the diff, writes every comment, and Submit review,
// in the bar, shows what will be posted, and where, before it posts.

const draftsOf = (pr) => pr?.review?.drafts || [];
const threadsOf = (page) => (Array.isArray(page.threads) ? page.threads : []);

// reviewHead is the revision review comments go on: the latest, the head of
// the pull request on GitHub, while dejadiff has it.
function reviewHead(pr) {
  const r = (pr.revisions || []).at(-1);
  return r && !r.missing && r.base ? r : null;
}

// commentsOf is what a diff of the pull request takes of review comments,
// by one rule: line comments on its right side when that is the head, and on
// its left side too when that is the head's merge base, in the built-in
// view; file comments on any file. The diff of a stack takes none. The names
// say what the sides are, for the reasons a line takes none.
function commentsOf(page, d, stack = false) {
  const { sel } = page;
  const head = stack ? null : reviewHead(page.pr);
  const right = Boolean(head) && d.to === head.sha;
  if (!stack) page.aiDiff = { from: d.from, to: d.to };
  return {
    page,
    stack,
    head,
    right,
    left: right && d.from === head.base,
    from: d.from,
    to: d.to,
    builtin: prefs.engine === 'builtin',
    rightName: sel.commit ? `commit ${short(sel.commit)}` : `r${sel.to}`,
    leftName: sel.commit ? 'the commit’s parent' : `r${sel.from}, an older revision`,
  };
}

// takeReview puts the review the server answered with on the page's pull
// request, where the page reads it; the rest of the pull request stays as
// the page has it. An open review dialog draws again when the drafts changed,
// so that it posts what it shows.
function takeReview(page, review) {
  const was = JSON.stringify(draftsOf(page.pr));
  page.pr.review = review || {};
  if (JSON.stringify(draftsOf(page.pr)) !== was) redrawReview(page);
}

// pendingOnGitHub tells whether a review of yours is pending on GitHub: its
// comments show among the threads, to you alone.
const pendingOnGitHub = (page) => threadsOf(page).some((t) => t.comments.some((c) => c.pending));

// loadThreads asks GitHub for the review threads of the pull request, and
// shows them, or why it could not. page.threadsReading says a read is on
// its way: a thread resolved meanwhile reads them again after it.
async function loadThreads(page) {
  const seq = (page.threadsSeq = (page.threadsSeq || 0) + 1);
  page.threadsReading = true;
  let threads;
  try {
    threads = (await api(prPath(page.pr) + '/threads')).threads || [];
    for (const t of threads) t.comments ||= [];
  } catch (err) {
    threads = { error: err.message };
  }
  if (current !== page || page.threadsSeq !== seq) return;
  page.threadsReading = false;
  page.threads = threads;
  renderHeader(page);
  drawReview(page);
}

// ---------- the list of Conversations ----------
//
// The list down the left of Conversations holds the review threads of the
// pull request, grouped by file, the open ones by default, to filter and read:
// by words in them or their file, by state, by who started them or wrote in
// them, by file, outdated or not, by bots or people, the ones waiting on
// you (open, the last word someone else's, on your pull request or in a
// thread you wrote in) and the ones with a draft of yours. A thread picked
// is read at the right (renderReader), and from there opens in the diff,
// under its line or over its file; one the diff does not show is in the
// diff from the base at the latest push, which goes there first. The
// filters last while the page does.

const THREAD_FILTER = { q: '', state: 'open', by: '', in: '', file: '', outdated: 'any', bots: 'any', waiting: false, mine: false, drafts: false };

// threadFacts is what the filters read of a thread.
function threadFacts(page, t) {
  const me = page.me?.login?.toLowerCase();
  const authors = t.comments.map((c) => c.author || 'ghost');
  const last = authors.at(-1);
  const isMe = (a) => Boolean(me) && a.toLowerCase() === me;
  const drafts = draftsOf(page.pr).filter((d) => d.thread === t.id);
  return {
    starter: authors[0] || 'ghost',
    authors: [...new Set(authors)],
    bot: botThread(t),
    mine: authors.some(isMe),
    drafts: drafts.length,
    waiting: !t.resolved && Boolean(last) && !isMe(last) && (authors.some(isMe) || isMe(page.pr.author || '')),
    last: t.comments.at(-1)?.at,
  };
}

// parseSearch reads a search as the pull request list does on the server
// (query.go): words and "quoted phrases" that must all hold, AND, OR and NOT
// in upper case, a - before a word for NOT, parentheses to group; NOT binds
// tightest, then AND, then OR. term turns one { key, value } into a test,
// key the lower case word before a colon ('' for none) and value lower
// case, or null for a term that means nothing. It returns a test of the
// whole, or null for an empty search; what does not parse whole is read as
// far as it makes sense.
function parseSearch(s, term) {
  const toks = [];
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(' || c === ')') { toks.push({ op: c }); i++; continue; }
    if (c === '-' && i + 1 < s.length && !/[\s)]/.test(s[i + 1])) { toks.push({ op: 'NOT' }); i++; continue; }
    let w = '';
    let quoted = false;
    let colon = -1;
    while (i < s.length && !/[\s()]/.test(s[i])) {
      if (s[i] === '"') {
        quoted = true;
        for (i++; i < s.length && s[i] !== '"'; i++) w += s[i];
        i++;
        continue;
      }
      if (s[i] === ':' && colon < 0 && !quoted) colon = w.length;
      w += s[i++];
    }
    if (!quoted && ['AND', 'OR', 'NOT'].includes(w)) toks.push({ op: w });
    else if (colon > 0 && colon < w.length - 1) toks.push({ key: w.slice(0, colon).toLowerCase(), value: w.slice(colon + 1).toLowerCase() });
    else if (w) toks.push({ key: '', value: w.toLowerCase() });
  }
  const peek = () => toks[0]?.op;
  const both = (a, b) => (a && b ? (x) => a(x) && b(x) : a || b);
  const either = (a, b) => (a && b ? (x) => a(x) || b(x) : a || b);
  const not = () => {
    switch (peek()) {
      case 'NOT': {
        toks.shift();
        const q = not();
        return q && ((x) => !q(x));
      }
      case '(': {
        toks.shift();
        const q = or();
        if (peek() === ')') toks.shift();
        return q;
      }
      case 'AND': case 'OR': case ')': return null;
    }
    return toks.length ? term(toks.shift()) : null;
  };
  const and = () => {
    let q = null;
    while (toks.length && peek() !== 'OR' && peek() !== ')') {
      if (peek() === 'AND') toks.shift();
      else q = both(q, not());
    }
    return q;
  };
  function or() {
    let q = and();
    while (peek() === 'OR') {
      toks.shift();
      q = either(q, and());
    }
    return q;
  }
  let q = null;
  while (toks.length) {
    if (peek() === ')') toks.shift();
    else q = both(q, or());
  }
  return q;
}

// queryField is a search box that reads whole however long its search: a
// textarea of one line that wraps and grows a line at a time (field-sizing
// in style.css), in a span of cls with extra after it. It takes no line
// break: Enter is left to the page, and a pasted or dropped one turns to a
// space, as an undoable insert. Its × clears it, as the search inputs it
// replaces did, while it holds text.
function queryField(cls, attrs, ...extra) {
  const { value = '', ...rest } = attrs;
  const field = el('textarea', { rows: 1, spellcheck: 'false', autocomplete: 'off', enterkeyhint: 'search', ...rest });
  field.value = value;
  const oneLine = (t) => t.replace(/\r\n?|\n/g, ' ');
  field.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') e.preventDefault();
    if (e.inputType !== 'insertFromPaste' && e.inputType !== 'insertFromDrop') return;
    const text = e.data ?? e.dataTransfer?.getData('text/plain');
    if (!text || !/[\r\n]/.test(text)) return;
    e.preventDefault();
    // execCommand keeps the insert on the undo stack, which setting the
    // value would empty.
    document.execCommand('insertText', false, oneLine(text));
  });
  // Any other way a line break gets in, it goes ahead of the page's own
  // listeners, which then see one line.
  field.addEventListener('input', () => {
    if (!/[\r\n]/.test(field.value)) return;
    const before = oneLine(field.value.slice(0, field.selectionStart));
    field.value = oneLine(field.value);
    field.setSelectionRange(before.length, before.length);
  }, { capture: true });
  const clear = el('button', {
    class: 'query-clear', type: 'button', tabindex: '-1', title: 'Clear the search', 'aria-label': 'Clear the search',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => {
      field.value = '';
      field.focus();
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
  }, '×');
  return el('span', { class: `query-box ${cls}` }, field, clear, extra);
}

// SEARCH_OPS are the operators a search box suggests, with what each does.
const SEARCH_OPS = [['AND', 'both sides hold'], ['OR', 'either side holds'], ['NOT', 'leaves out what follows']];
let suggestIds = 0;

// searchSuggest opens a list under a search box that parseSearch reads,
// for the word at the caret: the qualifiers and operators that word begins,
// and with key: typed the values of that key that hold what follows it, or
// those values for a bare word. keys() gives the qualifiers, each { key,
// hint, values }, values() giving { value, hint, node } where it has any.
// ↓ and ↑ pick a suggestion, Tab takes the one picked or the first, Enter
// the one picked (else the box does what it did), a click takes one and Esc
// closes the list. The list shows with the focus in the box and goes with it.
function searchSuggest(input, keys) {
  const list = el('ul', { class: 'suggest', role: 'listbox', id: `suggest-${++suggestIds}`, hidden: true });
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  let items = [];
  let active = -1;
  let at = { begin: 0, caret: 0, word: '' };
  const quote = (v) => (/[\s()"]/.test(v) ? `"${v.replaceAll('"', '')}"` : v);
  // The word at the caret starts after the last space or parenthesis not
  // in quotes, and after a - that leaves it out.
  const word = () => {
    const s = input.value;
    const caret = input.selectionStart ?? s.length;
    let begin = 0;
    let quoted = false;
    for (let i = 0; i < caret; i++) {
      if (s[i] === '"') quoted = !quoted;
      else if (!quoted && /[\s()]/.test(s[i])) begin = i + 1;
    }
    if (s[begin] === '-' && begin < caret) begin++;
    return { begin, caret, word: s.slice(begin, caret), before: s.slice(0, begin).trim() };
  };
  const matching = (values, part) => {
    const hits = values.filter((v) => v.value.toLowerCase().includes(part));
    return [...hits.filter((v) => v.value.toLowerCase().startsWith(part)), ...hits.filter((v) => !v.value.toLowerCase().startsWith(part))];
  };
  const suggestions = () => {
    const w = at.word.toLowerCase();
    const colon = w.indexOf(':');
    const all = keys();
    if (colon > 0) {
      const k = all.find((x) => x.key === w.slice(0, colon));
      const part = w.slice(colon + 1).replaceAll('"', '');
      return k?.values ? matching(k.values(), part).map((v) => ({ text: `${k.key}:${quote(v.value)}`, show: v.node || v.value, hint: v.hint, done: true })) : [];
    }
    const out = all.filter((k) => k.key.startsWith(w)).map((k) => ({ text: `${k.key}:`, show: `${k.key}:`, hint: k.hint }));
    // AND and OR join to what comes before; NOT may start the search.
    const ops = SEARCH_OPS.filter(([op]) => (at.before || op === 'NOT') && op.startsWith(at.word.toUpperCase()) && op !== at.word);
    out.push(...ops.map(([op, hint]) => ({ text: op, show: op, hint, done: true, op: true })));
    if (w) {
      for (const k of all.filter((x) => x.values)) {
        out.push(...matching(k.values(), w).filter((v) => v.value.toLowerCase().startsWith(w)).slice(0, 3).map((v) => ({ text: `${k.key}:${quote(v.value)}`, show: [`${k.key}:`, v.node || v.value], hint: v.hint, done: true })));
      }
    }
    return out.filter((it) => it.text.toLowerCase() !== w);
  };
  const place = () => {
    const r = input.getBoundingClientRect();
    list.style.top = `${r.bottom + 4}px`;
    list.style.minWidth = `${Math.min(r.width, innerWidth - 16)}px`;
    list.style.left = `${Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8))}px`;
  };
  const close = () => {
    if (list.hidden) return;
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    document.removeEventListener('scroll', place, true);
    removeEventListener('resize', place);
  };
  const draw = () => {
    list.replaceChildren(...items.map((it, i) => el('li', {
      role: 'option', id: `${list.id}-${i}`, class: i === active ? 'on' : null, 'aria-selected': String(i === active),
      onmousedown: (e) => {
        e.preventDefault();
        take(i);
      },
    }, el('span', { class: `s-text${it.op ? ' s-op' : ''}` }, it.show), it.hint && el('span', { class: 's-hint' }, it.hint))),
    el('li', { class: 's-foot', 'aria-hidden': 'true' }, '↑↓ choose · Tab complete · Esc close'));
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
      list.children[active].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const open = () => {
    if (document.activeElement !== input) return;
    at = word();
    items = suggestions().slice(0, 12);
    if (!items.length) {
      close();
      return;
    }
    active = Math.min(active, items.length - 1);
    // The box is drawn before it is in the page: the list follows it there.
    if (list.parentNode !== input.parentNode) input.after(list);
    if (list.hidden) {
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      document.addEventListener('scroll', place, true);
      addEventListener('resize', place);
    }
    draw();
    place();
  };
  // take puts a suggestion in place of the word at the caret, a space after
  // a whole term, and lets the box know as typing would.
  const take = (i) => {
    const it = items[i];
    const s = input.value;
    const after = s.slice(at.caret);
    const space = it.done && !/^\s/.test(after) ? ' ' : '';
    input.value = s.slice(0, at.begin) + it.text + space + after;
    const pos = at.begin + it.text.length + space.length;
    input.setSelectionRange(pos, pos);
    active = -1;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // A box drawn again gets its caret back after the focus: wait for it.
  input.addEventListener('focus', () => setTimeout(open));
  input.addEventListener('click', open);
  input.addEventListener('input', () => {
    active = -1;
    open();
  });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (list.hidden) {
      if (e.key === 'ArrowDown' && !e.altKey) {
        e.preventDefault();
        open();
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        active = e.key === 'ArrowDown' ? (active + 1) % items.length : (active <= 0 ? items.length : active) - 1;
        draw();
        return;
      case 'Tab':
        if (e.shiftKey || !at.word) return;
        e.preventDefault();
        take(Math.max(active, 0));
        return;
      case 'Enter':
        if (active < 0) {
          close();
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        take(active);
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
        setTimeout(open);
        return;
    }
    if (escaped(e)) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
}

// threadTerm is the test of one term of the search of the review threads:
// words look in the file and in each comment and its author; author: is
// someone who wrote in it, file: a part of its path, is: one of resolved,
// open, outdated, bot, waiting (on you) and mine (you wrote in it).
function threadTerm(page, t, { key, value }) {
  const x = threadFacts(page, t);
  const has = (v) => [t.path, ...t.comments.map((c) => `${c.author} ${c.body}`)].some((s) => s.toLowerCase().includes(v));
  switch (key) {
    case '': return () => has(value);
    case 'author': return () => x.authors.some((a) => a.toLowerCase() === value);
    case 'file': return () => t.path.toLowerCase().includes(value);
    case 'is': {
      const is = { resolved: Boolean(t.resolved), open: !t.resolved, outdated: Boolean(t.outdated), bot: x.bot, waiting: x.waiting, mine: x.mine };
      if (Object.hasOwn(is, value)) return () => is[value];
    }
  }
  return () => has(`${key}:${value}`);
}

// threadMatches tells whether a thread passes the filters, all of them, or
// all but the one named by but, to count what each choice would show.
function threadMatches(page, t, f, but) {
  const x = threadFacts(page, t);
  const q = parseSearch(f.q, (term) => threadTerm(page, t, term));
  const test = {
    q: () => !q || q(),
    state: () => f.state === 'all' || (f.state === 'open') !== Boolean(t.resolved),
    by: () => !f.by || x.starter === f.by,
    in: () => !f.in || x.authors.includes(f.in),
    file: () => !f.file || t.path === f.file,
    outdated: () => f.outdated === 'any' || (f.outdated === 'only') === Boolean(t.outdated),
    bots: () => f.bots === 'any' || (f.bots === 'only') === x.bot,
    waiting: () => !f.waiting || x.waiting,
    mine: () => !f.mine || x.mine,
    drafts: () => !f.drafts || x.drafts > 0,
  };
  return Object.entries(test).every(([k, ok]) => k === but || ok());
}

// filterCount counts the filters set apart from the words, the state and
// Your turn, which show on their own.
const filterCount = (f) => Object.keys(THREAD_FILTER).filter((k) => !['q', 'state', 'waiting'].includes(k) && f[k] !== THREAD_FILTER[k]).length;

// setThreadFilter changes the filters and draws the tab again.
function setThreadFilter(page, change) {
  page.threadFilter = { ...page.threadFilter, ...change };
  renderThreadPanel(page);
}

// renderThreadPanel draws the list of Conversations as the Files tab is drawn: how
// far the review is resolved over a meter, the search box with the button
// that shows the filters, a row of chips that pick the state and the
// threads waiting on you, the filters when shown or the ones set as chips
// that clear them, then the threads under a row for each file, as the
// tree's.
function renderThreadPanel(page) {
  const box = page.threadPanel;
  if (!box || !page.roomOpen) return;
  const f = (page.threadFilter ||= { ...THREAD_FILTER });
  const all = threadsOf(page);
  // The Discussion heads the list whatever the threads are: it is the pull
  // request's own conversation, and the first thing Conversations shows.
  const lead = [talkItem(page), el('h2', { class: 'cv-rail-head' }, 'Review threads')];
  if (page.threads?.error || !Array.isArray(page.threads)) {
    page.threadOrder = [TALK_ITEM];
    page.threadPicked = TALK;
    keepFocus(box, () => box.replaceChildren(...lead, page.threads?.error
      ? el('div', { class: 'empty error' }, `Could not read the review threads from GitHub: ${page.threads.error}`)
      : el('div', { class: 'loading' }, 'Reading the review threads')));
    return;
  }
  const me = page.me?.login;
  const name = (a) => (me && a.toLowerCase() === me.toLowerCase() ? `${a} (you)` : a);
  // A choice counts the threads it would show with the other filters kept.
  const count = (key, value) => all.filter((t) => threadMatches(page, t, { ...f, [key]: value }, null)).length;
  const seg = (key, options, label) => el('div', { class: 'tf-seg', role: 'group', 'aria-label': label },
    options.map(([value, text]) => el('button', {
      class: 'ctl', type: 'button', 'aria-pressed': String(f[key] === value), 'data-key': `tf:${key}:${value}`,
      onclick: () => setThreadFilter(page, { [key]: value }),
    }, text)));
  const people = (key) => {
    const counts = new Map();
    for (const t of all.filter((x) => threadMatches(page, x, f, key))) {
      const x = threadFacts(page, t);
      for (const a of key === 'by' ? [x.starter] : x.authors) counts.set(a, (counts.get(a) || 0) + 1);
    }
    if (f[key] && !counts.has(f[key])) counts.set(f[key], 0);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const select = (key, label, options, any) => el('label', { class: 'tf-field' }, el('span', {}, label),
    el('select', { 'data-key': `tf:${key}`, onchange: (e) => setThreadFilter(page, { [key]: e.target.value }) },
      el('option', { value: '' }, any),
      options.map(([value, text, n]) => el('option', { value, selected: f[key] === value }, `${text} (${num(n)})`))));
  // A chip of the triage row: pressed, it fills, as the Files tab's do, and
  // pressed again lets go, to off: every thread for the state, false for a
  // toggle.
  const chip = (key, value, off, label, title, cls, n) => el('button', {
    type: 'button', class: `triage ${cls}`, 'aria-pressed': String(f[key] === value), 'data-key': `tf:${key}:${value}`, title,
    onclick: () => setThreadFilter(page, { [key]: f[key] === value ? off : value }),
  }, label, n != null && el('span', { class: 'n' }, num(n)));
  const files = (() => {
    const counts = new Map();
    for (const t of all.filter((x) => threadMatches(page, x, f, 'file'))) counts.set(t.path, (counts.get(t.path) || 0) + 1);
    if (f.file && !counts.has(f.file)) counts.set(f.file, 0);
    return [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([p, n]) => [p, p.split('/').pop(), n]);
  })();
  const set = filterCount(f);
  page.threadFiltersOpen ??= false;
  const searchBox = queryField('tf-query', {
    class: 'filter-text query tf-search', placeholder: 'Filter comments', 'aria-label': 'Filter the review threads: words, author:, file:, is:, OR, NOT', value: f.q, 'data-key': 'tf:q',
    title: 'Words in the comments or their file, or author:, file:, is:open, is:waiting… joined by OR and NOT',
    // The text is kept as typed, so a draw on its way keeps it too; the
    // list follows once the typing pauses, and a word being composed is
    // left alone until it is done.
    oninput: (e) => {
      f.q = e.target.value;
      clearTimeout(page.threadSearch);
      if (!e.isComposing) page.threadSearch = setTimeout(() => renderThreadPanel(page), 150);
    },
  });
  const search = searchBox.querySelector('textarea');
  searchSuggest(search, () => {
    const facts = all.map((t) => threadFacts(page, t));
    const isMe = (a) => Boolean(me) && a.toLowerCase() === me.toLowerCase();
    return [
      { key: 'author', hint: 'wrote in it', values: () => [...new Set(facts.flatMap((x) => x.authors))].sort().map((a) => ({ value: a, hint: isMe(a) ? 'you' : '' })) },
      { key: 'file', hint: 'its path holds', values: () => [...new Set(all.map((t) => t.path))].sort().map((p) => ({ value: p })) },
      { key: 'is', hint: 'state or kind', values: () => [['open', 'not resolved'], ['resolved', ''], ['outdated', ''], ['bot', 'only apps wrote'], ['waiting', 'on you'], ['mine', 'you wrote in it']].map(([value, hint]) => ({ value, hint })) },
    ];
  });
  const toggle = el('button', {
    class: `btn small ctl tf-toggle${set ? ' on' : ''}`, type: 'button', 'aria-expanded': String(page.threadFiltersOpen), 'data-key': 'tf:toggle',
    title: `Filters${set ? `: ${plural(set, 'filter')} set` : ''}. By author, file, outdated, bots and more`,
    'aria-label': set ? `Filters, ${plural(set, 'filter')} set` : 'Filters',
    onclick: () => {
      page.threadFiltersOpen = !page.threadFiltersOpen;
      renderThreadPanel(page);
    },
  }, el('span', { class: 'funnel', 'aria-hidden': 'true', html: '<svg viewBox="0 0 16 16"><path d="M2.25 3h11.5L9.25 8.6v4.15l-2.5 1.25V8.6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>' }),
  set > 0 && el('span', { class: 'n', 'aria-hidden': 'true' }, num(set)));
  // How far the review is resolved, as the Files tab says how far it is viewed.
  const resolved = all.filter((t) => t.resolved).length;
  const progress = all.length > 0 && el('div', { class: 'tree-progress tf-progress' },
    el('span', {}, `${num(resolved)} of ${plural(all.length, 'thread')} resolved`),
    el('span', { class: 'meter', 'aria-hidden': 'true' }, el('i', { style: `width: ${((100 * resolved) / all.length).toFixed(1)}%` })));
  // The state, and the threads waiting on you, a tap away, as the Files
  // tab's triage: Open or Resolved pressed shows those, neither every
  // thread. The rest of the filters fold under the funnel.
  const waiting = count('waiting', true);
  const triage = el('div', { class: 'tree-triage tf-triage', role: 'group', 'aria-label': 'Show the threads by state' },
    chip('state', 'open', 'all', 'Open', f.state === 'open' ? 'Threads not resolved yet. Press again for every thread' : 'Threads not resolved yet', 't-new', count('state', 'open')),
    chip('state', 'resolved', 'all', 'Resolved', f.state === 'resolved' ? 'Threads resolved. Press again for every thread' : 'Threads resolved', 't-viewed', count('state', 'resolved')),
    (waiting > 0 || f.waiting) && chip('waiting', true, false, 'Your turn',
      'Waiting on you: open, and the last word is someone else’s, on your pull request or in a thread you wrote in', 't-again tf-turn', waiting));
  const filters = page.threadFiltersOpen && el('div', { class: 'tf-filters' },
    el('div', { class: 'tf-pair' },
      select('by', 'Started by', people('by').map(([a, n]) => [a, name(a), n]), 'Anyone'),
      select('in', 'Commented by', people('in').map(([a, n]) => [a, name(a), n]), 'Anyone')),
    select('file', 'File', files, 'Any file'),
    el('div', { class: 'tf-line' }, el('span', {}, 'Outdated'), seg('outdated', [['any', 'Any'], ['hide', 'Hide'], ['only', 'Only']], 'Outdated threads')),
    el('div', { class: 'tf-line' }, el('span', {}, 'Bots'), seg('bots', [['any', 'Any'], ['hide', 'Hide'], ['only', 'Only']], 'Threads only apps wrote')),
    el('div', { class: 'tf-toggles' },
      chip('mine', true, false, 'You wrote in it', 'Threads with a comment of yours', '', null),
      chip('drafts', true, false, 'Your drafts', 'Threads with a reply of yours not posted yet', '', null)),
    set > 0 && el('button', { class: 'linkish tf-clear', type: 'button', 'data-key': 'tf:clear', onclick: () => setThreadFilter(page, { ...THREAD_FILTER, q: f.q, state: f.state, waiting: f.waiting }) }, 'Clear filters'));
  // The filters set, as chips that clear them, while the filters are folded.
  const chipText = { by: () => `Started by ${f.by}`, in: () => `With ${f.in}`, file: () => f.file.split('/').pop(), outdated: () => (f.outdated === 'only' ? 'Outdated only' : 'No outdated'),
    bots: () => (f.bots === 'only' ? 'Bots only' : 'No bots'), mine: () => 'You wrote in it', drafts: () => 'Your drafts' };
  const chips = !page.threadFiltersOpen && set > 0 && el('div', { class: 'tf-chips' },
    Object.keys(chipText).filter((k) => f[k] !== THREAD_FILTER[k]).map((k) => el('button', {
      class: 'tf-chip', type: 'button', 'data-key': `tf:chip:${k}`, title: 'Clear this filter',
      onclick: () => setThreadFilter(page, { [k]: THREAD_FILTER[k] }),
    }, chipText[k](), el('span', { class: 'x', 'aria-hidden': 'true' }, '×'))));
  const shown = all.filter((t) => threadMatches(page, t, f, null));
  const byFile = new Map();
  for (const t of shown) byFile.set(t.path, [...(byFile.get(t.path) || []), t]);
  const at = (t) => (t.file ? 0 : t.line || t.originalLine || 0);
  const groups = [...byFile].sort((a, b) => a[0].localeCompare(b[0])).map(([path, ts]) => [path, ts.sort((a, b) => at(a) - at(b))]);
  // The reader steps through the threads in the list's order, and reads
  // the first one listed until one is picked; the one picked stays read
  // when a filter takes it out of the list, as one just resolved.
  page.threadOrder = [TALK_ITEM, ...groups.flatMap(([, ts]) => ts)];
  if (page.threadPicked !== TALK && !all.some((t) => t.id === page.threadPicked)) page.threadPicked = TALK;
  const list = shown.length ? el('div', { class: 'tf-list' }, groups.map(([path, ts]) => el('section', { class: 'tf-group' },
    el('h3', { title: path }, el('span', { class: 'ficon', 'aria-hidden': 'true', html: ICON.file }),
      el('b', {}, path.split('/').pop()), el('span', { class: 'dir' }, el('bdi', {}, path.slice(0, path.lastIndexOf('/')))),
      el('span', { class: 'n' }, num(ts.length))),
    el('div', { class: 'tf-items' }, ts.map((t) => threadItem(page, t))))))
    : threadsEmpty(page, all, f);
  const had = box.contains(document.activeElement);
  keepFocus(box, () => box.replaceChildren(...lead,
    el('div', { class: 'tf-head' }, progress, el('div', { class: 'tf-row' }, searchBox, toggle), triage, filters, chips),
    list));
  roveStop(box, box.querySelector('.tf-item[aria-current]'));
  // A chip or a thread a filter took away gives the focus to Filters.
  if (had && !box.contains(document.activeElement)) box.querySelector('[data-key="tf:toggle"]').focus({ preventScroll: true });
}

// threadsEmpty says why the list of Conversations shows no thread, with the way out
// where a filter or the search is why.
function threadsEmpty(page, all, f) {
  const narrowed = f.q.trim() || filterCount(f) > 0 || f.waiting;
  const [head, sub] = !all.length ? ['No review threads yet', 'Comment on a line from its number in the diff.']
    : narrowed ? ['Nothing matches', 'No thread matches the search and the filters.']
      : f.state === 'open' ? ['All resolved', `Every one of the ${plural(all.length, 'thread')} is resolved.`]
        : ['No thread here', ''];
  return el('div', { class: 'tf-empty' },
    el('span', { class: 'tf-empty-icon', 'aria-hidden': 'true', html: COMMENT_ICON }),
    el('b', {}, head), sub && el('span', {}, sub),
    narrowed && el('button', { class: 'btn small ctl', type: 'button', 'data-key': 'tf:reset', onclick: () => setThreadFilter(page, { ...THREAD_FILTER, state: f.state }) }, 'Clear search and filters'));
}

// excerpt is the start of a comment as a row shows it: its inline code in
// the code face, a fence's marks dropped, so its code reads as text.
const excerpt = (body) => withCode(body.replace(/^```\w*\s*$/gm, '').replace(/\s*\n\s*/g, ' ').slice(0, 600));

// COMMENT_ICON is a speech bubble, drawn in the colour of its text.
const COMMENT_ICON = glyph('<path d="M1 2.75C1 1.78 1.78 1 2.75 1h10.5c.97 0 1.75.78 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.6 2.6A1.2 1.2 0 0 1 4.4 13.75V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .14.11.25.25.25h2.4a.75.75 0 0 1 .75.75v1.94l2.6-2.47a.75.75 0 0 1 .52-.22h4.28a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/>');

// threadItem is a thread in the list of Conversations, a card: who
// started it, on what line, how long ago its last word was; its first
// words, and the last comment's under them when there are more; how many
// comments it holds and who else wrote in it, and what else it is, in words. One waiting on you says so in the warning's
// colour; a resolved one steps back; the one read is lit.
function threadItem(page, t) {
  const x = threadFacts(page, t);
  const first = t.comments[0];
  const last = t.comments.length > 1 && t.comments.at(-1);
  const n = t.comments.length + (t.more || 0);
  const others = x.authors.filter((a) => a !== x.starter);
  const where = t.file ? 'file' : threadLines(t).replace(/^[+−]/, 'L');
  const facts = [t.outdated && 'outdated', x.bot && 'bot', x.drafts > 0 && plural(x.drafts, 'draft')].filter(Boolean);
  return el('button', {
    class: `tf-item${t.resolved ? ' resolved' : ''}${x.waiting ? ' waiting' : ''}`, type: 'button', 'data-key': `tf:item:${t.id}`,
    'aria-current': page.threadPicked === t.id ? 'true' : null,
    title: `Read the thread on ${t.path}, ${threadWhere(t)}`,
    onclick: () => pickThread(page, t),
  },
  el('span', { class: 'tf-item-head' }, avatar(x.starter), el('b', {}, x.starter),
    el('span', { class: `lref ${t.file || t.outdated ? 'old' : t.side === 'LEFT' ? 'del' : 'add'}`, title: t.side === 'LEFT' ? 'On the left side' : null }, where),
    el('span', { class: 'spacer' }), el('span', { class: 'tf-when', title: `Last comment ${ago(x.last)}, ${when(x.last)}` }, shortAge(x.last))),
  first && el('span', { class: 'tf-excerpt' }, excerpt(first.body)),
  last && el('span', { class: 'tf-reply', title: `Last comment, by ${last.author || 'ghost'}` }, avatar(last.author || 'ghost'),
    el('span', { class: 'tf-reply-text' }, el('b', {}, last.author || 'ghost'), ' ', excerpt(last.body))),
  el('span', { class: 'tf-meta' },
    el('span', { class: 'tf-count', title: plural(n, 'comment') }, el('span', { class: 'ficon', 'aria-hidden': 'true', html: COMMENT_ICON }), num(n)),
    others.length > 0 && el('span', { class: 'tf-people', title: `Also ${others.join(', ')}` }, others.slice(0, 3).map((a) => avatar(a)),
      others.length > 3 && el('span', { class: 'more' }, `+${others.length - 3}`)),
    facts.length > 0 && el('span', { class: 'tf-facts' }, facts.join(' · ')),
    el('span', { class: 'spacer' }),
    x.waiting && el('span', { class: 'tf-tag waiting' }, 'Your turn'),
    t.resolved && el('span', { class: 'tf-tag done' }, 'Resolved')));
}

// goThread opens a thread in the diff and puts the eye on it: its file,
// then its card, opened, under its line or over the file. A thread the
// diff does not show is in the diff from the base at the latest push: the
// tab goes there first, unless it is there already. From a click on a
// narrow screen the column folds, as a file picked from it does.
function goThread(page, t, picked) {
  // From Conversations it goes back to the code, the thread kept picked.
  page.threadPicked = t.id;
  if (page.roomOpen) setRoom(page, false);
  const section = [...page.content.querySelectorAll('section.file')].find((s) => s.newPath === t.path);
  const head = reviewHead(page.pr);
  const atBase = page.sel?.from === 'base' && page.sel?.to === head?.n && !page.sel?.commit && page.sel?.tab !== 'commits';
  if (!section) {
    if (atBase || !head) {
      say('This thread’s file is not in the diff.');
      return;
    }
    location.hash = prHash(page.pr, { from: 'base', to: head.n });
    page.goThread = { id: t.id, hash: location.hash };
    return;
  }
  if (picked && narrowNav.matches) page.side.classList.add('folded');
  // A thread the View menu hides shows in its file, with the others it hides.
  if (threadHidden(t)) {
    (page.threadsShown ||= new Set()).add(t.path);
    drawReview(page);
  }
  (page.threadsOpen ||= new Map()).set(t.id, true);
  section.reveal((body) => {
    const card = body.revealThread?.(t) || section.querySelector(`details.thread[data-thread="${CSS.escape(t.id)}"]`);
    if (!card) return;
    card.open = true;
    scrollToLine(card);
    card.classList.add('flash');
    card.addEventListener('animationend', () => card.classList.remove('flash'), { once: true });
    card.querySelector('summary')?.focus({ preventScroll: true });
  });
}

// ---------- Conversations ----------
//
// The review threads have a room of their own, in place of the code: a
// switch in the header, or gc, goes from one to the other. Down its left the
// threads are listed to triage: by state, Your
// turn, words and filters, under their files. At its right the one picked
// is read whole, at a reading width: its file and lines, the code it is on
// as GitHub quotes it, every comment, your drafts, Reply and Resolve, and
// a way to it in the diff. j and k step through the threads listed. Below
// 900px the list and the thread take turns, the thread with a way back.

// CODE_ICON is a pair of brackets, the code's side of the switch.
const CODE_ICON = glyph('<path d="m11.28 3.22 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L13.94 8l-3.72-3.72a.75.75 0 0 1 1.06-1.06Zm-6.56 0a.75.75 0 0 1 0 1.06L2.06 8l3.72 3.72a.75.75 0 0 1-1.06 1.06L.47 8.53a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 0Z"/>');

// modeSwitch is the header's switch between the code and Conversations,
// which counts the open threads and, in the warning's colour, the ones
// waiting on you.
function modeSwitch(page) {
  const all = threadsOf(page);
  const open = all.filter((t) => !t.resolved).length;
  const turn = all.filter((t) => threadFacts(page, t).waiting).length;
  const room = Boolean(page.roomOpen);
  const side = (on, label, icon, title, extra) => el('button', {
    type: 'button', class: 'mode', 'aria-pressed': String(on === room), 'data-key': on ? 'room' : 'code', title,
    onclick: () => setRoom(page, on),
  }, el('span', { class: 'ico', 'aria-hidden': 'true', html: icon }), label, extra);
  return el('div', { class: 'mode-switch', role: 'group', 'aria-label': 'What the page shows' },
    side(false, 'Code', CODE_ICON, 'The diff (gc)'),
    side(true, 'Conversations', COMMENT_ICON,
      `The review threads, to read and answer: ${plural(open, 'open thread')}${turn ? `, ${num(turn)} waiting on you` : ''} (gc)`,
      [open > 0 && el('span', { class: 'n' }, num(open)), turn > 0 && el('span', { class: 'n turn', title: `${num(turn)} waiting on you` }, num(turn))]));
}

// drawCrumbTalk draws the top bar's way to Conversations, or back to the
// code from it, as the header's switch counts.
function drawCrumbTalk(page) {
  const all = threadsOf(page);
  const open = all.filter((t) => !t.resolved).length;
  const turn = all.filter((t) => threadFacts(page, t).waiting).length;
  const b = page.crumbTalk;
  b.title = page.roomOpen ? 'Back to the code (gc)' : `Conversations: ${plural(open, 'open thread')}${turn ? `, ${num(turn)} waiting on you` : ''} (gc)`;
  b.setAttribute('aria-label', b.title);
  b.replaceChildren(...[
    el('span', { class: 'ico', 'aria-hidden': 'true', html: page.roomOpen ? CODE_ICON : COMMENT_ICON }),
    page.roomOpen ? 'Code' : num(open),
    !page.roomOpen && turn > 0 && el('span', { class: 'turn', 'aria-hidden': 'true' }, `${num(turn)} yours`),
  ].filter(Boolean));
}

// setRoom shows Conversations, or the code again where it was read: the
// window comes back to where it was in the diff.
function setRoom(page, on) {
  if (Boolean(page.roomOpen) === on) return;
  if (on) page.codeScroll = window.scrollY;
  page.roomOpen = on;
  page.layout.hidden = on;
  page.revStrip.hidden = on;
  page.stackStrip.hidden = on;
  page.room.hidden = !on;
  page.room.classList.remove('reading');
  renderHeader(page);
  if (on) {
    renderRoom(page);
    window.scrollTo({ top: 0 });
  } else {
    window.scrollTo({ top: page.codeScroll || 0 });
  }
}

// renderRoom draws Conversations, while it shows: the list and the thread.
function renderRoom(page) {
  if (!page.roomOpen) return;
  renderThreadPanel(page);
  renderReader(page);
}

// pickThread reads a thread at the right, lit in the list, its top in sight.
function pickThread(page, t, focus = false) {
  page.threadPicked = t.id;
  page.room.classList.add('reading');
  for (const x of page.threadPanel.querySelectorAll('.tf-item[aria-current]')) x.removeAttribute('aria-current');
  const item = page.threadPanel.querySelector(`[data-key="tf:item:${CSS.escape(t.id)}"]`);
  item?.setAttribute('aria-current', 'true');
  renderReader(page);
  const top = page.room.getBoundingClientRect().top;
  const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 0;
  if (top < bar) window.scrollBy({ top: top - bar });
  if (focus && item) {
    roveStop(page.threadPanel, item);
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest' });
  }
}

// roomStep picks the thread n on in the list, back when n is negative.
function roomStep(page, n) {
  const order = page.threadOrder || [];
  if (!order.length) return;
  const i = order.findIndex((t) => t.id === page.threadPicked);
  const to = i < 0 ? (n > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, i + n));
  pickThread(page, order[to], true);
}

// hunkView shows the code a thread is on, as GitHub quotes it: the lines of
// its hunk up to the last one commented on, numbered on the thread's side,
// the ones it is on lit, three lines over them, and a button that shows the
// rest of the hunk.
function hunkView(page, t) {
  const rows = (t.hunk || '').split('\n');
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(rows[0]);
  if (!m) return null;
  let [o, n] = [Number(m[1]), Number(m[2])];
  const lines = rows.slice(1).filter((x, i, a) => x || i < a.length - 1).map((x) => {
    const kind = x[0] === '+' ? 'add' : x[0] === '-' ? 'del' : 'ctx';
    const line = { kind, sign: kind === 'ctx' ? ' ' : x[0], text: x.slice(1), o: kind === 'add' ? '' : o, n: kind === 'del' ? '' : n };
    if (kind !== 'add') o++;
    if (kind !== 'del') n++;
    return line;
  });
  // GitHub quotes the hunk the thread was started on: its lines are the
  // ones it was on then.
  const end = t.originalLine || t.line;
  const start = (t.originalLine ? t.originalStartLine : t.startLine) || end;
  const left = t.side === 'LEFT';
  const hit = (l) => (left ? l.kind !== 'add' && l.o >= start && l.o <= end : l.kind !== 'del' && l.n >= start && l.n <= end);
  let first = lines.findIndex(hit);
  if (first < 0) first = Math.max(0, lines.length - 1);
  // A thread that is not outdated is on the same code still, moved by the
  // pushes since: it is numbered where that code is now, as its line is.
  const shift = !t.outdated && t.line && t.originalLine ? t.line - t.originalLine : 0;
  const no = (l) => { const x = left ? l.o : l.n; return x === '' ? '' : String(x + shift); };
  const whole = page.hunkWhole?.has(t.id);
  const from = whole ? 0 : Math.max(0, first - 3);
  return el('div', { class: 'cv-code', role: 'figure', 'aria-label': `The code ${threadWhere(t)}, as GitHub quotes it` },
    from > 0 && el('button', {
      type: 'button', class: 'cv-more', 'data-key': 'cv:hunk',
      onclick: () => {
        (page.hunkWhole ||= new Set()).add(t.id);
        renderReader(page);
      },
    }, `Show ${plural(from, 'line')} above`),
    el('div', { class: 'cv-lines' }, lines.slice(from).map((l) => el('div', { class: `cv-line ${l.kind}${hit(l) ? ' hit' : ''}` },
      el('span', { class: 'no', 'aria-hidden': 'true' }, no(l)),
      el('span', { class: 'sign', 'aria-hidden': 'true' }, l.sign),
      el('span', { class: 'text' }, l.text || ' ')))));
}

// renderReader draws the thread picked, whole: where it is, what it is on,
// the conversation and what to do with it.
function renderReader(page) {
  const box = page.reader;
  if (!box || !page.roomOpen) return;
  if (page.threadPicked === TALK) {
    renderDiscussion(page);
    return;
  }
  if (!Array.isArray(page.threads)) {
    box.replaceChildren(el('div', { class: 'loading' }, page.threads?.error ? '' : 'Reading the review threads'));
    return;
  }
  const t = threadsOf(page).find((x) => x.id === page.threadPicked);
  if (!t) {
    box.replaceChildren(el('div', { class: 'cv-blank' },
      el('span', { class: 'tf-empty-icon', 'aria-hidden': 'true', html: COMMENT_ICON }),
      el('b', {}, threadsOf(page).length ? 'Pick a conversation' : 'No conversations yet'),
      el('span', {}, threadsOf(page).length ? 'Its whole thread shows here.' : 'Comment on a line from its number in the diff, and it shows here.')));
    return;
  }
  const x = threadFacts(page, t);
  const replies = draftsOf(page.pr).filter((d) => d.thread === t.id);
  const cut = t.path.lastIndexOf('/') + 1;
  keepFocus(box, () => box.replaceChildren(el('article', { class: 'cv-thread' },
    readerTop(page, t.id),
    el('header', { class: 'cv-head' },
      el('div', { class: 'cv-file', title: t.path },
        el('span', { class: 'ficon', 'aria-hidden': 'true', html: ICON.file }),
        el('span', { class: 'dir' }, el('bdi', {}, t.path.slice(0, cut))), el('b', {}, t.path.slice(cut))),
      el('div', { class: 'cv-facts' },
        el('span', { class: `cv-state${t.resolved ? ' done' : ''}` }, t.resolved ? 'Resolved' : 'Open'),
        x.waiting && el('span', { class: 'tf-tag waiting' }, 'Your turn'),
        el('span', {}, upFirst(threadWhere(t))),
        t.outdated && el('span', { class: 'muted', title: 'The code it is on changed since: it shows the lines it was on' }, 'outdated'),
        el('span', { class: 'muted' }, plural(t.comments.length + (t.more || 0), 'comment')),
        el('span', { class: 'spacer' }),
        el('button', { type: 'button', class: 'btn small ctl', 'data-key': 'cv:diff', title: 'Back to the code, at this thread', onclick: () => goThread(page, t, true) }, 'Show in diff'))),
    hunkView(page, t),
    threadBox(page, t, replies, true))));
}

// readerTop is the bar over what the reader shows: the way back to the
// list on a narrow screen, where it stands in the list, and the ones
// before and after it.
function readerTop(page, id) {
  const order = page.threadOrder || [];
  const i = order.findIndex((o) => o.id === id);
  const step = (n, label, key, title) => {
    const to = i < 0 ? null : order[i + n];
    return el('button', { type: 'button', class: 'btn small ctl', 'data-key': key, title, disabled: !to, onclick: () => to && pickThread(page, to) }, label);
  };
  return el('div', { class: 'cv-top' },
    el('button', { type: 'button', class: 'btn small ctl cv-back', 'data-key': 'cv:back', onclick: () => page.room.classList.remove('reading') }, '← All conversations'),
    el('span', { class: 'spacer' }),
    i >= 0 && el('span', { class: 'cv-pos' }, `${num(i + 1)} of ${num(order.length)}`),
    step(-1, '‹ Previous', 'cv:prev', 'The one before it in the list (k)'),
    step(1, 'Next ›', 'cv:next', 'The next one in the list (j)'));
}

// ---------- the Discussion ----------
//
// The Discussion is the pull request's own conversation, what GitHub's
// Conversation tab shows outside the code: the comments and the reviews,
// with the opening and the pushes between them, oldest first under the
// day they came, as a conversation reads. It heads the list of
// Conversations, and is what it shows first. Comments and reviews read at
// the size of a thread's; an app's folds to its line.

const TALK = 'discussion';
const TALK_ITEM = { id: TALK };

// plainText is the text of GitHub's HTML, read without loading its images.
const plainText = (html) => new DOMParser().parseFromString(html || '', 'text/html').body.textContent.replace(/\s+/g, ' ').trim();

// talkItem is the Discussion in the list: its last words, who said them
// and when, how many comments and reviews it holds and who took part.
function talkItem(page) {
  const conv = page.conversation;
  const events = [...(conv?.events || [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = events.findLast((e) => e.bodyHTML && !e.bot) || events.at(-1);
  const people = [...new Set(events.filter((e) => !e.bot).map((e) => e.author || 'ghost'))];
  const comments = events.filter((e) => e.kind === 'comment').length;
  const reviews = events.length - comments;
  const latest = [conv?.createdAt, ...events.map((e) => e.at), ...(page.pr.revisions || []).map((r) => r.at)].filter(Boolean)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), '');
  const said = last && (plainText(last.bodyHTML) || (last.kind === 'review' ? REVIEW_WORDS[last.state] || 'reviewed' : ''));
  return el('button', {
    class: 'tf-item cv-talk', type: 'button', 'data-key': `tf:item:${TALK}`, 'aria-current': page.threadPicked === TALK ? 'true' : null,
    title: 'Read the pull request’s conversation: its comments, reviews and pushes',
    onclick: () => pickThread(page, TALK_ITEM),
  },
  el('span', { class: 'tf-item-head' }, el('span', { class: 'cv-talk-icon', 'aria-hidden': 'true', html: COMMENT_ICON }), el('b', {}, 'Discussion'),
    el('span', { class: 'spacer' }), latest && el('span', { class: 'tf-when', title: `Last activity ${ago(latest)}, ${when(latest)}` }, shortAge(latest))),
  last ? el('span', { class: 'tf-reply' }, avatar(last.author || 'ghost'), el('span', { class: 'tf-reply-text' }, el('b', {}, last.author || 'ghost'), ' ', said.slice(0, 300)))
    : el('span', { class: 'tf-excerpt cv-quiet' }, conv?.error ? 'Could not read it from GitHub' : conv ? 'No comments or reviews yet' : 'Reading it from GitHub'),
  (comments > 0 || reviews > 0) && el('span', { class: 'tf-meta' },
    comments > 0 && el('span', { class: 'tf-count', title: plural(comments, 'comment') }, el('span', { class: 'ficon', 'aria-hidden': 'true', html: COMMENT_ICON }), num(comments)),
    reviews > 0 && el('span', {}, plural(reviews, 'review')),
    people.length > 0 && el('span', { class: 'tf-people', title: people.join(', ') }, people.slice(0, 4).map((a) => avatar(a)),
      people.length > 4 && el('span', { class: 'more' }, `+${people.length - 4}`))));
}

// renderDiscussion draws the Discussion in the reader.
function renderDiscussion(page) {
  const box = page.reader;
  const { pr } = page;
  const conv = page.conversation;
  const revs = pr.revisions || [];
  const entries = [];
  // An event is a line of the feed, as a push: a mark, who did what, when.
  const event = (cls, mark, what, at, attrs = {}) => el('li', { class: `cv-event ${cls}`, ...attrs }, mark,
    el('span', { class: 'cv-event-what' }, ...what), el('span', { class: 'cv-when', title: when(at) }, ago(at)));
  if (conv?.createdAt) {
    const who = conv.author || pr.author || 'ghost';
    // GitHub may date the first push a moment before the opening.
    const at = [conv.createdAt, ...revs.map((r) => r.at)].filter(Boolean).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
    entries.push({ at, first: true, node: event('opened', face(who), [el('b', {}, who), ' opened the pull request'], conv.createdAt) });
  }
  revs.forEach((r, j) => {
    if (!r.at) return;
    const from = j > 0 ? revs[j - 1].n : 'base';
    entries.push({ at: r.at, node: event(`push kind-${r.kind}`, el('span', { class: 'push-dot', 'aria-hidden': 'true' }),
      [el('b', {}, r.actor || pr.author || 'ghost'), r.kind === 'force-push' ? ' force-pushed ' : ' pushed ',
        el('a', { href: prHash(pr, { from, to: r.n }), title: `Show what r${r.n} changed` }, `r${r.n}`), r.sha === pr.reviewed && reviewedTag()],
      r.at, { 'data-sha': r.sha }) });
  });
  for (const e of conv?.events || []) {
    const who = e.author || 'ghost';
    const verdict = e.kind === 'review' ? VERDICTS[e.state] : null;
    const rev = e.commit && revs.find((v) => v.sha === e.commit);
    const said = verdict && el('span', { class: `cv-verdict checks-${verdict[2]}` }, REVIEW_WORDS[e.state] || 'reviewed', rev && ` r${rev.n}`);
    const gh = e.url && el('a', { class: 'gh', href: e.url, target: '_blank', rel: 'noopener', title: 'See it on GitHub', 'aria-label': 'See it on GitHub' }, '↗');
    if (!e.bodyHTML) {
      entries.push({ at: e.at, node: event('review', face(who, verdict?.[2], verdict?.[1]), [el('b', {}, who), ' ', said || 'commented', gh && ' ', gh], e.at) });
      continue;
    }
    const head = el('div', { class: 'tc-head' }, face(who, verdict?.[2], verdict?.[1]), el('b', {}, who), said,
      e.bot && el('span', { class: 'bot', title: 'An app wrote it' }, 'bot'),
      el('span', { class: 'spacer' }), el('span', { class: 'cv-when', title: when(e.at) }, ago(e.at)), gh);
    const body = el('div', { class: 'cv-md md' }, safeHTML(e.bodyHTML));
    entries.push({ at: e.at, node: e.bot
      ? el('li', { class: 'cv-msg bot' }, el('details', {}, el('summary', { title: 'Show what the app wrote' }, head), body))
      : el('li', { class: 'cv-msg' }, head, body) });
  }
  // The opening comes first, before the push it came with.
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || Boolean(b.first) - Boolean(a.first));
  const feed = [];
  let lastDay = '';
  for (const x of entries) {
    const d = day(x.at);
    if (d !== lastDay) feed.push(el('li', { class: 'cv-day', 'aria-hidden': 'true' }, el('span', {}, d)));
    lastDay = d;
    feed.push(x.node);
  }
  const events = conv?.events || [];
  const comments = events.filter((e) => e.kind === 'comment').length;
  keepFocus(box, () => box.replaceChildren(el('article', { class: 'cv-thread cv-discussion' },
    readerTop(page, TALK),
    el('header', { class: 'cv-head' },
      el('div', { class: 'cv-file' }, el('span', { class: 'ficon', 'aria-hidden': 'true', html: COMMENT_ICON }), el('b', {}, 'Discussion')),
      el('div', { class: 'cv-facts' },
        el('span', {}, plural(comments + (conv?.more || 0), 'comment')),
        el('span', { class: 'muted' }, plural(events.length - comments, 'review')),
        el('span', { class: 'muted' }, plural(revs.filter((r) => r.at).length, 'push', 'pushes')),
        el('span', { class: 'spacer' }),
        el('a', { class: 'btn small ctl', href: pr.url, target: '_blank', rel: 'noopener', title: 'Comment on the pull request on GitHub' }, 'Comment on GitHub ↗'))),
    conv?.error && el('p', { class: 'error' }, `Could not read the conversation from GitHub: ${conv.error}`),
    !conv && el('div', { class: 'loading' }, 'Reading the conversation'),
    conv?.more > 0 && el('a', { class: 'cv-older', href: pr.url, target: '_blank', rel: 'noopener' },
      `${plural(conv.more, 'older comment or review', 'older comments and reviews')} on GitHub ↗`),
    el('ol', { class: 'cv-feed' }, feed))));
}

// readerClick runs the buttons of the thread read, as its card's in the
// diff run: Reply, Resolve, and Edit and Delete of a draft.
function readerClick(page, e) {
  const button = e.target.closest('button[data-act]');
  if (!button) return;
  if (!threadAct(page, button)) draftAct(page, button.closest('[data-draft]')?.dataset.draft, button.dataset.act);
}

// drawReview shows the review as it is now in the diff shown: in the
// sentence over it, in each file's comment area, under its lines and on its
// row of the tree. A file draws its lines again only where what goes under
// them changed.
function drawReview(page) {
  page.reviewNote?.draw();
  for (const section of page.content.querySelectorAll('section.file')) section.drawReview?.();
  renderRoom(page);
}

// showReview shows a change of the review's drafts: their count in the bar,
// and the diff.
function showReview(page) {
  if (current !== page) return;
  renderHeader(page);
  drawReview(page);
}

// reviewNote says what of a diff takes review comments, and how many review
// threads are on files it does not show, as short facts that join the row
// of facts under the sentence of the diff note or the stack's, or make a
// row of their own over a commit; its title has GitHub's whole rule. It draws again
// as the threads come.
function reviewNote(page, c, d) {
  const note = el('span', {
    class: 'takes',
    title: 'GitHub takes a line comment only on its diff of the pull request at the latest push, on a changed line or one of the 3 lines around it: '
      + 'on the right side, or on the left side in the diff from the base. Any file takes a comment from its header.',
  });
  note.draw = () => note.replaceChildren(...takesText(page, c, d));
  note.draw();
  page.reviewNote = note;
  return note;
}

// takesText is a short fact an element each, with no full stop: style.css
// spaces them as a row, alone or among the diff note's facts.
function takesText(page, c, d) {
  const { pr, sel } = page;
  const fact = (...parts) => el('span', {}, ...parts);
  if (c.stack) return [el('span', { title: 'The diff of a stack takes no review comments: open a pull request of the stack to comment on it.' }, 'No review comments here')];
  if (!c.head) return [fact('Comments wait for the latest push: sync it')];
  // Where lines take comments goes unsaid, in the title, while they do:
  // a click on a line that takes none says why. When they take none the
  // fact is a few words, the longest of the row else, and its title says
  // the rest; the link is to the same range ending at the head.
  const parts = [];
  if (!c.right) {
    const from = typeof sel.from === 'number' && sel.from < c.head.n ? sel.from : 'base';
    parts.push(el('span', { title: `Line comments go on the head, r${c.head.n}: the link shows ${revName(from)} → r${c.head.n}. Here, comment on a file from its header.` },
      'Comments go on ', el('a', { href: prHash(pr, { from, to: c.head.n }), 'data-key': 'takes:head' }, `r${c.head.n}`)));
  } else if (!c.builtin) {
    parts.push(el('span', { title: 'Line comments take the built-in view (View ▾). Here, comment on a file from its header.' }, 'Comments take the built-in view'));
  }
  // The head against its base shows every file the pull request changes,
  // with its threads; a diff of it shows only the threads of its files.
  // The open ones count: the resolved ones need no look.
  const files = new Set((d.files || []).map((f) => f.new));
  const away = threadsOf(page).filter((t) => !t.resolved && !files.has(t.path)).length;
  if (away) {
    const text = `${plural(away, 'open review thread')} on other files`;
    parts.push(c.left ? fact(text) : el('a', { href: prHash(pr, { from: 'base', to: c.head.n }), 'data-key': 'takes:away' }, text));
  }
  // The open threads on files changed since your review are the ones to
  // look at again, whoever started them.
  const since = sinceReviewFiles(page);
  const again = since && threadsOf(page).filter((t) => !t.resolved && since.files.has(t.path)).length;
  if (again) {
    const text = `${plural(again, 'open review thread')} on files changed since your review`;
    const here = sel.from === since.from && sel.to === c.head.n && !sel.commit;
    parts.push(here ? fact(text) : el('a', { href: prHash(pr, { from: since.from, to: c.head.n }), 'data-key': 'takes:since' }, text));
  }
  return parts;
}

// sinceReviewFiles is the revision you marked reviewed, as from, and the
// paths at the head of the files changed since, from the Since your review
// diff the page keeps; null without a mark before the head, or until that
// diff comes, when the note over the diff draws again.
function sinceReviewFiles(page) {
  const reviewed = reviewedRev(page.pr);
  const head = reviewHead(page.pr);
  if (!reviewed || !head || reviewed.n >= head.n) return null;
  const params = diffParams();
  params.set('from', reviewed.n);
  params.set('to', head.n);
  const d = fetchView(page.cache ||= new Map(), `${prPath(page.pr)}/diff?${params}`);
  if (d.then) {
    d.then(() => current === page && page.reviewNote?.draw(), () => {});
    return null;
  }
  return { from: reviewed.n, files: new Set((d.files || []).map((f) => f.new)) };
}

// lineDrafts maps the lines of a file that drafts are on, as R12 or L12, to
// those drafts: the ones counted in the blob the file has on that side here,
// so on the same line of the same code. A reply goes in its thread. It is
// null when there are none.
function lineDrafts(c, f) {
  if (c.stack) return null;
  let drafts = null;
  for (const d of draftsOf(c.page.pr)) {
    if (d.thread || !d.line || d.path !== f.new || d.blob !== (d.side === 'LEFT' ? f.oldBlob : f.blob)) continue;
    const key = `${d.side === 'LEFT' ? 'L' : 'R'}${d.line}`;
    drafts ||= new Map();
    drafts.set(key, [...(drafts.get(key) || []), d]);
  }
  return drafts;
}

// threadKept tells whether a file shows a thread the View menu leaves out,
// all the same: one with a reply of yours, to show it, and one you resolved
// or unresolved here, which stays where it was while the page lasts, the
// button that undoes it at hand.
const threadKept = (page, t, replies) => replies.length > 0 || Boolean(page.resolvedHere?.has(t.id));

// threadShown tells whether a file shows a review thread: the View menu's
// threads do, or the file was asked to show them all, or it keeps it.
const threadShown = (page, t, replies) => !threadHidden(t) || threadKept(page, t, replies) || Boolean(page.threadsShown?.has(t.path));

// threadSpot is the line a review thread goes under in the diff, as
// { side, line, start }, or null when it goes at the top of its file. It is
// the line GitHub finds it on at the latest push, on a side the built-in
// view shows as GitHub numbers it, the head on the right or its merge base
// on the left, as the lines that take comments. Otherwise, outdated or not,
// it is the line it was written on, when the right side here is the commit
// it was written on, and for one on the left the left side is that
// commit's merge base. One on the right side written on an earlier
// revision goes where the server followed its lines to (threadMoves),
// unless none of them is left there.
function threadSpot(c, t) {
  if (c.stack || !c.builtin || t.file) return null;
  if (t.line > 0 && (t.side === 'LEFT' ? c.left : c.right)) return { side: t.side, line: t.line, start: t.startLine };
  const moved = threadMoves(c)?.get(t.id);
  if (moved) return moved.line > 0 ? { side: 'RIGHT', line: moved.line, start: moved.startLine } : null;
  if (!(t.originalLine > 0) || !t.commit || t.commit !== c.to) return null;
  if (t.side === 'LEFT' && c.from !== (c.page.pr.revisions || []).find((r) => r.sha === t.commit)?.base) return null;
  return { side: t.side, line: t.originalLine, start: t.originalStartLine };
}

// threadMoves is where the lines of the review threads written on an
// earlier revision are on the right side of the diff c, by thread id, as
// the server follows them (threadSpots in addressed.go): null until it
// answers. It asks once for each right side and each reading of the
// threads, and draws the review again with the answer; when it fails, the
// threads stay at the top of their file.
function threadMoves(c) {
  const { page } = c;
  if (c.stack || !c.builtin || !Array.isArray(page.threads)) {
    page.threadMoves = null;
    return null;
  }
  let m = page.threadMoves;
  if (!m || m.to !== c.to || m.threads !== page.threads) {
    m = page.threadMoves = { to: c.to, threads: page.threads, spots: null };
    const asked = page.threads.filter((t) => followed(t, page.pr.revisions || [], c.to, c.right))
      .map(({ id, path, commit, originalLine, originalStartLine }) => ({ id, path, commit, originalLine, originalStartLine }));
    if (asked.length) {
      const was = m;
      api(`${prPath(page.pr)}/threads/lines`, { method: 'POST', body: { to: c.to, threads: asked } }).then(({ spots }) => {
        was.spots = new Map(Object.entries(spots || {}));
        if (current === page && page.threadMoves === was) drawReview(page);
      }, () => {});
    }
  }
  return m.spots;
}

// threadPath is the path of a review thread's file on the right side of
// the diff c: the file's new name, when the server followed it there.
const threadPath = (c, t) => threadMoves(c)?.get(t.id)?.path || t.path;

// threadHere is a review thread as the diff shown draws it: on the lines
// the server followed it to (threadMoves), or none when they are gone, with
// where it followed them from and to, for its card to say (threadBox).
function threadHere(page, t) {
  const m = page.threadMoves;
  const moved = m?.spots?.get(t.id);
  if (!moved) return t;
  return { ...t, line: moved.line || 0, startLine: moved.startLine, moved, movedTo: (page.pr.revisions || []).find((r) => r.sha === m.to)?.n };
}

// movedNote says, on the card of a thread the server followed, where it
// was written and, when its lines changed or are gone since, the lines it
// was written on, as a draft a push moved shows them (lineChanged).
function movedNote(page, t) {
  const s = t.moved;
  if (!s) return null;
  const rev = revisionOf(page.pr.revisions || [], t.commit);
  const written = !rev ? '' : rev.sha === t.commit ? `r${rev.n}` : `commit ${short(t.commit)}`;
  const { head, text } = spotNote(s, t.originalStartLine, t.originalLine, written, t.movedTo ? `r${t.movedTo}` : 'this side');
  if (!s.changed) return el('p', { class: 'thread-moved' }, text);
  return el('div', { class: 'warn why line-changed thread-moved' }, el('div', {}, el('b', {}, head), text),
    s.changed.old?.length ? el('pre', { class: 'old-lines' }, s.changed.old.join('\n')) : null);
}

// lineNotes maps the lines of a file that comments go under, as R12 or
// L12, to what goes there: the review threads shown on the line, each with
// your replies, then your drafts on it and the findings of the AI review. It is null when there are none.
// They are drawn as their chunk is, so a card drawn again shows the
// thread as you left it, folded or open, and its age as of then.
function lineNotes(c, f) {
  if (c.stack) return null;
  const notes = new Map();
  const add = (key, note) => notes.set(key, [...(notes.get(key) || []), note]);
  const drafts = draftsOf(c.page.pr).filter((d) => d.path === f.new);
  for (const t of threadsOf(c.page)) {
    const replies = drafts.filter((d) => d.thread === t.id);
    const spot = threadPath(c, t) === f.new && threadShown(c.page, t, replies) && threadSpot(c, t);
    // Its card names the lines it is drawn on.
    if (spot) add(`${spot.side === 'LEFT' ? 'L' : 'R'}${spot.line}`, { thread: { ...threadHere(c.page, t), line: spot.line, startLine: spot.start }, replies });
  }
  for (const [key, ds] of lineDrafts(c, f) || []) for (const d of ds) add(key, { draft: d });
  for (const a of aiFindings(c.page)) if (a.line && a.path === f.new && a.blob === f.blob) add(`R${a.line}`, { ai: a });
  return notes.size ? notes : null;
}

// noteHTML draws a note under a line: a thread, a draft of yours, or a
// finding of the AI review.
const noteHTML = (page, n) => (n.thread ? threadBox(page, n.thread, n.replies)
  : n.ai ? aiFindingBox(page, n.ai)
  : draftBox(n.draft, `Your comment on ${linesWhere(n.draft.startLine, n.draft.line)}`, draftOriginal(page, n.draft))).outerHTML;

// inHunks tells whether a line of a side is in one of a file's hunks on
// GitHub, each [oldStart, oldCount, newStart, newCount].
const inHunks = (hunks, side, line) => hunks.some(([a, b, c, d]) => (side === 'LEFT' ? line >= a && line < a + b : line >= c && line < c + d));

// lineWhyNot tells why a line of a side of a file takes no review comment,
// or '' when it takes one; res is the file's patch, with its hunks.
function lineWhyNot(c, res, side, line) {
  if (c.stack) return 'The diff of a stack takes no review comments: open a pull request of the stack to comment on it.';
  if (!c.head) return 'dejadiff does not have the latest push of the pull request: sync it to comment on its lines.';
  if (!c.right) return `The right side of this diff is ${c.rightName}, not the head: line comments go on the head, r${c.head.n}.`;
  if (!c.builtin) return 'Line comments take the built-in view.';
  if (side === 'LEFT' && !c.left) {
    return `The left side here is ${c.leftName}: GitHub takes comments on the left side only against the merge base, as r${c.head.n} against its base shows it.`;
  }
  if (!res.hunks) return 'The pull request has a newer push than this page shows: sync it to comment on its lines.';
  if (!res.hunks.length) return 'GitHub’s diff of the pull request has no lines of this file to comment on.';
  if (!inHunks(res.hunks, side, line)) {
    return `Line ${line} is not in the pull request’s diff on GitHub, which takes comments only on changed lines and the 3 lines around them.`;
  }
  return '';
}

// rangeWhyNot tells why the lines start to end of a side take no review
// comment on them all, or '' when they take one: GitHub takes a range only
// within one hunk of its diff.
function rangeWhyNot(c, res, side, start, end) {
  const why = lineWhyNot(c, res, side, end);
  if (why || start === end) return why;
  const i = side === 'LEFT' ? 0 : 2;
  const inOne = res.hunks.some((h) => start >= h[i] && end < h[i] + h[i + 1]);
  return inOne ? '' : `Lines ${start} to ${end} are not in one hunk of the pull request’s diff on GitHub, which takes a comment on a range of lines only within one.`;
}

// lineCode is the text of the line whose number cell is number, as it
// reads: without the marks the diff adds to it.
function lineCode(number) {
  const code = number.closest('table.split') ? number.nextElementSibling : number.parentElement.lastElementChild;
  return [...code.childNodes].filter((n) => !n.matches?.('.trunc, .nonl, .mv-link')).map((n) => n.textContent).join('');
}

// pickLines marks the number cells of the lines start to end of a side of a
// file's body as the ones the composer comments on, and only those; with
// no body it clears the mark. The lines stay picked by their file, and
// showPicked marks them again in a chunk drawn again, as it comes back near
// the screen or the diff is drawn again.
let picked = null;
function pickLines(body, side, start, end) {
  for (const cell of document.querySelectorAll('td.ln.picked')) cell.classList.remove('picked');
  picked = body ? { file: body.closest('section.file')?.fileKey, side, start, end } : null;
  if (body) showPicked(body);
}

// showPicked marks the picked lines' number cells within box.
function showPicked(box) {
  if (!picked || box.closest('section.file')?.fileKey !== picked.file) return;
  const { side, start, end } = picked;
  const attr = side === 'LEFT' ? 'o' : 'n';
  for (const cell of box.querySelectorAll(`td.ln[data-${attr}]`)) {
    const n = Number(cell.dataset[attr]);
    if (n >= start && n <= end) cell.classList.add('picked');
  }
}

// commentLine opens the composer on the line of a file whose number was
// clicked, quoting it; on a line that takes no comment it says why, and
// which revision the side clicked is, rev, which the reason is often about.
// With extend, a Shift-click, on the side of the line the composer is open
// on in the same file, it comments on the lines from that one to this one
// instead, keeping the text written so far, as GitHub's own Shift-click
// does. It scrolls the line above the composer, which docks over the foot
// of the diff.
function commentLine(c, f, res, number, extend) {
  const left = number.dataset.o !== undefined;
  const side = left ? 'LEFT' : 'RIGHT';
  const line = Number(left ? number.dataset.o : number.dataset.n);
  const was = composer?.open && composer.target;
  const from = extend && was?.line && !was.draft && !was.thread && was.path === f.new && was.side === side ? was.anchor : line;
  const [start, end] = [Math.min(from, line), Math.max(from, line)];
  const body = number.closest('.file-body');
  const attr = left ? 'o' : 'n';
  const quote = start === end ? lineCode(number)
    : [...body.querySelectorAll(`td.ln[data-${attr}]`)].filter((n, i, all) => {
      const k = Number(n.dataset[attr]);
      // A line of both numbers in the unified view has two cells: one quotes it.
      return k >= start && k <= end && all.findIndex((m) => m.dataset[attr] === n.dataset[attr]) === i;
    }).map(lineCode).join('\n');
  const why = rangeWhyNot(c, res, side, start, end);
  // A range GitHub would not take leaves the comment being written on its line.
  if (why && from !== line && was.text) {
    was.fail(why);
    return;
  }
  const { sel } = c.page;
  const rev = !c.stack && (sel.commit ? (left ? 'the commit’s parent' : `commit ${short(sel.commit)}`) : revName(left ? sel.from : sel.to));
  const opened = openComposer(c.page, {
    path: f.new, line: end, startLine: start < end ? start : undefined, anchor: from, side, blob: left ? f.oldBlob : f.blob, quote,
    why, rev, fileOk: !c.stack, extends: from !== line ? was : null,
  });
  if (opened) pickLines(body, side, start, end);
  number.parentElement.scrollIntoView({ block: 'nearest' });
}

// threadWhere says where on its file a review thread is: on a line, the one
// it was on when GitHub no longer finds it in the diff, or on the file.
const threadWhere = (t) => (t.file ? 'the file'
  : `${t.line ? linesWhere(t.startLine, t.line) : linesWhere(t.originalStartLine, t.originalLine)}${t.side === 'LEFT' ? ', left side' : ''}`);

// draftWhere says what a draft comments on in its file.
function draftWhere(page, d) {
  if (d.thread) {
    const t = threadsOf(page).find((x) => x.id === d.thread);
    return t ? `reply to @${t.comments[0]?.author || 'ghost'} on ${threadWhere(t)}` : 'reply to a review thread';
  }
  return d.line ? `${linesWhere(d.startLine, d.line)}${d.side === 'LEFT' ? ', left side' : ''}` : 'the file';
}

// upFirst starts a phrase with a capital, to head a line of its own: "Line
// 6" for "line 6".
const upFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// botThread tells whether only apps wrote a review thread, as Copilot's
// reviewer does.
const botThread = (t) => t.comments.length > 0 && t.comments.every((c) => c.bot);

// threadHidden tells why the View menu's review threads leave a thread out
// of its file, 'resolved', 'bot' or 'all', or '' when they show it.
function threadHidden(t) {
  if (prefs.threads === 'none') return 'all';
  if (prefs.threads === 'open' && t.resolved) return 'resolved';
  return !prefs.bots && botThread(t) ? 'bot' : '';
}

// hiddenText names the threads the View menu leaves out of a file, and why:
// 3 resolved threads, or 5 review threads (4 resolved, 1 by bots).
function hiddenText(threads) {
  const n = (why) => threads.filter((t) => threadHidden(t) === why).length;
  const [resolved, bots] = [n('resolved'), n('bot')];
  if (resolved === threads.length) return plural(resolved, 'resolved thread');
  if (bots === threads.length) return `${plural(bots, 'thread')} by bots`;
  const why = [resolved && `${num(resolved)} resolved`, bots && `${num(bots)} by bots`].filter(Boolean);
  return `${plural(threads.length, 'review thread')}${why.length ? ` (${why.join(', ')})` : ''}`;
}

// Comments are written in Markdown, whose inline code goes between
// backticks: shown raw, they scatter through the prose and hide the names in
// it. A body shows its inline code as code, still text, never HTML; a fence,
// ```, stays as written, and so does the code in it, whose backticks may be
// its own. A line of a comment's first words only drops the backticks: a
// chip in a line cut short would add to it, not take away. As on GitHub, a
// span opens with a run of backticks and closes with a run of as many, on
// the same line here, so ``a ` b`` is one chip that holds a backtick, and a
// lone ` is a backtick; a space at both ends of the code, as in `` `a` ``,
// is dropped. INLINE_CODE captures the run, then the code: split leaves
// both in the parts, so each third part is the code.
const FENCE = /(```[\s\S]*?(?:```|$))/;
const INLINE_CODE = /(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g;
const unpad = (s) => (s[0] === ' ' && s.at(-1) === ' ' && s.trim() ? s.slice(1, -1) : s);
const inlineCode = (text) => text.split(FENCE).map((part, i) => (i % 2 ? part
  : part.split(INLINE_CODE).map((s, j) => (j % 3 === 2 ? el('code', {}, unpad(s)) : j % 3 ? '' : s))));
// A suggested change, a ```suggestion fence, shows as GitHub shows it: a
// diff of the lines it is on, original, against its own (suggestionView).
const withCode = (text, original = null) => splitSuggestions(text).map((part) => (typeof part === 'string'
  ? inlineCode(part) : suggestionView(part.suggestion, original)));
const noTicks = (text) => text.replace(INLINE_CODE, (_, ticks, s) => unpad(s));

// commentBody shows a review comment's text as GitHub renders its Markdown,
// sanitized (safeHTML), with each suggested change, which GitHub draws as a
// diff of its own, drawn as a diff here (suggestionView). Without GitHub's
// HTML, or when its suggestions are not the ones of the Markdown, it is the
// text as written, its inline code as code (withCode).
function commentBody(c, original) {
  const text = () => el('div', { class: 'tc-body' }, withCode(c.body, original));
  if (!c.bodyHTML) return text();
  const html = safeHTML(c.bodyHTML);
  const suggestions = splitSuggestions(c.body).filter((p) => typeof p !== 'string');
  const blobs = html.querySelectorAll('.js-suggested-changes-blob');
  if (blobs.length !== suggestions.length) return text();
  blobs.forEach((b, i) => b.replaceWith(suggestionView(suggestions[i].suggestion, original)));
  return el('div', { class: 'tc-body md' }, html);
}

// suggestionView shows a suggested change as a small diff: the lines it is
// on, original, against the ones it suggests, the lines both have kept.
// Without the original lines, as on a thread whose hunk GitHub cut short,
// it shows the suggested ones alone, and says so. All of it is text.
function suggestionView(lines, original) {
  return el('div', { class: 'suggestion', role: 'figure', 'aria-label': 'Suggested change' },
    el('div', { class: 'sg-head' }, el('b', {}, 'Suggested change'),
      !original && el('span', { class: 'muted' }, ' · the lines it replaces are not at hand'),
      original && !lines.length && el('span', { class: 'muted' }, ' · deletes the lines')),
    (original?.length || lines.length) > 0 && el('div', { class: 'sg-lines' }, lineDiff(original || [], lines).map((l) => el('div', { class: `sg-line ${l.kind}` },
      el('span', { class: 'sign', 'aria-hidden': 'true' }, l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '),
      el('span', { class: 'text' }, l.text || ' ')))));
}

// threadOriginal is the code a review thread is on, its lines on its side
// in the hunk GitHub quotes over it, as they were when it was started: what
// a suggestion in it replaces. It is null on a file, or when the hunk does
// not hold them.
function threadOriginal(t) {
  if (t.file || !t.hunk) return null;
  const end = t.originalLine || t.line;
  const start = (t.originalLine ? t.originalStartLine : t.startLine) || end;
  return hunkLines(t.hunk, t.side, start, end);
}

// headLines reads the lines start to end of a file at the head, the ones a
// suggestion on them replaces: { lines } once read, and wait, the read. A
// read is kept by the head, so a push reads again, and a failed one is
// dropped, to read again on the next ask. Drafts drawn before it came draw
// their text again with it. It is null while dejadiff lacks the head.
function headLines(page, path, start, end) {
  const head = reviewHead(page.pr);
  if (!head) return null;
  const key = [head.sha, path, start, end].join('\n');
  page.headLines ||= new Map();
  let got = page.headLines.get(key);
  if (!got) {
    got = { lines: null };
    const q = new URLSearchParams({ rev: head.sha, path, start: String(start), count: String(end - start + 1) });
    got.wait = api(`${prPath(page.pr)}/lines?${q}`).then(({ lines }) => {
      if (lines.length !== end - start + 1) throw new Error(`${path} has no ${linesWhere(start, end)} at r${head.n}`);
      got.lines = lines.map((l) => l.replace(/\r$/, ''));
      return got.lines;
    });
    got.wait.then(() => drawDraftBodies(page), () => page.headLines.delete(key));
    page.headLines.set(key, got);
  }
  return got;
}

// draftOriginal is the code a draft is on, for a suggestion in it: a reply
// takes its thread's, a comment on lines of the head reads them (headLines),
// null until they come.
function draftOriginal(page, d) {
  if (d.thread) {
    const t = threadsOf(page).find((x) => x.id === d.thread);
    return t ? threadOriginal(t) : null;
  }
  if (!d.line || d.side !== 'RIGHT' || !hasSuggestion(d.body)) return null;
  return headLines(page, d.path, d.startLine || d.line, d.line)?.lines || null;
}

// drawDraftBodies draws the text of the drafts shown again, with the lines
// their suggestions replace as they come.
function drawDraftBodies(page) {
  if (current !== page) return;
  for (const box of document.querySelectorAll('[data-body-of]')) {
    const d = draftsOf(page.pr).find((x) => x.id === box.dataset.bodyOf);
    if (d && hasSuggestion(d.body)) box.replaceChildren(...withCode(d.body, draftOriginal(page, d)).flat(Infinity));
  }
}

// threadLines names the lines a review thread is on as a diff numbers them,
// +21 on the right side, −21 on the left, +18–21 for a range; on a line
// GitHub no longer finds in the diff, the one it was on.
function threadLines(t) {
  const [a, b] = t.line ? [t.startLine, t.line] : [t.originalStartLine, t.originalLine];
  const sign = t.side === 'LEFT' ? '−' : '+';
  return a && a !== b ? `${sign}${a}–${b}` : `${sign}${b}`;
}

// threadOpen tells whether a thread shows its comments, or only its head:
// one with a reply of yours is open, to show it; any other is as you left
// it while the page lasts, or at first open when not resolved and folded
// when it is.
const threadOpen = (page, t, replies) => replies.length > 0 || (page.threadsOpen?.get(t.id) ?? !t.resolved);

// A thread opened or folded keeps its state as the diff draws it again: the
// threads under the lines are drawn as HTML, so one listener hears them all.
document.addEventListener('toggle', (e) => {
  const box = e.target;
  if (!(box instanceof HTMLDetailsElement) || !box.matches('details.thread') || !current) return;
  (current.threadsOpen ||= new Map()).set(box.dataset.thread, box.open);
}, true);

// threadBox shows a review thread of GitHub as a card: a head that says
// whether it is open or resolved and the lines it is on, with the faces of
// who wrote in it; its comments, each under its author's picture, name and
// age; your replies not posted yet; and Reply, unless the thread is in a
// review still pending on GitHub, which takes no reply from here, then
// Resolve or Unresolve, when GitHub lets you, which says so while it runs,
// with why GitHub refused it under the foot, said aloud on the draw that
// tells it only. Its head
// folds it, and folded it ends in the first words of its first comment.
// Bodies are GitHub's HTML, sanitized (commentBody). Its head names the revision it was written
// on, when that is one of the page's. That it is outdated, or that a bot wrote a
// comment, is a muted word, not a chip; pending on GitHub stays a chip, in
// the warning colour, as it stops the post. The summary holds no control:
// the buttons are at the foot. It is drawn as HTML under its line, so its
// buttons act by their data-act, wherever it is.
function threadBox(page, t, replies, reader = false) {
  const pending = t.comments.some((c) => c.pending);
  const first = t.comments[0];
  const authors = [...new Set(t.comments.map((c) => c.author || 'ghost'))];
  const writing = page.replying?.get(t.id);
  // In Conversations the thread is read whole: always open, its head left
  // to the reader's (renderReader).
  const open = reader || Boolean(writing) || threadOpen(page, t, replies);
  const lines = !t.file && threadLines(t);
  const original = threadOriginal(t);
  const rev = t.commit && (page.pr.revisions || []).find((r) => r.sha === t.commit);
  const head = el('summary', { class: 'thread-head', title: 'Open or fold the thread', 'data-key': `thread:${t.id}` },
    el('span', { class: 'chevron', 'aria-hidden': 'true' }),
    el('b', { class: 'thread-state' }, t.resolved ? 'Resolved thread' : 'Open thread'),
    el('span', { class: 'where' }, t.file ? 'on the file' : [lines.includes('–') ? 'lines ' : 'line ',
      el('span', { class: `lref ${t.outdated ? 'old' : t.side === 'LEFT' ? 'del' : 'add'}` }, lines)]),
    rev && el('span', { class: 'thread-rev', title: `Written on r${rev.n}` }, `r${rev.n}`),
    t.outdated && el('span', { class: 'outdated', title: 'The code it is on changed since: it shows the line it was on' }, 'outdated'),
    first && el('span', { class: 'excerpt', 'aria-hidden': 'true' }, el('b', {}, first.author || 'ghost'), ` ${noTicks(first.body.slice(0, 300))}`),
    el('span', { class: 'faces', 'aria-hidden': 'true', title: authors.join(', ') }, authors.slice(0, 3).map((a) => avatar(a)),
      authors.length > 3 && el('span', { class: 'faces-more' }, `+${authors.length - 3}`)));
  const comments = t.comments.map((c) => el('div', { class: 'tc' },
    el('div', { class: 'tc-head' },
      avatar(c.author),
      el('b', {}, c.author || 'ghost'),
      c.bot && el('span', { class: 'bot', title: 'An app wrote it' }, 'bot'),
      c.pending && el('span', { class: 'tag pending', title: 'In your review pending on GitHub, which only you see until you submit it there' }, 'pending on GitHub'),
      el('span', { class: 'spacer' }),
      el('span', { class: 'tc-when', title: when(c.at) }, ago(c.at))),
    commentBody(c, original)));
  const reply = t.canReply && !pending && el('button', { class: 'btn small reply', type: 'button', 'data-act': 'reply', 'data-thread': t.id, 'data-key': `reply:${t.id}` },
    el('span', { class: 'reply-icon', 'aria-hidden': 'true' }), reader ? 'Write a reply…' : 'Reply');
  const change = page.resolving?.get(t.id);
  const resolve = (t.resolved ? t.canUnresolve : t.canResolve) && el('button', {
    class: 'btn small resolve', type: 'button', 'data-act': t.resolved ? 'unresolve' : 'resolve', 'data-thread': t.id, 'data-key': `resolve:${t.id}`,
    'aria-busy': change?.busy && 'true', title: t.resolved ? 'Open the thread again, on GitHub' : 'Mark the thread resolved, on GitHub',
  }, change?.busy ? (t.resolved ? 'Unresolving…' : 'Resolving…') : t.resolved ? 'Unresolve' : 'Resolve');
  const gh = first?.url && el('a', { class: 'btn small ghost gh', href: first.url, target: '_blank', rel: 'noopener', title: 'This thread on GitHub' }, 'GitHub ↗');
  return el('details', {
    class: `thread${t.resolved ? ' resolved' : ''}`,
    open,
    'data-thread': t.id,
    // The lines it is drawn on, which drawThread keeps.
    'data-line': t.line || null,
    'data-start': t.startLine || null,
  }, head,
  !reader && movedNote(page, t),
  el('div', { class: 'thread-comments' }, comments,
    t.more > 0 && el('div', { class: 'tc more' }, `${plural(t.more, 'more comment')} on GitHub`),
    replies.filter((d) => d.id !== writing?.draft?.id).map((d) => draftBox(d, 'Your reply', original))),
  writing ? replyForm(t, writing) : (reply || resolve || gh) && el('div', { class: 'thread-foot' }, reply, resolve, gh),
  !writing && change?.error && el('p', { class: 'error small thread-error', role: change.alert && 'alert' }, change.error));
}

// Replies are written in their thread's card, at its foot, not in the
// composer: a box, Cancel and Save draft, Ctrl-Enter to save and Esc to
// leave it, its text kept. page.replying maps a thread to the reply being
// written in it: its text, the draft of yours it edits if any, whether it
// is being saved and why it could not be. The diff draws its cards again as
// it likes, from it, so the text stays as typed.
function replyForm(t, r) {
  return el('div', { class: 'thread-reply' },
    el('textarea', {
      class: 'comment-text reply-text',
      rows: 3,
      'data-thread': t.id,
      'data-key': `reply-text:${t.id}`,
      'aria-label': `Reply to @${t.comments[0]?.author || 'ghost'} on ${threadWhere(t)}${r.draft ? ', your draft' : ''}`,
      placeholder: 'Reply, posted with your review',
      readonly: r.busy,
    }, r.text),
    r.error && el('p', { class: 'error small', role: 'alert' }, r.error),
    el('div', { class: 'reply-actions' },
      el('span', { class: 'reply-hint' }, el('kbd', {}, 'Ctrl-Enter'), ' saves · ', el('kbd', {}, 'Esc'), ' leaves it'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'reply-cancel', 'data-thread': t.id, 'data-key': `reply-cancel:${t.id}`, disabled: r.busy,
        title: r.draft ? 'Leave the draft as it was' : 'Drop this reply' }, 'Cancel'),
      el('button', { class: 'btn small primary', type: 'button', 'data-act': 'reply-save', 'data-thread': t.id, 'data-key': `reply-save:${t.id}`, disabled: r.busy,
        title: 'Keep it in your review, to post with it (Ctrl-Enter)' }, r.busy ? 'Saving…' : 'Save draft')));
}

// drawThread draws a thread's card again where it is, under its line or
// over its file, naming the lines it is drawn on, and puts the focus on
// what has the key focus, if given.
function drawThread(page, t, focus) {
  const replies = draftsOf(page.pr).filter((d) => d.thread === t.id);
  const at = `details.thread[data-thread="${CSS.escape(t.id)}"]`;
  const boxes = [...(page.content?.querySelectorAll(at) || []), ...(page.reader?.querySelectorAll(at) || [])];
  for (const box of boxes) {
    const reader = Boolean(box.closest('.cv-reader'));
    const here = reader ? t : threadHere(page, t);
    const drawn = box.dataset.line ? { ...here, line: Number(box.dataset.line), startLine: Number(box.dataset.start) || undefined } : here;
    box.replaceWith(threadBox(page, drawn, replies, reader));
  }
  if (!focus) return boxes.length > 0;
  const to = (page.roomOpen ? page.reader : page.content).querySelector(`[data-key="${CSS.escape(`${focus}:${t.id}`)}"]`);
  to?.focus({ preventScroll: !to.matches('textarea') });
  if (to?.matches('textarea')) to.setSelectionRange(to.value.length, to.value.length);
  return boxes.length > 0;
}

// openReply opens the box of a reply in a thread's card, empty or with the
// draft it edits, and tells whether the card is on the page to show it.
// One open already keeps its text.
function openReply(page, t, draft) {
  page.replying ||= new Map();
  const r = page.replying.get(t.id);
  // A reply being written, or saved, stays: another draft waits for it.
  if (r && draft && r.draft !== draft && (r.busy || (r.text.trim() && r.text !== (r.draft?.body || '')))) {
    r.error = 'Save or cancel this reply first.';
    return drawThread(page, t, 'reply-text');
  }
  if (!r || draft) page.replying.set(t.id, { text: draft?.body || '', draft });
  if (drawThread(page, t, 'reply-text')) return true;
  page.replying.delete(t.id);
  return false;
}

function closeReply(page, t) {
  page.replying?.delete(t.id);
  drawThread(page, t, 'reply');
}

// saveReply keeps the reply in the review, as a draft, and shows it in its
// thread; the box says why it could not.
async function saveReply(page, t) {
  const r = page.replying?.get(t.id);
  if (!r || r.busy) return;
  if (!r.text.trim()) {
    r.error = 'Write the reply first.';
    drawThread(page, t, 'reply-text');
    return;
  }
  r.busy = true;
  r.error = '';
  drawThread(page, t, 'reply-text');
  try {
    takeReview(page, await api(prPath(page.pr) + '/drafts', {
      method: 'POST',
      body: r.draft ? { id: r.draft.id, body: r.text } : { path: t.path, thread: t.id, body: r.text },
    }));
  } catch (err) {
    r.busy = false;
    r.error = `Could not save the reply: ${err.message}`;
    drawThread(page, t, 'reply-text');
    return;
  }
  page.replying.delete(t.id);
  showReview(page);
  drawThread(page, t, 'reply');
}

// setResolved resolves a thread on GitHub, or unresolves it, and shows its
// new state: the card stays where it is, folded once resolved and open once
// not, as a thread is at first, and the counts follow. While it runs its
// button says so and takes no other click; a refusal shows at the card's
// foot, in GitHub's words. The threads may have been read again meanwhile:
// the one listed now is drawn, and takes the state; a read still on its way
// may have been answered before the change, so they are read once more.
// What of the card had the focus has it again once the card is drawn again,
// the head once the card folds, brought on screen.
async function setResolved(page, t, on) {
  page.resolving ||= new Map();
  if (page.resolving.get(t.id)?.busy) return;
  page.resolving.set(t.id, { busy: true });
  drawThread(page, t, 'resolve');
  // held is the key of what has the focus in the card, without the thread.
  const held = () => {
    const at = document.activeElement;
    const key = (at?.closest?.('details.thread')?.dataset.thread === t.id && at.dataset.key) || '';
    return key.endsWith(`:${t.id}`) ? key.slice(0, -t.id.length - 1) : '';
  };
  let state;
  try {
    state = await api(`${prPath(page.pr)}/threads/${encodeURIComponent(t.id)}/${on ? 'resolve' : 'unresolve'}`, { method: 'POST' });
  } catch (err) {
    page.resolving.set(t.id, { error: `Could not ${on ? 'resolve' : 'unresolve'} the thread: ${err.message}`, alert: true });
    if (current === page) drawThread(page, threadsOf(page).find((x) => x.id === t.id) || t, held());
    page.resolving.get(t.id).alert = false;
    return;
  }
  page.resolving.delete(t.id);
  const now = threadsOf(page).find((x) => x.id === t.id) || t;
  Object.assign(now, { resolved: state.resolved, canResolve: state.canResolve, canUnresolve: state.canUnresolve });
  page.threadsOpen?.delete(t.id);
  (page.resolvedHere ||= new Set()).add(t.id);
  if (current !== page) return;
  if (page.threadsReading) loadThreads(page);
  const was = held();
  // The reader has no head to fold into: the button keeps the focus there.
  const focus = was === 'resolve' && now.resolved && !page.roomOpen ? 'thread' : was;
  drawReview(page);
  renderHeader(page);
  drawThread(page, now, focus);
  const head = focus === 'thread' && page.content.querySelector(`[data-key="${CSS.escape(`thread:${t.id}`)}"]`);
  if (head && !onScreen(head)) scrollToLine(head);
}

// threadAct runs a button of a thread's card, and tells whether it was one.
function threadAct(page, button) {
  const t = button.dataset.thread && threadsOf(page).find((x) => x.id === button.dataset.thread);
  const run = t && {
    reply: () => openReply(page, t), 'reply-cancel': () => closeReply(page, t), 'reply-save': () => saveReply(page, t),
    resolve: () => setResolved(page, t, true), unresolve: () => setResolved(page, t, false),
  }[button.dataset.act];
  if (run) run();
  return Boolean(run);
}

// The box of a reply keeps its text on the page as it is typed; Ctrl-Enter
// saves it, and Esc leaves it, or closes it while it is empty.
document.addEventListener('input', (e) => {
  const r = e.target.matches?.('textarea.reply-text') && current?.replying?.get(e.target.dataset.thread);
  if (r) r.text = e.target.value;
}, true);
document.addEventListener('keydown', (e) => {
  if (!e.target.matches?.('textarea.reply-text') || !current || e.isComposing) return;
  const t = threadsOf(current).find((x) => x.id === e.target.dataset.thread);
  if (!t) return;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    saveReply(current, t);
  } else if (escaped(e)) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.target.value.trim()) closeReply(current, t);
    else e.target.blur();
  }
}, true);

// draftBox shows a draft, read only, what saying what it comments on, with
// buttons that edit and delete it. Its text is text, never HTML; a
// suggestion in it is a diff against original, the lines it is on.
function draftBox(d, what, original) {
  return el('div', { class: 'comment-draft', 'data-draft': d.id },
    el('div', { class: 'draft-head' }, el('span', { class: 'tag unposted' }, 'draft'), el('span', {}, what), el('span', { class: 'spacer' }),
      el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'edit', 'data-key': `edit:${d.id}` }, 'Edit'),
      el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'delete', 'data-key': `delete:${d.id}` }, 'Delete')),
    lineChanged(d),
    el('div', { class: 'draft-body', 'data-body-of': d.id }, withCode(d.body, original)));
}

// lineChanged shows, on a draft whose lines a push changed or deleted, the
// lines as they read when it was written, and where the push took it: the
// nearest lines of the new head. Keep here posts it there, On the file makes
// it a comment on the file, and the draft's Delete discards it. Until then
// the review is not posted with it. The buttons also run from the diff,
// which draws drafts as HTML without handlers; with page they run here.
function lineChanged(d, page) {
  const c = d.changed;
  if (!c) return null;
  const act = (name, to, label, title) => el('button', {
    class: 'btn small ctl',
    type: 'button',
    'data-act': name,
    'data-key': `${name}:${d.id}`,
    title,
    onclick: page && (() => settleDraft(page, d, to)),
  }, label);
  return el('div', { class: 'warn why line-changed' },
    el('div', {}, el('b', {}, 'Line changed since you wrote this. '),
      c.gone ? `The file is gone from the head: it was on ${linesWhere(c.startLine, c.line)}.`
        : `It was on ${linesWhere(c.startLine, c.line)}, now on ${linesWhere(d.startLine, d.line)}, the nearest.`),
    c.old?.length ? el('pre', { class: 'old-lines' }, c.old.join('\n')) : null,
    el('div', { class: 'line-changed-acts' },
      !c.gone && act('keep', 'line', 'Keep here', `Post it on ${linesWhere(d.startLine, d.line)} of the new head`),
      act('onfile', 'file', 'On the file', 'Post it as a comment on the whole file')));
}

// settleDraft clears the flag of a draft whose lines a push changed: to
// 'line' keeps it on the nearest lines, to 'file' makes it a comment on the
// file.
async function settleDraft(page, d, to) {
  try {
    takeReview(page, await api(`${prPath(page.pr)}/drafts/${encodeURIComponent(d.id)}/settle`, { method: 'POST', body: { to } }));
    showReview(page);
  } catch (err) {
    alert(`Could not move the draft: ${err.message}`);
  }
}

// draftItem is a draft in the list of a file's drafts: what it comments on,
// its first words, Edit and Delete. A draft the diff draws under its line,
// under, has its Edit and Delete there: here it is an entry of the index,
// its line a link that goes to it, its Edit with the focus. Two sets of the
// same buttons a few rows apart read as two drafts.
const draftItem = (page, d, under) => el('li', { 'data-draft': d.id },
  el('span', { class: 'tag unposted' }, 'draft'),
  d.changed && el('span', { class: 'tag line-changed', title: 'A push changed the lines it was on: settle it under its line or in Submit review' }, 'line changed'),
  under ? el('button', { class: 'linkish what', type: 'button', 'data-act': 'goto', 'data-key': `list-goto:${d.id}`, title: 'Go to it under its line, to edit or delete it there' }, draftWhere(page, d))
    : el('span', { class: 'what' }, draftWhere(page, d)),
  el('span', { class: 'excerpt' }, noTicks(d.body)),
  !under && el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'edit', 'data-key': `list-edit:${d.id}` }, 'Edit'),
  !under && el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'delete', 'data-key': `list-delete:${d.id}` }, 'Delete'));

// removeDraft deletes a draft of the page's review.
async function removeDraft(page, d) {
  takeReview(page, await api(`${prPath(page.pr)}/drafts/${encodeURIComponent(d.id)}`, { method: 'DELETE' }));
}

// dropDraft deletes a draft once asked, as its text goes with it, and tells
// whether it did.
async function dropDraft(page, d) {
  if (!confirm(`Delete your draft comment on ${d.path ? `${d.path}, ` : ''}${draftWhere(page, d)}?`)) return false;
  try {
    await removeDraft(page, d);
    showReview(page);
    return true;
  } catch (err) {
    alert(`Could not delete the draft: ${err.message}`);
    return false;
  }
}

// draftAct runs a button of a draft the diff shows: Edit opens the draft in
// the composer, Delete deletes it, and Keep here and On the file settle one
// whose lines a push changed.
function draftAct(page, id, act) {
  const d = draftsOf(page.pr).find((x) => x.id === id);
  const t = d?.thread && threadsOf(page).find((x) => x.id === d.thread);
  if (d && act === 'edit' && !(t && openReply(page, t, d))) openComposer(page, { draft: d });
  else if (d && act === 'delete') dropDraft(page, d);
  else if (d?.changed && (act === 'keep' || act === 'onfile')) settleDraft(page, d, act === 'keep' ? 'line' : 'file');
}

// The composer is the one editor of review comments: a dialog docked over
// the foot of the diff, above the command line, out of the diff, which draws
// itself again under it as it likes, and not modal, so the code stays there
// to scroll and read. The page keeps its height (--composer-h) clear. Keys
// typed in it stay in it, and the command line shows its own while it has
// the focus; Escape goes back to the diff, the text kept; Ctrl-Enter, or
// Cmd-Enter, saves the draft, and Cancel drops it.
let composer = null;

// composerHeight keeps the composer's height where the page reads it to keep
// it clear: --composer-h.
const composerHeight = () => document.documentElement.style.setProperty('--composer-h', `${composer.offsetHeight}px`);

// openComposer opens the composer on target: { path, line, side, blob,
// quote } for a line, with startLine for a range, { path } for a file,
// { thread, path } for a reply, or { draft } to edit one. A line that takes
// no comment comes with why, the revision of its side, rev, and fileOk when
// its file takes one instead. A comment being written stays until it is
// saved or cancelled, or goes on to the target that extends it to a range.
// It tells whether it opened on target.
function openComposer(page, target) {
  if (!composer) {
    composer = el('dialog', { class: 'composer pr-pop', 'aria-label': 'Review comment', onfocusin: showHints, onfocusout: showHints });
    new ResizeObserver(composerHeight).observe(composer);
    document.body.append(composer);
  }
  const was = composer.open && composer.target;
  const written = was?.text?.value.trim() && was.text.value !== was.start;
  if (written && target.extends !== was) {
    was.fail('Save or cancel this comment first.');
    was.text.focus();
    return false;
  }
  pickLines(null);
  const { draft, thread, why } = target;
  const t = { ...target, page, start: draft?.body || '' };
  const path = draft ? draft.path : target.path;
  const head = reviewHead(page.pr);
  // The title keeps to one line: what the comment is on, in bold, what
  // qualifies it, muted, then the path. Short of room, the path's folder
  // goes first, then the qualifier, then the file's name. A full path in
  // bold wrapped to three lines on a phone. A reply is to its author, in
  // bold, and where the thread is qualifies it, read on without a dot: a
  // bot's long name would otherwise hold the line and cut the file's. The
  // text box is named by the whole sentence.
  const replied = thread || (draft?.thread && threadsOf(page).find((x) => x.id === draft.thread));
  const to = replied && `Reply to @${replied.comments[0]?.author || 'ghost'}`;
  const [lead, more, dot] = replied ? [to, `on ${threadWhere(replied)}${draft ? ', your draft' : ''}`, false]
    : draft ? [upFirst(draftWhere(page, draft)), 'your draft', true]
      : !target.line ? ['The file', '']
        : why ? [upFirst(linesWhere(target.startLine, target.line)), `${target.side === 'LEFT' ? 'left' : 'right'} side${target.rev ? `, ${target.rev}` : ''}`, true]
          : [upFirst(linesWhere(target.startLine, target.line)), target.side === 'LEFT' ? 'left side, the merge base' : `right side${head ? `, r${head.n}` : ''}`, true];
  const title = `${lead}${more ? `${dot ? ',' : ''} ${more}` : ''}${path ? `, on ${path}` : ''}`;
  const titleRow = el('div', { class: 'composer-title' }, el('b', { class: replied ? 'to' : null }, lead),
    more && el('span', { class: 'more' }, dot ? `· ${more}` : more),
    path && el('span', { class: 'sep' }, '·'),
    path && pathLabel({ old: path, new: path }, path));
  const error = el('p', { class: 'error small', role: 'alert', hidden: true });
  t.fail = (msg) => {
    error.textContent = msg;
    error.hidden = !msg;
  };
  const quote = target.quote && el('pre', { class: 'composer-quote' }, target.quote);
  let parts;
  if (why) {
    composer.onkeydown = null;
    parts = [quote, el('p', { class: 'composer-why' }, why),
      el('div', { class: 'composer-actions' }, el('span', { class: 'spacer' }),
        target.fileOk && el('button', { class: 'btn small primary', type: 'button', onclick: () => openComposer(page, { path }) }, 'Comment on the file'),
        el('button', { class: 'btn small ctl', type: 'button', onclick: closeComposer }, 'Close'))];
  } else {
    const text = el('textarea', { class: 'comment-text', rows: 4, 'aria-label': title, placeholder: 'Leave a comment, posted with your review' });
    // A range a Shift-click made of the line being commented on keeps its text.
    text.value = written ? was.text.value : t.start;
    t.text = text;
    const save = el('button', { class: 'btn small primary', type: 'button', title: 'Keep it in your review, to post with it (Ctrl-Enter)' }, 'Save draft');
    const cancel = el('button', { class: 'btn small ctl', type: 'button', title: draft ? 'Leave the draft as it was' : 'Drop this comment', onclick: closeComposer }, 'Cancel');
    const remove = draft && el('button', { class: 'btn small ctl', type: 'button' }, 'Delete');
    // Suggest puts the lines commented on, as the head has them, in a
    // ```suggestion block where the caret is, to edit into the change:
    // GitHub shows it as one its reader can commit. Only lines of the head
    // take one, the right side.
    const lined = draft ? !draft.thread && draft : !thread && target;
    const suggest = lined?.line && lined.side === 'RIGHT' ? el('button', {
      class: 'btn small ctl', type: 'button', title: 'Suggest a change to the lines: put them in the comment, to edit (Ctrl-G)',
    }, 'Suggest') : null;
    const busy = (on) => {
      // A button disabled with the focus would drop it out of the box, which
      // then could not give it back to what opened it: the text box keeps it.
      if (on && [save, cancel, remove, suggest].includes(document.activeElement)) text.focus();
      for (const b of [save, cancel, remove, suggest]) if (b) b.disabled = on;
      text.readOnly = on;
    };
    const keep = async () => {
      if (save.disabled) return; // saving already
      if (!text.value.trim()) {
        t.fail('Write the comment first.');
        text.focus();
        return;
      }
      const body = text.value;
      busy(true);
      try {
        takeReview(page, await api(prPath(page.pr) + '/drafts', {
          method: 'POST',
          body: draft ? { id: draft.id, body } : { path, startLine: target.startLine, line: target.line, side: target.side, blob: target.blob, thread: thread?.id, body },
        }));
      } catch (err) {
        busy(false);
        t.fail(err.message);
        return;
      }
      if (composer.target === t) closeComposer();
      showReview(page);
    };
    save.addEventListener('click', keep);
    suggest?.addEventListener('click', async () => {
      const got = headLines(page, path, lined.startLine || lined.line, lined.line);
      if (!got) {
        t.fail('dejadiff does not have the latest push of the pull request: sync it to suggest a change.');
        return;
      }
      suggest.disabled = true;
      try {
        const lines = await got.wait;
        if (composer.target !== t) return;
        const put = insertSuggestion(text.value, text.selectionStart, lines);
        text.value = put.text;
        text.setSelectionRange(put.caret, put.caret);
        t.fail('');
      } catch (err) {
        t.fail(`Could not read the lines to suggest a change to: ${err.message}`);
      } finally {
        suggest.disabled = text.readOnly;
        text.focus();
      }
    });
    // Deleting closes the box before the file draws again, as saving does,
    // so the focus goes back to the button that opened it while it is there.
    remove?.addEventListener('click', async () => {
      if (!confirm('Delete this draft comment?')) return;
      busy(true);
      try {
        await removeDraft(page, draft);
      } catch (err) {
        busy(false);
        t.fail(err.message);
        return;
      }
      if (composer.target === t) closeComposer();
      showReview(page);
    });
    // Ctrl-Enter saves from anywhere in the box, its buttons too.
    // Ctrl-G suggests a change, as on GitHub.
    composer.onkeydown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.isComposing) return;
      if (e.key === 'g' && suggest && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (!suggest.disabled) suggest.click();
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      keep();
    };
    parts = [quote, text, error, el('div', { class: 'composer-actions' }, remove, suggest, el('span', { class: 'spacer' }), cancel, save)];
  }
  composer.target = t;
  const from = document.activeElement;
  composer.replaceChildren(el('div', { class: 'composer-body' }, titleRow, ...parts.filter(Boolean)));
  if (!composer.open) composer.show();
  // Now, not when the observer next runs: commentLine scrolls by it.
  composerHeight();
  // Why a line takes no comment leaves the focus, and the keys, where they were.
  if (t.text) {
    t.text.focus();
  } else if (composer.contains(document.activeElement)) {
    document.activeElement.blur();
    if (from?.isConnected && !composer.contains(from)) from.focus({ preventScroll: true });
  }
  return true;
}

// closeComposer closes the composer, dropping what it holds.
function closeComposer() {
  if (!composer?.open) return;
  pickLines(null);
  composer.target = null;
  composer.close();
  showHints();
}

// queueReview runs the writes of a page's review one after the other: its
// text as it is typed, then the post, which must come after it.
function queueReview(page, write) {
  const done = (page.reviewQueue || Promise.resolve()).then(write);
  page.reviewQueue = done.catch(() => {});
  return done;
}

// saveReviewText keeps the review's own text on the server, so that a
// reload, or another tab, has it.
function saveReviewText(page, body) {
  return queueReview(page, async () => {
    if (body !== (page.pr.review?.body || '')) takeReview(page, await api(prPath(page.pr) + '/review', { method: 'PUT', body: { body } }));
  });
}

// reviewBox is the dialog that posts the review. It shows what will be
// posted, where and as whom, takes the review's summary and its verdict,
// and posts on a click of Post review, never on a key. The text is kept on
// the server as it is typed, and when the dialog closes.
let reviewBox = null;

// redrawReview draws the review dialog again when it shows page's review,
// so that what it shows, and posts, is the review as it is now.
function redrawReview(page) {
  if (reviewBox?.page === page && reviewBox.open) reviewBox.draw();
}

function openReview(page) {
  if (!reviewBox) {
    reviewBox = el('dialog', {
      class: 'review-box pr-pop',
      'aria-label': 'Submit review',
      // A click outside closes it, as Escape does, but not while it posts.
      onclick: (e) => e.target === reviewBox && !reviewBox.page.posting && reviewBox.close(),
      oncancel: (e) => reviewBox.page.posting && e.preventDefault(),
      onclose: () => {
        const { page: p, text } = reviewBox;
        clearTimeout(reviewBox.timer);
        if (!p.posting) saveReviewText(p, text.value).catch((err) => say(`Could not keep the review’s text: ${err.message}`, true));
      },
    });
    document.body.append(reviewBox);
  }
  page.verdict ||= 'COMMENT';
  // The drafts the last post was refused for, with why: they stay, with the
  // error, until the next post.
  page.refused ||= {};
  const text = el('textarea', { class: 'comment-text', rows: 4, placeholder: 'Leave a comment on the whole pull request' });
  text.value = page.pr.review?.body || '';
  const where = el('p', { class: 'muted small' });
  const pending = el('div', { class: 'warn' }, 'You have a review pending on GitHub: dejadiff can’t post yours until you submit or discard that one there.');
  const list = el('div', { class: 'review-drafts' });
  const verdicts = el('div', { class: 'verdicts', role: 'radiogroup', 'aria-label': 'Verdict' });
  const error = el('p', { class: 'error small', role: 'alert' });
  const status = el('span', { class: 'muted small', role: 'status' });
  const cancel = el('button', { class: 'btn ctl', type: 'button', onclick: () => reviewBox.close() }, 'Cancel');
  const post = el('button', { class: 'btn primary', type: 'button' }, 'Post review');
  // shown is what the dialog last drew, which a post posts: the drafts' ids
  // and the head it names.
  let shown = {};
  // refresh says whether there is something to post, as the text is typed.
  const refresh = () => {
    const head = reviewHead(page.pr);
    const nothing = page.verdict !== 'APPROVE' && !draftsOf(page.pr).length && !text.value.trim();
    post.disabled = Boolean(page.posting) || nothing || !head;
    cancel.disabled = Boolean(page.posting);
    text.readOnly = Boolean(page.posting);
    status.textContent = page.posting ? 'Posting to GitHub…' : nothing ? 'Nothing to post yet'
      : !head ? 'dejadiff does not have the latest push of the pull request: sync it first' : '';
    error.textContent = page.reviewError;
    error.hidden = !page.reviewError;
  };
  const draw = () => {
    const { pr } = page;
    const head = reviewHead(pr);
    const me = page.me?.login;
    // GitHub takes no verdict on your own pull request, only comments.
    const own = Boolean(me) && pr.author?.toLowerCase() === me.toLowerCase();
    if (own) page.verdict = 'COMMENT';
    const busy = Boolean(page.posting);
    shown = { drafts: draftsOf(pr).map((d) => d.id), head: head?.sha };
    where.replaceChildren('Posts to ', el('b', {}, `${pr.owner}/${pr.repo}#${pr.number}`), ' on GitHub as ', me ? `@${me}` : 'the account of dejadiff’s GitHub token',
      head ? `, on r${head.n} (${short(head.sha)}), the head` : '', '. Everyone who can read the repository will see it.');
    pending.hidden = !pendingOnGitHub(page);
    const byFile = new Map();
    for (const d of draftsOf(pr)) byFile.set(d.path || '', [...(byFile.get(d.path || '') || []), d]);
    const order = (d) => (d.thread ? Infinity : d.line || 0);
    const n = draftsOf(pr).length;
    keepFocus(list, () => list.replaceChildren(...(byFile.size ? [el('h3', {}, `${n} comment${n === 1 ? '' : 's'} will be posted with it`),
      ...[...byFile].sort(([a], [b]) => a.localeCompare(b)).map(([path, drafts]) => el('section', { class: 'review-file' },
      el('h4', {}, path ? el('code', {}, path) : 'Replies'),
      el('ul', {}, drafts.sort((a, b) => order(a) - order(b)).map((d) => el('li', { class: page.refused[d.id] && 'refused' },
        el('div', { class: 'review-draft-head' }, el('b', {}, upFirst(draftWhere(page, d))), el('span', { class: 'spacer' }),
          el('button', {
            class: 'btn small ctl',
            type: 'button',
            'data-key': `remove:${d.id}`,
            disabled: busy,
            onclick: () => dropDraft(page, d),
          }, 'Delete')),
        busy ? null : lineChanged(d, page),
        el('div', { class: 'draft-body', 'data-body-of': d.id }, withCode(d.body, draftOriginal(page, d))),
        page.refused[d.id] && el('p', { class: 'error small' }, page.refused[d.id]))))))]
      : [el('p', { class: 'muted small' }, 'Comment on a line from its number in the diff, Shift-click another to comment on the lines between, or on a file from its header.')])), text);
    const choice = (value, name, what) => el('label', { class: 'verdict' },
      el('input', {
        type: 'radio',
        name: 'verdict',
        value,
        checked: page.verdict === value,
        disabled: busy || (own && value !== 'COMMENT'),
        onchange: () => {
          page.verdict = value;
          refresh();
        },
      }),
      el('span', {}, el('b', {}, name), ' ', el('span', { class: 'muted' }, what)));
    verdicts.replaceChildren(
      choice('COMMENT', 'Comment', 'feedback, without a verdict'),
      choice('APPROVE', 'Approve', 'the changes can be merged'),
      choice('REQUEST_CHANGES', 'Request changes', 'the changes need more work before they are merged'),
      ...(own ? [el('p', { class: 'muted small' }, 'You can’t approve or request changes on your own pull request: GitHub takes only comments on it.')] : []));
    refresh();
  };
  text.addEventListener('input', () => {
    refresh();
    clearTimeout(reviewBox.timer);
    reviewBox.timer = setTimeout(() => saveReviewText(page, text.value).catch((err) => {
      page.reviewError = `Could not keep the review’s text: ${err.message}`;
      redrawReview(page);
    }), 800);
  });
  // Post review posts the drafts the dialog shows, on the head it names, with
  // the text and the verdict. A draft the post was refused for says why; one
  // gone meanwhile, in another tab, shows the review as it is now. The error
  // is over the drafts, which the body may be scrolled down to: the body
  // scrolls back to it, or nothing would seem to happen. A dialog closed
  // meanwhile shows the error when opened again.
  post.addEventListener('click', async () => {
    const { drafts, head } = shown;
    const body = text.value;
    clearTimeout(reviewBox.timer);
    page.posting = true;
    page.reviewError = '';
    page.refused = {};
    redrawReview(page);
    let res;
    try {
      await saveReviewText(page, body);
      res = await queueReview(page, () => api(prPath(page.pr) + '/review/submit', { method: 'POST', body: { event: page.verdict, body, drafts, head } }));
    } catch (err) {
      page.posting = false;
      page.reviewError = err.message;
      page.refused = err.data?.drafts || {};
      if (err.status === 409) {
        await api(prPath(page.pr)).then((pr) => takeReview(page, pr.review), () => {});
        showReview(page);
      }
      if (reviewBox.page === page && reviewBox.open) {
        reviewBox.draw();
        reviewBox.error.scrollIntoView({ block: 'nearest' });
      } else say(`Could not post the review of ${page.key}: ${err.message}`, true);
      return;
    }
    page.posting = false;
    page.posted = res.url;
    page.verdict = 'COMMENT';
    takeReview(page, res.review);
    if (reviewBox.page === page && reviewBox.open) {
      reviewBox.text.value = page.pr.review.body || ''; // posted: nothing to keep
      reviewBox.close();
    }
    // Approving or requesting changes marked the head reviewed.
    if (res.pr.reviewed !== page.pr.reviewed) {
      page.pr = res.pr;
      showMark(page);
    }
    showReview(page);
    if (current !== page) return;
    // The header that links to the review may have scrolled away from the
    // bar the post started from: the command line says it too.
    say('Review posted to GitHub.');
    showNext(page, 'Review posted to GitHub.');
    loadThreads(page);
    loadReviewers(page);
    loadConversation(page);
  });
  reviewBox.page = page;
  reviewBox.text = text;
  reviewBox.error = error;
  reviewBox.draw = draw;
  // The summary and the verdict come first, under where it posts: the text
  // box has the focus, and drafts above it pushed it out of sight. The
  // drafts follow, to read over before posting.
  const body = el('div', { class: 'review-body' },
    el('h2', {}, 'Submit review'), where, pending,
    el('label', { class: 'review-text' }, 'Summary', text),
    verdicts, error, list,
    el('div', { class: 'review-actions' }, status, el('span', { class: 'spacer' }), cancel, post));
  reviewBox.replaceChildren(body);
  draw();
  if (!reviewBox.open) reviewBox.showModal();
  text.focus({ preventScroll: true });
  body.scrollTop = 0;
}

// ---------- keys ----------

function enter(item) {
  if (item.matches('.rd-entry')) [...item.querySelectorAll('.rd-head a')].at(-1)?.click();
  else setFileOpen(item, !item.isOpen());
}

// keepFocus draws box again, then gives the focus back to the control with
// the same data-key, when the keyboard had put it there, or to fallback when
// that control is gone. A control a click focused is let go, as before, so j

function keepFocus(box, draw, fallback) {
  const at = document.activeElement;
  const key = box.contains(at) && at.matches(':focus-visible') && at.dataset.key;
  draw();
  if (!key || document.activeElement === at) return;
  const to = box.querySelector(`[data-key="${CSS.escape(key)}"]`) || fallback;
  to?.focus({ preventScroll: true });
  // A text box drawn again keeps where its caret was, and what was picked.
  const text = 'textarea, input:is([type="text"], [type="search"], :not([type]))';
  if (to?.matches?.(text) && at.matches(text)) to.setSelectionRange(at.selectionStart, at.selectionEnd, at.selectionDirection);
}

const onPR = () => true;
let lastRow = null; // the list's; toMain goes there on the list page only
// shown tells whether x is drawn. A closed details still lays out what it
// hides, so offsetParent alone counts its rows as shown, where focus() fails;
// its summary shows.
const shown = (x) => x.offsetParent !== null && !x.closest('details:not([open]) > :not(summary)');
// keyFocus is what has the focus when the keyboard put it there. A click
// leaves the cursor where the page is read, as it did before the keys.
const keyFocus = () => (document.activeElement?.matches?.(':focus-visible') ? document.activeElement : null);
// screenBottom is where the page shows down to: the top of the command line
// strip, or the foot of the window while the strip is hidden. The diff (main)
// shows down to the composer while it is open, which covers its foot.
const screenBottom = (main = false) => (main && composer?.open ? composer.getBoundingClientRect().top - 8
  : window.innerHeight - cmdline.offsetHeight);
// onScreen tells whether x shows between the bars at the top and the command
// line, or the composer, at the foot of the window.
const onScreen = (x) => {
  const r = x.getBoundingClientRect();
  return r.bottom > stickyOffset() && r.top < screenBottom(true);
};

// pane is the list the cursor moves in, with its items: the left column the
// keyboard put the focus in, or the rows of the list and its folded
// sections, the closed pull requests while they show. On a pull request page
// it is null otherwise, for the files or commits under the bars.
function pane() {
  const box = keyFocus()?.closest('.sidebar');
  if (box) return { box, items: sideItems(box) };
  return onPR() ? null : { box: app, items: [...app.querySelectorAll('table.prs a.pr-title, table.prs tr.sec-head.folded .sec-fold')].filter(shown) };
}

// sideItems are the links a left column lists, in the tab it shows: files,
// revisions and their commits (and the line that unfolds the unchanged
// ones), members of the stack, views; or its fold button while folded. A
// folded group of the tree stands in for its files with its head, which
// Enter opens.
function sideItems(side) {
  const items = [...side.querySelectorAll('.tree li a, .tree li > details:not([open]) > summary, a.rev-main, .commits a, .commits-more, .saved-list a')].filter(shown);
  return items.length ? items : [...side.querySelectorAll('.side-toggle')];
}

// sideTop is where the room for the items of a left column starts on
// screen: under its tabs, which stay at its top.
const sideTop = (side) => side.getBoundingClientRect().top + (side.querySelector(':scope > .side-tabs')?.offsetHeight || 0);

// focusItem puts the focus on an item of a list and scrolls it into view,
// clear of the sticky bars (scroll-padding in style.css). A sidebar beside
// the page scrolls alone, so the diff stays where it is read. Near the top
// of the page it starts under the header and hangs below the window: then
// the window scrolls the rest of the way.
function focusItem(item) {
  item.focus({ preventScroll: true });
  const side = item.closest('.sidebar');
  if (!side || getComputedStyle(side).position !== 'sticky') {
    (item.closest('tr') || item).scrollIntoView({ block: 'nearest' });
    return;
  }
  const top = sideTop(side);
  const r = item.getBoundingClientRect();
  const bottom = Math.min(side.getBoundingClientRect().bottom, screenBottom());
  if (r.top < top) side.scrollTop += r.top - top;
  else if (r.bottom > bottom) side.scrollTop += r.bottom - bottom;
  const left = item.getBoundingClientRect().bottom - screenBottom();
  if (left > 0) window.scrollBy(0, left);
}

// moveFocus moves the focus n items on from the item that has it, or the one
// whose row or entry holds it, or from the header of an open section, as if
// it stood between the items around it; from anywhere else it goes to the
// first item on screen.
function moveFocus({ box, items }, n) {
  if (!items.length) return;
  const at = document.activeElement;
  let i = items.indexOf(at);
  if (i < 0) i = items.findIndex((x) => x.closest('tr, .saved-item, .rev, .tree li')?.contains(at));
  if (i >= 0) {
    i += n;
  } else if (at.closest?.('tr.sec-head, .tree summary')) {
    // Unfolding a section or a group of the tree leaves the focus on its
    // header: its rows come next.
    const next = items.findIndex((x) => at.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
    i = (next < 0 ? items.length : next) + (n > 0 ? n - 1 : n);
  } else {
    const line = box.matches('.sidebar') ? sideTop(box) : stickyOffset();
    i = items.findIndex((x) => x.getBoundingClientRect().top >= line);
    if (i < 0) i = items.length - 1;
  }
  focusItem(items[Math.max(0, Math.min(i, items.length - 1))]);
}

// mainItems are the files of the diff, or the commits of the Commits tab.
const mainItems = () => (current?.content ? [...current.content.querySelectorAll('section.file:not([hidden]), .rd-entry')] : []);

// itemAt finds the last of items that starts under the bars or above them,
// -1 when none does, and whether it starts right there.
function itemAt(items) {
  const line = stickyOffset() + 1;
  let cur = -1;
  let top = 0;
  for (const [i, item] of items.entries()) {
    const t = item.getBoundingClientRect().top;
    if (t > line) break;
    [cur, top] = [i, t];
  }
  return [cur, cur >= 0 && top > line - 4];
}

// currentItem is the file or commit the keys act on, as itemAt tells it: the
// one the keys put the focus on while it is on screen, else the one under
// the bars.
function currentItem(items) {
  const at = items.indexOf(keyFocus()?.closest('section.file, .rd-entry'));
  if (at >= 0 && onScreen(items[at])) return [at, items[at].getBoundingClientRect().top > stickyOffset() - 3];
  return itemAt(items);
}

// jumpTo puts a file or commit under the bars and the focus on it.
function jumpTo(item) {
  scrollToFile(item);
  item.focus({ preventScroll: true });
}

// step moves the cursor n items on, back when n is negative. In a diff or
// the Commits tab, going back from part way through an item goes to its top
// first.
function step(n) {
  if (current?.roomOpen) {
    roomStep(current, n);
    return;
  }
  const p = pane();
  if (p) {
    moveFocus(p, n);
    return;
  }
  const items = mainItems();
  if (!items.length) return;
  const [cur, atTop] = currentItem(items);
  jumpTo(items[n > 0 ? Math.min(cur + n, items.length - 1) : Math.max(atTop ? cur + n : cur + n + 1, 0)]);
}

// goTo goes to item n, the last one past the end; top goes to the top of a
// pull request page instead.
function goTo(n, top) {
  if (current?.roomOpen) {
    const order = current.threadOrder || [];
    if (order.length) pickThread(current, order[Math.max(1, Math.min(n, order.length)) - 1], true);
    return;
  }
  const p = pane();
  const items = p ? p.items : mainItems();
  const item = items[Math.max(1, Math.min(n, items.length)) - 1];
  if (p) {
    if (item) focusItem(item);
  } else if (top) {
    window.scrollTo({ top: 0 });
    document.activeElement?.blur();
  } else if (item) {
    jumpTo(item);
  }
}

// half moves half a screen: the page in a diff; in a list the cursor too,
// to the item nearest to where it was on screen.
function half(dir) {
  const p = pane();
  const side = p?.box.matches('.sidebar') && p.box;
  if (side) side.scrollBy({ top: (dir * side.clientHeight) / 2 });
  else window.scrollBy({ top: (dir * window.innerHeight) / 2 });
  if (!p?.items.length) return;
  const at = p.items.includes(document.activeElement) && document.activeElement;
  const y = at ? at.getBoundingClientRect().top + (dir * (side ? side.clientHeight : window.innerHeight)) / 2 : stickyOffset();
  const off = (x) => Math.abs(x.getBoundingClientRect().top - y);
  focusItem(p.items.reduce((a, b) => (off(b) < off(a) ? b : a)));
}

// sideLit is the item of a left column that stands for what the page
// shows: the file under the bars in the Files tab; the commit shown, the
// revision on the right or the top of the stack shown; on the list the view
// lit, else All open, never the repository; the head of the folded group
// that hides the file. Else its first item.
function sideLit(side) {
  const file = side.matches('.pr-side') && !current.tree.hidden && currentFile();
  let lit = file ? [...current.tree.querySelectorAll('li a')].find((a) => a.section === file)
    : side.querySelector('.commits a.current, .is-to a.rev-main, nav:not(.nav-repos) .saved-item.on > a');
  if (lit && !shown(lit)) lit = lit.closest('details:not([open])')?.querySelector(':scope > summary') || lit;
  return lit && shown(lit) ? lit : sideItems(side)[0];
}

// toSide puts the focus in the left column, on what the page shows, and
// opens the column of a pull request where it is folded above the diff.
function toSide() {
  if (current?.roomOpen) {
    const item = current.threadPanel.querySelector('.tf-item[aria-current]') || current.threadPanel.querySelector('.tf-item, .tf-search');
    current.room.classList.remove('reading');
    item?.focus();
    return;
  }
  const side = app.querySelector('.layout > .sidebar');
  if (side?.matches('.pr-side')) side.classList.remove('folded');
  if (!side || side.contains(document.activeElement)) return;
  const item = sideLit(side);
  if (item) focusItem(item);
}

// toMain puts the focus back in the main pane: on the row of the list it was
// on last, else the first on screen; on the file or commit under the bars.
// The left column of a pull request folds again where it stands above the
// diff.
function toMain() {
  if (!onPR()) {
    const row = lastRow && app.querySelector(`table.prs a.pr-title[href="${CSS.escape(lastRow)}"]`);
    document.activeElement?.blur();
    if (row) focusItem(row);
    else moveFocus(pane(), 0);
    return;
  }
  if (current.roomOpen) {
    current.room.classList.add('reading');
    current.reader.querySelector('.thread-foot button, [data-key="cv:diff"], .cv-feed a, [data-key="cv:next"]')?.focus();
    return;
  }
  current.side?.classList.add('folded');
  const items = mainItems();
  const [cur] = itemAt(items);
  if (items.length) items[Math.max(cur, 0)].focus({ preventScroll: true });
  else document.activeElement?.blur();
}

// fold opens (o), closes (c) or toggles (a) what the cursor is in: the nav
// of the list, a section of the list, the commits of a revision, or the
// file, from the diff or from its row in the file tree.
function fold(how) {
  const change = (open) => how === 'a' || (how === 'o') !== open;
  const side = keyFocus()?.closest('.sidebar');
  if (side?.matches('.saved-filters')) {
    const toggle = side.querySelector('.side-toggle');
    if (!change(!side.classList.contains('folded'))) return;
    toggle.click();
    const lit = side.querySelector('nav:not(.nav-repos) .saved-item.on > a');
    focusItem(lit && shown(lit) ? lit : toggle);
    return;
  }
  if (!onPR()) {
    view?.fold?.(document.activeElement.closest('table.prs tbody.sec')?.dataset.status, how);
    return;
  }
  if (side && !keyFocus().section) {
    const rev = document.activeElement.closest('.rev');
    const toggle = rev?.querySelector('.rev-toggle');
    if (!toggle || !change(toggle.getAttribute('aria-expanded') === 'true')) return;
    rev.querySelector('a.rev-main').focus({ preventScroll: true }); // its commits may go
    toggle.click();
    return;
  }
  // On the description, its own fold.
  const desc = keyFocus()?.closest('.pr-desc');
  if (desc) {
    if (change(!desc.classList.contains('folded'))) desc.querySelector('.desc-fold').click();
    return;
  }
  const file = currentFile();
  if (!file?.setOpen || !change(file.isOpen())) return;
  if (keyFocus()?.section) file.setOpen(!file.isOpen()); // the cursor stays in the file tree
  else setFileOpen(file, !file.isOpen());
}

// currentFile is the file the keys act on: the one of the row of the file
// tree with the focus, else the current one of the diff.
function currentFile() {
  const items = mainItems();
  return keyFocus()?.section || items[Math.max(currentItem(items)[0], 0)];
}

// markFile lights in the file tree the file the keys act on, the one under
// the bars, as the diff scrolls or the keys move: you are here. It runs once
// a frame at most, from one listener for the page rather than an observer
// for each row; above the first file none is lit. The column scrolls on its
// own, so a row newly lit is scrolled into it (keepInColumn).
let litFile = null;
let markQueued = false;
function markFile() {
  if (markQueued) return;
  markQueued = true;
  requestAnimationFrame(() => {
    markQueued = false;
    const items = mainItems();
    const link = items[currentItem(items)[0]]?.treeLink || null;
    if (link === litFile) return;
    litFile?.removeAttribute('aria-current');
    link?.setAttribute('aria-current', 'location');
    litFile = link;
    keepInColumn(link);
  });
}
window.addEventListener('scroll', markFile, { passive: true });

// keepInColumn scrolls the left column, and only it, the least that shows
// a row of its tree whole, between its tabs and its foot or the window's,
// with a row's room to spare. scrollIntoView would scroll the window too,
// away from the diff being read. A row of a column folded or of a tab not
// shown has no box, and is left be.
function keepInColumn(row) {
  const col = row?.closest('.pr-side');
  if (!col || !row.offsetParent || col.scrollHeight <= col.clientHeight) return;
  const r = row.getBoundingClientRect();
  const top = Math.max(col.querySelector('.side-tabs')?.getBoundingClientRect().bottom ?? 0, 0) + r.height;
  const bottom = Math.min(col.getBoundingClientRect().bottom, window.innerHeight) - r.height;
  if (r.top < top) col.scrollTop -= top - r.top;
  else if (r.bottom > bottom) col.scrollTop += r.bottom - bottom;
}

// foldAll opens or closes everything of its kind: the files, keeping the one
// read in place, from the diff or the file tree; the commits of every
// revision, the unchanged ones too; the sections of the list, or its nav.
function foldAll(open) {
  const side = keyFocus()?.closest('.sidebar');
  if (side?.matches('.saved-filters')) {
    fold(open ? 'o' : 'c');
    return;
  }
  if (!onPR()) {
    view?.foldAll?.(open);
    return;
  }
  const page = current;
  if (!page?.sel) return;
  const fromTree = Boolean(keyFocus()?.section);
  if (side && !fromTree) {
    if (page.sel.stack || page.timeline.hidden) return;
    page.openRevs.clear();
    if (open) for (const r of page.pr.revisions || []) if (r.commits?.length) page.openRevs.add(r.n).add(`${r.n}:all`);
    document.activeElement.closest('.rev')?.querySelector('a.rev-main')?.focus({ preventScroll: true });
    renderTimeline(page);
    return;
  }
  const items = mainItems();
  const keep = items[Math.max(currentItem(items)[0], 0)];
  for (const file of items) file.setOpen?.(open);
  // From the tree the cursor stays there.
  if (keep) (fromTree ? scrollToFile : jumpTo)(keep);
}

// setFileOpen opens or closes a file and puts the focus on it. A file closed
// part way keeps its header under the bars, as Viewed does.
function setFileOpen(file, open) {
  file.setOpen(open);
  if (!open && file.getBoundingClientRect().top < stickyOffset()) scrollToFile(file);
  file.focus({ preventScroll: true });
}

// viewed ticks Viewed on the current file, or clears it.
function viewed() {
  // On the description, its own Viewed.
  const desc = keyFocus()?.closest('.pr-desc');
  if (desc) {
    desc.querySelector('[data-key="desc-viewed"]')?.click();
    return;
  }
  const file = currentFile();
  if (!file?.prepare) return;
  const fromList = Boolean(keyFocus()?.section);
  file.prepare();
  // The focus goes on the file first: ticking it may go on to the next
  // file not viewed (prefs.autonext), which takes the focus there.
  if (!fromList) file.focus({ preventScroll: true });
  file.querySelector('label.viewed input').click();
}

// unviewed goes n files on not ticked Viewed, back when n is negative, in
// the order the diff shows them, and round past either end, as vim's
// search does: it opens the file and puts its header under the bars. With
// the cursor in the Files tab it moves the cursor to the row of such a
// file, or to the head of a folded group that holds one.
function unviewed(n) {
  const side = keyFocus()?.closest('.pr-side');
  const inTree = Boolean(side) && !current.tree.hidden;
  const items = inTree ? sideItems(side) : mainItems().filter((x) => x.isViewed);
  const files = (x) => (x.section ? [x.section] : [...x.parentElement.querySelectorAll('li a')].map((a) => a.section).filter(Boolean));
  const left = inTree ? (x) => files(x).some((f) => !f.isViewed()) : (x) => !x.isViewed();
  if (!items.length) {
    say('No files here', true);
    return;
  }
  const cur = inTree ? items.indexOf(document.activeElement) : currentItem(items)[0];
  // hits are the items left; from cur, n of them on, going round.
  const hits = items.flatMap((x, i) => (left(x) ? [i] : []));
  if (!hits.length) {
    const all = current?.diffFind?.sections || items;
    say(all.every((f) => !f.isViewed || f.isViewed()) ? 'Every file is viewed' : 'Every file shown is viewed');
    return;
  }
  const before = hits.filter((i) => (n > 0 ? i <= cur : i < cur)).length;
  const k = n > 0 ? before + n - 1 : before + n;
  const item = items[hits[((k % hits.length) + hits.length) % hits.length]];
  if (inTree) {
    focusItem(item);
  } else {
    item.prepare();
    item.setOpen(true);
    jumpTo(item);
  }
  if (k < 0) say('search hit TOP, continuing at BOTTOM');
  else if (k >= hits.length) say('search hit BOTTOM, continuing at TOP');
}

// gitHub opens the current file on GitHub, at the line at the top of the
// screen, or the whole file from the file tree.
function gitHub() {
  const file = currentFile();
  const to = file?.gitHub?.(Boolean(keyFocus()?.section));
  if (!to) say('No file here', true);
  else if (to.why) say(to.why, true);
  else window.open(to.href, '_blank', 'noopener');
}

// hunkStops are where ]c and [c stop in a file: the header rows of its hunks,
// drawn, or in a chunk not drawn yet, which stands for its own; or the file
// itself while it has none, not drawn yet or drawn by an external engine.
function hunkStops(file) {
  if (file.matches('.rd-entry')) return [...file.querySelectorAll('.rd-body .hunk')];
  const chunks = [...file.querySelectorAll('.file-body > .chunk')].filter((c) => c.hunks);
  if (!chunks.length) return [file];
  return chunks.flatMap((c) => (c.childElementCount ? [...c.querySelectorAll('tr.hunk')] : [c]));
}

// hunk moves n hunks on, back when n is negative, through the open files from
// the current one, and puts the hunk under the file's header. A chunk not
// drawn yet is drawn when the move stops in it.
function hunk(n) {
  const files = mainItems().filter((f) => !f.classList.contains('collapsed'));
  if (!files.length) return;
  const dir = Math.sign(n);
  const line = stickyOffset();
  let left = Math.abs(n);
  for (let i = Math.max(currentItem(files)[0], 0); i >= 0 && i < files.length; i += dir) {
    const file = files[i];
    const head = file.querySelector('.file-head')?.offsetHeight || 0;
    const stops = hunkStops(file);
    if (dir < 0) stops.reverse();
    for (const stop of stops) {
      const at = stop.getBoundingClientRect().top - (stop === file ? 0 : head);
      if (dir > 0 ? at <= line + 1 : at >= line - 1) continue;
      if (--left > 0) continue;
      if (stop === file) {
        jumpTo(file);
        return;
      }
      let row = stop;
      if (stop.classList.contains('chunk')) {
        stop.onNear(true);
        const rows = stop.querySelectorAll('tr.hunk');
        row = rows[dir > 0 ? 0 : rows.length - 1];
      }
      pinned = null;
      window.scrollTo({ top: window.scrollY + row.getBoundingClientRect().top - line - head });
      file.focus({ preventScroll: true });
      return;
    }
  }
  say(dir > 0 ? 'No more hunks below' : 'No more hunks above');
}

// push steps n pushes on, back when n is negative: what each push changed,
// against the revision before it. From a view of several pushes it goes to
// the push on its right first. In a commit it steps through the commits of
// its revision.
function push(n) {
  const page = current;
  if (!page?.sel || page.sel.empty) return;
  const { pr, sel } = page;
  if (sel.stack) {
    say('The whole stack shows each pull request at its latest push', true);
    return;
  }
  if (sel.commit) {
    const rev = revByN(pr, sel.rev);
    const commits = sel.range ? rangeCommits(pr, sel.range) : rev?.commits || [];
    const i = commits.findIndex((c) => c.sha === sel.commit);
    const j = Math.max(0, Math.min(i + n, commits.length - 1));
    if (i < 0 || j === i) say(n > 0 ? 'This is the last commit' : 'This is the first commit');
    else location.hash = sel.range ? rangeHash(pr, sel.range, commits[j].sha) : prHash(pr, { commit: commits[j].sha, rev: rev.n });
    return;
  }
  const revs = available(pr);
  const i = revs.findIndex((r) => r.n === sel.to);
  const single = sel.from === (i > 0 ? revs[i - 1].n : 'base');
  const j = Math.max(0, Math.min(i + (single ? n : n - Math.sign(n)), revs.length - 1));
  if (single && j === i) {
    say(n > 0 ? 'This is the latest push' : 'This is the first push');
    return;
  }
  location.hash = prHash(pr, { from: j > 0 ? revs[j - 1].n : 'base', to: revs[j].n, tab: keptTab(sel, j > 0 ? revs[j - 1].n : 'base') });
}

// tab goes to the next tab, or the one before, or tab nth: Files and Commits
// on a pull request, Files and Revisions (or Stack) with the cursor in its
// left column, the repositories of the nav on a list. One that does not
// apply says why. The left column's puts the cursor on the tab's lit item.
function tab(nth, dir) {
  const side = onPR() && keyFocus()?.closest('.pr-side');
  const tabs = [...app.querySelectorAll(side ? '.side-tabs button' : onPR() ? '.bar .tabs a' : '.nav-repos a[href^="#/r/"]')];
  if (tabs.length < 2) {
    say(onPR() ? 'No tabs here' : tabs.length ? 'Only one repository is watched' : 'No repository is watched', true);
    return;
  }
  const on = Math.max(0, tabs.findIndex((t) => t.matches('.on, [aria-current], [aria-selected="true"]')));
  const to = tabs[nth ? Math.min(nth, tabs.length) - 1 : (((on + dir) % tabs.length) + tabs.length) % tabs.length];
  if (side && !to.disabled) pickSideTab(current, to.id.replace('side-tab-', ''), true);
  else if (to.hasAttribute('href')) to.click();
  else say(to.title, true);
}

// compare opens the Compare menu, or closes it. The whole stack and a commit
// compare otherwise, and say how.
function compare() {
  const page = current;
  if (!page?.sel) return;
  if (page.sel.stack) {
    say('The whole stack compares since your review or against the base: All changes, Since my review', true);
    return;
  }
  if (page.sel.commit) {
    say('Go up to the revisions (-) to compare them', true);
    return;
  }
  const box = page.bar.querySelector('details.compare');
  if (box?.open) box.close();
  else box?.show();
}

// stackView switches between this pull request and the whole stack.
function stackView() {
  const other = current?.stackStrip?.querySelector('.seg a:not(.on)');
  if (other) other.click();
  else say('This pull request is not stacked', true);
}

// pageTo follows the pager to the next page or the one before.
function pageTo(rel) {
  const a = app.querySelector(`.inbox a[rel="${rel}"]`);
  if (a) a.click();
  else say(rel === 'next' ? 'This is the last page' : 'This is the first page', true);
}

// up goes up a level, as vim-vinegar's - goes up a directory: from a commit
// to its revisions, from a pull request to the list.
function up() {
  if (!current?.pr) return;
  const back = (current.sel?.commit && current.bar.querySelector('[data-key="revisions"]')) || null;
  location.hash = back ? back.getAttribute('href') : current.listHash;
}

// search filters the list, in its box, or the file tree, in its box, with
// the cursor in the tree. On a pull request it searches the command line's
// pattern (searchDiff): the text of the diff's lines, or a commit of the
// Commits tab by its subject.
function search() {
  if (current?.roomOpen) {
    current.room.classList.remove('reading');
    current.threadPanel.querySelector('.tf-search')?.focus();
    return;
  }
  const box = !onPR() ? app.querySelector('.list-search') : keyFocus()?.closest('.tree')?.querySelector('.tree-filter');
  if (box || !onPR()) {
    box?.focus();
    box?.select();
    return;
  }
  searchDiff();
}

const PATH_PREFIX = 'path:';

// textShown tells whether the page shows a diff whose text / searches.
const textShown = (page) => Boolean(page?.diffFind?.box.isConnected) && !page.roomOpen;

// searchDiff asks for a pattern in the command line. On a diff it is a text
// its lines hold, as vim's / is, which Enter finds and goes to, the next hit
// at each Enter and the one before at Shift-Enter, the line staying open
// until Escape. After path: it finds a file by its path instead, as the
// pattern is typed, and so does it a commit by its subject in the Commits
// tab: in lower case it matches either case. Escape goes back.
function searchDiff() {
  const items = mainItems();
  if (!items.length) return;
  const text = textShown(current);
  const pathOf = (q) => (!text ? q : q.startsWith(PATH_PREFIX) ? q.slice(PATH_PREFIX.length) : null);
  const start = Math.max(currentItem(items)[0], 0);
  const from = window.scrollY;
  let found = null;
  let jumped = false;
  ask('/', {
    placeholder: text ? `a text of the diff, or ${PATH_PREFIX} and a file's path` : undefined,
    keep: (q) => Boolean(q) && pathOf(q) === null,
    input: (q) => {
      const p = pathOf(q);
      found = p ? find(items, p, start, 1, false) : null;
      if (found) scrollToFile(items[found.i]);
      else if (!jumped) window.scrollTo({ top: from });
      cmdline.classList.toggle('error', Boolean(p) && !found);
    },
    done: (q, back) => {
      const p = pathOf(q);
      if (p === null) {
        jumped = true;
        if (textSearch && textSearch.q === q && fresh(textSearch)) stepText(back ? -1 : 1);
        else runText(current, q, back ? -1 : 1);
        return;
      }
      if (!p) {
        again(1);
        return;
      }
      lastSearch = { q: p, text: false };
      if (!found) {
        window.scrollTo({ top: from });
        say(`Pattern not found: ${q}`, true);
        return;
      }
      jumpTo(items[found.i]);
      if (found.wrapped) say('search hit BOTTOM, continuing at TOP');
    },
    cancel: () => {
      if (!jumped) window.scrollTo({ top: from });
      else if (textSearch?.hits.length) sayHit();
    },
  });
}

// fresh tells whether the hits of a search are still those of the diff
// shown: the same diff, drawn the same way, through the same file filters,
// the box's text and the saved filters on (fileFilterKey).
const fresh = (s) => s.box === current?.diffFind?.box && s.filter === fileFilterKey(current);

// runText searches the text of the diff for q, and goes to the first hit at
// the file on screen or after it, the last one before it when dir is -1.
async function runText(page, q, dir) {
  lastSearch = { q, text: true };
  const seq = ++textSeq;
  say(`Searching for ${q}…`);
  let res;
  try {
    res = await searchText(page, q);
  } catch (err) {
    if (seq === textSeq) say(`Could not search: ${err.message}`, true);
    return;
  }
  if (seq !== textSeq || current !== page || !textShown(page)) return;
  textSearch = { q, ...res, at: -1, box: page.diffFind.box, filter: fileFilterKey(page) };
  if (!res.hits.length) {
    say(`Pattern not found: ${q}`, true);
    return;
  }
  const items = mainItems();
  const at = new Map(items.map((x, i) => [x, i]));
  const cur = Math.max(currentItem(items)[0], 0);
  const k = dir > 0 ? res.hits.findIndex((h) => at.get(h.section) >= cur) : res.hits.findLastIndex((h) => at.get(h.section) < cur);
  textSearch.at = k >= 0 ? k : dir > 0 ? 0 : res.hits.length - 1;
  showHit(res.hits[textSearch.at]);
  sayHit();
}

// stepText goes n hits on from the one shown, back when n is negative, going
// around the end; a search of hits no longer fresh runs again.
function stepText(n) {
  const s = textSearch;
  if (!s || !fresh(s)) {
    runText(current, lastSearch.q, Math.sign(n));
    return;
  }
  if (!s.hits.length) {
    say(`Pattern not found: ${s.q}`, true);
    return;
  }
  const len = s.hits.length;
  const to = s.at + n;
  s.at = ((to % len) + len) % len;
  showHit(s.hits[s.at]);
  sayHit(to >= len ? 'search hit BOTTOM, continuing at TOP' : to < 0 ? 'search hit TOP, continuing at BOTTOM' : '');
}

// sayHit tells which hit is shown, of how many: 3 of 17.
function sayHit(note = '') {
  const s = textSearch;
  const of = s.capped ? `${num(s.hits.length)}+, the search stops there` : num(s.hits.length);
  say(`/${s.q}  ${num(s.at + 1)} of ${of}${note ? ` · ${note}` : ''}`);
}

// find looks for q in the names of items, from item from on in steps of dir,
// past from itself with skip, going around the end. It tells where, and
// whether it went around.
function find(items, q, from, dir, skip) {
  const smart = q !== q.toLowerCase();
  const len = items.length;
  for (let k = skip ? 1 : 0; k <= len; k++) {
    const at = from + dir * k;
    const i = ((at % len) + len) % len;
    const name = items[i].path ?? items[i].querySelector('.rd-subject')?.textContent ?? '';
    if ((smart ? name : name.toLowerCase()).includes(q)) return { i, wrapped: at >= len || at < 0 };
  }
  return null;
}

// again finds the next match of the last search, n on, back when n is
// negative, as n and N do.
function again(n) {
  if (!onPR()) return;
  if (!lastSearch.q) {
    say('No previous search', true);
    return;
  }
  if (lastSearch.text && textShown(current)) {
    stepText(n);
    return;
  }
  const items = mainItems();
  if (!items.length) return;
  const [cur] = currentItem(items);
  let i = cur < 0 && n > 0 ? -1 : Math.max(cur, 0);
  let wrapped = false;
  for (let k = 0; k < Math.abs(n); k++) {
    const found = find(items, lastSearch.q, i, Math.sign(n), true);
    if (!found) {
      say(`Pattern not found: ${lastSearch.q}`, true);
      return;
    }
    i = found.i;
    wrapped ||= found.wrapped;
  }
  jumpTo(items[i]);
  if (wrapped) say(n > 0 ? 'search hit BOTTOM, continuing at TOP' : 'search hit TOP, continuing at BOTTOM');
  else say(`/${lastSearch.q}`);
}

// write marks what the page shows reviewed, as its button does: the revision
// on the right, or the stack shown. It tells whether the mark is on.
async function write(page) {
  const { pr, sel } = page;
  if (sel.stack) {
    const { range, to } = sel.stack;
    if (!to || sel.empty) {
      say('The stack is not loaded yet', true);
      return false;
    }
    const marked = () => range.every((m, i) => m.tracked.reviewed === to[i].rev.sha);
    if (!marked()) await markStackReviewed(page, range, to);
    say(marked() ? `${stackSpan(range)} marked reviewed` : 'Could not mark the stack reviewed', !marked());
    return marked();
  }
  if (sel.commit && !sel.range || sel.empty) {
    say('Compare revisions to mark one reviewed', true);
    return false;
  }
  const to = revByN(pr, sel.range ? sel.range.to : sel.to);
  if (pr.reviewed !== to.sha) await markReviewed(page, to.sha);
  const ok = page.pr.reviewed === to.sha;
  say(ok ? `r${to.n} marked reviewed` : `Could not mark r${to.n} reviewed`, !ok);
  return ok;
}

// OPTIONS are what :set changes: on and off ones, and ones that take a value
// from a list. iwhite is vim's own name for hiding whitespace. comments is
// on while the comment changes show: :set nocomments hides them.
const OPTIONS = {
  split: { get: () => prefs.split, set: (on) => setSplit(current, on) },
  ws: { get: () => prefs.ws, set: (on) => setWs(current, on) },
  comments: { get: () => !prefs.hideComments, set: (on) => setHideComments(current, !on) },
  threads: { list: THREAD_MODES, get: () => prefs.threads, set: (v) => setThreads(current, v) },
  bots: { get: () => prefs.bots, set: (on) => setBots(current, on) },
  groupowners: { get: () => !prefs.ownersInPlace, set: (on) => setOwnersInPlace(current, !on) },
  groupgen: { get: () => !prefs.genInPlace, set: (on) => setGenInPlace(current, !on) },
  mine: { get: () => prefs.mine, set: (on) => setMine(current, on) },
  autonext: { get: () => prefs.autonext, set: (on) => setAutonext(current, on) },
  engine: {
    list: ENGINES,
    get: () => prefs.engine,
    set: (v) => (engines[v] ? setEngine(current, v) : say(`${ENGINE_COMMANDS[v]} is not installed`, true)),
  },
  algo: { list: ALGORITHMS, get: () => prefs.algo, set: (v) => setAlgo(current, v) },
  theme: { list: THEMES, get: () => prefs.theme, set: (v) => setTheme(v, prefs.diffTheme) },
  difftheme: { list: DIFF_THEMES, get: () => prefs.diffTheme, set: (v) => setTheme(prefs.theme, v) },
};
const OPTION_NAMES = { iwhite: 'ws' };

// setOptions runs :set: name turns an option on, noname off, name! the other
// way, name=value sets one that takes a value, and name? or a bare one that
// takes a value tells it.
function setOptions(arg) {
  const show = (name) => (OPTIONS[name].list ? `${name}=${OPTIONS[name].get()}` : `${OPTIONS[name].get() ? '' : 'no'}${name}`);
  if (!arg) {
    say(Object.keys(OPTIONS).map(show).join('  '));
    return;
  }
  for (const word of arg.split(/\s+/)) {
    const [, no, key, op, value] = /^(no)?([a-z]+)(!|\?|=(.*))?$/.exec(word) || [];
    const name = OPTION_NAMES[key] || key;
    const o = OPTIONS[name];
    if (!o || (no && o.list)) {
      say(`Unknown option: ${word}`, true);
      return;
    }
    if (op === '?' || (o.list && !op)) {
      say(show(name));
    } else if (o.list) {
      if (!o.list.some(([v]) => v === value)) {
        say(`Invalid argument: ${word}; one of ${o.list.map(([v]) => v).join(', ')}`, true);
        return;
      }
      o.set(value);
    } else if (op && op !== '!') {
      say(`Invalid argument: ${word}`, true);
      return;
    } else {
      o.set(op === '!' ? !o.get() : !no);
    }
  }
}

// help shows the keys and the commands in a dialog, which Escape, q or ?
// closes, as a click outside it does.

const HINTS = {
  home: [[':e', 'open a repository or pull request'], ['?', 'all keys']],
  list: [['j k', 'move'], ['Enter', 'open'], ['za', 'fold section'], ['/', 'filter'], [']] [[', 'pages'], ['h', 'views'], ['?', 'all keys']],
  pr: [['J K', 'pushes'], ['c', 'compare'], [']c [c', 'hunks'], ['v', 'viewed'], ['h', 'left column'], [':w', 'mark reviewed'], ['?', 'all keys']],
  commits: [['j k', 'commits'], ['Enter', 'open'], ['J K', 'pushes'], ['c', 'compare'], [']c [c', 'hunks'], ['h', 'revisions'], [':w', 'mark reviewed'],
    ['?', 'all keys']],
  commit: [['J K', 'commits'], ['-', 'revisions'], [']c [c', 'hunks'], ['v', 'viewed'], ['?', 'all keys']],
  stack: [['gs', 'this pull request'], [']c [c', 'hunks'], ['v', 'viewed'], [':w', 'mark stack reviewed'], ['?', 'all keys']],
  compose: [['C-Enter', 'save draft'], ['Esc', 'back to the diff, text kept']],
  why: [['Esc', 'back to the diff']],
};

function hintMode() {
  if (composer?.open && composer.contains(document.activeElement)) return composer.target?.text ? 'compose' : 'why';
  if (onPR()) {
    const sel = current?.sel;
    if (current?.roomOpen) return 'room';
    return !sel ? 'home' : sel.stack ? 'stack' : sel.range ? 'bycommit' : sel.commit ? 'commit' : sel.tab === 'commits' ? 'commits' : 'pr';
  }
  return location.hash.startsWith('#/r/') ? 'list' : 'home';
}

// showHints puts the keys of the page in the command line, which shows them

// ---------- mounting ----------

// mountPR gives the page its container; it returns what unmounts it. A
// change of theme that changes what an external engine draws draws the
// diff again, as :set theme did.
export function mountPR(container) {
  app = container;
  readSizes();
  const unlist = addPaletteItems(() => paletteItemsOf(current));
  let before = current?.sel && JSON.stringify(engineOptions(current));
  const unwatch = prefStore.subscribe(() => {
    if (!current?.sel) return;
    const now = JSON.stringify(engineOptions(current));
    if (before && now !== before) load(current, true);
    before = now;
    updateView(current);
  });
  return () => {
    unwatch();
    unlist();
    closeComposer();
    reviewBox?.close();
    if (current?.pr) backTo = prHash(current.pr);
    current?.titleWatch?.disconnect();
    current = null;
    app = document.createElement('div');
  };
}

// backTo is the address of the pull request last shown, for the list to put
// its focus on.
export let backTo = null;

// show opens a pull request, or shows what the address picks of the one
// open. Keys typed half way and an open menu go with what was shown, as the
// old router had them.
export function show(owner, repo, number) {
  for (const picker of document.querySelectorAll('details.picker[open]')) picker.open = false;
  say('');
  // Open in editor reads the clone as it draws, so it is asked for first.
  loadClone(owner, repo).catch(() => {});
  return openPR(owner, repo, number);
}

// The focus on a file lights its row in the tree; resting on a link of the
// pull request, as the pointer does, starts computing the view it leads to.
let focusTimer = 0;
document.addEventListener('focusin', (e) => {
  if (!current) return;
  if (e.target.matches?.('section.file')) markFile();
  clearTimeout(focusTimer);
  const a = e.target.closest?.('a[href^="#/pr/"]');
  if (a) focusTimer = setTimeout(() => document.activeElement === a && prefetch(a), 300);
});

// keyActions are the vim keys' actions on a pull request (features/keys).
// codeOnly keeps a key that acts on the diff from acting on it unseen, while
// Conversations shows.
const codeOnly = (run) => (...args) => {
  if (current?.roomOpen) say('That works on the code: gc goes back to it', true);
  else run(...args);
};

// openLine opens line of path, a file of the diff, in the editor, in the
// local clone, or says how to set one.
function openLine(pr, path, line) {
  const link = editorLink(pr.owner, pr.repo, path, line);
  if (link.why) {
    say(link.why, true);
    return;
  }
  say(`Opening ${path}:${line}: ${EDITOR_NOTE}`);
  launch(link.href);
}

// openInEditor (go) opens the file the keys act on at the first line of
// its right side under the bars: its last line drawn when only its foot is
// left there, its first line when it draws none.
function openInEditor() {
  const file = currentFile();
  if (!current?.pr || !file?.newPath) {
    say('No file to open: go opens the file of the diff in view', true);
    return;
  }
  const top = stickyOffset();
  const lines = [...file.querySelectorAll('td.ln[data-n]')];
  const at = lines.find((td) => td.getBoundingClientRect().bottom > top) || lines.at(-1);
  openLine(current.pr, file.newPath, Number(at?.dataset.n) || 1);
}

// paletteItemsOf are what the command palette offers on a pull request
// besides the keys: the actions of its ⋯ menus, which have none, and its
// saved file filters (fileFilterItems), its files, the ones not viewed
// first, then the Compare menu's presets and its revisions, the latest
// first, each as what its push changed.
function paletteItemsOf(page) {
  if (!page?.pr) return [];
  const { pr, sel } = page;
  const revs = available(pr);
  const latest = revs.at(-1);
  const action = (id, label, run, more) => ({ id: `pr ${id}`, group: 'Actions', label, run: () => current === page && run(), ...more });
  const actions = [
    action('sync', 'Sync with GitHub', () => syncNow(page, true), { key: ':e!', title: 'Fetch it again from GitHub and rebuild every revision' }),
    latest && action('checkout', `Copy checkout command of r${latest.n}`, () => copyCheckout(pr.owner, pr.repo, pr.number, latest.sha, `r${latest.n}`),
      { title: `Copies a git command that checks out r${latest.n}, ${short(latest.sha)}, in your clone, from dejadiff's mirror` }),
    !sel?.stack && action('ai-review', 'Review with AI…', () => openAI(page), { title: 'Review the diff shown with Open Code Review', keywords: ['ocr', 'open code review', 'llm'] }),
    action('clone', 'Local clone…', () => cloneDialog.set({ owner: pr.owner, repo: pr.repo }),
      { title: `The folder of your own clone of ${pr.owner}/${pr.repo}, for Open in editor`, keywords: ['editor'] }),
    ...snoozeChoices(page).choices.map((c) => action(c.key, c.key === 'unsnooze' ? c.text : `Snooze ${c.text.charAt(0).toLowerCase()}${c.text.slice(1)}`, c.run,
      { title: c.title })),
    ...(page.reviewers?.list || []).filter((r) => reRequestable(page, r)).map((r) => action(`rerequest ${r.login}`, `Ask ${r.login} for a review again`,
      () => reRequest(page, r.login), { title: 'GitHub notifies them and waits for them', keywords: ['re-request'] })),
    ...landings(page).map((l) => action(l.key, l.text, l.run, { title: l.title, keywords: ['land'] })),
    // The saved file filters, each turned on or off, and all turned off.
    ...fileFilterItems(page),
  ].filter(Boolean);
  const files = page.content ? [...page.content.querySelectorAll('section.file:not([hidden])')] : [];
  const fileItems = files.map((f, i) => {
    const seen = Boolean(f.isViewed?.());
    return { id: `file ${i} ${f.path}`, group: 'Files', label: f.path, fuzzy: true, later: seen, hint: seen ? 'viewed' : undefined, run: () => current === page && revealFile(page, f) };
  });
  const compares = presets(page).filter((p) => !p.disabled).map((p) => ({
    id: `compare ${p.key}`,
    group: 'Revisions',
    label: p.name,
    hint: `${revName(p.from)} → ${revName(p.to)}`,
    href: prHash(pr, { from: p.from, to: p.to, tab: sel ? keptTab(sel, p.from) : null }),
  }));
  const pushes = revs.map((r, i) => ({
    id: `rev r${r.n}`,
    group: 'Revisions',
    label: `r${r.n} · ${[KIND_LABEL[r.kind] || r.kind, r.rebased && 'rebased'].filter(Boolean).join(', ')}`,
    hint: `${day(r.at)} ${clock(r.at)}`.trim(),
    title: i ? `What changed from r${revs[i - 1].n} to r${r.n}` : `The pull request at r${r.n}`,
    href: prHash(pr, { from: i ? revs[i - 1].n : 'base', to: r.n }),
  })).reverse();
  return [...actions, ...fileItems, ...compares, ...pushes];
}

// revealFile opens a file of the diff and goes there with the focus, from
// Conversations too. A file an external engine draws only goes there.
function revealFile(page, file) {
  if (!file.isConnected) return;
  setRoom(page, false);
  if (file.reveal) file.reveal(() => {});
  else jumpTo(file);
}

// ---------- the AI review ----------
//
// Open Code Review, the ocr command, reviews the diff shown when asked in
// its dialog, which says first where the code goes (aireview.go). It takes
// minutes, on the server: the page asks how it goes while it is open. Each
// finding shows under its line and in the dialog, for you to add to your
// review, as a draft, or dismiss: none reaches GitHub otherwise.

const aiFindings = (page) => page.ai?.findings || [];
const aiPath = (page) => `${prPath(page.pr)}/ai-review`;
let aiBox = null;

// takeAI shows the AI review the server answered with, and asks again in a
// while as long as it runs.
function takeAI(page, ai) {
  const was = JSON.stringify(aiFindings(page));
  page.ai = ai;
  clearTimeout(page.aiTimer);
  if (current !== page) return;
  if (ai.status === 'running') page.aiTimer = setTimeout(() => current === page && loadAI(page), 1500);
  showAICount(page);
  if (JSON.stringify(aiFindings(page)) !== was) drawReview(page);
  if (aiBox?.page === page && aiBox.open) aiBox.draw();
}

// loadAI asks for the AI review of the pull request. One that runs is asked
// for again after a failure too, as a restart of dejadiff ends it.
async function loadAI(page) {
  let ai;
  try {
    ai = await api(aiPath(page));
  } catch (err) {
    ai = { ...page.ai, status: page.ai?.status === 'running' ? 'failed' : page.ai?.status, error: err.message };
  }
  takeAI(page, ai);
}

// aiButton opens the dialog of the AI review, and counts its findings.
function aiButton(page) {
  page.aiButton = el('button', {
    class: 'btn ai',
    type: 'button',
    'data-key': 'ai-review',
    title: 'Review this diff with AI, by Open Code Review',
    onclick: () => openAI(page),
  });
  showAICount(page);
  return page.aiButton;
}

// SPARK_ICON is the AI review's mark: a big spark and a small one.
const SPARK_ICON = glyph('<path d="M6.5 2 8 6.5 12.5 8 8 9.5 6.5 14 5 9.5.5 8 5 6.5ZM13 .5l.7 1.8 1.8.7-1.8.7L13 5.5l-.7-1.8-1.8-.7 1.8-.7Z"/>');

function showAICount(page) {
  if (!page.aiButton) return;
  const n = aiFindings(page).length;
  const running = page.ai?.status === 'running';
  page.aiButton.replaceChildren(el('span', { class: 'spark', 'aria-hidden': 'true', html: SPARK_ICON }), ...countSummary(running ? 'AI review…' : 'AI review', n));
  page.aiButton.setAttribute('aria-label', running ? 'AI review, running' : n ? `AI review, ${plural(n, 'finding')}` : 'AI review');
}

// aiFindingBox shows a finding, under its line or in the dialog, where run
// acts on its buttons: the diff draws it as HTML without handlers.
function aiFindingBox(page, f, run) {
  const act = (name, label, title) => el('button', { class: 'btn small ctl', type: 'button', 'data-act': name, 'data-key': `ai-${name}:${f.id}`, title, onclick: run && (() => run(name)) }, label);
  const start = f.startLine || f.line;
  const original = f.line && f.blob && hasSuggestion(f.body) ? aiLines(page, f, start) : null;
  return el('div', { class: 'comment-draft ai-finding', 'data-ai': f.id },
    el('div', { class: 'draft-head' }, el('span', { class: 'tag' }, 'AI'), el('span', {}, f.line ? upFirst(linesWhere(f.startLine, f.line)) : 'The file'), el('span', { class: 'spacer' }),
      run && f.line && act('goto', 'Show', 'Go to its line in the diff'),
      act('add', 'Add to review', 'Make it a draft of your review, to edit and post with it'),
      act('dismiss', 'Dismiss', 'Take it off')),
    el('div', { class: 'draft-body' }, withCode(f.body, original)));
}

// aiLines are the lines a finding's suggestion replaces, null until read:
// the findings draw again once they are.
function aiLines(page, f, start) {
  const lines = (page.aiLines ||= new Map());
  if (!lines.has(f.id)) {
    lines.set(f.id, null);
    const q = new URLSearchParams({ rev: page.ai.to, path: f.path, start: String(start), count: String(f.line - start + 1) });
    api(`${prPath(page.pr)}/lines?${q}`).then((got) => {
      lines.set(f.id, got.lines.map((l) => l.replace(/\r$/, '')));
      f.read = true; // the diff draws a note again only when it changed
      if (current === page) drawReview(page);
      if (aiBox?.page === page && aiBox.open) aiBox.draw();
    }, () => {});
  }
  return lines.get(f.id);
}

// aiAct runs a button of a finding: Add to review makes it a draft on its
// lines, or on its file when GitHub takes no comment on them.
async function aiAct(page, id, act) {
  const f = aiFindings(page).find((x) => x.id === id);
  if (!f || page.aiBusy) return;
  if (act === 'goto') {
    aiBox?.close();
    if (page.roomOpen) setRoom(page, false);
    const section = [...page.content.querySelectorAll('section.file')].find((s) => s.newPath === f.path);
    if (section?.reveal) section.reveal((body) => body.revealDraft?.(f) || say(`Line ${f.line} of ${f.path} is not in the diff shown`, true));
    else say(`${f.path} is not in the diff shown`, true);
    return;
  }
  page.aiBusy = true;
  const draft = (body) => api(`${prPath(page.pr)}/drafts`, { method: 'POST', body });
  try {
    if (act === 'add') {
      let review;
      try {
        review = await draft(f.line ? { path: f.path, startLine: f.startLine, line: f.line, side: 'RIGHT', blob: f.blob, body: f.body } : { path: f.path, body: f.body });
      } catch (err) {
        if (!f.line || !/not in (one hunk of )?the pull request's diff/.test(err.message)) throw err;
        // A suggestion replaces the lines commented on: on a file, it is code to read.
        review = await draft({ path: f.path, body: `${upFirst(linesWhere(f.startLine, f.line))}: ${f.body.replace(/^(`{3,})suggestion$/m, '$1')}` });
        say('GitHub takes no comment on those lines: added on the file');
      }
      takeReview(page, review);
    }
    takeAI(page, await api(`${aiPath(page)}/findings/${encodeURIComponent(id)}`, { method: 'DELETE' }));
    showReview(page);
  } catch (err) {
    alert(`Could not ${act === 'add' ? 'add the finding to your review' : 'dismiss the finding'}: ${err.message}`);
  } finally {
    page.aiBusy = false;
  }
}

// openAI opens the dialog of the AI review: what it sends where and Start,
// how it goes and Cancel, or its findings.
function openAI(page) {
  if (!aiBox) {
    aiBox = el('dialog', { class: 'review-box ai-box pr-pop', 'aria-label': 'AI review', onclick: (e) => e.target === aiBox && aiBox.close() });
    document.body.append(aiBox);
  }
  let failed = '';
  const call = async (method, body) => {
    failed = '';
    try {
      takeAI(page, await api(aiPath(page), { method, body }));
    } catch (err) {
      failed = err.message;
      if (aiBox.page === page) aiBox.draw();
    }
  };
  const link = el('a', { href: 'https://open-codereview.ai/', target: '_blank', rel: 'noreferrer' }, 'Open Code Review');
  const button = (key, label, onclick, primary) => el('button', { class: `btn ${primary ? 'primary' : 'ctl'}`, type: 'button', 'data-key': `ai:${key}`, onclick }, label);
  const list = () => {
    const byFile = new Map();
    for (const f of aiFindings(page)) byFile.set(f.path, [...(byFile.get(f.path) || []), f]);
    return el('div', { class: 'review-drafts' }, [...byFile].sort(([a], [b]) => a.localeCompare(b)).map(([path, found]) => el('section', { class: 'review-file' },
      el('h4', {}, el('code', {}, path)),
      found.sort((a, b) => (a.line || 0) - (b.line || 0)).map((f) => aiFindingBox(page, f, (act) => aiAct(page, f.id, act))))));
  };
  const parts = () => {
    const ai = page.ai || {};
    const start = (label) => {
      const b = button('start', label, () => call('POST', page.aiDiff), true);
      b.disabled = !page.aiDiff;
      return b;
    };
    const error = failed || ai.error;
    const wrong = error && el('p', { class: 'error small ai-error', role: 'alert' }, error);
    if (ai.status === 'running') {
      return [el('p', { role: 'status' }, 'Reviewing: it takes a few minutes, and goes on if you close this.'),
        ai.progress && el('p', { class: 'muted small ai-progress' }, ai.progress), wrong,
        [button('cancel', 'Cancel review', () => call('DELETE')), button('close', 'Close', () => aiBox.close())]];
    }
    const sends = el('p', { class: 'muted small' }, link, ' sends the diff shown, and the files of the repository its model asks to read, to the model provider you set in it. '
      + 'Nothing is posted to GitHub: the findings show here and under their lines, to add to your review or dismiss.');
    const nowhere = !page.aiDiff && el('p', { class: 'small' }, 'Open a diff of files, as the Changes tab of one pull request, to review it.');
    if (!ai.installed) {
      return [sends, el('p', {}, 'It is not installed where dejadiff runs. Install it and set its model provider, then come back:'),
        el('pre', { class: 'ai-install' }, 'npm install -g @alibaba-group/open-code-review\nocr config provider'), wrong,
        [button('retry', 'Check again', () => call('GET')), button('close', 'Close', () => aiBox.close())]];
    }
    if (!ai.status || ai.status === 'failed') {
      return [sends, nowhere, wrong, [button('close', 'Close', () => aiBox.close()), start(ai.status ? 'Try again' : 'Start review')]];
    }
    const n = aiFindings(page).length;
    const rev = (page.pr.revisions || []).find((r) => r.sha === ai.to);
    const facts = [`Reviewed ${rev ? `r${rev.n}` : short(ai.to)}`, [ai.provider, ai.model].filter(Boolean).join(' '), ai.files && plural(ai.files, 'file'),
      ai.tokens && plural(ai.tokens, 'token'), ai.elapsed].filter(Boolean).join(' · ');
    return [el('p', { class: 'muted small' }, facts), wrong,
      n ? list() : el('p', {}, ai.message || 'No findings left.'), nowhere,
      [button('clear', 'Clear', () => call('DELETE')), start('Review again'), button('close', 'Close', () => aiBox.close())]];
  };
  aiBox.page = page;
  aiBox.draw = () => {
    const scroll = aiBox.firstElementChild?.scrollTop || 0;
    const all = parts();
    keepFocus(aiBox, () => aiBox.replaceChildren(el('div', { class: 'review-body' }, el('h2', {}, 'AI review'), all.slice(0, -1),
      el('div', { class: 'review-actions' }, el('span', { class: 'spacer' }), all.at(-1)))));
    aiBox.firstElementChild.scrollTop = scroll;
  };
  aiBox.draw();
  if (!aiBox.open) aiBox.showModal();
  loadAI(page);
}

export const keyActions = {
  step, goTo, half, toSide, toMain, search,
  openInEditor: codeOnly(openInEditor),
  ...Object.fromEntries(Object.entries({ fold, foldAll, tab, again, hunk, viewed, unviewed, gitHub, push, stackView, compare }).map(([k, run]) => [k, codeOnly(run)])),
  up,
  commitViewed: codeOnly(toggleCommitViewed),
  // gm toggles Mine, or says why it can't.
  mine: codeOnly(() => {
    if (!current?.mine) say('Mine works on a diff of files', true);
    else if (current.mine.why) say(current.mine.why, true);
    else setMine(current, !prefs.mine);
  }),
  talk: () => current?.room && setRoom(current, !current.roomOpen),
  // :filter name, name turns those saved file filters on, :filter alone
  // turns every one off.
  filter: codeOnly((name) => filterCommand(current, name)),
  // Ctrl-F searches the text of a diff shown, and leaves the rest to the
  // browser's find, as a second Ctrl-F in the search does.
  findText: () => {
    if (!textShown(current)) return false;
    searchDiff();
    return true;
  },
  enter: (item) => {
    if (!item.matches?.('section.file, .rd-entry')) return false;
    enter(item);
    return true;
  },
  write: async () => {
    if (current?.sel) await write(current);
  },
  quit: () => up(),
  wq: async () => {
    const page = current?.sel ? current : null;
    if (page && (await write(page)) && current === page) up();
  },
  edit: (arg, bang) => {
    if (arg) {
      const hash = targetHash(arg);
      if (hash) location.hash = hash;
      else say(`Not a pull request or a repository: ${arg}`, true);
    } else if (current?.sel) {
      syncNow(current, Boolean(bang));
    }
  },
  item: (n) => goTo(n),
  // set changes an option of :set the page owns, drawing the diff again;
  // the theme and the diff theme the keys module sets itself.
  set: (name, value) => {
    const key = OPTION_NAMES[name] || name;
    const o = OPTIONS[key];
    if (!o || key === 'theme' || key === 'difftheme') return false;
    o.set(value);
    return true;
  },
  hintMode: () => hintMode(),
};

// A picture that does not load gives way to its letter. The diff draws the
// threads under its lines as HTML, which keeps no handler: one listener
// hears them all.
document.addEventListener('error', (e) => {
  if (e.target instanceof HTMLImageElement && e.target.matches('img.avatar')) e.target.replaceWith(avatarLetter(e.target.dataset.login));
}, true);


// What the diff (features/diff/diff.js) takes of the page.
const setViewedQueue = (p) => {
  viewedQueue = p;
};
export {
  aiAct,
  again,
  api,
  openLine,
  commentLine,
  compare,
  current,
  diffParams,
  draftAct,
  draftItem,
  draftsOf,
  drawReview,
  effortChip,
  el,
  engineOptions,
  esc,
  escaped,
  fetchView,
  find,
  fixedPanel,
  focusItem,
  fold,
  groupNote,
  groupTitle,
  hiddenText,
  hunk,
  jumpTo,
  keepFocus,
  lineNotes,
  threadSpot,
  threadPath,
  threadHere,
  lines,
  load,
  markFile,
  menu,
  noteHTML,
  num,
  openComposer,
  ownerGroups,
  ownerMark,
  ownerName,
  ownership,
  pinKeeper,
  pinned,
  plural,
  prHash,
  prPath,
  prefs,
  push,
  roveStop,
  safeHTML,
  say,
  screenBottom,
  scrollToFile,
  scrollToLine,
  search,
  showPicked,
  shown,
  sideLit,
  step,
  stickyOffset,
  threadAct,
  threadBox,
  threadHidden,
  threadKept,
  threadShown,
  threadsOf,
  unviewed,
  up,
  updateView,
  view,
  viewed,
  viewedQueue,
  when,
  setViewedQueue,
};
