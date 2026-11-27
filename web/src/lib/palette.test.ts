import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, grouped, keyLabel, keysOn, ranked, type Rankable } from './palette.ts';

const file = (label: string, later = false): Rankable => ({ group: 'Files', label, later, fuzzy: true });

test('ranked', async (t) => {
  const files = [
    file('web/src/features/pr/engine.js', true),
    file('server.go'),
    file('internal/serve/route.go'),
    file('docs/server-notes.md', true),
    file('docs/manual.md'),
  ];
  const cases: { name: string; items: Rankable[]; query: string; want: string[] }[] = [
    {
      name: 'no query keeps the order, the files not viewed first',
      items: files,
      query: '',
      want: ['server.go', 'internal/serve/route.go', 'docs/manual.md', 'web/src/features/pr/engine.js', 'docs/server-notes.md'],
    },
    {
      name: 'a match on the name before one in the path, then fuzzy ones',
      items: files,
      query: 'serve',
      want: ['server.go', 'docs/server-notes.md', 'internal/serve/route.go'],
    },
    { name: 'letters in order match', items: files, query: 'srvgo', want: ['server.go', 'internal/serve/route.go'] },
    { name: 'a viewed file comes after one not viewed that matches as well', items: files, query: '.md', want: ['docs/manual.md', 'docs/server-notes.md'] },
    { name: 'every word must match', items: files, query: 'docs notes', want: ['docs/server-notes.md'] },
    { name: 'any case matches', items: files, query: 'ENGINE', want: ['web/src/features/pr/engine.js'] },
    { name: 'nothing matches', items: files, query: 'zzz', want: [] },
    {
      name: 'the key typed comes first',
      items: [
        { group: 'Actions', label: 'Next file not viewed', key: ']u' },
        { group: 'Actions', label: 'Viewed: tick the file, or clear it', key: 'v' },
      ],
      query: 'v',
      want: ['Viewed: tick the file, or clear it', 'Next file not viewed'],
    },
    {
      name: 'either key of two, in its case',
      items: [{ group: 'Actions', label: 'Previous item', key: 'k' }, { group: 'Actions', label: 'Previous push, or commit', key: '[r K' }],
      query: 'K',
      want: ['Previous push, or commit'],
    },
    {
      name: 'only a fuzzy item matches letters in order',
      items: [{ group: 'Actions', label: 'Since your review' }, file('src/server.go')],
      query: 'srvgo',
      want: ['src/server.go'],
    },
    {
      name: 'a keyword matches',
      items: [{ group: 'Actions', label: 'Mine', keywords: ['code owner'] }, { group: 'Actions', label: 'Compare' }],
      query: 'owner',
      want: ['Mine'],
    },
    {
      name: 'a keyword matches where a word starts',
      items: [{ group: 'Actions', label: 'Search', keywords: ['the browser’s find, Cmd-F on a Mac'] }, { group: 'Actions', label: 'Open', keywords: ['#4724'] }],
      query: 'md',
      want: [],
    },
    {
      name: 'a keyword that starts with a sign',
      items: [{ group: 'Actions', label: 'Search', keywords: ['Cmd-F'] }, { group: 'Pull requests', label: 'Include man pages', keywords: ['#4724'] }],
      query: '#47',
      want: ['Include man pages'],
    },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(ranked(c.items, c.query).map((it) => it.label), c.want));
});

test('grouped', async (t) => {
  const items: Rankable[] = [
    { group: 'Open pull requests', label: 'Fix the parser' },
    { group: 'Revisions', label: 'r2' },
    { group: 'Files', label: 'parser.go' },
    { group: 'Actions', label: 'Compare' },
    { group: 'Repositories', label: 'owner/parser' },
  ];
  const cases: { name: string; query: string; want: [string, string[]][] }[] = [
    {
      name: 'actions, files and revisions first, then the others as added',
      query: '',
      want: [['Actions', ['Compare']], ['Files', ['parser.go']], ['Revisions', ['r2']], ['Open pull requests', ['Fix the parser']], ['Repositories', ['owner/parser']]],
    },
    { name: 'groups with no match go', query: 'parser', want: [['Files', ['parser.go']], ['Open pull requests', ['Fix the parser']], ['Repositories', ['owner/parser']]] },
  ];
  for (const c of cases) {
    await t.test(c.name, () => assert.deepEqual(grouped(items, c.query).map(([g, list]) => [g, list.map((it) => it.label)]), c.want));
  }
  await t.test('a group is cut', () => {
    const many = Array.from({ length: 500 }, (_, i) => file(`f${i}.go`));
    assert.equal(grouped(many, '')[0][1].length, 200);
  });
});

test('keysOn', async (t) => {
  const rows: [string, string, string][] = [['j', 'all', 'Next item'], ['x', 'list', 'Select'], ['v', 'pr', 'Viewed']];
  const cases: { where: string; want: string[] }[] = [
    { where: 'pr', want: ['j', 'v'] },
    { where: 'list', want: ['j', 'x'] },
    { where: 'home', want: ['j'] },
  ];
  for (const c of cases) await t.test(c.where, () => assert.deepEqual(keysOn(rows, c.where).map(([k]) => k), c.want));
});

test('brief', () => {
  assert.equal(brief('Next push: what it changed; in a commit, the next commit'), 'Next push: what it changed');
  assert.equal(brief('Close them all'), 'Close them all');
});

test('keyLabel', () => {
  assert.equal(keyLabel('C-d'), 'Ctrl-d');
  assert.equal(keyLabel(']c'), ']c');
});
