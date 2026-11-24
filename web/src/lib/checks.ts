// CHECKS names the state of a pull request's checks, as GitHub reports it:
// [words, result, why].
export const CHECKS: Record<string, [string, Result, string]> = {
  SUCCESS: ['checks passing', 'pass', 'The checks of its head pass'],
  FAILURE: ['checks failing', 'fail', 'A check of its head failed'],
  ERROR: ['checks failing', 'fail', 'A check of its head errored'],
  PENDING: ['checks pending', 'wait', 'The checks of its head are still running'],
  EXPECTED: ['checks pending', 'wait', 'A check of its head has not reported yet'],
};

export type Result = 'pass' | 'fail' | 'wait' | 'skip';

// GLYPHS mark a check or a step by its result.
export const GLYPHS: Record<Result, string> = { pass: '✓', fail: '✗', wait: '●', skip: '–' };
export const RESULT_WORDS: Record<Result, string> = { fail: 'failing', wait: 'pending', pass: 'passing', skip: 'skipped' };
// RESULT_TONE colours a result.
export const RESULT_TONE: Record<Result, string> = { pass: 'text-success', fail: 'text-danger', wait: 'text-warning', skip: 'text-muted-foreground' };
