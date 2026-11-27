import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depsCount, type DepChange } from './deps.ts';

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
