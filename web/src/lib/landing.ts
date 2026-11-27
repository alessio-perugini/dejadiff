import { api, prPath } from './api';
import type { MergeMethod, MergeState, UpdateMethod } from './merge';
import { Store } from './store';

// Landing a pull request from dejadiff: merging it, turning on auto-merge,
// bringing its branch up to date with its base, and re-running its failed
// Actions jobs. Each is a write to GitHub, which the action dialog
// (LandingDialog) asks for first, naming the action and the revision it acts
// on; GitHub's refusal shows there. merge.ts says what each state offers.

type Ref = { owner: string; repo: string; number: number };

// A Landing is the write the action dialog asks for: merge (or auto-merge)
// or update the branch, of the head the user sees, or re-run the job of an
// Actions check, or with 'rerun-failed' the failed jobs of its workflow run.
// rev names the head, as r3; done runs once GitHub took the write.
export type Landing =
  | { kind: 'merge' | 'update'; pr: Ref; head: string; rev?: string; done?: (state: MergeState) => void }
  | { kind: 'rerun' | 'rerun-failed'; pr: Ref; head: string; rev?: string; job: number; name: string; done?: () => void };

// landing is the write the action dialog asks for, null while it is closed:
// askLanding opens it.
export const landing = new Store<Landing | null>(null);
export const askLanding = (l: Landing) => landing.set(l);

export const loadMergeState = (pr: Ref) => api<MergeState>(`${prPath(pr)}/merge`);

// merge merges the pull request at head, or with auto turns on auto-merge;
// GitHub refuses either once the head moved. It answers the state after.
export const merge = (pr: Ref, head: string, method: MergeMethod, auto = false) =>
  api<MergeState>(`${prPath(pr)}/merge`, { method: 'POST', body: { method, head, auto } });

// updateBranch brings the branch of the pull request at head up to date with
// its base; GitHub refuses once the head moved. It answers the state after.
export const updateBranch = (pr: Ref, head: string, method: UpdateMethod) =>
  api<MergeState>(`${prPath(pr)}/update-branch`, { method: 'POST', body: { method, head } });

// rerun re-runs the job of an Actions check of a tracked pull request, or
// with failed the failed jobs of its workflow run.
export const rerun = (pr: Ref, job: number, failed: boolean) =>
  api<null>(`${prPath(pr)}/checks/${job}/${failed ? 'rerun-failed' : 'rerun'}`, { method: 'POST' });
