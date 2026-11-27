// Dependency updates: what a lock file's package changes come to, and which
// pull requests a bot opened, which bulk Approve takes.
import { num, plural } from './format.ts';
import { skipped, split } from './selection.ts';

// DepChange is a package whose versions a lock file changes, as the deps
// endpoint lists them (DepChange in deps.go).
export interface DepChange {
  name: string;
  change: 'added' | 'removed' | 'updated';
  old?: string[];
  new?: string[];
  major?: boolean;
}

// depsCount says what the changes of a lock file come to, for the line over
// its table: "3 packages: 2 updated (1 major), 1 added".
export function depsCount(changes: readonly DepChange[]): string {
  if (!changes.length) return 'No package changes its version';
  const n = (kind: DepChange['change']) => changes.filter((c) => c.change === kind).length;
  const major = changes.filter((c) => c.major).length;
  const parts = [
    n('updated') && `${num(n('updated'))} updated${major ? ` (${num(major)} major)` : ''}`,
    n('added') && `${num(n('added'))} added`,
    n('removed') && `${num(n('removed'))} removed`,
  ].filter(Boolean);
  return `${plural(changes.length, 'package')}: ${parts.join(', ')}`;
}

// byBot tells a pull request a bot opened, as Dependabot or Renovate: the
// listing says so (bot), or its author is named as an app, "name[bot]" as
// GitHub's REST API has it or "app/name" as its search does.
export function byBot(sum: { author: string; bot?: boolean }): boolean {
  return Boolean(sum.bot) || sum.author.endsWith('[bot]') || sum.author.startsWith('app/');
}

// approvals parts rows for bulk Approve: it takes the pull requests a bot
// opened whose checks pass, synced at their head (synced), which the review
// is posted on. Never your own: a bot opened them. skips says what it left
// out, for its message: ", skipped 2 not opened by a bot".
export function approvals<T>(rows: readonly T[], sum: (row: T) => { author: string; bot?: boolean; ci?: string }, synced: (row: T) => boolean) {
  const out = split(rows, (row) => byBot(sum(row)) && sum(row).ci === 'SUCCESS' && synced(row));
  const notBot = out.skip.filter((row) => !byBot(sum(row))).length;
  const failing = out.skip.filter((row) => byBot(sum(row)) && sum(row).ci !== 'SUCCESS').length;
  const skips = skipped(notBot, 'not opened by a bot') + skipped(failing, 'whose checks do not pass')
    + skipped(out.skip.length - notBot - failing, 'not synced yet');
  return { ...out, skips };
}
