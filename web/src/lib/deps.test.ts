import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvals, byBot, depsCount, type DepChange } from './deps.ts';

test('depsCount', async (t) => {
  const up = (name: string, major = false): DepChange => ({ name, change: 'updated', old: ['1.0.0'], new: [major ? '2.0.0' : '1.1.0'], major });
  const cases: { name: string; changes: DepChange[]; want: string }[] = [
    { name: 'none', changes: [], want: 'No package changes its version' },
    { name: 'one bump', changes: [up('a')], want: '1 package: 1 updated' },
    { name: 'with a major one', changes: [up('a'), up('b', true)], want: '2 packages: 2 updated (1 major)' },
    {
      name: 'added and removed',
      changes: [up('a'), { name: 'b', change: 'added', new: ['1.0.0'] }, { name: 'c', change: 'removed', old: ['1.0.0'] }],
      want: '3 packages: 1 updated, 1 added, 1 removed',
    },
    { name: 'only added', changes: [{ name: 'b', change: 'added', new: ['1.0.0'] }], want: '1 package: 1 added' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(depsCount(c.changes), c.want));
});

test('byBot', async (t) => {
  const cases: { name: string; sum: { author: string; bot?: boolean }; want: boolean }[] = [
    { name: 'the listing says so', sum: { author: 'dependabot', bot: true }, want: true },
    { name: 'a [bot] login', sum: { author: 'renovate[bot]' }, want: true },
    { name: 'an app/ login', sum: { author: 'app/dependabot' }, want: true },
    { name: 'a person', sum: { author: 'alice' }, want: false },
    { name: 'a person named like a bot', sum: { author: 'robot' }, want: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(byBot(c.sum), c.want));
});

test('approvals', async (t) => {
  interface Row { n: number; author: string; bot?: boolean; ci?: string; synced?: boolean }
  const bot = (n: number, ci = 'SUCCESS', synced = true): Row => ({ n, author: 'dependabot', bot: true, ci, synced });
  const cases: { name: string; rows: Row[]; apply: number[]; skips: string }[] = [
    { name: 'all approvable', rows: [bot(1), { n: 2, author: 'renovate[bot]', ci: 'SUCCESS', synced: true }], apply: [1, 2], skips: '' },
    {
      name: 'skips people, failing or pending checks and rows not synced',
      rows: [bot(1), { n: 2, author: 'alice', ci: 'SUCCESS', synced: true }, bot(3, 'FAILURE'), bot(4, 'PENDING'), bot(5, 'SUCCESS', false), bot(6, '')],
      apply: [1],
      skips: ', skipped 1 not opened by a bot, skipped 3 whose checks do not pass, skipped 1 not synced yet',
    },
    { name: 'none', rows: [{ n: 2, author: 'me', ci: 'SUCCESS', synced: true }], apply: [], skips: ', skipped 1 not opened by a bot' },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = approvals(c.rows, (r) => r, (r) => Boolean(r.synced));
      assert.deepEqual(got.apply.map((r) => r.n), c.apply);
      assert.equal(got.skips, c.skips);
    });
  }
});
