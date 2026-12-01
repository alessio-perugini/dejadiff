import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaulted,
  defaultFilter,
  dropped,
  fileFilterList,
  filterInUse,
  filterNamed,
  filterWords,
  hidesText,
  nameTaken,
  renamed,
  savedAs,
} from './filefilters.ts';

const repo = [{ name: 'No tests', query: '!*_test.go' }, { name: 'API', query: 'api/', default: true }];
const global = [{ name: 'no tests', query: '!*_test.*' }, { name: 'Go', query: '*.go', default: true }];
const list = fileFilterList(repo, global);
const named = (f?: { name: string; scope: string }) => (f ? `${f.scope}:${f.name}` : '');

test('fileFilterList', () => {
  assert.deepEqual(list.map(named), ['repo:No tests', 'repo:API', 'global:no tests', 'global:Go']);
});

test('defaultFilter', async (t) => {
  const cases = [
    { name: "the repository's wins", list, want: 'repo:API' },
    { name: 'the global one without one of the repository', list: fileFilterList(defaulted(repo, '', false), global), want: 'global:Go' },
    { name: 'none', list: fileFilterList(defaulted(repo, '', false), defaulted(global, '', false)), want: '' },
    { name: 'none saved', list: fileFilterList([], []), want: '' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(named(defaultFilter(c.list)), c.want));
});

test('filterInUse', async (t) => {
  const cases = [
    { name: 'the same text', query: 'api/', want: 'repo:API' },
    { name: 'spaces and case aside', query: '  API/ ', want: 'repo:API' },
    { name: 'the words in their order only', query: '!*_test.go  *.go', want: '' },
    { name: 'a text of its own', query: 'web/', want: '' },
    { name: 'an empty box', query: '  ', want: '' },
    { name: 'a global one', query: '*.GO', want: 'global:Go' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(named(filterInUse(list, c.query)), c.want));
  await t.test('the repository\'s first when both hold the text', () => {
    const both = fileFilterList([{ name: 'Mine', query: '*.go' }], global);
    assert.equal(named(filterInUse(both, '*.go')), 'repo:Mine');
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

test('filterWords', () => {
  assert.equal(filterWords('  !*_test.go\tVendor/  '), '!*_test.go vendor/');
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
  await t.test('defaulted moves the default', () => {
    assert.deepEqual(defaulted(repo, 'No tests', true), [{ name: 'No tests', query: '!*_test.go', default: true }, { name: 'API', query: 'api/' }]);
  });
  await t.test('defaulted off leaves none', () => {
    assert.deepEqual(defaulted(repo, 'API', false), [{ name: 'No tests', query: '!*_test.go' }, { name: 'API', query: 'api/' }]);
  });
});

test('hidesText', async (t) => {
  const cases = [
    { name: 'some', hidden: 12, total: 40, want: 'No tests hides 12 of 40 files' },
    { name: 'none', hidden: 0, total: 40, want: 'No tests hides none of 40 files' },
    { name: 'one file', hidden: 1, total: 1, want: 'No tests hides 1 of 1 file' },
    { name: 'thousands', hidden: 1200, total: 2000, want: 'No tests hides 1,200 of 2,000 files' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(hidesText('No tests', c.hidden, c.total), c.want));
});
