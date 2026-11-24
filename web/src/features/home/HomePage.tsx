import { ArrowRight, ChevronRight, FolderGit2, GitPullRequest, Link2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { refreshRepos } from '@/lib/repos';
import { targetHash } from '@/lib/router';
import { cn } from '@/lib/utils';
import { setPageTitle, useCrumbs } from '../shell/slots';
import { lastRepoPage } from './last';

// HomePage goes back to the last repository page, or opens the first
// repository with tracked pull requests; with none, it asks for the one
// thing it needs.
export function HomePage() {
  const [empty, setEmpty] = useState(false);
  useCrumbs([{ label: 'Home' }], []);
  useEffect(() => {
    setPageTitle('dejadiff');
    if (lastRepoPage.get()) {
      location.replace(lastRepoPage.get()!);
      return;
    }
    let live = true;
    refreshRepos().then((repos) => {
      if (!live) return;
      if (repos.length) location.replace(`#/r/${repos[0].owner}/${repos[0].repo}`);
      else setEmpty(true);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!empty) return null;
  return <OpenPage />;
}

const WAYS = [
  { icon: GitPullRequest, title: 'A pull request', text: 'owner/repo#123 or its GitHub URL. Every push is kept from now on.', example: 'cli/cli#1' },
  { icon: FolderGit2, title: 'A repository', text: 'owner/repo: an inbox of its open pull requests, sorted by what needs you.', example: 'spf13/cobra' },
  { icon: Link2, title: 'Swap the host', text: `Replace github.com with ${location.host} in any pull request or repository URL.`, example: '' },
];

export function OpenPage() {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const open = (value: string) => {
    const hash = targetHash(value);
    if (!hash) {
      setError('Expected a pull request or a repository, like owner/repo#123 or owner/repo.');
      return;
    }
    location.hash = hash;
  };
  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-8">
      <p className="text-sm text-muted-foreground">dejadiff</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Open a pull request or repository</h1>
      <p className="mt-2 max-w-2xl text-base text-muted-foreground">
        dejadiff records every push to a pull request, force pushes included, and shows what changed between any two of them.
      </p>
      <div className="relative mt-8 overflow-hidden rounded-2xl border bg-card px-4 py-14 sm:px-10">
        <Backdrop />
        <form
          className="relative mx-auto max-w-xl overflow-hidden rounded-xl border bg-popover shadow-2xl shadow-black/20"
          onSubmit={(e) => {
            e.preventDefault();
            open(text);
          }}
        >
          <label className="flex items-center gap-3 border-b px-4 py-3.5">
            <Sparkles className="size-4 shrink-0 text-brand" />
            <input
              autoFocus
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setError('');
              }}
              placeholder="Paste a pull request or repository URL, or type owner/repo#123"
              aria-label="Open a pull request or a repository"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <Button type="submit" size="xs" disabled={!text.trim()}>
              Open <ArrowRight />
            </Button>
          </label>
          {error && <p className="border-b bg-destructive/10 px-4 py-2 text-xs text-destructive">{error}</p>}
          <ul>
            {WAYS.map((w) => (
              <li key={w.title}>
                <button
                  type="button"
                  disabled={!w.example}
                  onClick={() => w.example && setText(w.example)}
                  className={cn('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors', w.example && 'hover:bg-accent')}
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background">
                    <w.icon className="size-4 text-muted-foreground" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{w.title}</span>
                    <span className="block truncate text-sm text-muted-foreground">{w.text}</span>
                  </span>
                  {w.example && <ChevronRight className="size-4 text-muted-foreground" />}
                </button>
              </li>
            ))}
          </ul>
        </form>
      </div>
    </div>
  );
}

// Backdrop is the decoration behind the form: a soft glow and two waves.
function Backdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div className="absolute inset-x-0 top-1/3 mx-auto h-64 max-w-2xl rounded-full bg-brand/10 blur-3xl" />
      <svg className="absolute inset-x-0 bottom-0 h-40 w-full text-brand/25" preserveAspectRatio="none" viewBox="0 0 1200 160" fill="none">
        <path d="M0 110 Q 40 90 80 110 T 160 110 T 240 110 T 320 110 T 400 110 T 480 110 T 560 110 T 640 110 T 720 110 T 800 110 T 880 110 T 960 110 T 1040 110 T 1120 110 T 1200 110" stroke="currentColor" strokeWidth="2.5" />
        <path d="M0 40 Q 30 25 60 40 T 120 40 T 180 40 T 240 40 T 300 40 T 360 40 T 420 40 T 480 40 T 540 40 T 600 40 T 660 40 T 720 40 T 780 40 T 840 40 T 900 40 T 960 40 T 1020 40 T 1080 40 T 1140 40 T 1200 40" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.5" />
      </svg>
    </div>
  );
}
