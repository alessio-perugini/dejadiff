import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commentOnly, directiveOf, hidesComments, type Token } from './comments.ts';
// @ts-expect-error -- syntax.js is plain JavaScript, without types: the test lexes as the diff does.
import syntax from './syntax.js';

test('commentOnly', async (t) => {
  const cases: { name: string; path: string; lines: string[]; want: boolean[] }[] = [
    { name: 'a // line', path: 'a.go', lines: ['\t// Run runs.'], want: [true] },
    { name: 'code before a comment', path: 'a.go', lines: ['x := 1 // one'], want: [false] },
    { name: 'code after a block comment', path: 'a.js', lines: ['/* a */ f();'], want: [false] },
    { name: 'a block over lines', path: 'a.java', lines: ['/**', ' * Runs.', ' */', 'class A {}'], want: [true, true, true, false] },
    { name: 'a # line', path: 'a.py', lines: ['# Set x.', 'x = 1'], want: [true, false] },
    { name: 'a docstring is a string', path: 'a.py', lines: ['    """Runs."""'], want: [false] },
    { name: 'a #! line is code', path: 'run.sh', lines: ['#!/bin/sh', '# a'], want: [false, true] },
    { name: 'a preprocessor line is code', path: 'a.c', lines: ['#include <a.h>', '#define X 1'], want: [false, false] },
    { name: 'a Rust attribute is code', path: 'a.rs', lines: ['#[derive(Debug)]'], want: [false] },
    { name: 'a blank line is not a comment', path: 'a.go', lines: ['', '   '], want: [false, false] },
    { name: 'a -- line', path: 'q.sql', lines: ['-- all of them', 'select 1;'], want: [true, false] },
    { name: 'no language, no comment', path: 'notes.unknown', lines: ['// a'], want: [false] },
    {
      name: 'a Go directive is code',
      path: 'a.go',
      lines: ['//go:build linux', '//nolint:errcheck', '// +build linux', '// #include <a.h>', '//TODO a', '//', '// a'],
      want: [false, false, false, false, true, true, true],
    },
    { name: 'a // directive outside Go is a comment', path: 'a.ts', lines: ['//go:build linux'], want: [true] },
    {
      name: 'a Dockerfile parser directive is code',
      path: 'docker/Dockerfile.ci',
      lines: ['# syntax=docker/dockerfile:1.4', '# escape = `', '# a = b is said', '# Builds it.'],
      want: [false, false, false, true],
    },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const lang = syntax.languageOf(c.path);
      const directive = directiveOf(c.path);
      let state: unknown = null;
      const got = c.lines.map((line) => {
        if (!lang) return commentOnly(line, undefined, directive);
        const [tokens, next] = syntax.lex(lang, line, state);
        state = next;
        return commentOnly(line, tokens as Token[], directive);
      });
      assert.deepEqual(got, c.want);
    });
  }
});

test('hidesComments', () => {
  assert.equal(hidesComments({ hideComments: true, engine: 'builtin' }), true);
  assert.equal(hidesComments({ hideComments: true, engine: 'delta' }), true);
  assert.equal(hidesComments({ hideComments: true, engine: 'difftastic' }), false);
  assert.equal(hidesComments({ hideComments: false, engine: 'builtin' }), false);
});
