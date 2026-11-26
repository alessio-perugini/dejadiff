import { test } from 'node:test';
import assert from 'node:assert/strict';
import { absolute, dropElement, keepAttribute } from './safehtml.ts';

test('dropElement', async (t) => {
  const cases: { name: string; tag: string; type?: string; want: boolean }[] = [
    { name: 'script', tag: 'script', want: true },
    { name: 'script in capitals', tag: 'SCRIPT', want: true },
    { name: 'style', tag: 'style', want: true },
    { name: 'iframe', tag: 'iframe', want: true },
    { name: 'svg', tag: 'svg', want: true },
    { name: 'math', tag: 'math', want: true },
    { name: 'noscript', tag: 'noscript', want: true },
    { name: 'form', tag: 'form', want: true },
    { name: 'text input', tag: 'input', type: 'text', want: true },
    { name: 'input with no type', tag: 'input', want: true },
    { name: 'task list box', tag: 'input', type: 'checkbox', want: false },
    { name: 'task list box in capitals', tag: 'INPUT', type: 'CheckBox', want: false },
    { name: 'paragraph', tag: 'p', want: false },
    { name: 'link', tag: 'a', want: false },
    { name: 'image', tag: 'img', want: false },
    { name: 'code block', tag: 'pre', want: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(dropElement(c.tag, c.type ?? null), c.want));
});

test('keepAttribute', async (t) => {
  const cases: { name: string; attr: string; value: string; want: boolean }[] = [
    { name: 'onerror', attr: 'onerror', value: 'alert(1)', want: false },
    { name: 'onclick in capitals', attr: 'OnClick', value: 'alert(1)', want: false },
    { name: 'style', attr: 'style', value: 'position:fixed', want: false },
    { name: 'srcdoc', attr: 'srcdoc', value: '<script>alert(1)</script>', want: false },
    { name: 'javascript link', attr: 'href', value: 'javascript:alert(1)', want: false },
    { name: 'javascript link in capitals', attr: 'href', value: 'JaVaScRiPt:alert(1)', want: false },
    { name: 'javascript link with a tab', attr: 'href', value: 'java\tscript:alert(1)', want: false },
    { name: 'javascript link after spaces', attr: 'href', value: '  javascript:alert(1)', want: false },
    { name: 'javascript in xlink', attr: 'xlink:href', value: 'javascript:alert(1)', want: false },
    { name: 'data link', attr: 'href', value: 'data:text/html,<script>alert(1)</script>', want: false },
    { name: 'vbscript link', attr: 'href', value: 'vbscript:msgbox(1)', want: false },
    { name: 'https link', attr: 'href', value: 'https://example.com/', want: true },
    { name: 'mailto link', attr: 'href', value: 'mailto:a@example.com', want: true },
    { name: 'relative link', attr: 'href', value: '/o/r/pull/1', want: true },
    { name: 'place in the text', attr: 'href', value: '#user-content-fn-1', want: true },
    { name: 'javascript source', attr: 'src', value: 'javascript:alert(1)', want: false },
    { name: 'data source', attr: 'src', value: 'data:image/svg+xml,<svg onload=alert(1)>', want: false },
    { name: 'mailto source', attr: 'src', value: 'mailto:a@example.com', want: false },
    { name: 'https source', attr: 'src', value: 'https://user-images.githubusercontent.com/1.png', want: true },
    { name: 'srcset with a bad candidate', attr: 'srcset', value: 'https://x/1.png 1x, javascript:alert(1) 2x', want: false },
    { name: 'relative srcset', attr: 'srcset', value: '/api/prs 1x', want: false },
    { name: 'srcset', attr: 'srcset', value: 'https://x/1.png 1x, https://x/2.png 2x', want: true },
    { name: 'form action', attr: 'formaction', value: 'javascript:alert(1)', want: false },
    { name: 'class', attr: 'class', value: 'user-mention', want: true },
    { name: 'checkbox state', attr: 'checked', value: '', want: true },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(keepAttribute(c.attr, c.value), c.want));
});

test('absolute', async (t) => {
  const cases: { name: string; url: string; want: string }[] = [
    { name: 'relative path', url: '/o/r/pull/1', want: 'https://github.com/o/r/pull/1' },
    { name: 'relative name', url: 'x', want: 'https://github.com/x' },
    { name: 'no scheme', url: '//example.com/a.png', want: 'https://example.com/a.png' },
    { name: 'absolute', url: 'https://user-images.githubusercontent.com/1.png', want: 'https://user-images.githubusercontent.com/1.png' },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(absolute(c.url), c.want));
});
