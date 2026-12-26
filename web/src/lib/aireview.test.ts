import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiFix, aiSays, attention, elapsed, problem, stepWords } from './aireview.ts';

test('aiSays tells how a review goes', () => {
  for (const [a, want] of [
    [{ status: 'running' }, 'Starting'],
    [{ status: 'running', total: 19 }, 'Reviewing, 0 of 19 files done'],
    [{ status: 'running', total: 1, done: 1 }, 'Reviewing, 1 of 1 file done'],
    [{ status: 'done', findings: 3, open: 1 }, '1 finding to go through'],
    [{ status: 'done', findings: 3 }, 'All findings gone through'],
    [{ status: 'done' }, 'No findings'],
    [{ status: 'interrupted' }, 'Interrupted'],
  ] as const) assert.equal(aiSays(a)[0], want);
});

test('attention is for a review that ended unseen, not one cancelled', () => {
  assert.deepEqual([{ status: 'running' }, { status: 'done' }, { status: 'done', seen: true }, { status: 'failed' }, { status: 'cancelled' }].map((a) => attention(a as never)),
    [false, true, false, true, false]);
});

test('elapsed, stepWords and errors read as words', () => {
  assert.equal(elapsed('2026-01-01T00:00:00Z', '2026-01-01T00:00:59Z'), '59s');
  assert.equal(elapsed('2026-01-01T00:00:00Z', '2026-01-01T00:02:05Z'), '2m 05s');
  assert.equal(elapsed('', ''), '');
  assert.equal(stepWords({ kind: 'read', at: '' }, true), 'Reading');
  assert.equal(stepWords({ kind: 'new_tool', at: '' }, false), 'Worked');
  const error = 'ocr: exit status 1: [ocr] 3 file(s) changed\nError: no provider configured\n[ocr] Session: 1';
  assert.equal(problem(error), 'no provider configured');
  assert.equal(problem('ocr: exit status 1: boom'), 'boom');
  assert.equal(problem('Error: review failed (timeout): too slow'), 'too slow');
  assert.equal(aiFix(error).command, 'ocr llm test');
  assert.equal(aiFix('review incomplete').command, undefined);
});
