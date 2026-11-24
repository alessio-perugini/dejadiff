import { useSyncExternalStore } from 'react';

// The page lives in the hash, as before, so links of the old page and the
// server's redirects (/owner/repo/pull/1 → #/pr/owner/repo/1) keep working:
//   #/                       home
//   #/r/owner/repo?query     a repository's inbox
//   #/pr/owner/repo/123?q    a pull request
export type Route =
  | { name: 'home' }
  | { name: 'repo'; owner: string; repo: string; query: URLSearchParams }
  | { name: 'pr'; owner: string; repo: string; number: number; query: URLSearchParams };

export function parseHash(hash: string): Route {
  const [path, qs = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  // GitHub ignores case in names; the server keeps them in lower case.
  const owner = parts[1]?.toLowerCase();
  const repo = parts[2]?.toLowerCase();
  const query = new URLSearchParams(qs);
  if (parts[0] === 'pr' && parts.length === 4 && /^\d+$/.test(parts[3])) return { name: 'pr', owner, repo, number: Number(parts[3]), query };
  if (parts[0] === 'r' && parts.length === 3) return { name: 'repo', owner, repo, query };
  return { name: 'home' };
}

const subscribe = (l: () => void) => {
  window.addEventListener('hashchange', l);
  return () => window.removeEventListener('hashchange', l);
};

// useHash is the hash; components parse it with useMemo(parseHash) so a
// route object stays the same while the hash does.
export const useHash = () => useSyncExternalStore(subscribe, () => location.hash);

export const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] || '');

export function prHash(pr: { owner: string; repo: string; number: number }, params: Record<string, string | number | null | undefined> = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null) qs.set(k, String(v));
  const s = qs.toString();
  return `#/pr/${pr.owner}/${pr.repo}/${pr.number}${s ? '?' + s : ''}`;
}

export const repoHash = (owner: string, repo: string, qs = '') => `#/r/${owner}/${repo}${qs ? '?' + qs : ''}`;

// TRACK_INPUT reads a pull request (owner/repo#123, a GitHub URL) or a repository (owner/repo).
const TRACK_INPUT = /^(?:(?:https?:\/\/)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:(?:\/pulls?\/|#)(\d+))?(?:[/?#].*)?$/;

// targetHash is the address of what text names, or null when it names nothing.
export function targetHash(text: string) {
  const m = TRACK_INPUT.exec(text.trim());
  return m && (m[3] ? `#/pr/${m[1]}/${m[2]}/${m[3]}` : `#/r/${m[1]}/${m[2]}`);
}
