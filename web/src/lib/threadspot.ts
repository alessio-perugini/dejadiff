// Review threads shown on the lines their code moved to: which threads a
// diff asks the server to follow to its right side (threadSpots in
// addressed.go), and what the card of one it followed says.

export interface SpotThread {
  side: string;
  file?: boolean;
  line?: number;
  originalLine?: number;
  commit?: string;
}

export interface SpotRevision {
  n: number;
  sha: string;
  missing?: boolean;
  commits?: { sha: string }[];
}

// LineChange is the server's: the lines a thread was written on, when a
// push changed them, and gone when none of them is left.
export interface LineChange {
  old: string[];
  line: number;
  startLine?: number;
  gone?: boolean;
}

// Spot is where the server found a thread's lines on the right side.
export interface Spot {
  path: string;
  line?: number;
  startLine?: number;
  changed?: LineChange;
}

// linesWhere says what lines a comment is on: "line 12", or "lines 10–12"
// for a range.
export const linesWhere = (start: number | undefined, end: number) => (start && start < end ? `lines ${start}–${end}` : `line ${end}`);

// revisionOf is the first revision dejadiff has whose head is sha, or
// failing that, whose commits hold it, as revisionOf in addressed.go.
export function revisionOf<R extends SpotRevision>(revs: readonly R[], sha: string): R | undefined {
  const have = revs.filter((r) => !r.missing);
  return have.find((r) => r.sha === sha) || have.find((r) => (r.commits || []).some((c) => c.sha === sha));
}

// followed tells whether the diff whose right side is to, the head of a
// revision, asks where a thread's lines are there: one on lines of the
// right side, written on a commit of an earlier revision or an earlier
// commit of that one, that the diff does not already show under a line,
// as it does on the head GitHub finds the thread at (right) or on the
// commit it was written on. The left side keeps its threads where they are.
export function followed(t: SpotThread, revs: readonly SpotRevision[], to: string, right: boolean): boolean {
  if (t.file || t.side !== 'RIGHT' || !((t.originalLine || 0) > 0) || !t.commit || t.commit === to) return false;
  if (right && (t.line || 0) > 0) return false;
  const here = revs.find((r) => !r.missing && r.sha === to);
  const from = revisionOf(revs, t.commit);
  return Boolean(here && from && from.n <= here.n);
}

// spotNote is what the card of a thread the server followed to s says,
// from the lines it was written on, start to end, of written, "r2" or
// "commit 1a2b3c4", to shown, "r3": where it was written when its lines
// are the same, and otherwise, in head, that they changed or are gone,
// then where it was and is. A revision no longer on GitHub may leave
// written unknown.
export function spotNote(s: Spot, start: number | undefined, end: number, written: string, shown: string): { head: string; text: string } {
  const at = linesWhere(start, end);
  if (!s.changed) return { head: '', text: `Written on ${written ? `${written}, ` : ''}${at}.` };
  const since = written ? ` since ${written}` : '';
  if (s.changed.gone) return { head: `Lines gone${since}. `, text: `It was written on ${at}; ${shown} has none of them.` };
  return { head: `Lines changed${since}. `, text: `It was written on ${at}, now on ${linesWhere(s.startLine, s.line || 0)}, the nearest.` };
}
