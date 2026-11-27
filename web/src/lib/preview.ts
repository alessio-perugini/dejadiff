// Showing a file of a diff as it looks: an image's old and new versions,
// and a Markdown file rendered by GitHub with its changed blocks marked. The
// server serves an image only from a diff of the pull request, with the type
// of its extension, and the page shows it only in an <img>, where an SVG
// runs nothing. Markdown comes as GitHub's HTML, which the page sanitizes
// (safehtml.ts) before it shows it.
import { lineDiff } from './suggestion.ts';

const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
const MARKDOWN = new Set(['md', 'markdown', 'mdown', 'mkd', 'mkdn']);

// previewKind is how a file of a diff can show as it looks, by its
// extension: 'image', 'markdown', or '' when it cannot. The server takes
// the same extensions (imageTypes and markdownExts in preview.go).
export function previewKind(path: string): 'image' | 'markdown' | '' {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return IMAGES.has(ext) ? 'image' : MARKDOWN.has(ext) ? 'markdown' : '';
}

// previewQuery asks for a side of a file of the diff from..to: the old side
// is at from, by its old path, and the new one at to, by its new path.
export function previewQuery(d: { from: string; to: string }, f: { old: string; new: string }, side: 'old' | 'new'): string {
  return new URLSearchParams({ from: d.from, to: d.to, side, path: side === 'old' ? f.old : f.new }).toString();
}

// inRepo makes a link or a source of a Markdown file of the repository at
// repoURL, at the commit sha, point where GitHub points it: a relative one
// from the file's folder, or from the top of the repository when it starts
// with "/"; a link to the file's page and a source to its raw bytes. Any
// other URL, and a place in the text, #name, stays as it is.
export function inRepo(url: string, kind: 'link' | 'source', repoURL: string, sha: string, path: string): string {
  if (url.startsWith('#') || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(url)) return url;
  const root = `${repoURL.replace(/\/+$/, '')}/${kind === 'link' ? 'blob' : 'raw'}/${sha}/`;
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const at = new URL(root + folder.split('/').map(encodeURIComponent).join('/'));
  const resolved = new URL(url.startsWith('/') ? url.replace(/^\/+/, '') : url, url.startsWith('/') ? root : at);
  // A link out of the commit, as ../../.., goes to the commit's top instead.
  return resolved.href.startsWith(root) ? resolved.href : root;
}

// LIMIT is the most cells changedBlocks pairs blocks by their longest
// common run in; past it, a block is changed when the old side has no block
// the same.
const LIMIT = 4_000_000;

// changedBlocks tells, for each block of the new side, as their HTML,
// whether it is new or changed: not one kept from the old side, by their
// longest common run.
export function changedBlocks(was: string[], is: string[]): boolean[] {
  if (was.length * is.length > LIMIT) {
    const old = new Set(was);
    return is.map((b) => !old.has(b));
  }
  return lineDiff(was, is).filter((l) => l.kind !== 'del').map((l) => l.kind === 'add');
}

// bytes writes a size in bytes as GitHub does: 1.2 KB, 3.4 MB.
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
}
