import type { PR } from './types';

// Helpers on a tracked pull request, as the old app.js had them.
export const available = (pr: PR) => (pr.revisions || []).filter((r) => !r.missing);
export const headOf = (pr: PR) => (pr.revisions || []).at(-1)?.sha;
export const revByN = (pr: PR, n: number | string) => (pr.revisions || []).find((r) => r.n === Number(n));
export const stateOf = (pr: { state?: string; draft?: boolean }) => (pr.state === 'OPEN' && pr.draft ? 'draft' : (pr.state || 'unknown').toLowerCase());

// TITLE_PREFIX is the ticket a title starts with, as "META-6065(sign-it):",
// which the list writes apart.
const TITLE_PREFIX = /^([A-Z][A-Z0-9]+-\d+)(\([^)]{1,40}\))?:\s*/;

// titleParts splits the ticket prefix off a title, its scope apart.
export function titleParts(title: string): { ticket?: string; scope?: string; rest: string } {
  const m = TITLE_PREFIX.exec(title);
  return m ? { ticket: m[1], scope: m[2], rest: title.slice(m[0].length) } : { rest: title };
}

// KIND_LABEL says how a revision came.
export const KIND_LABEL: Record<string, string> = { initial: 'first push', push: 'pushed', 'force-push': 'force-pushed' };
