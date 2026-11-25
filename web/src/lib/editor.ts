import { toast } from 'sonner';
import { api } from './api';
import { prefs } from './prefs';
import { Store } from './store';

// A repository's clone is the user's own work tree of it, which the server
// keeps (clones.json) and checks is one, and mirror is dejadiff's bare
// mirror of it, which has every revision of its pull requests.
export interface Clone {
  path: string;
  mirror: string;
}

// clones holds the clones loaded, by owner/repo; cloneDialog the repository
// whose clone the Local clone dialog sets, null while it is closed.
export const clones = new Store<Record<string, Clone>>({});
export const cloneDialog = new Store<{ owner: string; repo: string } | null>(null);

const clonePath = (owner: string, repo: string) => `/repos/${owner}/${repo}/clone`;

export async function loadClone(owner: string, repo: string): Promise<Clone> {
  const c = await api<Clone>(clonePath(owner, repo));
  clones.set((all) => ({ ...all, [`${owner}/${repo}`]: c }));
  return c;
}

// saveClone sets the clone, or forgets it when path is empty; the server
// says why a path is not a clone of the repository.
export async function saveClone(owner: string, repo: string, path: string): Promise<Clone> {
  const c = await api<Clone>(clonePath(owner, repo), { method: 'PUT', body: { path } });
  clones.set((all) => ({ ...all, [`${owner}/${repo}`]: c }));
  return c;
}

export const EDITORS = [['vscode', 'VS Code'], ['cursor', 'Cursor'], ['jetbrains', 'JetBrains'], ['custom', 'Custom']] as const;

// encodePath keeps the slashes of a path and escapes the rest for a link.
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

// editorLink is the link that opens line of file, a path of the diff, in the
// picked editor, in the clone of owner/repo; or why there is none, as what
// to do about it. JetBrains goes through the Toolbox, which knows a project
// by its folder's name and a file by its path in it.
export function editorLink(owner: string, repo: string, file: string, line: number): { href: string } | { why: string } {
  const clone = clones.get()[`${owner}/${repo}`]?.path;
  if (!clone) return { why: `No local clone of ${owner}/${repo}: set one from the ⋯ menu of the pull request or of the repository` };
  const { editor, editorTemplate } = prefs.get();
  const path = `${clone.replace(/[\\/]+$/, '')}/${file}`;
  const at = `${encodePath(path.replaceAll('\\', '/'))}:${line}`;
  switch (editor) {
    case 'cursor':
      return { href: `cursor://file/${at}` };
    case 'jetbrains': {
      const project = clone.split(/[\\/]/).filter(Boolean).at(-1) || '';
      return { href: `jetbrains://idea/navigate/reference?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file)}:${line}` };
    }
    case 'custom':
      if (!editorTemplate.includes('{path}')) return { why: 'The Custom editor has no link: write one with {path} and {line} in the View menu' };
      return { href: editorTemplate.replaceAll('{path}', encodePath(path)).replaceAll('{line}', String(line)) };
    default:
      return { href: `vscode://file/${at}` };
  }
}

// EDITOR_NOTE is what an Open in editor says beside its line.
export const EDITOR_NOTE = 'it opens your clone as it is, which may be at another commit than this diff';

// openInEditor opens the link, or says why there is none.
export function openInEditor(owner: string, repo: string, file: string, line: number) {
  const link = editorLink(owner, repo, file, line);
  if ('why' in link) {
    toast.info(link.why);
    return;
  }
  launch(link.href);
}

// launch hands a link to the browser: a web one in a new tab, an editor's to
// the app that registered its scheme, which leaves the page where it is.
export function launch(href: string) {
  if (/^https?:/i.test(href)) window.open(href, '_blank', 'noopener');
  else location.assign(href);
}

// shellQuote quotes a word for a POSIX shell when it needs it.
const shellQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

// checkoutCommand checks out a revision of pull request number in a clone,
// fetching it from dejadiff's mirror, which pins every revision under
// refs/dejadiff/pull/<n>/<sha>, so it works after GitHub dropped the commit.
export const checkoutCommand = (mirror: string, number: number, sha: string) =>
  `git fetch ${shellQuote(mirror)} refs/dejadiff/pull/${number}/${sha} && git switch --detach FETCH_HEAD`;

// copyCheckout copies the checkout command of a revision, and says so.
export async function copyCheckout(owner: string, repo: string, number: number, sha: string, what: string) {
  try {
    const { mirror } = clones.get()[`${owner}/${repo}`] || (await loadClone(owner, repo));
    await navigator.clipboard.writeText(checkoutCommand(mirror, number, sha));
    toast.success('Copied', { description: `The command that checks out ${what}` });
  } catch (err) {
    toast.error(`Could not copy the checkout command: ${(err as Error).message}`);
  }
}
