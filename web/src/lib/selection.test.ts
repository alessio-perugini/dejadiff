import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choices, coverage, kept, ranged, skipped, split, toggled } from './selection.ts';

const sorted = (s: ReadonlySet<number>) => [...s].sort((a, b) => a - b);

test('toggled', async (t) => {
  const cases: { name: string; sel: number[]; n: number; want: number[] }[] = [
    { name: 'adds', sel: [1], n: 2, want: [1, 2] },
    { name: 'takes out', sel: [1, 2], n: 2, want: [1] },
    { name: 'from none', sel: [], n: 7, want: [7] },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(sorted(toggled(new Set(c.sel), c.n)), c.want));
});

test('ranged', async (t) => {
  const shown = [10, 4, 7, 3, 9];
  const cases: { name: string; sel: number[]; anchor: number | null; n: number; on: boolean; want: number[] }[] = [
    { name: 'down from the anchor', sel: [4], anchor: 4, n: 3, on: true, want: [3, 4, 7] },
    { name: 'up from the anchor', sel: [9], anchor: 9, n: 7, on: true, want: [3, 7, 9] },
    { name: 'keeps what is out of the range', sel: [10, 9], anchor: 7, n: 3, on: true, want: [3, 7, 9, 10] },
    { name: 'clears a range', sel: [10, 4, 7, 3, 9], anchor: 4, n: 3, on: false, want: [9, 10] },
    { name: 'no anchor', sel: [10], anchor: null, n: 3, on: true, want: [3, 10] },
    { name: 'anchor no longer shown', sel: [], anchor: 99, n: 7, on: true, want: [7] },
    { name: 'on the anchor itself', sel: [], anchor: 7, n: 7, on: true, want: [7] },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(sorted(ranged(new Set(c.sel), shown, c.anchor, c.n, c.on)), c.want));
});

test('kept', async (t) => {
  const cases: { name: string; sel: number[]; shown: number[]; want: number[]; same: boolean }[] = [
    { name: 'all still shown', sel: [1, 2], shown: [3, 2, 1], want: [1, 2], same: true },
    { name: 'drops the rows gone', sel: [1, 2, 5], shown: [2, 3], want: [2], same: false },
    { name: 'none shown', sel: [1], shown: [], want: [], same: false },
    { name: 'empty', sel: [], shown: [1], want: [], same: true },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const sel = new Set(c.sel);
      const got = kept(sel, c.shown);
      assert.deepEqual(sorted(got), c.want);
      assert.equal(got === sel, c.same);
    });
  }
});

test('coverage', async (t) => {
  const cases: { name: string; sel: number[]; shown: number[]; want: string }[] = [
    { name: 'none', sel: [], shown: [1, 2], want: 'none' },
    { name: 'some', sel: [2], shown: [1, 2], want: 'some' },
    { name: 'all', sel: [1, 2], shown: [2, 1], want: 'all' },
    { name: 'selected rows not shown count for nothing', sel: [5], shown: [1], want: 'none' },
    { name: 'no rows', sel: [], shown: [], want: 'none' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(coverage(new Set(c.sel), c.shown), c.want));
});

test('split', () => {
  assert.deepEqual(split([1, 2, 3, 4], (n) => n % 2 === 0), { apply: [2, 4], skip: [1, 3] });
});

test('choices', async (t) => {
  type R = { n: number; offers: string[] };
  const order = ['push', 'checks', 'approved', 'tomorrow'];
  const cases: { name: string; rows: R[]; want: [string, number[], number[]][] }[] = [
    {
      name: 'every row offers every choice',
      rows: [{ n: 1, offers: order }, { n: 2, offers: order }],
      want: [['push', [1, 2], []], ['checks', [1, 2], []], ['approved', [1, 2], []], ['tomorrow', [1, 2], []]],
    },
    {
      name: 'a choice some rows offer splits them',
      rows: [{ n: 1, offers: ['push', 'checks', 'tomorrow'] }, { n: 2, offers: ['push', 'tomorrow'] }, { n: 3, offers: ['push', 'approved', 'tomorrow'] }],
      want: [['push', [1, 2, 3], []], ['checks', [1], [2, 3]], ['approved', [3], [1, 2]], ['tomorrow', [1, 2, 3], []]],
    },
    {
      name: 'a choice no row offers is left out',
      rows: [{ n: 1, offers: ['tomorrow', 'push'] }],
      want: [['push', [1], []], ['tomorrow', [1], []]],
    },
    { name: 'no rows', rows: [], want: [] },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = choices(c.rows, order, (r) => r.offers).map(([k, s]): [string, number[], number[]] => [k, s.apply.map((r) => r.n), s.skip.map((r) => r.n)]);
      assert.deepEqual(got, c.want);
    });
  }
});

test('skipped', async (t) => {
  const cases: { name: string; n: number; want: string }[] = [
    { name: 'none', n: 0, want: '' },
    { name: 'some', n: 2, want: ', skipped 2 not snoozed' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(skipped(c.n, 'not snoozed'), c.want));
});
