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

const prefs = {
  split: local.get('dejadiff:split', false),
  ws: local.get('dejadiff:ws', false),
  engine: local.get('dejadiff:engine', 'builtin'),
};

// ENGINES are the diff engines; the external ones render each file on the
// server. engines says which ones are installed.
const ENGINES = [['builtin', 'Built-in'], ['difftastic', 'difftastic'], ['delta', 'delta']];
const ENGINE_COMMANDS = { difftastic: 'difft', delta: 'delta' };
let engines = { builtin: true };

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
const short = (sha) => (sha || '').slice(0, 7);
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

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
  return parseFloat(css.getPropertyValue('--topbar-h')) + parseFloat(css.getPropertyValue('--bar-h'));
}

function scrollToFile(section) {
  window.scrollTo({ top: window.scrollY + section.getBoundingClientRect().top - stickyOffset() });
}

// ---------- routing ----------

let current = null; // the open pull request page
let view = null; // the open home or repository page
let loadSeq = 0;
// repoPages keeps every repository page shown, so coming back to one renders
// it at once, where it was scrolled to, while a refresh from GitHub runs.
const repoPages = new Map();
let lastRepoPage = null; // where #/ goes back to

function route() {
  if (view?.page) view.page.scroll = window.scrollY;
  view = null;
  const parts = location.hash.replace(/^#/, '').split('?')[0].split('/').filter(Boolean);
  document.body.dataset.page = parts[0] === 'pr' ? 'pr' : 'list';
  // GitHub ignores case in names; the server keeps them in lower case.
  const [owner, repo] = [parts[1]?.toLowerCase(), parts[2]?.toLowerCase()];
  if (parts[0] === 'pr' && parts.length === 4 && /^\d+$/.test(parts[3])) {
    openPR(owner, repo, Number(parts[3]));
  } else if (parts[0] === 'r' && parts.length === 3) {
    showRepo(owner, repo, filtersFrom(hashQuery()), Number(hashQuery().get('page')) || 1);
  } else {
    showHome();
  }
}

// ---------- home and repository pages ----------

// TRACK_INPUT reads a pull request (owner/repo#123, a GitHub URL) or a repository (owner/repo).
const TRACK_INPUT = /^(?:(?:https?:\/\/)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:(?:\/pulls?\/|#)(\d+))?(?:[/?#].*)?$/;

// trackForm opens what it is given; the compact one in the top bar has no button.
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
      const m = TRACK_INPUT.exec(input.value.trim());
      if (!m) {
        input.setCustomValidity('Expected a pull request or a repository, like owner/repo#123 or owner/repo.');
        input.reportValidity();
        return;
      }
      input.value = '';
      input.blur();
      location.hash = m[3] ? `#/pr/${m[1]}/${m[2]}/${m[3]}` : `#/r/${m[1]}/${m[2]}`;
    },
  }, input, !compact && el('button', { class: 'btn primary', type: 'submit' }, 'Open'));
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
  document.title = 'dejadiff';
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
  app.replaceChildren(el('section', { class: 'home' },
    el('h1', {}, 'dejadiff'),
    el('p', { class: 'muted lead' },
      'dejadiff records every push to a pull request, force pushes included, and shows what changed between any two of them. ',
      'Tip: swap ', el('code', {}, 'github.com'), ' for ', el('code', {}, location.host), ' in a pull request or repository URL to open it here.'),
    trackForm('Open a pull request or a repository: owner/repo#123, owner/repo or a GitHub URL'),
    el('div', { class: 'empty' }, 'Nothing tracked yet. Open a repository to list its pull requests, or a single pull request.')));
}

// ---------- filters and labels ----------

function filtersFrom(q) {
  return {
    q: q.get('q') || '',
    labels: q.getAll('label'),
    author: q.get('author') || '',
    draft: q.get('draft') || '',
    forced: q.get('forced') === '1',
    unseen: q.get('unseen') === '1',
  };
}

function filterParams(f, pageNo) {
  const qs = new URLSearchParams();
  if (pageNo > 1) qs.set('page', pageNo);
  if (f.q) qs.set('q', f.q);
  for (const l of f.labels) qs.append('label', l);
  if (f.author) qs.set('author', f.author);
  if (f.draft) qs.set('draft', f.draft);
  if (f.forced) qs.set('forced', '1');
  if (f.unseen) qs.set('unseen', '1');
  return qs;
}

function repoHash(owner, repo, f, pageNo) {
  const qs = filterParams(f, pageNo).toString();
  return `#/r/${owner}/${repo}${qs ? '?' + qs : ''}`;
}

const filtering = (f) => Boolean(f.q || f.labels.length || f.author || f.draft || f.forced || f.unseen);

// emoji maps GitHub's :emoji: codes to text. Until it arrives, or without
// GitHub, label names drop the codes.
let emoji = {};

const labelName = (name) => name.replace(/\s*:([\w+-]+):/g, (_, code) => (emoji[code] ? ` ${emoji[code]}` : '')).trim() || name;
const labelText = (name) => el('span', { class: 'label-name', 'data-name': name }, labelName(name));
const labelColor = (label) => `--label: #${/^[0-9a-f]{6}$/i.test(label.color) ? label.color : '8c959f'}`;

// labelChip shows a label tinted with its GitHub colour.
function labelChip(label, { onclick, title, remove = false } = {}) {
  return el(onclick ? 'button' : 'span', {
    class: 'label',
    type: onclick ? 'button' : null,
    title: title || label.name,
    style: labelColor(label),
    onclick,
  }, labelText(label.name), remove && el('span', { class: 'x', 'aria-hidden': 'true' }, '×'));
}

// labelChips shows the first max labels and how many more there are.
function labelChips(labels, max, onLabel) {
  if (!labels?.length) return null;
  const rest = labels.slice(max);
  return el('span', { class: 'labels' },
    labels.slice(0, max).map((l) => labelChip(l, { onclick: onLabel && (() => onLabel(l.name)), title: onLabel && `Filter by ${l.name}` })),
    rest.length > 0 && el('span', { class: 'label more', title: rest.map((l) => labelName(l.name)).join('\n') }, `+${rest.length}`));
}

// labelPicker picks labels to filter on from a searchable list. It lives
// across reloads of the list, like the search box, so it stays open.
function labelPicker(onToggle) {
  const query = el('input', { type: 'search', class: 'filter-text', placeholder: 'Filter labels', 'aria-label': 'Filter labels' });
  const list = el('ul', { class: 'picker-list' });
  const summary = el('summary', { class: 'btn' });
  const picker = el('details', { class: 'picker' }, summary, el('div', { class: 'picker-panel' }, query, list));
  let labels = [];
  let active = [];
  const renderList = () => {
    const q = query.value.trim().toLowerCase();
    const shown = labels.filter((l) => !q || `${l.name} ${labelName(l.name)}`.toLowerCase().includes(q));
    list.replaceChildren(...shown.map((l) => el('li', {}, el('label', {},
      el('input', { type: 'checkbox', checked: active.includes(l.name), onchange: () => onToggle(l.name) }),
      el('span', { class: 'label-dot', style: labelColor(l) }), labelText(l.name), el('span', { class: 'count' }, l.count)))));
    if (!shown.length) list.append(el('li', { class: 'muted' }, 'No label matches.'));
  };
  query.addEventListener('input', renderList);
  picker.addEventListener('toggle', () => picker.open && query.focus());
  picker.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    picker.open = false;
    summary.focus();
  });
  picker.update = (all, on) => {
    labels = all;
    active = on;
    summary.replaceChildren(...['Labels', on.length > 0 && el('span', { class: 'count' }, on.length)].filter(Boolean));
    renderList();
  };
  return picker;
}

// Clicking outside an open picker closes it.
document.addEventListener('click', (e) => {
  for (const picker of document.querySelectorAll('details.picker[open]')) if (!picker.contains(e.target)) picker.open = false;
});

// showRepo lists a page of the open pull requests of a repository that pass
// the filters: at once from memory when it was shown before, then as GitHub
// has it now, and last it syncs the pull requests of the page that changed.
// Changing a filter reloads the list in place.
async function showRepo(owner, repo, filters, pageNo) {
  current = null;
  const v = (view = {});
  const key = `${owner}/${repo}`;
  let f = filters;
  crumb.textContent = key;
  document.title = `${key} · dejadiff`;
  const tabs = el('nav', { class: 'repo-tabs' });
  const bar = el('div', { class: 'filters' });
  const count = el('span', { class: 'muted' });
  const body = el('div', {}, el('div', { class: 'loading' }, 'Loading the open pull requests'));
  const unwatch = el('button', {
    class: 'btn small quiet',
    title: 'Forget the tracked pull requests of this repository; its local mirror stays on disk',
    onclick: async () => {
      if (!confirm(`Stop watching ${key}? dejadiff forgets its tracked pull requests and review marks.`)) return;
      try {
        await api(`/repos/${owner}/${repo}`, { method: 'DELETE' });
        lastRepoPage = null;
        for (const k of repoPages.keys()) if (k.startsWith(`${key}?`)) repoPages.delete(k);
        location.hash = '#/';
      } catch (err) {
        alert(err.message);
      }
    },
  }, 'Stop watching');
  app.replaceChildren(el('section', { class: 'home' },
    el('div', { class: 'home-head' }, el('h1', {}, key), count, el('span', { class: 'spacer' }), unwatch),
    tabs, bar, body));
  api('/repos').then((repos) => view === v && renderRepoTabs(tabs, repos, owner, repo)).catch(() => {});

  // The search box lives across reloads, so typing in it keeps its focus.
  let typing;
  const search = el('input', { type: 'search', class: 'filter-text', placeholder: 'Filter by title, #number, author or branch', value: f.q });
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => apply({ ...f, q: search.value.trim() }), 250);
  });
  const apply = (next) => {
    f = next;
    pageNo = 1;
    history.replaceState(null, '', repoHash(owner, repo, f, pageNo));
    load(false);
  };
  const toggleLabel = (name) => apply({ ...f, labels: f.labels.includes(name) ? f.labels.filter((l) => l !== name) : [...f.labels, name] });
  const picker = labelPicker(toggleLabel);

  const renderFilters = (data) => {
    const select = (value, options, title, onchange) => el('select', { title, onchange: (e) => onchange(e.target.value) },
      options.map(([val, text]) => el('option', { value: val, selected: val === value }, text)));
    const toggle = (on, text, title, onchange) => el('button', {
      class: `btn toggle${on ? ' on' : ''}`,
      'aria-pressed': String(on),
      title,
      onclick: () => onchange(!on),
    }, text);
    const known = new Map(data.labels.map((l) => [l.name, l]));
    if (document.activeElement !== search) search.value = f.q;
    picker.update(data.labels, f.labels);
    count.textContent = filtering(f) ? `${data.total} of ${plural(data.open, 'open pull request')}` : plural(data.open, 'open pull request');
    // Moving a text box in the DOM drops its focus: give it back.
    const focused = bar.contains(document.activeElement) && document.activeElement.type === 'search' && document.activeElement;
    const range = focused && [focused.selectionStart, focused.selectionEnd];
    bar.replaceChildren(...[
      el('div', { class: 'filter-row' },
        search,
        select(f.author, [['', 'Author'], ...data.authors.map((a) => [a, a])], 'Author', (author) => apply({ ...f, author })),
        picker,
        select(f.draft, [['', 'Drafts and ready'], ['ready', 'Ready for review'], ['draft', 'Drafts']], 'Draft', (draft) => apply({ ...f, draft })),
        toggle(f.forced, 'Force-pushed', 'Only pull requests that were force-pushed', (forced) => apply({ ...f, forced })),
        toggle(f.unseen, 'New since my review', 'Pushed after the revision you marked as reviewed', (unseen) => apply({ ...f, unseen }))),
      filtering(f) && el('div', { class: 'filter-row active-filters' },
        f.labels.map((name) => labelChip(known.get(name) || { name }, { onclick: () => toggleLabel(name), title: `Stop filtering by ${name}`, remove: true })),
        el('button', { class: 'linkish', onclick: () => apply(filtersFrom(new URLSearchParams())) }, 'Clear filters')),
    ].filter(Boolean));
    if (focused) {
      focused.focus();
      focused.setSelectionRange(...range);
    }
  };
  const render = (page) => {
    renderFilters(page.data);
    body.classList.remove('stale');
    body.replaceChildren(...[pager(owner, repo, page.data, f), repoTable(owner, repo, page.rows, toggleLabel),
      pager(owner, repo, page.data, f), closedTable(page.data.closed, 'Tracked, no longer open')].filter(Boolean));
  };

  let seq = 0;
  const load = async (restoreScroll) => {
    const mine = ++seq;
    const live = () => view === v && mine === seq;
    const pageKey = `${key}?${filterParams(f, pageNo)}`;
    lastRepoPage = repoHash(owner, repo, f, pageNo);
    v.page = repoPages.get(pageKey);
    if (v.page) {
      render(v.page);
      if (restoreScroll) window.scrollTo(0, v.page.scroll || 0);
    } else {
      body.classList.add('stale');
    }

    let data;
    try {
      data = await api(`/repos/${owner}/${repo}/open?${filterParams(f, pageNo)}`);
    } catch (err) {
      if (!live()) return;
      body.classList.remove('stale');
      if (v.page) {
        body.prepend(errorBox(`Could not refresh the list from GitHub: ${err.message}`));
        return;
      }
      // Without GitHub the tracked pull requests are still on disk.
      const tracked = await api('/prs').catch(() => []);
      if (live()) {
        body.replaceChildren(...[errorBox(err.message),
          closedTable(tracked.filter((p) => p.owner === owner && p.repo === repo), 'Tracked pull requests')].filter(Boolean));
      }
      return;
    }
    if (!live()) return;
    // Only pull requests that are new, moved or failed last time need GitHub's details.
    const stale = (p) => !p.tracked || p.tracked.syncError || headOf(p.tracked) !== p.headOid
      || p.tracked.forcePushes !== p.forcePushes;
    const page = {
      data,
      rows: new Map(data.prs.map((p) => [p.number, { sum: p, tracked: p.tracked || null, status: stale(p) ? 'syncing' : null }])),
      scroll: window.scrollY,
    };
    v.page = page;
    repoPages.set(pageKey, page);
    render(page);
    // Tracked pull requests that left the open list but still say OPEN got merged or closed.
    const numbers = [
      ...data.prs.filter(stale).map((p) => p.number),
      ...data.closed.filter((p) => p.state === 'OPEN').map((p) => p.number),
    ].slice(0, 4 * 25);
    if (!numbers.length) return;
    const sent = new Set(numbers);
    try {
      const res = await api(`/repos/${owner}/${repo}/sync`, { method: 'POST', body: { numbers } });
      for (const pr of res.prs) {
        const row = page.rows.get(pr.number);
        if (row) Object.assign(row, { tracked: pr, status: null });
        const i = data.closed.findIndex((c) => c.number === pr.number);
        if (i >= 0) data.closed[i] = pr;
      }
      for (const [n, msg] of Object.entries(res.errors)) {
        const row = page.rows.get(Number(n));
        if (row) row.status = { error: msg };
      }
    } catch (err) {
      for (const [n, row] of page.rows) if (sent.has(n)) row.status = { error: err.message };
    }
    for (const row of page.rows.values()) if (row.status === 'syncing') row.status = null;
    if (live()) render(page);
  };
  await load(true);
}

function renderRepoTabs(nav, repos, owner, repo) {
  const here = (r) => r.owner === owner && r.repo === repo;
  const all = repos.some(here) ? repos : [...repos, { owner, repo }];
  nav.replaceChildren(...(all.length < 2 ? [] : all.map((r) =>
    el('a', { class: `btn small${here(r) ? ' on' : ''}`, href: `#/r/${r.owner}/${r.repo}` }, `${r.owner}/${r.repo}`))));
}

function repoTable(owner, repo, rows, onLabel) {
  if (!rows.size) return el('div', { class: 'empty' }, `No open pull requests in ${owner}/${repo} match.`);
  const trs = [...rows.values()].map(({ sum, tracked, status }) => {
    const revs = tracked?.revisions || [];
    const latest = revs[revs.length - 1];
    const sized = revs.findLast((r) => !r.missing);
    const forced = revs.filter((r) => r.kind === 'force-push').length;
    const reviewedAt = tracked?.reviewed ? revs.findLastIndex((r) => r.sha === tracked.reviewed) : -1;
    const unseen = latest && tracked.reviewed && latest.sha !== tracked.reviewed;
    const fresh = reviewedAt >= 0 ? revs.length - 1 - reviewedAt : 0;
    const syncing = status === 'syncing';
    const failed = status?.error || tracked?.syncError;
    const sub = (...children) => el('span', { class: 'sub' }, children);
    return el('tr', {},
      el('td', { class: 'pr-cell' },
        el('div', { class: 'pr-line' },
          sum.draft && el('span', { class: 'tag draft' }, 'Draft'),
          el('a', { class: 'pr-title', href: prHash({ owner, repo, number: sum.number }) }, sum.title),
          labelChips(sum.labels, 3, onLabel)),
        sub(`#${sum.number} · ${sum.author || 'ghost'} · updated `, el('span', { title: when(sum.updatedAt) }, ago(sum.updatedAt)),
          syncing && el('span', { class: 'syncing' }, ' · syncing'),
          !syncing && failed && [' · ', el('span', { class: 'error', title: failed }, 'sync failed')])),
      el('td', { class: 'num' }, sized
        ? [el('span', { class: 'add' }, `+${sized.additions}`), ' ', el('span', { class: 'del' }, `−${sized.deletions}`),
          sub(plural(sized.files, 'file'))]
        : el('span', { class: 'muted' }, '—')),
      el('td', { class: 'num' }, tracked
        ? [plural(revs.length, 'revision'), forced > 0 && sub(el('span', { class: 'forced' }, plural(forced, 'force push', 'force pushes')))]
        : el('span', { class: 'muted' }, '—')),
      el('td', { class: 'num', title: latest ? `Pushed ${when(latest.at)}\nSynced ${when(tracked.syncedAt)}` : '' },
        latest ? ago(latest.at) : '',
        unseen && sub(el('span', { class: 'tag new', title: 'Pushed after the revision you marked as reviewed' },
          fresh > 0 ? `${fresh} new since review` : 'new since review'))));
  });
  return el('table', { class: 'prs' },
    el('thead', {}, el('tr', {}, ['Pull request', 'Size', 'Revisions', 'Last push'].map((h) => el('th', {}, h)))),
    el('tbody', {}, trs));
}

function pager(owner, repo, data, f) {
  if (data.pages <= 1) return null;
  const link = (p, label) => (p < 1 || p > data.pages || p === data.page
    ? el('span', { class: `btn small${p === data.page && !label ? ' on' : ' disabled'}` }, label || String(p))
    : el('a', { class: 'btn small', href: repoHash(owner, repo, f, p) }, label || String(p)));
  const pages = Array.from({ length: data.pages }, (_, i) => link(i + 1));
  return el('nav', { class: 'pager' },
    el('span', { class: 'muted small' }, `page ${data.page} of ${data.pages}`),
    el('span', { class: 'spacer' }),
    link(data.page - 1, '‹ Prev'), pages, link(data.page + 1, 'Next ›'));
}

function closedTable(closed, title) {
  if (!closed.length) return null;
  const rows = closed.map((pr) => {
    const remove = el('button', {
      class: 'btn small',
      onclick: async () => {
        if (!confirm(`Stop tracking ${pr.owner}/${pr.repo}#${pr.number}?`)) return;
        try {
          await api(prPath(pr), { method: 'DELETE' });
          route();
        } catch (err) {
          alert(err.message);
        }
      },
    }, 'Remove');
    return el('tr', {},
      el('td', { class: 'pr-cell' },
        el('div', { class: 'pr-line' },
          el('span', { class: `state small state-${stateOf(pr)}` }, stateOf(pr)),
          el('a', { class: 'pr-title', href: prHash(pr) }, pr.title || '(untitled)')),
        el('span', { class: 'sub' }, `#${pr.number} · ${pr.author || 'ghost'}`)),
      el('td', { class: 'num' }, plural((pr.revisions || []).length, 'revision')),
      el('td', { class: 'num' }, remove));
  });
  return el('div', { class: 'closed' }, el('h2', {}, title),
    el('table', { class: 'prs' }, el('tbody', {}, rows)));
}

// ---------- pull request page ----------

const KIND_LABEL = { initial: 'initial', push: 'pushed', 'force-push': 'force-pushed' };

async function openPR(owner, repo, number) {
  const key = `${owner}/${repo}#${number}`;
  if (current?.key === key) {
    if (current.pr) showSelection();
    return;
  }
  const page = (current = { key, pr: null, openRevs: new Set(), cache: null });
  const listHash = lastRepoPage?.startsWith(`#/r/${owner}/${repo}`) ? lastRepoPage : `#/r/${owner}/${repo}`;
  crumb.replaceChildren(el('a', { href: listHash, title: 'Back to the open pull requests' }, `${owner}/${repo}`), `#${number}`);
  document.title = key;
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
  renderPage(page);
  showSelection();
  if (Date.now() - Date.parse(page.pr.syncedAt) > 60_000) syncNow(page, false);
}

function renderPage(page) {
  page.header = el('div');
  page.timeline = el('aside', { class: 'timeline' });
  page.bar = el('div', { class: 'bar' });
  page.content = el('div', { class: 'content' });
  page.shown = null;
  app.replaceChildren(page.header,
    el('div', { class: 'layout' }, page.timeline, el('div', { class: 'main' }, page.bar, page.content)));
  renderHeader(page);
}

function renderHeader(page) {
  const { pr, syncing } = page;
  const state = stateOf(pr);
  document.title = `${pr.title} · ${page.key}`;
  page.header.replaceChildren(el('header', { class: 'pr-header' },
    el('div', { class: 'pr-title' },
      el('span', { class: `state state-${state}` }, state),
      el('h1', {}, pr.title, ' ', el('span', { class: 'muted' }, `#${pr.number}`)),
      el('span', { class: 'pr-actions muted' },
        el('span', { title: when(pr.syncedAt) }, syncing ? 'syncing…' : `synced ${ago(pr.syncedAt)}`),
        el('button', { class: 'btn small', disabled: syncing, title: 'Fetch it again from GitHub and rebuild every revision', onclick: () => syncNow(page, true) }, 'Sync'),
        el('a', { class: 'btn small', href: pr.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub ↗'))),
    el('div', { class: 'pr-sub muted' },
      el('span', {}, el('b', {}, pr.author || 'ghost'), ' wants to merge ', el('code', {}, pr.headRef), ' into ', el('code', {}, pr.baseRef)),
      labelChips(pr.labels, Infinity)),
    pr.syncError && el('div', { class: 'warn' }, `Last sync failed: ${pr.syncError}`)));
}

const revKey = (pr) => (pr.revisions || []).map((r) => r.sha + (r.missing ? '?' : '')).join();

// syncNow brings the pull request up to date. Unless forced, revisions are
// rebuilt only when GitHub has new ones.
async function syncNow(page, force) {
  if (page.syncing) return;
  page.syncing = true;
  renderHeader(page);
  try {
    const pr = await api(prPath(page.pr) + '/sync' + (force ? '?force=1' : ''), { method: 'POST' });
    if (revKey(pr) !== revKey(page.pr)) page.cache = null;
    page.pr = pr;
  } catch (err) {
    page.pr = { ...page.pr, syncError: err.message };
  }
  page.syncing = false;
  if (current !== page) return;
  renderHeader(page);
  showSelection();
}

async function markReviewed(page, sha) {
  try {
    page.pr = await api(prPath(page.pr) + '/reviewed', { method: 'POST', body: { sha } });
    if (current === page) showSelection();
  } catch (err) {
    alert(err.message);
  }
}

function showSelection() {
  const page = current;
  page.sel = selection(page.pr, hashQuery());
  renderTimeline(page);
  renderBar(page);
  load(page);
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
  if (from !== 'base' && !has(from)) from = defaultFrom(pr, revs, to);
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

function renderTimeline(page) {
  const { pr, sel } = page;
  const revs = pr.revisions || [];
  if (sel.rev) page.openRevs.add(sel.rev);
  let prev = null;
  const items = revs.map((r) => {
    const item = revItem(page, r, prev);
    if (!r.missing) prev = r;
    return item;
  });
  const scroll = page.timeline.scrollTop;
  page.timeline.replaceChildren(el('h2', {}, plural(revs.length, 'revision')), el('ol', { class: 'revs' }, items));
  page.timeline.scrollTop = scroll;
  const selKey = JSON.stringify(sel);
  if (page.revealed !== selKey) {
    page.revealed = selKey;
    revealSelected(page.timeline);
  }
}

// revealSelected scrolls the timeline, and only the timeline, to the selected revision or commit.
function revealSelected(timeline) {
  const item = timeline.querySelector('.commits .current') || timeline.querySelector('.is-to');
  if (!item) return;
  const box = timeline.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.top < box.top || r.bottom > Math.min(box.bottom, window.innerHeight)) {
    timeline.scrollTop += r.top - box.top - 60;
  }
}

function revItem(page, r, prev) {
  const { pr, sel } = page;
  const cls = ['rev', `kind-${r.kind}`];
  const compared = !sel.commit && !sel.empty;
  if (r.missing) cls.push('missing');
  if (compared && sel.to === r.n) cls.push('is-to');
  if (compared && sel.from === r.n) cls.push('is-from');
  // The rail from the left revision (or the start) down to the right one.
  if (compared && r.n < sel.to && (sel.from === 'base' || r.n >= sel.from)) cls.push('in-range');
  const head = el('div', { class: 'rev-head' },
    el('span', { class: 'rev-n' }, `r${r.n}`),
    el('span', { class: 'kind' }, KIND_LABEL[r.kind] || r.kind),
    r.rebased && el('span', { class: 'tag rebased', title: `New merge base ${short(r.base)}` }, 'rebased'),
    r.sha === pr.reviewed && el('span', { class: 'tag reviewed', title: 'The revision you marked as reviewed' }, '✓ reviewed'),
    compared && sel.from === r.n && el('span', { class: 'side', title: 'Left side of the diff' }, 'from'),
    compared && sel.to === r.n && el('span', { class: 'side', title: 'Right side of the diff' }, 'to'));
  if (r.missing) {
    return el('li', { class: cls.join(' ') }, el('div', { class: 'rev-card' }, el('div', { class: 'rev-main' }, head,
      el('div', { class: 'rev-meta' }, el('code', {}, short(r.sha)), ' is no longer available on GitHub'))));
  }
  const commits = r.commits || [];
  const prevShas = new Set((prev?.commits || []).map((c) => c.sha));
  const fresh = commits.filter((c) => !prevShas.has(c.sha)).length;
  const who = [r.actor, ago(r.at)].filter(Boolean).join(' · ');
  const main = el('a', {
    class: 'rev-main',
    href: prHash(pr, { from: prev ? prev.n : 'base', to: r.n }),
    title: prev ? `What changed from r${prev.n} to r${r.n}` : `The pull request at r${r.n}`,
  },
    head,
    who && el('div', { class: 'rev-who muted', title: when(r.at) }, who),
    el('div', { class: 'rev-meta' },
      el('code', {}, short(r.sha)), ' · ', plural(r.files, 'file'), ' · ',
      el('span', { class: 'add' }, `+${r.additions}`), ' ', el('span', { class: 'del' }, `−${r.deletions}`)));
  const open = page.openRevs.has(r.n);
  const toggle = () => {
    if (open) page.openRevs.delete(r.n);
    else page.openRevs.add(r.n);
    renderTimeline(page);
  };
  const links = el('div', { class: 'rev-links' },
    commits.length > 0 && el('button', { class: 'linkish', 'aria-expanded': String(open), onclick: toggle },
      el('span', { class: 'caret' }), plural(commits.length, 'commit'), prev && fresh !== commits.length ? ` (${fresh} new)` : ''),
    el('a', { href: prHash(pr, { from: 'base', to: r.n }), title: 'The whole pull request at this revision' }, 'vs base'));
  const list = open && el('ol', { class: 'commits' }, commits.map((c) => {
    const same = prevShas.has(c.sha);
    return el('li', {}, el('a', {
      class: [same && 'same', sel.commit === c.sha && sel.rev === r.n && 'current'].filter(Boolean).join(' '),
      href: prHash(pr, { commit: c.sha, rev: r.n }),
      title: `${c.subject}\n${c.author}, ${when(c.date)}${same ? `\nunchanged since r${prev.n}` : ''}`,
    }, el('span', { class: 'dot' }), el('code', {}, short(c.sha)), el('span', { class: 'subj' }, c.subject)));
  }));
  return el('li', { class: cls.join(' ') }, el('div', { class: 'rev-card' }, main, links, list));
}

function renderBar(page) {
  const { pr, sel } = page;
  const toggles = [
    el('label', { title: 'Ignore whitespace changes' },
      el('input', {
        type: 'checkbox',
        checked: prefs.ws,
        onchange: (e) => {
          prefs.ws = e.target.checked;
          local.set('dejadiff:ws', prefs.ws);
          load(page);
        },
      }), 'Hide whitespace'),
    el('div', { class: 'seg' },
      el('button', { class: `btn${prefs.split ? '' : ' on'}`, onclick: () => setSplit(page, false) }, 'Unified'),
      el('button', { class: `btn${prefs.split ? ' on' : ''}`, onclick: () => setSplit(page, true) }, 'Split')),
    el('select', { title: 'Diff engine', onchange: (e) => setEngine(page, e.target.value) },
      ENGINES.map(([name, text]) => el('option', {
        value: name,
        selected: prefs.engine === name,
        disabled: !engines[name],
        title: engines[name] ? null : `${ENGINE_COMMANDS[name]} is not installed`,
      }, engines[name] ? text : `${text} (not installed)`))),
  ];
  if (sel.empty) {
    page.bar.replaceChildren(el('span', { class: 'spacer' }), ...toggles);
    return;
  }
  if (sel.commit) {
    const rev = revByN(pr, sel.rev);
    const commits = rev?.commits || [];
    const i = commits.findIndex((c) => c.sha === sel.commit);
    const nav = (j, label) => (j >= 0 && j < commits.length
      ? el('a', { class: 'btn', href: prHash(pr, { commit: commits[j].sha, rev: rev.n }) }, label)
      : el('span', { class: 'btn disabled' }, label));
    page.bar.replaceChildren(
      el('a', { class: 'btn', href: prHash(pr, rev ? { to: rev.n } : {}) }, '← Revisions'),
      el('span', { class: 'bar-title' }, rev ? `r${rev.n} · commit ${i + 1} of ${commits.length}` : 'Commit'),
      el('div', { class: 'seg' }, nav(i - 1, '‹ Prev'), nav(i + 1, 'Next ›')),
      el('span', { class: 'spacer' }), ...toggles);
    return;
  }
  const revs = available(pr);
  const go = (patch) => {
    location.hash = prHash(pr, { from: sel.from, to: sel.to, tab: sel.tab === 'commits' ? 'commits' : null, ...patch });
  };
  const latest = revs[revs.length - 1];
  const option = (r, selected) => el('option', { value: r.n, selected },
    [`r${r.n}`, r.sha === pr.reviewed && 'reviewed', r === latest && 'latest'].filter(Boolean).join(' · '));
  const fromSelect = el('select', { title: 'Left side', onchange: (e) => go({ from: e.target.value }) },
    el('option', { value: 'base', selected: sel.from === 'base' }, 'base'),
    revs.map((r) => option(r, sel.from === r.n)));
  const toSelect = el('select', { title: 'Right side', onchange: (e) => go({ to: e.target.value }) },
    revs.map((r) => option(r, sel.to === r.n)));
  const tabs = el('div', { class: 'seg' },
    el('a', { class: `btn${sel.tab === 'files' ? ' on' : ''}`, href: prHash(pr, { from: sel.from, to: sel.to }) }, 'Files'),
    el('a', {
      class: `btn${sel.tab === 'commits' ? ' on' : ''}${sel.from === 'base' ? ' disabled' : ''}`,
      href: prHash(pr, { from: sel.from, to: sel.to, tab: 'commits' }),
      title: 'Pair the commits of both revisions and show how each one changed (git range-diff)',
    }, 'Commits'));
  const to = revByN(pr, sel.to);
  const reviewed = to.sha === pr.reviewed;
  const mark = el('button', {
    class: `btn${reviewed ? '' : ' primary'}`,
    title: reviewed ? 'Click to clear' : 'From now on, dejadiff opens the changes since this revision',
    onclick: () => markReviewed(page, reviewed ? '' : to.sha),
  }, reviewed ? `✓ r${to.n} reviewed` : `Mark r${to.n} reviewed`);
  page.bar.replaceChildren(fromSelect, el('span', { class: 'arrow' }, '→'), toSelect, tabs,
    el('span', { class: 'spacer' }), ...toggles, mark);
}

function setSplit(page, split) {
  if (prefs.split === split) return;
  prefs.split = split;
  local.set('dejadiff:split', split);
  renderBar(page);
  load(page, true);
}

function setEngine(page, engine) {
  prefs.engine = engine;
  local.set('dejadiff:engine', engine);
  renderBar(page);
  load(page, true);
}

// engineParams asks the server for an external engine's rendering, laid out
// for the room the diff has on screen.
function engineParams(page, params) {
  if (prefs.engine === 'builtin') return;
  const probe = el('span', { class: 'mono-probe' }, '0'.repeat(100));
  document.body.append(probe);
  const charWidth = probe.getBoundingClientRect().width / 100 || 7.2;
  probe.remove();
  params.set('engine', prefs.engine);
  params.set('width', String(Math.max(60, Math.min(400, Math.floor((page.content.clientWidth - 60) / charWidth)))));
  if (prefs.split) params.set('split', '1');
  if (matchMedia('(prefers-color-scheme: dark)').matches) params.set('theme', 'dark');
}

async function load(page, rerender = false) {
  const { pr, sel } = page;
  if (sel.empty) {
    page.shown = null;
    page.content.replaceChildren(el('div', { class: 'empty' }, 'No revision of this pull request is available any more.'));
    return;
  }
  const params = new URLSearchParams();
  if (prefs.ws) params.set('ws', '1');
  let url;
  let render;
  if (sel.commit) {
    engineParams(page, params);
    url = `${prPath(pr)}/commits/${sel.commit}?${params}`;
    render = (d) => [commitHead(d), engineNote(d), diffView(d.diff, { key: `${page.key}@${sel.commit}`, rendered: d.rendered })];
  } else {
    params.set('from', sel.from);
    params.set('to', sel.to);
    const to = revByN(pr, sel.to);
    const from = sel.from === 'base' ? null : revByN(pr, sel.from);
    if (sel.tab === 'commits') {
      url = `${prPath(pr)}/rangediff?${params}`;
      render = (d) => [rangeDiffView(pr, d.text, from, to)];
    } else {
      engineParams(page, params);
      url = `${prPath(pr)}/diff?${params}`;
      const key = `${page.key}@${from ? from.sha : 'base'}..${to.sha}`;
      render = (d) => [diffNote(pr, from, to, d), engineNote(d), diffView(d.diff, {
        key,
        conflicts: d.conflicts,
        rendered: d.rendered,
        empty: d.rebased ? `No changes: going from r${from.n} to r${to.n} only rebased the branch.` : undefined,
      })];
    }
  }
  if (!rerender && page.shown === url) return;
  page.shown = url;
  const seq = ++loadSeq;
  page.cache ||= new Map();
  let data = page.cache.get(url);
  if (!data) {
    page.content.replaceChildren(el('div', { class: 'loading' }, 'Computing diff'));
    try {
      data = await api(url);
    } catch (err) {
      if (seq === loadSeq && current === page) {
        page.shown = null;
        page.content.replaceChildren(errorBox(err.message));
      }
      return;
    }
    page.cache.set(url, data);
    if (page.cache.size > 20) page.cache.delete(page.cache.keys().next().value);
  }
  if (seq !== loadSeq || current !== page) return;
  page.content.replaceChildren(...render(data).filter(Boolean));
  if (!rerender) window.scrollTo({ top: 0 });
}

function diffNote(pr, from, to, d) {
  const b = (t) => el('b', {}, t);
  const lines = [];
  if (!from) {
    lines.push(el('p', {}, 'The whole pull request at ', b(`r${to.n}`), ' against its merge base ',
      el('code', {}, short(to.base)), ` on ${pr.baseRef}.`));
  } else {
    const p = el('p', {}, 'What changed from ', b(`r${from.n}`), ' to ', b(`r${to.n}`), '.');
    if (d.rebased) {
      p.append(` The branch moved to a new base in between (${short(from.base)} → ${short(to.base)}): `,
        `r${from.n} was replayed onto it first, so the changes that came from ${pr.baseRef} are left out.`);
    }
    lines.push(p);
  }
  const conflicts = d.conflicts || [];
  if (conflicts.length) {
    lines.push(el('div', { class: 'warn' },
      `${plural(conflicts.length, 'file')} did not replay cleanly onto the new base. There the left side holds git's conflict markers between the new base (`,
      el('code', {}, `<<<<<<< ${short(to.base)}…`), `) and r${from.n} (`, el('code', {}, `>>>>>>> ${short(from.sha)}…`),
      `), so you can see how r${to.n} resolved the conflict:`,
      el('ul', {}, conflicts.map((c) => el('li', {}, c)))));
  }
  return el('div', { class: 'note' }, lines);
}

function commitHead(d) {
  const [subject, ...rest] = (d.message || d.subject || '').split('\n');
  const body = rest.join('\n').trim();
  return el('div', { class: 'commit-head' },
    el('h2', {}, subject),
    body && el('pre', { class: 'commit-body' }, body),
    el('div', { class: 'muted small' }, d.author, ' · ', el('span', { title: when(d.date) }, ago(d.date)), ' · ',
      el('code', {}, d.sha), d.parent ? '' : ' · root commit'));
}

// ---------- unified diff parsing ----------

function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { from: null, to: null, status: 'M', binary: false, hunks: [], add: 0, del: 0, notes: [], gitLine: line };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!m) continue;
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (line.startsWith('new file mode')) file.status = 'A';
      else if (line.startsWith('deleted file mode')) file.status = 'D';
      else if (line.startsWith('rename from ')) { file.status = 'R'; file.from = line.slice(12); }
      else if (line.startsWith('rename to ')) file.to = line.slice(10);
      else if (line.startsWith('copy from ')) { file.status = 'C'; file.from = line.slice(10); }
      else if (line.startsWith('copy to ')) file.to = line.slice(8);
      else if (line.startsWith('old mode ')) file.notes.push(`mode ${line.slice(9)}`);
      else if (line.startsWith('new mode ') && file.notes.length) file.notes[file.notes.length - 1] += ` → ${line.slice(9)}`;
      else if (line.startsWith('Binary files ')) file.binary = true;
      else if (line.startsWith('--- ')) file.from ??= stripPath(line.slice(4), 'a/');
      else if (line.startsWith('+++ ')) file.to ??= stripPath(line.slice(4), 'b/');
      continue;
    }
    switch (line[0]) {
      case '+':
        hunk.lines.push({ t: '+', s: line.slice(1), n: newNo++ });
        file.add++;
        break;
      case '-':
        hunk.lines.push({ t: '-', s: line.slice(1), o: oldNo++ });
        file.del++;
        break;
      case ' ':
        hunk.lines.push({ t: ' ', s: line.slice(1), o: oldNo++, n: newNo++ });
        break;
      case '\\': {
        const last = hunk.lines[hunk.lines.length - 1];
        if (last) last.nonl = true;
        break;
      }
      default:
    }
  }
  for (const f of files) {
    if (f.from === '/dev/null') f.from = null;
    if (f.to === '/dev/null') f.to = null;
    if (!f.from && !f.to) f.from = f.to = pathFromGitLine(f.gitLine);
    f.from ??= f.to;
    f.to ??= f.from;
    f.path = f.to;
  }
  return files;
}

function stripPath(p, prefix) {
  p = p.replace(/\t$/, '');
  if (p.length > 1 && p.startsWith('"') && p.endsWith('"')) {
    try {
      p = JSON.parse(p);
    } catch {
      p = p.slice(1, -1);
    }
  }
  return p.startsWith(prefix) ? p.slice(prefix.length) : p;
}

// pathFromGitLine handles diffs without ---/+++ lines (binary, mode-only): "diff --git a/X b/X".
function pathFromGitLine(line) {
  const rest = line.slice('diff --git '.length);
  const half = (rest.length - 1) / 2;
  const left = rest.slice(0, half);
  const right = rest.slice(half + 1);
  if (left.slice(2) === right.slice(2)) return left.slice(2);
  return stripPath(rest.split(' b/')[0], 'a/');
}

// ---------- diff rendering ----------

const STATUS = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', C: 'copied' };

// engineNote says when the external engine could not render the diff.
function engineNote(d) {
  return d.engineError ? el('div', { class: 'warn' }, `${prefs.engine} could not render it, so it is shown with the built-in view: ${d.engineError}`) : null;
}

function diffView(text, { key, conflicts = [], empty = 'No changes.', rendered = null }) {
  const files = parseDiff(text);
  if (!files.length) return el('div', { class: 'empty' }, empty);
  const conflicted = new Set(conflicts);
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  let budget = 8000; // lines rendered right away; the rest waits for a click
  const sections = files.map((f, i) => {
    const lines = f.hunks.reduce((n, h) => n + h.lines.length, 0);
    const autoOpen = lines <= 2000 && budget > 0;
    if (autoOpen) budget -= lines;
    return fileSection(f, key, autoOpen, conflicted.has(f.path), rendered?.[i] ?? null);
  });
  const list = el('details', { class: 'filelist', open: files.length > 1 },
    el('summary', {}, `${plural(files.length, 'file')} changed `,
      el('span', { class: 'add' }, `+${add}`), ' ', el('span', { class: 'del' }, `−${del}`)),
    el('ul', {}, sections.map((s) => s.listItem)));
  return el('div', {}, list, sections);
}

// fileSection shows one file of a diff: html is an external engine's
// rendering of it, or null for the built-in view.
function fileSection(f, key, autoOpen, conflict, html) {
  const storeKey = `dejadiff:viewed:${key}:${f.path}`;
  const section = el('section', { class: 'file collapsed' });
  const body = el('div', { class: 'file-body' });
  let rendered = false;
  const setOpen = (open) => {
    section.classList.toggle('collapsed', !open);
    if (open && !rendered) {
      body.innerHTML = html == null ? fileBody(f) : `<pre class="ansi">${html}</pre>`;
      rendered = true;
    }
  };
  const viewed = el('input', { type: 'checkbox', checked: local.get(storeKey, false) });
  viewed.addEventListener('change', () => {
    local.set(storeKey, viewed.checked);
    section.listItem.classList.toggle('viewed', viewed.checked);
    setOpen(!viewed.checked);
    if (viewed.checked && section.getBoundingClientRect().top < stickyOffset()) scrollToFile(section);
  });
  const name = f.status === 'R' || f.status === 'C' ? `${f.from} → ${f.to}` : f.path;
  const badge = () => el('span', { class: `fstatus s-${f.status}`, title: STATUS[f.status] }, f.status);
  const conflictTag = () => conflict && el('span', { class: 'tag conflict', title: 'Did not replay cleanly onto the new base' }, 'conflict');
  const stat = () => el('span', { class: 'fstat' }, el('span', { class: 'add' }, `+${f.add}`), ' ', el('span', { class: 'del' }, `−${f.del}`));
  const head = el('header', {
    class: 'file-head',
    onclick: (e) => {
      if (!e.target.closest('label')) setOpen(section.classList.contains('collapsed'));
    },
  }, el('span', { class: 'chevron' }), badge(), el('span', { class: 'fpath' }, name), conflictTag(), stat(),
  el('label', { class: 'viewed' }, viewed, 'Viewed'));
  section.append(head, body);
  section.listItem = el('li', { class: viewed.checked ? 'viewed' : '' }, el('a', {
    href: '#',
    onclick: (e) => {
      e.preventDefault();
      setOpen(true);
      scrollToFile(section);
    },
  }, badge(), el('span', { class: 'fpath' }, name), conflictTag(), stat()));
  setOpen(autoOpen && !viewed.checked);
  return section;
}

function fileBody(f) {
  if (f.binary) return '<div class="file-note">Binary file changed.</div>';
  const notes = f.notes.length ? `<div class="file-note">${esc(f.notes.join(', '))}</div>` : '';
  if (!f.hunks.length) {
    if (notes) return notes;
    const what = { R: 'File renamed without changes.', C: 'File copied without changes.', A: 'Empty file added.', D: 'Empty file deleted.' };
    return `<div class="file-note">${what[f.status] || 'No textual changes.'}</div>`;
  }
  return notes + (prefs.split ? splitTable(f) : unifiedTable(f));
}

const nonl = (l) => (l.nonl ? '<span class="nonl" title="No newline at end of file">⊘</span>' : '');

function unifiedTable(f) {
  let html = '<table class="diff unified"><colgroup><col class="c-ln"><col class="c-ln"><col></colgroup><tbody>';
  for (const h of f.hunks) {
    html += `<tr class="hunk"><td class="ln"></td><td class="ln"></td><td class="code">${esc(h.header)}</td></tr>`;
    for (const b of blocks(h.lines)) {
      if (b.ctx) {
        for (const l of b.ctx) {
          html += `<tr><td class="ln">${l.o}</td><td class="ln">${l.n}</td><td class="code">${esc(l.s)}${nonl(l)}</td></tr>`;
        }
        continue;
      }
      const [dels, adds] = highlight(b);
      b.dels.forEach((l, i) => {
        html += `<tr><td class="ln del">${l.o}</td><td class="ln del"></td><td class="code del" data-s="-">${dels[i]}${nonl(l)}</td></tr>`;
      });
      b.adds.forEach((l, i) => {
        html += `<tr><td class="ln add"></td><td class="ln add">${l.n}</td><td class="code add" data-s="+">${adds[i]}${nonl(l)}</td></tr>`;
      });
    }
  }
  return html + '</tbody></table>';
}

function splitTable(f) {
  const EMPTY = '<td class="ln empty"></td><td class="code empty"></td>';
  let html = '<table class="diff split"><colgroup><col class="c-ln"><col><col class="c-ln"><col></colgroup><tbody>';
  for (const h of f.hunks) {
    html += `<tr class="hunk"><td class="ln"></td><td class="code" colspan="3">${esc(h.header)}</td></tr>`;
    for (const b of blocks(h.lines)) {
      if (b.ctx) {
        for (const l of b.ctx) {
          const s = esc(l.s) + nonl(l);
          html += `<tr><td class="ln">${l.o}</td><td class="code">${s}</td><td class="ln">${l.n}</td><td class="code">${s}</td></tr>`;
        }
        continue;
      }
      const [dels, adds] = highlight(b);
      for (let i = 0; i < Math.max(b.dels.length, b.adds.length); i++) {
        const d = b.dels[i];
        const a = b.adds[i];
        html += '<tr>'
          + (d ? `<td class="ln del">${d.o}</td><td class="code del" data-s="-">${dels[i]}${nonl(d)}</td>` : EMPTY)
          + (a ? `<td class="ln add">${a.n}</td><td class="code add" data-s="+">${adds[i]}${nonl(a)}</td>` : EMPTY)
          + '</tr>';
      }
    }
  }
  return html + '</tbody></table>';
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

// highlight marks the words that changed between paired deleted and added lines.
function highlight(b) {
  const dels = b.dels.map((l) => esc(l.s));
  const adds = b.adds.map((l) => esc(l.s));
  for (let i = 0; i < Math.min(dels.length, adds.length); i++) {
    const w = wordDiff(b.dels[i].s, b.adds[i].s);
    if (w) [dels[i], adds[i]] = w;
  }
  return [dels, adds];
}

const TOKEN = /\w+|\s+|[^\w\s]/g;

function wordDiff(a, b) {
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
  let oa = '';
  let ob = '';
  let ba = '';
  let bb = '';
  const flush = () => {
    if (ba) oa += `<span class="x">${esc(ba)}</span>`;
    if (bb) ob += `<span class="x">${esc(bb)}</span>`;
    ba = '';
    bb = '';
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ta[i] === tb[j]) {
      flush();
      oa += esc(ta[i++]);
      ob += esc(tb[j++]);
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ba += ta[i++];
    } else {
      bb += tb[j++];
    }
  }
  while (i < n) ba += ta[i++];
  while (j < m) bb += tb[j++];
  flush();
  return [oa, ob];
}

// ---------- range-diff ----------

const RD_HEAD = /^\s*(-|\d+):\s+(-+|[0-9a-f]+)\s+([=!<>])\s+(-|\d+):\s+(-+|[0-9a-f]+)\s+(.*)$/;
const RD_STATUS = { '=': 'unchanged', '!': 'changed', '<': 'dropped', '>': 'added' };

function rangeDiffView(pr, text, from, to) {
  // side links "3: abc1234" to that commit's diff within its revision.
  const side = (rev, n, sha) => {
    if (n === '-') return el('code', {}, '—');
    const c = (rev.commits || []).find((x) => x.sha.startsWith(sha));
    const label = `${n}: ${sha}`;
    return c ? el('a', { href: prHash(pr, { commit: c.sha, rev: rev.n }), title: `Commit diff in r${rev.n}` }, el('code', {}, label)) : el('code', {}, label);
  };
  const entries = [];
  for (const line of text.split('\n')) {
    const m = RD_HEAD.exec(line);
    if (m) {
      entries.push({
        left: side(from, m[1], m[2]),
        status: RD_STATUS[m[3]],
        right: side(to, m[4], m[5]),
        subject: m[6],
        body: [],
      });
    } else if (entries.length && line.startsWith('    ')) {
      entries[entries.length - 1].body.push(line.slice(4));
    }
  }
  const intro = el('p', { class: 'note' }, 'The commits of ', el('b', {}, `r${from.n}`), ' paired with the commits of ',
    el('b', {}, `r${to.n}`), ' (git range-diff). For a changed commit the first column says how its patch changed, the second is the patch itself.');
  if (!entries.length) return el('div', {}, intro, el('div', { class: 'empty' }, 'No commits to compare.'));
  return el('div', {}, intro, entries.map((e) => el('div', { class: 'rd-entry' },
    el('div', { class: 'rd-head' },
      el('span', { class: `tag rd-${e.status}` }, e.status),
      e.left, '→', e.right,
      el('span', { class: 'rd-subject' }, e.subject)),
    e.body.length > 0 && el('pre', { class: 'rd-body', html: e.body.map(rdLine).join('') }))));
}

function rdLine(line) {
  const cls = { '+': 'add', '-': 'del', '@': 'hunk' }[line[0]] || '';
  return `<span class="${cls}">${esc(line) || ' '}</span>`;
}

// ---------- keyboard ----------

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest('input, select, textarea')) return;
  if (e.key !== 'j' && e.key !== 'k') return;
  const files = [...document.querySelectorAll('section.file')];
  if (!files.length) return;
  const line = stickyOffset() + 1;
  const tops = files.map((f) => f.getBoundingClientRect().top);
  let cur = -1;
  tops.forEach((t, i) => {
    if (t <= line) cur = i;
  });
  let next;
  if (e.key === 'j') {
    next = Math.min(cur + 1, files.length - 1);
  } else {
    const atTop = cur >= 0 && tops[cur] > line - 4;
    next = atTop ? Math.max(cur - 1, 0) : Math.max(cur, 0);
  }
  e.preventDefault();
  scrollToFile(files[next]);
}

document.querySelector('.topbar .hint').before(trackForm('Open owner/repo#123 or a GitHub URL', { compact: true }));
api('/emojis').then((found) => {
  emoji = found;
  for (const name of document.querySelectorAll('.label-name')) name.textContent = labelName(name.dataset.name);
}).catch(() => {});
api('/engines').then((found) => {
  engines = found;
  if (current?.sel) renderBar(current);
}).catch(() => {});
window.addEventListener('hashchange', route);
document.addEventListener('keydown', onKey);
route();
