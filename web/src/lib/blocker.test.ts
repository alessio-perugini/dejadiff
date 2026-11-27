import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Blocker, blockerLine, firstFailed } from './blocker.ts';

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

test('blockerLine', async (t) => {
  const cases: { name: string; b: Blocker; waiting?: number; failed?: { name: string; url?: string }; text: string; yours: boolean; check?: string }[] = [
    { name: 'conflicts', b: { kind: 'conflicts' }, text: 'Conflicts with the base', yours: true },
    { name: 'failing, its check not known yet', b: { kind: 'failing' }, text: 'Checks failing', yours: true },
    { name: 'failing, with its first failed check', b: { kind: 'failing' }, failed: { name: 'test (go)', url: 'u' }, text: 'Failing:', yours: true, check: 'test (go)' },
    { name: 'one thread waits', b: { kind: 'replies' }, waiting: 1, text: '1 thread waits on your reply', yours: true },
    { name: 'threads wait', b: { kind: 'replies' }, waiting: 3, text: '3 threads wait on your reply', yours: true },
    { name: 'changes requested', b: { kind: 'changes', who: ['bob', 'carol'] }, text: 'Changes requested by @bob, @carol', yours: true },
    { name: 'a draft', b: { kind: 'draft' }, text: 'Draft: mark it ready for review', yours: true },
    { name: 'nobody asked', b: { kind: 'unasked' }, text: 'Needs an approval, nobody is asked', yours: true },
    { name: 'ready', b: { kind: 'ready' }, text: 'Ready to merge', yours: true },
    { name: 'checks running', b: { kind: 'checks' }, text: 'Checks running', yours: false },
    {
      name: 'reviews, a code owner first, since',
      b: { kind: 'review', who: ['acme/web', 'bob'], owners: 1, since: daysAgo(3) },
      text: 'Waiting on @web (code owner), @bob, asked 3d ago',
      yours: false,
    },
    {
      name: 'reviews of code owners, the others counted',
      b: { kind: 'review', who: ['acme/web', 'dave', 'bob', 'carol', 'erin'], owners: 2 },
      text: 'Waiting on @web, @dave (code owners), @bob +2',
      yours: false,
    },
    { name: 'reviews, no code owner known', b: { kind: 'review', who: ['bob'] }, text: 'Waiting on @bob', yours: false },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = blockerLine(c.b, c.waiting || 0, c.failed);
      assert.equal(got.text, c.text);
      assert.equal(got.yours, c.yours);
      assert.equal(got.check?.name, c.check);
    });
  }
});

test('firstFailed', async (t) => {
  const cases: { name: string; checks: { name: string; url?: string; result: string }[]; want: { name: string; url?: string } | null }[] = [
    { name: 'none', checks: [], want: null },
    { name: 'none fails', checks: [{ name: 'a', result: 'wait' }, { name: 'b', result: 'pass' }], want: null },
    { name: 'the first that fails', checks: [{ name: 'a', url: 'ua', result: 'fail' }, { name: 'b', url: 'ub', result: 'fail' }], want: { name: 'a', url: 'ua' } },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(firstFailed(c.checks), c.want));
});
