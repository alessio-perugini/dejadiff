import { ago } from '@/lib/format';
import type { Blocker } from '@/lib/blocker';
import { headOf } from '@/lib/pr';
import { estimated, totalTime } from '@/lib/effort';
import { plural } from '@/lib/format';
import type { JiraLink, Label, PR, PRSummary } from '@/lib/types';
import { parseHash } from '@/lib/router';

// The shapes of a listing, /api/repos/{owner}/{repo}/open (openPage in
// server.go).

export interface StackEntry {
  number: number;
  title: string;
  author?: string;
  draft?: boolean;
}

export interface OpenRow extends PRSummary {
  tracked?: PR;
  stackedOn?: number;
  stack?: StackEntry[];
  status: string;
  asks?: string;
  // when GitHub last asked that review, if a review request says.
  askedAt?: string;
  // no activity for the idle days or more (idleDays in filters.ts), by
  // updatedAt; never a draft or a snoozed one.
  stale?: boolean;
  // the Jira tickets its title and head branch name.
  jira?: JiraLink[];
  // what comes next for one of yours, when GitHub listed it.
  blocker?: Blocker;
}

export interface LabelCount extends Label {
  count: number;
}

export interface OpenPage {
  page: number;
  pages: number;
  total: number;
  open: number;
  prs: OpenRow[];
  counts: Record<string, number>;
  // the review time of the pull requests counts counts, by status, and how
  // many of them it leaves out, which have no estimate yet.
  minutes: Record<string, number>;
  noEstimate: Record<string, number>;
  savedCounts: Record<string, number>;
  closed: PR[];
  labels: LabelCount[];
  authors: string[];
  unestimated: number[];
  // the sync errors of the unestimated pull requests, by number, which the
  // page adds.
  failed: Record<string, string>;
}

// reviewTime is the summed review time of the pull requests of statuses, as
// a page of the list counts them, and its title, which says how many it left
// out; null when none of them has any.
export function reviewTime(data: Pick<OpenPage, 'minutes' | 'noEstimate'> | null | undefined, statuses: readonly string[]) {
  const sum = (m?: Record<string, number>) => statuses.reduce((n, s) => n + (m?.[s] || 0), 0);
  const minutes = sum(data?.minutes);
  if (!minutes) return null;
  const left = sum(data?.noEstimate);
  return {
    text: totalTime(minutes),
    title: [`${totalTime(minutes)} to review: the review effort of the rows, summed`,
      left > 0 && `Left out ${plural(left, 'pull request')} with no estimate yet`].filter(Boolean).join('\n'),
  };
}

export type Sync = null | 'syncing' | { error: string };

export interface Row {
  sum: OpenRow;
  tracked: PR | null;
  sync: Sync;
  // seenNow is set on the row of a pull request opened since the list was drawn.
  seenNow?: boolean;
}

// ListPage is a page of the list as shown: its data and its rows, which a
// sync updates in place, and where it was scrolled to.
export interface ListPage {
  data: OpenPage;
  rows: Map<number, Row>;
  scroll: number;
}

// repoPages keeps every repository page shown, so coming back to one renders
// it at once, where it was scrolled to, while a refresh from GitHub runs.
export const repoPages = new Map<string, ListPage>();

export const dropRepoPages = (owner: string, repo: string) => {
  for (const k of repoPages.keys()) if (k.startsWith(`${owner}/${repo}?`)) repoPages.delete(k);
};

// needsSync tells whether a pull request as GitHub lists it, with what
// dejadiff tracked of it, needs a sync: it is new, moved, failed last time,
// has no review effort estimate yet or has a review of the user that moves
// the reviewed mark.
export const needsSync = (p: OpenRow) => !p.tracked || Boolean(p.tracked.syncError) || headOf(p.tracked) !== p.headOid
  || p.tracked.forcePushes !== p.forcePushes || p.tracked.baseRef !== p.baseRef || !estimated(p.tracked) || takesReview(p.tracked, p.review);

// takesReview tells whether review, the commit of the user's latest review
// on GitHub that approved or requested changes, is a revision after the one
// marked reviewed, where a sync moves the mark: reviewMark on the server.
export function takesReview(tracked: PR, review?: string) {
  const revs = tracked.revisions || [];
  const i = review ? revs.findLastIndex((r) => r.sha === review && !r.missing) : -1;
  return i > revs.findLastIndex((r) => r.sha === tracked.reviewed);
}

// seenState tells how a pull request stands since the user last opened it:
// 'updated' when its branch got pushed to since, 'seen' when it did not and
// 'unopened' when it was never opened. head and forcePushes are the branch
// as last known.
export function seenState(tracked: PR | null | undefined, head: string, forcePushes: number) {
  const seen = tracked?.seen;
  if (!seen) return 'unopened';
  return seen.head !== head || seen.forcePushes !== forcePushes ? 'updated' : 'seen';
}

export function seenTitle(tracked: PR | null | undefined, seen: string) {
  if (seen === 'updated') return `Pushed to since you opened it ${ago(tracked!.seen!.at)}`;
  if (seen === 'seen') return `You opened it ${ago(tracked!.seen!.at)}, nothing pushed since`;
  return 'Not opened yet';
}

// opensTo is the section opening a pull request moves it to from the one
// the server said, or '' when it stays: one never reviewed waits for its
// review, one reviewed at the head is up to date (prStatus in server.go).
export const opensTo = (sum: OpenRow, tracked: PR | null | undefined) =>
  (['updated', 'unopened'].includes(sum.status) ? (tracked?.reviewed ? 'seen' : 'unreviewed') : '');

// Where the focus was in the list, so that coming back to it finds the row
// again: backTo is the address of the pull request the reader comes back
// from, set as the address leaves a pull request for anything else; lastRow
// the address of the row the focus was on last, lastRowIndex its place
// among the rows, where the focus goes when the row left, and lastRowOpens
// the section opening it moves it to, if any.
export const listFocus = {
  backTo: null as string | null,
  lastRow: null as string | null,
  lastRowIndex: 0,
  lastRowOpens: '',
};

let lastHash = location.hash;
window.addEventListener('hashchange', () => {
  const was = parseHash(lastHash);
  const now = parseHash(location.hash);
  if (was.name === 'pr' && now.name !== 'pr') listFocus.backTo = `#/pr/${was.owner}/${was.repo}/${was.number}`;
  lastHash = location.hash;
}, true);
