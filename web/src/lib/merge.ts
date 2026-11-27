// What a pull request offers to land it, from what GitHub lets the user do
// now: landing.ts makes the writes, which LandingDialog asks for first.

export type MergeMethod = 'MERGE' | 'SQUASH' | 'REBASE';
export type UpdateMethod = 'MERGE' | 'REBASE';

// MergeState is what GitHub lets the user do to land a pull request now
// (MergeState in merge.go). status is GitHub's mergeStateStatus.
export interface MergeState {
  state: string;
  draft?: boolean;
  head: string;
  base: string;
  mergeable: string;
  status: string;
  methods: MergeMethod[];
  default?: MergeMethod;
  canUpdate?: boolean;
  canAutoMerge?: boolean;
  autoMerge?: MergeMethod;
}

export const MERGE_WORDS: Record<MergeMethod, [string, string]> = {
  MERGE: ['Create a merge commit', 'All its commits go onto the base with a merge commit'],
  SQUASH: ['Squash and merge', 'Its commits go onto the base as one commit'],
  REBASE: ['Rebase and merge', 'Its commits go onto the base one by one, rebased'],
};

export const UPDATE_WORDS: Record<UpdateMethod, [string, string]> = {
  MERGE: ['Update with a merge commit', 'Merges the base into the branch'],
  REBASE: ['Update with a rebase', 'Rebases the branch onto the base: dejadiff shows it as a new revision'],
};

// MergeOffer is what a pull request offers to land it: merge it now,
// turn on auto-merge, or neither, and why in words.
export interface MergeOffer {
  action: 'merge' | 'auto' | null;
  note: string;
}

// READY are the merge states GitHub merges in now: all clear, checks that
// are not required failing, or hooks to run.
const READY = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS']);
// WAITING are the ones auto-merge waits out: reviews or checks required, or
// a base that moved on when the branch must be up to date.
const WAITING = new Set(['BLOCKED', 'BEHIND']);

// mergeOffer says what a pull request offers to land it: Merge when GitHub
// says it can be merged, Enable auto-merge when it waits on reviews or
// checks and auto-merge can be turned on, else neither and why.
export function mergeOffer(s: MergeState): MergeOffer {
  const method = s.autoMerge && MERGE_WORDS[s.autoMerge][0].toLowerCase();
  if (s.state !== 'OPEN') return { action: null, note: `It is ${s.state.toLowerCase()}.` };
  if (s.draft || s.status === 'DRAFT') return { action: null, note: 'A draft cannot be merged: mark it ready for review on GitHub first.' };
  if (s.autoMerge) return { action: null, note: `Auto-merge is on (${method}): GitHub merges it once its reviews and checks let it.` };
  if (s.methods.length === 0) return { action: null, note: 'The repository allows no merge method.' };
  if (READY.has(s.status)) {
    return { action: 'merge', note: s.status === 'UNSTABLE' ? 'Checks that are not required fail.' : '' };
  }
  if (WAITING.has(s.status) && s.canAutoMerge) {
    return {
      action: 'auto',
      note: s.status === 'BEHIND' ? 'The base has moved on, and the branch must be up to date first.' : 'GitHub waits on required reviews or checks.',
    };
  }
  switch (s.status) {
    case 'DIRTY':
      return { action: null, note: `It conflicts with ${s.base}: resolve them first.` };
    case 'BEHIND':
      return { action: null, note: `The base has moved on: update the branch with ${s.base} first.` };
    case 'BLOCKED':
      return { action: null, note: 'GitHub waits on required reviews or checks, and auto-merge is off for the repository or for you.' };
  }
  return { action: null, note: 'GitHub is still working out whether it can be merged: try again in a moment.' };
}

// firstMethod is the merge method the dialog picks first: the one GitHub
// offers the user first when the repository allows it.
export const firstMethod = (s: MergeState): MergeMethod | undefined =>
  s.default && s.methods.includes(s.default) ? s.default : s.methods[0];

// rerunOffer tells which failed Actions checks offer Re-run, by job id, and
// whether they offer Re-run failed jobs, which only helps when more than one
// of them failed.
export function rerunOffer(checks: { id?: number; result: string }[]): { jobs: Set<number>; failed: boolean } {
  const jobs = new Set(checks.filter((c) => c.id && c.result === 'fail').map((c) => c.id!));
  return { jobs, failed: jobs.size > 1 };
}
