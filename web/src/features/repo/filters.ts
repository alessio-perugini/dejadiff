import { EFFORT_LEVELS } from '@/lib/effort';
import { prefs } from '@/lib/prefs';

// SORTS order the list, like GitHub's sorts. The first, the order the
// server lists in, is the default the address leaves out. Newest and Oldest
// go by number, which follows creation; the effort ones put the pull
// requests without a level last either way, and the waiting ones those
// whose review GitHub does not ask of you or your team.
export const SORTS = [['', 'Recently updated'], ['updated-asc', 'Least recently updated'], ['created-desc', 'Newest'],
  ['created-asc', 'Oldest'], ['effort-asc', 'Least effort'], ['effort-desc', 'Most effort'],
  ['asked-asc', 'Waiting longest'], ['asked-desc', 'Waiting shortest']] as const;
const SORT_KEYS = new Set<string>(SORTS.map(([key]) => key));

// STATUSES are the sections of the list, in their order, what needs you
// first, the reviews GitHub asks of you, then of your teams, the snoozed
// ones last: each open pull request's status, which the server tells
// (prStatus in server.go), with the section's name and why a pull request
// is in it.
export const STATUSES = [
  ['review', 'Needs your review', 'GitHub asks your review'],
  ['team', "Needs your teams' review", 'GitHub asks the review of a team you are in'],
  ['changed', 'Changed since your review', 'pushed after the revision you marked reviewed'],
  ['updated', 'Updated since you looked', 'pushed since you last opened them'],
  ['unopened', 'Not opened yet', 'you have not opened these here'],
  ['unreviewed', 'Not reviewed yet', 'opened, but no revision reviewed, here or on GitHub'],
  ['seen', 'Up to date', 'nothing pushed since you last reviewed them'],
  ['mine', 'Your pull requests', 'opened by you'],
  ['draft', 'Drafts', 'drafts by others, whatever their state'],
  ['snoozed', 'Snoozed', 'out of the way until their next push, a date, passing checks or an approval'],
] as const;
export type Status = (typeof STATUSES)[number][0];
export const STATUS_KEYS: Status[] = STATUSES.map(([key]) => key);
export const STATUS_NAME = Object.fromEntries(STATUSES.map(([key, name]) => [key, name])) as Record<string, string>;
const STATUS_WHY = Object.fromEntries(STATUSES.map(([key, , why]) => [key, why])) as Record<string, string>;
// UNREAD are the statuses whose rows wait for you, in the text colour.
export const UNREAD = new Set(['review', 'team', 'changed', 'updated', 'unopened', 'unreviewed']);
// STATUS_TONE is the colour of a status's dot in the nav and the sections.
export const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'muted' | 'violet'> = {
  review: 'danger',
  team: 'warning',
  changed: 'violet',
  updated: 'info',
  unopened: 'info',
  unreviewed: 'muted',
  seen: 'success',
  mine: 'muted',
  draft: 'muted',
  snoozed: 'muted',
};
export const PAGE_SIZE = 25; // rows of a page of the list, the server's PageSize

// DECISIONS are the review decisions the list filters by, as the address and
// the review: qualifier name them (reviewDecisions in query.go).
export const DECISIONS = [['', 'Any decision'], ['approved', 'Approved'], ['changes_requested', 'Changes requested']] as const;
const DECISION_KEYS = new Set<string>(DECISIONS.map(([key]) => key));

export const statusWhy = (s: string, me: string) => (s === 'mine' && me ? `opened by you, @${me}` : STATUS_WHY[s]);

// statusEmpty is what the list says when the section of status s, shown
// alone, has no pull request.
export const statusEmpty = (s: string) => ({
  review: 'No open pull request asks your review.',
  team: 'No open pull request asks the review of a team you are in.',
  mine: 'None of the open pull requests is yours.',
  draft: 'No pull request by someone else is a draft.',
} as Record<string, string>)[s] || `No pull request is ${STATUS_NAME[s].toLowerCase()}.`;

// The filters keep pull requests with every label of labels and none of
// notLabels, by one of authors, when any, and none of notAuthors, with
// effort, at one of those review effort levels: of the latest revision, or
// with sinceReview of what changed since the one marked reviewed, which the
// effort sorts go by too, with statuses, of one of those, with decision,
// of that review decision, and with failing and conflicts, whose checks fail
// and that conflict with their base. sort is one of SORTS.
export interface Filters {
  q: string;
  labels: string[];
  notLabels: string[];
  authors: string[];
  notAuthors: string[];
  draft: '' | 'ready' | 'draft' | string;
  effort: string[];
  sinceReview: boolean;
  forced: boolean;
  updated: boolean;
  unreviewed: boolean;
  decision: string;
  failing: boolean;
  conflicts: boolean;
  waiting: boolean;
  stale: boolean;
  statuses: string[];
  sort: string;
}

export const effortSort = (f: Filters) => f.sort.startsWith('effort');

// shownStatuses are the sections the list shows: the statuses picked, else
// all of them, in section order.
export const shownStatuses = (f: Filters): string[] => (f.statuses.length ? f.statuses : STATUS_KEYS);

// foldedStatuses are the sections shown that are folded: grouped by status
// only, and never a section shown alone.
export function foldedStatuses(f: Filters) {
  const shown = shownStatuses(f);
  const p = prefs.get();
  if (p.flat || shown.length < 2) return new Set<string>();
  const folded = new Set(Array.isArray(p.folded) ? p.folded : []);
  return new Set(shown.filter((s) => folded.has(s)));
}

// grouped tells whether the list comes in sections by status: grouped, with
// two sections shown or more. Its one page has the first rows of each
// section, the server's SectionRows, so every section shows however long
// the ones before it; a section alone pages through all of its rows.
export const grouped = (f: Filters) => !prefs.get().flat && shownStatuses(f).length > 1;

// idleDays is how many days without activity make a pull request idle, the
// preference, which the server takes as idle with every list it answers: it
// marks the idle rows and keeps them for is:stale. It stays out of the
// address and saved views, like the login.
export const idleDays = () => {
  const n = Number(prefs.get().idleDays);
  return Number.isInteger(n) && n >= 0 ? n : 7;
};

// apiQuery is the query the page asks the server for a page of the list
// with: the filters, the login that tells your own pull requests, your
// teams, which tell the reviews asked of them, and, in sections by status,
// the sections not folded. With every section folded it asks for status
// "none", which keeps no pull request, for the counts.
export function apiQuery(f: Filters, pageNo: number, me: string, teams: string[]) {
  const qs = filterParams(f, pageNo);
  qs.set('idle', String(idleDays()));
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

export function filtersFrom(q: URLSearchParams): Filters {
  const sort = q.get('sort') || '';
  const decision = q.get('decision') || '';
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
    decision: DECISION_KEYS.has(decision) ? decision : '',
    failing: q.get('failing') === '1',
    conflicts: q.get('conflicts') === '1',
    waiting: q.get('waiting') === '1',
    stale: q.get('stale') === '1',
    statuses: STATUS_KEYS.filter((s) => q.getAll('status').includes(s)),
    sort: SORT_KEYS.has(sort) ? sort : '',
  };
}

export const noFilters = () => filtersFrom(new URLSearchParams());

// filterParams writes the filters in one order, lists sorted, so the same
// filters always make the same query: saved views are told apart by it.
export function filterParams(f: Filters, pageNo: number) {
  const qs = new URLSearchParams();
  const each = (key: string, values: string[]) => {
    for (const v of [...values].sort()) qs.append(key, v);
  };
  if (pageNo > 1) qs.set('page', String(pageNo));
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
  if (f.decision) qs.set('decision', f.decision);
  if (f.failing) qs.set('failing', '1');
  if (f.conflicts) qs.set('conflicts', '1');
  if (f.waiting) qs.set('waiting', '1');
  if (f.stale) qs.set('stale', '1');
  for (const s of STATUS_KEYS) if (f.statuses.includes(s)) qs.append('status', s);
  if (f.sort) qs.set('sort', f.sort);
  return qs;
}

// A sort goes in the address and in saved views like a filter, and Clear
// filters drops it, as on GitHub; narrowing tells whether anything but the
// sort leaves pull requests out.
export const filterKey = (f: Filters) => filterParams(f, 1).toString();
export const narrowing = (f: Filters) => filterKey({ ...f, sort: '' }) !== '';
export const savedKey = (s: { query: string }) => filterKey(filtersFrom(new URLSearchParams(s.query)));
export const filtering = (f: Filters) => filterKey(f) !== '';

// listHash is the address of a page of the list. It always has a query,
// all=1 when nothing filters, since a bare address opens the repository on
// its default saved view.
export function listHash(owner: string, repo: string, f: Filters, pageNo: number) {
  return `#/r/${owner}/${repo}?${filterParams(f, pageNo).toString() || 'all=1'}`;
}
