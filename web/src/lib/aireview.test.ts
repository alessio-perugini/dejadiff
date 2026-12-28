import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiChosen, aiMatch, aiModels, aiPrompt, aiWith, aiFix, aiSays, attention, elapsed, problem, stepWords } from './aireview.ts';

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
  assert.equal(aiFix('404: model "x" not found').model, true);
  const refused = 'Error: POST "https://ai.example/v1/chat/completions": 400 Bad Request {"type":"invalid_request_error","message":"Invalid publisher model: \'a/b\'."}';
  assert.equal(problem(refused), "Invalid publisher model: 'a/b'. (400 Bad Request)");
  assert.equal(aiFix(refused).model, true);
  assert.equal(aiFix('Error: no valid LLM endpoint configured; one of OCR_LLM_URL').command, 'ocr config provider');
});

test('aiChosen drops a choice ocr no longer takes', () => {
  const mine = { name: 'mine', model: 'm1', models: ['m1'], default: true };
  const held = { name: 'held', models: ['x', 'y'], only: true };
  const all = [mine, held];
  assert.deepEqual(aiChosen(null, all), {});
  assert.deepEqual(aiChosen({ provider: 'mine', model: 'typed' }, all), { provider: 'mine', model: 'typed' });
  assert.deepEqual(aiChosen({ provider: 'held', model: 'z' }, all), {});
  assert.deepEqual(aiChosen({ provider: 'gone', model: 'm' }, all), {});
  assert.deepEqual(aiChosen({ model: 'm' }, []), { model: 'm' });
  assert.deepEqual(aiWith({}, all), { provider: mine, model: 'm1' });
  assert.deepEqual(aiWith({ provider: 'held', model: 'y' }, all), { provider: held, model: 'y' });
});

test('aiModels offers what can review, by name, once each', () => {
  const p = { name: 'mine', models: ['set'] };
  assert.deepEqual(aiModels(p, ['vendor/m-10', 'text-embedding-3', 'vendor/m-9', 'set', 'gpt-image-1', 'whisper-1', 'vendor/bge-m3', 'DeepSeek-OCR', 'flash-vision'], ['mine-only']),
    ['set', 'flash-vision', 'vendor/m-9', 'vendor/m-10', 'mine-only']);
  assert.deepEqual(aiModels({ ...p, only: true }, ['other'], ['typed']), ['set']);
  assert.equal(aiMatch('google/Gemini-3.8-flash', 'gemini 3.8'), true);
  assert.equal(aiMatch('google/Gemini-3.8-flash', 'gemini pro'), false);
  assert.equal(aiMatch('x', ''), true);
});

test('aiPrompt writes each finding with its place, its code and its change', () => {
  const pr = { owner: 'o', repo: 'r', number: 7, title: 'Add it', url: 'https://github.com/o/r/pull/7', headRef: 'feat/it' };
  const text = aiPrompt(pr, { label: 'base → r2', to: 'abc123', model: 'm' }, [
    { id: '3', path: 'b.go', body: 'No test.' },
    { id: '2', path: 'a.go', startLine: 9, line: 10, body: 'Wrong sign.\n\n```suggestion\nreturn a + b\n```' },
    { id: '1', path: 'a.go', line: 2, body: 'Unused.\n\n```suggestion\n```' },
  ], new Map([['2', ['x := 1', 'return a - b // ```']]]));
  assert.match(text, /^# AI review of o\/r#7: Add it\n\n- Pull request: https:\/\/github.com\/o\/r\/pull\/7\n- Branch: `feat\/it`\n- Commit reviewed: `abc123` \(base → r2\)\n- Reviewed by: m\n/);
  assert.match(text, /The 3 findings below come from an automatic review, and may be wrong/);
  assert.equal(text.slice(text.indexOf('## 1.')), [
    '## 1. `a.go`, line 2', 'Unused.', 'Suggested: delete those lines.',
    '## 2. `a.go`, lines 9–10', 'Wrong sign.', 'The code there:', '````\nx := 1\nreturn a - b // ```\n````',
    'Suggested, in place of those lines:', '```\nreturn a + b\n```',
    '## 3. `b.go`', 'No test.\n',
  ].join('\n\n'));
});
