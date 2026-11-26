// GitHub's suggested changes: a review comment on lines of the head may hold
// a fenced block whose info string is "suggestion", the lines it would put
// in place of the ones commented on. These are the pure parts of writing and
// reading one: the page draws them.

// A part of a comment's text: text as written, or a suggestion's lines.
export type Part = string | { suggestion: string[] };

// A line of a suggestion's diff: kept, removed or added.
export interface DiffLine {
  kind: 'ctx' | 'del' | 'add';
  text: string;
}

const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// splitSuggestions cuts a comment's text into its suggestions and the text
// around them, read as GitHub reads Markdown fences: a fence opens with three
// backticks or tildes, or more, after at most three spaces, and closes with a
// line of as many of the same or more; a backtick fence's info string holds no
// backtick. A suggestion is a fence whose info string is "suggestion"; one
// left open runs to the end of the text. The code of any other fence stays
// text, so a "```suggestion" inside it is not one. The lines of a suggestion
// lose the indent its fence had, and a carriage return.
export function splitSuggestions(text: string): Part[] {
  const parts: Part[] = [];
  let plain: string[] = [];
  let fence: { mark: string; indent: number; lines: string[] | null } | null = null;
  const flush = () => {
    if (plain.length) parts.push(plain.join('\n'));
    plain = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (fence) {
      const close = CLOSE.exec(line);
      if (close && close[1][0] === fence.mark[0] && close[1].length >= fence.mark.length) {
        if (fence.lines) parts.push({ suggestion: fence.lines });
        else plain.push(raw);
        fence = null;
      } else if (fence.lines) {
        fence.lines.push(line.replace(new RegExp(`^ {0,${fence.indent}}`), ''));
      } else {
        plain.push(raw);
      }
      continue;
    }
    const open = OPEN.exec(line);
    if (!open || (open[2][0] === '`' && open[3].includes('`'))) {
      plain.push(raw);
      continue;
    }
    const suggestion = open[3].trim() === 'suggestion';
    fence = { mark: open[2], indent: open[1].length, lines: suggestion ? [] : null };
    if (suggestion) flush();
    else plain.push(raw);
  }
  if (fence?.lines) parts.push({ suggestion: fence.lines });
  flush();
  return parts;
}

// hasSuggestion tells whether a comment's text suggests a change.
export const hasSuggestion = (text: string) => splitSuggestions(text).some((p) => typeof p !== 'string');

// hunkLines reads the lines start to end of a side, LEFT or RIGHT, out of a
// diff hunk as GitHub quotes it over a review thread: its @@ header, then its
// lines up to the last one the thread is on. It is null when the hunk does
// not hold them all.
export function hunkLines(hunk: string, side: string, start: number, end: number): string[] | null {
  const rows = hunk.split('\n');
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(rows[0]);
  if (!m || !(start >= 1 && end >= start)) return null;
  let [o, n] = [Number(m[1]), Number(m[2])];
  const left = side === 'LEFT';
  const out: string[] = [];
  for (const row of rows.slice(1)) {
    const sign = row[0];
    // Every line of a hunk starts with its sign, an empty one too: a row
    // without one is the end of the text, and \ says a line has no newline.
    if (!row || sign === '\\') continue;
    const at = left ? o : n;
    if (sign !== (left ? '+' : '-') && at >= start && at <= end) out.push(row.slice(1).replace(/\r$/, ''));
    if (sign !== '+') o++;
    if (sign !== '-') n++;
  }
  return out.length === end - start + 1 ? out : null;
}

// lineDiff diffs the lines a suggestion replaces against its own, by their
// longest common run: the lines kept show as they are, and in a change the
// removed lines come before the added ones.
export function lineDiff(a: string[], b: string[]): DiffLine[] {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: 'ctx', text: a[i++] });
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      out.push({ kind: 'del', text: a[i++] });
    } else {
      out.push({ kind: 'add', text: b[j++] });
    }
  }
  return out;
}

// insertSuggestion puts a suggestion of lines into a comment's text at the
// offset at, on lines of its own, and tells where the caret goes: after it.
// Its fence is longer than any run of backticks in the lines, so code that
// has a fence of its own does not close it.
export function insertSuggestion(text: string, at: number, lines: string[]): { text: string; caret: number } {
  const longest = Math.max(0, ...lines.flatMap((l) => (l.match(/`+/g) || []).map((s) => s.length)));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const [before, after] = [text.slice(0, at), text.slice(at)];
  const head = `${before && !before.endsWith('\n') ? '\n' : ''}${fence}suggestion\n${lines.join('\n')}\n${fence}`;
  const tail = after && !after.startsWith('\n') ? '\n' : '';
  return { text: before + head + tail + after, caret: before.length + head.length };
}
