import { useEffect, useRef } from 'react';

// The vim keys (features/keys) read the keys typed and run the actions the
// page shown registers here with useKeyActions. An action a page does not
// register falls back to the keys module's default, which goes by these DOM
// conventions:
//
//   [data-pane="side"], [data-pane="main"]
//       the two panes of a page (h and l go between them); the main pane is
//       the current one unless the focus is in the side pane.
//   [data-nav-item]
//       an item j/k/gg/G move the focus between, in document order, within
//       the current pane: a row of the list, a link of the left column, a
//       file of the tree. It must be focusable (a link, a button, or
//       tabIndex=-1). Enter opens it, as a click does.
//   [data-fold-item][aria-expanded]
//       something za/zo/zc open and close: the item with the focus, or the
//       nearest one around it. A click on its [data-fold-toggle] toggles it.
//
// The diff, whose files are built only near the screen, goes by scroll
// position rather than focus: the pull request page registers step, goTo,
// fold, foldAll and the rest itself.

export interface KeyActions {
  // j/k (n is ±count), gg/G (n is the 1-based item, Infinity for the last;
  // top asks for the top of the page).
  step(n: number): void;
  goTo(n: number, top: boolean): void;
  // C-d / C-u.
  half(dir: 1 | -1): void;
  // h / l.
  toSide(): void;
  toMain(): void;
  // za / zo / zc, zR / zM.
  fold(how: 'a' | 'o' | 'c'): void;
  foldAll(open: boolean): void;
  // gt / gT: nth tab when nth > 0, else dir tabs on.
  tab(nth: number, dir: number): void;
  // /: focus the page's search (filter the list, find a file of the diff).
  search(): void;
  // n / N: the next match of the search.
  again(n: number): void;
  // Ctrl-F: search the text of the diff shown; false when the page shows
  // none, to leave the key to the browser's find.
  findText(): boolean;
  // ]] / [[ on the list.
  pageTo(rel: 'next' | 'prev'): void;
  // ]c / [c, v, ]r J / [r K, gs, -, c on a pull request.
  hunk(n: number): void;
  viewed(): void;
  // ]u / [u: n files on not ticked Viewed, round past either end; in the
  // Files tab, the cursor to the row of one.
  unviewed(n: number): void;
  // gm: Mine, only the files you own as code owner, or all again.
  mine(): void;
  // :filter name, name: those saved file filters turned on, chained with
  // the others on and the file tree's filter box; with no name, every one
  // turned off.
  filter(name: string): void;
  // gx: the current file on GitHub, at the line in view.
  gitHub(): void;
  // V: in a commit stepped through as one of a range's, mark it viewed and
  // go on to the next one not viewed, or clear its mark.
  commitViewed(): void;
  push(n: number): void;
  stackView(): void;
  // gc on a pull request: Conversations, the review threads in place of
  // the code, or the code again.
  talk(): void;
  // go on a pull request: open the file in view in the editor, at the
  // line at the top of the screen.
  openInEditor(): void;
  up(): void;
  compare(): void;
  // Enter on the focused item, when the page wants more than a click.
  enter(item: HTMLElement): boolean | void;
  // :w [name] (bang for :w!), :wq / :x, :q, :e [target] (:e alone syncs,
  // :e! rebuilds), :12 (the item), :set options.
  write(arg: string, bang: boolean): void | Promise<void>;
  quit(): void;
  edit(arg: string, bang: boolean): void | Promise<void>;
  item(n: number): void;
  // x on the list: select the row with the focus, or clear it.
  select(): void;
  // Esc outside a text box and an overlay, after the keys' own: true when
  // the page used it, as the list clearing its selection.
  escape(): boolean;
  set(option: string, value: string | boolean): boolean;
  // hintMode picks the keys the idle command line shows: 'pr', 'commits'
  // (the Commits tab), 'commit' (one commit), 'bycommit' (a commit stepped
  // through as one of a range's), 'stack', 'compose' (a comment
  // box has the focus), 'why' (the box says why a line takes no comment).
  hintMode(): string;
}

export type PartialActions = Partial<KeyActions>;

const stack: { current: PartialActions }[] = [];

// actions are those of the page on top: the last mounted that registered.
export const pageActions = (): PartialActions => stack.at(-1)?.current || {};

// useKeyActions registers the page's actions while it is mounted. They are
// read when a key is typed, so they always see the page's latest state.
export function useKeyActions(actions: PartialActions) {
  const ref = useRef(actions);
  ref.current = actions;
  useEffect(() => {
    const entry = { current: ref.current };
    const live = { get current() { return ref.current; } };
    stack.push(live as typeof entry);
    return () => {
      const i = stack.indexOf(live as typeof entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, []);
}

// say shows a message in the command line, as vim does; the keys module
// draws it. error colours it.
type Say = (text: string, error?: boolean) => void;
let sayImpl: Say = () => {};
export const say: Say = (text, error) => sayImpl(text, error);
export const setSay = (f: Say) => {
  sayImpl = f;
};

// ask opens the command line with a mark (':' or '/') as vim does: input
// runs as it is typed, done on Enter (back on Shift-Enter), cancel on
// Escape. When keep says so for the text, Enter leaves the line open, for
// the next Enter, and what say says shows beside the text. The keys module
// draws it; a page's search can use it to find as you type.
export interface Ask {
  input?: (text: string) => void;
  done: (text: string, back?: boolean) => void;
  keep?: (text: string) => boolean;
  cancel?: () => void;
  placeholder?: string;
}
type AskFn = (mark: string, how: Ask) => void;
let askImpl: AskFn = () => {};
export const ask: AskFn = (mark, how) => askImpl(mark, how);
export const setAsk = (f: AskFn) => {
  askImpl = f;
};
// markError colours the line asking red, as a search that finds nothing.
let markErrorImpl: (on: boolean) => void = () => {};
export const markError = (on: boolean) => markErrorImpl(on);
export const setMarkError = (f: (on: boolean) => void) => {
  markErrorImpl = f;
};
