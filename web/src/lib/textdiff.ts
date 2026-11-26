// A diff of two texts, such as a pull request's description as it was and
// as it is: by lines, and within a changed line by words, with the lines
// that did not change folded away but for a few around each change. It is
// text only: the page draws each part as text, never as HTML.
import { lineDiff } from './suggestion.ts';

// A run of a line's text, changed or as it was.
export interface Span {
  text: string;
  changed: boolean;
}

// A row of the diff: a line kept, removed or added, or a count of the lines
// kept that it folds away.
export type Row = { kind: 'ctx' | 'del' | 'add'; spans: Span[] } | { kind: 'skip'; count: number };

// LIMIT is the most cells a diff by longest common run may take: past it,
// what changed shows as all of it removed, then all of it added.
const LIMIT = 4_000_000;

// TOKEN cuts a line into words, runs of spaces and single other characters.
const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

const linesOf = (s: string) => (s === '' ? [] : s.split(/\r?\n/));

// diff is lineDiff past what a and b start and end with alike.
function diff(a: string[], b: string[]): { kind: 'ctx' | 'del' | 'add'; text: string }[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const [midA, midB] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  const mid = midA.length * midB.length > LIMIT
    ? [...midA.map((text) => ({ kind: 'del' as const, text })), ...midB.map((text) => ({ kind: 'add' as const, text }))]
    : lineDiff(midA, midB);
  const kept = (text: string) => ({ kind: 'ctx' as const, text });
  return [...a.slice(0, head).map(kept), ...mid, ...a.slice(a.length - tail).map(kept)];
}

// words marks the words of a removed line and of the line added for it
// that differ, when a third of them or more stay for that to read: a line rewritten
// all over shows whole instead.
function words(was: string, is: string): [Span[], Span[]] {
  const ops = diff(was.match(TOKEN) || [], is.match(TOKEN) || []);
  const kept = ops.filter((o) => o.kind === 'ctx' && o.text.trim()).reduce((n, o) => n + o.text.length, 0);
  if (kept * 3 < Math.min(was.length, is.length)) return [[{ text: was, changed: false }], [{ text: is, changed: false }]];
  const spans = (kind: 'del' | 'add') => {
    const out: Span[] = [];
    for (const o of ops) {
      if (o.kind !== 'ctx' && o.kind !== kind) continue;
      const changed = o.kind === kind;
      const last = out.at(-1);
      if (last?.changed === changed) last.text += o.text;
      else out.push({ text: o.text, changed });
    }
    return out;
  };
  return [spans('del'), spans('add')];
}

// textDiff diffs b against a, keeping context lines kept around each
// change and folding the others away. Two texts with the same lines, if
// not the same line ends, have no rows.
export function textDiff(a: string, b: string, context = 2): Row[] {
  const ops = diff(linesOf(a), linesOf(b));
  if (ops.every((o) => o.kind === 'ctx')) return [];
  const rows: Row[] = ops.map((o) => ({ kind: o.kind, spans: [{ text: o.text, changed: false }] }));
  // A run of removed lines and the run of added ones after it pair up, one
  // by one, for their words.
  for (let i = 0; i < ops.length;) {
    let j = i;
    while (j < ops.length && ops[j].kind === 'del') j++;
    let k = j;
    while (k < ops.length && ops[k].kind === 'add') k++;
    for (let n = 0; n < Math.min(j - i, k - j); n++) {
      const [del, add] = words(ops[i + n].text, ops[j + n].text);
      (rows[i + n] as { spans: Span[] }).spans = del;
      (rows[j + n] as { spans: Span[] }).spans = add;
    }
    i = Math.max(k, i + 1);
  }
  const near = ops.map(() => false);
  ops.forEach((o, i) => {
    if (o.kind === 'ctx') return;
    for (let n = Math.max(0, i - context); n <= Math.min(ops.length - 1, i + context); n++) near[n] = true;
  });
  const out: Row[] = [];
  rows.forEach((r, i) => {
    if (near[i]) return out.push(r);
    const last = out.at(-1);
    if (last?.kind === 'skip') last.count++;
    else out.push({ kind: 'skip', count: 1 });
  });
  return out;
}
