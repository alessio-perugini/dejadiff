// The code over the hunk GitHub quotes on a review thread, which the quote
// leaves out: where it ends, and which lines to ask the server for.

import { revisionOf, type SpotRevision } from './threadspot.ts';

// ABOVE_STEP is how many lines over a hunk show at a time, as an expander
// of the diff does, and ABOVE_MAX the most one request gets.
export const ABOVE_STEP = 20;
export const ABOVE_MAX = 2000;

// HunkTop is the first line of a hunk on a side: its number and its text.
export interface HunkTop {
  line: number;
  text: string;
}

const bare = (s: string) => s.replace(/\r$/, '');

// hunkTop finds the first line of a hunk on a side, LEFT or RIGHT; null when
// the hunk has none there.
export function hunkTop(hunk: string, side: string): HunkTop | null {
  const [head, ...rows] = hunk.split('\n');
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(head);
  const left = side === 'LEFT';
  const first = rows.find((r) => r[0] === ' ' || r[0] === (left ? '-' : '+'));
  return m && first !== undefined ? { line: Number(m[left ? 1 : 2]), text: bare(first.slice(1)) } : null;
}

// aboveRev is the commit whose file a thread's hunk numbers on its side: the
// one it was written on, or on the left that commit's merge base. It is null
// when no revision dejadiff has holds the commit.
export function aboveRev(t: { side: string; commit?: string }, revs: readonly (SpotRevision & { base?: string })[]): string | null {
  const rev = t.commit ? revisionOf(revs, t.commit) : undefined;
  return (rev && (t.side === 'LEFT' ? rev.base : t.commit)) || null;
}

// aboveRange is what to ask for to show count more lines over line: them and
// line itself, which tells whether the file is the one the hunk quotes.
export function aboveRange(line: number, count: number): { start: number; count: number } {
  const n = Math.min(count, line - 1, ABOVE_MAX - 1);
  return { start: line - n, count: n + 1 };
}

// aboveLines takes the lines the server answered to aboveRange: the ones
// over a line whose text is text, or null when that line is another.
export function aboveLines(lines: readonly string[], asked: number, text: string): string[] | null {
  const got = lines.map(bare);
  return got.length === asked && got[asked - 1] === text ? got.slice(0, -1) : null;
}
