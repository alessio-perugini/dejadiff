import { useEffect, useMemo } from 'react';
import { parseHash, useHash } from '@/lib/router';
import { useThemeSync } from '@/lib/theme';
import { HomePage } from './features/home/HomePage';
import { PRPage } from './features/pr/PRPage';
import { RepoPage } from './features/repo/RepoPage';
import { takeArrival } from './features/repo/queue';
import { AppShell } from './features/shell/AppShell';
import { onKey, resetKeys } from './features/keys/keys';
import { say } from './features/keys/registry';
import { paletteOpen } from './features/shell/CommandPalette';

export function App() {
  useThemeSync();
  const hash = useHash();
  const route = useMemo(() => parseHash(hash), [hash]);
  useEffect(() => {
    // ⌘K / Ctrl+K opens the palette from anywhere.
    const vimKey = onKey;
    const onPalette = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        paletteOpen.set(!paletteOpen.get());
      }
    };
    window.addEventListener('keydown', onPalette);
    // The vim keys listen on the document, after the page's own handlers.
    document.addEventListener('keydown', vimKey);
    return () => {
      window.removeEventListener('keydown', onPalette);
      document.removeEventListener('keydown', vimKey);
    };
  }, []);
  // Keys typed half way and a message go with the page; ]p says where the
  // pull request it opened sits.
  useEffect(() => {
    resetKeys();
    say(takeArrival());
  }, [route.name === 'pr' ? `${route.owner}/${route.repo}#${route.number}` : hash.split('?')[0]]);
  return (
    <AppShell pr={route.name === 'pr'}>
      {route.name === 'pr' ? (
        <PRPage key={`${route.owner}/${route.repo}#${route.number}`} route={route} />
      ) : route.name === 'repo' ? (
        <RepoPage key={`${route.owner}/${route.repo}`} route={route} />
      ) : (
        <HomePage />
      )}
    </AppShell>
  );
}
