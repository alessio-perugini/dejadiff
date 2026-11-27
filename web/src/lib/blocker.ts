// What blocks a pull request of yours: the line its row in Your pull
// requests says, from the blocker the server tells (Blocker in blocker.go).
import { plural, shortAge, when } from './format.ts';

// Blocker is what comes next for a pull request of yours: kind is
// conflicts, failing, replies, changes, draft, review, unasked, checks or
// ready. who are the reviewers it waits on (review) or who asked for
// changes (changes), people by login, teams as org/slug, the first owners
// of them code owners of its files; since is when the one asked longest
// ago was asked.
export interface Blocker {
  kind: string;
  who?: string[];
  owners?: number;
  since?: string;
}

// FailedCheck is the first failing check of a head, and its log.
export interface FailedCheck {
  name: string;
  url?: string;
}

// BlockerLine is the line a row says: its words, its tone, its tooltip,
// whether it waits on you, and, for failing checks, the log of the first
// that fails, which the words end with.
export interface BlockerLine {
  text: string;
  tone: 'danger' | 'warning' | 'success' | 'muted';
  title: string;
  yours: boolean;
  check?: FailedCheck;
}

// WHO_SHOWN is how many reviewers the line names; the others it counts.
const WHO_SHOWN = 3;

// reviewer is how a line names a reviewer: @login, or a team by its slug,
// which is all a row has room for.
export const reviewer = (name: string) => `@${name.split('/').pop()}`;

// whoText names the reviewers who, the first owners of them code owners,
// as many as WHO_SHOWN, then how many more.
function whoText(who: string[], owners: number) {
  const shown = who.slice(0, WHO_SHOWN).map(reviewer);
  const parts = owners > 0
    ? [`${shown.slice(0, owners).join(', ')} (${owners === 1 ? 'code owner' : 'code owners'})`, ...shown.slice(owners)]
    : shown;
  const more = who.length - shown.length;
  return parts.join(', ') + (more > 0 ? ` +${more}` : '');
}

// blockerLine is the line of a row blocked by b, with waiting threads
// waiting on your reply and failed the first failing check, once known.
export function blockerLine(b: Blocker, waiting: number, failed?: FailedCheck | null): BlockerLine {
  const who = b.who || [];
  const all = who.map((n, i) => `@${n}${i < (b.owners || 0) ? ' (code owner)' : ''}`).join(', ');
  switch (b.kind) {
    case 'conflicts':
      return { text: 'Conflicts with the base', tone: 'warning', yours: true, title: 'It conflicts with its base branch: update the branch and resolve the conflicts' };
    case 'failing':
      return failed
        ? { text: 'Failing:', tone: 'danger', yours: true, check: failed, title: `${failed.name} fails: open its log` }
        : { text: 'Checks failing', tone: 'danger', yours: true, title: 'A check of its head fails' };
    case 'replies': {
      const n = Math.max(waiting, 1);
      const text = `${plural(n, 'thread')} ${n === 1 ? 'waits' : 'wait'} on your reply`;
      return { text, tone: 'warning', yours: true, title: `${text}: someone else had the last word` };
    }
    case 'changes':
      return { text: `Changes requested by ${whoText(who, 0)}`, tone: 'danger', yours: true, title: `Changes requested by ${all}: push the changes and ask them again` };
    case 'draft':
      return { text: 'Draft: mark it ready for review', tone: 'muted', yours: true, title: 'A draft cannot be merged' };
    case 'unasked':
      return { text: 'Needs an approval, nobody is asked', tone: 'warning', yours: true, title: 'The reviews it requires are missing and GitHub waits for nobody: ask for a review' };
    case 'review': {
      const age = shortAge(b.since);
      const asked = age ? `, asked ${age === 'now' ? 'just now' : `${age} ago`}` : '';
      return {
        text: `Waiting on ${whoText(who, b.owners || 0)}${asked}`,
        tone: 'muted',
        yours: false,
        title: `GitHub waits for the review of ${all}${b.since ? `; the first was asked on ${when(b.since)}` : ''}`,
      };
    }
    case 'checks':
      return { text: 'Checks running', tone: 'muted', yours: false, title: 'The checks of its head have not all reported yet' };
  }
  return { text: 'Ready to merge', tone: 'success', yours: true, title: 'Nothing GitHub tells of holds it back: no conflict, no check failing or running, no review missing' };
}

// firstFailed is the first failing check of checks, as the server lists
// them, the failing ones first; null when none fails.
export function firstFailed(checks: { name: string; url?: string; result: string }[]): FailedCheck | null {
  const c = checks.find((c) => c.result === 'fail');
  return c ? { name: c.name, url: c.url } : null;
}
