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

// GO_DIRECTIVE are the // lines Go and its tools read, as the server has
// them: // and a lower-case letter or a digit right after it (//go:build,
// //nolint), a // +build constraint and a cgo preamble's // # lines.
const GO_DIRECTIVE = /^\s*\/\/(?:[a-z0-9#+]|[ \t]+[#+])/;
// DOCKER_DIRECTIVE is the form of a Dockerfile's parser directives,
// # name=value, as in # syntax=docker/dockerfile:1.
const DOCKER_DIRECTIVE = /^\s*#[ \t]*[A-Za-z]+\s*=/;

// directiveOf is the lines of the file at path that are written as comments
// and read as code, by the kind of file as the server tells it, null for a
// kind without such lines.
export function directiveOf(path: string): RegExp | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name.endsWith('.go')) return GO_DIRECTIVE;
  if (name === 'dockerfile' || name === 'containerfile' || name.startsWith('dockerfile.') || name.startsWith('containerfile.')
    || name.endsWith('.dockerfile')) return DOCKER_DIRECTIVE;
  return null;
}

// commentOnly tells a line whose every character but blanks is in a comment
// token: one with some code, before its comment or after it, is code, as is
// one directive (directiveOf) takes for code. With no tokens, as for a
// language syntax.js does not know, it is code.
export function commentOnly(line: string, tokens: readonly Token[] | undefined, directive: RegExp | null = null): boolean {
  if (!tokens || CODE.test(line) || directive?.test(line)) return false;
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
