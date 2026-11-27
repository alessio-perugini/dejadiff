// Dependency updates: what a lock file's package changes come to.
import { num, plural } from './format.ts';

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
