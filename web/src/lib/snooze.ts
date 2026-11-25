import { api, prPath } from './api';
import type { PR } from './types';

// A snooze keeps a pull request out of the inbox, the bell and the
// notifications until a new revision arrives or, when it has one, its date
// passes (asleep in tracker.go). The server keeps it with the pull request.
export interface Snooze {
  head: string;
  until?: string;
}

// tomorrowAt9 is 9:00 tomorrow, local time.
function tomorrowAt9() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

// SNOOZES are the choices of a Snooze menu: the key of each, its text and
// the date it wakes at, if any, besides the next push.
export const SNOOZES: [string, string, () => Date | undefined][] = [
  ['push', 'Until the next push', () => undefined],
  ['tomorrow', 'Until tomorrow', tomorrowAt9],
  ['week', 'For a week', () => new Date(Date.now() + 7 * 86_400_000)],
];

// snooze snoozes the pull request at head until the next push or until
// until too; with no head it wakes it. It answers the pull request stored.
export const snooze = (ref: { owner: string; repo: string; number: number }, head: string, until?: Date) =>
  api<PR>(`${prPath(ref)}/snooze`, { method: 'PUT', body: { head, until: until?.toISOString() } });

// wakes says when a snooze wakes: at the next push, or by its date, as
// "until Wed, 26 Nov, 09:00".
export const wakes = (z: Snooze) =>
  !z.until ? 'until next push'
    : `until ${new Date(z.until).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
