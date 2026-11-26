import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hunkLines, insertSuggestion, lineDiff, splitSuggestions, type DiffLine, type Part } from './suggestion.ts';

test('splitSuggestions', async (t) => {
  const cases: { name: string; text: string; want: Part[] }[] = [
    { name: 'plain text', text: 'Looks good', want: ['Looks good'] },
    { name: 'one line', text: 'Rename it:\n```suggestion\nconst total = 1;\n```\nThanks', want: ['Rename it:', { suggestion: ['const total = 1;'] }, 'Thanks'] },
    { name: 'several lines', text: '```suggestion\na\n\nb\n```', want: [{ suggestion: ['a', '', 'b'] }] },
    { name: 'empty deletes the lines', text: '```suggestion\n```', want: [{ suggestion: [] }] },
    { name: 'carriage returns', text: 'x\r\n```suggestion\r\na\r\n```\r\n', want: ['x\r', { suggestion: ['a'] }, ''] },
    { name: 'left open runs to the end', text: '```suggestion\na\nb', want: [{ suggestion: ['a', 'b'] }] },
    { name: 'longer fence holds a fence', text: '````suggestion\n```go\n```\n````', want: [{ suggestion: ['```go', '```'] }] },
    { name: 'tildes', text: '~~~ suggestion \na\n~~~', want: [{ suggestion: ['a'] }] },
    { name: 'indented fence drops its indent', text: '  ```suggestion\n    a\n b\n  ```', want: [{ suggestion: ['  a', 'b'] }] },
    { name: 'other fence stays text', text: '```go\n```suggestion\n```', want: ['```go\n```suggestion\n```'] },
    { name: 'other info string', text: '```suggestions\na\n```', want: ['```suggestions\na\n```'] },
    { name: 'inline backticks are not a fence', text: 'use ```suggestion``` blocks', want: ['use ```suggestion``` blocks'] },
    { name: 'shorter close does not close', text: '````suggestion\na\n```\n````', want: [{ suggestion: ['a', '```'] }] },
    { name: 'two suggestions', text: '```suggestion\na\n```\nor\n```suggestion\nb\n```', want: [{ suggestion: ['a'] }, 'or', { suggestion: ['b'] }] },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(splitSuggestions(c.text), c.want));
});

test('hunkLines', async (t) => {
  const hunk = '@@ -10,5 +10,6 @@ func f() {\n a\n-b\n+B\n+C\n c\n\\ No newline at end of file';
  const cases: { name: string; hunk: string; side: string; start: number; end: number; want: string[] | null }[] = [
    { name: 'right line', hunk, side: 'RIGHT', start: 11, end: 11, want: ['B'] },
    { name: 'right range', hunk, side: 'RIGHT', start: 10, end: 13, want: ['a', 'B', 'C', 'c'] },
    { name: 'left range', hunk, side: 'LEFT', start: 10, end: 12, want: ['a', 'b', 'c'] },
    { name: 'trailing newline', hunk: '@@ -1 +1 @@\n-x\n+y\n', side: 'RIGHT', start: 1, end: 1, want: ['y'] },
    { name: 'empty context line', hunk: '@@ -1,2 +1,2 @@\n \n+y', side: 'RIGHT', start: 1, end: 2, want: ['', 'y'] },
    { name: 'past the hunk', hunk, side: 'RIGHT', start: 13, end: 14, want: null },
    { name: 'no header', hunk: ' a', side: 'RIGHT', start: 1, end: 1, want: null },
    { name: 'no lines', hunk: '', side: 'RIGHT', start: 1, end: 1, want: null },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(hunkLines(c.hunk, c.side, c.start, c.end), c.want));
});

test('lineDiff', async (t) => {
  const d = (kind: DiffLine['kind'], text: string): DiffLine => ({ kind, text });
  const cases: { name: string; a: string[]; b: string[]; want: DiffLine[] }[] = [
    { name: 'changed line', a: ['x'], b: ['y'], want: [d('del', 'x'), d('add', 'y')] },
    { name: 'kept around a change', a: ['a', 'x', 'c'], b: ['a', 'y', 'z', 'c'], want: [d('ctx', 'a'), d('del', 'x'), d('add', 'y'), d('add', 'z'), d('ctx', 'c')] },
    { name: 'deleted lines', a: ['a', 'b'], b: [], want: [d('del', 'a'), d('del', 'b')] },
    { name: 'no original', a: [], b: ['a'], want: [d('add', 'a')] },
    { name: 'same', a: ['a'], b: ['a'], want: [d('ctx', 'a')] },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(lineDiff(c.a, c.b), c.want));
});

test('insertSuggestion', async (t) => {
  const cases: { name: string; text: string; at: number; lines: string[]; want: string; caret: number }[] = [
    { name: 'empty', text: '', at: 0, lines: ['a'], want: '```suggestion\na\n```', caret: 19 },
    { name: 'after text', text: 'Try:', at: 4, lines: ['a', 'b'], want: 'Try:\n```suggestion\na\nb\n```', caret: 26 },
    { name: 'between lines', text: 'Try:\nthanks', at: 5, lines: ['a'], want: 'Try:\n```suggestion\na\n```\nthanks', caret: 24 },
    { name: 'mid line', text: 'ab', at: 1, lines: ['x'], want: 'a\n```suggestion\nx\n```\nb', caret: 21 },
    { name: 'empty line', text: '', at: 0, lines: [''], want: '```suggestion\n\n```', caret: 18 },
    { name: 'code with a fence', text: '', at: 0, lines: ['```go', 'x := "`"'], want: '````suggestion\n```go\nx := "`"\n````', caret: 34 },
  ];
  for (const c of cases) {
    await t.test(c.name, () => assert.deepEqual(insertSuggestion(c.text, c.at, c.lines), { text: c.want, caret: c.caret }));
  }
});
