'use strict';

const app = document.getElementById('app');
const crumb = document.getElementById('crumb');

// ---------- helpers ----------

const local = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      if (value === false || value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage unavailable: preferences just don't stick
    }
  },
};

// narrowNav matches the windows where the nav stands above the list, not
// beside it: there it starts folded, and keeps its fold apart. The left
// column of a pull request stands above the diff there too, folded.
const narrowNav = matchMedia('(max-width: 900px)');
const navKey = () => (narrowNav.matches ? 'dejadiff:saved-hidden-narrow' : 'dejadiff:saved-hidden');

const prefs = {
  notify: local.get('dejadiff:notify', false),
  split: local.get('dejadiff:split', false),
  ws: local.get('dejadiff:ws', false),
  algo: local.get('dejadiff:algo', 'myers'),
  engine: local.get('dejadiff:engine', 'builtin'),
  theme: local.get('dejadiff:theme', 'system'),
  diffTheme: local.get('dejadiff:diff-theme', 'auto'),
  style: local.get('dejadiff:style', 'classic'),
  genInPlace: local.get('dejadiff:generated-in-place', false),
  ownersInPlace: local.get('dejadiff:owners-in-place', false),
  savedHidden: local.get(navKey(), narrowNav.matches),
  // The list: one list by the sort rather than sections by status, the
  // sections folded, and the closed pull requests shown.
  flat: local.get('dejadiff:flat', false),
  folded: local.get('dejadiff:folded', ['seen', 'mine', 'draft']),
  closedOpen: local.get('dejadiff:closed-open', false),
  // The tab the left column of a pull request shows: its files or its revisions.
  sideTab: local.get('dejadiff:side-tab', 'files'),
  // The review threads the files show: the open ones, all or none, and
  // those only apps wrote, as Copilot's reviewer, or not, kept as what was
  // turned off, as local drops a false.
  threads: local.get('dejadiff:threads', 'open'),
  bots: !local.get('dejadiff:bots-hidden', false),
  // A pull request's page: its activity column hidden, kept as what was
  // turned off, as local drops a false.
  activityHidden: local.get('dejadiff:activity-hidden', false),
};

// A window that crosses the width takes the nav's fold of its side.
narrowNav.addEventListener('change', () => {
  prefs.savedHidden = local.get(navKey(), narrowNav.matches);
  document.querySelector('aside.saved-filters')?.show?.();
});

// THREAD_MODES are which review threads the files show (prefs.threads).
const THREAD_MODES = [['open', 'Open'], ['all', 'All'], ['none', 'None']];

// ENGINES are the diff engines; the external ones render each file on the
// server. engines says which ones are installed.
const ENGINES = [['builtin', 'Built-in'], ['difftastic', 'difftastic'], ['delta', 'delta']];
const ENGINE_COMMANDS = { difftastic: 'difft', delta: 'delta' };
let engines = { builtin: true };

// ALGORITHMS are how git pairs the lines of a file (prefs.algo), for the
// built-in view and delta; difftastic pairs them itself.
const ALGORITHMS = [['myers', 'Myers'], ['histogram', 'Histogram']];

// diffParams are the options of a diff the server makes, as a query: the
// file list's counts and moves change with them, not only the patches.
function diffParams() {
  const params = new URLSearchParams();
  if (prefs.ws) params.set('ws', '1');
  if (prefs.algo !== 'myers') params.set('algo', prefs.algo);
  return params;
}

// THEMES are the looks of the page and DIFF_THEMES those of the diff, where
// "auto" takes the page's; style.css has their colours and index.html puts
// them on. On a dark one the external engines colour for a dark background.
const THEMES = [['system', 'System'], ['light', 'Light'], ['light-hc', 'Light high contrast'], ['dark', 'Dark'],
  ['dark-dimmed', 'Dark dimmed'], ['dark-hc', 'Dark high contrast']];
const DIFF_THEMES = [['auto', 'Auto'], ['light', 'GitHub light'], ['dark', 'GitHub dark'], ['dark-dimmed', 'GitHub dark dimmed'],
  ['light-hc', 'Light high contrast'], ['dark-hc', 'Dark high contrast'], ['solarized-light', 'Solarized light'],
  ['solarized-dark', 'Solarized dark'], ['dracula', 'Dracula']];
// STYLES are the shapes of the page, apart from its colours: fonts, sizes,
// corners and density (style.css). Compact fits more on screen, Pro is dark,
// compact and crisp with an indigo accent, Carta draws white space where the
// others draw edges.
const STYLES = [['classic', 'Classic'], ['compact', 'Compact'], ['pro', 'Pro'], ['carta', 'Carta']];
const DARK_THEMES = new Set(['dark', 'dark-dimmed', 'dark-hc', 'solarized-dark', 'dracula']);
// DELTA_SYNTAX is the syntax theme delta colours code with in each diff theme.
// The Coldark ones keep the most code readable; ansi has delta use the
// terminal's colours, which the theme sets for contrast (--ansi-*).
const DELTA_SYNTAX = {
  light: 'Coldark-Cold', 'light-hc': 'Coldark-Cold', dark: 'Coldark-Dark', 'dark-dimmed': 'Coldark-Dark', 'dark-hc': 'Coldark-Dark',
  'solarized-light': 'ansi', 'solarized-dark': 'ansi', dracula: 'ansi',
};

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

// ---------- routing ----------

let current = null; // the open pull request page
let view = null; // the open home or repository page
let loadSeq = 0;
// repoPages keeps every repository page shown, so coming back to one renders
// it at once, where it was scrolled to, while a refresh from GitHub runs.
const repoPages = new Map();
let lastRepoPage = null; // where #/ goes back to
let backTo = null; // the address of the pull request whose row the list focuses

function route() {
  if (view?.page) view.page.scroll = window.scrollY;
  view = null;
  const parts = location.hash.replace(/^#/, '').split('?')[0].split('/').filter(Boolean);
  // GitHub ignores case in names; the server keeps them in lower case.
  const [owner, repo] = [parts[1]?.toLowerCase(), parts[2]?.toLowerCase()];
  const key = parts[0] === 'pr' && parts.length === 4 && /^\d+$/.test(parts[3]) ? `${owner}/${repo}#${Number(parts[3])}` : null;
  // Keys typed half way, the command line, its message and an open menu go
  // with the page; the list the page goes back to puts the focus on the pull
  // request it was showing. The comment being written and the review go with
  // the pull request.
  resetKeys();
  if (asking) closeCmd();
  say('');
  helpBox?.close();
  for (const picker of document.querySelectorAll('details.picker[open]')) picker.open = false;
  if (key !== current?.key) {
    closeComposer();
    reviewBox?.close();
  }
  if (current?.pr && parts[0] !== 'pr') backTo = prHash(current.pr);
  document.body.dataset.page = parts[0] === 'pr' ? 'pr' : 'list';
  if (key) {
    openPR(owner, repo, Number(parts[3]));
  } else if (parts[0] === 'r' && parts.length === 3) {
    const q = hashQuery();
    showRepo(owner, repo, filtersFrom(q), Number(q.get('page')) || 1, !q.toString());
  } else {
    showHome();
  }
  showHints();
}

// ---------- home and repository pages ----------

// TRACK_INPUT reads a pull request (owner/repo#123, a GitHub URL) or a repository (owner/repo).
const TRACK_INPUT = /^(?:(?:https?:\/\/)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:(?:\/pulls?\/|#)(\d+))?(?:[/?#].*)?$/;

// targetHash is the address of what text names, or null when it names nothing.
function targetHash(text) {
  const m = TRACK_INPUT.exec(text.trim());
  return m && (m[3] ? `#/pr/${m[1]}/${m[2]}/${m[3]}` : `#/r/${m[1]}/${m[2]}`);
}

// trackForm opens what it is given; the compact one in the top bar has no
// button, and shows the command that does the same.
function trackForm(placeholder, { compact = false } = {}) {
  const input = el('input', {
    type: 'text',
    placeholder,
    'aria-label': 'Open a pull request or a repository',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  input.addEventListener('input', () => input.setCustomValidity(''));
  return el('form', {
    class: compact ? 'track-form compact' : 'track-form',
    onsubmit: (e) => {
      e.preventDefault();
      const hash = targetHash(input.value);
      if (!hash) {
        input.setCustomValidity('Expected a pull request or a repository, like owner/repo#123 or owner/repo.');
        input.reportValidity();
        return;
      }
      input.value = '';
      input.blur();
      location.hash = hash;
    },
  }, input, compact ? el('kbd', { class: 'track-key', 'aria-hidden': 'true' }, ':e') : el('button', { class: 'btn primary', type: 'submit' }, 'Open'));
}

// showHome goes back to the last repository page, or opens the first
// repository with tracked pull requests.
async function showHome() {
  current = null;
  if (lastRepoPage) {
    location.replace(lastRepoPage);
    return;
  }
  const v = (view = {});
  crumb.textContent = '';
  setPageTitle('dejadiff');
  let repos = [];
  try {
    repos = await api('/repos');
  } catch {
    // show the empty page
  }
  if (view !== v) return;
  if (repos.length) {
    location.replace(`#/r/${repos[0].owner}/${repos[0].repo}`);
    return;
  }
  // Nothing is tracked yet, so the page asks for the one thing it needs.
  // The brand is already in the bar: the heading says what to do instead,
  // which leaves the box's placeholder only the forms it takes.
  app.replaceChildren(el('section', { class: 'home' },
    el('h1', {}, 'Open a pull request or repository'),
    el('p', { class: 'muted lead' },
      'dejadiff records every push to a pull request, force pushes included, and shows what changed between any two of them.'),
    trackForm('owner/repo#123, owner/repo or a GitHub URL'),
    el('p', { class: 'muted small' },
      'Tip: swap ', el('code', {}, 'github.com'), ' for ', el('code', {}, location.host), ' in a pull request or repository URL to open it here.')));
}

// ---------- filters and labels ----------

// SORTS order the list, like GitHub's sorts. The first, the order the
// server lists in, is the default the address leaves out. Newest and Oldest
// go by number, which follows creation; the effort ones put the pull
// requests without a level last either way.
const SORTS = [['', 'Recently updated'], ['updated-asc', 'Least recently updated'], ['created-desc', 'Newest'],
  ['created-asc', 'Oldest'], ['effort-asc', 'Least effort'], ['effort-desc', 'Most effort']];
const SORT_KEYS = new Set(SORTS.map(([key]) => key));
const effortSort = (f) => f.sort.startsWith('effort');

// STATUSES are the sections of the list, in their order, what needs you
// first, the reviews GitHub asks of you, then of your teams: each open pull
// request's status, which the server tells (prStatus in server.go), with the
// section's name and why a pull request is in it.
const STATUSES = [
  ['review', 'Needs your review', 'GitHub asks your review'],
  ['team', "Needs your teams' review", 'GitHub asks the review of a team you are in'],
  ['changed', 'Changed since your review', 'pushed after the revision you marked reviewed'],
  ['updated', 'Updated since you looked', 'pushed since you last opened them'],
  ['unopened', 'Not opened yet', 'you have not opened these here'],
  ['unreviewed', 'Not reviewed yet', 'opened, but no revision reviewed, here or on GitHub'],
  ['seen', 'Up to date', 'nothing pushed since you last reviewed them'],
  ['mine', 'Your pull requests', 'opened by you'],
  ['draft', 'Drafts', 'drafts by others, whatever their state'],
];
const STATUS_KEYS = STATUSES.map(([key]) => key);
const STATUS_NAME = Object.fromEntries(STATUSES.map(([key, name]) => [key, name]));
const STATUS_WHY = Object.fromEntries(STATUSES.map(([key, , why]) => [key, why]));
// UNREAD are the statuses whose rows wait for you, in the text colour.
const UNREAD = new Set(['review', 'team', 'changed', 'updated', 'unopened', 'unreviewed']);
const PAGE_SIZE = 25; // rows of a page of the list, the server's PageSize

const statusWhy = (s, me) => (s === 'mine' && me ? `opened by you, @${me}` : STATUS_WHY[s]);

// statusEmpty is what the list says when the section of status s, shown
// alone, has no pull request.
const statusEmpty = (s) => ({
  review: 'No open pull request asks your review.',
  team: 'No open pull request asks the review of a team you are in.',
  mine: 'None of the open pull requests is yours.',
  draft: 'No pull request by someone else is a draft.',
})[s] || `No pull request is ${STATUS_NAME[s].toLowerCase()}.`;

// statusChip is a status the list is filtered by; a click stops filtering by it.
const statusChip = (s, onclick) => el('button', {
  class: 'chip status-chip', type: 'button', 'data-key': `chip:${s}`, title: `Stop filtering by ${STATUS_NAME[s]}`, onclick,
}, STATUS_NAME[s], el('span', { class: 'x', 'aria-hidden': 'true' }, '×'));

// shownStatuses are the sections the list shows: the statuses picked, else
// all of them, in section order.
const shownStatuses = (f) => (f.statuses.length ? f.statuses : STATUS_KEYS);

// foldedStatuses are the sections shown that are folded: grouped by status
// only, and never a section shown alone.
function foldedStatuses(f) {
  const shown = shownStatuses(f);
  if (prefs.flat || shown.length < 2) return new Set();
  const folded = new Set(Array.isArray(prefs.folded) ? prefs.folded : []);
  return new Set(shown.filter((s) => folded.has(s)));
}

// grouped tells whether the list comes in sections by status: grouped, with
// two sections shown or more. Its one page has the first rows of each
// section, the server's SectionRows, so every section shows however long
// the ones before it; a section alone pages through all of its rows.
const grouped = (f) => !prefs.flat && shownStatuses(f).length > 1;

// apiQuery is the query the page asks the server for a page of the list
// with: the filters, the login that tells your own pull requests, your
// teams, which tell the reviews asked of them, and, in sections by status,
// the sections not folded. With every section folded it asks for status
// "none", which keeps no pull request, for the counts.
function apiQuery(f, pageNo, me, teams) {
  const qs = filterParams(f, pageNo);
  if (me) qs.set('me', me);
  for (const t of teams) qs.append('team', t);
  if (!grouped(f)) return qs;
  qs.delete('page');
  qs.set('group', 'status');
  const folded = foldedStatuses(f);
  if (!folded.size) return qs;
  const open = shownStatuses(f).filter((s) => !folded.has(s));
  qs.delete('status');
  for (const s of open.length ? open : ['none']) qs.append('status', s);
  return qs;
}

// The filters keep pull requests with every label of labels and none of
// notLabels, by one of authors, when any, and none of notAuthors, with
// effort, at one of those review effort levels: of the latest revision, or
// with sinceReview of what changed since the one marked reviewed, which the
// effort sorts go by too, and with statuses, of one of those. sort is one of
// SORTS.
function filtersFrom(q) {
  return {
    q: q.get('q') || '',
    labels: q.getAll('label'),
    notLabels: q.getAll('notlabel'),
    authors: q.getAll('author'),
    notAuthors: q.getAll('notauthor'),
    draft: q.get('draft') || '',
    effort: q.getAll('effort').map((l) => l.toUpperCase()).filter((l) => EFFORT_LEVELS.includes(l)),
    sinceReview: q.get('sincereview') === '1',
    forced: q.get('forced') === '1',
    updated: q.get('updated') === '1',
    unreviewed: q.get('unreviewed') === '1',
    statuses: STATUS_KEYS.filter((s) => q.getAll('status').includes(s)),
    sort: SORT_KEYS.has(q.get('sort')) ? q.get('sort') : '',
  };
}

// filterParams writes the filters in one order, lists sorted, so the same
// filters always make the same query: saved views are told apart by it.
function filterParams(f, pageNo) {
  const qs = new URLSearchParams();
  const each = (key, values) => {
    for (const v of [...values].sort()) qs.append(key, v);
  };
  if (pageNo > 1) qs.set('page', pageNo);
  if (f.q) qs.set('q', f.q);
  each('label', f.labels);
  each('notlabel', f.notLabels);
  each('author', f.authors);
  each('notauthor', f.notAuthors);
  if (f.draft) qs.set('draft', f.draft);
  for (const l of EFFORT_LEVELS) if (f.effort.includes(l)) qs.append('effort', l);
  if ((f.effort.length > 0 || effortSort(f)) && f.sinceReview) qs.set('sincereview', '1');
  if (f.forced) qs.set('forced', '1');
  if (f.updated) qs.set('updated', '1');
  if (f.unreviewed) qs.set('unreviewed', '1');
  for (const s of STATUS_KEYS) if (f.statuses.includes(s)) qs.append('status', s);
  if (f.sort) qs.set('sort', f.sort);
  return qs;
}

// A sort goes in the address and in saved views like a filter, and Clear
// filters drops it, as on GitHub; narrowing tells whether anything but the
// sort leaves pull requests out.
const filterKey = (f) => filterParams(f, 1).toString();
const narrowing = (f) => filterKey({ ...f, sort: '' }) !== '';
const savedKey = (s) => filterKey(filtersFrom(new URLSearchParams(s.query)));
const filtering = (f) => filterKey(f) !== '';

// repoHash is the address of a page of the list. It always has a query,
// all=1 when nothing filters, since a bare address opens the repository on
// its default saved view.
function repoHash(owner, repo, f, pageNo) {
  return `#/r/${owner}/${repo}?${filterParams(f, pageNo).toString() || 'all=1'}`;
}

// emoji maps GitHub's :emoji: codes to text. Until it arrives, or without
// GitHub, label names drop the codes.
let emoji = {};

const labelName = (name) => name.replace(/\s*:([\w+-]+):/g, (_, code) => (emoji[code] ? ` ${emoji[code]}` : '')).trim() || name;
const labelText = (name) => el('span', { class: 'label-name', 'data-name': name }, labelName(name));
const labelColor = (label) => `--label: #${/^[0-9a-f]{6}$/i.test(label.color) ? label.color : '8c959f'}`;

// CHECKS names the state of a pull request's checks, as GitHub reports it.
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
  }, el('span', { class: 'ci', 'aria-hidden': 'true' }, GLYPHS[check[1]]), el('span', { class: 'chevron', 'aria-hidden': 'true' }));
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
// GitHub sanitized it, and it is sanitized again here all the same. Scripts,
// frames, forms, styles, SVG animations and handlers go; a link or a source
// stays only as http, https or mailto, read as the browser would, relative
// ones taken from github.com. Links open in a new tab, but a link to a place
// in the text itself, as a footnote, scrolls to it. A template parses it
// inert: nothing in it runs or loads before it is inserted.
function safeHTML(html) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  t.content.querySelectorAll('script, style, iframe, frame, object, embed, form, button, link, meta, base, '
    + 'set, animate, animateMotion, animateTransform, input:not([type="checkbox"])').forEach((n) => n.remove());
  const allowed = (v, schemes) => {
    try {
      return schemes.includes(new URL(v, 'https://github.com/').protocol);
    } catch {
      return false;
    }
  };
  for (const n of t.content.querySelectorAll('*')) {
    for (const a of [...n.attributes]) {
      const name = a.name.toLowerCase();
      const link = ['href', 'xlink:href'].includes(name);
      const source = ['src', 'srcset', 'poster', 'action', 'formaction', 'srcdoc', 'data', 'background'].includes(name);
      if (name.startsWith('on') || name === 'style' || name === 'srcdoc'
        || (link && !a.value.startsWith('#') && !allowed(a.value, ['http:', 'https:', 'mailto:']))
        || (source && !allowed(name === 'srcset' ? a.value.trim().split(/\s+/)[0] : a.value, ['http:', 'https:']))) {
        n.removeAttribute(a.name);
      }
    }
    if (n.tagName === 'A' && n.getAttribute('href')?.startsWith('#')) {
      const id = decodeURIComponent(n.getAttribute('href').slice(1));
      n.addEventListener('click', (e) => {
        e.preventDefault();
        (n.closest('.md') || document).querySelector(`[id="${CSS.escape(id)}"], [name="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
      });
    } else if (n.tagName === 'A' && n.getAttribute('href')) {
      n.href = new URL(n.getAttribute('href'), 'https://github.com/').href;
      n.target = '_blank';
      n.rel = 'noopener noreferrer';
    }
    if (n.tagName === 'IMG') n.loading = 'lazy';
    if (n.tagName === 'INPUT') n.disabled = true; // a task list's box, which only GitHub ticks
  }
  return t.content;
}

// loadConversation asks GitHub for the description of the pull request and
// the comments and reviews under it, for the description's card and the
// activity column. A failed read keeps what was shown, with the error.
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
  const sameBody = conv.body === page.conversation?.body && conv.createdAt === page.conversation?.createdAt
    && Boolean(conv.error) === Boolean(page.conversation?.error);
  page.conversation = conv;
  if (!sameBody) renderDescription(page);
  if (!same) renderActivity(page, 'timeline');
}

async function loadReviewers(page) {
  const seq = (page.reviewersSeq = (page.reviewersSeq || 0) + 1);
  let reviewers;
  try {
    reviewers = { list: (await api(prPath(page.pr) + '/reviewers')).reviewers || [] };
  } catch (err) {
    reviewers = { list: page.reviewers?.list, error: err.message };
  }
  if (current !== page || page.reviewersSeq !== seq) return;
  page.reviewers = reviewers;
  renderHeader(page);
  renderActivity(page, 'reviewers');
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
// links to their review.
function reviewerChip(page, r) {
  const verdict = VERDICTS[r.state] || [r.state ? r.state.toLowerCase() : '', '', 'skip'];
  const rev = r.commit && r.commit !== headOf(page.pr) && (page.pr.revisions || []).find((v) => v.sha === r.commit);
  const of = !r.commit || r.commit === headOf(page.pr) ? '' : rev ? ` on r${rev.n}` : ' on an older commit';
  const did = r.state ? `${verdict[0]}${of}${r.at ? ', ' + ago(r.at) : ''}` : '';
  const title = r.requested
    ? `${r.team ? 'Team ' : ''}${r.login}: review requested${did ? `; last ${did}` : ''}`
    : `${r.login}: ${did}`;
  const result = r.requested ? 'wait' : verdict[2];
  return el(r.url ? 'a' : 'span', {
    class: `reviewer checks-${result}`,
    href: r.url || null,
    target: r.url ? '_blank' : null,
    rel: r.url ? 'noopener' : null,
    title,
    'aria-label': title,
  },
  // Their picture, a team's first letter, with the glyph of their verdict
  // on its corner.
  el('span', { class: 'face' }, r.team ? el('span', { class: 'avatar team', 'aria-hidden': 'true' }, r.login.split('/').pop().charAt(0)) : avatar(r.login),
    el('span', { class: 'ci', 'aria-hidden': 'true' }, r.requested ? GLYPHS.wait : verdict[1])),
  r.team ? el('span', {}, r.login) : el('b', {}, r.login),
  rev && el('span', { class: 'reviewer-rev' }, `r${rev.n}`));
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
// has a button that folds its steps under it.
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
    open && stepsList(page, check.id));
}

// stepsList is the steps of a job, or the note while they load or fail to.
// The ones that passed or were skipped fold away as the checks do.
function stepsList(page, id) {
  const s = page.steps?.[id];
  if (!s) return el('p', { class: 'muted steps-note' }, 'Loading steps…');
  if (s.error) return el('p', { class: 'warn steps-note' }, `Could not read the steps: ${s.error}`);
  if (s.list.length === 0) return el('p', { class: 'muted steps-note' }, 'The job has no steps.');
  return el('div', { class: 'steps' }, quietSplit(page, `steps-${id}`, s.list, (list) => el('ol', {}, list.map((st) => el('li', { class: `step checks-${st.result}` },
    el('span', { class: 'check-glyph', role: 'img', 'aria-label': RESULT_WORDS[st.result], title: RESULT_WORDS[st.result] }, GLYPHS[st.result]),
    el('span', { class: 'check-name' }, st.name),
    checkDetail(st))))));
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
    if (e.key === 'j' || e.key === 'ArrowDown') go(all[i + 1]);
    else if (e.key === 'k' || e.key === 'ArrowUp') go(all[Math.max(i - 1, 0)]);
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
async function showRepo(owner, repo, filters, pageNo, bare) {
  current = null;
  const v = (view = {});
  const key = `${owner}/${repo}`;
  let f = filters;
  crumb.replaceChildren(el('span', {}, key));
  setPageTitle(`${key} · dejadiff`);
  const heading = el('h1', {});
  const count = el('span', {});
  const headPager = el('nav', { class: 'pager-compact', 'aria-label': 'Pages' });
  // The filters show once there is a list to filter.
  const bar = el('div', { class: 'filters', hidden: true });
  const body = el('div', { class: 'inbox-body' }, el('div', { class: 'loading' }, 'Loading the open pull requests'));
  const dots = el('span', { class: 'dots', 'aria-hidden': 'true' }, '⋯');
  // The ⋯ menu closes before it asks, as Escape closes it.
  const actions = menu({
    cls: 'overflow',
    key: 'actions',
    title: 'More actions',
    label: 'More actions',
    summary: dots,
    panel: el('button', {
      class: 'menu-item danger',
      type: 'button',
      'data-key': 'unwatch',
      title: 'Forget the tracked pull requests of this repository; its local mirror and saved views stay on disk',
      onclick: async () => {
        actions.close();
        if (!confirm(`Stop watching ${key}? dejadiff forgets its tracked pull requests, review marks and review comments not posted yet; its saved views stay.`)) return;
        try {
          await api(`/repos/${owner}/${repo}`, { method: 'DELETE' });
          lastRepoPage = null;
          for (const k of repoPages.keys()) if (k.startsWith(`${key}?`)) repoPages.delete(k);
          location.hash = '#/';
        } catch (err) {
          alert(err.message);
        }
      },
    }, `Stop watching ${key}…`),
  });
  // While a list drawn before GitHub answered waits for it, the ⋯ button
  // says so by a dot, as a pull request's does while it syncs: words beside
  // the count would move the head, and the list under it.
  const refreshing = (on) => {
    dots.classList.toggle('syncing-cue', on);
    actions.firstElementChild.title = on ? 'More actions; refreshing from GitHub' : 'More actions';
    actions.firstElementChild.setAttribute('aria-label', on ? 'More actions, refreshing from GitHub' : 'More actions');
  };
  // sideToggle, at the top of the nav, folds it to a strip and opens it
  // again; the browser remembers. renderSaved draws the rest, sideBody.
  const sideToggle = el('button', {
    class: 'btn small ctl side-toggle',
    'aria-label': 'Views',
    onclick: () => {
      prefs.savedHidden = !prefs.savedHidden;
      local.set(navKey(), prefs.savedHidden);
      showSide();
    },
  }, el('span', { class: 'side-icon', 'aria-hidden': 'true' }));
  const sideBody = el('div', { class: 'side-body' });
  const side = el('aside', { class: 'sidebar saved-filters nav' }, sideToggle, sideBody);
  // Open, the button sits in the head of the Inbox card, whose groups may
  // stand side by side above the list; folded, at the top of the strip.
  const placeToggle = () => {
    const head = !prefs.savedHidden && sideBody.querySelector('.nav-inbox > h2');
    const to = head || side;
    if (sideToggle.parentElement === to) return;
    const had = document.activeElement === sideToggle;
    if (head) head.append(sideToggle);
    else side.prepend(sideToggle);
    if (had) sideToggle.focus({ preventScroll: true });
  };
  const showSide = () => {
    side.classList.toggle('folded', prefs.savedHidden);
    sideToggle.setAttribute('aria-expanded', String(!prefs.savedHidden));
    sideToggle.title = prefs.savedHidden ? 'Show the views (za)' : 'Hide the views (za)';
    placeToggle();
  };
  side.show = showSide;
  showSide();
  app.replaceChildren(el('div', { class: 'layout' }, side, el('div', { class: 'main' }, el('section', { class: 'home inbox' },
    el('div', { class: 'inbox-head' },
      heading, el('span', { class: 'inbox-sub' }, count), el('span', { class: 'spacer' }), headPager, actions),
    bar, body))));
  // repos are the watched repositories, which the nav lists.
  let repos = [];
  api('/repos').then((list) => {
    repos = list;
    if (view === v && loaded) renderSaved();
  }).catch(() => {});

  // Who you are on GitHub tells your own pull requests apart. The list waits
  // a second at most for it, and only while no login is known for the
  // repository; one that comes later lists the page again, once. loaded
  // says the page has drawn, so the nav and the list can be drawn again.
  v.me = logins.get(key)?.login || '';
  v.teams = logins.get(key)?.teams || [];
  v.meError = '';
  let loaded = false;
  const viewer = viewerOf(owner, repo).then((me) => {
    if (view !== v || v.me) return;
    if (me.login) [v.me, v.teams] = [me.login, me.teams || []];
    else v.meError = me.error || 'GitHub did not say';
    if (!loaded) return;
    if (v.me) load(false);
    else renderSaved();
  });
  // saved are the saved views of the repository, and picked the name of the
  // one the list last showed, to update it with the filters changed since.
  let [saved] = await Promise.all([
    api(`/repos/${owner}/${repo}/filters`).catch(() => []),
    v.me || Promise.race([viewer, new Promise((done) => setTimeout(done, 1000))]),
  ]);
  let picked = null;
  if (view !== v) return;
  const byDefault = bare && saved.find((s) => s.default);
  if (byDefault) {
    f = filtersFrom(new URLSearchParams(byDefault.query));
    history.replaceState(null, '', repoHash(owner, repo, f, pageNo));
  }
  // litView is the saved view the list shows, if any: it is lit in the nav,
  // and the list is named after it.
  const litView = () => saved.find((s) => savedKey(s) === filterKey(f));

  // The search box lives across reloads, so typing in it keeps its focus.
  // Its suggestions go by the labels and authors of the last listing.
  let typing;
  let listed = null;
  const searchBox = queryField('search-box', {
    class: 'filter-text query list-search', placeholder: 'Filter: words, label:, author:, OR, NOT',
    'aria-label': 'Filter the pull requests', value: f.q,
  }, el('kbd', { class: 'search-key', 'aria-hidden': 'true' }, '/'));
  const search = searchBox.querySelector('textarea');
  searchSuggest(search, () => [
    { key: 'label', hint: 'has the label', values: () => (listed?.labels || []).map((l) => ({ value: l.name, hint: num(l.count), node: labelChip(l, { quiet: true }) })) },
    { key: 'author', hint: 'opened it', values: () => (listed?.authors || []).map((a) => ({ value: a })) },
    { key: 'branch', hint: 'its branch holds' },
    { key: 'title', hint: 'its title holds' },
    { key: 'is', hint: 'draft or ready', values: () => [{ value: 'draft', hint: 'drafts' }, { value: 'ready', hint: 'ready for review' }] },
  ]);
  // Enter goes from the box to the first pull request the list shows, once
  // it shows the ones that match; typing again stays in the box.
  let firstRow = false;
  search.addEventListener('input', () => {
    firstRow = false;
    clearTimeout(typing);
    typing = setTimeout(() => apply({ ...f, q: search.value.trim() }), 250);
  });
  const toFirstRow = () => {
    const a = body.querySelector('a.pr-title');
    if (a) focusItem(a);
    return a;
  };
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.defaultPrevented) return;
    e.preventDefault();
    clearTimeout(typing);
    if (search.value.trim() === f.q) {
      toFirstRow();
      return;
    }
    firstRow = true;
    apply({ ...f, q: search.value.trim() });
  });
  const apply = (next) => {
    f = next;
    pageNo = 1;
    history.replaceState(null, '', repoHash(owner, repo, f, pageNo));
    renderSaved();
    load(false);
  };
  // pick keeps a label or author ('keep'), leaves it out ('leave') or stops
  // filtering by it (''): no name is both kept and left out.
  const pick = (keep, leave) => (name, how) => {
    const without = (names) => names.filter((n) => n !== name);
    apply({
      ...f,
      [keep]: [...without(f[keep]), ...(how === 'keep' ? [name] : [])],
      [leave]: [...without(f[leave]), ...(how === 'leave' ? [name] : [])],
    });
  };
  const pickLabel = pick('labels', 'notLabels');
  const pickAuthor = pick('authors', 'notAuthors');
  const toggleLabel = (name) => pickLabel(name, f.labels.includes(name) ? '' : 'keep');
  const labels = picker({
    title: 'Label',
    noun: 'label',
    item: (l) => [el('span', { class: 'label-dot', style: labelColor(l) }), labelText(l.name), el('span', { class: 'count' }, l.count)],
    notTitle: (name) => `Leave out the pull requests labelled ${labelName(name)}`,
    onPick: pickLabel,
  });
  const authors = picker({
    title: 'Author',
    noun: 'author',
    item: (a) => labelText(a.name),
    notTitle: (name) => `Leave out the pull requests by ${name}`,
    onPick: pickAuthor,
  });

  // The effort, more and sort menus stay open while their controls apply
  // the filters, and show them with update.
  const levels = EFFORT_LEVELS.map((l) => menuCheck({
    key: `effort:${l}`,
    text: `${l} · ${EFFORT_SHORT[l]}`,
    title: `Review effort ${l}: ${EFFORT_MEANING[l]}`,
    onchange: (on) => apply({ ...f, effort: on ? [...f.effort, l] : f.effort.filter((e) => e !== l) }),
  }));
  const [sinceRow, since] = menuCheck({
    key: 'effort:since',
    text: 'Size what is left since your review',
    onchange: (sinceReview) => apply({ ...f, sinceReview }),
  });
  // The row that cannot apply says why under it, where a touch can read it.
  const sinceNote = el('p', { class: 'menu-note' }, 'Pick a level or sort by effort first');
  const effort = menu({
    cls: 'effort',
    key: 'effort',
    title: 'Filter by review effort',
    panel: [el('div', { class: 'menu-head' }, 'Review effort'), levels.map(([row]) => row), el('hr'), sinceRow, sinceNote],
  });
  effort.update = () => {
    for (const [i, [, box]] of levels.entries()) box.checked = f.effort.includes(EFFORT_LEVELS[i]);
    // Without a level or an effort sort there is nothing to size, and the
    // address drops it.
    const sizing = f.effort.length > 0 || effortSort(f);
    since.disabled = !sizing;
    since.checked = sizing && f.sinceReview;
    sinceRow.classList.toggle('disabled', !sizing);
    sinceNote.hidden = sizing;
    sinceRow.title = sizing
      ? 'Size what is left to review: what changed since the revision you marked reviewed, all of it where you marked none, nothing where you marked the head'
      : 'Pick an effort level or sort by effort first';
    effort.querySelector('summary').replaceChildren(...countSummary('Effort', f.effort.length));
  };
  const drafts = [['', 'Drafts and ready', 'all'], ['ready', 'Ready for review', 'ready'], ['draft', 'Drafts only', 'draft']].map(([value, text, k]) => menuCheck({
    key: `more:draft:${k}`, text, name: 'inbox-draft', onchange: () => apply({ ...f, draft: value }),
  }));
  const toggles = [
    ['forced', 'Force-pushed', 'Keeps the pull requests that were force-pushed'],
    ['updated', 'Pushed since you looked', 'Keeps the pull requests pushed to since you last opened them, in any section, drafts and yours included'],
    ['unreviewed', 'Pushed since your review',
      'Keeps the pull requests pushed to after the revision you marked reviewed, in any section, drafts and yours included'],
  ].map(([name, text, title]) => [name, menuCheck({ key: `more:${name}`, text, title, onchange: (on) => apply({ ...f, [name]: on }) })]);
  // Pushes names what most of its rows keep; its drafts' rows say theirs,
  // and its title both.
  const more = menu({
    cls: 'more',
    key: 'more',
    title: 'Filter by draft and by pushes',
    panel: [el('div', { class: 'menu-head' }, 'Drafts'), drafts.map(([row]) => row), el('hr'),
      el('div', { class: 'menu-head' }, 'Pushed'), toggles.map(([, [row]]) => row),
      el('p', { class: 'menu-note' }, 'In any section, drafts and yours too')],
  });
  more.update = () => {
    for (const [i, value] of ['', 'ready', 'draft'].entries()) drafts[i][1].checked = f.draft === value;
    for (const [name, [, box]] of toggles) box.checked = f[name];
    more.querySelector('summary').replaceChildren(...countSummary('Pushes', (f.draft ? 1 : 0) + toggles.filter(([name]) => f[name]).length));
  };
  const sorts = SORTS.map(([value, text]) => menuCheck({ key: `sort:${value || 'updated'}`, text, name: 'inbox-sort', onchange: () => apply({ ...f, sort: value }) }));
  const sort = menu({ cls: 'sort', key: 'sort', title: 'Sort the pull requests', panel: [el('div', { class: 'menu-head' }, 'Sort by'), sorts.map(([row]) => row)] });
  // On a phone Group and Sort are their icons, to share the menus' row:
  // their words stay for the screen readers (style.css), and Sort names
  // the order in its tooltip too.
  sort.update = () => {
    for (const [i, [value]] of SORTS.entries()) sorts[i][1].checked = f.sort === value;
    const text = SORTS.find(([value]) => value === f.sort)[1];
    const summary = sort.querySelector('summary');
    summary.title = `Sort the pull requests: ${text.toLowerCase()} first`;
    summary.replaceChildren(el('span', { class: 'ctl-icon', 'aria-hidden': 'true' }, '⇅'), el('span', { class: 'ctl-text' }, text));
  };
  // Grouped, the list comes in sections by review status; off, it is one
  // list by the sort. The browser remembers.
  const group = el('button', {
    class: 'btn ctl',
    type: 'button',
    'data-key': 'group',
    title: 'Show the pull requests in sections by review status; off, one list by the sort',
    onclick: () => {
      prefs.flat = !prefs.flat;
      local.set('dejadiff:flat', prefs.flat);
      pageNo = 1;
      history.replaceState(null, '', repoHash(owner, repo, f, pageNo));
      load(false);
    },
  }, el('span', { class: 'ctl-icon', 'aria-hidden': 'true' }, '▤'), el('span', { class: 'ctl-text' }, 'Group by status'));
  // The toolbar stays as it is across reloads, so a menu open stays open;
  // the chips under it are drawn again. The menus that filter keep together,
  // and Group and Sort at its end.
  const chips = el('div', { class: 'filter-row active-filters', hidden: true });
  bar.replaceChildren(el('div', { class: 'filter-row toolbar' },
    searchBox,
    el('span', { class: 'toolbar-menus' }, authors, labels, effort, more), el('span', { class: 'toolbar-end' }, group, sort)), chips);

  // editSaved changes the saved views as the server has them now, so that
  // what another page saved meanwhile stays, and tells whether it stored the
  // change. One that fails says why, in the nav and next to the filters.
  // The list is asked for again, for the views' counts.
  let saveError = '';
  const editSaved = async (change) => {
    try {
      const next = change(await api(`/repos/${owner}/${repo}/filters`));
      saved = await api(`/repos/${owner}/${repo}/filters`, { method: 'PUT', body: next });
      saveError = '';
      if (view === v) load(false);
      return true;
    } catch (err) {
      saveError = `Could not change the saved views: ${err.message}`;
      return false;
    }
  };
  // redraw shows the saved views as they are now, in the nav and next to
  // the filters.
  const redraw = () => {
    renderSaved();
    if (v.page) renderFilters(v.page.data);
    showName();
  };

  // naming shows, in place of Save view…, the box that names the view to
  // save. It lives across reloads of the list, like the search box. A name
  // in use replaces that view's filters, as its button says.
  let naming = false;
  const nameInput = el('input', {
    type: 'text', class: 'filter-text', required: true, maxlength: 100,
    placeholder: 'Name this view', 'aria-label': 'Name of the view',
  });
  const nameButton = el('button', { class: 'btn primary', type: 'submit' }, 'Save');
  const named = (name) => saved.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
  const nameForm = el('form', {
    class: 'name-form',
    onsubmit: (e) => {
      e.preventDefault();
      saveAs(nameInput.value.trim());
    },
  }, nameInput, nameButton, el('button', { class: 'btn ctl', type: 'button', onclick: () => stopNaming() }, 'Cancel'));
  const showName = () => {
    const same = named(nameInput.value);
    nameButton.textContent = same ? 'Replace' : 'Save';
    nameButton.title = same ? `Replace the filters of “${same.name}” with these` : `Keep these filters as a view of ${key}`;
  };
  nameInput.addEventListener('input', () => {
    nameInput.setCustomValidity('');
    showName();
  });
  nameInput.addEventListener('keydown', (e) => escaped(e) && stopNaming());
  const startNaming = () => {
    naming = true;
    nameInput.value = '';
    saveError = '';
    redraw();
    nameInput.focus();
  };
  // stopNaming closes the name box and gives the focus back to Save view….
  const stopNaming = () => {
    naming = false;
    saveError = '';
    redraw();
    chips.querySelector('.save-filters')?.focus();
  };
  const saveAs = async (name) => {
    if (!name) {
      nameInput.setCustomValidity('Give this view a name');
      nameInput.reportValidity();
      return;
    }
    const query = filterKey(f);
    const stored = await editSaved((list) => {
      const i = list.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
      return i < 0 ? [...list, { name, query }] : list.with(i, { ...list[i], query });
    });
    if (view !== v) return;
    if (stored) naming = false;
    redraw();
    if (stored && !prefs.savedHidden) side.querySelector('.nav-views a[aria-current]')?.focus();
  };
  const update = async (name) => {
    const query = filterKey(f);
    await editSaved((list) => list.map((s) => (s.name === name ? { ...s, query } : s)));
    if (view === v) redraw();
  };
  const setDefault = async (name, on) => {
    await editSaved((list) => list.map((s) => ({ ...s, default: on && s.name === name })));
    if (view === v) redraw();
  };
  // write is :w. With a name it saves the filters as a view of that name,
  // and replaces the view of that name only with bang; without one it
  // updates the view picked last, as Update does, or opens the box that
  // names it. It returns what to say once it is done.
  v.write = async (name, bang) => {
    if (!filtering(f)) return ['No filters to save', true];
    const lit = litView();
    if (name) {
      const same = named(name);
      // One view is lit at most: these filters keep their name.
      if (lit && same !== lit) return [`Already saved as “${lit.name}”`, true];
      if (same && same !== lit && !bang) return [`A view named “${same.name}” exists: add ! to replace it`, true];
      await saveAs(name);
      return saveError ? [saveError, true] : [`Saved as “${same ? same.name : name}”`];
    }
    if (lit) return [`Saved as “${lit.name}” already`];
    const base = saved.find((s) => s.name === picked);
    if (base) {
      await update(base.name);
      return saveError ? [saveError, true] : [`Updated “${base.name}”`];
    }
    startNaming();
    return [''];
  };

  // editing is the saved view the nav renames or asks to delete, in place
  // of its entry: { name, how: 'rename' | 'delete' }.
  let editing = null;
  // The box says how it ends: emptied, in its place, and on hover.
  const renameInput = el('input', {
    type: 'text', class: 'filter-text', required: true, maxlength: 100, 'aria-label': 'New name', 'data-act': 'name',
    placeholder: 'Enter renames · Esc cancels', title: 'Enter renames · Esc cancels',
  });
  renameInput.addEventListener('input', () => renameInput.setCustomValidity(''));
  renameInput.addEventListener('keydown', (e) => escaped(e) && stopEditing(true));
  // Clicking or tabbing away leaves the name as it was.
  renameInput.addEventListener('blur', () => setTimeout(() => {
    if (editing?.how === 'rename' && document.activeElement !== renameInput) stopEditing(false);
  }));
  const startEditing = (name, how) => {
    editing = { name, how };
    saveError = '';
    renameInput.value = name;
    renameInput.setCustomValidity('');
    renderSaved();
    if (how === 'rename') {
      renameInput.focus();
      renameInput.select();
    } else {
      side.querySelector('.deleting [data-act="cancel"]').focus();
    }
  };
  // focusAct puts the focus back on a button of a view's entry. Its buttons
  // show only while the entry holds the focus or the pointer (style.css),
  // and a hidden one takes no focus: its link takes it first.
  const focusAct = (btn, opts) => {
    if (btn && !shown(btn)) btn.closest('.saved-item')?.querySelector('[data-act="open"]')?.focus({ preventScroll: true });
    btn?.focus(opts);
  };
  // stopEditing puts the entry back in place of its rename box or question.
  // The rest of the nav stays as it is, so a click that ended the rename
  // lands where it was aimed; refocus gives the focus back to the entry.
  const stopEditing = (refocus) => {
    const row = side.querySelector('.editing, .deleting');
    const s = editing && saved.find((x) => x.name === editing.name);
    const how = editing?.how;
    editing = null;
    if (!row || !s) {
      renderSaved();
      return;
    }
    const entry = savedEntry(s);
    row.replaceWith(entry);
    if (refocus) focusAct(entry.querySelector(`[data-act="${how}"]`));
  };
  const rename = async (name) => {
    const to = renameInput.value.trim();
    if (!to || to === name) {
      stopEditing(true);
      return;
    }
    const taken = saved.find((s) => s.name !== name && s.name.toLowerCase() === to.toLowerCase());
    if (taken) {
      renameInput.setCustomValidity(`${key} has a view named “${taken.name}” already`);
      renameInput.reportValidity();
      return;
    }
    const stored = await editSaved((list) => list.map((s) => (s.name === name ? { ...s, name: to } : s)));
    if (view !== v) return;
    if (stored) {
      editing = null;
      if (picked === name) picked = to;
    }
    redraw();
    if (stored) focusAct(side.querySelector(`[data-name="${CSS.escape(to)}"] [data-act="rename"]`));
  };
  const remove = async (name) => {
    const at = saved.findIndex((s) => s.name === name);
    const stored = await editSaved((list) => list.filter((s) => s.name !== name));
    if (view !== v) return;
    if (stored) editing = null;
    redraw();
    // The focus goes to the view that took its place, or the one above, or
    // the inbox when none is left.
    const links = side.querySelectorAll('.nav-views a');
    if (stored) (links[at] || links[links.length - 1] || side.querySelector('.saved-list a'))?.focus();
  };

  // navLink opens filters: it is a link, so it opens in a new tab as any
  // link does, and a plain click applies the filters in place.
  const navLink = (next, attrs, ...children) => el('a', {
    href: repoHash(owner, repo, next, 1),
    ...attrs,
    onclick: (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      apply(next);
    },
  }, ...children);
  const countOf = (n) => n != null && el('span', { class: 'count' }, num(n));
  const savedTitle = (s) => [...new URLSearchParams(s.query)].map(([k, val]) => `${k}=${val}`)
    .concat(s.default ? [`${key} opens with it`] : []).join('\n');
  const icon = (text, title, act, onclick, cls = '') => el('button', {
    class: `icon-btn ${cls}`, type: 'button', title, 'aria-label': title, 'data-act': act, onclick,
  }, text);
  // savedEntry is a saved view in the nav, lit when the list shows it, with
  // its count and buttons that make it the default, rename it and delete
  // it; or, while it is renamed or deleted, the box for its new name or the
  // question.
  const savedEntry = (s) => {
    if (editing?.name === s.name && editing.how === 'rename') {
      return el('form', {
        class: 'saved-item editing',
        'data-name': s.name,
        onsubmit: (e) => {
          e.preventDefault();
          rename(s.name);
        },
      }, renameInput);
    }
    if (editing?.name === s.name && editing.how === 'delete') {
      const question = `Delete “${s.name}”?`;
      return el('div', {
        class: 'saved-item deleting',
        'data-name': s.name,
        role: 'group',
        'aria-label': question,
        onkeydown: (e) => escaped(e) && stopEditing(true),
      }, el('span', { class: 'name' }, question),
      el('button', { class: 'btn small danger', 'data-act': 'confirm', onclick: () => remove(s.name) }, 'Delete'),
      el('button', { class: 'btn small ctl', 'data-act': 'cancel', onclick: () => stopEditing(true) }, 'Cancel'));
    }
    const on = savedKey(s) === filterKey(f);
    return el('div', { class: `saved-item${on ? ' on' : ''}`, 'data-name': s.name },
      navLink(filtersFrom(new URLSearchParams(s.query)), { title: savedTitle(s), 'aria-current': on ? 'page' : null, 'data-act': 'open' },
        el('span', { class: 'name' }, s.name), countOf(v.page?.data.savedCounts?.[s.name])),
      icon(s.default ? '★' : '☆', s.default ? `Default: ${key} opens with it. Click to open it on every open pull request`
        : `Make it the default: ${key} opens with it`, 'default', () => setDefault(s.name, !s.default), s.default ? 'on' : ''),
      icon('✎︎', `Rename “${s.name}”`, 'rename', () => startEditing(s.name, 'rename')),
      icon('×', `Delete “${s.name}”`, 'delete', () => startEditing(s.name, 'delete'), 'danger'));
  };
  // inboxEntry is All open, or the section of a status, with its count: a
  // link to the filters set now with those statuses only. It is lit when the
  // list shows those statuses and no saved view, and dimmed when it keeps
  // none. All open has an empty glyph, so that every name starts in line.
  const inboxEntry = (s, lit) => {
    const statuses = s ? [s] : [];
    const on = !lit && f.statuses.join() === statuses.join();
    const counts = v.page?.data.counts;
    const unknown = s === 'mine' && !v.me;
    const n = counts && !unknown ? (s ? counts[s] : STATUS_KEYS.reduce((sum, x) => sum + counts[x], 0)) : null;
    return el('div', { class: `saved-item${on ? ' on' : ''}${n === 0 ? ' zero' : ''}` },
      navLink({ ...f, statuses }, {
        'data-key': `inbox:${s || 'all'}`,
        'aria-current': on ? 'page' : null,
        title: s ? `${STATUS_NAME[s]}: ${statusWhy(s, v.me)}` : `Every open pull request of ${key} the other filters keep`,
      }, el('span', { class: 'name' }, s ? STATUS_NAME[s] : 'All open'),
      unknown ? el('span', { class: 'count', title: `Who you are on GitHub is not known: ${v.meError || 'GitHub has not said yet'}` }, '—')
        : countOf(n)));
  };
  // renderSaved draws the nav: the inbox, All open and each section with its
  // count; the saved views; the repositories; and the closed pull requests
  // still tracked; Save view… stands once, next to the filters it keeps.
  // One view is lit at most: the saved view the list shows, else the inbox
  // entry of its statuses. Drawing it again drops the focus, so it goes back
  // to the same control of the same entry.
  const renderSaved = () => {
    const at = side.contains(document.activeElement) && document.activeElement;
    const was = at && [at.closest('[data-name]')?.dataset.name, at.dataset.act, at.dataset.key];
    const range = at === renameInput && [renameInput.selectionStart, renameInput.selectionEnd];
    const data = v.page?.data;
    const lit = litView();
    const here = (r) => r.owner === owner && r.repo === repo;
    const toggleFocused = document.activeElement === sideToggle;
    sideBody.replaceChildren(...[
      el('nav', { class: 'saved-list nav-inbox', 'aria-label': 'Inbox' },
        // The heading is named by its word alone: the button that folds the
        // nav goes in it while it is open.
        el('h2', { 'aria-labelledby': 'nav-inbox-title' }, el('span', { id: 'nav-inbox-title' }, 'Inbox')), inboxEntry('', lit), STATUS_KEYS.map((s) => inboxEntry(s, lit))),
      el('nav', { class: 'saved-list nav-views', 'aria-label': 'Saved views' },
        el('h2', {}, 'Saved views'),
        saved.map(savedEntry),
        saved.length === 0 && el('p', { class: 'muted small' }, 'No saved views yet. Filter the list, then Save view…'),
        saveError && el('p', { class: 'error small', role: 'alert' }, saveError)),
      el('nav', { class: 'saved-list nav-repos', 'aria-label': 'Repositories' },
        el('h2', {}, 'Repositories'),
        (repos.some(here) ? repos : [...repos, { owner, repo }]).map((r) => el('div', { class: `saved-item${here(r) ? ' here' : ''}` },
          el('a', { href: `#/r/${r.owner}/${r.repo}`, 'data-key': `repo:${r.owner}/${r.repo}`, 'aria-current': here(r) ? 'true' : null },
            el('span', { class: 'name' }, `${r.owner}/${r.repo}`), here(r) && countOf(data?.open)))),
        el('div', { class: 'saved-item' },
          el('button', {
            class: 'nav-act', type: 'button', 'data-key': 'nav:open', title: 'Open a repository or a pull request from the box in the top bar (:e)',
            onclick: () => document.querySelector('.topbar .track-form input')?.focus(),
          }, '+ Open another repository'))),
      data?.closed.length > 0 && el('div', { class: 'saved-list nav-closed' }, el('div', { class: 'saved-item' },
        el('button', { class: 'nav-act', type: 'button', 'data-key': 'nav:closed', title: 'The pull requests dejadiff tracks that are no longer open', onclick: showClosed },
          el('span', { class: 'name' }, 'Closed, still tracked'), countOf(data.closed.length)))),
    ].filter(Boolean));
    placeToggle();
    if (toggleFocused) sideToggle.focus({ preventScroll: true });
    if (!was) return;
    const back = was[0] !== undefined ? side.querySelector(`[data-name="${CSS.escape(was[0])}"] [data-act="${was[1]}"]`)
      : was[2] && side.querySelector(`[data-key="${CSS.escape(was[2])}"]`);
    focusAct(back, { preventScroll: true });
    if (back && range) renameInput.setSelectionRange(...range);
  };
  // showClosed opens the closed pull requests under the list and goes there.
  const showClosed = () => {
    const closed = body.querySelector('section.closed details');
    if (!closed) return;
    closed.open = true;
    closed.scrollIntoView({ block: 'start' });
    closed.querySelector('summary').focus({ preventScroll: true });
  };

  // renderFilters shows the filters set now: in the toolbar, which stays
  // as it is, and in the chips under it, which are drawn again with the
  // focus on the control it was on.
  const renderFilters = (data) => {
    // The saved view the list shows is lit; after a change to the filters
    // of the one picked last, Update puts the change in it.
    const lit = litView();
    if (lit) picked = lit.name;
    else if (!filtering(f)) picked = null;
    // Filters saved already need no name.
    if (lit || !filtering(f)) naming = false;
    const base = !lit && saved.find((s) => s.name === picked);
    listed = data;
    if (document.activeElement !== search) search.value = f.q;
    labels.update(data.labels, f.labels, f.notLabels);
    authors.update(data.authors.map((name) => ({ name })), f.authors, f.notAuthors);
    effort.update();
    more.update();
    sort.update();
    group.classList.toggle('on', !prefs.flat);
    group.setAttribute('aria-pressed', String(!prefs.flat));
    keepFocus(chips, () => drawChips(data, lit, base));
  };
  const drawChips = (data, lit, base) => {
    const known = new Map(data.labels.map((l) => [l.name, l]));
    // Moving a text box in the DOM drops its focus: give it back.
    const focused = chips.contains(document.activeElement) && document.activeElement.type === 'text' && document.activeElement;
    const range = focused && [focused.selectionStart, focused.selectionEnd];
    chips.hidden = !filtering(f);
    chips.replaceChildren(...[
      f.statuses.map((s) => statusChip(s, () => apply({ ...f, statuses: f.statuses.filter((x) => x !== s) }))),
      f.labels.map((name) => labelChip(known.get(name) || { name }, { onclick: () => pickLabel(name, ''), title: `Stop filtering by ${name}`, remove: true })),
      f.notLabels.map((name) => labelChip(known.get(name) || { name },
        { prefix: 'not', onclick: () => pickLabel(name, ''), title: `Stop leaving out ${name}`, remove: true })),
      f.authors.map((name) => labelChip({ name }, { prefix: 'by', onclick: () => pickAuthor(name, ''), title: `Stop filtering by ${name}`, remove: true })),
      f.notAuthors.map((name) => labelChip({ name },
        { prefix: 'not by', onclick: () => pickAuthor(name, ''), title: `Stop leaving out ${name}`, remove: true })),
      !lit && !naming && el('button', { class: 'linkish save-filters', 'data-key': 'save', title: `Name these filters and keep them as a view of ${key}`, onclick: startNaming },
        'Save view…'),
      !lit && naming && nameForm,
      base && el('button', { class: 'linkish', 'data-key': 'update', title: `Save the filters set now in “${base.name}”`, onclick: () => update(base.name) },
        `Update “${base.name}”`),
      (naming || base) && saveError && el('span', { class: 'error', role: 'alert' }, saveError),
      el('button', { class: 'linkish', 'data-key': 'clear', onclick: () => apply(filtersFrom(new URLSearchParams())) }, 'Clear filters'),
    ].flat().filter(Boolean));
    if (focused) {
      focused.focus();
      focused.setSelectionRange(...range);
    }
  };
  // renderHead names the list after the view it shows, and says how many
  // pull requests it holds of how many open, how many of them the folded
  // sections hold and how many wait for an effort estimate.
  const renderHead = (data) => {
    const lit = litView();
    heading.textContent = lit ? lit.name : f.statuses.length > 1 ? 'Filtered' : STATUS_NAME[f.statuses[0]] || 'All open';
    const total = (statuses) => statuses.reduce((n, s) => n + (data.counts?.[s] || 0), 0);
    const folded = [...foldedStatuses(f)];
    const inFolded = total(folded);
    count.replaceChildren(...[
      narrowing(f) ? `${num(total(shownStatuses(f)))} of ${num(data.open)} open` : `${num(data.open)} open`,
      inFolded > 0 && el('span', {
        title: `In the folded sections, which the list leaves out: ${folded.map((s) => STATUS_NAME[s]).join(', ')}`,
      }, ` · ${num(inFolded)} folded`),
      data.unestimated.length > 0 && el('span', {
        title: [f.effort.length > 0
          ? 'dejadiff has no review effort estimate for them yet: the page syncs them, then lists the ones that match'
          : 'dejadiff has no review effort estimate for them yet: they come last while the page syncs them, then take their place',
        ...Object.entries(data.failed).map(([n, msg]) => `#${n}: ${msg}`)].join('\n'),
      }, ` · ${num(data.unestimated.length)} not estimated yet`,
      Object.keys(data.failed).length > 0 && el('span', { class: 'error' }, `, ${Object.keys(data.failed).length} failed to sync`)),
    ].filter(Boolean));
    headPager.replaceChildren(...pagerCompact(owner, repo, data, f));
  };

  // fold folds or unfolds the sections of statuses, the focus on the fold
  // button of the first.
  let focusKey = null;
  const fold = (statuses, folded) => {
    const set = new Set(Array.isArray(prefs.folded) ? prefs.folded : []);
    for (const s of statuses) {
      if (folded) set.add(s);
      else set.delete(s);
    }
    prefs.folded = STATUS_KEYS.filter((s) => set.has(s));
    local.set('dejadiff:folded', prefs.folded);
    const counts = v.page?.data.counts || {};
    const first = statuses.find((s) => counts[s] > 0) || statuses[0];
    pageNo = 1;
    focusKey = `sec:${first}`;
    history.replaceState(null, '', repoHash(owner, repo, f, pageNo));
    load(false);
  };
  // foldable tells whether the list has sections to fold, and says why not.
  const foldable = () => {
    if (prefs.flat) say('Sections show with Group by status');
    else if (shownStatuses(f).length < 2) say('Only one section is shown');
    else return true;
    return false;
  };
  // v.fold is za, zo and zc on the section of status, and v.foldAll zR and zM.
  v.fold = (status, how) => {
    if (!foldable() || !status) return;
    const folded = foldedStatuses(f).has(status);
    if (how === 'a' || (how === 'o') === folded) fold([status], !folded);
  };
  v.foldAll = (open) => {
    if (foldable()) fold(shownStatuses(f), !open);
  };

  // render draws a page of the list. The focus stays on the row it was on;
  // coming back from a pull request it goes to that one's row. When that row
  // left the page, opened and so now up to date, or moved by a sync, the
  // focus goes to the row now in its place, and the line says so. Opening a
  // pull request moves it only when it was updated or not opened yet, to
  // Not reviewed yet or Up to date, and only a view that lists that section
  // shows it there; any other one it took off the page left by a filter.
  const render = (page, refreshed = true) => {
    bar.hidden = false;
    renderFilters(page.data);
    renderHead(page.data);
    renderSaved();
    refreshing(!refreshed);
    body.classList.remove('stale');
    const at = document.activeElement;
    const held = body.contains(at) && at.matches('a.pr-title:focus-visible') && at.getAttribute('href');
    // A row's menu open while a refresh answers opens again on the new row.
    const opened = body.querySelector('details.picker[open] > summary')?.dataset.key;
    keepFocus(body, () => body.replaceChildren(...[
      inboxTable(owner, repo, page, f, { me: v.me, meError: v.meError, onLabel: toggleLabel, onFold: (s) => v.fold(s, 'a') }),
      pager(owner, repo, page.data, f),
      closedTable(page.data.closed, 'Closed, still tracked', true)].filter(Boolean)));
    const again = opened && body.querySelector(`details.picker > summary[data-key="${CSS.escape(opened)}"]`)?.parentElement;
    if (again) again.show ? again.show() : (again.open = true);
    // A section folded or unfolded takes the focus to its fold button.
    const folding = focusKey && body.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    const back = backTo && body.querySelector(`a.pr-title[href="${CSS.escape(backTo)}"]`);
    if (backTo) v.cameFrom = backTo;
    const gone = !folding && (backTo && !back ? backTo === lastRow && backTo : held && !body.contains(document.activeElement) && held);
    backTo = null;
    if (folding) {
      focusKey = null;
      focusItem(folding);
    } else if (back) {
      back.focus({ preventScroll: true });
    } else if (gone) {
      // Read before the focus moves: the row it lands on becomes the last.
      const opened = gone === v.cameFrom && lastRowOpens && shownStatuses(f).includes(lastRowOpens) && !f.updated;
      const rows = [...body.querySelectorAll('table.inbox a.pr-title')];
      rows[Math.min(lastRowIndex, rows.length - 1)]?.focus({ preventScroll: true });
      const n = gone.split('/').pop();
      say(opened ? `#${n} is now in ${STATUS_NAME[lastRowOpens]}` : `#${n} left this page`);
    }
    // A list drawn before GitHub answered may lack the matches yet.
    if (firstRow && (toFirstRow() || refreshed)) firstRow = false;
  };

  let seq = 0;
  const load = async (restoreScroll) => {
    loaded = true;
    const mine = ++seq;
    const live = () => view === v && mine === seq;
    // The query has what the page shows, the login and the sections, so a
    // page kept for one view is never drawn for another.
    const query = apiQuery(f, pageNo, v.me, v.teams);
    const pageKey = `${key}?${query}`;
    lastRepoPage = repoHash(owner, repo, f, pageNo);
    v.page = repoPages.get(pageKey);
    if (!v.page) {
      body.classList.add('stale');
      // GitHub can take seconds: draw at once what the server knows without
      // it. Which rows need a sync waits for GitHub's answer.
      const qs = new URLSearchParams(query);
      qs.set('offline', '1');
      const known = await api(`/repos/${owner}/${repo}/open?${qs}`).catch(() => null);
      if (!live()) return;
      if (known) {
        known.failed = {};
        v.page = { data: known, rows: new Map(known.prs.map((p) => [p.number, { sum: p, tracked: p.tracked || null, sync: null }])) };
      }
    }
    if (v.page) {
      render(v.page, false);
      if (restoreScroll) {
        window.scrollTo(0, v.page.scroll || 0);
        if (body.contains(document.activeElement)) (document.activeElement.closest('tr') || document.activeElement).scrollIntoView({ block: 'nearest' });
      }
    }

    let data;
    try {
      data = await api(`/repos/${owner}/${repo}/open?${query}`);
    } catch (err) {
      if (!live()) return;
      body.classList.remove('stale');
      refreshing(false);
      if (v.page) {
        body.prepend(errorBox(`Could not refresh the list from GitHub: ${err.message}`));
        return;
      }
      // Without GitHub the tracked pull requests are still on disk. The page
      // is named after the repository until a list names it.
      const tracked = await api('/prs').catch(() => []);
      if (live()) {
        heading.textContent ||= key;
        body.replaceChildren(...[errorBox(err.message),
          closedTable(tracked.filter((p) => p.owner === owner && p.repo === repo), 'Tracked pull requests', false)].filter(Boolean));
      }
      return;
    }
    if (!live()) return;
    data.failed = {}; // the sync errors of the unestimated pull requests, by number
    const page = {
      data,
      rows: new Map(data.prs.map((p) => [p.number, { sum: p, tracked: p.tracked || null, sync: needsSync(p) ? 'syncing' : null }])),
      scroll: window.scrollY,
    };
    v.page = page;
    repoPages.set(pageKey, page);
    render(page);
    // Tracked pull requests that left the open list but still say OPEN got
    // merged or closed; the unestimated ones wait for the effort filter, or
    // come last in a list sorted by effort, rows of this page among them.
    const numbers = [...new Set([
      ...data.prs.filter(needsSync).map((p) => p.number),
      ...data.closed.filter((p) => p.state === 'OPEN').map((p) => p.number),
      ...data.unestimated,
    ])].slice(0, 4 * PAGE_SIZE);
    if (!numbers.length) return;
    const sent = new Set(numbers);
    const waiting = new Set(data.unestimated);
    let relist = false;
    try {
      const res = await api(`/repos/${owner}/${repo}/sync`, { method: 'POST', body: { numbers } });
      for (const pr of res.prs) {
        const row = page.rows.get(pr.number);
        // A list sorted by effort placed a row by the estimate of the head
        // it had: one the sync moved takes its place on the next listing.
        const moved = effortSort(f) && Boolean(row?.tracked) && headOf(row.tracked) !== headOf(pr);
        relist ||= waiting.has(pr.number) || moved;
        if (row) Object.assign(row, { tracked: pr, sync: null });
        const i = data.closed.findIndex((c) => c.number === pr.number);
        if (i >= 0) data.closed[i] = pr;
      }
      for (const [n, msg] of Object.entries(res.errors)) {
        const row = page.rows.get(Number(n));
        if (row) row.sync = { error: msg };
        else if (waiting.has(Number(n))) data.failed[n] = msg;
      }
    } catch (err) {
      for (const [n, row] of page.rows) if (sent.has(n)) row.sync = { error: err.message };
      for (const n of waiting) if (sent.has(n)) data.failed[n] = err.message;
    }
    for (const row of page.rows.values()) if (row.sync === 'syncing') row.sync = null;
    if (!live()) return;
    render(page);
    // A sync stores a pull request only with its estimate: list the page
    // again to place the ones it sized, and the rows it moved, until none of
    // those waiting is left or a sync sizes and moves none of them.
    if (relist) load(false);
  };
  renderSaved();
  await load(true);
}

// needsSync tells whether a pull request as GitHub lists it, with what
// dejadiff tracked of it, needs a sync: it is new, moved, failed last time,
// has no review effort estimate yet or has a review of the user that moves
// the reviewed mark.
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

// TITLE_PREFIX is the ticket a title starts with, as "META-6065(sign-it):",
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

const avatarLetter = (login) => el('span', { class: 'avatar', 'aria-hidden': 'true' }, (login || '?').replace(/^app\//, '').charAt(0));

// A picture that does not load gives way to its letter. The diff draws the
// threads under its lines as HTML, which keeps no handler: one listener
// hears them all.
document.addEventListener('error', (e) => {
  if (e.target instanceof HTMLImageElement && e.target.matches('img.avatar')) e.target.replaceWith(avatarLetter(e.target.dataset.login));
}, true);

// REVIEW_MARKS are the shapes of reviewMark: a filled circle with a tick
// for a review of the head, its outline for a review of an earlier
// revision, an empty ring for none.
const REVIEW_MARKS = {
  done: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.75 8.25l2.25 2.25 4.25-4.5" fill="none" stroke="var(--bg)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>',
  stale: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 8.25l2 2 4-4.25" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  none: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25"/>',
};

// reviewMark tells, at the start of a row, whether you reviewed the pull
// request: at its head, at an earlier revision (pushed to since), or not at
// all. Your review is the revision marked reviewed in dejadiff or the commit
// of your latest review on GitHub that approved or requested changes, the
// later of them. A pull request of yours, which you do not review, has none.
function reviewMark(sum, tracked) {
  if (sum.status === 'mine') return el('span', { class: 'rv', role: 'img', 'aria-label': 'Your pull request', title: 'Your pull request' });
  const revs = tracked?.revisions || [];
  const at = (sha) => revs.findLastIndex((r) => r.sha === sha && !r.missing);
  const marks = [tracked?.reviewed, sum.review].filter(Boolean);
  const mark = marks.sort((a, b) => at(b) - at(a))[0];
  const rev = mark && revs[at(mark)];
  const [kind, text] = !mark ? ['none', 'You have not reviewed it']
    : mark === sum.headOid ? ['done', `You reviewed it${rev ? ` at r${rev.n}` : ''}, its latest revision`]
      : ['stale', `You reviewed ${rev ? `r${rev.n}` : 'an earlier revision'}; it was pushed to since`];
  // The HTML parser puts the drawing in SVG's namespace, which
  // createElement would not.
  return el('span', { class: `rv rv-${kind}`, role: 'img', 'aria-label': text, title: text,
    html: `<svg viewBox="0 0 16 16" aria-hidden="true">${REVIEW_MARKS[kind]}</svg>` });
}

// ROW_ICONS are the outlines of the counters of a row: a speech bubble for
// its review threads, sheets on one another for its stack.
const ROW_ICONS = {
  threads: '<path d="M2.75 3.25h10.5v7.5h-5.5l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  stack: '<path d="M8 2.25l5.75 2.9L8 8.05 2.25 5.15z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'
    + '<path d="M2.25 8.1L8 11l5.75-2.9M2.25 11L8 13.9l5.75-2.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
};

// counter is an icon with a figure after it, named whole in its title and
// to a screen reader; nothing when there is nothing to count.
const counter = (kind, text, title) => text && el('span', { class: `counter ${kind}`, role: 'img', 'aria-label': title, title,
  html: `<svg viewBox="0 0 16 16" aria-hidden="true">${ROW_ICONS[kind]}</svg>` }, el('span', { 'aria-hidden': 'true' }, text));

// ROW_LABELS is how many labels a row shows; the others wait in a menu.
const ROW_LABELS = 3;

// rowLabels shows a row's labels, each a filter: the first ROW_LABELS, then,
// when there are more, a "+N" button, as the stack's counter is, whose menu
// lists them all, so the ones the line would cut are a click away. Its
// panel is fixed to the window, out of the line, which clips.
function rowLabels(sum, labels, onLabel) {
  const chip = (l) => labelChip(l, { quiet: true, onclick: () => onLabel(l.name), title: `Filter by ${labelName(l.name)}`, tabindex: '-1' });
  if (labels.length <= ROW_LABELS) return labels.map(chip);
  const rest = labels.length - ROW_LABELS;
  const title = `${plural(labels.length, 'label')}: ${labels.map((l) => labelName(l.name)).join(', ')}`;
  const box = menu({
    cls: 'labels-menu',
    key: `labels:#${sum.number}`,
    title: `${title}. Click for all of them`,
    label: `${plural(rest, 'more label')}, ${title}`,
    summary: [`+${rest}`],
    panel: [el('div', { class: 'menu-head' }, `${plural(labels.length, 'label')}: click one to filter by it`),
      labels.map((l) => el('button', {
        class: 'menu-item label-item', type: 'button', style: labelColor(l), title: `Filter by ${labelName(l.name)}`,
        onclick: () => {
          box.open = false;
          onLabel(l.name);
        },
      }, el('span', { class: 'label-dot' }), labelText(l.name)))],
  });
  // As the labels on the line, it is no stop for Tab: Label ▾ reaches them.
  box.querySelector(':scope > summary').tabIndex = -1;
  return [...labels.slice(0, ROW_LABELS).map(chip), fixedPanel(box, 'left')];
}

// stackMenu is where a row stands in its stack, as "3/6" from the bottom,
// a menu that lists the pull requests of the stack, top first, as stacks
// are drawn, each a link to it; the row's own is marked. Its panel is fixed
// to the window, out of the row's cell, which clips.
function stackMenu(owner, repo, sum) {
  const stack = sum.stack || [];
  const at = stack.findIndex((m) => m.number === sum.number) + 1;
  if (at < 1) return null;
  const title = [`Stacked: ${at} of ${stack.length} from the bottom`, sum.stackedOn > 0 && `based on the branch of #${sum.stackedOn}`]
    .filter(Boolean).join(', ');
  const items = stack.map((m, i) => {
    const here = m.number === sum.number;
    return el('a', { class: `menu-item stack-item${here ? ' here' : ''}`, href: prHash({ owner, repo, number: m.number }), 'aria-current': here ? 'page' : null },
      el('span', { class: 'pos' }, String(i + 1)),
      el('span', { class: 'name' }, titleParts(m.title || `#${m.number}`)),
      m.draft && el('span', { class: 'muted' }, 'draft'),
      el('span', { class: 'n' }, `#${m.number}`));
  }).reverse();
  return fixedPanel(menu({
    cls: 'stack-menu',
    key: `stack:#${sum.number}`,
    title: `${title}. Click for its pull requests`,
    label: title,
    summary: [el('span', { class: 'counter stack', html: `<svg viewBox="0 0 16 16" aria-hidden="true">${ROW_ICONS.stack}</svg>` },
      el('span', { 'aria-hidden': 'true' }, `${at}/${stack.length}`))],
    panel: [el('div', { class: 'menu-head' }, `Stack of ${plural(stack.length, 'pull request')}, top first`), items],
  }), 'right');
}

// rowIcons are the counters of a row before its checks, each in a slot of
// its own width so they line up down the list: the review threads not
// resolved yet, then where it stands in its stack.
function rowIcons(owner, repo, sum) {
  const n = sum.unresolved || 0;
  return el('span', { class: 'icons' },
    el('span', { class: 'slot threads' }, n > 0 && counter('threads', num(n), plural(n, 'review thread') + ' not resolved')),
    el('span', { class: 'slot stack' }, stackMenu(owner, repo, sum)),
    el('span', { class: 'slot ci' }, ciIcon(sum.ci)));
}

// syncNote is what the line under a row's title says of its sync, when
// there is anything to say: that it is syncing or that its sync failed.
function syncNote(tracked, sync) {
  if (sync === 'syncing') return el('span', { class: 'syncing' }, 'syncing');
  const failed = sync?.error || tracked?.syncError;
  return failed ? el('span', { class: 'error', title: failed }, 'sync failed') : null;
}

// sizeText is the size of a revision without its generated files, which its
// title counts apart; all of it while the revision has no estimate.
function sizeText(r) {
  const e = r.effort;
  const all = `All told +${num(r.additions)} −${num(r.deletions)} in ${plural(r.files, 'file')}`;
  const [add, del] = e ? [e.additions, e.deletions + (e.deletedLines || 0)] : [r.additions, r.deletions];
  const generated = e?.generated || 0;
  return el('span', { title: all + (generated > 0 ? `, ${plural(generated, 'generated file')} with ${lines(e.generatedLines)} among them` : '') },
    el('span', { class: add ? 'add' : 'add zero' }, `+${num(add)}`), ' ', el('span', { class: del ? 'del' : 'del zero' }, `−${num(del)}`));
}

// effortCell is the review effort of a row: of its latest revision or, with
// sinceOn, of what is left since your review.
function effortCell(sum, tracked, sinceOn) {
  if (sinceOn && tracked?.reviewed) {
    if (tracked.reviewed === sum.headOid) return el('span', { class: 'muted', title: 'Nothing left since your review' }, '—');
    if (sinceHolds(tracked)) return effortChip(tracked.sinceReview, 'what changed since your review', { cls: 'effort', lead: 'Left since your review: ', level: true });
  }
  const sized = (tracked?.revisions || []).findLast((r) => !r.missing);
  if (!sized?.effort?.level) return el('span', { class: 'muted', title: sized ? NO_ESTIMATE : null }, '—');
  return effortChip(sized.effort, `r${sized.n} against its base`, { cls: 'effort', level: true });
}

// opensTo is the section opening a pull request moves it to from the one
// the server said, or '' when it stays: one never reviewed waits for its
// review, one reviewed at the head is up to date (prStatus in server.go).
const opensTo = (sum, tracked) => (['updated', 'unopened'].includes(sum.status) ? (tracked?.reviewed ? 'seen' : 'unreviewed') : '');

// inboxRow is a row of the list. Its section stays the one the server
// said; a pull request opened since only takes the mark of the one it
// moves to, until the list moves it.
// It leaves out the labels the list is filtered by, kept, which every row
// would repeat.
function inboxRow(owner, repo, { sum, tracked, sync, seenNow }, { sinceOn, onLabel, kept }) {
  const href = prHash({ owner, repo, number: sum.number });
  const glyph = (seenNow && opensTo(sum, tracked)) || sum.status;
  const sized = (tracked?.revisions || []).findLast((r) => !r.missing);
  const latest = tracked?.revisions?.at(-1);
  const statusLine = tracked?.reviewed && tracked.reviewed !== sum.headOid ? 'Pushed after the revision you marked reviewed'
    : seenTitle(tracked, seenState(tracked, sum.headOid, sum.forcePushes));
  const asksWhy = sum.asks && (sum.asks === 'me' ? 'GitHub waits for your review' : `GitHub waits for a review of @${sum.asks}, a team you are in`);
  return el('tr', {
    class: `row st-${sum.status}${UNREAD.has(glyph) ? ' unread' : ''}`,
    'data-opens': opensTo(sum, tracked) || null,
    // A click on the row opens it, unless it lands on a control or selects text.
    onclick: (e) => {
      if (e.target.closest('a, button, details') || String(getSelection())) return;
      location.hash = href;
    },
  },
  // The first column says whether you reviewed it; its section says its
  // status, and so does the title's tooltip.
  el('td', { class: 'c-st' }, reviewMark(sum, tracked)),
  // The title has a line of its own; under it, after who opened it, its
  // number, whose review it waits for and its labels. The author's picture
  // stands before both.
  el('td', { class: 'c-title' }, el('div', { class: 't' },
    avatar(sum.author),
    el('div', { class: 'lines' },
      el('a', { class: 'pr-title', href, title: [sum.title, `${STATUS_NAME[glyph]}: ${statusLine}`, asksWhy].filter(Boolean).join('\n'), 'data-key': `#${sum.number}` }, titleParts(sum.title)),
      // The line under the title is clipped whole at its end. Its links are
      // no stops for Tab: a clipped one would take the focus out of sight,
      // and Label ▾ and the stack strip reach them.
      el('span', { class: 'extras' },
        el('span', { class: 'by', title: `Opened by ${sum.author || 'ghost'}` }, sum.author || 'ghost'),
        el('span', { class: 'n' }, `#${sum.number}`),
        syncNote(tracked, sync),
        // Whose review it waits for, of yours, first of all, which the
        // sections Needs your review and Needs your teams' review tell, and
        // the team's name, which they do not.
        sum.asks && !(sum.asks === 'me' && glyph === 'review') && el('span', { class: `asks${sum.asks === 'me' ? ' me' : ''}`, title: asksWhy }, sum.asks === 'me' ? 'asks you' : `asks @${sum.asks.split('/').pop()}`),
      // A draft says so after its number, a muted word, where neither its
      // section nor its mark does: a pill before the title would start
      // that title off the edge of the others.
      sum.draft && glyph !== 'draft' && (prefs.flat || sum.status === 'mine') && el('span', {}, 'draft'),
      rowLabels(sum, (sum.labels || []).filter((l) => !kept.has(l.name.toLowerCase())), onLabel))))),
  el('td', { class: 'c-icons' }, rowIcons(owner, repo, sum)),
  el('td', { class: 'c-effort' }, effortCell(sum, tracked, sinceOn)),
  el('td', { class: 'c-size' }, sized ? sizeText(sized) : el('span', { class: 'muted' }, '—')),
  el('td', {
    class: 'c-when',
    title: [`Updated ${when(sum.updatedAt)}`, latest?.at && `last push ${when(latest.at)}`, tracked?.syncedAt && `synced ${when(tracked.syncedAt)}`]
      .filter(Boolean).join(' · '),
  }, shortAge(sum.updatedAt)));
}

// INBOX_COLUMNS are the class, the heading and, for a column headed by no
// word, the name a screen reader gives it.
const INBOX_COLUMNS = [['c-st', '', 'Your review'], ['c-title', 'Pull request'], ['c-icons', '', 'Review threads, stack and checks'],
  ['c-effort', 'Effort'], ['c-size', 'Size'], ['c-when', 'Updated']];

// inboxTable lays out a page of the list. Grouped by status, with two
// sections shown or more, each section that has pull requests comes under
// its header, in section order, its first rows and, when it has more, a link
// to it alone; a folded one is its header alone. Else the rows come in the
// sort's order, without headers. Every row keeps its glyph.
function inboxTable(owner, repo, page, f, { me, meError, onLabel, onFold }) {
  const { data } = page;
  const rows = [...page.rows.values()];
  const counts = data.counts || {};
  const shown = shownStatuses(f);
  const folded = foldedStatuses(f);
  const sections = grouped(f);
  const foldedLeft = sections && shown.some((s) => folded.has(s) && counts[s] > 0);
  if (!rows.length && !foldedLeft) {
    const empty = (...text) => el('div', { class: 'empty' }, text);
    if (data.open === 0) return empty(`No open pull requests in ${owner}/${repo}.`);
    if (f.statuses.join() === 'mine' && !me) {
      return empty(`Who you are on GitHub is not known, so dejadiff cannot tell your pull requests: ${meError || 'GitHub has not said yet'}`);
    }
    if (f.statuses.length === 1 && !narrowing({ ...f, statuses: [] })) return empty(statusEmpty(f.statuses[0]));
    // Clear filters is in the row of chips above, whenever filters are set.
    return empty('No open pull request matches these filters.');
  }
  const sinceOn = f.sinceReview && (f.effort.length > 0 || effortSort(f));
  // The filters match a label in any case, as GitHub does: so do the rows.
  const kept = new Set(f.labels.map((l) => l.toLowerCase()));
  const tbodies = [];
  let into = null;
  // head starts the section of a status: open, with its rows to come, or
  // folded, a header alone that unfolds it on a click.
  const head = (s, open) => {
    // What the status means follows the count, the sentence the row's
    // glyph says in its own; on a narrow window, where it has no room, it
    // is the name's title.
    const why = statusWhy(s, me);
    const fold = el('button', {
      class: 'sec-fold ctl',
      type: 'button',
      'data-key': `sec:${s}`,
      'aria-expanded': String(open),
      'aria-label': `${open ? 'Fold' : 'Unfold'} ${STATUS_NAME[s]}, ${num(counts[s] || 0)}`,
      title: 'Fold or unfold this section (za)',
      onclick: (e) => {
        e.stopPropagation();
        onFold(s);
      },
    }, el('span', { class: 'chevron', 'aria-hidden': 'true' }));
    // Each section is a card of its own: a row of no content parts it from
    // the one before, which no margin of a table's rows could.
    into = el('tbody', { class: `sec${open ? '' : ' folded'}`, 'data-status': s },
      tbodies.length > 0 && el('tr', { class: 'sec-gap', 'aria-hidden': 'true' }, el('td', { colspan: INBOX_COLUMNS.length })),
      el('tr', { class: `sec-head${open ? '' : ' folded'}`, onclick: open ? null : () => onFold(s) },
        el('th', { colspan: INBOX_COLUMNS.length, scope: 'rowgroup' }, el('div', { class: 'sec-line' },
          fold, el('span', { class: 'sec-name', title: `${why[0].toUpperCase()}${why.slice(1)}`, 'aria-description': why }, STATUS_NAME[s]),
          el('span', { class: 'sec-count' }, num(counts[s] || 0)),
          el('span', { class: 'sec-why', 'aria-hidden': 'true' }, why)))));
    tbodies.push(into);
  };
  const draw = (row) => into.append(inboxRow(owner, repo, row, { sinceOn, onLabel, kept }));
  if (!sections) {
    into = el('tbody', {});
    tbodies.push(into);
    rows.forEach(draw);
  }
  for (const s of sections ? shown : []) {
    if (!counts[s]) continue;
    head(s, !folded.has(s));
    if (folded.has(s)) continue;
    const mine = rows.filter((row) => row.sum.status === s);
    mine.forEach(draw);
    if (counts[s] > mine.length) {
      into.append(el('tr', { class: 'sec-more' }, el('td', { colspan: INBOX_COLUMNS.length },
        el('a', { href: repoHash(owner, repo, { ...f, statuses: [s] }, 1), 'data-key': `more:${s}` },
          `Show all ${num(counts[s])} in ${STATUS_NAME[s]}`, el('span', { 'aria-hidden': 'true' }, ' →')))));
    }
  }
  return el('table', { class: `prs inbox${prefs.flat ? ' flat' : ''}` },
    el('thead', {}, el('tr', {}, INBOX_COLUMNS.map(([c, h, name]) => el('th', { class: c, scope: 'col', 'aria-label': name || null }, h)))),
    tbodies);
}

// rowsShown says which rows of how many the page shows, in the same words
// at the head of the list and at its foot.
function rowsShown(data) {
  const from = (data.page - 1) * PAGE_SIZE + 1;
  return `${num(from)}–${num(from + data.prs.length - 1)} of ${num(data.total)}`;
}

// pager links the pages of the list; ]] and [[ follow the links rel names.
function pager(owner, repo, data, f) {
  if (data.pages <= 1) return null;
  const link = (p, label, rel, title) => (p < 1 || p > data.pages || p === data.page
    ? el('span', { class: `btn small ctl${p === data.page && !label ? ' on' : ' disabled'}` }, label || String(p))
    : el('a', { class: 'btn small ctl', href: repoHash(owner, repo, f, p), rel, title }, label || String(p)));
  const pages = Array.from({ length: data.pages }, (_, i) => link(i + 1));
  return el('nav', { class: 'pager', 'aria-label': 'Pages' },
    el('span', { class: 'muted small' }, rowsShown(data)),
    el('span', { class: 'spacer' }),
    link(data.page - 1, '‹ Prev', 'prev', 'Previous page ([[)'), pages, link(data.page + 1, 'Next ›', 'next', 'Next page (]])'));
}

// pagerCompact says which rows of how many the page shows, with the pages
// before and after it, at the head of the list. A list on one page is said
// whole by the head's count, as the foot's pager leaves it too.
function pagerCompact(owner, repo, data, f) {
  if (!data.prs.length || data.pages <= 1) return [];
  const link = (p, text, rel, title) => (p < 1 || p > data.pages
    ? el('span', { class: 'btn small ctl disabled', 'aria-hidden': 'true' }, text)
    : el('a', { class: 'btn small ctl', href: repoHash(owner, repo, f, p), rel, title, 'aria-label': title }, text));
  return [el('span', { class: 'muted small' }, rowsShown(data)),
    link(data.page - 1, '‹', 'prev', 'Previous page ([[)'), link(data.page + 1, '›', 'next', 'Next page (]])')];
}

// closedTable lists tracked pull requests that are no longer open, each
// with a button that stops tracking it. Under the list they fold away, as
// the browser remembers; alone, without a list, they show under title.
function closedTable(closed, title, folds) {
  if (!closed.length) return null;
  const rows = closed.map((pr) => {
    const remove = el('button', {
      class: 'btn small ctl',
      type: 'button',
      title: `Stop tracking #${pr.number}`,
      onclick: async () => {
        // A merged pull request is done with: it goes at once. A closed
        // one may still be opened again, so that asks first.
        if (pr.state !== 'MERGED' && !confirm(`Stop tracking ${pr.owner}/${pr.repo}#${pr.number}? dejadiff forgets its review marks and review comments not posted yet.`)) return;
        try {
          await api(prPath(pr), { method: 'DELETE' });
          // The repository's other pages kept still list it.
          for (const k of repoPages.keys()) if (k.startsWith(`${pr.owner}/${pr.repo}?`)) repoPages.delete(k);
          route();
        } catch (err) {
          alert(err.message);
        }
      },
    }, 'Remove');
    // Its state is a dot of its colour where the list's rows have their
    // glyph, so that the titles start where theirs do, and a word before
    // its revisions, which a long title does not push out of a phone's row.
    const state = stateOf(pr);
    const n = (pr.revisions || []).length;
    return el('tr', { class: 'row' },
      el('td', { class: 'c-st' }, el('span', { class: `state-dot state-${state}`, 'aria-hidden': 'true' })),
      el('td', { class: 'c-title' }, el('div', { class: 't' },
        avatar(pr.author),
        el('div', { class: 'lines' },
          el('a', { class: 'pr-title', href: prHash(pr), title: pr.title, 'data-key': `#${pr.number}` }, titleParts(pr.title || '(untitled)')),
          el('span', { class: 'extras' }, el('span', { class: 'by' }, pr.author || 'ghost'), el('span', { class: 'n' }, `#${pr.number}`))))),
      el('td', { class: 'c-rev', title: plural(n, 'revision') }, `${state} · r${n}`),
      el('td', { class: 'c-act' }, remove));
  });
  const table = el('table', { class: 'prs closed-prs' }, el('tbody', {}, rows));
  if (!folds) return el('section', { class: 'closed' }, el('h2', {}, title), table);
  const box = el('details', {
    open: prefs.closedOpen,
    ontoggle: () => {
      prefs.closedOpen = box.open;
      local.set('dejadiff:closed-open', box.open);
    },
  }, el('summary', { 'data-key': 'closed' }, el('span', { class: 'sec-fold ctl' }, el('span', { class: 'chevron', 'aria-hidden': 'true' })),
    el('span', { class: 'sec-name' }, title), el('span', { class: 'sec-count' }, num(closed.length))), table);
  return el('section', { class: 'closed' }, box);
}

// ---------- pull request page ----------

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
    // The Comments tab tells your threads once it knows you.
    if (current === page && page.threadPanel) renderThreadPanel(page);
    if (current === page && page.blind) load(page, true);
  });
  const listHash = lastRepoPage?.startsWith(`#/r/${owner}/${repo}?`) ? lastRepoPage : `#/r/${owner}/${repo}`;
  // The title after the number shows once the header has scrolled away
  // (watchTitle); the header fills it in.
  page.crumbTitle = el('span', { class: 'crumb-title' });
  page.crumbStatus = el('button', {
    type: 'button',
    class: 'crumb-status',
    onclick: () => window.scrollTo({ top: 0 }),
  });
  crumb.replaceChildren(el('a', { href: listHash, title: 'Back to the open pull requests (-)' }, `${owner}/${repo}`),
    el('span', { class: 'sep', 'aria-hidden': 'true' }, ' / '), el('span', {}, `#${number}`, page.crumbTitle), page.crumbStatus);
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
  // What you had seen before this visit, which the Compare menu's "Since you
  // last looked" goes from: the visit marks the head seen.
  page.lastSeen = page.pr.seen;
  renderPage(page);
  showSelection();
  loadThreads(page);
  loadReviewers(page);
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
  for (const [k, page] of repoPages) {
    if (!k.startsWith(`${marked.owner}/${marked.repo}?`)) continue;
    const row = page.rows.get(marked.number);
    if (row) row.tracked = marked;
    if (row && opensTo(row.sum, marked)) row.seenNow = true;
    const i = page.data.closed.findIndex((c) => c.number === marked.number);
    if (i >= 0) page.data.closed[i] = marked;
  }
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
  page.threadPanel = el('div', { class: 'thread-panel', id: 'side-threads', role: 'tabpanel', 'aria-labelledby': 'side-tab-threads', hidden: true });
  // Where the column stands above the diff, below 900px, it starts folded
  // to its row of tabs, so the first screen shows a change: h or a tab
  // opens it, and a file, a revision or a commit picked from it with a
  // click, or l, folds it again (openPR). Beside the diff the fold changes
  // nothing (style.css).
  page.side = el('aside', { class: 'sidebar pr-side folded' }, page.sideTabs, page.tree, page.timeline, page.threadPanel);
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
  page.activity = el('aside', { class: 'pr-activity', 'aria-label': 'Activity', hidden: prefs.activityHidden });
  page.actReviewers = null;
  page.shown = null;
  app.replaceChildren(page.header, page.stackStrip, page.revStrip,
    el('div', { class: 'layout' }, page.side, el('div', { class: 'main' }, page.bar, page.desc, page.content), page.activity));
  barSize.disconnect();
  barSize.observe(page.bar);
  renderHeader(page);
  renderDescription(page);
  renderActivity(page);
}

// clampBox cuts a long text to limit pixels under a fade, with a button
// that shows it all; a text up to a few lines longer stays whole. It
// measures the text drawn: one out of sight, in a folded card or a hidden
// column, stays whole until it is measured again, when it shows.
function clampBox(box, limit = box.closest('.pr-activity') ? 200 : 320) {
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

// DESC_VIEWED keeps, for each pull request whose description was marked
// Viewed, a hash of the Markdown it was: one edited since shows again.
// The latest DESC_KEPT of them are kept.
const DESC_VIEWED = 'dejadiff:desc-viewed';
const DESC_KEPT = 200;
const textHash = (t) => {
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};
// descViewed tells whether the description was marked Viewed as it is; until
// it is read, whether it was marked at all, so that it is drawn folded from
// the start rather than folding when it comes.
const descViewed = (page) => {
  const mark = local.get(DESC_VIEWED, {})[page.key];
  return page.conversation ? mark === textHash(page.conversation.body || '') : mark !== undefined;
};
function setDescViewed(page, on) {
  const all = local.get(DESC_VIEWED, {});
  delete all[page.key];
  if (on) all[page.key] = textHash(page.conversation?.body || '');
  for (const k of Object.keys(all).slice(0, -DESC_KEPT)) delete all[k];
  local.set(DESC_VIEWED, Object.keys(all).length ? all : null);
}

// renderDescription draws the description of the pull request over the
// diff, a card of its own, as a document rather than a file: its header
// names it, who wrote it and when, with a link to GitHub, where it is
// edited, and Viewed, which folds it until it changes; a click elsewhere
// on the header folds or unfolds it. Its text is GitHub's rendering, set
// larger than the diff's, a long one cut short until asked for.
function renderDescription(page) {
  const conv = page.conversation;
  const author = conv?.author || page.pr.author;
  const text = !conv ? el('p', { class: 'muted' }, 'Loading the description…')
    : conv.error && conv.bodyHTML == null ? el('p', { class: 'error' }, `Could not read the description from GitHub: ${conv.error}`)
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
    disabled: !conv,
    onchange: () => {
      setDescViewed(page, box.checked);
      fold(box.checked);
    },
  });
  box.checked = viewed;
  card.append(
    el('div', {
      class: 'desc-head',
      onclick: (e) => !e.target.closest('a, button, label, input') && fold(!card.classList.contains('folded')),
    },
    toggle,
    el('span', { class: 'desc-icon', 'aria-hidden': 'true', html: '<svg viewBox="0 0 16 16"><path d="M4 1.75h5.5L12.25 4.5v9.75H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 7.25h4.25M6 9.5h4.25M6 11.75h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>' }),
    el('h2', { class: 'desc-title' }, 'Description'),
    conv?.createdAt && el('span', { class: 'desc-by' }, avatar(author), el('b', {}, author), ' opened ',
      el('span', { title: when(conv.createdAt) }, ago(conv.createdAt))),
    el('span', { class: 'spacer' }),
    el('a', { class: 'gh', href: page.pr.url, target: '_blank', rel: 'noopener', title: 'The pull request on GitHub, where its description is edited' }, 'GitHub ↗'),
    el('label', { class: 'viewed', title: 'Fold the description until it changes' }, box, 'Viewed')),
    el('div', { class: 'pr-desc-body' }, text));
  keepFocus(page.desc, () => page.desc.replaceChildren(card));
  if (!viewed && text.matches('.clampable')) clampBox(text);
}

// REVIEW_WORDS are what a review did, in the activity column.
const REVIEW_WORDS = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'reviewed', DISMISSED: 'review dismissed' };

// face is a picture with the glyph of a verdict on its corner, as the
// reviewers have it, or the picture alone.
function face(login, result, glyph) {
  return el('span', { class: `face checks-${result || 'none'}` }, avatar(login), glyph && el('span', { class: 'ci', 'aria-hidden': 'true' }, glyph));
}

// activityItem is an entry of the activity column: a line of who did what
// and when, and under it what they wrote, cut short when long. An app's
// entry folds to its line.
function activityItem({ who, pic, what, at, url, body, bot, cls = '' }) {
  const head = el('div', { class: 'act-line' }, pic,
    el('span', { class: 'act-what' }, el('b', {}, who || 'ghost'), ' ', what,
      bot && el('span', { class: 'tag bot', title: 'An app wrote it' }, 'bot')),
    el('span', { class: 'act-when', title: when(at) }, shortAge(at)),
    url && el('a', { class: 'gh', href: url, target: '_blank', rel: 'noopener', title: 'See it on GitHub', 'aria-label': 'See it on GitHub' }, '↗'));
  const text = body && el('div', { class: 'md clampable' }, safeHTML(body));
  if (bot && text) {
    return el('li', { class: `act-item card bot ${cls}` }, el('details', { ontoggle: (e) => e.target.open && clampBox(text) },
      el('summary', {}, head), el('div', { class: 'act-body' }, text)));
  }
  return el('li', { class: `act-item${text ? ' card' : ''} ${cls}` }, head, text && el('div', { class: 'act-body' }, text));
}

// renderActivity draws the activity column, whole or one part of it: who
// reviewed it and who GitHub waits for, then what happened, latest first:
// the comments and the reviews, the pushes, each a link to its diff, and
// the opening. The apps' entries fold, and go when the view hides their
// threads.
function renderActivity(page, part) {
  if (!page.activity) return;
  if (!page.actReviewers) {
    page.actReviewers = el('section', { class: 'act-section act-reviewers-section' });
    page.actTimeline = el('section', { class: 'act-section' });
    page.activity.replaceChildren(el('div', { class: 'act-head' }, el('h2', {}, 'Activity'),
      el('button', {
        class: 'icon-btn',
        type: 'button',
        'data-key': 'activity-close',
        title: 'Hide the activity column',
        'aria-label': 'Hide the activity column',
        onclick: () => setActivity(page, false),
      }, '×')), page.actReviewers, page.actTimeline);
  }
  if (part !== 'timeline') {
    const list = page.reviewers?.list;
    keepFocus(page.actReviewers, () => page.actReviewers.replaceChildren(el('h3', {}, 'Reviewers'),
      !list ? el('p', { class: 'muted' }, page.reviewers?.error ? `Could not read them: ${page.reviewers.error}` : 'Loading…')
        : list.length === 0 ? el('p', { class: 'muted' }, 'No reviewers yet')
          : el('ul', { class: 'act-reviewers' }, list.map((r) => el('li', {}, reviewerChip(page, r),
            el('span', { class: 'muted' }, r.requested ? 'waiting' : REVIEW_WORDS[r.state] || ''))))));
  }
  if (part === 'reviewers') return;
  const { pr } = page;
  const conv = page.conversation;
  const revs = pr.revisions || [];
  const items = [];
  if (conv?.createdAt) {
    items.push({ at: conv.createdAt, node: activityItem({ who: conv.author || pr.author, pic: face(conv.author || pr.author), what: 'opened it', at: conv.createdAt, cls: 'opened' }) });
  }
  revs.forEach((r, j) => {
    if (!r.at) return;
    const from = j > 0 ? revs[j - 1].n : 'base';
    const mark = r.sha === pr.reviewed && reviewedTag();
    items.push({ at: r.at, node: el('li', { class: `act-item push kind-${r.kind}`, 'data-sha': r.sha },
      el('span', { class: 'push-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'act-what' }, el('b', {}, r.actor || pr.author || 'ghost'), r.kind === 'force-push' ? ' force-pushed ' : ' pushed ',
        el('a', { href: prHash(pr, { from, to: r.n }), title: `Show what r${r.n} changed` }, `r${r.n}`), mark),
      el('span', { class: 'act-when', title: when(r.at) }, shortAge(r.at))) });
  });
  for (const e of conv?.events || []) {
    if (e.bot && !prefs.bots) continue;
    const verdict = e.kind === 'review' ? VERDICTS[e.state] : null;
    const rev = e.commit && revs.find((v) => v.sha === e.commit);
    const what = e.kind === 'comment' ? 'commented'
      : [el('span', { class: `act-verdict checks-${verdict?.[2] || 'skip'}` }, REVIEW_WORDS[e.state] || 'reviewed'), rev && ` r${rev.n}`];
    items.push({ at: e.at, key: e.url, node: activityItem({ who: e.author, pic: face(e.author, verdict?.[2], verdict?.[1]), what, at: e.at, url: e.url, body: e.bodyHTML, bot: e.bot }) });
  }
  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  keepFocus(page.actTimeline, () => page.actTimeline.replaceChildren(...[el('h3', {}, 'Timeline'),
    conv?.error && el('p', { class: 'error' }, `Could not read the conversation from GitHub: ${conv.error}`),
    !conv && el('p', { class: 'muted' }, 'Loading…'),
    el('ol', { class: 'act-list' }, items.map((i) => i.node)),
    conv?.more > 0 && el('a', { class: 'act-more', href: pr.url, target: '_blank', rel: 'noopener' },
      `${plural(conv.more, 'older comment or review', 'older comments and reviews')} on GitHub ↗`)].filter(Boolean)));
  page.actTimeline.querySelectorAll('.act-item:not(.bot) .clampable').forEach((b) => clampBox(b));
}

// setActivity shows or hides the activity column, as the browser remembers.
function setActivity(page, on) {
  prefs.activityHidden = !on;
  local.set('dejadiff:activity-hidden', prefs.activityHidden);
  page.activity.hidden = !on;
  const toggle = page.header.querySelector('.act-toggle');
  toggle?.setAttribute('aria-pressed', String(on));
  toggle?.classList.toggle('on', on);
  // Texts drawn while it was hidden measure now.
  if (on) page.activity.querySelectorAll('.act-item:not(.bot) .clampable').forEach((b) => clampBox(b));
  if (on) page.activity.querySelector('button')?.focus();
  else page.header.querySelector('.act-toggle')?.focus();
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
    el('p', { class: 'menu-note', title: when(pr.syncedAt) }, syncing ? 'syncing…' : `synced ${ago(pr.syncedAt)}`)],
  });
  // The note says how long ago the sync was when the menu opens, not when
  // the header was drawn.
  actions.addEventListener('toggle', () => {
    if (actions.open) showSyncNote(page, actions);
    else if (page.headStale) renderHeader(page);
  });
  keepFocus(page.header, () => page.header.replaceChildren(el('header', { class: 'pr-header' },
    el('div', { class: 'pr-title' },
      el('span', { class: `state state-${state}` }, state),
      checksToggle(page),
      el('h1', { title: pr.title }, titleParts(pr.title), el('span', { class: 'num' }, ` #${pr.number}`)),
      el('button', {
        class: `btn small ctl act-toggle${prefs.activityHidden ? '' : ' on'}`,
        type: 'button',
        'data-key': 'activity',
        'aria-pressed': String(!prefs.activityHidden),
        title: 'Show or hide the activity column: reviewers, comments and pushes',
        onclick: () => setActivity(page, prefs.activityHidden),
      }, el('span', { class: 'ico', 'aria-hidden': 'true', html: '<svg viewBox="0 0 16 16"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10 3v10" stroke="currentColor" stroke-width="1.4"/></svg>' }), 'Activity'),
      el('a', { class: 'btn small ctl', href: pr.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub ↗'),
      actions),
    el('div', { class: 'pr-sub' }, el('div', {},
      el('span', { class: 'by' }, avatar(pr.author), el('b', {}, pr.author || 'ghost')),
      // Its branch into the base, as an arrow; the words are read out.
      el('span', { class: 'branches', title: `${pr.author || 'ghost'} wants to merge ${pr.headRef} into ${pr.baseRef}` },
        el('code', { class: 'branch' }, pr.headRef), el('span', { class: 'into', 'aria-label': 'into' }, ' → '), el('code', { class: 'branch' }, pr.baseRef)),
      // The Revisions tab counts the revisions: the line says only how
      // many of them rewrote the branch.
      el('span', { title: plural(revs.length, 'revision') }, plural(forced, 'force push', 'force pushes')),
      // A review posted is done, and done recedes: a fact of the line, with
      // its link, rather than a box over the diff.
      page.posted && el('span', {}, 'Review posted, ', el('a', { href: page.posted, target: '_blank', rel: 'noopener' }, 'see it on GitHub ↗')),
      pr.labels?.length > 0 && el('span', { class: 'labels' }, pr.labels.map((l) => labelChip(l, { quiet: true })))),
      reviewersLine(page)),
    page.checksOpen && checksPanel(page),
    pr.syncError && el('div', { class: 'warn' }, `Last sync failed: ${pr.syncError}`),
    page.viewedErrors?.size > 0 && el('div', { class: 'warn' }, `Could not read Viewed from GitHub: ${
      [...page.viewedErrors].map(([n, msg]) => (n === pr.number ? msg : `#${n}: ${msg}`)).join('; ')}`),
    page.threads?.error && el('div', { class: 'warn' }, `Could not read the review threads from GitHub: ${page.threads.error}`),
    page.reviewers?.error && el('div', { class: 'warn' }, `Could not read the reviewers from GitHub: ${page.reviewers.error}`),
    pendingOnGitHub(page) && el('div', { class: 'warn' },
      'You have a review pending on GitHub: dejadiff can’t post yours until you submit or discard that one there.'))));
  watchTitle(page);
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
// dropped; the top bar's height is read then, and again by setStyle, since a
// style changes it. Once
// the page goes, its title leaves the document and the watch ends itself.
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
  // The timeline's pushes and reviewed tag come from the pull request, not
  // the conversation, which may not change with them. Only new pushes draw
  // it again, which folds the comments the reader unfolded in it.
  if (JSON.stringify(page.pr.revisions) !== pushes) renderActivity(page, 'timeline');
  else showReviewedTag(page);
  const shown = page.shown;
  showSelection();
  // What a diff takes of review comments goes by the head and its base: a
  // new one draws the diff shown again, when it stays the one shown.
  if (reviewKey(page.pr) !== head && page.shown === shown) load(page, true);
  loadStack(page);
}

async function markReviewed(page, sha) {
  try {
    page.pr = await api(prPath(page.pr) + '/reviewed', { method: 'POST', body: { sha } });
    showMark(page);
  } catch (err) {
    alert(err.message);
  }
}

// showReviewedTag moves the Activity timeline's reviewed tag to the push of
// the revision page.pr has marked reviewed, leaving the rest of the timeline,
// and the comments the reader unfolded in it, as they are.
function showReviewedTag(page) {
  for (const li of page.actTimeline?.querySelectorAll('.act-item.push') || []) {
    li.querySelector('.tag.reviewed')?.remove();
    if (li.dataset.sha === page.pr.reviewed) li.querySelector('.act-what').append(reviewedTag());
  }
}

function reviewedTag() {
  return el('span', { class: 'tag reviewed', title: 'The revision you marked reviewed' }, 'reviewed');
}

// showMark draws the page again for the revision page.pr has marked reviewed,
// the Activity timeline's reviewed tag with it.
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
  const tab = q.get('tab') === 'commits' && from !== 'base' ? 'commits' : 'files';
  return { from: from === 'base' ? 'base' : Number(from), to, tab };
}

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
  // A stack has no review threads of its own: its column has no Comments.
  let shown = sel.stack && prefs.sideTab === 'threads' ? 'files' : prefs.sideTab;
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
      : tab('revs', 'Revisions', (pr.revisions || []).length, 'Every push of the pull request (gt)'),
    !sel.stack && tab('threads', 'Comments', threadsOf(page).filter((t) => !t.resolved).length || null,
      'The review threads of the pull request, the open ones first, to filter and go to (gt)')].filter(Boolean)));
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
  page.threadPanel.hidden = id !== 'threads';
  if (id === 'threads') renderThreadPanel(page);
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
  const commitItem = (c) => {
    const same = prevShas.has(c.sha);
    return el('li', {}, el('a', {
      class: [same && 'same', sel.commit === c.sha && sel.rev === r.n && 'current'].filter(Boolean).join(' '),
      href: prHash(pr, { commit: c.sha, rev: r.n }),
      'data-key': `r${r.n}@${c.sha}`,
      title: `${c.subject}\n${c.author}, ${when(c.date)}${same ? `\nunchanged since r${prev.n}` : ''}`,
    }, el('span', { class: 'dot' }), el('code', {}, short(c.sha)), el('span', { class: 'subj' }, c.subject)));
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
  return el('li', { class: cls.join(' ') }, el('div', { class: 'rev-line' }, main, toggle), detail);
}

// What each push changed is its revision against the one before it that
// GitHub still has, the first one against its base, as the Revisions tab
// pairs them: so a push that only rebased the branch changes no file. The
// server computes it when asked and keeps nothing. pushStatsOf asks for it
// once for each view of the page, since hiding whitespace changes counts
// other lines: fetchView keeps the answer with the diffs, and a sync that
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
// onto what is in the title.
function pushSummary(pr, p) {
  const what = p.from ? `what changed from r${p.from} to r${p.n}` : `r${p.n} against its base`;
  if (p.files === 0) {
    const title = p.rebased ? `Only rebased onto ${short(revByN(pr, p.n)?.base)}: going from r${p.from} to r${p.n} changed no content`
      : `No file differs between ${p.from ? `r${p.from}` : 'the base'} and r${p.n}`;
    return el('span', { class: 'push-none', title }, p.rebased ? 'no change in content' : 'no file changes');
  }
  const conflicts = p.conflicts > 0 && `${plural(p.conflicts, 'file')} did not replay cleanly onto the new base`;
  return el('span', { title: [p.effort?.level && effortTitle(p.effort, what), conflicts].filter(Boolean).join('\n') },
    el('span', { class: 'add' }, `+${num(p.additions)}`), ' ', el('span', { class: 'del' }, `−${num(p.deletions)}`), ' · ', plural(p.files, 'file'),
    conflicts && [' · ', el('span', { class: 'push-conflicts' }, plural(p.conflicts, 'conflict'))]);
}

// pushSize is how big push p is, for the Latest push preset: "4 files · M ~45 min".
function pushSize(p) {
  if (p.files === 0) return p.rebased ? 'only rebased' : 'no file changes';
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
// scrolls or resizes. Drawing the diff again scrolls the window, and the
// View menu stays open through it. before builds what the panel shows.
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
  box.addEventListener('toggle', () => {
    for (const type of ['scroll', 'resize']) {
      if (box.open) window.addEventListener(type, place, { passive: true });
      else window.removeEventListener(type, place);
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

// barEnd holds the end of the bar, View and the buttons after it, which
// keep to the right as one when the bar wraps, while what comes before them
// keeps to the left.
const barEnd = (...items) => el('div', { class: 'bar-end' }, ...items);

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
    page.bar.replaceChildren(barEnd(view, reviewButton(page)));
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
      barEnd(view, reviewButton(page)));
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
    }, 'Changes', page.fileCount != null && el('span', { class: 'n' }, num(page.fileCount))),
    el('a', {
      class: `tab${sel.tab === 'commits' ? ' on' : ''}${from ? '' : ' disabled'}`,
      href: from ? prHash(pr, { from: sel.from, to: sel.to, tab: 'commits' }) : null,
      'aria-current': sel.tab === 'commits' ? 'page' : null,
      title: from ? 'Pair the commits of both revisions and show how each one changed, as git range-diff does (gt)'
        : 'Commits pairs the commits of two revisions: compare with a revision, not with the base',
      'data-key': 'commits',
    }, 'Commits', from && el('span', { class: 'n' }, num((to.commits || []).filter((c) => !c.merge).length))));
  const reviewed = to.sha === pr.reviewed;
  const mark = el('button', {
    class: reviewed ? 'btn toggle on' : 'btn primary',
    'data-key': 'mark',
    title: reviewed ? 'Click to clear the mark' : 'From now on, dejadiff opens the changes since this revision (:w)',
    onclick: () => markReviewed(page, reviewed ? '' : to.sha),
  }, reviewed ? `✓ r${to.n} reviewed` : `Mark r${to.n} reviewed`);
  page.bar.replaceChildren(compareMenu(page), tabs, barEnd(view, reviewButton(page), mark));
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
    if (from !== sel.from || to !== sel.to) location.hash = prHash(pr, { from, to, tab: sel.tab === 'commits' && from !== 'base' ? 'commits' : null });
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

// showFileCount puts how many files the diff has on the Changes and Files tabs, the
// bar's and the left column's, once the diff is loaded; null takes it off.
function showFileCount(page, n) {
  page.fileCount = n;
  for (const tab of [page.bar.querySelector('[data-key="files"]'), page.sideTabs.querySelector('[data-key="side:files"]')]) {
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
  const algo = seg(ALGORITHMS.map(([name, text]) => [`algo:${name}`, text, () => setAlgo(page, name)]));
  const engine = seg(ENGINES.map(([name, text]) => [`engine:${name}`, text, () => setEngine(page, name)]));
  const threads = seg(THREAD_MODES.map(([mode, text]) => [`threads:${mode}`, text, () => setThreads(page, mode)]));
  const bots = el('input', { type: 'checkbox', 'data-key': 'bots', onchange: (e) => setBots(page, e.target.checked) });
  const owners = el('input', { type: 'checkbox', 'data-key': 'tree:owners', onchange: (e) => setOwnersInPlace(page, !e.target.checked) });
  const generated = el('input', { type: 'checkbox', 'data-key': 'tree:generated', onchange: (e) => setGenInPlace(page, !e.target.checked) });
  // A row's sub-line is the :set command that does the same, in the code
  // face, so it reads as something to type rather than one more sentence to
  // read; what the row means beyond its label is in its title.
  const row = (tag, label, set, control, title) => el(tag, { class: 'view-row', title },
    el('span', { class: 'view-label' }, label, set && el('code', { class: 'ex' }, `:set ${set}`)), control);
  const ownersRow = row('label', 'Group files by code owner', 'nogroupowners', owners);
  const generatedRow = row('label', 'Group generated files last', 'nogroupgen', generated);
  const dot = el('span', { class: 'dot', title: 'Something differs from the default' });
  const box = fixedPanel(barMenu(page, menu({
    cls: 'view',
    key: 'view',
    title: 'Layout, whitespace, review threads, grouping of the files, diff engine and algorithm',
    summary: [el('span', { class: 'sliders', 'aria-hidden': 'true' }), 'View', dot],
    panel: [row('div', 'Layout', 'split', layout),
      row('label', 'Hide whitespace changes', 'ws', ws),
      row('div', 'Review threads', 'threads=all', threads, 'Open shows the open threads, each file counting the resolved ones it leaves out; All shows the resolved ones too, folded to a line; None hides them'),
      row('label', 'Show threads by bots', 'nobots', bots, 'Off, the files leave out the threads only apps wrote, as Copilot’s reviewer'),
      ownersRow,
      generatedRow,
      row('div', 'Diff engine', 'engine=difftastic', engine, 'difftastic and delta render each file on the server'),
      row('div', 'Diff algorithm', 'algo=histogram', algo, 'How git pairs the lines of a file. Histogram anchors on lines that are rare in it, such as a signature, rather than on braces and blank lines, so a block that moved or grew reads as one. difftastic pairs lines its own way'),
      el('p', { class: 'picker-foot' }, 'Remembered in this browser.')],
  })), 'right');
  box.update = () => {
    for (const b of layout.children) {
      const on = (b.dataset.key === 'split') === prefs.split;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    ws.checked = prefs.ws;
    for (const b of threads.children) {
      const on = b.dataset.key === `threads:${prefs.threads}`;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    bots.checked = prefs.bots;
    bots.disabled = prefs.threads === 'none';
    owners.checked = !prefs.ownersInPlace;
    generated.checked = !prefs.genInPlace;
    const { codeowners, generated: gen } = page.groupable || {};
    owners.disabled = !codeowners;
    ownersRow.title = codeowners ? `Grouped, the files come by code owner, as ${codeowners} says, yours first, in the tree and in the diff`
      : 'This diff has no code owners: the base branch has no CODEOWNERS file (.github/CODEOWNERS, CODEOWNERS or docs/CODEOWNERS)';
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
    dot.hidden = !prefs.split && !prefs.ws && prefs.algo === 'myers' && prefs.engine === 'builtin' && prefs.threads === 'open' && prefs.bots
      && !prefs.ownersInPlace && !prefs.genInPlace;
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
    location.hash = prHash(pr, { from, to, tab: sel.tab === 'commits' && from !== 'base' ? 'commits' : null });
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
  if (!page?.sel) return;
  renderActivity(page);
}

function showThreads(page) {
  if (!page?.sel) return;
  updateView(page);
  drawReview(page);
}

// diffTheme is the diff theme in use: the one picked, or the page's.
const diffTheme = () => (prefs.diffTheme === 'auto' ? document.documentElement.dataset.theme : prefs.diffTheme);

// setTheme puts on a theme and a diff theme. The built-in diff only changes
// colours; the external engines colour on the server, so the files are asked
// for again when what they were rendered for changes.
function setTheme(theme, diff) {
  const before = current?.sel && JSON.stringify(engineOptions(current));
  prefs.theme = theme;
  prefs.diffTheme = diff;
  local.set('dejadiff:theme', theme === 'system' ? null : theme);
  local.set('dejadiff:diff-theme', diff === 'auto' ? null : diff);
  applyTheme();
  showPrefs();
  if (before && before !== JSON.stringify(engineOptions(current))) load(current, true);
}

// showPrefs ticks the theme, diff theme and style in use in the theme
// picker, which :set changes them behind.
function showPrefs() {
  for (const radio of document.querySelectorAll('.theme-picker input[type="radio"]')) radio.checked = radio.value === prefs[radio.dataset.pref];
}

// setStyle puts on a style. Its fonts and line heights change how big diffs
// are laid out, and how wide the external engines render, so the diff is
// drawn again. Its top bar's height moves where the header's title goes
// under it, so the title is watched again.
function setStyle(style) {
  prefs.style = style;
  local.set('dejadiff:style', style === 'classic' ? null : style);
  applyTheme();
  showPrefs();
  readSizes();
  if (current?.titleWatch) watchTitle(current);
  if (current?.sel) load(current, true);
}

// notifyToggle is the opt-in to desktop notifications of pushes, off until
// it is turned on here.
function notifyToggle() {
  const box = el('input', { type: 'checkbox', 'data-pref': 'notify', disabled: !('Notification' in window) || null });
  box.checked = prefs.notify;
  box.addEventListener('change', async () => {
    box.checked = await setNotify(box.checked);
  });
  return el('label', {
    class: `menu-item${box.disabled ? ' disabled' : ''}`,
    title: 'Desktop notifications when a pull request gets pushed to, while this page is open',
  }, box, el('span', {}, 'Notify on pushes'));
}

// themePicker sits in the top bar: the theme of the page and, apart, the
// diff's, and the style. It is a menu as the list's are, its choices rows
// of radio buttons that apply as they are ticked, so the open picker is
// the app's own panel, not the browser's list, and j and k move in it.
function themePicker() {
  const group = (head, options, pref, pick) => [el('div', { class: 'menu-head' }, head), options.map(([value, text]) => {
    const [row, radio] = menuCheck({ key: `${pref}:${value}`, text, name: `pref-${pref}`, onchange: () => pick(value) });
    radio.value = value;
    radio.dataset.pref = pref;
    radio.checked = value === prefs[pref];
    return row;
  })];
  return menu({
    cls: 'theme-picker',
    key: 'appearance',
    title: 'Appearance',
    label: 'Appearance',
    summary: el('span', { class: 'theme-icon' }),
    panel: [
      el('div', { class: 'theme-cols' },
        el('div', {}, group('Theme', THEMES, 'theme', (theme) => setTheme(theme, prefs.diffTheme)), group('Style', STYLES, 'style', setStyle)),
        el('div', {}, group('Diff theme', DIFF_THEMES, 'diffTheme', (diff) => setTheme(prefs.theme, diff)))),
      el('hr'),
      notifyToggle(),
      el('p', { class: 'picker-foot' }, 'Remembered in this browser. Also :set\u00a0theme=, difftheme=, style=.')],
  });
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
  document.body.append(probe);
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
  page.blind = Boolean(data.codeowners && !page.me);
  page.observer?.disconnect(); // the previous diff's lazy loading stops with it
  page.reviewNote = null; // a view that takes comments says so again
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
  // A thread picked in the Comments tab that brought this diff goes on to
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
        summary: Boolean(from),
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
  const rebasedOnly = from && d.rebased && !d.files?.length
    && el('span', {}, 'Only rebased onto ', el('code', {}, short(to.base)), ', no change in content');
  // A rebase with changes says what the replay left out: the files the base
  // changed in between, and which of them the diff has too.
  const touched = d.baseTouched?.length || 0;
  const rebased = from && d.rebased && d.files?.length > 0 && d.baseFiles > 0 && el('span', { class: 'base-note' },
    'Rebased onto ', el('code', {}, short(to.base)), `: the ${plural(d.baseFiles, 'file')} the base changed in between are left out`,
    touched > 0 && [`, ${touched === 1 ? 'one is' : `${num(touched)} are`} in this diff too, marked `,
      el('span', { class: 'base-mark', role: 'img', 'aria-label': 'base changed too' }, '⟲')]);
  return el('div', { class: 'note facts' }, rebasedOnly, rebased, takes);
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
    since, tabs, barEnd(view, mark));
}

// markStackReviewed marks the members shown reviewed at the revisions to
// holds, or clears their marks. The diff being read stays; when its address
// does too, as from All changes, it is drawn again where it was read, for
// the stack note says whether there is a mark to go since.
async function markStackReviewed(page, range, to) {
  const { since, tab } = page.sel;
  page.markingStack = true;
  renderBar(page);
  try {
    for (const [i, m] of range.entries()) {
      m.tracked = await api(prPath(m.tracked) + '/reviewed', { method: 'POST', body: { sha: to ? to[i].rev.sha : '' } });
      if (m.number === page.pr.number) page.pr = m.tracked;
    }
  } catch (err) {
    alert(err.message);
  }
  page.markingStack = false;
  if (current !== page) return;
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
// A diff names the CODEOWNERS file of the pull request's base and the code
// owners of each of its files, as GitHub asks for their reviews. The page
// asks GitHub once per repository who you are and which teams of its owner
// you are in, to tell the files you own, yourself or through a team.

const viewers = new Map(); // owner/repo: a promise of who you are there
// logins keeps your login of every answer that has it, with your teams as
// far as GitHub said them: the list waits for the login while it has none,
// and puts the reviews asked of you and of your teams first.
const logins = new Map(); // owner/repo: { login, teams } of you there

// The tab shows how many pull requests got pushed to since you last opened
// them, in its title and favicon. The page asks the server every minute, which
// costs GitHub nothing: the server counts what its poller stored. Desktop
// notifications are opt-in and only fire while the page is open.
const UPDATES_EVERY = 60_000;
const favicon = document.querySelector('link[rel="icon"]');
const faviconBase = favicon.href;
let pageTitle = 'dejadiff';
let updates = 0; // pull requests pushed to since you last opened them
let lastUpdates = null; // the count of the poll before, null until the first answer

// setPageTitle names the page; the count goes in front of its name.
function setPageTitle(text) {
  pageTitle = text;
  showUpdates();
}

function showUpdates() {
  document.title = updates ? `(${updates}) ${pageTitle}` : pageTitle;
  drawFavicon(updates);
}

// drawFavicon puts the count on the icon, the blue one of the page, or the
// icon back when nothing waits.
function drawFavicon(count) {
  if (!count) {
    favicon.href = faviconBase;
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#005ec6';
  ctx.fillRect(0, 0, 32, 32);
  ctx.fillStyle = '#d1242f';
  ctx.beginPath();
  ctx.arc(22, 22, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(count > 9 ? '9+' : String(count), 22, 23);
  favicon.href = canvas.toDataURL('image/png');
}

async function pollUpdates() {
  const me = [...logins.values()][0]?.login || '';
  let count;
  try {
    ({ count } = await api(`/updates?me=${encodeURIComponent(me)}`));
  } catch {
    return; // the server is down or busy: the title keeps its count
  }
  if (lastUpdates !== null && count > lastUpdates && prefs.notify && 'Notification' in window && Notification.permission === 'granted') {
    new Notification('dejadiff', { body: `${plural(count, 'pull request')} pushed to since you last opened ${count === 1 ? 'it' : 'them'}`, tag: 'dejadiff-updates' });
  }
  lastUpdates = count;
  updates = count;
  showUpdates();
}

// setNotify turns desktop notifications on or off, asking the browser for
// permission the first time it is turned on. It returns what is in effect.
async function setNotify(on) {
  if (!('Notification' in window)) return false;
  if (on && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
  prefs.notify = on && Notification.permission === 'granted';
  local.set('dejadiff:notify', prefs.notify);
  return prefs.notify;
}

// viewerOf asks who you are on GitHub and which teams you are in. It never
// fails: an answer it could not have, or without your teams, says why, and
// is asked again next time.
function viewerOf(owner, repo) {
  const key = `${owner}/${repo}`;
  if (!viewers.has(key)) {
    viewers.set(key, api(`/repos/${owner}/${repo}/viewer`).then((me) => {
      if (me.login) logins.set(key, { login: me.login, teams: me.teams || [] });
      if (me.teamsError) viewers.delete(key);
      return me;
    }, (err) => {
      viewers.delete(key);
      return { error: err.message };
    }));
  }
  return viewers.get(key);
}

// ownership tells which code owners of a diff are you: your login and your
// teams, as GitHub said. me is null while GitHub has not said, pending, or
// when it could not say, and error says why it could not, or why it could
// not say your teams.
function ownership(page, d) {
  const me = page.me?.login ? page.me : null;
  const handles = new Set(me ? [me.login, ...me.teams].map((h) => `@${h}`.toLowerCase()) : []);
  const isMe = (name) => handles.has(name.toLowerCase());
  const file = d.codeowners.path;
  const authors = page.sel.stack ? page.sel.stack.range.map((m) => m.author) : [page.pr.author];
  return {
    me,
    file,
    pending: page.me === undefined,
    error: page.me?.error || page.me?.teamsError,
    // A pull request of yours asks no review of you.
    authored: Boolean(me) && authors.every((a) => a?.toLowerCase() === me.login.toLowerCase()),
    isMe,
    yours: (f) => Boolean(f.owners?.names.some(isMe)),
    rules: (f) => (f.owners ? f.owners.rules.map((r) => `${file} line ${r.line}: ${r.pattern}`).join('\n') : `No rule of ${file} matches it`),
  };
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
// organization, which every team of a repository shares (lupa for
// @fiskaly/lupa); a person or an email address as it is. Titles keep the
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
  return {
    page,
    stack,
    head,
    right,
    left: right && d.from === head.base,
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
  renderSideTabs(page);
}

// ---------- the Comments tab ----------
//
// The Comments tab of the left column lists the review threads of the pull
// request, grouped by file, the open ones by default, to filter and go to:
// by words in them or their file, by state, by who started them or wrote in
// them, by file, outdated or not, by bots or people, the ones waiting on
// you (open, the last word someone else's, on your pull request or in a
// thread you wrote in) and the ones with a draft of yours. A thread picked
// opens in the diff, under its line or over its file; one the diff does
// not show is in the diff from the base at the latest push, which the tab
// goes to first. The filters last while the page does.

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

// filterCount counts the filters set apart from the words and the state,
// which show on their own.
const filterCount = (f) => Object.keys(THREAD_FILTER).filter((k) => !['q', 'state'].includes(k) && f[k] !== THREAD_FILTER[k]).length;

// setThreadFilter changes the filters and draws the tab again.
function setThreadFilter(page, change) {
  page.threadFilter = { ...page.threadFilter, ...change };
  renderThreadPanel(page);
}

// renderThreadPanel draws the Comments tab: the search box with the button
// that shows the filters, the filters, the ones set as chips that clear
// them, and the threads they leave.
function renderThreadPanel(page) {
  const box = page.threadPanel;
  if (!box || box.hidden) return;
  const f = (page.threadFilter ||= { ...THREAD_FILTER });
  const all = threadsOf(page);
  if (page.threads?.error) {
    box.replaceChildren(el('div', { class: 'empty error' }, `Could not read the review threads from GitHub: ${page.threads.error}`));
    return;
  }
  if (!Array.isArray(page.threads)) {
    box.replaceChildren(el('div', { class: 'loading' }, 'Reading the review threads'));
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
    }, text, el('span', { class: 'n' }, num(count(key, value))))));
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
  const check = (key, label, title) => el('label', { class: 'tf-check', title },
    el('input', { type: 'checkbox', checked: f[key], 'data-key': `tf:${key}`, onchange: (e) => setThreadFilter(page, { [key]: e.target.checked }) }), label);
  const files = (() => {
    const counts = new Map();
    for (const t of all.filter((x) => threadMatches(page, x, f, 'file'))) counts.set(t.path, (counts.get(t.path) || 0) + 1);
    if (f.file && !counts.has(f.file)) counts.set(f.file, 0);
    return [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([p, n]) => [p, p.split('/').pop(), n]);
  })();
  const set = filterCount(f);
  page.threadFiltersOpen ??= false;
  const searchBox = queryField('tf-query', {
    class: 'filter-text query tf-search', placeholder: 'Search: words, author:, file:, is:, OR, NOT', 'aria-label': 'Search the review threads', value: f.q, 'data-key': 'tf:q',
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
  const filters = page.threadFiltersOpen && el('div', { class: 'tf-filters' },
    select('by', 'Started by', people('by').map(([a, n]) => [a, name(a), n]), 'Anyone'),
    select('in', 'Commented by', people('in').map(([a, n]) => [a, name(a), n]), 'Anyone'),
    select('file', 'File', files, 'Any file'),
    el('div', { class: 'tf-field' }, el('span', {}, 'Outdated'), seg('outdated', [['any', 'Any'], ['hide', 'Hide'], ['only', 'Only']], 'Outdated threads')),
    el('div', { class: 'tf-field' }, el('span', {}, 'Bots'), seg('bots', [['any', 'Any'], ['hide', 'Hide'], ['only', 'Only']], 'Threads only apps wrote')),
    el('div', { class: 'tf-checks' },
      check('waiting', 'Waiting on you', 'Open, and the last word is someone else’s, on your pull request or in a thread you wrote in'),
      check('mine', 'You wrote in it', 'Threads with a comment of yours'),
      check('drafts', 'Your drafts', 'Threads with a reply of yours not posted yet')),
    set > 0 && el('button', { class: 'linkish tf-clear', type: 'button', 'data-key': 'tf:clear', onclick: () => setThreadFilter(page, { ...THREAD_FILTER, q: f.q, state: f.state }) }, 'Clear filters'));
  // The filters set, as chips that clear them, while the filters are folded.
  const chipText = { by: () => `Started by ${f.by}`, in: () => `With ${f.in}`, file: () => f.file.split('/').pop(), outdated: () => (f.outdated === 'only' ? 'Outdated only' : 'No outdated'),
    bots: () => (f.bots === 'only' ? 'Bots only' : 'No bots'), waiting: () => 'Waiting on you', mine: () => 'You wrote in it', drafts: () => 'Your drafts' };
  const chips = !page.threadFiltersOpen && set > 0 && el('div', { class: 'tf-chips' },
    Object.keys(chipText).filter((k) => f[k] !== THREAD_FILTER[k]).map((k) => el('button', {
      class: 'tf-chip', type: 'button', 'data-key': `tf:chip:${k}`, title: 'Clear this filter',
      onclick: () => setThreadFilter(page, { [k]: THREAD_FILTER[k] }),
    }, chipText[k](), el('span', { class: 'x', 'aria-hidden': 'true' }, '×'))));
  const shown = all.filter((t) => threadMatches(page, t, f, null));
  const byFile = new Map();
  for (const t of shown) byFile.set(t.path, [...(byFile.get(t.path) || []), t]);
  const at = (t) => (t.file ? 0 : t.line || t.originalLine || 0);
  const list = shown.length ? el('div', { class: 'tf-list' }, [...byFile].sort((a, b) => a[0].localeCompare(b[0])).map(([path, ts]) => el('section', { class: 'tf-group' },
    el('h3', { title: path }, el('span', { class: 'dir' }, el('bdi', {}, path.slice(0, path.lastIndexOf('/') + 1))), el('b', {}, path.split('/').pop()),
      el('span', { class: 'n' }, num(ts.length))),
    ts.sort((a, b) => at(a) - at(b)).map((t) => threadItem(page, t)))))
    : el('div', { class: 'empty' }, all.length ? 'No review thread matches these filters.' : 'No review threads yet.');
  const had = box.contains(document.activeElement);
  keepFocus(box, () => box.replaceChildren(
    el('div', { class: 'tf-head' }, el('div', { class: 'tf-row' }, searchBox, toggle),
      seg('state', [['open', 'Open'], ['resolved', 'Resolved'], ['all', 'All']], 'State of the threads'), filters, chips),
    list));
  roveStop(box);
  // A chip or a thread a filter took away gives the focus to Filters.
  if (had && !box.contains(document.activeElement)) box.querySelector('[data-key="tf:toggle"]').focus({ preventScroll: true });
}

// threadItem is a thread in the Comments tab: who started it, where, how
// long ago its last word was, its first words, and what else it holds.
function threadItem(page, t) {
  const x = threadFacts(page, t);
  const first = t.comments[0];
  const n = t.comments.length + (t.more || 0);
  return el('button', {
    class: `tf-item${t.resolved ? ' resolved' : ''}`, type: 'button', 'data-key': `tf:item:${t.id}`,
    title: `Go to the thread on ${t.path}, ${threadWhere(t)}`,
    onclick: () => goThread(page, t, true),
  },
  el('span', { class: 'tf-item-head' }, avatar(x.starter), el('b', {}, x.starter),
    el('span', { class: `lref ${t.file ? 'old' : t.outdated ? 'old' : t.side === 'LEFT' ? 'del' : 'add'}` }, t.file ? 'file' : threadLines(t)),
    el('span', { class: 'spacer' }), el('span', { class: 'tf-when', title: when(x.last) }, ago(x.last))),
  first && el('span', { class: 'tf-excerpt' }, noTicks(first.body.slice(0, 400))),
  el('span', { class: 'tf-meta' },
    el('span', {}, plural(n, 'comment')),
    t.resolved && el('span', { class: 'tf-tag' }, 'resolved'),
    t.outdated && el('span', { class: 'tf-tag' }, 'outdated'),
    x.bot && el('span', { class: 'tf-tag' }, 'bot'),
    x.waiting && el('span', { class: 'tf-tag waiting' }, 'waiting on you'),
    x.drafts > 0 && el('span', { class: 'tf-tag' }, plural(x.drafts, 'draft'))));
}

// goThread opens a thread in the diff and puts the eye on it: its file,
// then its card, opened, under its line or over the file. A thread the
// diff does not show is in the diff from the base at the latest push: the
// tab goes there first, unless it is there already. From a click on a
// narrow screen the column folds, as a file picked from it does.
function goThread(page, t, picked) {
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

// drawReview shows the review as it is now in the diff shown: in the
// sentence over it, in each file's comment area, under its lines and on its
// row of the tree. A file draws its lines again only where what goes under
// them changed.
function drawReview(page) {
  page.reviewNote?.draw();
  for (const section of page.content.querySelectorAll('section.file')) section.drawReview?.();
  if (page.sideShown === 'threads') renderThreadPanel(page);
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
  return parts;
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

// lineThread tells whether a review thread goes under its line in the
// diff: one on a line GitHub finds in its diff at the latest push, on a side
// the built-in view shows as GitHub numbers it, the head on the right or
// its merge base on the left, as the lines that take comments.
const lineThread = (c, t) => !c.stack && c.builtin && !t.file && t.line > 0 && (t.side === 'LEFT' ? c.left : c.right);

// lineNotes maps the lines of a file that comments go under, as R12 or
// L12, to what goes there: the review threads shown on the line, each with
// your replies, then your drafts on it. It is null when there are none.
// They are drawn as their chunk is, so a card drawn again shows the
// thread as you left it, folded or open, and its age as of then.
function lineNotes(c, f) {
  if (c.stack) return null;
  const notes = new Map();
  const add = (key, note) => notes.set(key, [...(notes.get(key) || []), note]);
  const drafts = draftsOf(c.page.pr).filter((d) => d.path === f.new);
  for (const t of threadsOf(c.page)) {
    const replies = drafts.filter((d) => d.thread === t.id);
    if (t.path === f.new && lineThread(c, t) && threadShown(c.page, t, replies)) add(`${t.side === 'LEFT' ? 'L' : 'R'}${t.line}`, { thread: t, replies });
  }
  for (const [key, ds] of lineDrafts(c, f) || []) for (const d of ds) add(key, { draft: d });
  return notes.size ? notes : null;
}

// noteHTML draws a note under a line: a thread, or a draft of yours.
const noteHTML = (page, n) => (n.thread ? threadBox(page, n.thread, n.replies)
  : draftBox(n.draft, `Your comment on ${linesWhere(n.draft.startLine, n.draft.line)}`)).outerHTML;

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

// linesWhere says what lines a comment is on: "line 12", or "lines 10–12"
// for a range.
const linesWhere = (start, end) => (start && start < end ? `lines ${start}–${end}` : `line ${end}`);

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
const withCode = (text) => text.split(FENCE).map((part, i) => (i % 2 ? part
  : part.split(INLINE_CODE).map((s, j) => (j % 3 === 2 ? el('code', {}, unpad(s)) : j % 3 ? '' : s))));
const noTicks = (text) => text.replace(INLINE_CODE, (_, ticks, s) => unpad(s));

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
// Bodies are text, never HTML. That it is outdated, or that a bot wrote a
// comment, is a muted word, not a chip; pending on GitHub stays a chip, in
// the warning colour, as it stops the post. The summary holds no control:
// the buttons are at the foot. It is drawn as HTML under its line, so its
// buttons act by their data-act, wherever it is.
function threadBox(page, t, replies) {
  const pending = t.comments.some((c) => c.pending);
  const first = t.comments[0];
  const authors = [...new Set(t.comments.map((c) => c.author || 'ghost'))];
  const writing = page.replying?.get(t.id);
  const open = Boolean(writing) || threadOpen(page, t, replies);
  const lines = !t.file && threadLines(t);
  const head = el('summary', { class: 'thread-head', title: 'Open or fold the thread', 'data-key': `thread:${t.id}` },
    el('span', { class: 'chevron', 'aria-hidden': 'true' }),
    el('b', { class: 'thread-state' }, t.resolved ? 'Resolved thread' : 'Open thread'),
    el('span', { class: 'where' }, t.file ? 'on the file' : [lines.includes('–') ? 'lines ' : 'line ',
      el('span', { class: `lref ${t.outdated ? 'old' : t.side === 'LEFT' ? 'del' : 'add'}` }, lines)]),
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
    el('div', { class: 'tc-body' }, withCode(c.body))));
  const reply = t.canReply && !pending && el('button', { class: 'btn small reply', type: 'button', 'data-act': 'reply', 'data-thread': t.id, 'data-key': `reply:${t.id}` },
    el('span', { class: 'reply-icon', 'aria-hidden': 'true' }), 'Reply');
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
  }, head,
  el('div', { class: 'thread-comments' }, comments,
    t.more > 0 && el('div', { class: 'tc more' }, `${plural(t.more, 'more comment')} on GitHub`),
    replies.filter((d) => d.id !== writing?.draft?.id).map((d) => draftBox(d, 'Your reply'))),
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
// over its file, and puts the focus on what has the key focus, if given.
function drawThread(page, t, focus) {
  const replies = draftsOf(page.pr).filter((d) => d.thread === t.id);
  const boxes = page.content?.querySelectorAll(`details.thread[data-thread="${CSS.escape(t.id)}"]`) || [];
  for (const box of boxes) box.replaceWith(threadBox(page, t, replies));
  if (!focus) return boxes.length > 0;
  const to = page.content.querySelector(`[data-key="${CSS.escape(`${focus}:${t.id}`)}"]`);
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
  const focus = was === 'resolve' && now.resolved ? 'thread' : was;
  drawReview(page);
  renderSideTabs(page);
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
// buttons that edit and delete it. Its text is text, never HTML.
function draftBox(d, what) {
  return el('div', { class: 'comment-draft', 'data-draft': d.id },
    el('div', { class: 'draft-head' }, el('span', { class: 'tag unposted' }, 'draft'), el('span', {}, what), el('span', { class: 'spacer' }),
      el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'edit', 'data-key': `edit:${d.id}` }, 'Edit'),
      el('button', { class: 'btn small ctl', type: 'button', 'data-act': 'delete', 'data-key': `delete:${d.id}` }, 'Delete')),
    el('div', { class: 'draft-body' }, withCode(d.body)));
}

// draftItem is a draft in the list of a file's drafts: what it comments on,
// its first words, Edit and Delete. A draft the diff draws under its line,
// under, has its Edit and Delete there: here it is an entry of the index,
// its line a link that goes to it, its Edit with the focus. Two sets of the
// same buttons a few rows apart read as two drafts.
const draftItem = (page, d, under) => el('li', { 'data-draft': d.id },
  el('span', { class: 'tag unposted' }, 'draft'),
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
// the composer, Delete deletes it.
function draftAct(page, id, act) {
  const d = draftsOf(page.pr).find((x) => x.id === id);
  const t = d?.thread && threadsOf(page).find((x) => x.id === d.thread);
  if (d && act === 'edit' && !(t && openReply(page, t, d))) openComposer(page, { draft: d });
  else if (d && act === 'delete') dropDraft(page, d);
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
    composer = el('dialog', { class: 'composer', 'aria-label': 'Review comment', onfocusin: showHints, onfocusout: showHints });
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
    const busy = (on) => {
      // A button disabled with the focus would drop it out of the box, which
      // then could not give it back to what opened it: the text box keeps it.
      if (on && [save, cancel, remove].includes(document.activeElement)) text.focus();
      for (const b of [save, cancel, remove]) if (b) b.disabled = on;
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
    composer.onkeydown = (e) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
      e.preventDefault();
      keep();
    };
    parts = [quote, text, error, el('div', { class: 'composer-actions' }, remove, el('span', { class: 'spacer' }), cancel, save)];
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
      class: 'review-box',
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
        el('div', { class: 'draft-body' }, withCode(d.body)),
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

// ---------- diff rendering ----------
//
// A diff arrives as its list of files with their line counts. A file's patch
// is fetched when the file is open and comes near the screen, batched with
// its neighbours; a big patch is drawn in chunks, each when it comes near
// the screen and dropped again when it goes far away. However big the diff,
// the page only holds what is around the screen.

const STATUS = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', C: 'copied', T: 'type changed' };
const CHUNK = 400; // lines drawn together
const MAX_BLOCK = 4 * CHUNK; // change blocks over this many lines are cut by pair
// sizes are what the style draws a diff with, in px, which big diffs are laid
// out with before they are drawn: a line of table.diff and of pre.ansi, and a
// closed file. readSizes takes them from the style.
const sizes = { line: 20, ansiLine: 18, closedFile: 40 };
function readSizes() {
  const css = getComputedStyle(document.documentElement);
  sizes.line = parseFloat(css.getPropertyValue('--code-lh')) || 20;
  sizes.ansiLine = parseFloat(css.getPropertyValue('--ansi-lh')) || 18;
  // A closed file is its header, which styles shape: measured on one, with
  // its Comment and its tallest Viewed box.
  const probe = el('section', { class: 'file collapsed', style: 'position: absolute; visibility: hidden; content-visibility: visible' },
    el('div', { class: 'file-head' }, el('span', { class: 'fpath' }, 'x'), el('button', { class: 'btn small ctl comment' }, 'Comment'),
      el('label', { class: 'viewed' }, el('input', { type: 'checkbox' }), 'Viewed', el('span', { class: 'scope' }, '· r1→r2'))));
  document.body.append(probe);
  sizes.closedFile = probe.offsetHeight || 40;
  probe.remove();
}
const LIST_SLICE = 1000; // file tree rows built per task
const MAX_LINE = 1000; // characters shown before a long line is cut
const LEX_LINE = 4 * MAX_LINE; // characters of a line its syntax colours are found in
const AUTO_OPEN_FILE = 2000; // changed lines over which a file starts closed
const AUTO_OPEN_TOTAL = 100000; // changed lines opened before the rest start closed
const BODY_CACHE = 64 << 20; // characters of patches kept per pull request page
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HUNK_RANGE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const DIFF_CONTEXT = 3; // lines a patch keeps around each change
const EXPAND_STEP = 20; // lines an expander shows at a time
const EXPAND_MAX = 2000; // lines one request for a gap asks for, most the server returns

const fileKey = (f) => `${f.old}\0${f.new}`;

// nearObserver tells elements, through their onNear, when they come within
// a few screens of the viewport and when they leave it.
function nearObserver(page) {
  page.observer?.disconnect();
  page.observer = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.onNear?.(e.isIntersecting);
  }, { rootMargin: '1500px 0px' });
  return page.observer;
}

// lazyBox holds drawn HTML only while it is near the screen; away from it
// the box keeps its height and drops its content.
function lazyBox(near, height, draw) {
  const box = el('div', { class: 'chunk' });
  box.style.height = `${height}px`;
  let shown = false;
  box.onNear = (isNear) => {
    if (isNear && !shown) {
      box.innerHTML = draw();
      showPicked(box);
      box.style.height = '';
      shown = true;
    } else if (!isNear && shown && box.offsetParent !== null) { // a closed file's box measures 0: leave it
      box.style.height = `${box.offsetHeight}px`;
      box.textContent = '';
      shown = false;
    }
  };
  near.observe(box);
  return box;
}

// dirOf is the folder of a path, with its slash: "src/app/" for
// "src/app/main.go", "" at the top.
const dirOf = (path) => path.slice(0, path.lastIndexOf('/') + 1);

// pathLabel is the path in a file's header: its folder, muted, and its name.
// A renamed file names only what changed, in braces, as git's diffstat
// does: src/{old/dir → new/dir}/main.go, or src/{a.go → b.go} when the name
// changed too. Both full paths would fill the header, and the folder, cut
// from its start to fit, would lose the part that differs first; name, on
// hover, keeps them. The parts are apart, so that a header too narrow drops
// the shared folder first, then the old side, then the new folder, and
// keeps the name the file has now.
function pathLabel(f, name) {
  const base = (path) => path.slice(dirOf(path).length);
  if (f.old === f.new) {
    return el('span', { class: 'fpath', title: name },
      el('span', { class: 'dir' }, el('bdi', {}, dirOf(f.new))), el('span', { class: 'base' }, base(f.new)));
  }
  const [o, n] = [f.old.split('/'), f.new.split('/')];
  let pre = 0;
  while (pre < o.length - 1 && pre < n.length - 1 && o[pre] === n[pre]) pre++;
  let post = 0;
  while (post < o.length - pre && post < n.length - pre && o[o.length - 1 - post] === n[n.length - 1 - post]) post++;
  // The arrow's spaces are fixed ones: a flex item would drop a space at its start.
  const old = el('span', { class: 'old' }, `{${o.slice(pre, o.length - post).join('/')}`);
  const arrow = el('span', { class: 'arrow' }, '\u00a0→\u00a0');
  const to = [el('span', { class: 'new' }, n.slice(pre, n.length - post).join('/')), '}'];
  const head = el('span', { class: 'dir' }, el('bdi', {}, n.slice(0, pre).map((s) => `${s}/`).join('')));
  // The name kept, the new folder and the rest of the path go before it; a
  // new name holds them. The arrow is a part of its own, out of the new
  // folder, which is cut from its start, so that the header still reads as
  // a rename when it is cut.
  if (post) {
    return el('span', { class: 'fpath', title: name }, head, old, arrow,
      el('span', { class: 'renamed' }, el('bdi', {}, ...to, n.slice(n.length - post, -1).map((s) => `/${s}`).join(''), '/')),
      el('span', { class: 'base' }, base(f.new)));
  }
  return el('span', { class: 'fpath', title: name }, head, old, el('span', { class: 'base' }, arrow, ...to));
}

// byFolder orders files by their folder, then by name, byte by byte as git
// orders paths.
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byFolder = (a, b) => byteOrder(dirOf(a.new), dirOf(b.new)) || byteOrder(a.new, b.new);

// diffView shows a diff: its files, and their tree in the Files tab of the
// left column. In the diff of a stack, prTag tags each file with the pull
// requests that touch it, and replays are the files whose right side holds
// conflict markers. With code owners, the files come by owner, the ones you
// own first, in the tree and in the diff. comments is what the diff takes
// of review comments (commentsOf).
function diffView(page, d, { viewed, previous = new Map(), what, conflicts = [], replays = [], empty = 'No changes.', prTag, comments, summary = false }) {
  const near = nearObserver(page);
  // The tree drawn again for the same diff (load) keeps where it was
  // scrolled to and the file the keys were on; another diff starts at its top.
  const keep = page.treeKeep || null;
  page.treeKeep = null;
  if (!keep) {
    if (page.tree.hidden) page.sideScroll.files = 0;
    else page.side.scrollTop = 0;
  }
  if (!d.files?.length) {
    page.groupable = null;
    updateView(page);
    page.tree.replaceChildren(el('div', { class: 'empty' }, 'No changes.'));
    return el('div', { class: 'empty' }, empty);
  }
  const loader = bodyLoader(page, d);
  const conflicted = new Set(conflicts);
  const replayed = new Set(replays);
  // The files come folder by folder, each folder's own files before its
  // subfolders, so that the tree heads each folder once; d.files keeps
  // git's order, which the moves number the files by.
  const sorted = [...d.files].sort(byFolder);
  const written = sorted.filter((f) => !f.generated);
  const generated = sorted.filter((f) => f.generated);
  // Grouped, the generated files come last, in the tree and in the diff: in
  // a group of their own, or last of their owners' group.
  const grouped = generated.length > 0 && !prefs.genInPlace;
  const owners = d.codeowners ? ownership(page, d) : null;
  page.groupable = { codeowners: owners?.file, generated: generated.length };
  updateView(page);
  const groups = owners && !prefs.ownersInPlace ? ownerGroups(owners, sorted) : null;
  for (const g of (grouped && groups) || []) g.files = [...g.files.filter((f) => !f.generated), ...g.files.filter((f) => f.generated)];
  const files = groups ? groups.flatMap((g) => g.files) : grouped ? [...written, ...generated] : sorted;
  // A move links its two ends: label names the other end of one, jump shows it.
  const sectionOf = new Map();
  const moves = {
    label: (f, m) => {
      const other = d.files[m.file];
      return `moved ${m.side === '+' ? 'from' : 'to'} ${other === f ? 'line ' : `${m.side === '+' ? other.old : other.new}:`}${m.to}`;
    },
    jump: (m) => sectionOf.get(d.files[m.file])?.reveal((body) => body.revealLine?.(m.side === '+' ? '-' : '+', m.to)),
  };
  // How many files are viewed, in words and on a meter; the column folded
  // to its tabs keeps the meter as a line under them (--viewed).
  const viewedText = el('span');
  const meter = el('i');
  let map = null;
  let onTriage = null;
  const countViewed = () => {
    const n = d.files.filter((f) => viewed.has(f)).length;
    map?.queue();
    onTriage?.();
    viewedText.textContent = `${num(n)} of ${num(d.files.length)} viewed`;
    meter.style.width = `${(100 * n) / d.files.length}%`;
    page.side?.style.setProperty('--viewed', meter.style.width);
  };
  countViewed();
  // The tree draws each file's lines as a bar under its row, against the
  // biggest file written by hand, so where the work is shows before any file
  // opens. A generated file bigger than that fills its row.
  const most = written.reduce((n, f) => Math.max(n, f.add + f.del), 1);
  // Where each file stands in the review, for the tree's triage: viewed,
  // generated, viewed once and changed since, or not viewed yet.
  const triage = (f) => (viewed.has(f) ? 'viewed' : f.generated ? 'generated' : viewed.before?.(f) ? 'again' : 'new');
  const touched = new Set(d.baseTouched || []);
  let budget = AUTO_OPEN_TOTAL;
  const sections = files.map((f) => {
    const lines = f.add + f.del;
    // Generated files start closed and are fetched once opened, like GitHub's "Load diff".
    const autoOpen = !f.generated && lines <= AUTO_OPEN_FILE && budget > 0;
    if (autoOpen) budget -= lines;
    const conflict = (conflicted.has(f.new) && 'Did not replay cleanly onto the new base: the left side holds conflict markers')
      || (replayed.has(f.new) && 'Did not replay cleanly onto the pull request below: the right side holds conflict markers, or the side git kept');
    const section = fileSection(f, { viewed, autoOpen, conflict, near, loader, previous: previous.get(fileKey(f)), prTag, moves, owners, inGroup: Boolean(groups), lines: lineSource(page, d), onViewed: countViewed, comments, most,
      again: !viewed.has(f) && Boolean(viewed.before?.(f)), baseTouched: touched.has(f.new) });
    section.triage = () => triage(f);
    sectionOf.set(f, section);
    return section;
  });
  const stat = (fs) => {
    const [add, del] = [fs.reduce((n, f) => n + f.add, 0), fs.reduce((n, f) => n + f.del, 0)];
    return [el('span', { class: add ? 'add' : 'add zero' }, `+${num(add)}`), ' ', el('span', { class: del ? 'del' : 'del zero' }, `−${num(del)}`)];
  };
  // A group's head: its chevron, its name, how many files it has, which
  // the filter turns into how many of them are left (filterTree), and their
  // lines, which the filter hides.
  const groupHead = (title, fs, attrs) => el('summary', attrs, el('span', { class: 'chevron', 'aria-hidden': 'true' }), title,
    el('span', { class: 'n', 'data-n': fs.length }, ` ${num(fs.length)}`), el('span', { class: 'fstat' }, stat(fs)));
  const ul = el('ul', { class: 'tree-list' });
  // The generated files, grouped, hang in a list of their own, the whole
  // diff's or each owner's group's, which lays out their folders apart: in
  // the list of the files written by hand, their folders would come twice.
  page.genListOpen ||= {};
  const genList = (key, fs) => {
    const list = el('ul');
    return [list, el('li', { class: 'gen-group' }, el('details', {
      open: page.genListOpen[key] ?? false,
      ontoggle: (e) => {
        page.genListOpen[key] = e.target.open;
      },
    }, groupHead('Generated', fs), list))];
  };
  const [genUl, genGroup] = grouped && !groups ? genList('all', generated) : [];
  // Whether the files are yours goes first, when GitHub has not said.
  const notice = owners && (owners.pending ? 'Asking GitHub which files are yours'
    : !owners.me ? `Which files are yours is not known: ${owners.error}`
      : owners.error && `Your teams are not known, so only the files owned by @${owners.me.login} count as yours: ${owners.error}`);
  // Each owner's group opens and closes apart, and stays so while the page does.
  page.ownerListOpen ||= {};
  for (const g of groups || []) {
    g.ul = el('ul');
    const gen = grouped ? g.files.filter((f) => f.generated) : [];
    if (gen.length) [g.genUl, g.genGroup] = genList(g.key, gen);
    // An empty group of yours draws no row: the head says none is yours.
    if (g.yours && !g.files.length) continue;
    ul.append(el('li', { class: `owner-group${g.yours ? ' yours' : ''}` }, el('details', {
        open: page.ownerListOpen[g.key] ?? true,
        ontoggle: (e) => {
          page.ownerListOpen[g.key] = e.target.open;
        },
      }, groupHead(groupTitle(owners, g), g.files, { title: groupNote(owners, g) }), g.ul)));
  }
  const noneYours = groups?.some((g) => g.yours && !g.files.length);
  const yours = owners ? d.files.filter(owners.yours) : [];
  // The filter box hides the files whose path does not hold its text, in
  // the tree only; Enter or the down arrow goes on to the first file left,
  // and Escape back to the file the keys were on, keeping the text.
  const filter = el('input', {
    type: 'search',
    class: 'filter-text tree-filter',
    placeholder: 'Filter files',
    'aria-label': 'Filter files',
    'data-key': 'tree:filter',
    value: page.treeQuery || null,
  });
  filter.addEventListener('input', () => {
    page.treeQuery = filter.value;
    filterTree(page);
  });
  filter.addEventListener('keydown', (e) => {
    if (escaped(e)) {
      const back = [ul.querySelector('a[tabindex="0"]'), sideLit(page.side)].find((a) => a && shown(a));
      if (!back) return; // escape() leaves the box
      e.preventDefault();
      focusItem(back);
      return;
    }
    if (e.key !== 'Enter' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const first = [...ul.querySelectorAll('li a, li > details:not([open]) > summary')].find(shown);
    if (first) focusItem(first);
  });
  // The lines dimmed as moved, both ends of each move, as the files' headers
  // count them.
  const moved = d.files.reduce((n, f) => n + movedCount(f), 0);
  // The DOM's replaceChildren, unlike el, writes a false or undefined child
  // out as text: the children that may be missing are filtered.
  // The head's facts, each kept whole by style.css. A separator ends a fact
  // rather than starting the next, so a line the column is too narrow for
  // never starts with one. It counts every file, as the tab and the meter
  // do, so the three agree; its lines are those written by hand, the
  // generated files' in the count's title: a second stat would cost the
  // head its one line in a monospace style, as would the review effort,
  // which goes on the line of the meter: the meter gives way to it. Your
  // files are counted only when not grouped by code owner: grouped, the
  // head of your group right under counts them, and the head says only
  // that none is yours.
  const genLines = [generated.reduce((n, f) => n + f.add, 0), generated.reduce((n, f) => n + f.del, 0)];
  const facts = [
    el('span', { class: 'fstat' }, stat(written)),
    el('span', {
      class: 'muted',
      title: generated.length ? `The lines count the files written by hand: they leave out ${plural(generated.length, 'generated file')}, +${num(genLines[0])} −${num(genLines[1])}, closed until opened` : null,
    }, plural(d.files.length, 'file')),
    yours.length > 0 && !groups && el('span', { class: 'muted', title: groupNote(owners, { yours: true }) }, `${num(yours.length)} yours`),
    noneYours && el('span', { class: 'muted', title: groupNote(owners, { yours: true }) }, 'none yours'),
  ].filter(Boolean);
  facts.slice(0, -1).forEach((f) => f.append(el('span', { class: 'muted' }, ' · ')));
  // The triage: a chip for each place a file can stand that some file does,
  // with how many do; one pressed shows only those files in the tree, and
  // pressed again, all. A file viewed meanwhile moves to Viewed.
  const triageRow = el('div', { class: 'tree-triage', role: 'group', 'aria-label': 'Show the files by where they stand in the review' });
  const drawTriage = () => {
    const n = {};
    for (const f of d.files) n[triage(f)] = (n[triage(f)] || 0) + 1;
    if (page.treeStatus && !n[page.treeStatus]) page.treeStatus = null;
    const shown = TRIAGE.filter(([k]) => n[k]);
    triageRow.hidden = shown.length < 2;
    triageRow.replaceChildren(...shown.map(([k, label, title]) => el('button', {
      type: 'button',
      class: `triage t-${k}`,
      'aria-pressed': String(page.treeStatus === k),
      title,
      onclick: () => {
        page.treeStatus = page.treeStatus === k ? null : k;
        drawTriage();
        filterTree(page);
      },
    }, label, el('span', { class: 'n' }, num(n[k])))));
  };
  drawTriage();
  onTriage = () => {
    drawTriage();
    if (page.treeStatus) filterTree(page);
  };
  page.tree.replaceChildren(...[
    el('div', { class: 'tree-head' }, facts),
    filter,
    el('div', { class: 'tree-progress' }, viewedText, el('span', { class: 'meter', 'aria-hidden': 'true' }, meter),
      d.effort?.level && effortChip(d.effort, what)),
    triageRow,
    notice && el('div', { class: 'tree-notice' }, notice),
    ul,
    el('p', { class: 'tree-none', hidden: true }, 'No file matches the filter.'),
    moved > 0 && el('div', { class: 'tree-foot' }, `${num(moved)} moved ${moved === 1 ? 'line' : 'lines'} dimmed`),
  ].filter(Boolean));
  // A long tree is built a slice per task, so the page shows at once. The
  // files of each list hang under their folders, which folderRows lays out.
  const into = groups ? groups.flatMap((g) => g.files.map((f) => (g.genUl && f.generated ? g.genUl : g.ul)))
    : files.map((f, i) => (genGroup && i >= written.length ? genUl : ul));
  // A list of generated files goes under its parent once its first file does.
  const genHome = new Map([[genUl, { parent: ul, li: genGroup }], ...(groups || []).map((g) => [g.genUl, { parent: g.ul, li: g.genGroup }])]);
  const layout = [];
  const byList = new Map();
  into.forEach((list, i) => byList.set(list, [...(byList.get(list) || []), i]));
  for (const at of byList.values()) folderRows(at.map((i) => files[i].new)).forEach((r, k) => { layout[at[k]] = r; });
  page.shutDirs ||= new Set();
  let next = 0;
  const fill = () => {
    if (page.observer !== near) return; // the view was replaced
    const end = Math.min(next + LIST_SLICE, sections.length);
    const first = next === 0;
    for (; next < end; next++) {
      const list = into[next];
      const gen = genHome.get(list);
      if (gen && gen.li.parentNode !== gen.parent) gen.parent.append(gen.li);
      for (const r of layout[next].dirs) list.append(folderItem(page, r));
      const li = sections[next].listItem();
      li.dataset.dir = dirOf(files[next].new);
      li.style.setProperty('--depth', layout[next].depth);
      li.classList.toggle('away', foldedAway(page, li.dataset.dir));
      list.append(li);
    }
    if (first) roveStop(page.tree);
    markFile();
    if (page.treeQuery || page.treeStatus) filterTree(page);
    // The tree drawn again puts the focus back once the file is there, and
    // the scroll once the tree is that long.
    if (keep?.key) {
      const at = page.tree.querySelector(`[data-key="${CSS.escape(keep.key)}"]`);
      if (at) {
        at.focus({ preventScroll: true });
        keep.key = null;
      }
    }
    if (keep && keep.scroll != null && (next === sections.length || page.side.scrollHeight - page.side.clientHeight >= keep.scroll)) {
      page.side.scrollTop = keep.scroll;
      keep.scroll = null;
    }
    if (next < sections.length) setTimeout(fill, 0);
  };
  fill();
  let body = sections;
  if (groups) {
    let at = 0;
    body = groups.map((g) => {
      const part = sections.slice(at, at + g.files.length);
      at += g.files.length;
      return part.length > 0 && [el('div', { class: `gen-divider owner-divider${g.yours ? ' yours' : ''}`, title: groupNote(owners, g) },
        groupTitle(owners, g), el('span', { class: 'n' }, num(part.length))), part];
    });
  } else if (grouped) {
    body = [sections.slice(0, written.length),
      el('div', { class: 'gen-divider', title: 'Generated files are closed until you open them' }, 'Generated', el('span', { class: 'n' }, num(generated.length))),
      sections.slice(written.length)];
  }
  const box = el('div', { class: 'diff-box' }, summary && changeSummary(page, d, sectionOf), body);
  map = diffMap(box, files, sections, viewed);
  box.append(map.strip);
  pinKeeper.disconnect();
  pinKeeper.observe(box);
  return box;
}

// TRIAGE are the places a file can stand in the review, as the tree's chips
// name them, in the order a reviewer takes them.
const TRIAGE = [
  ['again', 'Changed', 'Viewed once, and changed since: look at it again'],
  ['new', 'Not viewed', 'Not viewed yet'],
  ['viewed', 'Viewed', 'Viewed at what the diff shows'],
  ['generated', 'Generated', 'Generated files, closed until opened'],
];

// changeSummary lists, over the diff of one revision against another, each
// run of changes in it: its file, the function git names it in, or its line,
// and its lines added and deleted. It reads them from the server once
// shown, as git diff with no context gives them. A click on one opens its
// file there; its box ticks it off, for this page only, and the head counts
// how many are left. A long list shows its first ones and the rest on ask.
const SUMMARY_FIRST = 12;
function changeSummary(page, d, sectionOf) {
  const box = el('section', { class: 'change-summary', 'aria-label': 'What changed' });
  const key = `${d.from}..${d.to}`;
  page.summaryTicks ||= new Map();
  if (!page.summaryTicks.has(key)) page.summaryTicks.set(key, new Set());
  const ticks = page.summaryTicks.get(key);
  const byPath = new Map(d.files.map((f) => [f.new, f]));
  const draw = (files, all) => {
    const hunks = files.flatMap((f) => f.hunks.map((h) => ({ f, h, id: `${f.new}\0${h.side}${h.line}` })));
    const count = el('span', { class: 'muted' });
    const counted = () => {
      const left = hunks.filter((x) => !ticks.has(x.id)).length;
      count.textContent = left ? `${num(left)} of ${num(hunks.length)} left` : 'all checked';
      box.classList.toggle('done', left === 0);
    };
    const open = page.summaryOpen ?? true;
    const head = el('button', {
      type: 'button',
      class: 'cs-head',
      'aria-expanded': String(open),
      onclick: () => {
        page.summaryOpen = !open;
        draw(files, all);
      },
    }, el('span', { class: 'chevron', 'aria-hidden': 'true' }), el('b', {}, 'What changed'),
    el('span', { class: 'muted' }, `${plural(hunks.length, 'change')} in ${plural(files.length, 'file')}`), ' · ', count);
    counted();
    if (!open) {
      box.replaceChildren(head);
      return;
    }
    const shown = all || hunks.length <= SUMMARY_FIRST + 3 ? hunks : hunks.slice(0, SUMMARY_FIRST);
    const list = el('ul', { class: 'cs-list' });
    let last = null;
    for (const { f, h, id } of shown) {
      if (f !== last) {
        last = f;
        list.append(el('li', { class: 'cs-file' }, el('span', { class: 'muted' }, dirOf(f.new)), f.new.slice(dirOf(f.new).length)));
      }
      const tick = el('input', {
        type: 'checkbox',
        checked: ticks.has(id) || null,
        'aria-label': `Checked ${f.new}:${h.line}`,
        onchange: (e) => {
          if (e.target.checked) ticks.add(id);
          else ticks.delete(id);
          e.target.closest('li').classList.toggle('ticked', e.target.checked);
          counted();
        },
      });
      const section = sectionOf.get(byPath.get(f.new));
      list.append(el('li', { class: `cs-item${ticks.has(id) ? ' ticked' : ''}` }, tick,
        el('button', {
          type: 'button',
          class: 'cs-go',
          disabled: !section || null,
          title: `Go to ${f.new}:${h.line}`,
          onclick: () => section?.reveal((body) => body.revealLine?.(h.side, h.line)),
        }, el('span', { class: 'cs-fn' }, h.func || (h.side === '-' ? `deleted at line ${h.line}` : `line ${h.line}`)),
        el('span', { class: 'fstat' }, h.add > 0 && el('span', { class: 'add' }, `+${num(h.add)}`), h.add > 0 && h.del > 0 && ' ',
          h.del > 0 && el('span', { class: 'del' }, `−${num(h.del)}`)),
        el('span', { class: 'cs-line muted' }, `:${h.line}`))));
    }
    box.replaceChildren(...[head, list, shown.length < hunks.length && el('button', {
      type: 'button',
      class: 'btn small cs-more',
      onclick: () => draw(files, true),
    }, `Show all ${num(hunks.length)}`)].filter(Boolean));
  };
  box.append(el('div', { class: 'cs-head muted' }, 'Reading what changed…'));
  const params = diffParams();
  params.set('from', d.from);
  params.set('to', d.to);
  // fetchView answers with the data itself once it has it: a diff drawn
  // again (split, back, a mark) takes the list from there.
  Promise.resolve(fetchView(page.cache ||= new Map(), `${prPath(page.pr)}/hunks?${params}`)).then(
    (res) => box.isConnected && (res.files?.length ? draw(res.files, false) : box.remove()),
    (err) => box.isConnected && box.replaceChildren(el('div', { class: 'cs-head muted' }, `Could not list what changed: ${err.message}`)),
  );
  return box;
}

// diffMap is the strip along the right edge of a diff, the whole diff
// scaled to the window's height: each file a band as tall as it stands,
// green as far as its lines are added and red for the rest, faint once
// viewed, and the part on the screen framed. A click or a drag on it scrolls
// there. It draws on a canvas, at most once a frame, so a diff of thousands
// of files costs one pass; a diff that fits in about a screen and a half
// draws none.
function diffMap(box, files, sections, viewed) {
  const canvas = el('canvas', { 'aria-hidden': 'true' });
  const strip = el('div', { class: 'diff-map', title: 'Map of the diff: click or drag to go there', hidden: true }, canvas);
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(draw);
  };
  const sized = new ResizeObserver(queue);
  const stop = () => {
    sized.disconnect();
    window.removeEventListener('scroll', queue);
    window.removeEventListener('resize', queue);
  };
  const frame = () => {
    const top = stickyOffset();
    return { top, shown: screenBottom() - top, at: box.getBoundingClientRect().top, total: box.offsetHeight };
  };
  function draw() {
    queued = false;
    if (!box.isConnected) {
      stop();
      return;
    }
    const { top, shown, at, total } = frame();
    strip.hidden = total < shown * 1.5;
    if (strip.hidden) return;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(strip);
    const [add, del, none, edge] = ['--map-add', '--map-del', '--map-none', '--map-frame'].map((v) => css.getPropertyValue(v).trim());
    const k = h / total;
    sections.forEach((s, i) => {
      const f = files[i];
      const lines = f.add + f.del;
      const tall = s.offsetHeight * k;
      const [y, bh] = [s.offsetTop * k, Math.max(1, tall >= 4 ? tall - 1 : tall)];
      const aw = lines ? (w * f.add) / lines : 0;
      g.globalAlpha = viewed.has(f) ? 0.2 : 0.6;
      if (!lines) {
        g.fillStyle = none;
        g.fillRect(0, y, w, bh);
        return;
      }
      g.fillStyle = add;
      g.fillRect(0, y, aw, bh);
      g.fillStyle = del;
      g.fillRect(aw, y, w - aw, bh);
    });
    // The part on the screen: veiled and framed, at least a few pixels tall.
    const vh = Math.max(6, shown * k);
    const vy = Math.min(Math.max(0, (top - at) * k), h - vh);
    g.fillStyle = edge;
    g.globalAlpha = 0.18;
    g.fillRect(0, vy, w, vh);
    g.globalAlpha = 1;
    g.strokeStyle = edge;
    g.lineWidth = 1.5;
    g.strokeRect(0.75, vy + 0.75, w - 1.5, vh - 1.5);
  }
  // A point of the strip scrolls the diff so that place stands in the
  // middle of the screen.
  const go = (e) => {
    const { top, shown, at, total } = frame();
    const r = canvas.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    window.scrollTo({ top: window.scrollY + at + share * total - top - shown / 2 });
  };
  strip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    strip.setPointerCapture(e.pointerId);
    go(e);
  });
  strip.addEventListener('pointermove', (e) => {
    if (strip.hasPointerCapture(e.pointerId)) go(e);
  });
  sized.observe(box);
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue, { passive: true });
  return { strip, queue };
}

// folderRows lays the files of one list of the tree out as GitHub does: a
// row for each folder, under its parent, and the files under their folder.
// A chain of folders that hold nothing but the next one is one row,
// src/main/java. The files come folder by folder (byFolder), so each folder's
// files and subfolders are a run of the list. It gives, for each file in
// order, the folder rows that come before it and how deep it sits.
function folderRows(paths) {
  const node = () => ({ kids: new Map(), files: 0 });
  const root = node();
  for (const p of paths) {
    let n = root;
    for (const s of dirOf(p).split('/').slice(0, -1)) {
      if (!n.kids.has(s)) n.kids.set(s, node());
      n = n.kids.get(s);
    }
    n.files++;
  }
  const rowOf = new Map();
  const lay = (n, path, depth) => {
    for (const [name, kid] of n.kids) {
      let [label, at, k] = [name, `${path}${name}/`, kid];
      while (k.files === 0 && k.kids.size === 1) {
        const [[s, only]] = k.kids;
        [label, at, k] = [`${label}/${s}`, `${at}${s}/`, only];
      }
      rowOf.set(at, { label, path: at, depth });
      lay(k, at, depth + 1);
    }
  };
  lay(root, '', 0);
  let before = [];
  return paths.map((p) => {
    const dir = dirOf(p);
    const chain = [];
    for (let i = dir.indexOf('/'); i >= 0; i = dir.indexOf('/', i + 1)) {
      const row = rowOf.get(dir.slice(0, i + 1));
      if (row) chain.push(row);
    }
    let same = 0;
    while (same < chain.length && chain[same] === before[same]) same++;
    before = chain;
    return { dirs: chain.slice(same), depth: chain.length };
  });
}

// foldedAway tells whether a closed folder holds the path: a file's folder,
// or a folder row's own path, which its own closing leaves shown.
const foldedAway = (page, path, self = null) => [...page.shutDirs].some((p) => p !== self && path.startsWith(p));

// folderItem is a folder's row of the tree: a click opens or closes it, and
// it stays so while the page does, in each group the folder is in.
function folderItem(page, r) {
  const shut = page.shutDirs.has(r.path);
  const li = el('li', { class: `dir${shut ? ' shut' : ''}`, 'data-path': r.path, style: `--depth: ${r.depth}` });
  const button = el('button', {
    type: 'button',
    class: 'dir-row',
    tabindex: '-1',
    title: r.path,
    'aria-expanded': String(!shut),
    onclick: () => {
      const open = page.shutDirs.has(r.path);
      if (open) page.shutDirs.delete(r.path);
      else page.shutDirs.add(r.path);
      for (const row of page.tree.querySelectorAll(`li.dir[data-path="${CSS.escape(r.path)}"]`)) {
        row.classList.toggle('shut', !open);
        row.firstChild.setAttribute('aria-expanded', String(open));
      }
      for (const x of page.tree.querySelectorAll('li[data-dir], li[data-path]')) {
        x.classList.toggle('away', x.dataset.path ? foldedAway(page, x.dataset.path, x.dataset.path) : foldedAway(page, x.dataset.dir));
      }
    },
  }, el('span', { class: 'chevron', 'aria-hidden': 'true' }), el('span', { class: 'ficon', 'aria-hidden': 'true', html: ICON.folder }),
  el('span', { class: 'name' }, el('bdi', {}, r.label)));
  li.classList.toggle('away', foldedAway(page, r.path, r.path));
  li.append(button);
  return li;
}

// ICON holds the tree's glyphs, drawn in the colour of their text.
const glyph = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">${d}</svg>`;
const ICON = {
  folder: glyph('<path d="M1.75 2.5h3.9c.5 0 .97.24 1.25.65l.6.85h6.75c.97 0 1.75.78 1.75 1.75v6.5c0 .97-.78 1.75-1.75 1.75H1.75C.78 14 0 13.22 0 12.25v-8C0 3.28.78 2.5 1.75 2.5Z"/>'),
  file: glyph('<path d="M3.75 1.5a.25.25 0 0 0-.25.25v12.5c0 .14.11.25.25.25h8.5a.25.25 0 0 0 .25-.25V5.5H9.75A1.75 1.75 0 0 1 8 3.75V1.5Zm5.75.56v1.69c0 .14.11.25.25.25h1.69ZM2 1.75C2 .78 2.78 0 3.75 0h5.09c.46 0 .9.18 1.23.51l3.42 3.42c.33.33.51.77.51 1.23v9.09A1.75 1.75 0 0 1 12.25 16h-8.5A1.75 1.75 0 0 1 2 14.25Z"/>'),
};
const SQUARE = '<path d="M2.75 1h10.5c.97 0 1.75.78 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.78 1.78 1 2.75 1Zm0 1.5a.25.25 0 0 0-.25.25v10.5c0 .14.11.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Z"/>';
const STATUS_ICON = {
  A: glyph(`${SQUARE}<path d="M8 4.5a.75.75 0 0 1 .75.75v2h2a.75.75 0 0 1 0 1.5h-2v2a.75.75 0 0 1-1.5 0v-2h-2a.75.75 0 0 1 0-1.5h2v-2A.75.75 0 0 1 8 4.5Z"/>`),
  D: glyph(`${SQUARE}<path d="M4.5 8a.75.75 0 0 1 .75-.75h5.5a.75.75 0 0 1 0 1.5h-5.5A.75.75 0 0 1 4.5 8Z"/>`),
  M: glyph(`${SQUARE}<circle cx="8" cy="8" r="2"/>`),
  R: glyph(`${SQUARE}<path d="M8.47 4.97a.75.75 0 0 1 1.06 0l2.5 2.5a.75.75 0 0 1 0 1.06l-2.5 2.5a.75.75 0 1 1-1.06-1.06l1.22-1.22H4.75a.75.75 0 0 1 0-1.5h4.94L8.47 6.03a.75.75 0 0 1 0-1.06Z"/>`),
};
STATUS_ICON.C = STATUS_ICON.R;
STATUS_ICON.T = STATUS_ICON.M;

// filterTree shows the files of the tree whose path holds the text of its
// filter box, in any case; the others hide, and so do the folder rows and
// the groups they leave empty. It filters the tree, not the diff.
function filterTree(page) {
  const q = (page.treeQuery || '').trim().toLowerCase();
  const status = page.treeStatus;
  const list = page.tree.querySelector('.tree-list');
  if (!list) return;
  let any = false;
  for (const ul of [list, ...list.querySelectorAll('ul')]) {
    const rows = [...ul.children];
    for (const li of rows) {
      if (!li.firstChild?.section) continue;
      li.hidden = (Boolean(q) && !li.firstChild.section.path.toLowerCase().includes(q))
        || (Boolean(status) && li.firstChild.section.triage?.() !== status);
      any ||= !li.hidden;
    }
    // A folder shows while a file of its run of rows does.
    rows.forEach((li, i) => {
      if (!li.matches('.dir')) return;
      let left = false;
      for (let j = i + 1; j < rows.length && (rows[j].dataset.path ?? rows[j].dataset.dir ?? '').startsWith(li.dataset.path) && !left; j++) {
        left = Boolean(rows[j].firstChild?.section) && !rows[j].hidden;
      }
      li.hidden = !left;
    });
  }
  // A group the filter leaves files of says how many: 3 of 16. Its lines,
  // which count all 16, hide meanwhile, so no total stands beside the 3 it
  // does not add up. The tree's head keeps its own: it counts the whole
  // diff, as the tab and the meter do, with no filtered count beside it.
  for (const g of list.querySelectorAll(':is(.owner-group, .gen-group)')) {
    const left = g.querySelectorAll('li:not(.dir, .gen-group, [hidden])').length;
    const n = g.querySelector('summary > .n');
    n.textContent = ` ${q || status ? `${num(left)} of ` : ''}${num(Number(n.dataset.n))}`;
    g.querySelector('summary > .fstat').hidden = Boolean(q || status);
    g.hidden = !left;
  }
  page.tree.querySelector('.tree-none').hidden = any || !(q || status);
}

// BASE_TOUCHED says why a file wears the base's mark.
const BASE_TOUCHED = 'The base branch changed this file too between the two revisions, and the replay left its changes out: the code round the author\'s change may have moved under it.';

// fileSection is one file of a diff. Its header and body are built when it
// first comes near the screen or is jumped to: until then a file costs one
// empty element, however many files the diff has.
function fileSection(f, { viewed: marks, autoOpen, conflict, near, loader, previous, prTag, moves, owners, inGroup, lines, onViewed, comments, most = 1, again = false, baseTouched = false }) {
  const wasViewed = marks.has(f);
  // What the file stands for before it is drawn: its height when this diff
  // was last drawn, else a guess from its line counts.
  const estimate = previous?.open && previous.height > 60 ? previous.height - sizes.closedFile
    : Math.min(sizes.line * Math.ceil((f.add + f.del) * 1.3 + 4), 200000);
  const name = f.old !== f.new ? `${f.old} → ${f.new}` : f.new;
  // The keys put the focus on the file, so Enter opens and closes it.
  const section = el('section', { class: f.generated ? 'file collapsed generated' : 'file collapsed', tabindex: '-1' });
  section.fileKey = fileKey(f);
  section.path = name;
  section.newPath = f.new;
  let body = null;
  let notes = null; // the review threads on the file and your drafts for it
  let li = null;
  let loadHint = null;
  let fold = null;
  let state = 'idle'; // idle, loading, shown
  let isNear = false;
  let onShown = null; // a jump to a line, waiting for the patch to be drawn
  const isOpen = () => !section.classList.contains('collapsed');
  const show = async () => {
    if (!body || state !== 'idle' || !isOpen()) return;
    loadHint?.remove();
    // Until the diff is drawn, a thread on a line waits for it; a file that
    // draws no line lists it over the file.
    if (f.binary) {
      body.drawsLine = () => false;
      body.innerHTML = '<div class="file-note">Binary file changed.</div>';
      state = 'shown';
      drawComments();
      return;
    }
    state = 'loading';
    body.style.minHeight = `${estimate}px`;
    const res = await loader(f, section, () => isNear && section.isConnected && isOpen());
    if (!res) {
      state = 'idle'; // it left the screen before its turn: asked again when back
      return;
    }
    body.style.minHeight = '';
    if (res.failed) {
      state = 'idle';
      body.innerHTML = `<div class="file-note error">Could not load this file: ${esc(res.error)}</div>`;
      body.drawsLine = () => false;
      drawComments();
      return;
    }
    state = 'shown';
    renderBody(body, f, res, near, moves, (start, count) => lines(f, start, count), comments);
    onShown?.();
    onShown = null;
  };
  const setOpen = (open) => {
    section.classList.toggle('collapsed', !open);
    fold?.setAttribute('aria-expanded', String(open));
    const room = `${open && state !== 'shown' ? estimate + sizes.closedFile : sizes.closedFile}px`;
    // Off screen the browser sizes the section from contain-intrinsic-size;
    // on screen but not built yet, min-height keeps its room.
    section.style.containIntrinsicSize = `auto ${room}`;
    if (!body) section.style.minHeight = room;
    if (open && isNear) show();
  };
  // A modified file, most of them, wears no badge: the others stand out.
  const badge = () => f.status !== 'M' && el('span', { class: `fstatus s-${f.status}`, title: STATUS[f.status] }, f.status);
  const conflictTag = () => conflict && el('span', { class: 'tag conflict', title: conflict }, 'conflict');
  const baseTag = () => baseTouched && el('span', { class: 'tag base-touched', title: BASE_TOUCHED }, '⟲ base');
  const genTag = () => f.generated && el('span', {
    class: 'tag generated',
    title: `${f.generated.detail}\nGenerated files start closed; open one to load it.`,
  }, 'generated');
  // A side that changed nothing is faint.
  const stat = () => el('span', { class: 'fstat' }, el('span', { class: f.add ? 'add' : 'add zero' }, `+${num(f.add)}`), ' ',
    el('span', { class: f.del ? 'del' : 'del zero' }, `−${num(f.del)}`));
  // The tree is made of links, which cannot hold the tags' own: there the
  // pull requests of a stack are dots of their colour, five at most and an
  // ellipsis for the others, so the name keeps its room; a count there would
  // read as one of the file's lines. The header has room for all of them.
  const prTags = (link) => {
    if (!prTag || !f.prs?.length) return false;
    const rest = link || f.prs.length <= 5 ? [] : f.prs.slice(4);
    return el('span', { class: 'pr-tags' }, (rest.length ? f.prs.slice(0, 4) : f.prs).map((n) => prTag(n, link)),
      rest.length > 0 && el('span', { class: 'more', title: `Also changed by ${rest.map((n) => `#${n}`).join(', ')}` }, '…'));
  };
  // Its code owners in a run of text, yours lit; the title says which are
  // you and the rules of CODEOWNERS that name them. In the tree, out of the
  // owners' groups, only whether it is yours.
  const ownerTags = () => owners && el('span', {
    class: 'owner-tags',
    title: [...(f.owners?.names || []).map((n) => (owners.isMe(n)
      ? `${n}: ${n.toLowerCase() === `@${owners.me.login}`.toLowerCase() ? 'you' : 'a team you are in'}` : n)), owners.rules(f)].join('\n'),
  }, f.owners?.names.length ? f.owners.names.map((n, i) => [i > 0 && ', ', owners.isMe(n) ? el('b', {}, ownerName(n)) : ownerName(n)])
    : el('i', {}, 'no owner'));
  const yours = owners && !inGroup && owners.yours(f);
  // The lines of it that moved within the diff, which it draws dimmed.
  const movedLines = movedCount(f);
  // The review comments on the file, which its row of the tree counts: the
  // open threads, and your drafts but the replies to an open one, which count
  // with their thread. The diff of a stack takes none.
  const reviewCount = () => {
    if (comments.stack) return null;
    const threads = threadsOf(comments.page).filter((t) => t.path === f.new);
    const open = new Set(threads.filter((t) => !t.resolved).map((t) => t.id));
    const drafts = draftsOf(comments.page.pr).filter((d) => d.path === f.new);
    return {
      n: open.size + drafts.filter((d) => !open.has(d.thread)).length,
      open: open.size,
      resolved: threads.length - open.size,
      drafts: drafts.length,
    };
  };
  // A bubble and the count, filled while drafts of yours wait: told by its
  // shape, not the accent; the row's title says it in words.
  const notesTag = () => {
    const c = reviewCount();
    return c?.n > 0 && el('span', { class: `notes${c.drafts ? ' mine' : ''}`, 'aria-hidden': 'true' }, num(c.n));
  };
  const notesLine = () => {
    const c = reviewCount();
    return c && [c.open && plural(c.open, 'open review thread'),
      c.resolved && (c.open ? `${num(c.resolved)} resolved` : plural(c.resolved, 'resolved review thread')),
      c.drafts && plural(c.drafts, 'draft of yours', 'drafts of yours')].filter(Boolean).join(', ');
  };
  // The tree's row is named by the file's path and its tags, in words.
  const rowTitle = (viewedNow) => [f.new, f.old !== f.new && `Renamed from ${f.old}`, f.status !== 'M' && f.status !== 'R' && STATUS[f.status],
    conflict && 'conflict', baseTouched && 'base changed too', again && !viewedNow && 'changed since you viewed it', f.generated && 'generated',
    yours && 'yours', viewedNow && 'viewed', notesLine()].filter(Boolean).join('\n');
  section.prepare = () => {
    if (body) return;
    section.style.minHeight = '';
    body = el('div', { class: 'file-body' });
    // The patch, drawn or shown further by an expander, may now draw the
    // lines of drafts the list holds.
    body.onLines = () => drawComments();
    if (isOpen()) body.style.minHeight = `${estimate}px`;
    const viewed = el('input', { type: 'checkbox', checked: marks.has(f) });
    const showViewed = (on) => {
      viewed.checked = on;
      li?.classList.toggle('viewed', on);
      if (li) li.firstChild.title = rowTitle(on);
      onViewed();
    };
    viewed.addEventListener('change', async () => {
      const on = viewed.checked;
      showViewed(on);
      setOpen(!on);
      if (on && section.getBoundingClientRect().top < stickyOffset()) scrollToFile(section);
      const done = viewedQueue.then(() => marks.set(f, on));
      viewedQueue = done.catch(() => {});
      try {
        await done;
      } catch (err) {
        showViewed(marks.has(f));
        alert(`Could not mark ${name} ${on ? 'viewed' : 'not viewed'}: ${err.message}`);
      }
      onViewed();
    });
    const big = !f.generated && f.add + f.del > AUTO_OPEN_FILE && el('span', { class: 'tag', title: 'Big diffs start closed; open it to load it' }, 'large');
    // A click anywhere on the header opens the file; the button says so, and
    // the chevron is a button for the keyboard.
    loadHint = f.generated ? el('button', { class: 'linkish load-diff', type: 'button' }, 'Load diff') : null;
    fold = el('button', { class: 'fold', type: 'button', title: 'Open or close the file (za)', 'aria-label': `Open or close ${name}`,
      'aria-expanded': String(isOpen()) }, el('span', { class: 'chevron' }));
    // Comment writes a comment on the whole file; its click opens no file.
    const comment = !comments.stack && el('button', {
      class: 'btn small ctl comment',
      type: 'button',
      'data-key': `comment:${f.new}`,
      title: 'Comment on the whole file, in your review',
      onclick: (e) => {
        e.stopPropagation();
        openComposer(comments.page, { path: f.new });
      },
    }, 'Comment');
    const head = el('header', {
      class: 'file-head',
      onclick: (e) => {
        if (!e.target.closest('label, a')) setOpen(!isOpen());
      },
    }, fold, badge() || el('span', { class: 'fstatus-slot' }), pathLabel(f, name),
    prTags(true), ownerTags(), conflictTag(), baseTag(), genTag(), big, loadHint,
    movedLines > 0 && el('span', { class: 'moved', title: `${plural(movedLines, 'line')} moved within the diff are dimmed` }, `${num(movedLines)} moved`),
    stat(), comment,
    el('label', {
      class: 'viewed',
      title: marks.whole ? 'Marks the file viewed in every diff with this version of it, and on GitHub when it is the version of the latest push (v)'
        : `Marks the file viewed in ${marks.label} only: this diff starts neither from the base nor from the revision you marked reviewed, so it may not show all of the file's changes, and GitHub is not told (v)`,
    }, viewed, 'Viewed', !marks.whole && el('span', { class: 'scope' }, `· ${marks.label}`)));
    notes = el('div', {
      class: 'file-comments',
      onclick: (e) => {
        const button = e.target.closest('button[data-act]');
        if (!button) return;
        // A button in the head of a folded thread leaves it folded.
        e.preventDefault();
        if (button.dataset.act === 'threads') {
          const shown = (comments.page.threadsShown ||= new Set());
          if (!shown.delete(f.new)) shown.add(f.new);
          section.drawReview();
          return;
        }
        // A draft's line in the list goes to the draft under it. The list
        // links only the drafts the diff draws, so the composer, which
        // deletes a draft too, is only the way out should it not find one.
        if (button.dataset.act === 'goto') {
          const d = draftsOf(comments.page.pr).find((x) => x.id === button.closest('[data-draft]').dataset.draft);
          if (d) section.reveal((shown) => shown.revealDraft?.(d) || openComposer(comments.page, { draft: d }));
          return;
        }
        if (!threadAct(comments.page, button)) draftAct(comments.page, button.closest('[data-draft]')?.dataset.draft, button.dataset.act);
      },
    });
    section.append(head, notes, body);
    drawComments();
  };
  // drawComments lists, between the header and the body, the review threads
  // on the file the View menu shows, and any it keeps (threadKept), each
  // with your replies to it, but those the diff draws under their lines; a
  // line counts the others, with a button that shows them in this file, or
  // hides them again, there and under the lines. Then come your other
  // drafts for it, one line each: the diff may not draw the lines they are on.
  // The ones on the code the built-in view shows on their side, as
  // lineDrafts finds them, on a line the drawn diff holds, as revealDraft
  // finds it, are links to them under their lines. A diff between two
  // revisions leaves out the lines neither changed: a draft on one keeps
  // its Edit and Delete here, until an expander shows its line. Before the
  // file is drawn no draft is under its line, and the list draws again
  // once it is (onLines).
  const drawComments = () => {
    if (comments.stack) return;
    const { page } = comments;
    const at = (t) => (t.file ? 0 : t.line || t.originalLine);
    const threads = threadsOf(page).filter((t) => t.path === f.new).sort((a, b) => at(a) - at(b));
    const drafts = draftsOf(page.pr).filter((d) => d.path === f.new);
    const replies = (t) => drafts.filter((d) => d.thread === t.id);
    const all = Boolean(page.threadsShown?.has(f.new));
    const hidden = threads.filter((t) => threadHidden(t) && !threadKept(page, t, replies(t)));
    const shown = threads.filter((t) => threadShown(page, t, replies(t)) && !(lineThread(comments, t) && (body?.drawsLine?.(t) ?? true)));
    const ids = new Set(threads.map((t) => t.id));
    const others = drafts.filter((d) => !ids.has(d.thread));
    const under = (d) => comments.builtin && d.line > 0 && d.blob === (d.side === 'LEFT' ? f.oldBlob : f.blob)
      && Boolean(body?.drawsLine?.(d));
    keepFocus(notes, () => notes.replaceChildren(...shown.map((t) => threadBox(page, t, replies(t))),
      ...(hidden.length ? [el('button', {
        class: 'linkish threads-more',
        type: 'button',
        'data-act': 'threads',
        'data-key': `threads:${f.new}`,
        'aria-expanded': String(all),
        title: `${all ? 'Hide them again' : 'Show them in this file'}: the View menu picks the review threads the files show`,
      }, all ? `Hide ${hiddenText(hidden)}` : `${hiddenText(hidden)} hidden · Show`)] : []),
      ...(others.length ? [el('ul', { class: 'draft-list' }, others.map((d) => draftItem(page, d, under(d))))] : [])), section);
  };
  // showNotes counts the review comments again on the file's row of the
  // tree, once the tree has built it, in place: the tree keeps its focus,
  // filter and scroll.
  const showNotes = () => {
    if (!li) return;
    const a = li.firstChild;
    a.querySelector(':scope > .notes')?.remove();
    const tag = notesTag();
    if (tag) a.querySelector(':scope > .fstat').before(tag);
    a.title = rowTitle(li.classList.contains('viewed'));
  };
  // drawReview shows the review as it is now: the count on the file's row,
  // which the tree may have built before the file, the threads and drafts
  // above the body and, when drafts says they changed, those under its lines.
  section.drawReview = () => {
    showNotes();
    if (!body) return;
    drawComments();
    body.redrawNotes?.();
  };
  section.setOpen = setOpen;
  section.isOpen = isOpen;
  section.onNear = (n) => {
    isNear = n;
    if (n) {
      section.prepare();
      show();
    }
  };
  // reveal opens the file, with the focus, and shows a place in it, by
  // show, once its patch is drawn: a line of a side, a draft under its line.
  // Not when the reader went elsewhere meanwhile: scrolled, jumped or closed
  // it, which takes the file off the pin.
  section.reveal = (show) => {
    section.prepare();
    setOpen(true);
    jumpTo(section);
    onShown = () => {
      if (pinned === section && section.isConnected && isOpen()) show(body);
    };
    if (state === 'shown') {
      onShown();
      onShown = null;
    }
  };
  // The row of the file in the tree: its tick, its badge, its name and its
  // marks. It knows its file, so the keys that act on a file act on it. A
  // click opens the file and goes there with the focus; Enter does the same
  // and leaves the focus in the tree, so j Enter j Enter walks the files.
  section.listItem = () => {
    const a = el('a', {
      href: '#',
      tabindex: '-1',
      'data-key': `file:${f.new}`,
      title: rowTitle(wasViewed),
      onclick: (e) => {
        e.preventDefault();
        const fromKeys = a.matches(':focus-visible');
        // A file clicked in the column above the diff folds it, so the file
        // comes up under the bars; from the keys the cursor stays in it.
        if (!fromKeys) current?.side?.classList.add('folded');
        section.prepare();
        setOpen(true);
        scrollToFile(section);
        if (!fromKeys) section.focus({ preventScroll: true });
      },
    }, el('span', { class: 'ficon tick', 'aria-hidden': 'true', html: ICON.file }),
    el('span', { class: 'name' }, f.new.slice(dirOf(f.new).length)),
    prTags(false),
    conflict && el('span', { class: 'conflict-mark', 'aria-hidden': 'true' }, '!'),
    baseTouched && el('span', { class: 'base-mark', 'aria-hidden': 'true' }, '⟲'),
    yours && el('span', { class: 'yours-dot', 'aria-hidden': 'true' }),
    notesTag(),
    stat(),
    el('span', { class: `ficon st-icon s-${f.status}`, 'aria-hidden': 'true', html: STATUS_ICON[f.status] || STATUS_ICON.M }));
    // Its bar: a square root of its share, so a small file still shows,
    // green as far as its lines are added and red for the rest.
    if (f.add + f.del > 0) {
      a.classList.add('sized');
      a.style.setProperty('--size', Math.min(1, Math.sqrt((f.add + f.del) / most)).toFixed(3));
      a.style.setProperty('--adds', `${((100 * f.add) / (f.add + f.del)).toFixed(1)}%`);
    }
    a.section = section;
    section.treeLink = a;
    return (li = el('li', { class: wasViewed ? 'viewed' : again ? 'again' : '' }, a));
  };
  setOpen(previous ? previous.open : autoOpen && !wasViewed);
  near.observe(section);
  return section;
}

// bodyLoader fetches the patches of files, batching the ones asked for in
// the same moment, and keeps them for the page so drawing the diff again
// (split view, coming back to it) does not fetch them again. A file that is
// no longer wanted (it left the screen, the view was replaced) when its turn
// comes is dropped, so the file on screen never waits behind them. The files
// on screen go first, then the nearest. An external engine answers a batch
// only once it rendered every file of it, so with one each file goes on its
// own, three at a time: the browser opens six connections to a host, and the
// page's other requests need some.
function bodyLoader(page, d) {
  const engine = engineOptions(page);
  const { ws, algo } = prefs;
  const prefix = `${d.from}..${d.to}|${ws ? 'ws' : ''}|${algo}|${engine ? JSON.stringify(engine) : 'builtin'}`;
  page.bodies ||= new Map();
  page.bodiesSize ||= 0;
  const size = (res) => res.diff.length + (res.html?.length || 0);
  const remember = (key, res) => {
    const old = page.bodies.get(key);
    if (old) {
      page.bodies.delete(key);
      page.bodiesSize -= size(old);
    }
    page.bodies.set(key, res);
    page.bodiesSize += size(res);
    for (const [k, v] of page.bodies) {
      if (page.bodiesSize <= BODY_CACHE || k === key) break;
      page.bodies.delete(k);
      page.bodiesSize -= size(v);
    }
  };
  const weight = (f) => f.add + f.del + 10;
  const queue = [];
  let inFlight = 0;
  let scheduled = false;
  const drop = () => {
    while (queue.length && !queue[0].wanted()) queue.shift().resolve(null);
  };
  // away is how far a file is from the screen, under the bars: 0 on it.
  const away = (section, top) => {
    const r = section.getBoundingClientRect();
    return r.bottom < top ? top - r.bottom : Math.max(0, r.top - window.innerHeight);
  };
  const pump = () => {
    scheduled = false;
    const top = stickyOffset();
    for (const item of queue) item.away = away(item.section, top);
    queue.sort((a, b) => a.away - b.away);
    for (drop(); queue.length && inFlight < (engine ? 3 : 2); drop()) {
      const batch = [];
      let lines = 0;
      while (queue.length && batch.length < (engine ? 1 : 100) && (!batch.length || lines + weight(queue[0].f) <= 20000)) {
        lines += weight(queue[0].f);
        batch.push(queue.shift());
        drop();
      }
      inFlight++;
      api(`${prPath(page.pr)}/files`, {
        method: 'POST',
        body: { from: d.from, to: d.to, files: batch.map(({ f }) => ({ old: f.old, new: f.new })), ws, algo, ...engine },
      }).then((res) => batch.forEach((item, i) => {
        remember(item.key, res.files[i]);
        item.resolve(res.files[i]);
      })).catch((err) => batch.forEach((item) => item.resolve({ diff: '', failed: true, error: err.message })))
        .finally(() => {
          inFlight--;
          pump();
        });
    }
  };
  return (f, section, wanted = () => true) => {
    const key = `${prefix}|${f.old}|${f.new}`;
    const hit = page.bodies.get(key);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      queue.push({ f, section, key, resolve, wanted });
      if (!scheduled) {
        scheduled = true;
        setTimeout(pump, 0);
      }
    });
  };
}

// renderBody draws a file's patch. In the built-in view a line's number takes
// a review comment, by what the diff takes of them, comments.
function renderBody(body, f, res, near, moves, fetchLines, comments) {
  body.drawsLine = () => false;
  if (res.html != null) {
    const lines = (res.html.match(/\n/g) || []).length + 1;
    body.replaceChildren(lazyBox(near, lines * sizes.ansiLine + 16, () => `<pre class="ansi">${res.html}</pre>`));
    body.onLines?.();
    return;
  }
  const model = fileModel(res.diff);
  const notes = [
    res.error && `${prefs.engine} could not render this file, so it is shown with the built-in view: ${res.error}`,
    model.notes.length && `File ${model.notes.join(', ')}.`,
  ].filter(Boolean).map((n) => `<div class="file-note">${esc(n)}</div>`).join('');
  if (!model.chunks.length) {
    const what = model.binary ? 'Binary file changed.'
      : { R: 'File renamed without changes.', A: 'Empty file added.', D: 'Empty file deleted.' }[f.status] || 'No textual changes.';
    body.innerHTML = notes || `<div class="file-note">${what}</div>`;
    body.onLines?.();
    return;
  }
  // An added or deleted file has lines on one side only: split view would
  // leave the other half empty, so it is drawn as one side, without the
  // column of numbers of the side it lacks or its one "@@ -0,0" hunk header.
  model.whole = { A: 'added', D: 'deleted' }[f.status] || '';
  model.split = prefs.split && !model.whole;
  model.moved = movedLines(f);
  model.moveLabel = (m) => moves.label(f, m);
  model.lang = syntax.languageOf(f.new);
  // The lines an expander shows, by their number on the new side; a deleted file has no new side to show.
  model.texts = new Map();
  model.gaps = f.status === 'D' ? new Map() : gapsOf(model.lines);
  model.page = comments.page;
  model.notes = lineNotes(comments, f);
  model.notesSeen = JSON.stringify([...(model.notes || [])]);
  // The sides whose lines take comments light their numbers, the others dim them.
  const takes = comments.builtin && res.hunks?.length > 0;
  body.classList.toggle('takes-right', takes && comments.right);
  body.classList.toggle('takes-left', takes && comments.left);
  body.innerHTML = notes;
  const boxes = model.chunks.map((chunk) => {
    const draw = () => chunkTable(model, chunk);
    const box = lazyBox(near, chunkRows(model, chunk) * sizes.line, draw);
    // redraw draws the chunk again, with the lines its expanders have shown since.
    box.redraw = () => {
      box.innerHTML = draw();
      showPicked(box);
    };
    // ]c and [c find the hunks of a chunk not drawn yet by this; the file of
    // one side draws no hunk header, so they stop at the file itself.
    box.hunks = !chunk.slice && !model.whole && model.lines.slice(chunk.from, chunk.to).some((l) => l[0] === '@');
    return box;
  });
  // expandGap shows more of a gap, from the new side of the file, and draws its chunk again.
  const expandGap = async (btn) => {
    const row = btn.closest('tr.expander');
    const gap = model.gaps.get(row.dataset.gap);
    const act = btn.dataset.act;
    const rest = gap.hi - gap.lo + 1;
    const count = Math.min(act === 'all' ? EXPAND_MAX : EXPAND_STEP, rest);
    const start = act === 'up' ? gap.hi - count + 1 : gap.lo;
    row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    let got;
    try {
      got = await fetchLines(start, count);
    } catch (err) {
      // The error goes under the row's text, which may be its hunk's
      // header, and the arrows try again.
      const cell = row.lastElementChild;
      cell.querySelector('.file-note')?.remove();
      cell.insertAdjacentHTML('beforeend', `<div class="file-note error">Could not load these lines: ${esc(err.message)}</div>`);
      row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      return;
    }
    got.lines.forEach((s, k) => model.texts.set(start + k, { s, i: model.lines.push(` ${s}`) - 1 }));
    if (act === 'up') gap.hi = start - 1;
    else gap.lo = start + got.lines.length;
    // The end of the file is known once a line of it is asked for.
    if (gap.hi === Infinity) gap.hi = got.total;
    row.closest('.chunk').redraw();
    body.onLines?.();
  };
  body.append(...boxes);
  // revealLine draws the chunk that holds a line of a side, the first line
  // of a move or any changed one, scrolls to it and flashes it.
  body.revealLine = (side, line) => {
    const box = boxes[chunkOf(model, side, line)];
    box?.onNear(true);
    const row = (box?.querySelector(`[data-mv="${side}${line}"]`) || box?.querySelector(`td.ln[data-${side === '-' ? 'o' : 'n'}="${line}"]`))?.closest('tr');
    if (!row) return;
    scrollToLine(row);
    row.classList.add('flash');
    row.addEventListener('animationend', () => row.classList.remove('flash'), { once: true });
  };
  // draftChunk is the index of the chunk that draws the line a draft is on,
  // -1 when the diff leaves it out. A line an expander showed is in its
  // gap, which the chunk with the hunk header under it draws, or the last
  // one for the end of the file. A line of a hunk is in the last chunk
  // starting at or before it on its side: a chunk knows where it starts,
  // not every line.
  const draftChunk = (d) => {
    const left = d.side === 'LEFT';
    for (const [key, gap] of model.gaps) {
      const n = left ? d.line - gap.delta : d.line;
      if (n < gap.first || n > gap.last) continue;
      if (!model.texts.has(n)) return -1;
      return key === 'tail' ? boxes.length - 1 : model.chunks.findIndex((chunk) => !chunk.slice && chunk.from <= Number(key) && Number(key) < chunk.to);
    }
    const inHunk = model.lines.some((l) => {
      const m = l[0] === '@' && HUNK_RANGE.exec(l);
      if (!m) return false;
      const [start, count] = left ? [m[1], m[2]] : [m[3], m[4]];
      return d.line >= Number(start) && d.line < Number(start) + (count === undefined ? 1 : Number(count));
    });
    return inHunk ? model.chunks.findLastIndex((chunk) => (left ? chunk.oldNo : chunk.newNo) <= d.line) : -1;
  };
  // revealThread draws the chunk a thread's line is in, if the diff draws
  // the thread under it, and gives its card.
  body.revealThread = (t) => {
    const box = boxes[draftChunk(t)];
    box?.onNear(true);
    return box?.querySelector(`details.thread[data-thread="${CSS.escape(t.id)}"]`) || null;
  };
  // drawsLine tells whether the diff draws the line of a side a draft or a
  // thread is on, now or as its chunk comes near: what it draws under it
  // leaves the list over the file, or is linked from there.
  body.drawsLine = (d) => draftChunk(d) >= 0;
  // revealDraft draws the chunk a draft's line is in, if the diff draws that
  // line, scrolls to the draft under it and gives its Edit the focus. It
  // tells whether it did.
  body.revealDraft = (d) => {
    const box = boxes[draftChunk(d)];
    box?.onNear(true);
    const draft = box?.querySelector(`[data-draft="${CSS.escape(d.id)}"]`);
    if (!draft) return false;
    scrollToLine(draft.closest('tr'));
    draft.querySelector('[data-act="edit"]').focus({ preventScroll: true });
    return true;
  };
  // redrawNotes draws the chunks on screen again when what goes under the
  // lines changed, the threads or the drafts; the others take it as they
  // come near.
  body.redrawNotes = () => {
    const notes = lineNotes(comments, f);
    const seen = JSON.stringify([...(notes || [])]);
    if (seen === model.notesSeen) return;
    model.notes = notes;
    model.notesSeen = seen;
    keepFocus(body, () => {
      for (const box of boxes) if (box.childElementCount) box.redraw();
    }, body.parentElement);
  };
  // A Shift-click on a line's number picks lines, not text.
  body.onmousedown = (e) => {
    if (e.shiftKey && e.target.closest('td.ln[data-n], td.ln[data-o]')) e.preventDefault();
  };
  body.onclick = (e) => {
    // A cut long line shows in full on click.
    const cut = e.target.closest('.trunc');
    if (cut) cut.replaceWith(model.lines[Number(cut.dataset.i)].slice(1 + MAX_LINE));
    const more = e.target.closest('.expand-btn');
    if (more) expandGap(more);
    const link = e.target.closest('.mv-link');
    if (link) {
      e.preventDefault();
      const at = link.parentElement.dataset.mv;
      moves.jump(model.moved[at[0]].get(Number(at.slice(1))));
    }
    // A line's number comments on it, and Shift-clicked, on the lines from
    // the one commented on to it; a draft drawn under it edits it.
    const number = e.target.closest('td.ln[data-n], td.ln[data-o]');
    if (number) commentLine(comments, f, res, number, e.shiftKey);
    const act = e.target.closest('.comment-draft [data-act]');
    if (act) draftAct(comments.page, act.closest('[data-draft]').dataset.draft, act.dataset.act);
    // A thread under its line takes a reply, in its card, and is resolved
    // or unresolved there.
    const button = e.target.closest('.thread button[data-thread]');
    if (button) threadAct(comments.page, button);
  };
  body.onLines?.();
}

// movedLines maps the lines of a file that moved, by side and number, to the
// move they start or to true.
function movedLines(f) {
  const moved = { '-': new Map(), '+': new Map() };
  for (const m of f.moved || []) {
    for (let k = 0; k < m.lines; k++) moved[m.side].set(m.line + k, k === 0 ? m : true);
  }
  return moved;
}

// movedCount is how many lines of a file moved within the diff, removed here
// or added here: the lines it draws dimmed.
const movedCount = (f) => (f.moved || []).reduce((n, m) => n + m.lines, 0);

// chunkOf is the index of the chunk of a file's model that holds a line of a side.
function chunkOf(model, side, line) {
  return model.chunks.findIndex((c) => {
    if (!c.slice) return line >= c.lo[side] && line <= c.hi[side];
    const start = side === '-' ? c.oldNo : c.newNo;
    return line >= start && line < start + c.slice[side === '-' ? 'dels' : 'adds'].length;
  });
}

// fileModel reads one file's patch: its header notes, its lines, and its
// chunks. A chunk is either a run of about CHUNK lines that ends where a
// context line or hunk header starts, or a slice of a change block too big
// for one chunk, cut by pair so split view keeps old and new lines side by
// side. Each chunk knows the line numbers it starts at and, unless it is a
// slice, the first and last numbers of the lines each side removes or adds
// in it, lo and hi.
function fileModel(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const model = { lines, notes: [], binary: false, chunks: [] };
  let i = 0;
  for (; i < lines.length && !lines[i].startsWith('@@'); i++) {
    const l = lines[i];
    if (l.startsWith('old mode ')) model.notes.push(`mode ${l.slice(9)}`);
    else if (l.startsWith('new mode ') && model.notes.length) model.notes[model.notes.length - 1] += ` → ${l.slice(9)}`;
    else if (l.startsWith('Binary files ') || l.startsWith('GIT binary patch')) model.binary = true;
  }
  let from = i;
  let oldNo = 0;
  let newNo = 0;
  let startOld = 0;
  let startNew = 0;
  let lo = { '-': Infinity, '+': Infinity };
  let hi = { '-': -Infinity, '+': -Infinity };
  // holds notes that the chunk being built removes or adds n lines from first on.
  const holds = (side, first, n) => {
    if (n > 0) [lo[side], hi[side]] = [Math.min(lo[side], first), Math.max(hi[side], first + n - 1)];
  };
  const close = (to) => {
    if (to > from) model.chunks.push({ from, to, oldNo: startOld, newNo: startNew, lo, hi });
    lo = { '-': Infinity, '+': Infinity };
    hi = { '-': -Infinity, '+': -Infinity };
  };
  while (i < lines.length) {
    const c = lines[i][0];
    if (c === '-' || c === '+') {
      // A change block: deletions, then additions, each maybe followed by "\ No newline".
      const dels = [];
      const adds = [];
      let j = i;
      for (; j < lines.length && lines[j][0] === '-'; j++) {
        dels.push(j);
        if (lines[j + 1]?.[0] === '\\') j++;
      }
      for (; j < lines.length && lines[j][0] === '+'; j++) {
        adds.push(j);
        if (lines[j + 1]?.[0] === '\\') j++;
      }
      if (j - i > MAX_BLOCK) {
        close(i);
        for (let p = 0; p < Math.max(dels.length, adds.length); p += MAX_BLOCK) {
          model.chunks.push({
            slice: { dels: dels.slice(p, p + MAX_BLOCK), adds: adds.slice(p, p + MAX_BLOCK) },
            oldNo: oldNo + p,
            newNo: newNo + p,
          });
        }
        [from, startOld, startNew] = [j, oldNo + dels.length, newNo + adds.length];
      } else {
        holds('-', oldNo, dels.length);
        holds('+', newNo, adds.length);
      }
      oldNo += dels.length;
      newNo += adds.length;
      i = j;
      continue;
    }
    if (c !== '\\' && i - from >= CHUNK) {
      close(i);
      [from, startOld, startNew] = [i, oldNo, newNo];
    }
    if (c === '@') {
      const m = HUNK.exec(lines[i]);
      if (m) [oldNo, newNo] = [Number(m[1]), Number(m[2])];
      if (i === from) [startOld, startNew] = [oldNo, newNo];
    } else if (c === ' ') {
      oldNo++;
      newNo++;
    }
    i++;
  }
  close(i);
  return model;
}

// chunkRows is how many table rows a chunk takes, for its placeholder.
function chunkRows(model, chunk) {
  if (!chunk.slice) return chunk.to - chunk.from;
  const { dels, adds } = chunk.slice;
  return model.split ? Math.max(dels.length, adds.length) : dels.length + adds.length;
}

// chunkTable draws the lines of one chunk as a table, the drafts on a line
// under it.
function chunkTable(model, chunk) {
  const rows = [];
  let run = [];
  const note = notesUnder(model);
  const flush = () => {
    for (const b of blocks(run)) rows.push(model.split ? splitRows(b, note) : unifiedRows(b, note));
    run = [];
  };
  const nonlAfter = (i) => model.lines[i + 1]?.[0] === '\\';
  // mv is how a moved line is drawn: dimmed, and the first of a move with the link to its other end.
  const mv = (side, no) => {
    const m = model.moved[side].get(no);
    return m && { label: m !== true && model.moveLabel(m) };
  };
  // tk is the syntax tokens of a line of a side, which goes on from the
  // state the side's line before left, from the start of the chunk or hunk.
  // A line cut on screen is lexed whole, so that a string it closes past the
  // cut stays closed; past LEX_LINE its state is not known, and dropped.
  const states = { '-': null, '+': null };
  const tk = (side, s) => {
    if (!model.lang) return undefined;
    const [tokens, next] = syntax.lex(model.lang, s.length > LEX_LINE ? s.slice(0, LEX_LINE) : s, states[side]);
    states[side] = s.length > LEX_LINE ? null : next;
    return tokens;
  };
  if (chunk.slice) {
    run = [
      ...chunk.slice.dels.map((i, k) => {
        const s = model.lines[i].slice(1);
        return { t: '-', s, o: chunk.oldNo + k, i, nonl: nonlAfter(i), mv: mv('-', chunk.oldNo + k), tk: tk('-', s) };
      }),
      ...chunk.slice.adds.map((i, k) => {
        const s = model.lines[i].slice(1);
        return { t: '+', s, n: chunk.newNo + k, i, nonl: nonlAfter(i), mv: mv('+', chunk.newNo + k), tk: tk('+', s) };
      }),
    ];
  } else {
    let oldNo = chunk.oldNo;
    let newNo = chunk.newNo;
    for (let i = chunk.from; i < chunk.to; i++) {
      const line = model.lines[i];
      switch (line[0]) {
        case '@': {
          flush();
          const gap = model.gaps.get(String(i));
          if (gap) rows.push(gapHTML(model, String(i), gap, line));
          else if (!model.whole) rows.push(hunkRow(model, line));
          const m = HUNK.exec(line);
          if (m) [oldNo, newNo] = [Number(m[1]), Number(m[2])];
          states['-'] = states['+'] = null;
          break;
        }
        case '+': {
          const s = line.slice(1);
          run.push({ t: '+', s, n: newNo, i, mv: mv('+', newNo), tk: tk('+', s) });
          newNo++;
          break;
        }
        case '-': {
          const s = line.slice(1);
          run.push({ t: '-', s, o: oldNo, i, mv: mv('-', oldNo), tk: tk('-', s) });
          oldNo++;
          break;
        }
        case ' ': {
          // A context line is on both sides, each coloured in its own run of lines.
          const s = line.slice(1);
          run.push({ t: ' ', s, o: oldNo++, n: newNo++, i, tko: tk('-', s), tk: tk('+', s) });
          break;
        }
        case '\\':
          if (run.length) run[run.length - 1].nonl = true;
          break;
        default:
      }
    }
  }
  flush();
  // The lines after the last hunk come after the last chunk's rows.
  if (model.gaps.has('tail') && chunk === model.chunks[model.chunks.length - 1]) rows.push(gapHTML(model, 'tail', model.gaps.get('tail')));
  const cols = model.split ? '<col class="c-ln"><col><col class="c-ln"><col>' : '<col class="c-ln"><col class="c-ln"><col>';
  const layout = model.split ? 'split' : model.whole ? `unified whole-side ${model.whole}` : 'unified';
  return `<table class="diff ${layout}"><colgroup>${cols}</colgroup><tbody>${rows.join('')}</tbody></table>`;
}

// lineSource is how the lines of a file are fetched for its expanders: from
// the new side, since the lines a gap leaves out are the same on both sides.
function lineSource(page, d) {
  return (f, start, count) => api(`${prPath(page.pr)}/lines?${new URLSearchParams({ rev: d.to, path: f.new, start, count })}`);
}

// gapsOf finds the lines a patch leaves out: between its hunks, before the
// first and after the last. A gap is keyed by the index of the hunk header
// below it, and the end of the file by 'tail'. lo and hi are the new-side
// numbers of the lines the gap still hides, first and last those it hid at
// first, and delta is the old number less the new one. The end of the file
// is a gap only when the patch keeps all its context after the last change,
// since a patch cut short by the end of the file keeps less.
function gapsOf(lines) {
  const gaps = new Map();
  let [nextOld, nextNew, seen] = [1, 1, false];
  lines.forEach((l, i) => {
    const m = HUNK_RANGE.exec(l);
    if (!m) return;
    const [oldCount, newCount] = [m[2] === undefined ? 1 : Number(m[2]), m[4] === undefined ? 1 : Number(m[4])];
    // A side with no lines in the hunk names the line before it.
    const oldFirst = oldCount ? Number(m[1]) : Number(m[1]) + 1;
    const newFirst = newCount ? Number(m[3]) : Number(m[3]) + 1;
    if (newFirst > nextNew) {
      const hi = newFirst - 1;
      gaps.set(String(i), { lo: nextNew, hi, first: nextNew, last: hi, delta: nextOld - nextNew, above: seen, below: true });
    }
    [nextOld, nextNew, seen] = [oldFirst + oldCount, newFirst + newCount, true];
  });
  let trailing = 0;
  for (let i = lines.length - 1; i >= 0 && (lines[i][0] === ' ' || lines[i][0] === '\\'); i--) {
    if (lines[i][0] === ' ') trailing++;
  }
  if (seen && trailing >= DIFF_CONTEXT) {
    gaps.set('tail', { lo: nextNew, hi: Infinity, first: nextNew, last: Infinity, delta: nextOld - nextNew, above: true, below: false });
  }
  return gaps;
}

// gapHTML draws a gap: the lines shown above its expander, the expander while
// it still hides lines, and the lines shown below it. The expander of the
// gap above a hunk is its header too, hunk the header's line, while it
// touches the hunk; once lines are shown up from the hunk, or the gap is all
// shown, the header is a row of its own, under them, since its ranges name
// the hunk's lines, not those.
function gapHTML(model, key, gap, hunk) {
  const rest = gap.hi - gap.lo + 1;
  const above = gap.above && gap.lo > gap.first ? revealedRows(model, gap.first, gap.lo - 1, gap.delta) : '';
  const below = gap.below && gap.hi < gap.last ? revealedRows(model, gap.hi + 1, gap.last, gap.delta) : '';
  const header = hunk ? hunkRow(model, hunk) : '';
  if (rest <= 0) return above + below + header;
  if (below) return above + expanderRow(model, key, gap, rest) + below + header;
  return above + expanderRow(model, key, gap, rest, hunk);
}

// hunkHTML is the text of a hunk header: its ranges faint, since the numbers
// in the gutter say the same, and the function git names after them as it is.
function hunkHTML(line) {
  const m = /^(@@ [^@]* @@)(.*)$/.exec(line);
  return m ? `<span class="hunk-range">${esc(m[1])}</span>${esc(m[2])}` : esc(line);
}

// hunkRow is the header of a hunk with no lines hidden above it.
function hunkRow(model, line) {
  return `<tr class="hunk"><td class="ln" colspan="${model.split ? 1 : 2}"></td><td class="code" colspan="${model.split ? 3 : 1}">${hunkHTML(line)}</td></tr>`;
}

// revealedRows draws the shown lines of a gap, numbered from..to on the new side, as context rows.
function revealedRows(model, from, to, delta) {
  const ctx = [];
  let state = null;
  for (let n = from; n <= to; n++) {
    const shown = model.texts.get(n);
    if (!shown) continue;
    const { s, i } = shown;
    let tokens;
    if (model.lang) {
      const [t, next] = syntax.lex(model.lang, s.length > LEX_LINE ? s.slice(0, LEX_LINE) : s, state);
      tokens = t;
      state = s.length > LEX_LINE ? null : next;
    }
    ctx.push({ o: n + delta, n, s, i, tk: tokens, tko: tokens });
  }
  return model.split ? splitRows({ ctx }, notesUnder(model)) : unifiedRows({ ctx }, notesUnder(model));
}

// expanderRow is the row that shows more of a gap, as GitHub's: in the
// gutter, arrows that show a step of it from the hunk above or below it, or
// the rest at once, each named in its title; then the header of the hunk
// under it, "Rest of the file" at its end, or nothing when shown lines part
// it from its hunk, and how many lines it hides, when that is known. One
// row, so that a gap costs one band, not two. The count comes first in the
// page, for the style to float it right of the text's first line, so that a
// long header wraps under it at the cell's whole width; screen readers skip
// it and read it, hidden, after the text, so that they name the hunk first.
function expanderRow(model, key, gap, rest, hunk) {
  const lines = (n) => `${num(n)} more ${n === 1 ? 'line' : 'lines'}`;
  const button = (act, glyph, label) => `<button type="button" class="expand-btn" data-act="${act}" title="${label}" aria-label="${label}">${glyph}</button>`;
  const step = Math.min(EXPAND_STEP, rest);
  let buttons;
  if (gap.above && gap.below && rest <= EXPAND_STEP) {
    buttons = button('all', '↕', `Show ${lines(rest)}`);
  } else {
    buttons = (gap.above ? button('down', '↓', `Show ${lines(step)}, down from the hunk above`) : '')
      + (gap.below ? button('up', '↑', `Show ${lines(step)}, up from the hunk below`) : '')
      + (rest > EXPAND_STEP ? button('all', '↕', rest === Infinity ? 'Show the rest of the file' : `Show all ${num(rest)} lines`) : '');
  }
  const text = hunk ? hunkHTML(hunk) : key === 'tail' ? 'Rest of the file' : '';
  const count = rest === Infinity ? '' : `${num(rest)} hidden ${rest === 1 ? 'line' : 'lines'}`;
  const shown = count && `<span class="gap-n" aria-hidden="true">${count}</span>`;
  const read = count && `<span class="gap-sr">${text ? `, ${count}` : count}</span>`;
  return `<tr class="${hunk ? 'hunk expander' : 'expander'}" data-gap="${key}"><td class="ln expand-gutter" colspan="${model.split ? 1 : 2}">${buttons}</td>`
    + `<td class="code" colspan="${model.split ? 3 : 1}"><div class="gap-text">${shown}${text}${read}</div></td></tr>`;
}

// lineHTML escapes a line, coloured by its syntax tokens and with the changed
// words of marks, cutting it when it is too long to draw.
function lineHTML(s, i, tokens = [], marks = []) {
  if (s.length <= MAX_LINE) return syntax.paint(s, tokens, marks);
  return `${syntax.paint(s.slice(0, MAX_LINE), tokens, marks)}<button type="button" class="trunc" data-i="${i}" title="Show the whole line">… ${num(s.length - MAX_LINE)} more characters</button>`;
}

const nonl = (l) => (l.nonl ? '<span class="nonl" title="No newline at end of file">⊘</span>' : '');

// codeCell is the code of a removed or added line. A moved line is dimmed, and
// the first line of a move links to its other end; the style draws the link's
// text, so that a copy of the code leaves it out.
function codeCell(l, html) {
  const start = l.mv?.label;
  const at = start ? ` data-mv="${l.t}${l.t === '-' ? l.o : l.n}"` : '';
  const link = start ? `<a class="mv-link" href="#" data-label="${esc(start)}" aria-label="${esc(start)}" title="Go to the other end of the move"></a>` : '';
  return `<td class="code ${l.t === '-' ? 'del' : 'add'}${l.mv ? ' moved' : ''}" data-s="${l.t}"${at}>${link}${html}${nonl(l)}</td>`;
}

// unifiedRows and splitRows draw a block of lines, and note the rows under
// a line, keyed by its side and number (R12, L12), when the file has any.
// A line's number says which line a comment on it is about: a removed line
// is one of the left side (data-o), an added or unchanged one of the right
// (data-n), from either of its numbers.
function unifiedRows(b, note) {
  if (b.ctx) {
    return b.ctx.map((l) => `<tr><td class="ln" data-n="${l.n}">${l.o}</td><td class="ln" data-n="${l.n}">${l.n}</td><td class="code">${lineHTML(l.s, l.i, l.tk)}${nonl(l)}</td></tr>`
      + (note ? note(`L${l.o}`) + note(`R${l.n}`) : '')).join('');
  }
  const [dels, adds] = highlight(b);
  return b.dels.map((l, i) => `<tr><td class="ln del" data-o="${l.o}">${l.o}</td><td class="ln del"></td>${codeCell(l, dels[i])}</tr>${note ? note(`L${l.o}`) : ''}`).join('')
    + b.adds.map((l, i) => `<tr><td class="ln add"></td><td class="ln add" data-n="${l.n}">${l.n}</td>${codeCell(l, adds[i])}</tr>${note ? note(`R${l.n}`) : ''}`).join('');
}

function splitRows(b, note) {
  if (b.ctx) {
    return b.ctx.map((l) => `<tr><td class="ln" data-n="${l.n}">${l.o}</td><td class="code">${lineHTML(l.s, l.i, l.tko)}${nonl(l)}</td>`
      + `<td class="ln" data-n="${l.n}">${l.n}</td><td class="code">${lineHTML(l.s, l.i, l.tk)}${nonl(l)}</td></tr>${note ? note(`L${l.o}`) + note(`R${l.n}`) : ''}`).join('');
  }
  const EMPTY = '<td class="ln empty"></td><td class="code empty"></td>';
  const [dels, adds] = highlight(b);
  let html = '';
  for (let i = 0; i < Math.max(b.dels.length, b.adds.length); i++) {
    const d = b.dels[i];
    const a = b.adds[i];
    html += '<tr>'
      + (d ? `<td class="ln del" data-o="${d.o}">${d.o}</td>${codeCell(d, dels[i])}` : EMPTY)
      + (a ? `<td class="ln add" data-n="${a.n}">${a.n}</td>${codeCell(a, adds[i])}` : EMPTY)
      + '</tr>'
      + (note ? (d ? note(`L${d.o}`) : '') + (a ? note(`R${a.n}`) : '') : '');
  }
  return html;
}

// notesUnder draws what goes under a line of the file of model, its review
// threads and your drafts, the rows under it; null when nothing is on its
// lines here. In split view a note sits under its side.
function notesUnder(model) {
  return model.notes && ((key) => {
    const notes = model.notes.get(key);
    if (!notes) return '';
    const cell = `<td colspan="${model.split ? 2 : 3}" class="note-cell">${notes.map((n) => noteHTML(model.page, n)).join('')}</td>`;
    const empty = '<td colspan="2" class="note-cell empty"></td>';
    return `<tr class="note-row">${!model.split ? cell : key[0] === 'L' ? cell + empty : empty + cell}</tr>`;
  });
}

// blocks groups hunk lines into context runs and change runs (deletions, then additions).
function blocks(lines) {
  const out = [];
  let cur = null;
  for (const l of lines) {
    if (l.t === ' ') {
      if (!cur?.ctx) out.push((cur = { ctx: [] }));
      cur.ctx.push(l);
      continue;
    }
    if (!cur || cur.ctx || (l.t === '-' && cur.adds.length)) out.push((cur = { dels: [], adds: [] }));
    (l.t === '-' ? cur.dels : cur.adds).push(l);
  }
  return out;
}

// highlight draws the deleted and added lines of a block, marking the words
// that changed between paired ones. A moved line pairs with its other end,
// elsewhere: the lines that did not move pair in order.
function highlight(b) {
  const delMarks = [];
  const addMarks = [];
  const stay = (ls) => ls.flatMap((l, i) => (l.mv ? [] : [i]));
  const [d, a] = [stay(b.dels), stay(b.adds)];
  for (let k = 0; k < Math.min(d.length, a.length); k++) {
    const w = wordDiff(b.dels[d[k]].s, b.adds[a[k]].s);
    if (w) [delMarks[d[k]], addMarks[a[k]]] = w;
  }
  return [b.dels.map((l, i) => lineHTML(l.s, l.i, l.tk, delMarks[i])), b.adds.map((l, i) => lineHTML(l.s, l.i, l.tk, addMarks[i]))];
}

const TOKEN = /\w+|\s+|[^\w\s]/g;

// wordDiff finds the words that changed between two lines: the runs of
// characters of each, as [start, end], that the other lacks. A run keeps
// no spaces at its ends, and one of spaces alone goes: a block realigned,
// as gofmt does, would light only its gaps.
function wordDiff(a, b) {
  if (a.length > MAX_LINE || b.length > MAX_LINE) return null;
  const ta = a.match(TOKEN) || [];
  const tb = b.match(TOKEN) || [];
  const n = ta.length;
  const m = tb.length;
  if (!n || !m || n * m > 40000) return null;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = ta[i] === tb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  if (dp[0][0] * 3 < Math.max(n, m)) return null; // lines too different for word highlights to help
  const ma = [];
  const mb = [];
  // mark adds a changed word at p to the run it follows, or starts a run.
  const mark = (marks, p, word) => {
    const last = marks[marks.length - 1];
    if (last?.[1] === p) last[1] += word.length;
    else marks.push([p, p + word.length]);
  };
  let i = 0;
  let j = 0;
  let pa = 0;
  let pb = 0;
  while (i < n && j < m) {
    if (ta[i] === tb[j]) {
      pa += ta[i++].length;
      pb += tb[j++].length;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      mark(ma, pa, ta[i]);
      pa += ta[i++].length;
    } else {
      mark(mb, pb, tb[j]);
      pb += tb[j++].length;
    }
  }
  for (; i < n; pa += ta[i++].length) mark(ma, pa, ta[i]);
  for (; j < m; pb += tb[j++].length) mark(mb, pb, tb[j]);
  const trim = (s, marks) => marks.flatMap(([from, to]) => {
    while (from < to && /\s/.test(s[from])) from++;
    while (to > from && /\s/.test(s[to - 1])) to--;
    return from < to ? [[from, to]] : [];
  });
  return [trim(a, ma), trim(b, mb)];
}

// ---------- range-diff ----------

const RD_HEAD = /^\s*(-|\d+):\s+(-+|[0-9a-f]+)\s+([=!<>])\s+(-|\d+):\s+(-+|[0-9a-f]+)\s+(.*)$/;
// A commit only the right side has is new, as the tab and the revisions
// call it, and in no colour: green is a diff's added lines.
const RD_STATUS = { '=': 'unchanged', '!': 'changed', '>': 'new', '<': 'dropped' };
// RD_HOW says how to read a range-diff, on its count line.
const RD_HOW = 'The commits of the two revisions paired (git range-diff). For a changed commit the first column says how its patch changed, the second is the patch itself.';

function rangeDiffView(pr, text, from, to) {
  const counts = rangeDiffCounts(text);
  return el('div', {}, counts && el('p', { class: 'note', title: RD_HOW }, counts), rangeDiffEntries(pr, text, from, to));
}

// rangeDiffCounts is the line over a range-diff, what it holds rather than
// how to read it: "13 unchanged · 6 new", the statuses with no commit left
// out, each dot kept after its word.
function rangeDiffCounts(text) {
  const n = {};
  for (const line of text.split('\n')) {
    const m = RD_HEAD.exec(line);
    if (m) n[RD_STATUS[m[3]]] = (n[RD_STATUS[m[3]]] || 0) + 1;
  }
  return Object.values(RD_STATUS).filter((s) => n[s]).map((s) => `${num(n[s])} ${s}`).join('\u00a0· ');
}

// rangeDiffEntries shows the commits a range-diff paired, each linked to its
// diff in its revision of pr; from is null when every commit is new.
function rangeDiffEntries(pr, text, from, to) {
  // side links "3: abc1234" to that commit's diff within its revision: the
  // label has the usual seven characters of the sha, the lookup the longer
  // ones range-diff prints. A side the pair lacks is null.
  const side = (rev, n, sha) => {
    if (n === '-') return null;
    const c = (rev?.commits || []).find((x) => x.sha.startsWith(sha));
    const label = el('code', {}, el('span', { class: 'rd-n' }, `${n}:`), ` ${sha.slice(0, 7)}`);
    return c ? el('a', { href: prHash(pr, { commit: c.sha, rev: rev.n }), title: `Commit diff in r${rev.n}` }, label) : label;
  };
  const entries = [];
  for (const line of text.split('\n')) {
    const m = RD_HEAD.exec(line);
    if (m) {
      // The same commit on both sides is written once, on the new one.
      entries.push({
        left: m[2] === m[5] ? null : side(from, m[1], m[2]),
        status: RD_STATUS[m[3]],
        right: side(to, m[4], m[5]),
        subject: m[6],
        body: [],
      });
    } else if (entries.length && line.startsWith('    ')) {
      entries[entries.length - 1].body.push(line.slice(4));
    }
  }
  if (!entries.length) return el('div', { class: 'empty' }, 'No commits to compare.');
  return entries.map(rangeDiffEntry);
}

// rangeDiffEntry is a commit of a range-diff: its status, its two sides in
// slots of a fixed width, so the subjects start in line whether a side is
// missing or not (on a phone the subject goes on a line of its own), and for a changed one the diff of its patch. That one
// folds as a file does, on its header, its button or za; its header stays
// under the bars while its patch scrolls by. Every header has the button's
// slot, so the statuses start in line too. An entry with no patch, new,
// dropped or unchanged, is a line rather than a card (rd-line): a frame
// groups a header with its patch, and around one line it only repeats.
function rangeDiffEntry(e) {
  const slot = (x) => x || el('span');
  // An unchanged commit with two sides is the same patch as a new commit,
  // rebased or committed again: its arrow is the ↻ of a force push, so it
  // does not read as the same commit without comparing the hashes.
  const arrow = e.left && e.right && (e.status === 'unchanged'
    ? el('span', { class: 'rd-arrow', title: 'The same patch in a new commit: rebased' }, '↻')
    : el('span', { class: 'rd-arrow' }, '→'));
  const fold = e.body.length > 0 && el('button', { class: 'fold', type: 'button', title: 'Open or close the patch (za)', 'aria-label': 'Open or close the patch', 'aria-expanded': 'true' },
    el('span', { class: 'chevron' }));
  const entry = el('div', { class: `rd-entry rd-${e.status}-entry${fold ? '' : ' rd-line'}`, tabindex: '-1' },
    el('div', {
      class: 'rd-head',
      onclick: (ev) => {
        if (fold && !ev.target.closest('a')) entry.setOpen(!entry.isOpen());
      },
    }, fold || el('span', { class: 'fold', 'aria-hidden': 'true' }),
    el('span', { class: `tag rd-${e.status}` }, e.status),
    el('span', { class: 'rd-sides' }, slot(e.left), slot(arrow), slot(e.right)),
    el('span', { class: 'rd-subject' }, e.subject)),
    fold && el('pre', { class: 'rd-body', html: e.body.map(rdLine).join('') }));
  if (fold) {
    entry.isOpen = () => !entry.classList.contains('collapsed');
    entry.setOpen = (open) => {
      entry.classList.toggle('collapsed', !open);
      fold.setAttribute('aria-expanded', String(open));
    };
  }
  return entry;
}

// RD_FILE is a file's header in a commit's patch, as range-diff writes it:
// "## path ##" after the outer mark and a space.
const RD_FILE = /^. ## .+ ##$/;

// rdLine draws a line of a range-diff's body, which is a diff of two
// patches: its first mark says how the line changed between them, and
// takes the background; the mark after it, the patch's own, takes the text
// colour. A hunk of the outer diff is a band, where ]c stops; a file of the
// patch is a band too, and a hunk of the patch is muted.
function rdLine(line) {
  const outer = { '+': 'add', '-': 'del' }[line[0]];
  const inner = line.startsWith('@@') ? 'hunk' : RD_FILE.test(line) ? 'rd-file' : line.startsWith('@@', 1) ? 'ihunk'
    : { '+': 'i-add', '-': 'i-del' }[line[1]];
  const cls = [outer, inner].filter(Boolean).join(' ');
  return `<span${cls ? ` class="${cls}"` : ''}>${esc(line) || ' '}</span>`;
}

// ---------- keyboard ----------
//
// The keys work as vim's normal mode whenever the focus is not in a text box
// or a list box; Escape leaves one. A page has two panes, the left column
// and the main one, and h and l go from one to the other. In a list the
// cursor is the focus: the rows of the repository page, the links of a left
// column, its file tree. A diff and the Commits tab go by the scroll position, as j
// and k always did, since their files are built only near the screen: the
// current one is the file or commit the keys put the focus on while it is on
// screen, else the one under the bars. KEYS lists every command; the help
// is drawn from it.

// KEYS are the commands: their keys, where they work, what they do, and
// what runs them, given the count typed before and whether there was one.
const KEYS = [
  ['j', 'all', 'Next item: pull request, file, commit, link of the left column', (n) => step(n)],
  ['k', 'all', 'Previous item', (n) => step(-n)],
  ['gg', 'all', 'First item, or item n; the top of a pull request', (n, counted) => goTo(counted ? n : 1, !counted)],
  ['G', 'all', 'Last item, or item n', (n, counted) => goTo(counted ? n : Infinity)],
  ['C-d', 'all', 'Half a screen down', () => half(1)],
  ['C-u', 'all', 'Half a screen up', () => half(-1)],
  ['h', 'all', 'To the left column: the views, the files, the revisions, the stack, the review comments', toSide],
  ['l', 'all', 'Back to the main pane', toMain],
  ['za', 'all', 'Open or close the file, the patch of a commit in Commits, the commits of a revision, a section of the list, the left column of the list', () => fold('a')],
  ['zo', 'all', 'Open it', () => fold('o')],
  ['zc', 'all', 'Close it', () => fold('c')],
  ['zR', 'all', 'Open every file, every section, or the commits of every revision', () => foldAll(true)],
  ['zM', 'all', 'Close them all', () => foldAll(false)],
  ['gt', 'all', 'Next tab: Changes and Commits; in the left column Files, Revisions and Comments; on the list the next repository; n gt the nth',
    (n, counted) => tab(counted ? n : 0, 1)],
  ['gT', 'all', 'Previous tab', (n) => tab(0, -n)],
  ['/', 'all', 'Search: filter the list, find a file of the diff by its path, or filter the file tree', search],
  [':', 'all', 'Command line', () => ask(':', { done: command, placeholder: 'w, q, e owner/repo#123, set; h lists them' })],
  ['C-o', 'all', 'Back', () => history.back()],
  ['C-i', 'all', 'Forward', () => history.forward()],
  ['?', 'all', 'These keys', help],
  [']]', 'list', 'Next page', () => pageTo('next')],
  ['[[', 'list', 'Previous page', () => pageTo('prev')],
  [']c', 'pr', 'Next hunk', (n) => hunk(n)],
  ['[c', 'pr', 'Previous hunk', (n) => hunk(-n)],
  ['v', 'pr', 'Viewed: tick the file, or clear it', viewed],
  [']r J', 'pr', 'Next push: what it changed; in a commit, the next commit', (n) => push(n)],
  ['[r K', 'pr', 'Previous push, or commit', (n) => push(-n)],
  ['n', 'pr', 'Next match of the search', (n) => again(n)],
  ['N', 'pr', 'Previous match', (n) => again(-n)],
  ['gs', 'pr', 'This pull request or the whole stack', stackView],
  ['-', 'pr', 'Up: from a commit to its revisions, from a pull request to the list', up],
  ['c', 'pr', 'Compare: pick the two revisions, or a preset', compare],
];
// COMPARE_KEYS are the keys of the Compare menu, which reads its own: the
// help lists them.
const COMPARE_KEYS = [
  ['j k', 'Next or previous revision'],
  ['f', 'Make it the left side (From)'],
  ['t', 'Make it the right side (To)'],
  ['Space', 'Tick the radio with the focus'],
  ['Enter', 'Compare'],
  ['Esc', 'Close'],
  ['c', 'Close, as Esc does'],
];
const COMMANDS = [
  [':w', 'Mark the revision on the right reviewed, or the stack shown; on the list, save the view: :w name, :w! name to replace'],
  [':wq', 'Mark it reviewed and go up; also :x'],
  [':q', 'Go up, as -'],
  [':e owner/repo#123', 'Open a pull request or a repository; :e alone syncs this one, :e! rebuilds every revision'],
  [':12', 'Item 12'],
  [':set', 'split, nosplit, ws, nows (hide whitespace), threads=all|open|none, nobots, nogroupowners, nogroupgen (leave the files in place), engine=delta, algo=histogram, theme=dark, difftheme=dracula, style=carta; alone, list them'],
  [':colo dracula', 'The diff theme'],
  [':h', 'These keys'],
];
const NATIVE = [
  ['Enter', 'Open what has the focus; on a file, open or close it'],
  ['Tab', 'Every other control, Shift-Tab back; Space and Enter use it'],
  ['Esc', 'Leave a text box or a list box, close a picker, drop a count'],
  ['C-Enter', 'In the box of a review comment, save the draft (Cmd-Enter on a Mac)'],
];

const CTRL_KEYS = new Set(['C-d', 'C-u', 'C-o', 'C-i']);
const PREFIXES = new Set(['g', 'z', '[', ']']);
let count = ''; // the count typed so far
let prefix = ''; // the first key of a two-key command
let lastRow = null; // the address of the row of the list the focus was on last
let lastRowIndex = 0; // and its place among the rows, where the focus goes when the row left
let lastRowOpens = ''; // and the section opening it moves it to, if any
let lastSearch = '';

// showcmd shows the keys typed half way, as vim's showcmd.
const showcmd = el('kbd', { class: 'showcmd', hidden: true });
const showKeys = () => {
  showcmd.textContent = count + prefix;
  showcmd.hidden = !showcmd.textContent;
};
const resetKeys = () => {
  count = '';
  prefix = '';
  showKeys();
};

// isTextBox tells whether keys typed in t go into it rather than run commands.
const isTextBox = (t) => t instanceof Element && (t.isContentEditable
  || t.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"])'));

function onKey(e) {
  if (!asking && !cmdline.classList.contains('idle')) say('');
  if (e.defaultPrevented || e.isComposing) return;
  if (escaped(e)) {
    escape(e);
    return;
  }
  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && e.target.matches?.('section.file, .rd-entry')) {
    e.preventDefault();
    enter(e.target);
    return;
  }
  // Keys typed in a dialog stay there, as do keys while the review dialog
  // holds the page, its text box left.
  if (e.key.length !== 1 || isTextBox(e.target) || e.target.closest?.('details.picker[open], dialog') || reviewBox?.open) return;
  // AltGr types [ and ] on many layouts; Windows tells it as Ctrl and Alt.
  const altGr = e.getModifierState('AltGraph') || (e.ctrlKey && e.altKey);
  if (e.metaKey || (e.altKey && !altGr && /^[a-z0-9]$/i.test(e.key))) return;
  const key = e.ctrlKey && !altGr ? `C-${e.key}` : e.key;
  if (key.startsWith('C-') && !CTRL_KEYS.has(key)) return;
  if (!prefix && /^[0-9]$/.test(key) && (count || key !== '0')) {
    count = (count + key).slice(0, 4);
  } else if (!prefix && PREFIXES.has(key)) {
    prefix = key;
  } else {
    const seq = prefix + key;
    const n = Number(count) || 1;
    const counted = count !== '';
    const bound = KEYS.find(([keys]) => keys.split(' ').includes(seq));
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

// escape drops the keys typed half way and the open pickers, and leaves a
// text box, keeping its text (a search box would clear itself), or any
// control of the composer, which stays open: the keys go back to the page.
function escape(e) {
  resetKeys();
  for (const picker of document.querySelectorAll('details.picker[open]')) picker.open = false;
  if ((isTextBox(e.target) || composer?.contains(e.target)) && e.target === document.activeElement) {
    e.preventDefault();
    e.target.blur();
  }
}

// enter opens or closes the file with the focus, or opens the commit of the
// Commits tab with the focus, on its new side when it has one.
function enter(item) {
  if (item.matches('.rd-entry')) [...item.querySelectorAll('.rd-head a')].at(-1)?.click();
  else setFileOpen(item, !item.isOpen());
}

// keepFocus draws box again, then gives the focus back to the control with
// the same data-key, when the keyboard had put it there, or to fallback when
// that control is gone. A control a click focused is let go, as before, so j
// and k still jump files after a click.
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

const onPR = () => document.body.dataset.page === 'pr';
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
  const items = [...side.querySelectorAll('.tree li a, .tree li > details:not([open]) > summary, a.rev-main, .commits a, .commits-more, .saved-list a, .tf-item')].filter(shown);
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
const mainItems = () => (current?.content ? [...current.content.querySelectorAll('section.file, .rd-entry')] : []);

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
  // The Comments tab with no thread listed has its search box.
  return lit && shown(lit) ? lit : sideItems(side)[0] || (side.matches('.pr-side') && !current.threadPanel.hidden && current.threadPanel.querySelector('.tf-search'));
}

// toSide puts the focus in the left column, on what the page shows, and
// opens the column of a pull request where it is folded above the diff.
function toSide() {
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
  file.querySelector('label.viewed input').click();
  if (!fromList) file.focus({ preventScroll: true });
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
    const commits = rev?.commits || [];
    const i = commits.findIndex((c) => c.sha === sel.commit);
    const j = Math.max(0, Math.min(i + n, commits.length - 1));
    if (i < 0 || j === i) say(n > 0 ? 'This is the last commit' : 'This is the first commit');
    else location.hash = prHash(pr, { commit: commits[j].sha, rev: rev.n });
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
  location.hash = prHash(pr, { from: j > 0 ? revs[j - 1].n : 'base', to: revs[j].n, tab: sel.tab === 'commits' && j > 0 ? 'commits' : null });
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
  const back = (current.sel?.commit && current.bar.querySelector('[data-key="revisions"]')) || crumb.querySelector('a');
  if (back) location.hash = back.getAttribute('href');
}

// search filters the list, in its box, or the file tree, in its box, with
// the cursor in the tree. On a pull request it finds a file by its path, or
// a commit of the Commits tab by its subject, as the pattern is typed: in
// lower case it matches either case. Escape goes back.
function search() {
  const box = !onPR() ? app.querySelector('.list-search') : keyFocus()?.closest('.tree')?.querySelector('.tree-filter');
  if (box || !onPR()) {
    box?.focus();
    box?.select();
    return;
  }
  const items = mainItems();
  if (!items.length) return;
  const start = Math.max(currentItem(items)[0], 0);
  const from = window.scrollY;
  let found = null;
  ask('/', {
    input: (q) => {
      found = q ? find(items, q, start, 1, false) : null;
      if (found) scrollToFile(items[found.i]);
      else window.scrollTo({ top: from });
      cmdline.classList.toggle('error', Boolean(q) && !found);
    },
    done: (q) => {
      if (!q) {
        again(1);
        return;
      }
      lastSearch = q;
      if (!found) {
        window.scrollTo({ top: from });
        say(`Pattern not found: ${q}`, true);
        return;
      }
      jumpTo(items[found.i]);
      if (found.wrapped) say('search hit BOTTOM, continuing at TOP');
    },
    cancel: () => window.scrollTo({ top: from }),
  });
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
  if (!lastSearch) {
    say('No previous search', true);
    return;
  }
  const items = mainItems();
  if (!items.length) return;
  const [cur] = currentItem(items);
  let i = cur < 0 && n > 0 ? -1 : Math.max(cur, 0);
  let wrapped = false;
  for (let k = 0; k < Math.abs(n); k++) {
    const found = find(items, lastSearch, i, Math.sign(n), true);
    if (!found) {
      say(`Pattern not found: ${lastSearch}`, true);
      return;
    }
    i = found.i;
    wrapped ||= found.wrapped;
  }
  jumpTo(items[i]);
  if (wrapped) say(n > 0 ? 'search hit BOTTOM, continuing at TOP' : 'search hit TOP, continuing at BOTTOM');
  else say(`/${lastSearch}`);
}

// command runs what the command line got: :w marks reviewed, or saves the
// filters of the list; :q goes up and :wq does both; :e opens a pull request
// or a repository, or syncs the one shown; :12 goes to item 12; :set changes
// the options and :colo the diff theme; :h shows the keys.
async function command(text) {
  const t = text.trim();
  if (!t) return;
  if (/^\d+$/.test(t)) {
    goTo(Number(t));
    return;
  }
  const [, name, bang, arg] = /^(\w+)(!?)\s*(.*)$/.exec(t) || [];
  const page = current?.sel ? current : null;
  switch (name) {
    case 'w':
      if (page) write(page);
      else if (view?.write) say(...(await view.write(arg, Boolean(bang))));
      return;
    case 'wq':
    case 'x':
      if (page && (await write(page)) && current === page) up();
      return;
    case 'q':
      up();
      return;
    case 'e':
      if (arg) {
        const hash = targetHash(arg);
        if (hash) location.hash = hash;
        else say(`Not a pull request or a repository: ${arg}`, true);
      } else if (page) {
        syncNow(page, Boolean(bang));
      } else {
        route();
      }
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
      help();
      return;
    default:
      say(`Not a command: ${t}`, true);
  }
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
  if (sel.commit || sel.empty) {
    say('Compare revisions to mark one reviewed', true);
    return false;
  }
  const to = revByN(pr, sel.to);
  if (pr.reviewed !== to.sha) await markReviewed(page, to.sha);
  const ok = page.pr.reviewed === to.sha;
  say(ok ? `r${to.n} marked reviewed` : `Could not mark r${to.n} reviewed`, !ok);
  return ok;
}

// OPTIONS are what :set changes: on and off ones, and ones that take a value
// from a list. iwhite is vim's own name for hiding whitespace.
const OPTIONS = {
  split: { get: () => prefs.split, set: (on) => setSplit(current, on) },
  ws: { get: () => prefs.ws, set: (on) => setWs(current, on) },
  threads: { list: THREAD_MODES, get: () => prefs.threads, set: (v) => setThreads(current, v) },
  bots: { get: () => prefs.bots, set: (on) => setBots(current, on) },
  groupowners: { get: () => !prefs.ownersInPlace, set: (on) => setOwnersInPlace(current, !on) },
  groupgen: { get: () => !prefs.genInPlace, set: (on) => setGenInPlace(current, !on) },
  engine: {
    list: ENGINES,
    get: () => prefs.engine,
    set: (v) => (engines[v] ? setEngine(current, v) : say(`${ENGINE_COMMANDS[v]} is not installed`, true)),
  },
  algo: { list: ALGORITHMS, get: () => prefs.algo, set: (v) => setAlgo(current, v) },
  theme: { list: THEMES, get: () => prefs.theme, set: (v) => setTheme(v, prefs.diffTheme) },
  difftheme: { list: DIFF_THEMES, get: () => prefs.diffTheme, set: (v) => setTheme(prefs.theme, v) },
  style: { list: STYLES, get: () => prefs.style, set: setStyle },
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
let helpBox = null;
function help() {
  if (!helpBox) {
    const kbd = (keys) => keys.split(' ').map((k) => el('kbd', {}, k.replace(/^C-/, 'Ctrl-')));
    const list = (title, rows) => [el('h3', {}, title), el('dl', {}, rows.map(([keys, what]) => [el('dt', {}, kbd(keys)), el('dd', {}, what)]))];
    const keys = (where) => KEYS.filter((k) => k[1] === where).map(([k, , what]) => [k, what]);
    helpBox = el('dialog', {
      class: 'keys',
      'aria-label': 'Keys',
      onclick: (e) => e.target === helpBox && helpBox.close(),
      onkeydown: (e) => {
        if (e.key !== 'q' && e.key !== '?') return;
        e.preventDefault();
        helpBox.close();
      },
    }, el('div', { class: 'keys-body' },
      el('div', { class: 'keys-head' },
        el('h2', {}, 'Keys'),
        el('span', { class: 'muted small' }, 'as in vim: a count before a key repeats it'),
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn small ctl', type: 'button', onclick: () => helpBox.close() }, 'Close')),
      list('Everywhere', keys('all')), list('Pull request list', keys('list')), list('Pull request', keys('pr')),
      list('In the Compare menu', COMPARE_KEYS),
      el('h3', {}, 'Commands'),
      el('dl', {}, COMMANDS.map(([c, what]) => [el('dt', {}, el('kbd', {}, c)), el('dd', {}, what)])),
      list('And the browser’s', NATIVE)));
    document.body.append(helpBox);
  }
  // The dialog takes the focus itself, not its Close button, which would
  // open lit by a ring; the keys still scroll it.
  if (!helpBox.open) {
    helpBox.showModal();
    helpBox.focus();
  }
}

// The command line sits at the foot of the window, as vim's: ':' takes a
// command, '/' a search, which runs as it is typed, and messages show there
// until the next key. Idle, it shows the keys of the page, which a screen
// reader leaves out: its status is the messages. asking is what the line
// asks for: its input, done and cancel run as it changes, on Enter and on
// Escape.
let asking = null;
const cmdMark = el('span', { class: 'cmd-mark' });
const cmdInput = el('input', { type: 'text', hidden: true, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command line' });
const cmdText = el('span', { class: 'cmd-text', role: 'status' });
const hints = el('span', { class: 'hints', 'aria-hidden': 'true' });
const cmdline = el('form', {
  class: 'cmdline idle',
  onsubmit: (e) => {
    e.preventDefault();
    const was = asking;
    closeCmd();
    was?.done(cmdInput.value);
  },
}, cmdMark, cmdInput, cmdText, hints);
cmdInput.addEventListener('input', () => asking?.input?.(cmdInput.value));
// Escape, or Backspace on an empty line, cancels it, as does leaving it for
// another part of the page; another window leaves it as it is.
cmdInput.addEventListener('keydown', (e) => {
  if (!escaped(e) && !(e.key === 'Backspace' && !cmdInput.value && !e.isComposing)) return;
  e.preventDefault();
  cancelCmd();
});
cmdInput.addEventListener('blur', () => asking && document.hasFocus() && cancelCmd());

// ask opens the command line; it gives the focus back to cmdFrom when it
// closes from the keyboard. While it asks, the line takes the page's fill
// and a full edge, as a text box does, and how.placeholder says what it
// takes.
let cmdFrom = null;
function ask(mark, how) {
  cmdFrom = document.activeElement;
  asking = how;
  cmdMark.textContent = mark;
  cmdInput.value = '';
  cmdInput.placeholder = how.placeholder || '';
  cmdInput.hidden = false;
  cmdText.textContent = '';
  cmdline.classList.remove('error', 'idle');
  cmdline.classList.add('asking');
  cmdInput.focus();
}

function closeCmd() {
  asking = null;
  cmdline.classList.remove('asking');
  if (document.activeElement === cmdInput) {
    if (cmdFrom?.isConnected && cmdFrom !== document.body) cmdFrom.focus({ preventScroll: true });
    else cmdInput.blur();
  }
  say('');
}

function cancelCmd() {
  const was = asking;
  closeCmd();
  was?.cancel?.();
}

// say shows a message on the command line until the next key, an error in
// red; an empty one leaves the line idle, with the keys of the page.
function say(text, error = false) {
  if (asking) return;
  cmdMark.textContent = '';
  cmdInput.hidden = true;
  cmdText.textContent = text;
  cmdline.classList.toggle('error', error);
  cmdline.classList.toggle('idle', !text);
  if (!text) showHints();
}

// HINTS are the keys the idle command line shows on each kind of page,
// which hintMode tells: the few a review goes by, and ? for the rest; or
// those of the composer while it has the focus: of a comment, or of why a
// line takes none. A pull request that did not load shows home's. The
// Commits tab lists commits, not files, and its left column the revisions.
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
    return !sel ? 'home' : sel.stack ? 'stack' : sel.commit ? 'commit' : sel.tab === 'commits' ? 'commits' : 'pr';
  }
  return location.hash.startsWith('#/r/') ? 'list' : 'home';
}

// showHints puts the keys of the page in the command line, which shows them
// while it is idle; a message showing stays.
function showHints() {
  hints.replaceChildren(...HINTS[hintMode()].map(([keys, what]) => el('span', {},
    keys.split(' ').map((k) => el('kbd', {}, k.replace(/^C-/, 'Ctrl-'))), what)));
}

// The focus tells which row of the list toMain goes back to, and where the
// focus goes when that row leaves the list; resting on a link, as the
// pointer does, starts computing the view it leads to.
let focusTimer = 0;
document.addEventListener('focusin', (e) => {
  if (e.target.matches?.('table.prs a.pr-title')) {
    lastRow = e.target.getAttribute('href');
    lastRowIndex = Math.max(0, [...app.querySelectorAll('table.inbox a.pr-title')].indexOf(e.target));
    lastRowOpens = e.target.closest('tr')?.dataset.opens || '';
  }
  if (e.target.matches?.('section.file')) markFile();
  clearTimeout(focusTimer);
  const a = e.target.closest?.('a[href^="#/pr/"]');
  if (a) focusTimer = setTimeout(() => document.activeElement === a && prefetch(a), 300);
});
window.addEventListener('blur', resetKeys);
document.addEventListener('mousedown', resetKeys);

document.querySelector('.topbar .hint').before(trackForm('Open owner/repo#123 or a GitHub URL', { compact: true }));
document.querySelector('.topbar .hint').addEventListener('click', help);
document.body.append(cmdline, showcmd);
readSizes();
document.querySelector('.topbar').append(themePicker());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTheme(prefs.theme, prefs.diffTheme));
pollUpdates();
setInterval(pollUpdates, UPDATES_EVERY);
api('/emojis').then((found) => {
  emoji = found;
  for (const name of document.querySelectorAll('.label-name')) name.textContent = labelName(name.dataset.name);
}).catch(() => {});
// A remembered engine no longer installed gives way to the built-in view,
// and stays remembered for when it is installed again.
api('/engines').then((found) => {
  engines = found;
  const gone = !engines[prefs.engine];
  if (gone) prefs.engine = 'builtin';
  updateView(current);
  if (gone && current?.sel) load(current, true);
}).catch(() => {});
window.addEventListener('hashchange', route);
document.addEventListener('keydown', onKey);
route();
