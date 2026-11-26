// The rules the page sanitizes HTML GitHub rendered from Markdown by, the
// description's and the comments', before it shows it: which elements go,
// with all they hold, and which attributes stay. GitHub sanitized it
// already; the page does it again all the same, as what is in it was written
// by others and the page acts with your token. safeHTML in the page walks
// the parsed HTML with these.

// GITHUB is where a relative link or source in GitHub's HTML points.
export const GITHUB = 'https://github.com/';

// DROPPED are the elements that go with all they hold: the ones that run or
// load code, take input or style the page, and the ones the parser reads
// their content of as raw text, or in another namespace, SVG and MathML,
// which could read as something else when the HTML is written out and read
// again, as it is for the threads drawn under a line.
const DROPPED = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'button', 'select', 'textarea',
  'link', 'meta', 'base', 'template', 'svg', 'math', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext',
]);

// dropElement tells whether an element goes: one of DROPPED, or an input
// but a task list's checkbox, of the given type.
export function dropElement(tag: string, type: string | null = null): boolean {
  const name = tag.toLowerCase();
  if (name === 'input') return (type || '').trim().toLowerCase() !== 'checkbox';
  return DROPPED.has(name);
}

const LINKS = new Set(['href', 'xlink:href']);
const SOURCES = new Set(['src', 'srcset', 'poster', 'action', 'formaction', 'data', 'background', 'cite']);

// scheme tells whether a URL, read as the browser reads it, relative ones
// from base, is of one of the schemes; with no base, a relative one is not.
function scheme(url: string, schemes: string[], base: string | null = GITHUB): boolean {
  try {
    return schemes.includes(new URL(url, base ?? undefined).protocol);
  } catch {
    return false;
  }
}

// keepAttribute tells whether an attribute stays: no handler, style or
// srcdoc does; a link stays when it is a place in the text, #name, or http,
// https or mailto, and a source when it is http or https. A srcset stays
// when each of its sources is http or https, and written whole: the page
// does not rewrite it as it does a relative src, from github.com (absolute).
export function keepAttribute(name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (n.startsWith('on') || n === 'style' || n === 'srcdoc') return false;
  if (LINKS.has(n)) return value.startsWith('#') || scheme(value, ['http:', 'https:', 'mailto:']);
  if (n === 'srcset') return value.split(',').every((c) => scheme(c.trim().split(/\s+/)[0], ['http:', 'https:'], null));
  if (SOURCES.has(n)) return scheme(value, ['http:', 'https:']);
  return true;
}

// absolute is a URL of GitHub's HTML as the page uses it: a relative one is
// taken from github.com, not from dejadiff, whose API acts with your token.
export const absolute = (url: string) => new URL(url, GITHUB).href;
