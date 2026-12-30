// @ts-nocheck
/* The diff: the files of a diff with their headers and the file tree,
   each file's lines built in chunks as they come near
   the screen, the lines a gap hides on demand, moved code, word changes and
   syntax colours, and the range-diff of the Commits tab. It builds the DOM
   itself, without React, as the old page did: a diff of 2,000 files opens
   in under half a second. The pull request page (features/pr/engine.js)
   draws it into its content; the review threads and drafts inside it are
   HTML too. Its colours are the diff's own (.diff-scope, styles/diff.css). */

import syntax from '@/lib/syntax.js';
import { commentOnly, directiveOf, hidesComments } from '@/lib/comments';
import { EDITOR_NOTE, editorLink } from '@/lib/editor';
import { mineWhy } from '@/lib/owners';
import { bytes, changedBlocks, inRepo, previewKind, previewQuery } from '@/lib/preview';
import { depsCount } from '@/lib/deps';
import {
  chainFilter,
  defaulted,
  defaultsOn,
  dropped,
  fileFilterList,
  filterNamed,
  filtersNamed,
  filtersOn,
  hidesText,
  isOn,
  keptOff,
  nameTaken,
  offRenamed,
  offToggled,
  onDropped,
  onRenamed,
  pathFilter,
  renamed,
  sameOn,
  savedAs,
  toggled,
  triageChips,
} from '@/lib/filefilters';
import {
  again,
  api,
  commentLine,
  compare,
  current,
  diffParams,
  draftAct,
  draftItem,
  draftsOf,
  drawReview,
  effortChip,
  el,
  engineOptions,
  esc,
  escaped,
  fetchView,
  find,
  fixedPanel,
  focusItem,
  fold,
  groupNote,
  groupTitle,
  hiddenText,
  hunk,
  jumpTo,
  keepFocus,
  lineNotes,
  threadSpot,
  threadPath,
  threadHere,
  lines,
  load,
  markFile,
  menu,
  noteHTML,
  num,
  openComposer,
  openLine,
  ownerGroups,
  ownerMark,
  ownerName,
  ownership,
  pinKeeper,
  pinned,
  plural,
  prHash,
  prPath,
  prefs,
  push,
  roveStop,
  safeHTML,
  say,
  screenBottom,
  scrollToFile,
  scrollToLine,
  search,
  showPicked,
  shown,
  sideLit,
  step,
  stickyOffset,
  threadAct,
  threadBox,
  threadHidden,
  threadKept,
  threadShown,
  threadsOf,
  up,
  unviewed,
  updateView,
  view,
  viewed,
  viewedQueue,
  when,
  setViewedQueue,
} from '@/features/pr/engine.js';
import { aiAct, aiFindingBox, aiFindings } from '@/features/pr/ai.js';

// ---------- diff rendering ----------
//
// A diff arrives as its list of files with their line counts. A file's patch
// is fetched when the file is open and comes near the screen, batched with
// its neighbours; a big patch is drawn in chunks, each when it comes near
// the screen and dropped again when it goes far away. However big the diff,
// the page only holds what is around the screen.

const STATUS = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', C: 'copied', T: 'type changed' };
const CHUNK = 400; // lines drawn together
const MAX_BLOCK = 4 * CHUNK; // change blocks over this many lines are cut by pair
// sizes are what the style draws a diff with, in px, which big diffs are laid
// out with before they are drawn: a line of table.diff and of pre.ansi, and a
// closed file. readSizes takes them from the style.
const sizes = { line: 20, ansiLine: 18, closedFile: 40 };
function readSizes() {
  const css = getComputedStyle(document.documentElement);
  sizes.line = parseFloat(css.getPropertyValue('--code-lh')) || 20;
  sizes.ansiLine = parseFloat(css.getPropertyValue('--ansi-lh')) || 18;
  // A closed file is its header, which styles shape: measured on one, with
  // its Comment and its tallest Viewed box.
  const probe = el('section', { class: 'file collapsed', style: 'position: absolute; visibility: hidden; content-visibility: visible' },
    el('div', { class: 'file-head' }, el('span', { class: 'fpath' }, 'x'), el('button', { class: 'btn small ctl comment' }, 'Comment'),
      el('label', { class: 'viewed' }, el('input', { type: 'checkbox' }), 'Viewed', el('span', { class: 'scope' }, '· r1→r2'))));
  (document.querySelector('.pr-page') || document.body).append(probe);
  sizes.closedFile = probe.offsetHeight || 40;
  probe.remove();
}
const LIST_SLICE = 1000; // file tree rows built per task
const MAX_LINE = 1000; // characters shown before a long line is cut
const LEX_LINE = 4 * MAX_LINE; // characters of a line its syntax colours are found in
const AUTO_OPEN_FILE = 2000; // changed lines over which a file starts closed
const AUTO_OPEN_TOTAL = 100000; // changed lines opened before the rest start closed
const BODY_CACHE = 64 << 20; // characters of patches kept per pull request page
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HUNK_RANGE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const HUNK_TEXT = /^(@@ [^@]* @@)(.*)$/; // a hunk header's ranges, and the function git names after them
// A line that starts a function, as git finds the one a hunk header names
// when no pattern is set for the file's language: any that starts with a
// letter, an underscore or a dollar, which a declaration that is no
// function does too.
const FUNC_LINE = /^[A-Za-z_$]/;
const PIN_LINE = 200; // characters of such a line kept in sight
const DIFF_CONTEXT = 3; // lines a patch keeps around each change
const EXPAND_STEP = 20; // lines an expander shows at a time
const EXPAND_MAX = 2000; // lines one request for a gap asks for, most the server returns

const fileKey = (f) => `${f.old}\0${f.new}`;

// ---------- the lines on GitHub ----------

const REPLAYED = 'No link: the left side is the old revision replayed onto the new base, a tree dejadiff wrote that GitHub does not have';
const STACKED = 'No link: the diff of a stack folds its pull requests into one, which GitHub does not show';

// gitHubOf is where the files and lines of diff d are on GitHub, or null for
// the diff of a stack, whose sides GitHub has not got. The right side of the
// pull request's head opens on its Files changed page, where a comment goes,
// and so does its base on the left; any other commit opens the file as it
// has it, at the line, in the numbers the diff shows. A file's anchor on
// that page comes from pathAnchor, '' while there is none.
function gitHubOf(pr, d) {
  if (d.members) return null;
  const repo = pr.url.replace(/\/pull\/\d+\/?$/, '');
  const head = pr.revisions?.at(-1);
  const onPR = Boolean(head) && d.to === head.sha;
  const baseOnPR = onPR && d.from === head.base;
  const files = (anchor, n = '') => `${pr.url}/files#diff-${anchor}${n}`;
  // plain=1 keeps a Markdown file as text, where #L12 is a line.
  const blob = (sha, path, n) => `${repo}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}${n ? `?plain=1#L${n}` : ''}`;
  return {
    line: (f, side, n, anchor) => {
      if (side === '+') return { href: onPR && anchor ? files(anchor, `R${n}`) : blob(d.to, f.new, n) };
      if (d.rebased) return { why: REPLAYED };
      return { href: baseOnPR && anchor ? files(anchor, `L${n}`) : blob(d.from, f.old, n) };
    },
    file: (f, anchor) => {
      if (onPR && anchor) return files(anchor);
      if (f.status !== 'D') return blob(d.to, f.new);
      return d.rebased ? null : blob(d.from, f.old);
    },
  };
}

// pathAnchor is the hex SHA-256 of a path, which names the file on the Files
// changed page of a pull request. Browsers compute it only on a secure page,
// as localhost is; elsewhere it is '', and links go to the file instead.
async function pathAnchor(path) {
  if (!globalThis.crypto?.subtle) return '';
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path));
  return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// lineAt is the side and number of the line of a code cell, the number
// shown before it: in split view the cell's own, in unified view the new
// one, or the old one on a removed line. A hunk's band has none.
function lineAt(code) {
  const ln = code.previousElementSibling;
  if (!ln?.matches('td.ln')) return null;
  const split = code.closest('table').classList.contains('split');
  const before = ln.previousElementSibling?.matches('td.ln') ? ln.previousElementSibling : null;
  const left = split ? !ln.previousElementSibling : false;
  const n = parseInt(ln.textContent, 10);
  if (n > 0) return { side: left ? '-' : '+', n };
  const o = !split && before && parseInt(before.textContent, 10);
  return o > 0 ? { side: '-', n: o } : null;
}

// nearObserver tells elements, through their onNear, when they come within
// a few screens of the viewport and when they leave it.
function nearObserver(page) {
  page.observer?.disconnect();
  page.observer = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.onNear?.(e.isIntersecting);
  }, { rootMargin: '1500px 0px' });
  return page.observer;
}

// headSize tells a file how tall its header is, which wraps on a narrow
// window: the header of the hunk being read sticks under it (pinRow).
const headSize = new ResizeObserver((entries) => {
  for (const e of entries) e.target.parentElement?.style.setProperty('--file-head-h', `${e.target.offsetHeight}px`);
});

// lazyBox holds drawn HTML only while it is near the screen; away from it
// the box keeps its height and drops its content.
function lazyBox(near, height, draw) {
  const box = el('div', { class: 'chunk' });
  box.style.height = `${height}px`;
  let shown = false;
  box.onNear = (isNear) => {
    if (isNear && !shown) {
      box.innerHTML = draw();
      showPicked(box);
      box.style.height = '';
      shown = true;
    } else if (!isNear && shown && box.offsetParent !== null) { // a closed file's box measures 0: leave it
      box.style.height = `${box.offsetHeight}px`;
      box.textContent = '';
      shown = false;
    }
  };
  near.observe(box);
  return box;
}

// dirOf is the folder of a path, with its slash: "src/app/" for
// "src/app/main.go", "" at the top.
const dirOf = (path) => path.slice(0, path.lastIndexOf('/') + 1);

// pathLabel is the path in a file's header: its folder, muted, and its name.
// A renamed file names only what changed, in braces, as git's diffstat
// does: src/{old/dir → new/dir}/main.go, or src/{a.go → b.go} when the name
// changed too. Both full paths would fill the header, and the folder, cut
// from its start to fit, would lose the part that differs first; name, on
// hover, keeps them. The parts are apart, so that a header too narrow drops
// the shared folder first, then the old side, then the new folder, and
// keeps the name the file has now.
function pathLabel(f, name) {
  const base = (path) => path.slice(dirOf(path).length);
  if (f.old === f.new) {
    return el('span', { class: 'fpath', title: name },
      el('span', { class: 'dir' }, el('bdi', {}, dirOf(f.new))), el('span', { class: 'base' }, base(f.new)));
  }
  const [o, n] = [f.old.split('/'), f.new.split('/')];
  let pre = 0;
  while (pre < o.length - 1 && pre < n.length - 1 && o[pre] === n[pre]) pre++;
  let post = 0;
  while (post < o.length - pre && post < n.length - pre && o[o.length - 1 - post] === n[n.length - 1 - post]) post++;
  // The arrow's spaces are fixed ones: a flex item would drop a space at its start.
  const old = el('span', { class: 'old' }, `{${o.slice(pre, o.length - post).join('/')}`);
  const arrow = el('span', { class: 'arrow' }, '\u00a0→\u00a0');
  const to = [el('span', { class: 'new' }, n.slice(pre, n.length - post).join('/')), '}'];
  const head = el('span', { class: 'dir' }, el('bdi', {}, n.slice(0, pre).map((s) => `${s}/`).join('')));
  // The name kept, the new folder and the rest of the path go before it; a
  // new name holds them. The arrow is a part of its own, out of the new
  // folder, which is cut from its start, so that the header still reads as
  // a rename when it is cut.
  if (post) {
    return el('span', { class: 'fpath', title: name }, head, old, arrow,
      el('span', { class: 'renamed' }, el('bdi', {}, ...to, n.slice(n.length - post, -1).map((s) => `/${s}`).join(''), '/')),
      el('span', { class: 'base' }, base(f.new)));
  }
  return el('span', { class: 'fpath', title: name }, head, old, el('span', { class: 'base' }, arrow, ...to));
}

// byFolder orders files by their folder, then by name, byte by byte as git
// orders paths.
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byFolder = (a, b) => byteOrder(dirOf(a.new), dirOf(b.new)) || byteOrder(a.new, b.new);

// diffView shows a diff: its files, and their tree in the Files tab of the
// left column. In the diff of a stack, prTag tags each file with the pull
// requests that touch it, and replays are the files whose right side holds
// conflict markers. With code owners, the files come by owner, the ones you
// own first, in the tree and in the diff. comments is what the diff takes
// of review comments (commentsOf).
function diffView(page, d, { viewed, previous = new Map(), what, conflicts = [], replays = [], empty = 'No changes.', prTag, comments }) {
  const near = nearObserver(page);
  // The tree drawn again for the same diff (load) keeps where it was
  // scrolled to and the file the keys were on; another diff starts at its top.
  const keep = page.treeKeep || null;
  page.treeKeep = null;
  if (!keep) {
    if (page.tree.hidden) page.sideScroll.files = 0;
    else page.side.scrollTop = 0;
  }
  if (!d.files?.length) {
    page.groupable = null;
    updateView(page);
    // Hide comments may have left out every file: it says so, rather than
    // that nothing changed.
    const why = d.commentOnly > 0 ? `No changes but to comments: Hide comments left out ${plural(d.commentOnly, 'file')} (:set comments shows them).` : null;
    page.tree.replaceChildren(el('div', { class: 'empty' }, why ? 'No changes but to comments.' : 'No changes.'));
    return el('div', { class: 'empty' }, why || empty);
  }
  const loader = bodyLoader(page, d);
  const gitHub = gitHubOf(page.pr, d);
  const preview = previewSource(page, d);
  const conflicted = new Set(conflicts);
  const replayed = new Set(replays);
  // The files come folder by folder, each folder's own files before its
  // subfolders, so that the tree heads each folder once; d.files keeps
  // git's order, which the moves number the files by.
  const sorted = [...d.files].sort(byFolder);
  const written = sorted.filter((f) => !f.generated);
  const generated = sorted.filter((f) => f.generated);
  // Grouped, the generated files come last, in the tree and in the diff: in
  // a group of their own, or last of their owners' group.
  const grouped = generated.length > 0 && !prefs.genInPlace;
  const owners = ownership(page, d);
  page.groupable = { codeowners: owners?.file, generated: generated.length };
  updateView(page);
  const groups = owners && !prefs.ownersInPlace ? ownerGroups(owners, sorted) : null;
  for (const g of (grouped && groups) || []) g.files = [...g.files.filter((f) => !f.generated), ...g.files.filter((f) => f.generated)];
  const files = groups ? groups.flatMap((g) => g.files) : grouped ? [...written, ...generated] : sorted;
  // A move links its two ends: label names the other end of one, jump shows it.
  const sectionOf = new Map();
  const moves = {
    label: (f, m) => {
      const other = d.files[m.file];
      return `moved ${m.side === '+' ? 'from' : 'to'} ${other === f ? 'line ' : `${m.side === '+' ? other.old : other.new}:`}${m.to}`;
    },
    jump: (m) => sectionOf.get(d.files[m.file])?.reveal((body) => body.revealLine?.(m.side === '+' ? '-' : '+', m.to)),
  };
  // How many files are viewed, in words and on a meter; the column folded
  // to its tabs keeps the meter as a line under them (--viewed).
  const viewedText = el('span');
  const meter = el('i');
  let map = null;
  let onTriage = null;
  const countViewed = () => {
    const n = d.files.filter((f) => viewed.has(f)).length;
    map?.queue();
    onTriage?.();
    viewedText.textContent = `${num(n)} of ${num(d.files.length)} viewed`;
    meter.style.width = `${(100 * n) / d.files.length}%`;
    page.side?.style.setProperty('--viewed', meter.style.width);
  };
  countViewed();
  // The tree draws each file's lines as a bar under its row, against the
  // biggest file written by hand, so where the work is shows before any file
  // opens. A generated file bigger than that fills its row.
  const most = written.reduce((n, f) => Math.max(n, f.add + f.del), 1);
  // Where each file stands in the review, for the tree's triage: viewed,
  // generated, viewed once and changed since, or not viewed yet.
  const triage = (f) => (viewed.has(f) ? 'viewed' : f.generated ? 'generated' : viewed.before?.(f) ? 'again' : 'new');
  const touched = new Set(d.baseTouched || []);
  let budget = AUTO_OPEN_TOTAL;
  const sections = files.map((f) => {
    const lines = f.add + f.del;
    // Generated files start closed and are fetched once opened, like GitHub's
    // "Load diff"; a lock file whose packages can be listed opens on them.
    const autoOpen = f.generated ? Boolean(f.deps) : lines <= AUTO_OPEN_FILE && budget > 0;
    if (autoOpen && !f.generated) budget -= lines;
    const conflict = (conflicted.has(f.new) && 'Did not replay cleanly onto the new base: the left side holds conflict markers')
      || (replayed.has(f.new) && 'Did not replay cleanly onto the pull request below: the right side holds conflict markers, or the side git kept');
    const section = fileSection(f, { viewed, autoOpen, conflict, near, loader, previous: previous.get(fileKey(f)), prTag, moves, owners, inGroup: Boolean(groups), lines: lineSource(page, d), onViewed: countViewed, comments, most, gitHub, preview, deps: depsSource(page),
      again: !viewed.has(f) && Boolean(viewed.before?.(f)), baseTouched: touched.has(f.new) });
    section.triage = () => triage(f);
    sectionOf.set(f, section);
    return section;
  });
  const stat = (fs) => {
    const [add, del] = [fs.reduce((n, f) => n + f.add, 0), fs.reduce((n, f) => n + f.del, 0)];
    return [el('span', { class: add ? 'add' : 'add zero' }, `+${num(add)}`), ' ', el('span', { class: del ? 'del' : 'del zero' }, `−${num(del)}`)];
  };
  // A group's head: its chevron, its name, how many files it has, which
  // the filter turns into how many of them are left (filterTree), and their
  // lines, which the filter hides.
  const groupHead = (title, fs, attrs) => el('summary', attrs, el('span', { class: 'chevron', 'aria-hidden': 'true' }), title,
    el('span', { class: 'n', 'data-n': fs.length }, ` ${num(fs.length)}`), el('span', { class: 'fstat' }, stat(fs)));
  const ul = el('ul', { class: 'tree-list' });
  // The generated files, grouped, hang in a list of their own, the whole
  // diff's or each owner's group's, which lays out their folders apart: in
  // the list of the files written by hand, their folders would come twice.
  page.genListOpen ||= {};
  const genList = (key, fs) => {
    const list = el('ul');
    return [list, el('li', { class: 'gen-group' }, el('details', {
      open: page.genListOpen[key] ?? false,
      ontoggle: (e) => {
        page.genListOpen[key] = e.target.open;
      },
    }, groupHead('Generated', fs), list))];
  };
  const [genUl, genGroup] = grouped && !groups ? genList('all', generated) : [];
  // Whether the files are yours goes first, when GitHub has not said.
  const notice = owners && (owners.pending ? 'Asking GitHub which files are yours'
    : !owners.me ? `Which files are yours is not known: ${owners.error}`
      : owners.error && `Your teams are not known, so only the files owned by @${owners.me.login} count as yours: ${owners.error}`);
  // Each owner's group opens and closes apart, and stays so while the page does.
  page.ownerListOpen ||= {};
  for (const g of groups || []) {
    g.ul = el('ul');
    const gen = grouped ? g.files.filter((f) => f.generated) : [];
    if (gen.length) [g.genUl, g.genGroup] = genList(g.key, gen);
    // An empty group of yours draws no row: the head says none is yours.
    if (g.yours && !g.files.length) continue;
    ul.append(el('li', { class: `owner-group${g.yours ? ' yours' : ''}` }, el('details', {
        open: page.ownerListOpen[g.key] ?? true,
        ontoggle: (e) => {
          page.ownerListOpen[g.key] = e.target.open;
        },
      }, groupHead([groupTitle(owners, g), ownerMark(page, g.files)], g.files, { title: groupNote(owners, g) }), g.ul)));
  }
  const noneYours = groups?.some((g) => g.yours && !g.files.length);
  const yours = owners ? d.files.filter(owners.yours) : [];
  // Mine shows only your files, in the tree and the diff, with the filter
  // box; why says why it can't, and the toggle is off meanwhile.
  page.mine = {
    n: yours.length,
    total: d.files.length,
    why: mineWhy(owners, d.files),
  };
  const mineButton = el('button', { type: 'button', class: 'triage t-mine', 'data-key': 'tree:mine', onclick: () => setMine(page, !prefs.mine) },
    'Mine', el('span', { class: 'n' }, num(yours.length)));
  // The filter box hides the files its words leave out (pathFilter), in the
  // tree and the diff, and so does each saved file filter on, whose chip
  // stands above it (fileKeep); Enter or the down arrow goes on to the first
  // file left, and Escape back to the file the keys were on, keeping the
  // text. The default saved filters turn on as the diff opens, when the
  // saved ones are known (turnDefaultsOn).
  turnDefaultsOn(page);
  const filter = el('input', {
    type: 'search',
    class: 'filter-text tree-filter',
    placeholder: 'Filter files: text, *.go, !*_test.go',
    'aria-label': 'Filter files',
    title: 'Keeps the files whose path holds a word or matches a glob (*, ** and ?); a word after ! leaves out the files it matches. A glob with no slash matches the file\'s name.',
    'data-key': 'tree:filter',
    value: page.treeQuery || null,
  });
  page.treeFilter = filter;
  // The files the box filters, which hiddenBy counts: set here with the box,
  // as page.diffFind is only once the diff's box is built, after the head,
  // so that the head and the menu count this diff's files and not those of
  // the one before.
  page.treeFiles = d.files;
  filter.addEventListener('input', () => setTreeQuery(page, filter.value));
  filter.addEventListener('keydown', (e) => {
    if (escaped(e)) {
      const back = [ul.querySelector('a[tabindex="0"]'), sideLit(page.side)].find((a) => a && shown(a));
      if (!back) return; // escape() leaves the box
      e.preventDefault();
      focusItem(back);
      return;
    }
    if (e.key !== 'Enter' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const first = [...ul.querySelectorAll('li a, li > details:not([open]) > summary')].find(shown);
    if (first) focusItem(first);
  });
  // The lines dimmed as moved, both ends of each move, as the files' headers
  // count them.
  const moved = d.files.reduce((n, f) => n + movedCount(f), 0);
  // The foot says what the diff dims and what Hide comments left out: the
  // files that change nothing but comments, which the list does not have,
  // and the ones it keeps for a rename or a mode alone, without a line.
  const bare = d.files.filter((f) => f.commentLines > 0 && f.add + f.del === 0).length;
  const foot = [
    moved > 0 && el('div', {}, `${num(moved)} moved ${moved === 1 ? 'line' : 'lines'} dimmed`),
    d.commentOnly > 0 && el('div', { title: 'Hide comments leaves out the files that change nothing but comments and blank lines: :set comments, or the View menu, shows them' },
      `${num(d.commentOnly)} comment-only ${d.commentOnly === 1 ? 'file' : 'files'} hidden`),
    bare > 0 && el('div', { title: 'These files are listed for their rename or their mode; Hide comments leaves out the rest of what they changed, comments alone: :set comments shows it' },
      `${num(bare)} more ${bare === 1 ? 'file changes' : 'files change'} only comments besides a rename or mode`),
  ].filter(Boolean);
  // The DOM's replaceChildren, unlike el, writes a false or undefined child
  // out as text: the children that may be missing are filtered.
  // The head's facts, each kept whole by style.css. A separator ends a fact
  // rather than starting the next, so a line the column is too narrow for
  // never starts with one. It counts every file, as the tab and the meter
  // do, so the three agree; its lines are those written by hand, the
  // generated files' in the count's title: a second stat would cost the
  // head its one line in a monospace style, as would the review effort,
  // which goes on the line of the meter: the meter gives way to it. Your
  // files are counted only when not grouped by code owner: grouped, the
  // head of your group right under counts them, and the head says only
  // that none is yours.
  const genLines = [generated.reduce((n, f) => n + f.add, 0), generated.reduce((n, f) => n + f.del, 0)];
  const facts = [
    el('span', { class: 'fstat' }, stat(written)),
    el('span', {
      class: 'muted',
      title: generated.length ? `The lines count the files written by hand: they leave out ${plural(generated.length, 'generated file')}, +${num(genLines[0])} −${num(genLines[1])}, closed until opened` : null,
    }, plural(d.files.length, 'file')),
    yours.length > 0 && !groups && el('span', { class: 'muted', title: groupNote(owners, { yours: true }) }, `${num(yours.length)} yours`),
    noneYours && el('span', { class: 'muted', title: groupNote(owners, { yours: true }) }, 'none yours'),
  ].filter(Boolean);
  facts.slice(0, -1).forEach((f) => f.append(el('span', { class: 'muted' }, ' · ')));
  // With Mine on, the head counts your files out of all of them instead.
  const mineText = `${num(yours.length)} of ${plural(d.files.length, 'file')} ${yours.length === 1 ? 'is' : 'are'} yours`;
  const mineSep = el('span', {}, ' · ');
  const mineFact = el('span', { class: 'muted', title: owners?.me ? groupNote(owners, { yours: true }) : null }, mineText, mineSep);
  // The saved file filters on are never silent: the head names them and
  // says how many files of the diff they hide together, after your files
  // with Mine on. It leaves out what the box's own text hides, as it always
  // has: the text is in sight, and the count is of the filters alone.
  const filterFact = el('span', { class: 'muted' });
  const head = el('div', { class: 'tree-head' }, facts, mineFact, filterFact);
  const drawHead = () => {
    const [mine, saved] = [mineOn(page), shownOn(page).length > 0];
    mineFact.hidden = !mine;
    mineSep.hidden = !saved;
    filterFact.hidden = !saved;
    for (const f of facts.slice(1)) f.hidden = mine || saved;
  };
  page.drawMine = () => {
    const on = mineOn(page);
    mineButton.disabled = Boolean(page.mine.why);
    mineButton.setAttribute('aria-pressed', String(on));
    mineButton.title = page.mine.why || `${mineText}: ${on ? 'show them all again' : 'show only those, in the tree and the diff'} (gm, :set mine)`;
    drawHead();
  };
  const savedMenu = fileFilterMenu(page);
  // A chip for each saved file filter on, above the box: its name, its text
  // in its title, and × to turn it off.
  const chips = el('div', { class: 'tree-chips', role: 'group', 'aria-label': 'Saved file filters on', hidden: true });
  const chip = (f, i) => el('span', { class: 'ff-chip', title: `${f.query}: the saved file filter ${scopeWords(page.pr, f.scope)}` },
    el('span', { class: 'label-name' }, f.name),
    el('button', {
      type: 'button',
      class: 'ff-chip-off',
      'data-key': `tree:filter-off:${f.scope}:${f.name}`,
      title: `Turn off “${f.name}”`,
      'aria-label': `Turn off the file filter ${f.name}`,
      onclick: () => {
        setFiltersOn(page, toggled(page.filtersOn || [], f));
        // The focus goes on to the chip after, or the one before, or the box.
        const left = chips.querySelectorAll('.ff-chip-off');
        (left[Math.min(i, left.length - 1)] || filter).focus();
      },
    }, '×'));
  // drawFilter shows the saved file filters on: their chips, the menu's
  // button lit with how many, and the head; the menu open shows the change.
  page.drawFilter = () => {
    const on = shownOn(page);
    if (on.length) {
      filterFact.textContent = hidesText(on.map((f) => f.name), hiddenBy(page, on.map((f) => f.query)), d.files.length);
      filterFact.title = `The saved file filters on, which a file must each pass: ${on.map((f) => `${f.name}, ${f.query}`).join('; ')}. The count leaves out what the filter box's own text hides`;
    }
    chips.hidden = !on.length;
    chips.replaceChildren(...on.map(chip));
    savedMenu.draw();
    drawHead();
  };
  page.drawFilter();
  page.drawMine();
  // The triage: a chip for each place a file can stand that some file the
  // file filters and Mine keep (kept) does, with how many do (triageChips);
  // one pressed shows only those files in the tree, and pressed again, all.
  // A file viewed meanwhile moves to Viewed. filterTree draws the chips
  // again as the filters change. The chips are drawn only when what they
  // say changes, so that one in focus keeps it as the tree fills.
  const triageRow = el('div', { class: 'tree-triage', role: 'group', 'aria-label': 'Show the files by where they stand in the review' });
  let triageDrawn = '';
  const drawTriage = () => {
    const keep = fileKeep(page);
    const { n, pressed, shown: places } = triageChips(sections, (s) => s.triage(), (s) => kept(page, s, keep), TRIAGE.map(([k]) => k), page.treeStatus);
    page.treeStatus = pressed;
    const drawn = JSON.stringify([n, pressed]);
    if (drawn === triageDrawn) return;
    triageDrawn = drawn;
    const shown = TRIAGE.filter(([k]) => places.includes(k));
    // A row of one chip is no choice, unless it is pressed, to press off.
    triageRow.hidden = shown.length < 2 && !pressed;
    triageRow.replaceChildren(...shown.map(([k, label, title]) => el('button', {
      type: 'button',
      class: `triage t-${k}`,
      'aria-pressed': String(page.treeStatus === k),
      title,
      onclick: () => {
        page.treeStatus = page.treeStatus === k ? null : k;
        filterTree(page);
      },
    }, label, el('span', { class: 'n' }, num(n[k] || 0)))));
  };
  drawTriage();
  page.drawTriage = drawTriage;
  onTriage = () => {
    drawTriage();
    if (page.treeStatus) filterTree(page);
  };
  page.tree.replaceChildren(...[
    head,
    chips,
    el('div', { class: 'tree-filter-row' }, filter, savedMenu.box, mineButton),
    el('div', { class: 'tree-progress' }, viewedText, el('span', { class: 'meter', 'aria-hidden': 'true' }, meter),
      d.effort?.level && effortChip(d.effort, what)),
    triageRow,
    notice && el('div', { class: 'tree-notice' }, notice),
    ul,
    el('p', { class: 'tree-none', hidden: true }, 'No file matches the filter.'),
    foot.length > 0 && el('div', { class: 'tree-foot' }, foot),
  ].filter(Boolean));
  // A long tree is built a slice per task, so the page shows at once. The
  // files of each list hang under their folders, which folderRows lays out.
  const into = groups ? groups.flatMap((g) => g.files.map((f) => (g.genUl && f.generated ? g.genUl : g.ul)))
    : files.map((f, i) => (genGroup && i >= written.length ? genUl : ul));
  // A list of generated files goes under its parent once its first file does.
  const genHome = new Map([[genUl, { parent: ul, li: genGroup }], ...(groups || []).map((g) => [g.genUl, { parent: g.ul, li: g.genGroup }])]);
  const layout = [];
  const byList = new Map();
  into.forEach((list, i) => byList.set(list, [...(byList.get(list) || []), i]));
  for (const at of byList.values()) folderRows(at.map((i) => files[i].new)).forEach((r, k) => { layout[at[k]] = r; });
  page.shutDirs ||= new Set();
  let next = 0;
  const fill = () => {
    if (page.observer !== near) return; // the view was replaced
    const end = Math.min(next + LIST_SLICE, sections.length);
    const first = next === 0;
    for (; next < end; next++) {
      const list = into[next];
      const gen = genHome.get(list);
      if (gen && gen.li.parentNode !== gen.parent) gen.parent.append(gen.li);
      for (const r of layout[next].dirs) list.append(folderItem(page, r));
      const li = sections[next].listItem();
      li.dataset.dir = dirOf(files[next].new);
      li.style.setProperty('--depth', layout[next].depth);
      li.classList.toggle('away', foldedAway(page, li.dataset.dir));
      list.append(li);
    }
    if (first) roveStop(page.tree);
    markFile();
    if (fileKeep(page) || page.treeStatus || mineOn(page)) filterTree(page);
    // The tree drawn again puts the focus back once the file is there, and
    // the scroll once the tree is that long.
    if (keep?.key) {
      const at = page.tree.querySelector(`[data-key="${CSS.escape(keep.key)}"]`);
      if (at) {
        at.focus({ preventScroll: true });
        keep.key = null;
      }
    }
    if (keep && keep.scroll != null && (next === sections.length || page.side.scrollHeight - page.side.clientHeight >= keep.scroll)) {
      page.side.scrollTop = keep.scroll;
      keep.scroll = null;
    }
    if (next < sections.length) setTimeout(fill, 0);
  };
  let body = sections;
  if (groups) {
    let at = 0;
    body = groups.map((g) => {
      const part = sections.slice(at, at + g.files.length);
      at += g.files.length;
      return part.length > 0 && [Object.assign(el('div', { class: `gen-divider owner-divider${g.yours ? ' yours' : ''}`, title: groupNote(owners, g) },
        groupTitle(owners, g), ownerMark(page, g.files), el('span', { class: 'n' }, num(part.length))), { parts: part }), part];
    });
  } else if (grouped) {
    body = [sections.slice(0, written.length),
      Object.assign(el('div', { class: 'gen-divider', title: 'Generated files are closed until you open them' }, 'Generated', el('span', { class: 'n' }, num(generated.length))),
        { parts: sections.slice(written.length) }),
      sections.slice(written.length)];
  }
  const box = el('div', { class: 'diff-box' }, body);
  // The search of the text (searchText) goes through the files in this order.
  // It is set before the tree fills, as filterTree hides the files the
  // filters leave out in this diff through it: set after, the first pass
  // would hide them in the diff before, or in none, and the defaults turned
  // on as the diff opens would hide its files in the tree alone.
  page.diffFind = { d, files, sections, sectionOf, box };
  fill();
  map = diffMap(box, files, sections, viewed);
  box.append(map.strip);
  pinKeeper.disconnect();
  pinKeeper.observe(box);
  return box;
}

// TRIAGE are the places a file can stand in the review, as the tree's chips
// name them, in the order a reviewer takes them.
const TRIAGE = [
  ['again', 'Changed', 'Viewed once, and changed since: look at it again'],
  ['new', 'Not viewed', 'Not viewed yet'],
  ['viewed', 'Viewed', 'Viewed at what the diff shows'],
  ['generated', 'Generated', 'Generated files, closed until opened'],
];

// diffMap is the strip along the right edge of a diff, the whole diff
// scaled to the window's height: each file a band as tall as it stands,
// green as far as its lines are added and red for the rest, faint once
// viewed, and the part on the screen framed. A click or a drag on it scrolls
// there. It draws on a canvas, at most once a frame, so a diff of thousands
// of files costs one pass; a diff that fits in about a screen and a half
// draws none.
function diffMap(box, files, sections, viewed) {
  const canvas = el('canvas', { 'aria-hidden': 'true' });
  const strip = el('div', { class: 'diff-map', title: 'Map of the diff: click or drag to go there', hidden: true }, canvas);
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(draw);
  };
  const sized = new ResizeObserver(queue);
  const stop = () => {
    sized.disconnect();
    window.removeEventListener('scroll', queue);
    window.removeEventListener('resize', queue);
  };
  const frame = () => {
    const top = stickyOffset();
    return { top, shown: screenBottom() - top, at: box.getBoundingClientRect().top, total: box.offsetHeight };
  };
  function draw() {
    queued = false;
    if (!box.isConnected) {
      stop();
      return;
    }
    const { top, shown, at, total } = frame();
    strip.hidden = total < shown * 1.5;
    if (strip.hidden) return;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(strip);
    const [add, del, none, edge] = ['--map-add', '--map-del', '--map-none', '--map-frame'].map((v) => css.getPropertyValue(v).trim());
    const k = h / total;
    sections.forEach((s, i) => {
      const f = files[i];
      const lines = f.add + f.del;
      const tall = s.offsetHeight * k;
      const [y, bh] = [s.offsetTop * k, Math.max(1, tall >= 4 ? tall - 1 : tall)];
      const aw = lines ? (w * f.add) / lines : 0;
      g.globalAlpha = viewed.has(f) ? 0.2 : 0.6;
      if (!lines) {
        g.fillStyle = none;
        g.fillRect(0, y, w, bh);
        return;
      }
      g.fillStyle = add;
      g.fillRect(0, y, aw, bh);
      g.fillStyle = del;
      g.fillRect(aw, y, w - aw, bh);
    });
    // The part on the screen: veiled and framed, at least a few pixels tall.
    const vh = Math.max(6, shown * k);
    const vy = Math.min(Math.max(0, (top - at) * k), h - vh);
    g.fillStyle = edge;
    g.globalAlpha = 0.18;
    g.fillRect(0, vy, w, vh);
    g.globalAlpha = 1;
    g.strokeStyle = edge;
    g.lineWidth = 1.5;
    g.strokeRect(0.75, vy + 0.75, w - 1.5, vh - 1.5);
  }
  // A point of the strip scrolls the diff so that place stands in the
  // middle of the screen.
  const go = (e) => {
    const { top, shown, at, total } = frame();
    const r = canvas.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    window.scrollTo({ top: window.scrollY + at + share * total - top - shown / 2 });
  };
  strip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    strip.setPointerCapture(e.pointerId);
    go(e);
  });
  strip.addEventListener('pointermove', (e) => {
    if (strip.hasPointerCapture(e.pointerId)) go(e);
  });
  sized.observe(box);
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue, { passive: true });
  return { strip, queue };
}

// folderRows lays the files of one list of the tree out as GitHub does: a
// row for each folder, under its parent, and the files under their folder.
// A chain of folders that hold nothing but the next one is one row,
// src/main/java. The files come folder by folder (byFolder), so each folder's
// files and subfolders are a run of the list. It gives, for each file in
// order, the folder rows that come before it and how deep it sits.
function folderRows(paths) {
  const node = () => ({ kids: new Map(), files: 0 });
  const root = node();
  for (const p of paths) {
    let n = root;
    for (const s of dirOf(p).split('/').slice(0, -1)) {
      if (!n.kids.has(s)) n.kids.set(s, node());
      n = n.kids.get(s);
    }
    n.files++;
  }
  const rowOf = new Map();
  const lay = (n, path, depth) => {
    for (const [name, kid] of n.kids) {
      let [label, at, k] = [name, `${path}${name}/`, kid];
      while (k.files === 0 && k.kids.size === 1) {
        const [[s, only]] = k.kids;
        [label, at, k] = [`${label}/${s}`, `${at}${s}/`, only];
      }
      rowOf.set(at, { label, path: at, depth });
      lay(k, at, depth + 1);
    }
  };
  lay(root, '', 0);
  let before = [];
  return paths.map((p) => {
    const dir = dirOf(p);
    const chain = [];
    for (let i = dir.indexOf('/'); i >= 0; i = dir.indexOf('/', i + 1)) {
      const row = rowOf.get(dir.slice(0, i + 1));
      if (row) chain.push(row);
    }
    let same = 0;
    while (same < chain.length && chain[same] === before[same]) same++;
    before = chain;
    return { dirs: chain.slice(same), depth: chain.length };
  });
}

// foldedAway tells whether a closed folder holds the path: a file's folder,
// or a folder row's own path, which its own closing leaves shown.
const foldedAway = (page, path, self = null) => [...page.shutDirs].some((p) => p !== self && path.startsWith(p));

// folderItem is a folder's row of the tree: a click opens or closes it, and
// it stays so while the page does, in each group the folder is in.
function folderItem(page, r) {
  const shut = page.shutDirs.has(r.path);
  const li = el('li', { class: `dir${shut ? ' shut' : ''}`, 'data-path': r.path, style: `--depth: ${r.depth}` });
  const button = el('button', {
    type: 'button',
    class: 'dir-row',
    tabindex: '-1',
    title: r.path,
    'aria-expanded': String(!shut),
    onclick: () => {
      const open = page.shutDirs.has(r.path);
      if (open) page.shutDirs.delete(r.path);
      else page.shutDirs.add(r.path);
      for (const row of page.tree.querySelectorAll(`li.dir[data-path="${CSS.escape(r.path)}"]`)) {
        row.classList.toggle('shut', !open);
        row.firstChild.setAttribute('aria-expanded', String(open));
      }
      for (const x of page.tree.querySelectorAll('li[data-dir], li[data-path]')) {
        x.classList.toggle('away', x.dataset.path ? foldedAway(page, x.dataset.path, x.dataset.path) : foldedAway(page, x.dataset.dir));
      }
    },
  }, el('span', { class: 'chevron', 'aria-hidden': 'true' }), el('span', { class: 'ficon', 'aria-hidden': 'true', html: ICON.folder }),
  el('span', { class: 'name' }, el('bdi', {}, r.label)));
  li.classList.toggle('away', foldedAway(page, r.path, r.path));
  li.append(button);
  return li;
}

// ICON holds the tree's glyphs, drawn in the colour of their text.
const glyph = (d) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">${d}</svg>`;
const ICON = {
  bookmark: glyph('<path d="M3 2.75C3 1.78 3.78 1 4.75 1h6.5c.97 0 1.75.78 1.75 1.75v11.5a.75.75 0 0 1-1.23.58L8 11.72l-3.77 3.11A.75.75 0 0 1 3 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.91l3.02-2.49a.75.75 0 0 1 .96 0l3.02 2.49V2.75a.25.25 0 0 0-.25-.25Z"/>'),
  folder:glyph('<path d="M1.75 2.5h3.9c.5 0 .97.24 1.25.65l.6.85h6.75c.97 0 1.75.78 1.75 1.75v6.5c0 .97-.78 1.75-1.75 1.75H1.75C.78 14 0 13.22 0 12.25v-8C0 3.28.78 2.5 1.75 2.5Z"/>'),
  file: glyph('<path d="M3.75 1.5a.25.25 0 0 0-.25.25v12.5c0 .14.11.25.25.25h8.5a.25.25 0 0 0 .25-.25V5.5H9.75A1.75 1.75 0 0 1 8 3.75V1.5Zm5.75.56v1.69c0 .14.11.25.25.25h1.69ZM2 1.75C2 .78 2.78 0 3.75 0h5.09c.46 0 .9.18 1.23.51l3.42 3.42c.33.33.51.77.51 1.23v9.09A1.75 1.75 0 0 1 12.25 16h-8.5A1.75 1.75 0 0 1 2 14.25Z"/>'),
};
const SQUARE = '<path d="M2.75 1h10.5c.97 0 1.75.78 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.78 1.78 1 2.75 1Zm0 1.5a.25.25 0 0 0-.25.25v10.5c0 .14.11.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Z"/>';
const STATUS_ICON = {
  A: glyph(`${SQUARE}<path d="M8 4.5a.75.75 0 0 1 .75.75v2h2a.75.75 0 0 1 0 1.5h-2v2a.75.75 0 0 1-1.5 0v-2h-2a.75.75 0 0 1 0-1.5h2v-2A.75.75 0 0 1 8 4.5Z"/>`),
  D: glyph(`${SQUARE}<path d="M4.5 8a.75.75 0 0 1 .75-.75h5.5a.75.75 0 0 1 0 1.5h-5.5A.75.75 0 0 1 4.5 8Z"/>`),
  M: glyph(`${SQUARE}<circle cx="8" cy="8" r="2"/>`),
  R: glyph(`${SQUARE}<path d="M8.47 4.97a.75.75 0 0 1 1.06 0l2.5 2.5a.75.75 0 0 1 0 1.06l-2.5 2.5a.75.75 0 1 1-1.06-1.06l1.22-1.22H4.75a.75.75 0 0 1 0-1.5h4.94L8.47 6.03a.75.75 0 0 1 0-1.06Z"/>`),
};
STATUS_ICON.C = STATUS_ICON.R;
STATUS_ICON.T = STATUS_ICON.M;

// mineOn tells whether Mine keeps only your files: on, and some file of the
// diff shown is yours.
const mineOn = (page) => Boolean(prefs.mine && page.mine && !page.mine.why);

// setMine turns Mine on or off, as gm and :set mine do; on, it says why it
// can't apply to the diff shown, when it can't.
function setMine(page, on) {
  prefs.mine = on;
  if (!page?.mine) return;
  if (on && page.mine.why) say(page.mine.why, true);
  page.drawMine();
  filterTree(page);
}

// fileKeep is what the file filters keep of the diff: each saved filter on
// and the filter box's text, chained (chainFilter); null when they keep
// every file.
const fileKeep = (page) => chainFilter([...queriesOn(page), page.treeQuery]);

// fileFilterKey says what the file filters keep, for a search to tell its
// hits are of the files they keep still: the box's text and the text of
// each saved filter on.
const fileFilterKey = (page) => [page.treeQuery || '', ...queriesOn(page)].join('\n');

// kept tells whether the file filters and Mine keep a section of the diff;
// a caller that asks of many passes fileKeep, read once.
function kept(page, section, keep = fileKeep(page)) {
  return (!keep || keep(section.paths)) && (!mineOn(page) || section.mine);
}

// filterTree shows the files of the tree its file filters and Mine keep
// (kept); the others hide, and so do the folder rows and the groups they
// leave empty. The diff hides them too, and the dividers of the groups they
// leave empty. The triage chips filter the tree alone, and count the files
// kept, so they are drawn again first (drawTriage).
function filterTree(page) {
  const keep = fileKeep(page);
  const narrowed = Boolean(keep) || mineOn(page);
  for (const section of page.diffFind?.sections || []) section.hidden = !kept(page, section, keep);
  for (const divider of page.diffFind?.box.querySelectorAll('.gen-divider') || []) divider.hidden = Boolean(divider.parts?.every((s) => s.hidden));
  const list = page.tree.querySelector('.tree-list');
  if (!list) return;
  page.drawTriage?.();
  const status = page.treeStatus;
  let any = false;
  for (const ul of [list, ...list.querySelectorAll('ul')]) {
    const rows = [...ul.children];
    for (const li of rows) {
      if (!li.firstChild?.section) continue;
      li.hidden = !kept(page, li.firstChild.section, keep)
        || (Boolean(status) && li.firstChild.section.triage?.() !== status);
      any ||= !li.hidden;
    }
    // A folder shows while a file of its run of rows does.
    rows.forEach((li, i) => {
      if (!li.matches('.dir')) return;
      let left = false;
      for (let j = i + 1; j < rows.length && (rows[j].dataset.path ?? rows[j].dataset.dir ?? '').startsWith(li.dataset.path) && !left; j++) {
        left = Boolean(rows[j].firstChild?.section) && !rows[j].hidden;
      }
      li.hidden = !left;
    });
  }
  // A group the filter leaves files of says how many: 3 of 16. Its lines,
  // which count all 16, hide meanwhile, so no total stands beside the 3 it
  // does not add up. The tree's head keeps its own: it counts the whole
  // diff, as the tab and the meter do, with no filtered count beside it.
  for (const g of list.querySelectorAll(':is(.owner-group, .gen-group)')) {
    const left = g.querySelectorAll('li:not(.dir, .gen-group, [hidden])').length;
    const n = g.querySelector('summary > .n');
    n.textContent = ` ${narrowed || status ? `${num(left)} of ` : ''}${num(Number(n.dataset.n))}`;
    g.querySelector('summary > .fstat').hidden = Boolean(narrowed || status);
    g.hidden = !left;
  }
  page.tree.querySelector('.tree-none').hidden = any || !(narrowed || status);
}

// ---------- saved file filters ----------
//
// A text of the filter box can be saved under a name, for every repository
// or for the one shown (lib/filefilters.ts), on the server. The menu beside
// the box turns each on or off, saves the box's text, renames, deletes and
// makes any of them defaults, which turn on as a diff opens; :filter and
// the command palette turn them on and off too. The filters on chain with
// each other and with the box (fileKeep).

// fileFilterStore holds the saved file filters as the server last gave
// them, by the path of their list: GLOBAL_FILTERS for the ones of every
// repository, repoFilters for a repository's, and OFF_FILTERS for the
// global defaults each repository keeps off, by repoKey.
const fileFilterStore = new Map();
const GLOBAL_FILTERS = '/file-filters';
const OFF_FILTERS = '/file-filters/off';
const repoFilters = (owner, repo) => `/repos/${owner.toLowerCase()}/${repo.toLowerCase()}/file-filters`;
const repoKey = (pr) => `${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}`;
const scopePath = (pr, scope) => (scope === 'repo' ? repoFilters(pr.owner, pr.repo) : GLOBAL_FILTERS);
const scopeWords = (pr, scope) => (scope === 'repo' ? `for ${pr.owner}/${pr.repo}` : 'for every repository');

// offOf lists the global defaults the pull request's repository keeps off.
const offOf = (page) => fileFilterStore.get(OFF_FILTERS)?.[repoKey(page.pr)] || [];

// chosenOn are the saved file filters on, by pull request, as last turned
// on or off there: the defaults do not turn on again on one of them,
// whatever diff of theirs opens, until the page is reloaded, and these
// stay on instead.
const chosenOn = new Map();

// loadFileFilters asks the server for the saved file filters of a
// repository, for the global ones and for the global defaults each
// repository keeps off, each time a pull request opens, so that what
// another page saved shows; the lists known meanwhile stay in use. It
// resolves once all three are known, as empty ones when the server could
// not say.
function loadFileFilters(owner, repo) {
  const none = (path) => (path === OFF_FILTERS ? {} : []);
  return Promise.all([repoFilters(owner, repo), GLOBAL_FILTERS, OFF_FILTERS].map((path) => api(path).then(
    (got) => fileFilterStore.set(path, got || none(path)),
    () => fileFilterStore.has(path) || fileFilterStore.set(path, none(path)),
  )));
}

// fileFiltersOf lists the saved file filters of the pull request's
// repository as the menu does, its own first, or is null while they are
// not known.
function fileFiltersOf(page) {
  if (!page?.pr) return null;
  const [repo, global] = ['repo', 'global'].map((scope) => fileFilterStore.get(scopePath(page.pr, scope)));
  return repo && global ? fileFilterList(repo, global) : null;
}

// shownOn are the saved file filters on, in the menu's order, as far as the
// saved ones are known: none while they are not.
function shownOn(page) {
  const list = fileFiltersOf(page);
  return list ? filtersOn(list, page.filtersOn || []) : [];
}

// queriesOn are the texts of the saved file filters on.
const queriesOn = (page) => shownOn(page).map((f) => f.query);

// turnDefaultsOn turns the default saved file filters on as a diff opens,
// once the saved ones are known: every default of the repository and every
// global one it does not keep off. On a pull request whose filters on were
// changed since the page loaded, those stay on instead (chosenOn). It tells
// whether the filters on changed.
function turnDefaultsOn(page) {
  const list = fileFiltersOf(page);
  if (!list || !fileFilterStore.has(OFF_FILTERS)) return false;
  const on = chosenOn.get(page.key) || defaultsOn(list, offOf(page));
  if (sameOn(on, page.filtersOn || [])) return false;
  page.filtersOn = on;
  return true;
}

// fileFiltersCame shows the saved file filters once the server has said
// them: the defaults turn on in a diff drawn meanwhile, the tree and the
// diff are filtered by the texts the filters on now have, and the chips,
// the menu and the head show them.
function fileFiltersCame(page) {
  if (!page.treeFilter?.isConnected) return;
  turnDefaultsOn(page);
  filterTree(page);
  page.drawFilter?.();
}

// setTreeQuery puts a text in the filter box, and filters the tree and the
// diff by it, with the saved filters on.
function setTreeQuery(page, text) {
  page.treeQuery = text;
  if (page.treeFilter && page.treeFilter.value !== text) page.treeFilter.value = text;
  filterTree(page);
  page.drawFilter?.();
}

// setFiltersOn turns on the saved file filters of on and the others off,
// filters the tree and the diff by them, and shows them. They stay as
// chosen on the pull request (chosenOn).
function setFiltersOn(page, on) {
  page.filtersOn = on;
  chosenOn.set(page.key, on);
  filterTree(page);
  page.drawFilter?.();
}

// everyOn changes the saved file filters on as a filter of a scope changes,
// renamed or deleted: on the page, and as chosen on each pull request the
// filter can be on in, any for a global filter, the repository's own for
// one of the repository. The caller filters the tree and the diff again.
function everyOn(page, scope, edit) {
  const repo = repoKey(page.pr);
  for (const [key, on] of chosenOn) {
    if (scope === 'global' || key.slice(0, key.lastIndexOf('#')).toLowerCase() === repo) chosenOn.set(key, edit(on));
  }
  page.filtersOn = edit(page.filtersOn || []);
}

// toggleFilter turns a saved file filter on, or off while it is on; with
// tell, it says what the filters on hide then, or that it is off.
function toggleFilter(page, f, tell = false) {
  const on = !isOn(page.filtersOn || [], f);
  setFiltersOn(page, toggled(page.filtersOn || [], f));
  if (tell) sayOn(page, on ? '' : `“${f.name}” off`);
}

// sayOn says what the saved file filters on hide together, after lead.
function sayOn(page, lead = '') {
  const on = shownOn(page);
  const what = on.length ? hidesText(on.map((f) => f.name), hiddenBy(page, on.map((f) => f.query)), page.treeFiles?.length || 0) : 'no saved file filter is on';
  say(lead ? `${lead}: ${what}` : what.charAt(0).toUpperCase() + what.slice(1));
}

// filterCommand runs :filter: with names, a comma apart, it turns on those
// saved file filters, the repository's before a global one of the same
// name, leaving the others on; alone it turns every one off. The text of
// the box stays as it is.
function filterCommand(page, names) {
  if (!page?.treeFilter?.isConnected) {
    say(':filter works on the files of a diff', true);
    return;
  }
  if (!names.trim()) {
    const had = shownOn(page).length;
    if (had) setFiltersOn(page, []);
    say(had ? `${plural(had, 'saved file filter')} turned off` : 'No saved file filter is on');
    return;
  }
  const list = fileFiltersOf(page);
  if (!list) {
    say('The saved file filters are not known yet', true);
    return;
  }
  const { found, missing } = filtersNamed(list, names);
  if (missing.length || !found.length) {
    const what = missing.length ? `No saved file filter named ${missing.map((n) => `“${n}”`).join(', ')}` : 'Name a saved file filter';
    say(`${what}${list.length ? `: ${list.map((x) => x.name).join(', ')}` : ''}`, true);
    return;
  }
  const on = found.reduce((all, f) => (isOn(all, f) ? all : [...all, { scope: f.scope, name: f.name }]), page.filtersOn || []);
  if (!sameOn(on, page.filtersOn || [])) setFiltersOn(page, on);
  sayOn(page);
}

// hiddenBy counts the files of the diff whose tree the box filters that
// filter texts hide together: none for texts that keep every file, as !
// alone.
function hiddenBy(page, queries) {
  const keep = chainFilter(queries);
  return keep ? (page.treeFiles || []).filter((f) => !keep([f.old, f.new])).length : 0;
}

// fileFilterItems are what the command palette offers of the saved file
// filters on a diff of files: each one, which it turns on or off, its
// scope in its label and whether it is on as the hint, and the turning off
// of all while any is on. An entry turns its own filter on or off, not the
// one its name finds: a global filter may share the name of one of the
// repository, which :filter takes first.
function fileFilterItems(page) {
  const list = page?.treeFilter?.isConnected && fileFiltersOf(page);
  if (!list) return [];
  const { pr } = page;
  const action = (id, label, run, more) => ({ id: `pr filter ${id}`, group: 'Actions', label, run: () => current === page && run(), ...more });
  return [
    ...list.map((f) => {
      const on = isOn(page.filtersOn || [], f);
      return action(`${f.scope} ${f.name}`, `${on ? 'Turn off' : 'Turn on'} file filter: ${f.name} · ${f.scope === 'repo' ? `${pr.owner}/${pr.repo}` : 'every repository'}`,
        () => page.treeFilter?.isConnected && toggleFilter(page, f, true), {
          hint: on ? 'on' : 'off',
          title: `${on ? 'Shows again the files' : 'Hides the files'} “${f.query}” leaves out, in the tree and the diff: the saved file filter ${scopeWords(pr, f.scope)}${filterNamed(list, f.name) === f && !on ? ` (:filter ${f.name})` : ''}`,
          keywords: ['file filter', f.query],
        });
    }),
    shownOn(page).length > 0 && action('off', 'Turn off every file filter', () => filterCommand(page, ''), {
      key: ':filter',
      title: 'Turns off every saved file filter on: the files the filter box keeps show again',
    }),
  ].filter(Boolean);
}

// fileFilterMenu is the menu of the saved file filters beside the filter
// box: the repository's, then the global ones, under their headings, each
// ticked while on. A click on one turns it on or off; ☆ makes it a default
// of its scope and ★ makes it none, while ★ on a global one asks first
// whether it is no default at all or Not by default here, in this
// repository alone, whose struck ★ makes it one here again; ✎ renames it
// in place, Enter keeping the new name and Esc the old one; × deletes it
// once confirmed, in place too. Save… names the box's text, for this
// repository or for every one, and turns it on in place of the text; a
// name in use in that scope takes the new text, as the button says. Its
// button is lit with how many are on. Each change reads what it changes
// from the server first, so that what another page saved meanwhile stays,
// and one that fails says why in the menu.
function fileFilterMenu(page) {
  const { pr } = page;
  const panel = el('div', { class: 'file-filters' });
  const count = el('span', { class: 'count', hidden: true });
  const summary = [el('span', { class: 'ficon', 'aria-hidden': 'true', html: ICON.bookmark }), count];
  let box = null;
  // What the menu shows besides the list: a row being renamed, with the
  // name typed, deleted, or asked whether it is no default or Not by
  // default here (by scope and name), the box that names the text to save,
  // an error.
  let editing = null;
  let saving = null;
  let error = '';
  const idOf = (f) => `${f.scope}:${f.name}`;
  // draw shows how many filters are on on the button, and the list in the
  // panel while it is open, the focus on the control of the key focus.
  const draw = (focus) => {
    const on = shownOn(page);
    const button = box.querySelector(':scope > summary');
    button.classList.toggle('on', on.length > 0);
    count.hidden = !on.length;
    count.textContent = num(on.length);
    button.title = on.length ? `${hidesText(on.map((f) => f.name), hiddenBy(page, on.map((f) => f.query)), page.treeFiles?.length || 0)}: the saved file filters, to turn on and off`
      : 'Saved file filters: turn them on and off, save the text of the filter box, pick the defaults';
    button.setAttribute('aria-label', on.length ? `Saved file filters, ${num(on.length)} on` : 'Saved file filters');
    if (box.open) drawPanel(focus);
  };
  const drawPanel = (focus) => {
    const list = fileFiltersOf(page);
    const rows = [];
    if (!list) rows.push(el('p', { class: 'menu-note' }, 'Asking for the saved file filters…'));
    else if (!list.length) rows.push(el('p', { class: 'menu-note' }, 'None saved yet: type a filter in the box, then Save…'));
    for (const scope of ['repo', 'global']) {
      const fs = (list || []).filter((f) => f.scope === scope);
      if (!fs.length) continue;
      rows.push(el('div', { class: 'menu-head' }, scope === 'repo' ? `${pr.owner}/${pr.repo}` : 'Every repository'),
        el('ul', { class: 'picker-list ff-list' }, fs.map((f) => row(f, isOn(page.filtersOn || [], f)))));
    }
    // A text that keeps every file, as ! alone, is no filter to save.
    if (list) rows.push(el('hr'), saving ? saveBox() : el('button', {
      type: 'button',
      class: 'menu-item',
      'data-key': 'ff-save',
      disabled: !pathFilter(page.treeQuery),
      title: pathFilter(page.treeQuery) ? `Name “${page.treeQuery.trim()}”, to turn it on again here or on any pull request` : 'Type a filter in the box first',
      onclick: () => {
        saving = { name: '', scope: 'repo' };
        error = '';
        draw('ff-name');
      },
    }, 'Save…'));
    if (error) rows.push(el('p', { class: 'menu-note error', role: 'alert' }, error));
    panel.replaceChildren(...rows);
    const at = focus && panel.querySelector(`[data-key="${CSS.escape(focus)}"]`);
    if (focus) (at && !at.disabled ? at : panel.querySelector('button:not(:disabled), input'))?.focus();
  };
  // A row: the filter, ticked while on, which a click turns on or off, its
  // text faint after its name, and its ☆, ✎ and ×; or the box that renames
  // it, or the question that deletes it, or the one that asks how it stops
  // being a default.
  const row = (f, on) => {
    const id = idOf(f);
    if (editing?.id === id && editing.kind === 'rename') {
      const input = el('input', { type: 'text', class: 'filter-text', value: editing.name ?? f.name, 'aria-label': `New name of ${f.name}`, 'data-key': `ff-rename:${id}` });
      // The name typed stays through a redraw, as one that says it is taken.
      input.addEventListener('input', () => {
        editing.name = input.value;
      });
      input.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (escaped(e)) {
          stop(e);
          editing = null;
          error = '';
          draw(`ff:${id}`);
        } else if (e.key === 'Enter') {
          stop(e);
          rename(f, input.value);
        }
      });
      return el('li', {}, input);
    }
    if (editing?.id === id && editing.kind === 'delete') {
      return el('li', { class: 'ff-confirm' }, el('span', { class: 'label-name' }, `Delete “${f.name}”?`),
        el('button', { type: 'button', class: 'btn small danger', 'data-key': `ff-delete:${id}`, onclick: () => remove(f) }, 'Delete'),
        el('button', { type: 'button', class: 'btn small', onclick: () => {
          editing = null;
          draw(`ff:${id}`);
        } }, 'Keep'));
    }
    if (editing?.id === id && editing.kind === 'default') {
      return el('li', { class: 'ff-confirm ff-unset' }, el('span', { class: 'label-name' }, `“${f.name}” by default:`),
        el('button', { type: 'button', class: 'btn small', 'data-key': `ff-not-here:${id}`, title: `It stays a default of every other repository, and no longer turns on by itself in ${pr.owner}/${pr.repo}`, onclick: () => keepOff(f, true) },
          'Not by default here'),
        el('button', { type: 'button', class: 'btn small', title: 'It no longer turns on by itself in any repository', onclick: () => setDefault(f, false) }, 'Not a default'),
        el('button', { type: 'button', class: 'btn small', onclick: () => {
          editing = null;
          draw(`ff-default:${id}`);
        } }, 'Keep'));
    }
    const act = (key, label, text, run, cls = '') => el('button', { type: 'button', class: `ff-act ${cls}`, 'data-key': `${key}:${id}`, title: label, 'aria-label': `${label}: ${f.name}`, onclick: run }, text);
    const offHere = f.scope === 'global' && f.default && keptOff(offOf(page), f.name);
    const note = !f.default ? '' : offHere ? ' · a default, but not here' : ' · a default';
    return el('li', { class: on ? 'on' : null },
      el('button', {
        type: 'button',
        class: 'menu-item ff-apply',
        'data-key': `ff:${id}`,
        'aria-pressed': String(on),
        title: `${f.query}: ${on ? 'on, a click turns it off' : 'a click turns it on, with the others on'}${note}`,
        onclick: () => {
          toggleFilter(page, f);
          draw(`ff:${id}`);
        },
      }, el('span', { class: 'ff-tick', 'aria-hidden': 'true' }, on ? '✓' : ''), el('span', { class: 'label-name' }, f.name), el('span', { class: 'ff-query' }, f.query)),
      star(f, offHere, act),
      act('ff-rename', 'Rename', '✎', () => {
        editing = { id, kind: 'rename' };
        error = '';
        draw(`ff-rename:${id}`);
      }),
      act('ff-drop', 'Delete', '×', () => {
        editing = { id, kind: 'delete' };
        error = '';
        draw(`ff-delete:${id}`);
      }));
  };
  // star is the ☆ of a row: it makes a filter a default, or ★ makes it none.
  // A global default asks first whether it is Not by default here, and one
  // this repository keeps off shows a struck ★, which makes it a default
  // here again.
  const star = (f, offHere, act) => {
    const id = idOf(f);
    if (!f.default) return act('ff-default', `Make it a default ${scopeWords(pr, f.scope)}: it turns on as a diff opens`, '☆', () => setDefault(f, true), 'ff-default');
    if (offHere) return act('ff-default', `A default for every repository but ${pr.owner}/${pr.repo}: make it a default here again`, '★', () => keepOff(f, false), 'ff-default off-here');
    if (f.scope === 'repo') return act('ff-default', `A default ${scopeWords(pr, f.scope)}, which turns on as a diff opens: make it not a default`, '★', () => setDefault(f, false), 'ff-default on');
    return act('ff-default', 'A default for every repository, which turns on as a diff opens: make it not a default here, or nowhere', '★', () => {
      editing = { id, kind: 'default' };
      error = '';
      draw(`ff-not-here:${id}`);
    }, 'ff-default on');
  };
  // saveBox names the text of the filter box, for this repository or for
  // every one; Enter saves, Esc goes back to the list.
  const saveBox = () => {
    const name = el('input', { type: 'text', class: 'filter-text', placeholder: 'Name, as No tests', 'aria-label': 'Name of the filter', 'data-key': 'ff-name', value: saving.name });
    const submit = el('button', { type: 'button', class: 'btn small primary', 'data-key': 'ff-submit', onclick: () => save(name.value) });
    const label = () => {
      const taken = nameTaken(fileFilterStore.get(scopePath(pr, saving.scope)) || [], name.value);
      submit.textContent = taken ? 'Replace' : 'Save';
      submit.title = taken ? `A filter of this name is saved ${scopeWords(pr, saving.scope)}: it takes this text` : `Save ${scopeWords(pr, saving.scope)}`;
    };
    label();
    name.addEventListener('input', () => {
      saving.name = name.value;
      label();
    });
    name.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (escaped(e)) {
        stop(e);
        saving = null;
        error = '';
        draw('ff-save');
      } else if (e.key === 'Enter') {
        stop(e);
        save(name.value);
      }
    });
    const scope = (value, text) => el('label', { class: 'menu-item' }, el('input', {
      type: 'radio',
      name: 'ff-scope',
      value,
      checked: saving.scope === value,
      onchange: () => {
        saving.scope = value;
        label();
      },
    }), el('span', {}, text));
    return el('div', { class: 'ff-save' },
      el('p', { class: 'menu-note' }, 'Save ', el('code', {}, page.treeQuery.trim()), ' as'),
      name,
      scope('repo', `For ${pr.owner}/${pr.repo}`),
      scope('global', 'For every repository'),
      el('div', { class: 'ff-buttons' }, submit, el('button', { type: 'button', class: 'btn small', onclick: () => {
        saving = null;
        error = '';
        draw('ff-save');
      } }, 'Cancel')));
  };
  // stored puts what the server answered for a path in the store, then
  // runs then, and tells whether it did, the error, if any, in the menu.
  // The tree, the diff, the button and the head show the filters then, as a
  // filter on may have a new text or name; the caller draws the panel,
  // where the focus goes.
  const stored = async (path, edit, init, then) => {
    try {
      fileFilterStore.set(path, await api(path, { method: 'PUT', body: edit((await api(path)) || init) }));
      then?.();
      error = '';
      return true;
    } catch (err) {
      error = `Could not change the saved file filters: ${err.message}`;
      return false;
    } finally {
      if (current === page && page.treeFilter?.isConnected) {
        filterTree(page);
        page.drawFilter?.();
      }
    }
  };
  // change changes the list of a scope as the server has it now. The global
  // one changed, what each repository keeps off of it is read again: the
  // server forgets a name kept off that names no global default any more,
  // so a filter made a default again turns on in every repository.
  const change = async (scope, edit, then) => {
    const ok = await stored(scopePath(pr, scope), edit, [], then);
    if (ok && scope === 'global') await api(OFF_FILTERS).then((off) => fileFilterStore.set(OFF_FILTERS, off || {}), () => {});
    return ok;
  };
  // changeOff changes what each repository keeps off of the global
  // defaults, as the server has it now.
  const changeOff = (edit) => stored(OFF_FILTERS, edit, {});
  const setDefault = async (f, on) => {
    editing = null;
    await change(f.scope, (l) => defaulted(l, f.name, on));
    draw(`ff-default:${idOf(f)}`);
  };
  // keepOff keeps a global default off in this repository, or with keep
  // false makes it a default here again. It changes what turns on as a diff
  // opens, not what is on now.
  const keepOff = async (f, keep) => {
    editing = null;
    const repo = repoKey(pr);
    await changeOff((off) => ({ ...off, [repo]: offToggled(off[repo] || [], f.name, keep) }));
    draw(`ff-default:${idOf(f)}`);
  };
  // save saves the box's text under a name and turns that filter on in its
  // place: the box empties, as the filter now does its work.
  const save = async (name) => {
    const [text, scope] = [page.treeQuery?.trim() || '', saving.scope];
    error = !name.trim() ? 'Name the filter first' : !text ? 'The filter box is empty' : !pathFilter(text) ? `“${text}” keeps every file` : '';
    if (error || !(await change(scope, (l) => savedAs(l, name, text)))) {
      draw('ff-name');
      return;
    }
    saving = null;
    const f = { scope, name: name.trim() };
    if (current === page) {
      if (!isOn(page.filtersOn || [], f)) setFiltersOn(page, [...(page.filtersOn || []), f]);
      setTreeQuery(page, '');
    }
    draw(`ff:${scope}:${f.name}`);
    say(`Saved “${f.name}” ${scopeWords(pr, scope)}, and turned it on`);
  };
  const rename = async (f, to) => {
    if (to.trim() === f.name) {
      editing = null;
      draw(`ff:${idOf(f)}`);
      return;
    }
    error = !to.trim() ? 'A filter needs a name'
      : nameTaken(fileFilterStore.get(scopePath(pr, f.scope)) || [], to, f.name) ? `“${to.trim()}” is saved ${scopeWords(pr, f.scope)} already` : '';
    // A global filter renamed keeps the repositories that keep it off: the
    // server forgets the old name as the list is saved, so what they keep
    // off is read before and saved after, renamed.
    const off = !error && f.scope === 'global' ? await api(OFF_FILTERS).catch(() => null) : null;
    // It stays on where it was on, under its new name.
    const onToo = () => everyOn(page, f.scope, (on) => onRenamed(on, f.scope, f.name, to));
    if (error || !(await change(f.scope, (l) => renamed(l, f.name, to), onToo))) {
      draw(`ff-rename:${idOf(f)}`);
      return;
    }
    if (off && Object.values(off).some((names) => keptOff(names, f.name))) await changeOff(() => offRenamed(off, f.name, to));
    editing = null;
    draw(`ff:${f.scope}:${to.trim()}`);
  };
  const remove = async (f) => {
    editing = null;
    await change(f.scope, (l) => dropped(l, f.name), () => everyOn(page, f.scope, (on) => onDropped(on, f.scope, f.name)));
    draw('ff-save');
  };
  // It opens on the list, which menu then puts the focus in.
  box = fixedPanel(menu({ cls: 'file-filter-menu', key: 'tree:filters', title: 'Saved file filters', label: 'Saved file filters', summary, panel }), 'right', () => {
    editing = null;
    saving = null;
    error = '';
    drawPanel();
  });
  return { box, draw: () => draw() };
}

// stop keeps a key a box of a menu used from the menu and the vim keys.
const stop = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

// ---------- the search of the text ----------

// searchText asks the server for the lines of the diff shown that hold q, in
// the patches of the files the filter keeps, drawn or not, open or closed:
// the hits in their order, the generated files' last, each with its file's
// section, and whether the server stopped short of them all.
async function searchText(page, q) {
  const { d, files, sectionOf } = page.diffFind;
  const keep = fileKeep(page);
  const left = files.filter((f) => kept(page, sectionOf.get(f), keep));
  if (!left.length) return { hits: [], capped: false };
  const res = await api(`${prPath(page.pr)}/search`, {
    method: 'POST',
    body: {
      from: d.from, to: d.to, files: left.map((f) => ({ old: f.old, new: f.new, gen: Boolean(f.generated) })),
      ws: prefs.ws, nocom: hidesComments(prefs), algo: prefs.algo, q,
    },
  });
  return { hits: res.hits.map((h) => ({ ...h, section: sectionOf.get(left[h.file]) })), capped: res.capped };
}

// showHit opens the file of a hit and goes to its line, drawing the chunk it
// is in, and lights it: the line and, in the built-in view, the text found.
// An external engine's view goes to the file. The focus stays where it is,
// in the command line while it is open.
function showHit(hit) {
  for (const mark of document.querySelectorAll('mark.hit-mark')) {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
  document.querySelector('tr.search-hit')?.classList.remove('search-hit');
  hit.section.reveal((body) => body.revealHit?.(hit), false);
}

// markText wraps the characters from to from+len of a line's code in marks,
// across the spans syntax colours put in it.
function markText(code, from, len) {
  const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('.trunc, .nonl') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const parts = [];
  let at = 0;
  for (let n = walk.nextNode(); n && at < from + len; n = walk.nextNode()) {
    const end = at + n.data.length;
    if (end > from) parts.push([n, Math.max(0, from - at), Math.min(n.data.length, from + len - at)]);
    at = end;
  }
  for (const [n, start, end] of parts) {
    const range = document.createRange();
    range.setStart(n, start);
    range.setEnd(n, end);
    range.surroundContents(el('mark', { class: 'hit-mark' }));
  }
}

// BASE_TOUCHED says why a file wears the base's mark.
const BASE_TOUCHED = 'The base branch changed this file too between the two revisions, and the replay left its changes out: the code round the author\'s change may have moved under it.';

// fileSection is one file of a diff. Its header and body are built when it
// first comes near the screen or is jumped to: until then a file costs one
// empty element, however many files the diff has.
function fileSection(f, { viewed: marks, autoOpen, conflict, near, loader, previous, prTag, moves, owners, inGroup, lines, deps, onViewed, comments, most = 1, again = false, baseTouched = false, gitHub, preview }) {
  const wasViewed = marks.has(f);
  // How the file can show as it looks, from preview (previewSource): a
  // binary image always does, an SVG or a Markdown file but a deleted one
  // when Rendered is on.
  const look = preview ? previewKind(f.new) : '';
  let rendered = look === 'image' && f.binary;
  const renders = look && !f.binary && !(look === 'markdown' && f.status === 'D');
  // What the file stands for before it is drawn: its height when this diff
  // was last drawn, else a guess from its line counts.
  // A generated lock file shows its packages, not its lines, until asked.
  const estimate = previous?.open && previous.height > 60 ? previous.height - sizes.closedFile
    : f.deps && f.generated ? sizes.line * 12
      : Math.min(sizes.line * Math.ceil((f.add + f.del) * 1.3 + 4), 200000);
  const name = f.old !== f.new ? `${f.old} → ${f.new}` : f.new;
  // The keys put the focus on the file, so Enter opens and closes it.
  const section = el('section', { class: f.generated ? 'file collapsed generated' : 'file collapsed', tabindex: '-1' });
  section.fileKey = fileKey(f);
  section.path = name;
  section.paths = [f.old, f.new];
  // Whether its code owners include you, which Mine keeps (mineOn).
  section.mine = Boolean(owners?.yours(f));
  section.newPath = f.new;
  // Where the file and its lines are on GitHub: its anchor on the Files
  // changed page comes before the lines are drawn.
  let anchor = '';
  let gitHubLink = null;
  if (gitHub) {
    pathAnchor(f.new).then((a) => {
      anchor = a;
      if (gitHubLink) gitHubLink.href = gitHub.file(f, anchor);
    });
  }
  const gitHubLine = (side, n) => (gitHub ? gitHub.line(f, side, n, anchor) : { why: STACKED });
  // section.gitHub is where gx goes: the line at the top of the file in view,
  // or the file when it is closed, not drawn or asked from the file tree.
  section.gitHub = (whole) => {
    if (!gitHub) return { why: STACKED };
    const top = stickyOffset();
    const code = !whole && isOpen() && [...(body?.querySelectorAll('td.code') || [])].find((c) => c.getBoundingClientRect().bottom > top && lineAt(c));
    const at = code && lineAt(code);
    if (at) return gitHubLine(at.side, at.n);
    const href = gitHub.file(f, anchor);
    return href ? { href } : { why: REPLAYED };
  };
  let body = null;
  let notes = null; // the review threads on the file and your drafts for it
  // A lock file's packages, listed over its raw diff, which a generated one
  // loads only when asked (rawWanted).
  let depsBox = null;
  let rawWanted = !f.generated;
  let li = null;
  let ticked = wasViewed; // Viewed as its box shows it, before the server answers
  let loadHint = null;
  let fold = null;
  let state = 'idle'; // idle, loading, shown, or held: a lock file's raw diff waits for Load diff
  let isNear = false;
  let onShown = null; // a jump to a line, waiting for the patch to be drawn
  const isOpen = () => !section.classList.contains('collapsed');
  const show = async () => {
    if (!body || state !== 'idle' || !isOpen()) return;
    loadHint?.remove();
    if (depsBox && !depsBox.dataset.asked) {
      depsBox.dataset.asked = '1';
      drawDeps(depsBox, f, deps);
    }
    if (depsBox && !rawWanted) {
      state = 'held';
      body.style.minHeight = '';
      body.drawsLine = () => false;
      body.replaceChildren(el('div', { class: 'file-note' }, el('button', {
        class: 'linkish load-diff',
        type: 'button',
        'data-key': `raw:${f.new}`,
        onclick: () => {
          rawWanted = true;
          state = 'idle';
          show();
        },
      }, 'Load diff'), ' · the raw diff of the lock file'));
      drawComments();
      return;
    }
    // Until the diff is drawn, a thread on a line waits for it; a file that
    // draws no line lists it over the file.
    const mine = body;
    if (rendered) {
      state = 'loading';
      body.drawsLine = () => false;
      const view = await (look === 'image' ? imageView(preview, f) : markdownView(preview, f));
      if (body !== mine) return; // Rendered went off meanwhile
      state = 'shown';
      body.style.minHeight = '';
      body.replaceChildren(view);
      drawComments();
      return;
    }
    if (f.binary) {
      body.drawsLine = () => false;
      body.innerHTML = '<div class="file-note">Binary file changed.</div>';
      state = 'shown';
      drawComments();
      return;
    }
    state = 'loading';
    body.style.minHeight = `${estimate}px`;
    const res = await loader(f, section, () => isNear && section.isConnected && isOpen());
    if (body !== mine) return; // Rendered went on meanwhile
    if (!res) {
      state = 'idle'; // it left the screen before its turn: asked again when back
      return;
    }
    body.style.minHeight = '';
    if (res.failed) {
      state = 'idle';
      body.innerHTML = `<div class="file-note error">Could not load this file: ${esc(res.error)}</div>`;
      body.drawsLine = () => false;
      drawComments();
      return;
    }
    state = 'shown';
    renderBody(body, f, res, near, moves, (start, count) => lines(f, start, count), comments, gitHubLine);
    onShown?.();
    onShown = null;
  };
  const setOpen = (open) => {
    section.classList.toggle('collapsed', !open);
    fold?.setAttribute('aria-expanded', String(open));
    const room = `${open && state !== 'shown' ? estimate + sizes.closedFile : sizes.closedFile}px`;
    // Off screen the browser sizes the section from contain-intrinsic-size;
    // on screen but not built yet, min-height keeps its room.
    section.style.containIntrinsicSize = `auto ${room}`;
    if (!body) section.style.minHeight = room;
    if (open && isNear) show();
  };
  // A modified file, most of them, wears no badge: the others stand out.
  const badge = () => f.status !== 'M' && el('span', { class: `fstatus s-${f.status}`, title: STATUS[f.status] }, f.status);
  const conflictTag = () => conflict && el('span', { class: 'tag conflict', title: conflict }, 'conflict');
  const baseTag = () => baseTouched && el('span', { class: 'tag base-touched', title: BASE_TOUCHED }, '⟲ base');
  const genTag = () => f.generated && el('span', {
    class: 'tag generated',
    title: `${f.generated.detail}\nGenerated files start closed; open one to load it.`,
  }, 'generated');
  // A side that changed nothing is faint.
  const stat = () => el('span', { class: 'fstat' }, el('span', { class: f.add ? 'add' : 'add zero' }, `+${num(f.add)}`), ' ',
    el('span', { class: f.del ? 'del' : 'del zero' }, `−${num(f.del)}`));
  // The tree is made of links, which cannot hold the tags' own: there the
  // pull requests of a stack are dots of their colour, five at most and an
  // ellipsis for the others, so the name keeps its room; a count there would
  // read as one of the file's lines. The header has room for all of them.
  const prTags = (link) => {
    if (!prTag || !f.prs?.length) return false;
    const rest = link || f.prs.length <= 5 ? [] : f.prs.slice(4);
    return el('span', { class: 'pr-tags' }, (rest.length ? f.prs.slice(0, 4) : f.prs).map((n) => prTag(n, link)),
      rest.length > 0 && el('span', { class: 'more', title: `Also changed by ${rest.map((n) => `#${n}`).join(', ')}` }, '…'));
  };
  // Its code owners in a run of text, yours lit; the title says which are
  // you and the rules of CODEOWNERS that name them. In the tree, out of the
  // owners' groups, only whether it is yours.
  const ownerTags = () => owners && el('span', {
    class: 'owner-tags',
    title: [...(f.owners?.names || []).map((n) => (owners.isMe(n)
      ? `${n}: ${n.toLowerCase() === `@${owners.me.login}`.toLowerCase() ? 'you' : 'a team you are in'}` : n)), owners.rules(f)].join('\n'),
  }, f.owners?.names.length ? f.owners.names.map((n, i) => [i > 0 && ', ', owners.isMe(n) ? el('b', {}, ownerName(n)) : ownerName(n)])
    : el('i', {}, 'no owner'));
  const yours = owners && !inGroup && owners.yours(f);
  // The lines of it that moved within the diff, which it draws dimmed.
  const movedLines = movedCount(f);
  // The review comments on the file, which its row of the tree counts: the
  // open threads, and your drafts but the replies to an open one, which count
  // with their thread. The diff of a stack takes none.
  const reviewCount = () => {
    if (comments.stack) return null;
    const threads = threadsOf(comments.page).filter((t) => t.path === f.new);
    const open = new Set(threads.filter((t) => !t.resolved).map((t) => t.id));
    const drafts = draftsOf(comments.page.pr).filter((d) => d.path === f.new);
    return {
      n: open.size + drafts.filter((d) => !open.has(d.thread)).length,
      open: open.size,
      resolved: threads.length - open.size,
      drafts: drafts.length,
    };
  };
  // A bubble and the count, filled while drafts of yours wait: told by its
  // shape, not the accent; the row's title says it in words.
  const notesTag = () => {
    const c = reviewCount();
    const ai = c ? aiFindings(comments.page).filter((a) => a.path === f.new).length : 0;
    if (!c?.n && !ai) return null;
    return el('span', { class: 'notes-tags', 'aria-hidden': 'true' }, ai > 0 && el('span', { class: 'ai-n', title: plural(ai, 'finding of the AI review', 'findings of the AI review') }, `✦${num(ai)}`),
      c.n > 0 && el('span', { class: `notes${c.drafts ? ' mine' : ''}` }, num(c.n)));
  };
  const notesLine = () => {
    const c = reviewCount();
    return c && [c.open && plural(c.open, 'open review thread'),
      c.resolved && (c.open ? `${num(c.resolved)} resolved` : plural(c.resolved, 'resolved review thread')),
      c.drafts && plural(c.drafts, 'draft of yours', 'drafts of yours')].filter(Boolean).join(', ');
  };
  // The tree's row is named by the file's path and its tags, in words.
  const rowTitle = (viewedNow) => [f.new, f.old !== f.new && `Renamed from ${f.old}`, f.status !== 'M' && f.status !== 'R' && STATUS[f.status],
    conflict && 'conflict', baseTouched && 'base changed too', again && !viewedNow && 'changed since you viewed it', f.generated && 'generated',
    yours && 'yours', viewedNow && 'viewed', notesLine()].filter(Boolean).join('\n');
  // newBody is an empty body: the patch, drawn or shown further by an
  // expander, may then draw the lines of drafts the list holds.
  const newBody = () => {
    const b = el('div', { class: 'file-body diff-scope' });
    b.onLines = () => drawComments();
    return b;
  };
  // setRendered shows the file as it looks, or its diff again, in a new
  // body, and opens it.
  let renderedButton = null;
  const setRendered = (on) => {
    rendered = on;
    renderedButton?.setAttribute('aria-pressed', String(on));
    const fresh = newBody();
    body.replaceWith(fresh);
    body = fresh;
    state = 'idle';
    drawComments();
    if (isOpen()) show();
    else setOpen(true);
  };
  section.prepare = () => {
    if (body) return;
    section.style.minHeight = '';
    body = newBody();
    if (isOpen()) body.style.minHeight = `${estimate}px`;
    const viewed = el('input', { type: 'checkbox', checked: marks.has(f) });
    const showViewed = (on) => {
      viewed.checked = on;
      ticked = on;
      li?.classList.toggle('viewed', on);
      if (li) li.firstChild.title = rowTitle(on);
      onViewed();
    };
    viewed.addEventListener('change', async () => {
      const on = viewed.checked;
      showViewed(on);
      setOpen(!on);
      if (on && section.getBoundingClientRect().top < stickyOffset()) scrollToFile(section);
      if (on && prefs.autonext) unviewed(1);
      const done = viewedQueue.then(() => marks.set(f, on));
      setViewedQueue(done.catch(() => {}));
      try {
        await done;
      } catch (err) {
        showViewed(marks.has(f));
        alert(`Could not mark ${name} ${on ? 'viewed' : 'not viewed'}: ${err.message}`);
      }
      onViewed();
    });
    const big = !f.generated && f.add + f.del > AUTO_OPEN_FILE && el('span', { class: 'tag', title: 'Big diffs start closed; open it to load it' }, 'large');
    // A click anywhere on the header opens the file; the button says so, and
    // the chevron is a button for the keyboard.
    loadHint = f.generated && !f.deps ? el('button', { class: 'linkish load-diff', type: 'button' }, 'Load diff') : null;
    fold = el('button', { class: 'fold', type: 'button', title: 'Open or close the file (za)', 'aria-label': `Open or close ${name}`,
      'aria-expanded': String(isOpen()) }, el('span', { class: 'chevron' }));
    // Comment writes a comment on the whole file; its click opens no file.
    const comment = !comments.stack && el('button', {
      class: 'btn small ctl comment',
      type: 'button',
      'data-key': `comment:${f.new}`,
      title: 'Comment on the whole file, in your review',
      onclick: (e) => {
        e.stopPropagation();
        openComposer(comments.page, { path: f.new });
      },
    }, 'Comment');
    // Open opens the file in the editor, in the local clone, at its first
    // line; the title, asked as the pointer comes, says how to set a clone
    // while there is none.
    const pr = comments.page.pr;
    const open = f.status !== 'D' && el('button', {
      class: 'btn small ctl open-file',
      type: 'button',
      'data-key': `open:${f.new}`,
      'aria-label': `Open ${f.new} in your editor`,
      html: OPEN_ICON,
      onpointerenter: (e) => {
        e.currentTarget.title = editorTitle(pr, f.new, 1);
      },
      onclick: (e) => {
        e.stopPropagation();
        openLine(pr, f.new, 1);
      },
    });
    renderedButton = renders && el('button', {
      class: 'btn small ctl rendered',
      type: 'button',
      'data-key': `rendered:${f.new}`,
      'aria-pressed': String(rendered),
      title: look === 'image' ? 'Show the image as it looks, old and new, instead of its source'
        : 'Show the file rendered by GitHub, its changed blocks marked, instead of its diff',
      onclick: (e) => {
        e.stopPropagation();
        setRendered(!rendered);
      },
    }, 'Rendered');
    const href = gitHub?.file(f, anchor);
    gitHubLink = href && el('a', {
      class: 'btn small ctl', href, target: '_blank', rel: 'noopener', 'data-key': `github:${f.new}`,
      title: 'The file on GitHub: in the pull request’s Files changed when the right side is its latest push, else at the commit (gx)',
    }, 'GitHub ↗');
    const head = el('header', {
      class: 'file-head',
      onclick: (e) => {
        if (!e.target.closest('label, a')) setOpen(!isOpen());
      },
    }, fold, badge() || el('span', { class: 'fstatus-slot' }), pathLabel(f, name),
    prTags(true), ownerTags(), conflictTag(), baseTag(), genTag(), big, loadHint,
    movedLines > 0 && el('span', { class: 'moved', title: `${plural(movedLines, 'line')} moved within the diff are dimmed` }, `${num(movedLines)} moved`),
    stat(), renderedButton, gitHubLink, open, comment,
    el('label', {
      class: 'viewed',
      title: marks.title || (marks.whole ? 'Marks the file viewed in every diff with this version of it, and on GitHub when it is the version of the latest push (v)'
        : `Marks the file viewed in ${marks.label} only: this diff starts neither from the base nor from the revision you marked reviewed, so it may not show all of the file's changes, and GitHub is not told (v)`),
    }, viewed, 'Viewed', !marks.whole && el('span', { class: 'scope' }, `· ${marks.label}`)));
    notes = el('div', {
      class: 'file-comments',
      onclick: (e) => {
        const button = e.target.closest('button[data-act]');
        if (!button) return;
        // A button in the head of a folded thread leaves it folded.
        e.preventDefault();
        if (button.dataset.act === 'threads') {
          const shown = (comments.page.threadsShown ||= new Set());
          if (!shown.delete(f.new)) shown.add(f.new);
          section.drawReview();
          return;
        }
        // A draft's line in the list goes to the draft under it. The list
        // links only the drafts the diff draws, so the composer, which
        // deletes a draft too, is only the way out should it not find one.
        if (button.dataset.act === 'goto') {
          const d = draftsOf(comments.page.pr).find((x) => x.id === button.closest('[data-draft]').dataset.draft);
          if (d) section.reveal((shown) => shown.revealDraft?.(d) || openComposer(comments.page, { draft: d }));
          return;
        }
        const ai = button.closest('[data-ai]')?.dataset.ai;
        if (ai) aiAct(comments.page, ai, button.dataset.act);
        else if (!threadAct(comments.page, button)) draftAct(comments.page, button.closest('[data-draft]')?.dataset.draft, button.dataset.act);
      },
    });
    depsBox = f.deps ? el('div', { class: 'file-deps' }) : null;
    section.append(head, notes, ...(depsBox ? [depsBox] : []), body);
    headSize.observe(head);
    drawComments();
  };
  // drawComments lists, between the header and the body, the review threads
  // on the file the View menu shows, and any it keeps (threadKept), each
  // with your replies to it, but those the diff draws under their lines; a
  // line counts the others, with a button that shows them in this file, or
  // hides them again, there and under the lines. Then come your other
  // drafts for it, one line each: the diff may not draw the lines they are on.
  // The ones on the code the built-in view shows on their side, as
  // lineDrafts finds them, on a line the drawn diff holds, as revealDraft
  // finds it, are links to them under their lines. A diff between two
  // revisions leaves out the lines neither changed: a draft on one keeps
  // its Edit and Delete here, until an expander shows its line. Before the
  // file is drawn no draft is under its line, and the list draws again
  // once it is (onLines).
  const drawComments = () => {
    if (comments.stack) return;
    const { page } = comments;
    const at = (t) => (t.file ? 0 : t.line || t.originalLine);
    const threads = threadsOf(page).filter((t) => threadPath(comments, t) === f.new).sort((a, b) => at(a) - at(b));
    const drafts = draftsOf(page.pr).filter((d) => d.path === f.new);
    const replies = (t) => drafts.filter((d) => d.thread === t.id);
    const all = Boolean(page.threadsShown?.has(f.new));
    const hidden = threads.filter((t) => threadHidden(t) && !threadKept(page, t, replies(t)));
    const atLine = (spot) => Boolean(spot) && (body?.drawsLine?.(spot) ?? true);
    const shown = threads.filter((t) => threadShown(page, t, replies(t)) && !atLine(threadSpot(comments, t)));
    const ids = new Set(threads.map((t) => t.id));
    const others = drafts.filter((d) => !ids.has(d.thread));
    const under = (d) => comments.builtin && d.line > 0 && d.blob === (d.side === 'LEFT' ? f.oldBlob : f.blob)
      && Boolean(body?.drawsLine?.(d));
    keepFocus(notes, () => notes.replaceChildren(...shown.map((t) => threadBox(page, threadHere(page, t), replies(t))),
      ...(hidden.length ? [el('button', {
        class: 'linkish threads-more',
        type: 'button',
        'data-act': 'threads',
        'data-key': `threads:${f.new}`,
        'aria-expanded': String(all),
        title: `${all ? 'Hide them again' : 'Show them in this file'}: the View menu picks the review threads the files show`,
      }, all ? `Hide ${hiddenText(hidden)}` : `${hiddenText(hidden)} hidden · Show`)] : []),
      ...aiFindings(page).filter((a) => a.path === f.new && !(a.line && a.blob === f.blob && comments.builtin && (body?.drawsLine?.(a) ?? true))).map((a) => aiFindingBox(page, a)),
      ...(others.length ? [el('ul', { class: 'draft-list' }, others.map((d) => draftItem(page, d, under(d))))] : [])), section);
  };
  // showNotes counts the review comments again on the file's row of the
  // tree, once the tree has built it, in place: the tree keeps its focus,
  // filter and scroll.
  const showNotes = () => {
    if (!li) return;
    const a = li.firstChild;
    a.querySelector(':scope > .notes-tags')?.remove();
    const tag = notesTag();
    if (tag) a.querySelector(':scope > .fstat').before(tag);
    a.title = rowTitle(li.classList.contains('viewed'));
  };
  // drawReview shows the review as it is now: the count on the file's row,
  // which the tree may have built before the file, the threads and drafts
  // above the body and, when drafts says they changed, those under its lines.
  section.drawReview = () => {
    showNotes();
    if (!body) return;
    drawComments();
    body.redrawNotes?.();
  };
  section.setOpen = setOpen;
  section.isOpen = isOpen;
  section.isViewed = () => ticked;
  section.onNear = (n) => {
    isNear = n;
    if (n) {
      section.prepare();
      show();
    }
  };
  // reveal opens the file, with the focus unless focus is false, and shows a
  // place in it, by show, once its patch is drawn: a line of a side, a draft
  // under its line. Not when the reader went elsewhere meanwhile: scrolled,
  // jumped or closed it, which takes the file off the pin.
  section.reveal = (show, focus = true) => {
    section.prepare();
    setOpen(true);
    if (focus) jumpTo(section);
    else scrollToFile(section);
    onShown = () => {
      if (pinned === section && section.isConnected && isOpen()) show(body);
    };
    if (state === 'shown') {
      onShown();
      onShown = null;
    }
  };
  // The row of the file in the tree: its tick, its badge, its name and its
  // marks. It knows its file, so the keys that act on a file act on it. A
  // click opens the file and goes there with the focus; Enter does the same
  // and leaves the focus in the tree, so j Enter j Enter walks the files.
  section.listItem = () => {
    const a = el('a', {
      href: '#',
      tabindex: '-1',
      'data-key': `file:${f.new}`,
      title: rowTitle(wasViewed),
      onclick: (e) => {
        e.preventDefault();
        const fromKeys = a.matches(':focus-visible');
        // A file clicked in the column above the diff folds it, so the file
        // comes up under the bars; from the keys the cursor stays in it.
        if (!fromKeys) current?.side?.classList.add('folded');
        section.prepare();
        setOpen(true);
        scrollToFile(section);
        if (!fromKeys) section.focus({ preventScroll: true });
      },
    }, el('span', { class: 'ficon tick', 'aria-hidden': 'true', html: ICON.file }),
    el('span', { class: 'name' }, f.new.slice(dirOf(f.new).length)),
    prTags(false),
    conflict && el('span', { class: 'conflict-mark', 'aria-hidden': 'true' }, '!'),
    baseTouched && el('span', { class: 'base-mark', 'aria-hidden': 'true' }, '⟲'),
    yours && el('span', { class: 'yours-dot', 'aria-hidden': 'true' }),
    notesTag(),
    stat(),
    el('span', { class: `ficon st-icon s-${f.status}`, 'aria-hidden': 'true', html: STATUS_ICON[f.status] || STATUS_ICON.M }));
    // Its bar: a square root of its share, so a small file still shows,
    // green as far as its lines are added and red for the rest.
    if (f.add + f.del > 0) {
      a.classList.add('sized');
      a.style.setProperty('--size', Math.min(1, Math.sqrt((f.add + f.del) / most)).toFixed(3));
      a.style.setProperty('--adds', `${((100 * f.add) / (f.add + f.del)).toFixed(1)}%`);
    }
    a.section = section;
    section.treeLink = a;
    return (li = el('li', { class: wasViewed ? 'viewed' : again ? 'again' : '' }, a));
  };
  setOpen(previous ? previous.open : autoOpen && !wasViewed);
  near.observe(section);
  return section;
}

// bodyLoader fetches the patches of files, batching the ones asked for in
// the same moment, and keeps them for the page so drawing the diff again
// (split view, coming back to it) does not fetch them again. A file that is
// no longer wanted (it left the screen, the view was replaced) when its turn
// comes is dropped, so the file on screen never waits behind them. The files
// on screen go first, then the nearest. An external engine answers a batch
// only once it rendered every file of it, so with one each file goes on its
// own, three at a time: the browser opens six connections to a host, and the
// page's other requests need some.
function bodyLoader(page, d) {
  const engine = engineOptions(page);
  const { ws, algo } = prefs;
  const nocom = hidesComments(prefs);
  const prefix = `${d.from}..${d.to}|${ws ? 'ws' : ''}|${nocom ? 'nocom' : ''}|${algo}|${engine ? JSON.stringify(engine) : 'builtin'}`;
  page.bodies ||= new Map();
  page.bodiesSize ||= 0;
  const size = (res) => res.diff.length + (res.html?.length || 0);
  const remember = (key, res) => {
    const old = page.bodies.get(key);
    if (old) {
      page.bodies.delete(key);
      page.bodiesSize -= size(old);
    }
    page.bodies.set(key, res);
    page.bodiesSize += size(res);
    for (const [k, v] of page.bodies) {
      if (page.bodiesSize <= BODY_CACHE || k === key) break;
      page.bodies.delete(k);
      page.bodiesSize -= size(v);
    }
  };
  const weight = (f) => f.add + f.del + 10;
  const queue = [];
  let inFlight = 0;
  let scheduled = false;
  const drop = () => {
    while (queue.length && !queue[0].wanted()) queue.shift().resolve(null);
  };
  // away is how far a file is from the screen, under the bars: 0 on it.
  const away = (section, top) => {
    const r = section.getBoundingClientRect();
    return r.bottom < top ? top - r.bottom : Math.max(0, r.top - window.innerHeight);
  };
  const pump = () => {
    scheduled = false;
    const top = stickyOffset();
    for (const item of queue) item.away = away(item.section, top);
    queue.sort((a, b) => a.away - b.away);
    for (drop(); queue.length && inFlight < (engine ? 3 : 2); drop()) {
      const batch = [];
      let lines = 0;
      while (queue.length && batch.length < (engine ? 1 : 100) && (!batch.length || lines + weight(queue[0].f) <= 20000)) {
        lines += weight(queue[0].f);
        batch.push(queue.shift());
        drop();
      }
      inFlight++;
      api(`${prPath(page.pr)}/files`, {
        method: 'POST',
        body: { from: d.from, to: d.to, files: batch.map(({ f }) => ({ old: f.old, new: f.new })), ws, nocom, algo, ...engine },
      }).then((res) => batch.forEach((item, i) => {
        remember(item.key, res.files[i]);
        item.resolve(res.files[i]);
      })).catch((err) => batch.forEach((item) => item.resolve({ diff: '', failed: true, error: err.message })))
        .finally(() => {
          inFlight--;
          pump();
        });
    }
  };
  return (f, section, wanted = () => true) => {
    const key = `${prefix}|${f.old}|${f.new}`;
    const hit = page.bodies.get(key);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      queue.push({ f, section, key, resolve, wanted });
      if (!scheduled) {
        scheduled = true;
        setTimeout(pump, 0);
      }
    });
  };
}

// renderBody draws a file's patch. In the built-in view a line's number takes
// a review comment, by what the diff takes of them, comments.
function renderBody(body, f, res, near, moves, fetchLines, comments, gitHubLine) {
  body.drawsLine = () => false;
  if (res.html != null) {
    const lines = (res.html.match(/\n/g) || []).length + 1;
    body.replaceChildren(lazyBox(near, lines * sizes.ansiLine + 16, () => `<pre class="ansi">${res.html}</pre>`));
    body.onLines?.();
    return;
  }
  const model = fileModel(res.diff);
  const notes = [
    res.error && `${prefs.engine} could not render this file, so it is shown with the built-in view: ${res.error}`,
    model.notes.length && `File ${model.notes.join(', ')}.`,
  ].filter(Boolean).map((n) => `<div class="file-note">${esc(n)}</div>`).join('');
  if (!model.chunks.length) {
    // A renamed file, or one whose mode changed, that Hide comments left no
    // line of did change its comments: it says so, beside its other notes.
    const hidden = !model.binary && f.commentLines > 0 && hidesComments(prefs)
      && `Hide comments left out the ${plural(f.commentLines, 'line')} this file changed in its comments: :set comments shows them.`;
    const what = model.binary ? 'Binary file changed.'
      : hidden ? (f.status === 'R' ? 'File renamed, with changes to comments alone.' : 'No change but to comments.')
        : { R: 'File renamed without changes.', A: 'Empty file added.', D: 'Empty file deleted.' }[f.status] || 'No textual changes.';
    body.innerHTML = (notes || `<div class="file-note">${what}</div>`) + (hidden ? `<div class="file-note">${esc(hidden)}</div>` : '');
    body.onLines?.();
    return;
  }
  // An added or deleted file has lines on one side only: split view would
  // leave the other half empty, so it is drawn as one side, without the
  // column of numbers of the side it lacks or its one "@@ -0,0" hunk header.
  model.whole = { A: 'added', D: 'deleted' }[f.status] || '';
  model.split = prefs.split && !model.whole;
  model.moved = movedLines(f);
  model.moveLabel = (m) => moves.label(f, m);
  model.lang = syntax.languageOf(f.new);
  // The server says which files it left the comment changes out of: the
  // comment lines of the hunks it kept are dimmed in them alone.
  model.comments = Boolean(f.comments && hidesComments(prefs));
  model.directive = directiveOf(f.new);
  // The lines an expander shows, by their number on the new side; a deleted file has no new side to show.
  model.texts = new Map();
  model.gaps = f.status === 'D' ? new Map() : gapsOf(model.lines);
  model.page = comments.page;
  model.notes = lineNotes(comments, f);
  model.notesSeen = JSON.stringify([...(model.notes || [])]);
  // The sides whose lines take comments light their numbers, the others dim them.
  const takes = comments.builtin && res.hunks?.length > 0;
  body.classList.toggle('takes-right', takes && comments.right);
  body.classList.toggle('takes-left', takes && comments.left);
  // Keep the function in sight, of the View menu: the lines pin it (pinRow),
  // in a body that lets them stick to the window.
  model.pin = Boolean(prefs.pinFn);
  body.classList.toggle('pins', model.pin);
  body.innerHTML = notes;
  const boxes = model.chunks.map((chunk) => {
    const draw = () => chunkTable(model, chunk);
    const box = lazyBox(near, chunkRows(model, chunk) * sizes.line, draw);
    // redraw draws the chunk again, with the lines its expanders have shown since.
    box.redraw = () => {
      box.innerHTML = draw();
      showPicked(box);
    };
    // ]c and [c find the hunks of a chunk not drawn yet by this; the file of
    // one side draws no hunk header, so they stop at the file itself.
    box.hunks = !chunk.slice && !model.whole && model.lines.slice(chunk.from, chunk.to).some((l) => l[0] === '@');
    return box;
  });
  // expandGap shows more of a gap, from the new side of the file, and draws its chunk again.
  const expandGap = async (btn) => {
    const row = btn.closest('tr.expander');
    const gap = model.gaps.get(row.dataset.gap);
    const act = btn.dataset.act;
    const rest = gap.hi - gap.lo + 1;
    const count = Math.min(act === 'all' ? EXPAND_MAX : EXPAND_STEP, rest);
    const start = act === 'up' ? gap.hi - count + 1 : gap.lo;
    row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    let got;
    try {
      got = await fetchLines(start, count);
    } catch (err) {
      // The error goes under the row's text, which may be its hunk's
      // header, and the arrows try again.
      const cell = row.lastElementChild;
      cell.querySelector('.file-note')?.remove();
      cell.insertAdjacentHTML('beforeend', `<div class="file-note error">Could not load these lines: ${esc(err.message)}</div>`);
      row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      return;
    }
    got.lines.forEach((s, k) => model.texts.set(start + k, { s, o: got.old?.[k], i: model.lines.push(` ${s}`) - 1 }));
    if (act === 'up') gap.hi = start - 1;
    else gap.lo = start + got.lines.length;
    // The end of the file is known once a line of it is asked for.
    if (gap.hi === Infinity) gap.hi = got.total;
    row.closest('.chunk').redraw();
    body.onLines?.();
  };
  body.append(...boxes);
  // revealLine draws the chunk that holds a line of a side, the first line
  // of a move or any changed one, scrolls to it and flashes it.
  body.revealLine = (side, line) => {
    const box = boxes[chunkOf(model, side, line)];
    box?.onNear(true);
    const row = (box?.querySelector(`[data-mv="${side}${line}"]`) || box?.querySelector(`td.ln[data-${side === '-' ? 'o' : 'n'}="${line}"]`))?.closest('tr');
    if (!row) return;
    scrollToLine(row);
    row.classList.add('flash');
    row.addEventListener('animationend', () => row.classList.remove('flash'), { once: true });
  };
  // revealHit draws the chunk that holds a hit of the search, by the line of
  // the patch it is on, scrolls to it and lights it and the text found.
  body.revealHit = (h) => {
    const box = boxes[model.chunks.findIndex((c) => (c.slice ? c.slice.dels.includes(h.at) || c.slice.adds.includes(h.at) : h.at >= c.from && h.at < c.to))];
    box?.onNear(true);
    const number = box?.querySelector(`td.ln[data-${h.side === '-' ? 'o' : 'n'}="${h.line}"]`);
    if (!number) return;
    let code = number.nextElementSibling;
    while (code && !code.matches('td.code')) code = code.nextElementSibling;
    if (code) markText(code, h.col, h.len);
    const row = number.closest('tr');
    row.classList.add('search-hit');
    scrollToLine(row);
  };
  // draftChunk is the index of the chunk that draws the line a draft is on,
  // -1 when the diff leaves it out. A line an expander showed is in its
  // gap, which the chunk with the hunk header under it draws, or the last
  // one for the end of the file. A line of a hunk is in the last chunk
  // starting at or before it on its side: a chunk knows where it starts,
  // not every line.
  // newLine is the number on the new side of a line of the old one in a gap:
  // as the server numbered the lines shown, or by the gap's own shift.
  const newLine = (gap, line) => {
    for (const [n, shown] of model.texts) if (shown.o === line) return n;
    const n = line - gap.delta;
    return model.texts.get(n)?.o === undefined ? n : NaN;
  };
  const draftChunk = (d) => {
    const left = d.side === 'LEFT';
    for (const [key, gap] of model.gaps) {
      const n = left ? newLine(gap, d.line) : d.line;
      if (n < gap.first || n > gap.last) continue;
      if (!model.texts.has(n)) return -1;
      return key === 'tail' ? boxes.length - 1 : model.chunks.findIndex((chunk) => !chunk.slice && chunk.from <= Number(key) && Number(key) < chunk.to);
    }
    const inHunk = model.lines.some((l) => {
      const m = l[0] === '@' && HUNK_RANGE.exec(l);
      if (!m) return false;
      const [start, count] = left ? [m[1], m[2]] : [m[3], m[4]];
      return d.line >= Number(start) && d.line < Number(start) + (count === undefined ? 1 : Number(count));
    });
    return inHunk ? model.chunks.findLastIndex((chunk) => (left ? chunk.oldNo : chunk.newNo) <= d.line) : -1;
  };
  // revealThread draws the chunk a thread's line is in, if the diff draws
  // the thread under it, and gives its card.
  body.revealThread = (t) => {
    const spot = threadSpot(comments, t);
    const box = spot && boxes[draftChunk(spot)];
    box?.onNear(true);
    return box?.querySelector(`details.thread[data-thread="${CSS.escape(t.id)}"]`) || null;
  };
  // drawsLine tells whether the diff draws the line of a side a draft or a
  // thread is on, now or as its chunk comes near: what it draws under it
  // leaves the list over the file, or is linked from there.
  body.drawsLine = (d) => draftChunk(d) >= 0;
  // revealDraft draws the chunk a draft's line is in, or an AI finding's, if
  // the diff draws that line, scrolls to it under it and gives its first
  // button the focus. It tells whether it did.
  body.revealDraft = (d, focus = true) => {
    const box = boxes[draftChunk(d)];
    box?.onNear(true);
    const draft = box?.querySelector(`[data-draft="${CSS.escape(d.id)}"], [data-ai="${CSS.escape(d.id)}"]`);
    if (!draft) return false;
    scrollToLine(draft.closest('tr'));
    if (focus) draft.querySelector('[data-act]').focus({ preventScroll: true });
    return true;
  };
  // redrawNotes draws the chunks on screen again when what goes under the
  // lines changed, the threads or the drafts; the others take it as they
  // come near.
  body.redrawNotes = () => {
    const notes = lineNotes(comments, f);
    const seen = JSON.stringify([...(notes || [])]);
    if (seen === model.notesSeen) return;
    model.notes = notes;
    model.notesSeen = seen;
    keepFocus(body, () => {
      for (const box of boxes) if (box.childElementCount) box.redraw();
    }, body.parentElement);
  };
  // A line of the right side shows an Open in editor at its end while the
  // pointer is on it: one button, moved from line to line.
  const pr = comments.page.pr;
  body.onmouseover = (e) => {
    const row = e.target.closest?.('tr');
    if (!row || row === opener.parentElement?.parentElement || f.status === 'D') return;
    const ln = [...row.querySelectorAll(':scope > td.ln')].at(-1);
    if (!ln?.dataset.n) return;
    opener.dataset.line = ln.dataset.n;
    opener.title = editorTitle(pr, f.new, Number(ln.dataset.n));
    ln.nextElementSibling?.append(opener);
  };
  // A Shift-click on a line's number picks lines, not text.
  body.onmousedown = (e) => {
    if (e.shiftKey && e.target.closest('td.ln[data-n], td.ln[data-o]')) e.preventDefault();
  };
  // The line under the pointer shows its actions at the right of its code:
  // one set for the file, moved from line to line, so the rows carry none.
  // Its link opens the line on GitHub, or says in its title why there is none.
  const gitHubLink = el('a', { class: 'gh-line', target: '_blank', rel: 'noopener' });
  const acts = el('span', { class: 'line-acts' }, gitHubLink);
  body.onpointerover = (e) => {
    const cell = e.target.closest?.('td.code, td.ln');
    const code = cell?.matches('td.ln') ? (cell.closest('table.split') ? cell.nextElementSibling : cell.parentElement.lastElementChild) : cell;
    if (!code?.matches('td.code') || acts.parentElement === code) return;
    const at = lineAt(code);
    if (!at) return;
    const to = gitHubLine(at.side, at.n);
    if (to.href) gitHubLink.href = to.href;
    else gitHubLink.removeAttribute('href');
    gitHubLink.title = to.why || `Line ${at.n} on GitHub (gx)`;
    gitHubLink.setAttribute('aria-label', gitHubLink.title);
    code.append(acts);
  };
  body.onclick = (e) => {
    if (e.target.closest('.open-editor')) {
      openLine(pr, f.new, Number(opener.dataset.line));
      return;
    }
    // A cut long line shows in full on click.
    const cut = e.target.closest('.trunc');
    if (cut) cut.replaceWith(model.lines[Number(cut.dataset.i)].slice(1 + MAX_LINE));
    const more = e.target.closest('.expand-btn');
    if (more) expandGap(more);
    const link = e.target.closest('.mv-link');
    if (link) {
      e.preventDefault();
      const at = link.parentElement.dataset.mv;
      moves.jump(model.moved[at[0]].get(Number(at.slice(1))));
    }
    // A line's number comments on it, and Shift-clicked, on the lines from
    // the one commented on to it; a draft drawn under it edits it.
    const number = e.target.closest('td.ln[data-n], td.ln[data-o]');
    if (number) commentLine(comments, f, res, number, e.shiftKey);
    const act = e.target.closest('.comment-draft [data-act]');
    const card = act?.closest('[data-draft], [data-ai]').dataset;
    if (card?.ai) aiAct(comments.page, card.ai, act.dataset.act);
    else if (card) draftAct(comments.page, card.draft, act.dataset.act);
    // A thread under its line takes a reply, in its card, and is resolved
    // or unresolved there.
    const button = e.target.closest('.thread button[data-thread]');
    if (button) threadAct(comments.page, button);
  };
  body.onLines?.();
}

// opener is the Open in editor of the line under the pointer, which the
// file bodies share, as only one line has the pointer.
const OPEN_ICON = glyph('<path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .14.11.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.78 2.78 2 3.75 2Zm6.85-.5h3.65a.25.25 0 0 1 .25.25V5.4a.25.25 0 0 1-.43.17L12.75 4.3 8.53 8.53a.75.75 0 0 1-1.06-1.06l4.22-4.22-1.27-1.27a.25.25 0 0 1 .18-.43Z"/>');
const opener = document.createElement('button');
Object.assign(opener, { className: 'open-editor', type: 'button', tabIndex: -1, innerHTML: OPEN_ICON });
opener.setAttribute('aria-hidden', 'true');

// editorTitle is what an Open in editor says: where it opens, or why it
// cannot and how to make it.
function editorTitle(pr, path, line) {
  const link = editorLink(pr.owner, pr.repo, path, line);
  return link.why || `Open ${path}:${line} in your editor: ${EDITOR_NOTE}`;
}

// movedLines maps the lines of a file that moved, by side and number, to the
// move they start or to true.
function movedLines(f) {
  const moved = { '-': new Map(), '+': new Map() };
  for (const m of f.moved || []) {
    for (let k = 0; k < m.lines; k++) moved[m.side].set(m.line + k, k === 0 ? m : true);
  }
  return moved;
}

// movedCount is how many lines of a file moved within the diff, removed here
// or added here: the lines it draws dimmed.
const movedCount = (f) => (f.moved || []).reduce((n, m) => n + m.lines, 0);

// chunkOf is the index of the chunk of a file's model that holds a line of a side.
function chunkOf(model, side, line) {
  return model.chunks.findIndex((c) => {
    if (!c.slice) return line >= c.lo[side] && line <= c.hi[side];
    const start = side === '-' ? c.oldNo : c.newNo;
    return line >= start && line < start + c.slice[side === '-' ? 'dels' : 'adds'].length;
  });
}

// fileModel reads one file's patch: its header notes, its lines, and its
// chunks. A chunk is either a run of about CHUNK lines that ends where a
// context line or hunk header starts, or a slice of a change block too big
// for one chunk, cut by pair so split view keeps old and new lines side by
// side. Each chunk knows the line numbers it starts at and, unless it is a
// slice, the first and last numbers of the lines each side removes or adds
// in it, lo and hi.
function fileModel(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const model = { lines, notes: [], binary: false, chunks: [] };
  let i = 0;
  for (; i < lines.length && !lines[i].startsWith('@@'); i++) {
    const l = lines[i];
    if (l.startsWith('old mode ')) model.notes.push(`mode ${l.slice(9)}`);
    else if (l.startsWith('new mode ') && model.notes.length) model.notes[model.notes.length - 1] += ` → ${l.slice(9)}`;
    else if (l.startsWith('Binary files ') || l.startsWith('GIT binary patch')) model.binary = true;
  }
  let from = i;
  let oldNo = 0;
  let newNo = 0;
  let startOld = 0;
  let startNew = 0;
  let lo = { '-': Infinity, '+': Infinity };
  let hi = { '-': -Infinity, '+': -Infinity };
  // holds notes that the chunk being built removes or adds n lines from first on.
  const holds = (side, first, n) => {
    if (n > 0) [lo[side], hi[side]] = [Math.min(lo[side], first), Math.max(hi[side], first + n - 1)];
  };
  const close = (to) => {
    if (to > from) model.chunks.push({ from, to, oldNo: startOld, newNo: startNew, lo, hi });
    lo = { '-': Infinity, '+': Infinity };
    hi = { '-': -Infinity, '+': -Infinity };
  };
  while (i < lines.length) {
    const c = lines[i][0];
    if (c === '-' || c === '+') {
      // A change block: deletions, then additions, each maybe followed by "\ No newline".
      const dels = [];
      const adds = [];
      let j = i;
      for (; j < lines.length && lines[j][0] === '-'; j++) {
        dels.push(j);
        if (lines[j + 1]?.[0] === '\\') j++;
      }
      for (; j < lines.length && lines[j][0] === '+'; j++) {
        adds.push(j);
        if (lines[j + 1]?.[0] === '\\') j++;
      }
      if (j - i > MAX_BLOCK) {
        close(i);
        for (let p = 0; p < Math.max(dels.length, adds.length); p += MAX_BLOCK) {
          model.chunks.push({
            slice: { dels: dels.slice(p, p + MAX_BLOCK), adds: adds.slice(p, p + MAX_BLOCK) },
            oldNo: oldNo + p,
            newNo: newNo + p,
          });
        }
        [from, startOld, startNew] = [j, oldNo + dels.length, newNo + adds.length];
      } else {
        holds('-', oldNo, dels.length);
        holds('+', newNo, adds.length);
      }
      oldNo += dels.length;
      newNo += adds.length;
      i = j;
      continue;
    }
    if (c !== '\\' && i - from >= CHUNK) {
      close(i);
      [from, startOld, startNew] = [i, oldNo, newNo];
    }
    if (c === '@') {
      const m = HUNK.exec(lines[i]);
      if (m) [oldNo, newNo] = [Number(m[1]), Number(m[2])];
      if (i === from) [startOld, startNew] = [oldNo, newNo];
    } else if (c === ' ') {
      oldNo++;
      newNo++;
    }
    i++;
  }
  close(i);
  return model;
}

// chunkRows is how many table rows a chunk takes, for its placeholder.
function chunkRows(model, chunk) {
  if (!chunk.slice) return chunk.to - chunk.from;
  const { dels, adds } = chunk.slice;
  return model.split ? Math.max(dels.length, adds.length) : dels.length + adds.length;
}

// chunkTable draws the lines of one chunk as a table, the drafts on a line
// under it.
function chunkTable(model, chunk) {
  const rows = [];
  let run = [];
  const note = notesUnder(model);
  const flush = () => {
    // While Hide comments is on, a changed line that is all comment is dimmed.
    if (model.comments) for (const l of run) l.cm = l.t !== ' ' && commentOnly(l.s, l.tk, model.directive);
    for (const b of blocks(run)) rows.push(model.split ? splitRows(b, note, pin) : unifiedRows(b, note, pin));
    run = [];
  };
  // pin is the copy, to keep in sight, of a line that starts a function,
  // under the ranges of the hunk it is in; nothing for any other line, and
  // no pin at all unless the View menu asks for them.
  const above = model.pin && pinAbove(model, chunk);
  let range = above?.range || '';
  const pin = model.pin ? (s) => (FUNC_LINE.test(s) ? pinRow(model, range, fnText(range, s)) : '') : undefined;
  if (above) rows.push(pinRow(model, above.range, above.fn));
  const nonlAfter = (i) => model.lines[i + 1]?.[0] === '\\';
  // mv is how a moved line is drawn: dimmed, and the first of a move with the link to its other end.
  const mv = (side, no) => {
    const m = model.moved[side].get(no);
    return m && { label: m !== true && model.moveLabel(m) };
  };
  // tk is the syntax tokens of a line of a side, which goes on from the
  // state the side's line before left, from the start of the chunk or hunk.
  // A line cut on screen is lexed whole, so that a string it closes past the
  // cut stays closed; past LEX_LINE its state is not known, and dropped.
  const states = { '-': null, '+': null };
  const tk = (side, s) => {
    if (!model.lang) return undefined;
    const [tokens, next] = syntax.lex(model.lang, s.length > LEX_LINE ? s.slice(0, LEX_LINE) : s, states[side]);
    states[side] = s.length > LEX_LINE ? null : next;
    return tokens;
  };
  if (chunk.slice) {
    run = [
      ...chunk.slice.dels.map((i, k) => {
        const s = model.lines[i].slice(1);
        return { t: '-', s, o: chunk.oldNo + k, i, nonl: nonlAfter(i), mv: mv('-', chunk.oldNo + k), tk: tk('-', s) };
      }),
      ...chunk.slice.adds.map((i, k) => {
        const s = model.lines[i].slice(1);
        return { t: '+', s, n: chunk.newNo + k, i, nonl: nonlAfter(i), mv: mv('+', chunk.newNo + k), tk: tk('+', s) };
      }),
    ];
  } else {
    let oldNo = chunk.oldNo;
    let newNo = chunk.newNo;
    for (let i = chunk.from; i < chunk.to; i++) {
      const line = model.lines[i];
      switch (line[0]) {
        case '@': {
          flush();
          const gap = model.gaps.get(String(i));
          if (gap) rows.push(gapHTML(model, String(i), gap, line, pin));
          else if (!model.whole) rows.push(hunkRow(model, line));
          // The file of one side draws no header, and pins its functions alone.
          const [head, fn] = hunkParts(line);
          range = gap || !model.whole ? head : '';
          if (model.pin && range) rows.push(pinRow(model, range, fn));
          const m = HUNK.exec(line);
          if (m) [oldNo, newNo] = [Number(m[1]), Number(m[2])];
          states['-'] = states['+'] = null;
          break;
        }
        case '+': {
          const s = line.slice(1);
          run.push({ t: '+', s, n: newNo, i, mv: mv('+', newNo), tk: tk('+', s) });
          newNo++;
          break;
        }
        case '-': {
          const s = line.slice(1);
          run.push({ t: '-', s, o: oldNo, i, mv: mv('-', oldNo), tk: tk('-', s) });
          oldNo++;
          break;
        }
        case ' ': {
          // A context line is on both sides, each coloured in its own run of lines.
          const s = line.slice(1);
          run.push({ t: ' ', s, o: oldNo++, n: newNo++, i, tko: tk('-', s), tk: tk('+', s) });
          break;
        }
        case '\\':
          if (run.length) run[run.length - 1].nonl = true;
          break;
        default:
      }
    }
  }
  flush();
  // The lines after the last hunk come after the last chunk's rows.
  if (model.gaps.has('tail') && chunk === model.chunks[model.chunks.length - 1]) rows.push(gapHTML(model, 'tail', model.gaps.get('tail'), '', pin));
  const cols = model.split ? '<col class="c-ln"><col><col class="c-ln"><col>' : '<col class="c-ln"><col class="c-ln"><col>';
  const layout = model.split ? 'split' : model.whole ? `unified whole-side ${model.whole}` : 'unified';
  return `<table class="diff ${layout}"><colgroup>${cols}</colgroup><tbody>${rows.join('')}</tbody></table>`;
}

// depsSource is how the package changes of a lock file are fetched, by its
// blobs on both sides, so any diff of the pull request's mirror can ask.
function depsSource(page) {
  return (f) => api(`${prPath(page.pr)}/deps?${new URLSearchParams({ path: f.new, old: f.oldBlob, new: f.blob })}`);
}

// drawDeps lists in box the packages whose versions a lock file changes, as
// a table: name, old version and new one, the major bumps marked.
async function drawDeps(box, f, fetchDeps) {
  box.replaceChildren(el('div', { class: 'file-note' }, 'Reading its packages…'));
  let changes;
  try {
    ({ changes } = await fetchDeps(f));
  } catch (err) {
    box.replaceChildren(el('div', { class: 'file-note error' }, `Could not read its packages: ${err.message}`));
    return;
  }
  // A lock file may keep several versions of a package: one of them may go
  // or come while the others stay, which a dash says.
  const versions = (vs) => (vs?.length ? vs.join(', ')
    : el('span', { class: 'dep-none', title: 'Its other versions stay in the lock file' }, '—'));
  const rows = changes.map((c) => el('tr', { class: `dep-${c.change}` },
    el('td', { class: 'dep-name' }, c.name),
    el('td', { class: 'dep-old' }, c.change === 'added' ? el('span', { class: 'tag' }, 'added') : versions(c.old)),
    el('td', { class: 'dep-arrow', 'aria-hidden': 'true' }, '→'),
    el('td', { class: 'dep-new' }, c.change === 'removed' ? el('span', { class: 'tag' }, 'removed') : versions(c.new),
      c.major && el('span', { class: 'tag major', title: 'The major version changes: it may break compatibility' }, 'major'))));
  box.replaceChildren(el('div', { class: 'dep-count' }, depsCount(changes)),
    ...(rows.length ? [el('div', { class: 'dep-scroll' }, el('table', { class: 'deps' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Package'), el('th', {}, 'From'), el('th', { 'aria-hidden': 'true' }), el('th', {}, 'To'))),
      el('tbody', {}, rows)))] : []));
}

// lineSource is how the lines of a file are fetched for its expanders: from
// the new side, since the lines a gap leaves out are the same on both sides.
// While Hide comments leaves changes out, a gap may hide lines one side has
// not: the server then numbers them on the old side too.
function lineSource(page, d) {
  return (f, start, count) => api(`${prPath(page.pr)}/lines?${new URLSearchParams({ rev: d.to, path: f.new, start, count, ...(f.commentLines > 0 && { old: f.oldBlob, new: f.blob }) })}`);
}

// ---------- files as they look ----------

// previewSource reads the sides of the files of diff d that show as they
// look: an image's bytes, and a Markdown file as GitHub renders it, with
// the links and sources in it made to point where GitHub points them, from
// the file's place at the right side's commit. The server takes them only
// from a diff of the pull request, so the diff of a stack has none.
function previewSource(page, d) {
  if (d.members) return null;
  const path = prPath(page.pr);
  const repo = page.pr.url.replace(/\/pull\/\d+\/?$/, '');
  return {
    blob: async (f, side) => {
      const res = await fetch(`/api${path}/blob?${previewQuery(d, f, side)}`);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `${res.status} ${res.statusText}`);
      return res.blob();
    },
    markdown: (f, side) => api(`${path}/markdown?${previewQuery(d, f, side)}`).then((r) => r.html),
    resolve: (f) => (url, kind) => inRepo(url, kind, repo, d.to, f.new),
  };
}

// IMAGE_MODES are the ways an image's two sides show, as GitHub has them.
const IMAGE_MODES = [['side', 'Side by side'], ['swipe', 'Swipe'], ['onion', 'Onion skin']];
let imageMode = 'side'; // the one picked last, which the next image takes

// imageView shows an image of a diff: its old and new sides next to each
// other, each with its size, or one over the other, by Swipe and Onion skin.
// An added or deleted one shows its one side. The bytes show only in an
// <img>, where an SVG runs no script, and through a blob: URL, which the
// image keeps once it is drawn.
function imageView(preview, f) {
  const sides = [f.status !== 'A' && 'old', f.status !== 'D' && 'new'].filter(Boolean);
  const shots = sides.map((side) => {
    const img = el('img', { alt: `${side === 'old' ? f.old : f.new}, ${side === 'old' ? 'before' : 'after'}` });
    const size = el('span', { class: 'image-size' }, 'Loading…');
    const ready = preview.blob(f, side).then((blob) => new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      img.onload = () => {
        URL.revokeObjectURL(url);
        size.textContent = `${num(img.naturalWidth)} × ${num(img.naturalHeight)} px · ${bytes(blob.size)}`;
        resolve();
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('the browser cannot draw it'));
      };
      img.src = url;
    })).catch((err) => {
      size.textContent = `Could not show it: ${err.message}`;
      size.classList.add('error');
      throw err;
    });
    return { side, img, size, ready };
  });
  const view = el('div', { class: 'image-diff' });
  const stage = el('div', { class: 'image-stage' });
  const label = (s) => ({ old: f.status === 'D' ? 'Deleted' : 'Before', new: f.status === 'A' ? 'Added' : 'After' })[s.side];
  const draw = () => {
    const [was, is] = shots;
    for (const s of shots) s.img.removeAttribute('style');
    if (imageMode === 'side' || shots.length < 2 || !was.img.naturalWidth || !is.img.naturalWidth) {
      stage.replaceChildren(el('div', { class: 'image-2up' }, shots.map((s) => el('figure', { class: `image-side ${s.side}` },
        el('div', { class: 'image-frame' }, s.img), el('figcaption', {}, el('b', {}, label(s)), ' ', s.size)))));
      return;
    }
    // One over the other, in a frame as big as the bigger of them, scaled
    // down together to the room there is.
    const w = Math.max(was.img.naturalWidth, is.img.naturalWidth);
    const h = Math.max(was.img.naturalHeight, is.img.naturalHeight);
    for (const s of shots) s.img.style.width = `${(100 * s.img.naturalWidth) / w}%`;
    const bar = el('div', { class: 'swipe-bar' });
    const frame = el('div', { class: `image-frame image-stack ${imageMode}`, style: `width: min(100%, ${w}px); aspect-ratio: ${w} / ${h}` },
      was.img, is.img, imageMode === 'swipe' && bar);
    const set = (v) => {
      if (imageMode === 'swipe') {
        is.img.style.clipPath = `inset(0 0 0 ${v}%)`;
        bar.style.left = `${v}%`;
      } else is.img.style.opacity = String(v / 100);
    };
    const range = el('input', {
      type: 'range', min: '0', max: '100', value: '50', 'aria-label': imageMode === 'swipe' ? 'Where the after side starts' : 'How much the after side shows',
      oninput: (e) => set(Number(e.target.value)),
    });
    set(50);
    stage.replaceChildren(el('div', { class: 'image-over' }, frame,
      el('div', { class: 'image-range' }, el('span', {}, label(was), ' ', was.size), range, el('span', {}, label(is), ' ', is.size))));
  };
  draw();
  view.append(stage);
  if (shots.length === 2) {
    Promise.all(shots.map((s) => s.ready)).then(() => {
      const modes = el('div', { class: 'image-modes', role: 'group', 'aria-label': 'How the two sides show' },
        IMAGE_MODES.map(([mode, name]) => el('button', {
          class: 'btn small ctl', type: 'button', 'aria-pressed': String(mode === imageMode),
          onclick: () => {
            imageMode = mode;
            for (const [i, b] of [...modes.children].entries()) b.setAttribute('aria-pressed', String(IMAGE_MODES[i][0] === mode));
            draw();
          },
        }, name)));
      view.prepend(modes);
      draw();
    }, () => {});
  }
  return view;
}

// markdownView shows a Markdown file of a diff rendered by GitHub, its new
// side, sanitized as comments are (safeHTML), with the blocks that are new
// or changed against the old side marked. Blocks pair by their HTML before
// the links in them are made absolute, as the two sides' commits differ; a
// list that changed marks only its items the old side has not got, when
// it has any.
async function markdownView(preview, f) {
  let html;
  let old = null;
  try {
    [html, old] = await Promise.all([preview.markdown(f, 'new'), f.status === 'A' ? null : preview.markdown(f, 'old').catch(() => null)]);
  } catch (err) {
    return el('div', { class: 'file-note error' }, `Could not render this file: ${err.message}`);
  }
  const doc = el('div', { class: 'md md-file' }, safeHTML(html, preview.resolve(f)));
  let marked = 0;
  if (old != null) {
    const plain = (h) => [...safeHTML(h).children];
    const [was, is] = [plain(old), plain(html)];
    const changed = changedBlocks(was.map((n) => n.outerHTML), is.map((n) => n.outerHTML));
    const isList = (n) => n.matches('ul, ol');
    const items = new Set(was.filter(isList).flatMap((n) => [...n.children].map((li) => li.outerHTML)));
    [...doc.children].forEach((n, i) => {
      if (!changed[i]) return;
      const fresh = isList(n) ? [...n.children].filter((_, j) => !items.has(is[i].children[j]?.outerHTML)) : [];
      for (const m of fresh.length ? fresh : [n]) m.classList.add('md-changed');
      marked += fresh.length || 1;
    });
  }
  const note = old == null ? (f.status === 'A' ? 'Rendered by GitHub. The file is new.' : 'Rendered by GitHub.')
    : marked ? `Rendered by GitHub. ${plural(marked, 'block')} new or changed ${marked === 1 ? 'is' : 'are'} marked.`
      : 'Rendered by GitHub. No block is new or changed.';
  return el('div', { class: 'md-preview' }, el('div', { class: 'file-note' }, note), doc);
}

// gapsOf finds the lines a patch leaves out: between its hunks, before the
// first and after the last. A gap is keyed by the index of the hunk header
// below it, and the end of the file by 'tail'. lo and hi are the new-side
// numbers of the lines the gap still hides, first and last those it hid at
// first, and delta is the old number less the new one. The end of the file
// is a gap only when the patch keeps all its context after the last change,
// since a patch cut short by the end of the file keeps less.
function gapsOf(lines) {
  const gaps = new Map();
  let [nextOld, nextNew, seen] = [1, 1, false];
  lines.forEach((l, i) => {
    const m = HUNK_RANGE.exec(l);
    if (!m) return;
    const [oldCount, newCount] = [m[2] === undefined ? 1 : Number(m[2]), m[4] === undefined ? 1 : Number(m[4])];
    // A side with no lines in the hunk names the line before it.
    const oldFirst = oldCount ? Number(m[1]) : Number(m[1]) + 1;
    const newFirst = newCount ? Number(m[3]) : Number(m[3]) + 1;
    if (newFirst > nextNew) {
      const hi = newFirst - 1;
      gaps.set(String(i), { lo: nextNew, hi, first: nextNew, last: hi, delta: nextOld - nextNew, above: seen, below: true });
    }
    [nextOld, nextNew, seen] = [oldFirst + oldCount, newFirst + newCount, true];
  });
  let trailing = 0;
  for (let i = lines.length - 1; i >= 0 && (lines[i][0] === ' ' || lines[i][0] === '\\'); i--) {
    if (lines[i][0] === ' ') trailing++;
  }
  if (seen && trailing >= DIFF_CONTEXT) {
    gaps.set('tail', { lo: nextNew, hi: Infinity, first: nextNew, last: Infinity, delta: nextOld - nextNew, above: true, below: false });
  }
  return gaps;
}

// gapHTML draws a gap: the lines shown above its expander, the expander while
// it still hides lines, and the lines shown below it. The expander of the
// gap above a hunk is its header too, hunk the header's line, while it
// touches the hunk; once lines are shown up from the hunk, or the gap is all
// shown, the header is a row of its own, under them, since its ranges name
// the hunk's lines, not those. The gap at the top of the file has no hunk
// above it, but Show all fills it from its top all the same; the end of the
// file has no end below it to fill up from.
function gapHTML(model, key, gap, hunk, pin) {
  const rest = gap.hi - gap.lo + 1;
  const above = gap.lo > gap.first ? revealedRows(model, gap.first, gap.lo - 1, gap.delta, pin) : '';
  const below = gap.below && gap.hi < gap.last ? revealedRows(model, gap.hi + 1, gap.last, gap.delta, pin) : '';
  const header = hunk ? hunkRow(model, hunk) : '';
  if (rest <= 0) return above + below + header;
  if (below) return above + expanderRow(model, key, gap, rest) + below + header;
  return above + expanderRow(model, key, gap, rest, hunk);
}

// hunkHTML is the text of a hunk header: its ranges faint, since the numbers
// in the gutter say the same, and the function git names after them as it is.
function hunkHTML(line) {
  const m = HUNK_TEXT.exec(line);
  return m ? `<span class="hunk-range">${esc(m[1])}</span>${esc(m[2])}` : esc(line);
}

// hunkParts are the ranges of a hunk header and the function after them.
function hunkParts(line) {
  const m = HUNK_TEXT.exec(line);
  return m ? [m[1], m[2]] : [line, ''];
}

// fnText is a line that starts a function as a hunk header would name it,
// after ranges when it has some to follow; cut, for a line can be a file.
const fnText = (range, s) => (range ? ' ' : '') + s.slice(0, PIN_LINE).trimEnd();

// pinRow is the line that stays under the file's header while the code
// under it is read, to say which function that is: the copy of a hunk's
// header, with the function git names in it, then of each line of the hunk
// that starts a function, by git's own rule (FUNC_LINE), under the same
// ranges. It is a row of no height after the row it copies, or first in a
// chunk that starts under one, pinAbove. The style draws its one line from
// its attributes, up over the row before it, behind that row while it is
// there, and sticks it. Drawn, not text, it is in no copy, no search of
// the browser's, and no screen reader's reading.
function pinRow(model, range, fn) {
  return `<tr class="hunk-pin" aria-hidden="true"><td class="ln" colspan="${model.split ? 1 : 2}"></td><td class="code" colspan="${model.split ? 3 : 1}">`
    + `<div class="pin" data-range="${esc(range)}" data-fn="${esc(fn)}"></div></td></tr>`;
}

// pinAbove is what the lines before a chunk pinned last, for its own lines
// to keep it over them: the last line of its hunk before it that starts a
// function, else the hunk's header; nothing for a chunk that starts with a
// header, or under none in a file drawn without them.
function pinAbove(model, chunk) {
  const first = chunk.slice ? Math.min(chunk.slice.dels[0] ?? Infinity, chunk.slice.adds[0] ?? Infinity) : chunk.from;
  if (model.lines[first]?.[0] === '@') return null;
  let line = '';
  let i = first - 1;
  for (; i >= 0 && model.lines[i][0] !== '@'; i--) {
    if (!line && model.lines[i][0] !== '\\' && FUNC_LINE.test(model.lines[i][1] || '')) line = model.lines[i].slice(1);
  }
  if (i < 0) return null;
  const [head, fn] = hunkParts(model.lines[i]);
  const range = model.whole ? '' : head;
  return line || range ? { range, fn: line ? fnText(range, line) : fn } : null;
}

// hunkRow is the header of a hunk with no lines hidden above it.
function hunkRow(model, line) {
  return `<tr class="hunk"><td class="ln" colspan="${model.split ? 1 : 2}"></td><td class="code" colspan="${model.split ? 3 : 1}">${hunkHTML(line)}</td></tr>`;
}

// revealedRows draws the shown lines of a gap, numbered from..to on the new side, as context rows.
function revealedRows(model, from, to, delta, pin) {
  const ctx = [];
  let state = null;
  for (let n = from; n <= to; n++) {
    const shown = model.texts.get(n);
    if (!shown) continue;
    const { s, i, o = n + delta } = shown;
    let tokens;
    if (model.lang) {
      const [t, next] = syntax.lex(model.lang, s.length > LEX_LINE ? s.slice(0, LEX_LINE) : s, state);
      tokens = t;
      state = s.length > LEX_LINE ? null : next;
    }
    ctx.push({ o, n, s, i, tk: tokens, tko: tokens });
  }
  return model.split ? splitRows({ ctx }, notesUnder(model), pin) : unifiedRows({ ctx }, notesUnder(model), pin);
}

// expanderRow is the row that shows more of a gap, as GitHub's: in the
// gutter, arrows that show a step of it from the hunk above or below it, or
// the rest at once, each named in its title; then the header of the hunk
// under it, "Rest of the file" at its end, or nothing when shown lines part
// it from its hunk, and how many lines it hides, when that is known. One
// row, so that a gap costs one band, not two. The count comes first in the
// page, for the style to float it right of the text's first line, so that a
// long header wraps under it at the cell's whole width; screen readers skip
// it and read it, hidden, after the text, so that they name the hunk first.
function expanderRow(model, key, gap, rest, hunk) {
  const lines = (n) => `${num(n)} more ${n === 1 ? 'line' : 'lines'}`;
  const button = (act, glyph, label) => `<button type="button" class="expand-btn" data-act="${act}" title="${label}" aria-label="${label}">${glyph}</button>`;
  const step = Math.min(EXPAND_STEP, rest);
  let buttons;
  if (gap.above && gap.below && rest <= EXPAND_STEP) {
    buttons = button('all', '↕', `Show ${lines(rest)}`);
  } else {
    buttons = (gap.above ? button('down', '↓', `Show ${lines(step)}, down from the hunk above`) : '')
      + (gap.below ? button('up', '↑', `Show ${lines(step)}, up from the hunk below`) : '')
      + (rest > EXPAND_STEP ? button('all', '↕', rest === Infinity ? 'Show the rest of the file' : `Show all ${num(rest)} lines`) : '');
  }
  const text = hunk ? hunkHTML(hunk) : key === 'tail' ? 'Rest of the file' : '';
  const count = rest === Infinity ? '' : `${num(rest)} hidden ${rest === 1 ? 'line' : 'lines'}`;
  const shown = count && `<span class="gap-n" aria-hidden="true">${count}</span>`;
  const read = count && `<span class="gap-sr">${text ? `, ${count}` : count}</span>`;
  return `<tr class="${hunk ? 'hunk expander' : 'expander'}" data-gap="${key}"><td class="ln expand-gutter" colspan="${model.split ? 1 : 2}">${buttons}</td>`
    + `<td class="code" colspan="${model.split ? 3 : 1}"><div class="gap-text">${shown}${text}${read}</div></td></tr>`;
}

// lineHTML escapes a line, coloured by its syntax tokens and with the changed
// words of marks, cutting it when it is too long to draw.
function lineHTML(s, i, tokens = [], marks = []) {
  if (s.length <= MAX_LINE) return syntax.paint(s, tokens, marks);
  return `${syntax.paint(s.slice(0, MAX_LINE), tokens, marks)}<button type="button" class="trunc" data-i="${i}" title="Show the whole line">… ${num(s.length - MAX_LINE)} more characters</button>`;
}

const nonl = (l) => (l.nonl ? '<span class="nonl" title="No newline at end of file">⊘</span>' : '');

// codeCell is the code of a removed or added line. A moved line is dimmed, and
// the first line of a move links to its other end; the style draws the link's
// text, so that a copy of the code leaves it out. A line all comment is
// dimmed too while Hide comments is on.
function codeCell(l, html) {
  const start = l.mv?.label;
  const at = start ? ` data-mv="${l.t}${l.t === '-' ? l.o : l.n}"` : '';
  const link = start ? `<a class="mv-link" href="#" data-label="${esc(start)}" aria-label="${esc(start)}" title="Go to the other end of the move"></a>` : '';
  const dim = l.mv ? ' moved' : l.cm ? ' comment-only' : '';
  return `<td class="code ${l.t === '-' ? 'del' : 'add'}${dim}" data-s="${l.t}"${at}>${link}${html}${nonl(l)}</td>`;
}

// unifiedRows and splitRows draw a block of lines, and note the rows under
// a line, keyed by its side and number (R12, L12), when the file has any.
// A line's number says which line a comment on it is about: a removed line
// is one of the left side (data-o), an added or unchanged one of the right
// (data-n), from either of its numbers. A line that starts a function is
// pinned: pin gives the copy that goes under its row (pinRow), which the row
// is marked to hide while it is there.
function unifiedRows(b, note, pin) {
  if (b.ctx) {
    return b.ctx.map((l) => lineRow(`<td class="ln" data-n="${l.n}">${l.o || ''}</td><td class="ln" data-n="${l.n}">${l.n}</td><td class="code">${lineHTML(l.s, l.i, l.tk)}${nonl(l)}</td>`, pin?.(l.s))
      + (note ? note(`L${l.o}`) + note(`R${l.n}`) : '')).join('');
  }
  const [dels, adds] = highlight(b);
  return b.dels.map((l, i) => `${lineRow(`<td class="ln del" data-o="${l.o}">${l.o}</td><td class="ln del"></td>${codeCell(l, dels[i])}`, pin?.(l.s))}${note ? note(`L${l.o}`) : ''}`).join('')
    + b.adds.map((l, i) => `${lineRow(`<td class="ln add"></td><td class="ln add" data-n="${l.n}">${l.n}</td>${codeCell(l, adds[i])}`, pin?.(l.s))}${note ? note(`R${l.n}`) : ''}`).join('');
}

// Split, a row pins the function its new side starts, else its old side's.
function splitRows(b, note, pin) {
  if (b.ctx) {
    return b.ctx.map((l) => lineRow(`<td class="ln" data-n="${l.n}">${l.o || ''}</td><td class="code">${lineHTML(l.s, l.i, l.tko)}${nonl(l)}</td>`
      + `<td class="ln" data-n="${l.n}">${l.n}</td><td class="code">${lineHTML(l.s, l.i, l.tk)}${nonl(l)}</td>`, pin?.(l.s)) + (note ? note(`L${l.o}`) + note(`R${l.n}`) : '')).join('');
  }
  const EMPTY = '<td class="ln empty"></td><td class="code empty"></td>';
  const [dels, adds] = highlight(b);
  let html = '';
  for (let i = 0; i < Math.max(b.dels.length, b.adds.length); i++) {
    const d = b.dels[i];
    const a = b.adds[i];
    html += lineRow((d ? `<td class="ln del" data-o="${d.o}">${d.o}</td>${codeCell(d, dels[i])}` : EMPTY)
      + (a ? `<td class="ln add" data-n="${a.n}">${a.n}</td>${codeCell(a, adds[i])}` : EMPTY), (a && pin?.(a.s)) || (d && pin?.(d.s)))
      + (note ? (d ? note(`L${d.o}`) : '') + (a ? note(`R${a.n}`) : '') : '');
  }
  return html;
}

// lineRow is the row of a line, of these cells, and its pin under it, if any.
const lineRow = (cells, pinned) => (pinned ? `<tr class="fn">${cells}</tr>${pinned}` : `<tr>${cells}</tr>`);

// notesUnder draws what goes under a line of the file of model, its review
// threads and your drafts, the rows under it; null when nothing is on its
// lines here. In split view a note sits under its side.
function notesUnder(model) {
  return model.notes && ((key) => {
    const notes = model.notes.get(key);
    if (!notes) return '';
    const cell = `<td colspan="${model.split ? 2 : 3}" class="note-cell">${notes.map((n) => noteHTML(model.page, n)).join('')}</td>`;
    const empty = '<td colspan="2" class="note-cell empty"></td>';
    return `<tr class="note-row">${!model.split ? cell : key[0] === 'L' ? cell + empty : empty + cell}</tr>`;
  });
}

// blocks groups hunk lines into context runs and change runs (deletions, then additions).
function blocks(lines) {
  const out = [];
  let cur = null;
  for (const l of lines) {
    if (l.t === ' ') {
      if (!cur?.ctx) out.push((cur = { ctx: [] }));
      cur.ctx.push(l);
      continue;
    }
    if (!cur || cur.ctx || (l.t === '-' && cur.adds.length)) out.push((cur = { dels: [], adds: [] }));
    (l.t === '-' ? cur.dels : cur.adds).push(l);
  }
  return out;
}

// highlight draws the deleted and added lines of a block, marking the words
// that changed between paired ones. A moved line pairs with its other end,
// elsewhere: the lines that did not move pair in order.
function highlight(b) {
  const delMarks = [];
  const addMarks = [];
  const stay = (ls) => ls.flatMap((l, i) => (l.mv ? [] : [i]));
  const [d, a] = [stay(b.dels), stay(b.adds)];
  for (let k = 0; k < Math.min(d.length, a.length); k++) {
    const w = wordDiff(b.dels[d[k]].s, b.adds[a[k]].s);
    if (w) [delMarks[d[k]], addMarks[a[k]]] = w;
  }
  return [b.dels.map((l, i) => lineHTML(l.s, l.i, l.tk, delMarks[i])), b.adds.map((l, i) => lineHTML(l.s, l.i, l.tk, addMarks[i]))];
}

const TOKEN = /\w+|\s+|[^\w\s]/g;

// wordDiff finds the words that changed between two lines: the runs of
// characters of each, as [start, end], that the other lacks. A run keeps
// no spaces at its ends, and one of spaces alone goes: a block realigned,
// as gofmt does, would light only its gaps.
function wordDiff(a, b) {
  if (a.length > MAX_LINE || b.length > MAX_LINE) return null;
  const ta = a.match(TOKEN) || [];
  const tb = b.match(TOKEN) || [];
  const n = ta.length;
  const m = tb.length;
  if (!n || !m || n * m > 40000) return null;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = ta[i] === tb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  if (dp[0][0] * 3 < Math.max(n, m)) return null; // lines too different for word highlights to help
  const ma = [];
  const mb = [];
  // mark adds a changed word at p to the run it follows, or starts a run.
  const mark = (marks, p, word) => {
    const last = marks[marks.length - 1];
    if (last?.[1] === p) last[1] += word.length;
    else marks.push([p, p + word.length]);
  };
  let i = 0;
  let j = 0;
  let pa = 0;
  let pb = 0;
  while (i < n && j < m) {
    if (ta[i] === tb[j]) {
      pa += ta[i++].length;
      pb += tb[j++].length;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      mark(ma, pa, ta[i]);
      pa += ta[i++].length;
    } else {
      mark(mb, pb, tb[j]);
      pb += tb[j++].length;
    }
  }
  for (; i < n; pa += ta[i++].length) mark(ma, pa, ta[i]);
  for (; j < m; pb += tb[j++].length) mark(mb, pb, tb[j]);
  const trim = (s, marks) => marks.flatMap(([from, to]) => {
    while (from < to && /\s/.test(s[from])) from++;
    while (to > from && /\s/.test(s[to - 1])) to--;
    return from < to ? [[from, to]] : [];
  });
  return [trim(a, ma), trim(b, mb)];
}

// ---------- range-diff ----------

const RD_HEAD = /^\s*(-|\d+):\s+(-+|[0-9a-f]+)\s+([=!<>])\s+(-|\d+):\s+(-+|[0-9a-f]+)\s+(.*)$/;
// A commit only the right side has is new, as the tab and the revisions
// call it, and in no colour: green is a diff's added lines.
const RD_STATUS = { '=': 'unchanged', '!': 'changed', '>': 'new', '<': 'dropped' };
// RD_HOW says how to read a range-diff, on its count line.
const RD_HOW = 'The commits of the two revisions paired (git range-diff). For a changed commit the first column says how its patch changed, the second is the patch itself.';

function rangeDiffView(pr, text, from, to) {
  const counts = rangeDiffCounts(text);
  return el('div', {}, counts && el('p', { class: 'note', title: RD_HOW }, counts), rangeDiffEntries(pr, text, from, to));
}

// rangeDiffCounts is the line over a range-diff, what it holds rather than
// how to read it: "13 unchanged · 6 new", the statuses with no commit left
// out, each dot kept after its word.
function rangeDiffCounts(text) {
  const n = {};
  for (const line of text.split('\n')) {
    const m = RD_HEAD.exec(line);
    if (m) n[RD_STATUS[m[3]]] = (n[RD_STATUS[m[3]]] || 0) + 1;
  }
  return Object.values(RD_STATUS).filter((s) => n[s]).map((s) => `${num(n[s])} ${s}`).join('\u00a0· ');
}

// rangeDiffEntries shows the commits a range-diff paired, each linked to its
// diff in its revision of pr; from is null when every commit is new.
function rangeDiffEntries(pr, text, from, to) {
  // side links "3: abc1234" to that commit's diff within its revision: the
  // label has the usual seven characters of the sha, the lookup the longer
  // ones range-diff prints. A side the pair lacks is null.
  const side = (rev, n, sha) => {
    if (n === '-') return null;
    const c = (rev?.commits || []).find((x) => x.sha.startsWith(sha));
    const label = el('code', {}, el('span', { class: 'rd-n' }, `${n}:`), ` ${sha.slice(0, 7)}`);
    return c ? el('a', { href: prHash(pr, { commit: c.sha, rev: rev.n }), title: `Commit diff in r${rev.n}` }, label) : label;
  };
  const entries = [];
  for (const line of text.split('\n')) {
    const m = RD_HEAD.exec(line);
    if (m) {
      // The same commit on both sides is written once, on the new one.
      entries.push({
        left: m[2] === m[5] ? null : side(from, m[1], m[2]),
        status: RD_STATUS[m[3]],
        right: side(to, m[4], m[5]),
        subject: m[6],
        body: [],
      });
    } else if (entries.length && line.startsWith('    ')) {
      entries[entries.length - 1].body.push(line.slice(4));
    }
  }
  if (!entries.length) return el('div', { class: 'empty' }, 'No commits to compare.');
  return entries.map(rangeDiffEntry);
}

// rangeDiffEntry is a commit of a range-diff: its status, its two sides in
// slots of a fixed width, so the subjects start in line whether a side is
// missing or not (on a phone the subject goes on a line of its own), and for a changed one the diff of its patch. That one
// folds as a file does, on its header, its button or za; its header stays
// under the bars while its patch scrolls by. Every header has the button's
// slot, so the statuses start in line too. An entry with no patch, new,
// dropped or unchanged, is a line rather than a card (rd-line): a frame
// groups a header with its patch, and around one line it only repeats.
function rangeDiffEntry(e) {
  const slot = (x) => x || el('span');
  // An unchanged commit with two sides is the same patch as a new commit,
  // rebased or committed again: its arrow is the ↻ of a force push, so it
  // does not read as the same commit without comparing the hashes.
  const arrow = e.left && e.right && (e.status === 'unchanged'
    ? el('span', { class: 'rd-arrow', title: 'The same patch in a new commit: rebased' }, '↻')
    : el('span', { class: 'rd-arrow' }, '→'));
  const fold = e.body.length > 0 && el('button', { class: 'fold', type: 'button', title: 'Open or close the patch (za)', 'aria-label': 'Open or close the patch', 'aria-expanded': 'true' },
    el('span', { class: 'chevron' }));
  const entry = el('div', { class: `rd-entry rd-${e.status}-entry${fold ? '' : ' rd-line'}`, tabindex: '-1' },
    el('div', {
      class: 'rd-head',
      onclick: (ev) => {
        if (fold && !ev.target.closest('a')) entry.setOpen(!entry.isOpen());
      },
    }, fold || el('span', { class: 'fold', 'aria-hidden': 'true' }),
    el('span', { class: `tag rd-${e.status}` }, e.status),
    el('span', { class: 'rd-sides' }, slot(e.left), slot(arrow), slot(e.right)),
    el('span', { class: 'rd-subject' }, e.subject)),
    fold && el('pre', { class: 'rd-body diff-scope', html: e.body.map(rdLine).join('') }));
  if (fold) {
    entry.isOpen = () => !entry.classList.contains('collapsed');
    entry.setOpen = (open) => {
      entry.classList.toggle('collapsed', !open);
      fold.setAttribute('aria-expanded', String(open));
    };
  }
  return entry;
}

// RD_FILE is a file's header in a commit's patch, as range-diff writes it:
// "## path ##" after the outer mark and a space.
const RD_FILE = /^. ## .+ ##$/;

// rdLine draws a line of a range-diff's body, which is a diff of two
// patches: its first mark says how the line changed between them, and
// takes the background; the mark after it, the patch's own, takes the text
// colour. A hunk of the outer diff is a band, where ]c stops; a file of the
// patch is a band too, and a hunk of the patch is muted.
function rdLine(line) {
  const outer = { '+': 'add', '-': 'del' }[line[0]];
  const inner = line.startsWith('@@') ? 'hunk' : RD_FILE.test(line) ? 'rd-file' : line.startsWith('@@', 1) ? 'ihunk'
    : { '+': 'i-add', '-': 'i-del' }[line[1]];
  const cls = [outer, inner].filter(Boolean).join(' ');
  return `<span${cls ? ` class="${cls}"` : ''}>${esc(line) || ' '}</span>`;
}



export {
  AUTO_OPEN_FILE,
  AUTO_OPEN_TOTAL,
  BASE_TOUCHED,
  BODY_CACHE,
  CHUNK,
  DIFF_CONTEXT,
  EXPAND_MAX,
  EXPAND_STEP,
  HUNK,
  HUNK_RANGE,
  ICON,
  LEX_LINE,
  LIST_SLICE,
  MAX_BLOCK,
  MAX_LINE,
  RD_FILE,
  RD_HEAD,
  RD_HOW,
  RD_STATUS,
  SQUARE,
  STATUS,
  STATUS_ICON,
  TOKEN,
  TRIAGE,
  blocks,
  bodyLoader,
  byFolder,
  byteOrder,
  chunkOf,
  pathFilter,
  fileFilterItems,
  fileFilterKey,
  fileFiltersCame,
  fileFiltersOf,
  filterCommand,
  loadFileFilters,
  searchText,
  showHit,
  chunkRows,
  chunkTable,
  codeCell,
  diffMap,
  diffView,
  dirOf,
  expanderRow,
  fileKey,
  fileModel,
  fileSection,
  filterTree,
  foldedAway,
  mineOn,
  setMine,
  folderItem,
  folderRows,
  gapHTML,
  gapsOf,
  glyph,
  highlight,
  hunkHTML,
  hunkRow,
  lazyBox,
  lineHTML,
  lineSource,
  movedCount,
  movedLines,
  nearObserver,
  nonl,
  notesUnder,
  pathLabel,
  rangeDiffCounts,
  rangeDiffEntries,
  rangeDiffEntry,
  rangeDiffView,
  rdLine,
  readSizes,
  renderBody,
  revealedRows,
  sizes,
  splitRows,
  unifiedRows,
  wordDiff,
};
