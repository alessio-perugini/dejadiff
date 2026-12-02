import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chainFilter,
  defaulted,
  defaultsOn,
  dropped,
  fileFilterList,
  filterNamed,
  filtersNamed,
  filtersOn,
  hidesText,
  isOn,
  keptOff,
  nameTaken,
  offRenamed,
  offToggled,
  onDropped,
  onRenamed,
  pathFilter,
  renamed,
  sameOn,
  savedAs,
  toggled,
  triageChips,
  type FilterOn,
} from './filefilters.ts';

const repo = [{ name: 'No tests', query: '!*_test.go' }, { name: 'API', query: 'api/', default: true }];
const global = [{ name: 'no tests', query: '!*_test.*' }, { name: 'Go', query: '*.go', default: true }, { name: 'No docs', query: '!*.md', default: true }];
const list = fileFilterList(repo, global);
const named = (f?: { name: string; scope: string }) => (f ? `${f.scope}:${f.name}` : '');

test('fileFilterList', () => {
  assert.deepEqual(list.map(named), ['repo:No tests', 'repo:API', 'global:no tests', 'global:Go', 'global:No docs']);
});

test('pathFilter', async (t) => {
  const cases = [
    { name: 'a word anywhere in the path', query: 'api', path: 'web/api/x.ts', want: true },
    { name: 'a glob of the name', query: '*_test.go', path: 'a/b_test.go', want: true },
    { name: 'a word after ! drops', query: '!*_test.go', path: 'a/b_test.go', want: false },
    { name: 'plain words keep a file that matches any', query: 'api/ web/', path: 'web/x.ts', want: true },
    { name: 'case aside', query: 'README', path: 'readme.md', want: true },
    { name: 'a folder from the top', query: '/api/*', path: 'web/api/x.ts', want: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(pathFilter(c.query)?.([c.path]), c.want));
  await t.test('none for a text that keeps every file', () => {
    assert.equal(pathFilter('  ! '), null);
    assert.equal(pathFilter(undefined), null);
  });
});

test('chainFilter', async (t) => {
  const paths = ['api/a.go', 'api/a_test.go', 'web/b.go', 'web/c.ts', 'api/README.md'];
  const kept = (queries: string[]) => {
    const keep = chainFilter(queries);
    return keep ? paths.filter((p) => keep([p])) : paths;
  };
  const cases = [
    { name: 'one filter', queries: ['!*_test.go'], want: ['api/a.go', 'web/b.go', 'web/c.ts', 'api/README.md'] },
    { name: 'each narrows what the others leave', queries: ['!*_test.go', '!*.md', 'api/'], want: ['api/a.go'] },
    { name: 'plain words of one keep any of its words, not of the others', queries: ['api/ web/', '*.go'], want: ['api/a.go', 'api/a_test.go', 'web/b.go'] },
    { name: 'the box empty and a filter', queries: ['', '*.ts'], want: ['web/c.ts'] },
    { name: 'nothing that filters', queries: ['', ' ! '], want: paths },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(kept(c.queries), c.want));
  await t.test('none without a filter', () => assert.equal(chainFilter([]), null));
});

test('filters on', async (t) => {
  const on: FilterOn[] = [{ scope: 'global', name: 'GO' }, { scope: 'repo', name: 'No tests' }, { scope: 'repo', name: 'Gone' }];
  await t.test('filtersOn lists them in the menu\'s order, case aside, without the ones no longer saved', () => {
    assert.deepEqual(filtersOn(list, on).map(named), ['repo:No tests', 'global:Go']);
  });
  await t.test('isOn tells the scopes apart', () => {
    assert.equal(isOn(on, { scope: 'repo', name: 'no tests' }), true);
    assert.equal(isOn(on, { scope: 'global', name: 'no tests' }), false);
  });
  await t.test('toggled turns one on last, and off again', () => {
    const more = toggled(on, list[2]);
    assert.deepEqual(more.at(-1), { scope: 'global', name: 'no tests' });
    assert.deepEqual(toggled(more, list[2]), on);
  });
  await t.test('toggled turns one off in any case', () => {
    assert.deepEqual(toggled(on, { scope: 'global', name: 'go' }), on.slice(1));
  });
  await t.test('onRenamed', () => {
    assert.deepEqual(onRenamed(on, 'repo', 'no tests', ' Tests out '), [on[0], { scope: 'repo', name: 'Tests out' }, on[2]]);
    assert.deepEqual(onRenamed(on, 'global', 'No tests', 'x'), on);
  });
  await t.test('onDropped', () => {
    assert.deepEqual(onDropped(on, 'global', 'go'), on.slice(1));
  });
  await t.test('sameOn in any order', () => {
    assert.equal(sameOn(on, [...on].reverse()), true);
    assert.equal(sameOn(on, on.slice(1)), false);
  });
});

test('defaultsOn', async (t) => {
  const cases = [
    { name: "every default, the repository's and the global ones", off: [], want: ['repo:API', 'global:Go', 'global:No docs'] },
    { name: 'without the global ones kept off, case aside', off: ['go'], want: ['repo:API', 'global:No docs'] },
    { name: "a name kept off leaves the repository's alone", off: ['API'], want: ['repo:API', 'global:Go', 'global:No docs'] },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(defaultsOn(list, c.off).map(named), c.want));
  await t.test('none', () => assert.deepEqual(defaultsOn(fileFilterList(defaulted(repo, 'API', false), []), []), []));
});

test('kept off', async (t) => {
  await t.test('keptOff, case aside', () => {
    assert.equal(keptOff(['Go'], 'GO'), true);
    assert.equal(keptOff(['Go'], 'Docs'), false);
  });
  await t.test('offToggled keeps one off once', () => {
    assert.deepEqual(offToggled(['Go'], 'No docs', true), ['Go', 'No docs']);
    assert.deepEqual(offToggled(['Go'], 'go', true), ['Go']);
  });
  await t.test('offToggled turns one on again', () => {
    assert.deepEqual(offToggled(['Go', 'No docs'], 'GO', false), ['No docs']);
  });
  await t.test('offRenamed renames it in every repository', () => {
    assert.deepEqual(offRenamed({ 'o/r': ['go', 'No docs'], 'o/s': ['Go'], 'o/t': ['No docs'] }, 'Go', ' Golang '),
      { 'o/r': ['Golang', 'No docs'], 'o/s': ['Golang'], 'o/t': ['No docs'] });
  });
});

test('filterNamed', async (t) => {
  const cases = [
    { name: "the repository's first, case aside", arg: 'NO TESTS', want: 'repo:No tests' },
    { name: 'a global one', arg: ' go ', want: 'global:Go' },
    { name: 'no such name', arg: 'Docs', want: '' },
    { name: 'no name', arg: '', want: '' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(named(filterNamed(list, c.arg)), c.want));
});

test('filtersNamed', async (t) => {
  const cases = [
    { name: 'one name with a space', arg: 'no tests', found: ['repo:No tests'], missing: [] },
    { name: 'names a comma apart', arg: ' No tests,go , No docs', found: ['repo:No tests', 'global:Go', 'global:No docs'], missing: [] },
    { name: 'a name twice once', arg: 'go, GO', found: ['global:Go'], missing: [] },
    { name: 'the names of none', arg: 'go, Docs, , vendor', found: ['global:Go'], missing: ['Docs', 'vendor'] },
    { name: 'no name', arg: ' , ', found: [], missing: [] },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const got = filtersNamed(list, c.arg);
      assert.deepEqual({ found: got.found.map(named), missing: got.missing }, { found: c.found, missing: c.missing });
    });
  }
});

test('nameTaken', async (t) => {
  const cases = [
    { name: 'the same name in another case', arg: 'no TESTS', except: '', want: true },
    { name: 'a free name', arg: 'Docs', except: '', want: false },
    { name: 'its own name, renamed in another case', arg: 'api', except: 'API', want: false },
    { name: "another's name, renamed", arg: 'api', except: 'No tests', want: true },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(nameTaken(repo, c.arg, c.except), c.want));
});

test('editing a scope', async (t) => {
  await t.test('savedAs adds a new name last', () => {
    assert.deepEqual(savedAs(repo, ' Docs ', ' *.md '), [...repo, { name: 'Docs', query: '*.md' }]);
  });
  await t.test('savedAs replaces the text of a name, case aside, keeping its default', () => {
    assert.deepEqual(savedAs(repo, 'api', 'api/ !*.pb.go'), [repo[0], { name: 'API', query: 'api/ !*.pb.go', default: true }]);
  });
  await t.test('renamed', () => {
    assert.deepEqual(renamed(repo, 'API', 'Server '), [repo[0], { name: 'Server', query: 'api/', default: true }]);
  });
  await t.test('dropped', () => {
    assert.deepEqual(dropped(repo, 'API'), [repo[0]]);
  });
  await t.test('defaulted adds a default, leaving the others', () => {
    assert.deepEqual(defaulted(repo, 'No tests', true), [{ name: 'No tests', query: '!*_test.go', default: true }, repo[1]]);
  });
  await t.test('defaulted off', () => {
    assert.deepEqual(defaulted(repo, 'API', false), [repo[0], { name: 'API', query: 'api/' }]);
  });
});

test('hidesText', async (t) => {
  const cases = [
    { name: 'some', names: ['No tests'], hidden: 12, total: 40, want: 'No tests hides 12 of 40 files' },
    { name: 'none', names: ['No tests'], hidden: 0, total: 40, want: 'No tests hides none of 40 files' },
    { name: 'one file', names: ['No tests'], hidden: 1, total: 1, want: 'No tests hides 1 of 1 file' },
    { name: 'thousands', names: ['No tests'], hidden: 1200, total: 2000, want: 'No tests hides 1,200 of 2,000 files' },
    { name: 'two together', names: ['No tests', 'No generated'], hidden: 30, total: 40, want: 'No tests + No generated hide 30 of 40 files' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(hidesText(c.names, c.hidden, c.total), c.want));
});

test('triageChips', async (t) => {
  // Five files not viewed, all tests, and one viewed, with No tests on.
  const files = [...['a_test.go', 'b_test.go', 'c_test.go', 'd_test.go', 'e_test.go'].map((path) => ({ path, place: 'new' })), { path: 'main.go', place: 'viewed' }];
  const noTests = chainFilter(['!*_test.go'])!;
  const order = ['again', 'new', 'viewed', 'generated'];
  const chips = (keep: (f: { path: string }) => boolean, pressed: string | null) => triageChips(files, (f) => f.place, keep, order, pressed);
  const cases = [
    { name: 'no filter counts every file', keep: () => true, pressed: null, want: { n: { new: 5, viewed: 1 }, pressed: null, shown: ['new', 'viewed'] } },
    { name: 'the filters on leave out what they hide', keep: (f: { path: string }) => noTests([f.path]), pressed: null, want: { n: { viewed: 1 }, pressed: null, shown: ['viewed'] } },
    {
      name: 'a place pressed stays, with none kept, to press off', keep: (f: { path: string }) => noTests([f.path]), pressed: 'new',
      want: { n: { viewed: 1 }, pressed: 'new', shown: ['new', 'viewed'] },
    },
    { name: 'a place pressed that no file stands at is let go', keep: () => true, pressed: 'again', want: { n: { new: 5, viewed: 1 }, pressed: null, shown: ['new', 'viewed'] } },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(chips(c.keep, c.pressed), c.want));
});
