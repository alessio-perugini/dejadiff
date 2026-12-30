import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABOVE_MAX, aboveLines, aboveRange, aboveRev, hunkTop } from './hunktop.ts';

test('hunkTop', async (t) => {
  const cases = [
    { name: 'right side', hunk: '@@ -327,7 +330,7 @@ func f() {\n a\n-b\n+c', side: 'RIGHT', want: { line: 330, text: 'a' } },
    { name: 'left side', hunk: '@@ -327,7 +330,7 @@ func f() {\n a\n-b', side: 'LEFT', want: { line: 327, text: 'a' } },
    { name: 'starts with a change', hunk: '@@ -1 +1,2 @@\n-old\r\n+new\r\n+more', side: 'RIGHT', want: { line: 1, text: 'new' } },
    { name: 'none on the side', hunk: '@@ -0,0 +1 @@\n+new', side: 'LEFT', want: null },
    { name: 'no hunk', hunk: '', side: 'RIGHT', want: null },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(hunkTop(c.hunk, c.side), c.want));
});

test('aboveRev', () => {
  const revs = [{ n: 1, sha: 'r1', base: 'b1', commits: [{ sha: 'c1' }, { sha: 'r1' }] }, { n: 2, sha: 'r2', base: 'b2', missing: true }];
  assert.equal(aboveRev({ side: 'RIGHT', commit: 'c1' }, revs), 'c1');
  assert.equal(aboveRev({ side: 'LEFT', commit: 'c1' }, revs), 'b1');
  assert.equal(aboveRev({ side: 'RIGHT', commit: 'r2' }, revs), null);
  assert.equal(aboveRev({ side: 'RIGHT' }, revs), null);
});

// Asked again from the top each answer leaves, the ranges reach line 1, with
// no line left out or shown twice.
test('aboveRange reaches the top of the file', async (t) => {
  const file = Array.from({ length: 6000 }, (_, i) => `line ${i + 1}`);
  for (const step of [20, Infinity]) {
    await t.test(`${step} at a time`, () => {
      let top = 5497;
      let shown: string[] = [];
      while (top > 1) {
        const ask = aboveRange(top, step);
        assert.ok(ask.start >= 1 && ask.count <= ABOVE_MAX);
        const got = aboveLines(file.slice(ask.start - 1, ask.start - 1 + ask.count), ask.count, file[top - 1]);
        assert.ok(got?.length);
        shown = [...got, ...shown];
        top = ask.start;
      }
      assert.deepEqual(shown, file.slice(0, 5496));
    });
  }
});

test('aboveLines', () => {
  assert.deepEqual(aboveLines(['a\r', 'b\r'], 2, 'b'), ['a']);
  assert.equal(aboveLines(['a', 'x'], 2, 'b'), null, 'another file');
  assert.equal(aboveLines(['a'], 2, 'a'), null, 'a file too short');
});
