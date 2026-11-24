import { useEffect } from 'react';
import { prefs, usePref } from './prefs';

// THEMES are the looks of the page and DIFF_THEMES those of the diff, where
// "auto" takes the page's. styles/diff.css has the diff's colours. On a dark
// one the external engines colour for a dark background.
export const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const;
export const DIFF_THEMES = [['auto', 'Auto'], ['light', 'GitHub light'], ['dark', 'GitHub dark'], ['dark-dimmed', 'GitHub dark dimmed'],
  ['light-hc', 'Light high contrast'], ['dark-hc', 'Dark high contrast'], ['solarized-light', 'Solarized light'],
  ['solarized-dark', 'Solarized dark'], ['dracula', 'Dracula']] as const;
export const DARK_THEMES = new Set(['dark', 'dark-dimmed', 'dark-hc', 'solarized-dark', 'dracula']);
// DELTA_SYNTAX is the syntax theme delta colours code with in each diff theme.
// The Coldark ones keep the most code readable; ansi has delta use the
// terminal's colours, which the theme sets for contrast (--ansi-*).
// engine_test.go reads this block.
const DELTA_SYNTAX = {
  light: 'Coldark-Cold', 'light-hc': 'Coldark-Cold', dark: 'Coldark-Dark', 'dark-dimmed': 'Coldark-Dark', 'dark-hc': 'Coldark-Dark',
  'solarized-light': 'ansi', 'solarized-dark': 'ansi', dracula: 'ansi',
};
export const deltaSyntax = (theme: string) => (DELTA_SYNTAX as Record<string, string>)[theme] ?? 'Coldark-Cold';

const systemDark = matchMedia('(prefers-color-scheme: dark)');

// pageDark tells whether the page is dark now, its theme or the system's.
export const pageDark = () => {
  const t = prefs.get().theme;
  return t === 'dark' || (t === 'system' && systemDark.matches);
};

// diffDark tells whether the diff is dark, for the external engines.
export const diffDark = () => {
  const d = prefs.get().diffTheme;
  return d === 'auto' ? pageDark() : DARK_THEMES.has(d);
};

// effectiveDiffTheme is the diff theme a renderer asks the server for:
// the picked one, or the page's light or dark.
export const effectiveDiffTheme = () => {
  const d = prefs.get().diffTheme;
  return d === 'auto' ? (pageDark() ? 'dark' : 'light') : d;
};

export function applyTheme() {
  const root = document.documentElement;
  const { diffTheme } = prefs.get();
  root.classList.toggle('dark', pageDark());
  if (diffTheme && diffTheme !== 'auto') root.dataset.diffTheme = diffTheme;
  else delete root.dataset.diffTheme;
}

// useThemeSync keeps <html> on the theme as the prefs and the system change.
export function useThemeSync() {
  const theme = usePref('theme');
  const diffTheme = usePref('diffTheme');
  useEffect(() => {
    applyTheme();
    systemDark.addEventListener('change', applyTheme);
    return () => systemDark.removeEventListener('change', applyTheme);
  }, [theme, diffTheme]);
}
