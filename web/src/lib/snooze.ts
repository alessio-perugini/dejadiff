import { api, prPath } from './api';
import type { PR } from './types';

// A snooze keeps a pull request out of the inbox, the bell and the
// notifications until a new revision arrives or, when it has one, its date
// passes or the state it waits for holds: on "checks" the checks of the head
// pass, on "approved" the reviews approve it (asleep in tracker.go). The
// server keeps it with the pull request.
export interface Snooze {
  head: string;
  until?: string;
  on?: 'checks' | 'approved';
}

// Wake is what a snooze waits for besides the next push: a date, a state of
// the pull request, or nothing more.
export type Wake = Date | Snooze['on'];

// tomorrowAt9 is 9:00 tomorrow, local time.
function tomorrowAt9() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

type Choice = [string, string, () => Wake];

// snoozes are the choices of a Snooze menu for a pull request whose head's
// checks are ci and whose reviews decide decision: the key of each, its text
// and what it wakes on besides the next push. Until its checks pass shows
// only while the head has checks that have not passed, Until it is approved
// only while GitHub requires a review it has not got.
export const snoozes = (ci?: string, decision?: string): Choice[] => [
  ['push', 'Until the next push', () => undefined],
  ...(ci && ci !== 'SUCCESS' ? [['checks', 'Until its checks pass', () => 'checks'] as Choice] : []),
  ...(decision && decision !== 'APPROVED' ? [['approved', 'Until it is approved', () => 'approved'] as Choice] : []),
  ['tomorrow', 'Until tomorrow', tomorrowAt9],
  ['week', 'For a week', () => new Date(Date.now() + 7 * 86_400_000)],
];

// snooze snoozes the pull request at head until the next push or until what
// wake names too; with no head it wakes it. It answers the pull request stored.
export const snooze = (ref: { owner: string; repo: string; number: number }, head: string, wake?: Wake) =>
  api<PR>(`${prPath(ref)}/snooze`, {
    method: 'PUT',
    body: { head, until: wake instanceof Date ? wake.toISOString() : undefined, on: typeof wake === 'string' ? wake : undefined },
  });

// wakes says when a snooze wakes: at the next push, once checks pass or it
// is approved, or by its date, as "until Wed, 26 Nov, 09:00".
export const wakes = (z: Snooze) =>
  z.on === 'checks' ? 'until checks pass'
    : z.on === 'approved' ? 'until approved'
      : !z.until ? 'until next push'
        : `until ${new Date(z.until).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
