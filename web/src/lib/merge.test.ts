import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstMethod, mergeOffer, rerunOffer, type MergeState } from './merge.ts';

const open: MergeState = { state: 'OPEN', head: 'h', base: 'main', mergeable: 'MERGEABLE', status: 'CLEAN', methods: ['MERGE', 'SQUASH'], default: 'SQUASH' };

test('mergeOffer', async (t) => {
  const cases: { name: string; state: Partial<MergeState>; action: 'merge' | 'auto' | null; note?: RegExp }[] = [
    { name: 'clean merges now', state: {}, action: 'merge' },
    { name: 'checks not required failing merge now, said', state: { status: 'UNSTABLE' }, action: 'merge', note: /not required fail/ },
    { name: 'hooks to run merge now', state: { status: 'HAS_HOOKS' }, action: 'merge' },
    { name: 'blocked waits for auto-merge', state: { status: 'BLOCKED', canAutoMerge: true }, action: 'auto', note: /reviews or checks/ },
    { name: 'behind waits for auto-merge', state: { status: 'BEHIND', canAutoMerge: true }, action: 'auto', note: /up to date/ },
    { name: 'blocked without auto-merge', state: { status: 'BLOCKED' }, action: null, note: /auto-merge is off/ },
    { name: 'behind without auto-merge asks for an update', state: { status: 'BEHIND' }, action: null, note: /update the branch with main/ },
    { name: 'conflicts', state: { status: 'DIRTY', mergeable: 'CONFLICTING' }, action: null, note: /conflicts with main/ },
    { name: 'a draft', state: { draft: true, status: 'DRAFT' }, action: null, note: /draft/ },
    { name: 'auto-merge on already', state: { status: 'BLOCKED', canAutoMerge: true, autoMerge: 'SQUASH' }, action: null, note: /Auto-merge is on \(squash and merge\)/ },
    { name: 'merged', state: { state: 'MERGED' }, action: null, note: /It is merged/ },
    { name: 'not computed yet', state: { status: 'UNKNOWN', canAutoMerge: true }, action: null, note: /working out/ },
    { name: 'no method allowed', state: { methods: [] }, action: null, note: /no merge method/ },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = mergeOffer({ ...open, ...c.state });
      assert.equal(got.action, c.action);
      if (c.note) assert.match(got.note, c.note);
    });
  }
});

test('firstMethod', async (t) => {
  const cases: { name: string; state: Partial<MergeState>; want: string | undefined }[] = [
    { name: "the user's default", state: {}, want: 'SQUASH' },
    { name: 'a default the repository no longer allows', state: { default: 'REBASE' }, want: 'MERGE' },
    { name: 'none allowed', state: { methods: [] }, want: undefined },
  ];
  for (const c of cases) {
    await t.test(c.name, () => assert.equal(firstMethod({ ...open, ...c.state }), c.want));
  }
});

test('rerunOffer', async (t) => {
  const cases: { name: string; checks: { id?: number; result: string }[]; jobs: number[]; failed: boolean }[] = [
    { name: 'one failed job', checks: [{ id: 1, result: 'fail' }, { id: 2, result: 'pass' }], jobs: [1], failed: false },
    { name: 'two failed jobs', checks: [{ id: 1, result: 'fail' }, { id: 2, result: 'fail' }], jobs: [1, 2], failed: true },
    { name: 'a failed check of another app', checks: [{ result: 'fail' }, { id: 2, result: 'fail' }], jobs: [2], failed: false },
    { name: 'a job still running', checks: [{ id: 1, result: 'wait' }], jobs: [], failed: false },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = rerunOffer(c.checks);
      assert.deepEqual([...got.jobs], c.jobs);
      assert.equal(got.failed, c.failed);
    });
  }
});
