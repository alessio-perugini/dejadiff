import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followed, spotNote, type Spot, type SpotThread } from './threadspot.ts';

const revs = [
  { n: 1, sha: 'r1', commits: [{ sha: 'c1' }, { sha: 'r1' }] },
  { n: 2, sha: 'r2', commits: [{ sha: 'c2' }, { sha: 'r2' }] },
  { n: 3, sha: 'r3', missing: true },
  { n: 4, sha: 'r4' },
];

test('followed', async (t) => {
  const on = (x: Partial<SpotThread>): SpotThread => ({ side: 'RIGHT', originalLine: 10, commit: 'r1', ...x });
  const cases: { name: string; t: SpotThread; to: string; right?: boolean; want: boolean }[] = [
    { name: 'written on an earlier revision', t: on({}), to: 'r2', want: true },
    { name: 'written on a commit of an earlier revision', t: on({ commit: 'c1' }), to: 'r2', want: true },
    { name: 'written on an earlier commit of the revision shown', t: on({ commit: 'c2' }), to: 'r2', want: true },
    { name: 'written on the right side shown', t: on({ commit: 'r2' }), to: 'r2', want: false },
    { name: 'written on a later revision', t: on({ commit: 'r2' }), to: 'r1', want: false },
    { name: 'on the left side', t: on({ side: 'LEFT' }), to: 'r2', want: false },
    { name: 'on the file', t: on({ file: true, originalLine: 0 }), to: 'r2', want: false },
    { name: 'GitHub places it at the head', t: on({ line: 12 }), to: 'r4', right: true, want: false },
    { name: 'outdated at the head', t: on({}), to: 'r4', right: true, want: true },
    { name: 'a right side that is no revision', t: on({}), to: 'c2', want: false },
    { name: 'a revision GitHub no longer has', t: on({}), to: 'r3', want: false },
    { name: 'a commit no revision holds', t: on({ commit: 'zz' }), to: 'r2', want: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(followed(c.t, revs, c.to, c.right ?? false), c.want));
});

test('spotNote', async (t) => {
  const cases: { name: string; s: Spot; start?: number; end: number; written?: string; want: { head: string; text: string } }[] = [
    { name: 'same lines', s: { path: 'f', line: 42 }, end: 40, want: { head: '', text: 'Written on r2, line 40.' } },
    { name: 'same range', s: { path: 'f', startLine: 40, line: 42 }, start: 38, end: 40, want: { head: '', text: 'Written on r2, lines 38–40.' } },
    {
      name: 'lines changed', s: { path: 'f', line: 41, changed: { old: ['x'], line: 40 } }, end: 40,
      want: { head: 'Lines changed since r2. ', text: 'It was written on line 40, now on line 41, the nearest.' },
    },
    {
      name: 'lines gone', s: { path: 'f', changed: { old: ['x'], line: 40, gone: true } }, end: 40, written: 'commit 1a2b3c4',
      want: { head: 'Lines gone since commit 1a2b3c4. ', text: 'It was written on line 40; r3 has none of them.' },
    },
    { name: 'written on unknown', s: { path: 'f', line: 40 }, end: 40, written: '', want: { head: '', text: 'Written on line 40.' } },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(spotNote(c.s, c.start, c.end, c.written ?? 'r2', 'r3'), c.want));
});
