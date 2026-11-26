import { Ellipsis, EyeOff, FolderGit2 } from 'lucide-react';
import { type FormEvent, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { toast } from 'sonner';
import { LabelChip } from '@/components/pr-bits';
import type { QueryFieldHandle } from '@/components/query-field';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { cloneDialog } from '@/lib/editor';
import { num } from '@/lib/format';
import { headOf } from '@/lib/pr';
import { prefs, setPref, usePref } from '@/lib/prefs';
import { refreshRepos, useRepos } from '@/lib/repos';
import { parseHash } from '@/lib/router';
import { labelName, useEmoji } from '@/lib/server-info';
import type { PR, SavedFilter } from '@/lib/types';
import { coverage, kept, ranged, toggled } from '@/lib/selection';
import { cn } from '@/lib/utils';
import { logins, viewerOf } from '@/lib/viewer';
import type { Route } from '@/lib/router';
import { lastRepoPage } from '../home/last';
import { useKeyActions, say } from '../keys/registry';
import { paletteItems } from '../shell/CommandPalette';
import { pollUpdates } from '../shell/updates';
import { setPageTitle, useCrumbs, useSidebarContent } from '../shell/slots';
import { ClosedTable, Pager, PagerCompact } from './Closed';
import { dropRepoPages, type ListPage, listFocus, needsSync, type OpenPage, repoPages, reviewTime, type Row } from './data';
import {
  apiQuery,
  effortSort,
  type Filters,
  filtering,
  filterKey,
  filtersFrom,
  foldedStatuses,
  grouped,
  listHash,
  narrowing,
  noFilters,
  PAGE_SIZE,
  savedKey,
  shownStatuses,
  STATUS_KEYS,
  STATUS_NAME,
} from './filters';
import { BulkBar } from './BulkBar';
import { InboxTable, shownRows } from './InboxTable';
import { rememberInbox } from './queue';
import { navStore, RepoNav } from './RepoNav';
import { Chip, Toolbar } from './Toolbar';

// The state of a repository page. It lives in a ref and the page draws
// again on rerender, as the old page kept it in its closure: loads that
// answer late read and change it in place, and drop their answer when a
// later load started (seq).
interface State {
  f: Filters;
  pageNo: number;
  me: string;
  teams: string[];
  meError: string;
  saved: SavedFilter[];
  // picked is the name of the saved view the list showed last, to update it
  // with the filters changed since.
  picked: string | null;
  page: ListPage | null;
  stale: boolean;
  refreshing: boolean;
  error: string;
  // fallback are the tracked pull requests, shown when GitHub cannot list
  // the open ones.
  fallback: PR[] | null;
  naming: boolean;
  editing: { name: string; how: 'rename' | 'delete' } | null;
  saveError: string;
  focusKey: string | null;
  firstRow: boolean;
  loaded: boolean;
  seq: number;
  // pending is what the drawing of a page leaves for after it: where the
  // focus goes and the scroll.
  pending: { refreshed: boolean; held: string | null; restoreScroll: boolean } | null;
  // selected are the rows selected, by number, and anchor the one picked
  // last, where a Shift-click starts its range.
  selected: ReadonlySet<number>;
  anchor: number | null;
}

// showRepo lists a page of the open pull requests of a repository that pass
// the filters, as an inbox: in sections by review status, what needs you
// first, or as one list by the sort. It draws at once from memory when it
// was shown before, else as the server knows it without GitHub, then as
// GitHub has it now, and last it syncs the pull requests of the page that
// changed. Changing a filter reloads the list in place. A bare address, with
// no filters nor page, opens on the repository's default saved view. The nav
// on the left counts the sections and the saved views.
export function RepoPage({ route }: { route: Extract<Route, { name: 'repo' }> }) {
  const { owner, repo } = route;
  const key = `${owner}/${repo}`;
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const emoji = useEmoji();
  const repos = useRepos();
  const searchRef = useRef<QueryFieldHandle>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const st = useRef<State>(null!);
  if (!st.current) {
    st.current = {
      f: filtersFrom(route.query),
      pageNo: Number(route.query.get('page')) || 1,
      me: logins.get(key)?.login || '',
      teams: logins.get(key)?.teams || [],
      meError: '',
      saved: [],
      picked: null,
      page: null,
      stale: true,
      refreshing: false,
      error: '',
      fallback: null,
      naming: false,
      editing: null,
      saveError: '',
      focusKey: null,
      firstRow: false,
      loaded: false,
      seq: 0,
      pending: null,
      selected: new Set(),
      anchor: null,
    };
  }
  const s = st.current;
  const f = s.f;
  // The search box keeps what is typed apart from the filter it applies,
  // a quarter second after the typing stops.
  const [q, setQState] = useState(f.q);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [nameValue, setNameValue] = useState('');

  // litView is the saved view the list shows, if any: it is lit in the nav,
  // and the list is named after it.
  const litView = () => s.saved.find((v) => savedKey(v) === filterKey(s.f));

  // draw shows the page, the focus kept on the row it was on: the effect
  // after the drawing puts it back.
  const draw = (page: ListPage, refreshed = true, restoreScroll = false) => {
    const at = document.activeElement as HTMLElement | null;
    const held = at?.matches?.('[data-inbox] a.inbox-title:focus-visible') ? at.getAttribute('href') : null;
    s.page = page;
    // ]p and [p on a pull request opened from it walk this view.
    rememberInbox(owner, repo, s.f, page.data.prs);
    s.stale = false;
    s.refreshing = !refreshed;
    s.pending = { refreshed, held, restoreScroll };
    rerender();
  };

  const load = async (restoreScroll: boolean) => {
    s.loaded = true;
    const mine = ++s.seq;
    const current = () => live.current && mine === s.seq;
    // The query has what the page shows, the login and the sections, so a
    // page kept for one view is never drawn for another.
    const query = apiQuery(s.f, s.pageNo, s.me, s.teams);
    const pageKey = `${key}?${query}`;
    lastRepoPage.set(listHash(owner, repo, s.f, s.pageNo));
    s.error = '';
    const kept = repoPages.get(pageKey);
    if (kept) {
      draw(kept, false, restoreScroll);
    } else {
      s.stale = true;
      rerender();
      // GitHub can take seconds: draw at once what the server knows without
      // it. Which rows need a sync waits for GitHub's answer.
      const qs = new URLSearchParams(query);
      qs.set('offline', '1');
      const known = await api<OpenPage>(`/repos/${owner}/${repo}/open?${qs}`).catch(() => null);
      if (!current()) return;
      if (known) {
        known.failed = {};
        const rows = new Map<number, Row>(known.prs.map((p) => [p.number, { sum: p, tracked: p.tracked || null, sync: null }]));
        draw({ data: known, rows, scroll: 0 }, false, restoreScroll);
      }
    }

    let data: OpenPage;
    try {
      data = await api<OpenPage>(`/repos/${owner}/${repo}/open?${query}`);
    } catch (err) {
      if (!current()) return;
      s.stale = false;
      s.refreshing = false;
      if (s.page) {
        s.error = `Could not refresh the list from GitHub: ${(err as Error).message}`;
        rerender();
        return;
      }
      // Without GitHub the tracked pull requests are still on disk.
      s.error = (err as Error).message;
      const tracked = await api<PR[]>('/prs').catch(() => []);
      if (current()) {
        s.fallback = tracked.filter((p) => p.owner === owner && p.repo === repo);
        rerender();
      }
      return;
    }
    if (!current()) return;
    data.failed = {}; // the sync errors of the unestimated pull requests, by number
    const page: ListPage = {
      data,
      rows: new Map(data.prs.map((p) => [p.number, { sum: p, tracked: p.tracked || null, sync: needsSync(p) ? 'syncing' : null }])),
      scroll: s.page?.scroll ?? window.scrollY,
    };
    repoPages.set(pageKey, page);
    draw(page);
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
      const res = await api<{ prs: PR[]; errors: Record<string, string> }>(`/repos/${owner}/${repo}/sync`, { method: 'POST', body: { numbers } });
      for (const pr of res.prs) {
        const row = page.rows.get(pr.number);
        // A list sorted by effort placed a row by the estimate of the head
        // it had: one the sync moved takes its place on the next listing.
        const moved = effortSort(s.f) && Boolean(row?.tracked) && headOf(row!.tracked!) !== headOf(pr);
        relist ||= waiting.has(pr.number) || moved;
        if (row) Object.assign(row, { tracked: pr, sync: null });
        const i = data.closed.findIndex((c) => c.number === pr.number);
        if (i >= 0) data.closed[i] = pr;
      }
      for (const [n, msg] of Object.entries(res.errors || {})) {
        const row = page.rows.get(Number(n));
        if (row) row.sync = { error: msg };
        else if (waiting.has(Number(n))) data.failed[n] = msg;
      }
    } catch (err) {
      for (const [n, row] of page.rows) if (sent.has(n)) row.sync = { error: (err as Error).message };
      for (const n of waiting) if (sent.has(n)) data.failed[n] = (err as Error).message;
    }
    for (const row of page.rows.values()) if (row.sync === 'syncing') row.sync = null;
    if (!current()) return;
    draw(page);
    // A sync stores a pull request only with its estimate: list the page
    // again to place the ones it sized, and the rows it moved, until none of
    // those waiting is left or a sync sizes and moves none of them.
    if (relist) load(false);
  };

  const apply = (next: Filters) => {
    s.f = next;
    s.pageNo = 1;
    history.replaceState(null, '', listHash(owner, repo, s.f, s.pageNo));
    if (document.activeElement !== searchRef.current?.input) setQState(next.q);
    load(false);
  };

  // The page as it opens: who you are on GitHub, the saved views, then the
  // list. Who you are tells your own pull requests apart: the list waits a
  // second at most for it, and only while no login is known for the
  // repository; one that comes later lists the page again, once.
  useEffect(() => {
    live.current = true;
    const viewer = viewerOf(owner, repo).then((me) => {
      if (!live.current || s.me) return;
      if (me.login) [s.me, s.teams] = [me.login, me.teams || []];
      else s.meError = me.error || 'GitHub did not say';
      if (!s.loaded) return;
      if (s.me) load(false);
      else rerender();
    });
    (async () => {
      const [saved] = await Promise.all([
        api<SavedFilter[]>(`/repos/${owner}/${repo}/filters`).catch(() => [] as SavedFilter[]),
        s.me || Promise.race([viewer, new Promise((done) => setTimeout(done, 1000))]),
      ]);
      if (!live.current) return;
      s.saved = saved || [];
      const byDefault = !route.query.toString() && s.saved.find((v) => v.default);
      if (byDefault) {
        s.f = filtersFrom(new URLSearchParams(byDefault.query));
        setQState(s.f.q);
        history.replaceState(null, '', listHash(owner, repo, s.f, s.pageNo));
      }
      await load(true);
    })();
    return () => {
      live.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An address of this repository's list followed from a link (a pager, Show
  // all, a crumb) takes its filters, and a bare one the default view.
  useEffect(() => {
    const onHash = () => {
      const r = parseHash(location.hash);
      if (r.name !== 'repo' || r.owner !== owner || r.repo !== repo || !s.loaded) return;
      const bare = !r.query.toString();
      const byDefault = bare && s.saved.find((v) => v.default);
      s.f = byDefault ? filtersFrom(new URLSearchParams(byDefault.query)) : filtersFrom(r.query);
      s.pageNo = Number(r.query.get('page')) || 1;
      if (byDefault) history.replaceState(null, '', listHash(owner, repo, s.f, s.pageNo));
      setQState(s.f.q);
      load(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The scroll of the page is kept with it, for coming back.
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (s.page) s.page.scroll = window.scrollY;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After a page is drawn the focus stays on the row it was on; coming back
  // from a pull request it goes to that one's row. When that row left the
  // page, opened and so now up to date, or moved by a sync, the focus goes
  // to the row now in its place, and the command line says so. Opening a
  // pull request moves it only when it was updated or not opened yet, to
  // Not reviewed yet or Up to date, and only a view that lists that section
  // shows it there; any other one it took off the page left by a filter.
  useLayoutEffect(() => {
    const p = s.pending;
    if (!p) return;
    s.pending = null;
    const body = document.querySelector('[data-repo-body]');
    if (!body) return;
    if (p.restoreScroll && s.page) {
      window.scrollTo(0, s.page.scroll || 0);
      if (body.contains(document.activeElement)) (document.activeElement!.closest('[data-row]') || document.activeElement)!.scrollIntoView({ block: 'nearest' });
    }
    const { backTo, lastRow } = listFocus;
    // A section folded or unfolded takes the focus to its fold button.
    const folding = s.focusKey ? body.querySelector<HTMLElement>(`[data-key="${CSS.escape(s.focusKey)}"]`) : null;
    const back = backTo ? body.querySelector<HTMLElement>(`a.inbox-title[href="${CSS.escape(backTo)}"]`) : null;
    const cameFrom = backTo;
    const gone = !folding && (backTo && !back ? backTo === lastRow && backTo : p.held && !body.contains(document.activeElement) && p.held);
    listFocus.backTo = null;
    if (folding) {
      s.focusKey = null;
      folding.focus();
      folding.scrollIntoView({ block: 'nearest' });
    } else if (back) {
      back.focus({ preventScroll: true });
      back.closest('[data-row]')?.scrollIntoView({ block: 'nearest' });
    } else if (gone) {
      const opened = gone === cameFrom && listFocus.lastRowOpens && shownStatuses(s.f).includes(listFocus.lastRowOpens) && !s.f.updated;
      const rows = [...body.querySelectorAll<HTMLElement>('[data-inbox] a.inbox-title')];
      rows[Math.min(listFocus.lastRowIndex, rows.length - 1)]?.focus({ preventScroll: true });
      const n = gone.split('/').pop();
      say(opened ? `#${n} is now in ${STATUS_NAME[listFocus.lastRowOpens]}` : `#${n} left this page`);
    }
    // A list drawn before GitHub answered may lack the matches yet.
    if (s.firstRow && (toFirstRow() || p.refreshed)) s.firstRow = false;
  });

  const setSelected = (sel: ReadonlySet<number>, anchor: number | null) => {
    s.selected = sel;
    s.anchor = anchor;
    rerender();
  };
  // pickRow selects row n or clears it, or with shift every row from the
  // one picked last to it, selected or cleared as n was not or was.
  const pickRow = (n: number, shift: boolean) => {
    const numbers = s.page ? shownRows(s.page, s.f).map((r) => r.sum.number) : [];
    if (shift && s.anchor !== null) setSelected(ranged(s.selected, numbers, s.anchor, n, !s.selected.has(n)), n);
    else setSelected(toggled(s.selected, n), n);
  };
  const pickAll = () => {
    const numbers = s.page ? shownRows(s.page, s.f).map((r) => r.sum.number) : [];
    setSelected(coverage(s.selected, numbers) === 'all' ? new Set() : new Set(numbers), null);
  };

  const toFirstRow = () => {
    const a = document.querySelector<HTMLElement>('[data-repo-body] [data-inbox] a.inbox-title');
    a?.focus();
    return a;
  };

  // editSaved changes the saved views as the server has them now, so that
  // what another page saved meanwhile stays, and tells whether it stored the
  // change. One that fails says why, in the nav and next to the filters.
  // The list is asked for again, for the views' counts.
  const editSaved = async (change: (list: SavedFilter[]) => SavedFilter[]) => {
    try {
      const next = change(await api<SavedFilter[]>(`/repos/${owner}/${repo}/filters`));
      s.saved = await api<SavedFilter[]>(`/repos/${owner}/${repo}/filters`, { method: 'PUT', body: next });
      s.saveError = '';
      if (live.current) load(false);
      return true;
    } catch (err) {
      s.saveError = `Could not change the saved views: ${(err as Error).message}`;
      rerender();
      return false;
    }
  };
  const named = (name: string) => s.saved.find((v) => v.name.toLowerCase() === name.trim().toLowerCase());
  const startNaming = () => {
    s.naming = true;
    s.saveError = '';
    setNameValue('');
    rerender();
    requestAnimationFrame(() => nameRef.current?.focus());
  };
  // stopNaming closes the name box and gives the focus back to Save view….
  const stopNaming = () => {
    s.naming = false;
    s.saveError = '';
    rerender();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-key="save"]')?.focus());
  };
  const saveAs = async (name: string) => {
    const query = filterKey(s.f);
    const stored = await editSaved((list) => {
      const i = list.findIndex((v) => v.name.toLowerCase() === name.toLowerCase());
      return i < 0 ? [...list, { name, query }] : list.with(i, { ...list[i], query });
    });
    if (!live.current) return;
    if (stored) s.naming = false;
    rerender();
  };
  const update = async (name: string) => {
    const query = filterKey(s.f);
    await editSaved((list) => list.map((v) => (v.name === name ? { ...v, query } : v)));
  };
  const setDefault = (name: string, on: boolean) => editSaved((list) => list.map((v) => ({ ...v, default: on && v.name === name })));
  // write is :w. With a name it saves the filters as a view of that name,
  // and replaces the view of that name only with bang; without one it
  // updates the view picked last, as Update does, or opens the box that
  // names it.
  const write = async (name: string, bang: boolean) => {
    if (!filtering(s.f)) return say('No filters to save', true);
    const lit = litView();
    if (name) {
      const same = named(name);
      // One view is lit at most: these filters keep their name.
      if (lit && same !== lit) return say(`Already saved as “${lit.name}”`, true);
      if (same && same !== lit && !bang) return say(`A view named “${same.name}” exists: add ! to replace it`, true);
      await saveAs(name);
      return say(s.saveError || `Saved as “${same ? same.name : name}”`, Boolean(s.saveError));
    }
    if (lit) return say(`Saved as “${lit.name}” already`);
    const base = s.saved.find((v) => v.name === s.picked);
    if (base) {
      await update(base.name);
      return say(s.saveError || `Updated “${base.name}”`, Boolean(s.saveError));
    }
    startNaming();
  };

  // fold folds or unfolds the sections of statuses, the focus on the fold
  // button of the first.
  const fold = (statuses: string[], folded: boolean) => {
    const set = new Set(Array.isArray(prefs.get().folded) ? prefs.get().folded : []);
    for (const st of statuses) {
      if (folded) set.add(st);
      else set.delete(st);
    }
    setPref('folded', STATUS_KEYS.filter((x) => set.has(x)));
    const counts = s.page?.data.counts || {};
    const first = statuses.find((x) => counts[x] > 0) || statuses[0];
    s.pageNo = 1;
    s.focusKey = `sec:${first}`;
    history.replaceState(null, '', listHash(owner, repo, s.f, s.pageNo));
    load(false);
  };
  // foldable tells whether the list has sections to fold, and says why not.
  const foldable = () => {
    if (prefs.get().flat) say('Sections show with Group by status', true);
    else if (shownStatuses(s.f).length < 2) say('Only one section is shown', true);
    else return true;
    return false;
  };
  const foldStatus = (status: string | undefined, how: 'a' | 'o' | 'c') => {
    if (!foldable() || !status) return;
    const folded = foldedStatuses(s.f).has(status);
    if (how === 'a' || (how === 'o') === folded) fold([status], !folded);
  };

  // pick keeps a label or author ('keep'), leaves it out ('leave') or stops
  // filtering by it (''): no name is both kept and left out.
  const pick = (keep: 'labels' | 'authors', leave: 'notLabels' | 'notAuthors') => (name: string, how: 'keep' | 'leave' | '') => {
    const without = (names: string[]) => names.filter((n) => n !== name);
    apply({
      ...s.f,
      [keep]: [...without(s.f[keep]), ...(how === 'keep' ? [name] : [])],
      [leave]: [...without(s.f[leave]), ...(how === 'leave' ? [name] : [])],
    });
  };
  const pickLabel = pick('labels', 'notLabels');
  const pickAuthor = pick('authors', 'notAuthors');
  const toggleLabel = (name: string) => pickLabel(name, s.f.labels.includes(name) ? '' : 'keep');

  const setQ = (text: string) => {
    setQState(text);
    s.firstRow = false;
    clearTimeout(typing.current);
    typing.current = setTimeout(() => apply({ ...s.f, q: text.trim() }), 250);
  };
  // Enter goes from the box to the first pull request the list shows, once
  // it shows the ones that match; typing again stays in the box.
  const onEnter = () => {
    clearTimeout(typing.current);
    if (q.trim() === s.f.q) {
      toFirstRow();
      return;
    }
    s.firstRow = true;
    apply({ ...s.f, q: q.trim() });
  };

  // showClosed opens the closed pull requests under the list and goes there.
  const showClosed = () => {
    setPref('closedOpen', true);
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLElement>('[data-closed]');
      box?.scrollIntoView({ block: 'start' });
      box?.querySelector<HTMLElement>('[data-key="closed"]')?.focus({ preventScroll: true });
    });
  };

  const unwatch = async () => {
    if (!confirm(`Stop watching ${key}? dejadiff forgets its tracked pull requests, review marks and review comments not posted yet; its saved views stay.`)) return;
    try {
      await api(`/repos/${owner}/${repo}`, { method: 'DELETE' });
      lastRepoPage.set(null);
      dropRepoPages(owner, repo);
      await refreshRepos();
      location.hash = '#/';
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  // The saved view the list shows is lit; after a change to the filters of
  // the one picked last, Update puts the change in it. Filters saved
  // already need no name.
  const lit = litView();
  if (lit) s.picked = lit.name;
  else if (!filtering(f)) s.picked = null;
  if (lit || !filtering(f)) s.naming = false;
  const base = !lit ? s.saved.find((v) => v.name === s.picked) : undefined;
  const data = s.page?.data || null;

  // The sidebar draws from navStore, set each time the page draws.
  useSidebarContent(<RepoNav />, [owner, repo]);
  useEffect(() => {
    navStore.set({
      owner,
      repo,
      f: s.f,
      counts: data?.counts || null,
      times: data,
      open: data?.open ?? null,
      me: s.me,
      meError: s.meError,
      saved: s.saved,
      savedCounts: data?.savedCounts || {},
      lit,
      closed: data?.closed.length || 0,
      saveError: s.saveError,
      editing: s.editing,
      apply,
      setDefault,
      startEditing: (name, how) => {
        s.editing = { name, how };
        s.saveError = '';
        rerender();
      },
      stopEditing: () => {
        const was = s.editing;
        s.editing = null;
        rerender();
        if (was) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-name="${CSS.escape(was.name)}"] [data-act="${was.how}"]`)?.focus());
      },
      rename: async (name, to) => {
        if (!to || to === name) {
          s.editing = null;
          rerender();
          return null;
        }
        const taken = s.saved.find((v) => v.name !== name && v.name.toLowerCase() === to.toLowerCase());
        if (taken) return `${key} has a view named “${taken.name}” already`;
        const stored = await editSaved((list) => list.map((v) => (v.name === name ? { ...v, name: to } : v)));
        if (stored) {
          s.editing = null;
          if (s.picked === name) s.picked = to;
          rerender();
        }
        return null;
      },
      remove: async (name) => {
        const stored = await editSaved((list) => list.filter((v) => v.name !== name));
        if (stored) {
          s.editing = null;
          rerender();
        }
      },
      showClosed,
    });
  });
  useEffect(() => () => navStore.set(null), []);

  useCrumbs([
    { label: owner, mono: true },
    {
      label: repo,
      href: `#/r/${owner}/${repo}`,
      mono: true,
      menu: (repos || []).map((r) => ({ label: `${r.owner}/${r.repo}`, href: `#/r/${r.owner}/${r.repo}`, active: r.owner === owner && r.repo === repo })),
    },
  ], [owner, repo, repos]);
  useEffect(() => setPageTitle(`${key} · dejadiff`), [key]);

  // The palette offers the pull requests of the page.
  useEffect(() => {
    if (!data) return;
    paletteItems.set(data.prs.map((p) => ({
      id: `${key}#${p.number}`,
      label: p.title,
      hint: `#${p.number}`,
      href: `#/pr/${owner}/${repo}/${p.number}`,
      group: `Open pull requests of ${key}`,
      keywords: [p.author, String(p.number)],
    })));
  }, [data, key, owner, repo]);
  useEffect(() => () => paletteItems.set([]), []);

  // :set idle=N lists the page again, since the server marks the idle rows
  // and is:stale keeps them by it.
  const idle = usePref('idleDays');
  const idleListed = useRef(idle);
  useEffect(() => {
    if (idleListed.current === idle) return;
    idleListed.current = idle;
    if (s.loaded) load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idle]);

  useKeyActions({
    fold: (how) => {
      // In the sidebar, za folds the sidebar away and back.
      const at = document.activeElement;
      if (at?.closest('[data-slot="sidebar"], [data-pane="side"]')) {
        const open = !prefs.get().sidebarHidden;
        if (how === 'a' || (how === 'o') !== open) {
          setPref('sidebarHidden', open);
          if (open) toFirstRow();
        }
        return;
      }
      foldStatus(at?.closest<HTMLElement>('[data-status]')?.dataset.status, how);
    },
    foldAll: (open) => {
      if (foldable()) fold(shownStatuses(s.f), !open);
    },
    pageTo: (rel) => {
      const to = s.pageNo + (rel === 'next' ? 1 : -1);
      if (!data || to < 1 || to > data.pages || grouped(s.f)) {
        say(rel === 'next' ? 'This is the last page' : 'This is the first page', true);
        return;
      }
      location.hash = listHash(owner, repo, s.f, to);
    },
    search: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
    tab: (nth, dir) => {
      const list = repos || [];
      if (list.length < 2) {
        say(list.length ? 'Only one repository is watched' : 'No repository is watched', true);
        return;
      }
      const on = Math.max(0, list.findIndex((r) => r.owner === owner && r.repo === repo));
      const to = list[nth ? Math.min(nth, list.length) - 1 : (((on + dir) % list.length) + list.length) % list.length];
      location.hash = `#/r/${to.owner}/${to.repo}`;
    },
    write,
    select: () => {
      const row = document.activeElement?.closest<HTMLElement>('[data-repo-body] [data-inbox] [data-row]');
      if (!row) {
        say('Put the cursor on a pull request to select it', true);
        return;
      }
      pickRow(Number(row.dataset.row), false);
    },
    escape: () => {
      if (!s.selected.size) return false;
      setSelected(new Set(), null);
      return true;
    },
    item: (n) => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-repo-body] [data-nav-item]')];
      const row = rows[Math.min(n, rows.length) - 1];
      row?.focus();
      row?.scrollIntoView({ block: 'nearest' });
    },
  });

  // The selection keeps only the rows still shown, as the list is sorted,
  // filtered, folded or paged.
  const shown = s.page ? shownRows(s.page, f) : [];
  const shownNumbers = shown.map((r) => r.sum.number);
  s.selected = kept(s.selected, shownNumbers);
  const selectedRows = shown.filter((r) => s.selected.has(r.sum.number));

  const heading = lit ? lit.name : f.statuses.length > 1 ? 'Filtered' : STATUS_NAME[f.statuses[0]] || 'All open';
  const total = (statuses: string[]) => statuses.reduce((n, x) => n + (data?.counts?.[x] || 0), 0);
  const folded = [...foldedStatuses(f)];
  const inFolded = data ? total(folded) : 0;
  // The list not in sections says its review time in its head.
  const flatTime = grouped(f) ? null : reviewTime(data, shownStatuses(f));
  const failed = data ? Object.keys(data.failed || {}).length : 0;
  const known = new Map((data?.labels || []).map((l) => [l.name, l]));

  return (
    <div data-pane="main" className="mx-auto w-full max-w-[1400px] px-4 py-4 sm:px-6 lg:px-8">
      {/* One line: the view's name and its counts. The repository is in the
          breadcrumb above, so the page does not say it again. */}
      <header className="mb-3 flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1 className="truncate text-lg font-semibold tracking-tight">{data || s.fallback ? heading : s.error ? key : heading}</h1>
          <p className="text-sm text-muted-foreground">
            {data ? (
              <>
                {narrowing(f) ? `${num(total(shownStatuses(f)))} of ${num(data.open)} open` : `${num(data.open)} open`}
                {flatTime && <span data-time title={flatTime.title}> · {flatTime.text}</span>}
                {inFolded > 0 && (
                  <span title={`In the folded sections, which the list leaves out: ${folded.map((x) => STATUS_NAME[x]).join(', ')}`}> · {num(inFolded)} folded</span>
                )}
                {data.unestimated.length > 0 && (
                  <span
                    title={[f.effort.length > 0
                      ? 'dejadiff has no review effort estimate for them yet: the page syncs them, then lists the ones that match'
                      : 'dejadiff has no review effort estimate for them yet: they come last while the page syncs them, then take their place',
                    ...Object.entries(data.failed || {}).map(([n, msg]) => `#${n}: ${msg}`)].join('\n')}
                  >
                    {' '}· {num(data.unestimated.length)} not estimated yet
                    {failed > 0 && <span className="text-danger">, {failed} failed to sync</span>}
                  </span>
                )}
              </>
            ) : (
              'Loading the open pull requests…'
            )}
          </p>
        </div>
        {data && <PagerCompact owner={owner} repo={repo} data={data} f={f} />}
        {/* While a list drawn before GitHub answered waits for it, the ⋯
            button says so by a dot, as a pull request's does while it syncs. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              data-key="actions"
              className="relative"
              title={s.refreshing ? 'More actions; refreshing from GitHub' : 'More actions'}
              aria-label={s.refreshing ? 'More actions, refreshing from GitHub' : 'More actions'}
            >
              <Ellipsis />
              {s.refreshing && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 animate-pulse rounded-full bg-info" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem
              data-key="clone"
              title="The folder of your own clone of this repository, for Open in editor on the lines of its pull requests"
              onSelect={() => cloneDialog.set({ owner, repo })}
            >
              <FolderGit2 />
              Local clone…
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              data-key="unwatch"
              title="Forget the tracked pull requests of this repository; its local mirror and saved views stay on disk"
              onSelect={unwatch}
            >
              <EyeOff />
              Stop watching {key}…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {data && (
        <div className="space-y-2">
          <Toolbar
            f={f}
            q={q}
            setQ={setQ}
            onEnter={onEnter}
            data={data}
            apply={apply}
            pickLabel={pickLabel}
            pickAuthor={pickAuthor}
            regroup={() => {
              s.pageNo = 1;
              history.replaceState(null, '', listHash(owner, repo, s.f, s.pageNo));
              load(false);
            }}
            searchRef={searchRef}
          />
          {filtering(f) && (
            <div className="flex flex-wrap items-center gap-2">
              {f.statuses.map((x) => (
                <Chip key={x} title={`Stop filtering by ${STATUS_NAME[x]}`} onClick={() => apply({ ...f, statuses: f.statuses.filter((y) => y !== x) })}>
                  {STATUS_NAME[x]}
                </Chip>
              ))}
              {f.labels.map((name) => (
                <LabelChip key={`l:${name}`} label={known.get(name) || { name, color: '' }} remove title={`Stop filtering by ${labelName(name, emoji)}`} onClick={() => pickLabel(name, '')} className="h-6" />
              ))}
              {f.notLabels.map((name) => (
                <LabelChip key={`nl:${name}`} label={known.get(name) || { name, color: '' }} prefix="not" remove title={`Stop leaving out ${labelName(name, emoji)}`} onClick={() => pickLabel(name, '')} className="h-6" />
              ))}
              {f.authors.map((name) => (
                <Chip key={`a:${name}`} title={`Stop filtering by ${name}`} onClick={() => pickAuthor(name, '')}>
                  <span className="text-muted-foreground">by</span> {name}
                </Chip>
              ))}
              {f.notAuthors.map((name) => (
                <Chip key={`na:${name}`} title={`Stop leaving out ${name}`} onClick={() => pickAuthor(name, '')}>
                  <span className="text-muted-foreground">not by</span> {name}
                </Chip>
              ))}
              {!lit && !s.naming && (
                <Button variant="link" size="xs" className="text-highlight-text" data-key="save" title={`Name these filters and keep them as a view of ${key}`} onClick={startNaming}>
                  Save view…
                </Button>
              )}
              {!lit && s.naming && (
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    const name = nameValue.trim();
                    if (!name) {
                      nameRef.current?.setCustomValidity('Give this view a name');
                      nameRef.current?.reportValidity();
                      return;
                    }
                    saveAs(name);
                  }}
                >
                  <input
                    ref={nameRef}
                    value={nameValue}
                    required
                    maxLength={100}
                    placeholder="Name this view"
                    aria-label="Name of the view"
                    onChange={(e) => {
                      e.currentTarget.setCustomValidity('');
                      setNameValue(e.target.value);
                    }}
                    onKeyDown={(e) => e.key === 'Escape' && stopNaming()}
                    className="h-7 w-44 rounded-md border bg-background px-2 text-sm outline-none focus:border-ring dark:bg-input/30"
                  />
                  {(() => {
                    const same = named(nameValue);
                    return (
                      <Button type="submit" size="xs" title={same ? `Replace the filters of “${same.name}” with these` : `Keep these filters as a view of ${key}`}>
                        {same ? 'Replace' : 'Save'}
                      </Button>
                    );
                  })()}
                  <Button type="button" variant="ghost" size="xs" onClick={stopNaming}>Cancel</Button>
                </form>
              )}
              {base && (
                <Button variant="link" size="xs" className="text-highlight-text" data-key="update" title={`Save the filters set now in “${base.name}”`} onClick={() => update(base.name)}>
                  Update “{base.name}”
                </Button>
              )}
              {(s.naming || base) && s.saveError && <span role="alert" className="text-xs text-danger">{s.saveError}</span>}
              <Button variant="link" size="xs" className="text-muted-foreground" data-key="clear" onClick={() => {
                setQState('');
                apply(noFilters());
              }}>
                Clear filters
              </Button>
            </div>
          )}
        </div>
      )}

      <div data-repo-body className={cn('mt-3 transition-opacity', s.stale && data && 'opacity-60')}>
        {s.error && (
          <div role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">{s.error}</div>
        )}
        {s.page ? (
          <>
            {selectedRows.length > 0 && (
              <BulkBar
                owner={owner}
                repo={repo}
                rows={selectedRows}
                onClear={() => setSelected(new Set(), null)}
                onDone={() => {
                  load(false);
                  pollUpdates();
                }}
              />
            )}
            <InboxTable
              owner={owner}
              repo={repo}
              page={s.page}
              f={f}
              me={s.me}
              meError={s.meError}
              onLabel={toggleLabel}
              onFold={(x) => foldStatus(x, 'a')}
              onSnoozed={() => {
                load(false);
                pollUpdates();
              }}
              sel={s.selected}
              onPick={pickRow}
              onAll={pickAll}
            />
            <Pager owner={owner} repo={repo} data={s.page.data} f={f} />
            <ClosedTable closed={s.page.data.closed} title="Closed, still tracked" folds onRemoved={() => load(false)} />
          </>
        ) : s.fallback ? (
          <ClosedTable closed={s.fallback} title="Tracked pull requests" folds={false} onRemoved={() => load(false)} />
        ) : (
          !s.error && <LoadingRows />
        )}
      </div>
    </div>
  );
}

function LoadingRows() {
  return (
    <div aria-label="Loading the open pull requests" className="overflow-hidden rounded-xl border bg-card">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0">
          <Skeleton className="size-4 rounded-full" />
          <Skeleton className="size-7 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-3 w-16" />
        </div>
      ))}
    </div>
  );
}
