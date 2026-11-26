import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textDiff, type Row } from './textdiff.ts';

const ctx = (text: string): Row => ({ kind: 'ctx', spans: [{ text, changed: false }] });
const del = (text: string): Row => ({ kind: 'del', spans: [{ text, changed: false }] });
const add = (text: string): Row => ({ kind: 'add', spans: [{ text, changed: false }] });

test('textDiff', async (t) => {
  const cases: { name: string; a: string; b: string; context?: number; want: Row[] }[] = [
    { name: 'alike', a: 'a\nb', b: 'a\nb', want: [] },
    { name: 'line added', a: 'a\nc', b: 'a\nb\nc', want: [ctx('a'), add('b'), ctx('c')] },
    { name: 'from nothing', a: '', b: 'Why', want: [add('Why')] },
    { name: 'to nothing', a: 'Why', b: '', want: [del('Why')] },
    { name: 'carriage returns are line ends', a: 'a\r\nb', b: 'a\nb', want: [] },
    {
      name: 'a word changed in a line',
      a: 'Fixes the cache bug',
      b: 'Fixes the queue bug',
      want: [
        { kind: 'del', spans: [{ text: 'Fixes the ', changed: false }, { text: 'cache', changed: true }, { text: ' bug', changed: false }] },
        { kind: 'add', spans: [{ text: 'Fixes the ', changed: false }, { text: 'queue', changed: true }, { text: ' bug', changed: false }] },
      ],
    },
    {
      name: 'a short line keeps its words marked',
      a: 'Fix the cache',
      b: 'Fix the queue',
      want: [
        { kind: 'del', spans: [{ text: 'Fix the ', changed: false }, { text: 'cache', changed: true }] },
        { kind: 'add', spans: [{ text: 'Fix the ', changed: false }, { text: 'queue', changed: true }] },
      ],
    },
    { name: 'a line rewritten all over shows whole', a: 'Old plan here', b: 'Totally different words', want: [del('Old plan here'), add('Totally different words')] },
    {
      name: 'far lines fold away',
      a: '1\n2\n3\n4\n5\n6\n7',
      b: '1\n2\n3\n4\n5\n6\nseven',
      context: 1,
      want: [{ kind: 'skip', count: 5 }, ctx('6'), del('7'), add('seven')],
    },
    {
      name: 'markup is text',
      a: '<b>x</b>',
      b: '<i>x</i>',
      want: [
        { kind: 'del', spans: [{ text: '<', changed: false }, { text: 'b', changed: true }, { text: '>x</', changed: false }, { text: 'b', changed: true }, { text: '>', changed: false }] },
        { kind: 'add', spans: [{ text: '<', changed: false }, { text: 'i', changed: true }, { text: '>x</', changed: false }, { text: 'i', changed: true }, { text: '>', changed: false }] },
      ],
    },
  ];
  for (const c of cases) await t.test(c.name, () => assert.deepEqual(textDiff(c.a, c.b, c.context), c.want));
});
