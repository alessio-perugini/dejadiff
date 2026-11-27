import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytes, changedBlocks, inRepo, previewKind, previewQuery } from './preview.ts';

test('previewKind', async (t) => {
  const cases: { path: string; want: string }[] = [
    { path: 'docs/logo.png', want: 'image' },
    { path: 'a/B.JPEG', want: 'image' },
    { path: 'icon.svg', want: 'image' },
    { path: 'anim.gif', want: 'image' },
    { path: 'photo.webp', want: 'image' },
    { path: 'README.md', want: 'markdown' },
    { path: 'docs/guide.Markdown', want: 'markdown' },
    { path: 'main.go', want: '' },
    { path: 'png', want: '' },
    { path: '.png', want: '' },
    { path: 'svg.d/file', want: '' },
    { path: 'image.svg.txt', want: '' },
  ];
  for (const c of cases) {
    await t.test(c.path, () => assert.equal(previewKind(c.path), c.want));
  }
});

test('previewQuery', async (t) => {
  const d = { from: 'a'.repeat(40), to: 'b'.repeat(40) };
  const f = { old: 'old name.png', new: 'new.png' };
  const cases: { side: 'old' | 'new'; want: Record<string, string> }[] = [
    { side: 'old', want: { from: d.from, to: d.to, side: 'old', path: 'old name.png' } },
    { side: 'new', want: { from: d.from, to: d.to, side: 'new', path: 'new.png' } },
  ];
  for (const c of cases) {
    await t.test(c.side, () => assert.deepEqual(Object.fromEntries(new URLSearchParams(previewQuery(d, f, c.side))), c.want));
  }
});

test('inRepo', async (t) => {
  const repo = 'https://github.com/o/r';
  const sha = 'c'.repeat(40);
  const cases: { name: string; url: string; kind: 'link' | 'source'; path: string; want: string }[] = [
    { name: 'image beside the file', url: 'logo.png', kind: 'source', path: 'docs/README.md', want: `${repo}/raw/${sha}/docs/logo.png` },
    { name: 'link beside the file', url: 'manual.md#setup', kind: 'link', path: 'docs/README.md', want: `${repo}/blob/${sha}/docs/manual.md#setup` },
    { name: 'up a folder', url: '../go.mod', kind: 'link', path: 'docs/README.md', want: `${repo}/blob/${sha}/go.mod` },
    { name: 'from the top', url: '/web/x.svg', kind: 'source', path: 'docs/README.md', want: `${repo}/raw/${sha}/web/x.svg` },
    { name: 'at the top', url: 'docs/logo.png', kind: 'source', path: 'README.md', want: `${repo}/raw/${sha}/docs/logo.png` },
    { name: 'out of the commit', url: '../../../../x', kind: 'link', path: 'README.md', want: `${repo}/blob/${sha}/` },
    { name: 'absolute', url: 'https://example.com/a.png', kind: 'source', path: 'README.md', want: 'https://example.com/a.png' },
    { name: 'no scheme', url: '//example.com/a.png', kind: 'source', path: 'README.md', want: '//example.com/a.png' },
    { name: 'a script stays for the sanitizer to drop', url: 'javascript:alert(1)', kind: 'link', path: 'README.md', want: 'javascript:alert(1)' },
    { name: 'place in the text', url: '#usage', kind: 'link', path: 'README.md', want: '#usage' },
  ];
  for (const c of cases) {
    await t.test(c.name, () => assert.equal(inRepo(c.url, c.kind, repo, sha, c.path), c.want));
  }
});

test('changedBlocks', async (t) => {
  const cases: { name: string; was: string[]; is: string[]; want: boolean[] }[] = [
    { name: 'nothing changed', was: ['<h1>a</h1>', '<p>b</p>'], is: ['<h1>a</h1>', '<p>b</p>'], want: [false, false] },
    { name: 'a paragraph changed', was: ['<h1>a</h1>', '<p>b</p>', '<p>c</p>'], is: ['<h1>a</h1>', '<p>B</p>', '<p>c</p>'], want: [false, true, false] },
    { name: 'a block added', was: ['<p>a</p>'], is: ['<p>a</p>', '<p>new</p>'], want: [false, true] },
    { name: 'a block removed', was: ['<p>a</p>', '<p>gone</p>', '<p>c</p>'], is: ['<p>a</p>', '<p>c</p>'], want: [false, false] },
    { name: 'a new file', was: [], is: ['<p>a</p>'], want: [true] },
  ];
  for (const c of cases) {
    await t.test(c.name, () => assert.deepEqual(changedBlocks(c.was, c.is), c.want));
  }
});

test('bytes', async (t) => {
  const cases: [number, string][] = [[0, '0 B'], [1023, '1023 B'], [1024, '1 KB'], [1536, '1.5 KB'], [5 * 1024 * 1024, '5 MB']];
  for (const [n, want] of cases) {
    await t.test(want, () => assert.equal(bytes(n), want));
  }
});
