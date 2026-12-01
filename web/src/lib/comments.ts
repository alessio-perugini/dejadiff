// Hide comments: the server leaves out of a diff the changes made only to
// comments and blank lines, by the comment style of each file (comments.go);
// in the hunks it keeps, the page dims the lines that are all comment, as it
// dims moved code, by the tokens lib/syntax.js gives them.

// Token is a token of lib/syntax.js: where it starts and ends in the line,
// and its class.
export type Token = readonly [number, number, string];

// hidesComments tells whether a diff is asked for without its comment
// changes: the pref is on, and the engine is not difftastic, which diffs the
// files on its own and would draw the comments anyway.
export const hidesComments = (p: { hideComments: boolean; engine: string }) => p.hideComments && p.engine !== 'difftastic';

// CODE are the lines that start as a comment would and are code all the
// same, as the server has them: a #! line, a #[ attribute and a C
// preprocessor line.
const CODE = /^\s*#(?:[![]|(?:define|elif|else|endif|error|if|ifdef|ifndef|import|include|line|pragma|undef|warning)(?![a-z]))/;
const NONBLANK = /\S/;

// commentOnly tells a line whose every character but blanks is in a comment
// token: one with some code, before its comment or after it, is code. With
// no tokens, as for a language syntax.js does not know, it is code.
export function commentOnly(line: string, tokens: readonly Token[] | undefined): boolean {
  if (!tokens || CODE.test(line)) return false;
  let at = 0;
  let comment = false;
  for (const [start, end, cls] of tokens) {
    if (NONBLANK.test(line.slice(at, start))) return false;
    if (NONBLANK.test(line.slice(Math.max(at, start), end))) {
      if (cls !== 'com') return false;
      comment = true;
    }
    at = Math.max(at, end);
  }
  return comment && !NONBLANK.test(line.slice(at));
}
