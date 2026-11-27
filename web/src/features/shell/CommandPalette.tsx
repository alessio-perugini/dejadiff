import { ArrowRight, FileText, FolderGit2, GitCommitHorizontal, GitPullRequest, Zap } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { grouped, keyLabel } from '@/lib/palette';
import { useRepos } from '@/lib/repos';
import { targetHash } from '@/lib/router';
import { useStore } from '@/lib/store';
import { type PaletteItem, paletteItems, paletteOpen } from './palette';

const ICONS: Record<string, typeof Zap> = { Actions: Zap, Files: FileText, Revisions: GitCommitHorizontal, Repositories: FolderGit2 };
const MONO = new Set(['Files', 'Repositories']);

// CommandPalette runs the actions of the page shown, its keys beside them,
// jumps to a file or a revision of a pull request, opens a pull request or
// a repository by name or URL, and goes to the watched repositories and what
// the page offers: one list in groups, filtered by what is typed (lib/
// palette.ts). ⌘K or the box in the top bar opens it.
export function CommandPalette() {
  const open = useStore(paletteOpen);
  const repos = useRepos();
  const [text, setText] = useState('');
  const target = targetHash(text);
  // The items are read as the palette opens: what holds then.
  const items = useMemo<PaletteItem[]>(() => (!open ? [] : [
    ...paletteItems(),
    ...(repos || []).map((r) => ({ id: `repo ${r.owner}/${r.repo}`, group: 'Repositories', label: `${r.owner}/${r.repo}`, fuzzy: true, href: `#/r/${r.owner}/${r.repo}` })),
  ]), [open, repos]);
  const groups = useMemo(() => grouped(items, text), [items, text]);
  // The first line is the one lit as the text changes, the list scrolled to
  // the top; the arrow keys light another for that text.
  const [lit, setLit] = useState<{ text: string; id: string } | null>(null);
  const first = target ? `open ${text}` : groups[0]?.[1][0]?.id || '';
  const list = useRef<HTMLDivElement>(null);
  const type = (t: string) => {
    setText(t);
    if (list.current) list.current.scrollTop = 0;
  };
  // An action runs once the dialog has closed and given the focus back, so
  // it acts on the page as its key does.
  const pending = useRef<(() => void) | null>(null);
  const close = () => {
    paletteOpen.set(false);
    setText('');
  };
  const pick = (it: PaletteItem) => {
    close();
    if (it.href) location.hash = it.href;
    else pending.current = it.run || null;
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => (o ? paletteOpen.set(true) : close())}
      onCloseAutoFocus={() => {
        const run = pending.current;
        pending.current = null;
        if (run) setTimeout(run);
      }}
      shouldFilter={false}
      value={lit?.text === text ? lit.id : first}
      onValueChange={(id) => setLit({ text, id })}
      title="Run, open or jump to"
      description="Run an action of the page, jump to a file or a revision, or open a pull request or a repository"
      className="sm:max-w-xl"
    >
      <CommandInput placeholder="An action, a file, owner/repo#123 or a GitHub URL…" value={text} onValueChange={type} />
      <CommandList ref={list} className="max-h-[420px]">
        <CommandEmpty>Nothing matches. Type owner/repo or owner/repo#123.</CommandEmpty>
        {target && (
          <CommandGroup heading="Open">
            <CommandItem value={`open ${text}`} onSelect={() => pick({ id: 'open', group: 'Open', label: text, href: target })}>
              {target.startsWith('#/pr/') ? <GitPullRequest /> : <FolderGit2 />}
              <span>
                Open <span className="font-mono">{target.replace(/^#\/(pr|r)\//, '').replace(/\/(\d+)$/, '#$1')}</span>
              </span>
              <ArrowRight className="ml-auto" />
            </CommandItem>
          </CommandGroup>
        )}
        {groups.map(([group, list]) => {
          const Icon = ICONS[group] || GitPullRequest;
          return (
            <CommandGroup key={group} heading={group}>
              {list.map((it) => (
                <CommandItem key={it.id} value={it.id} onSelect={() => pick(it)} title={it.title} className={it.later ? 'opacity-60' : undefined}>
                  <Icon className="text-muted-foreground" />
                  <span className={MONO.has(group) ? 'truncate font-mono' : 'truncate'}>{it.label}</span>
                  {it.key ? (
                    <span className="ml-auto flex shrink-0 gap-1">
                      {it.key.split(' ').map((k) => (
                        <Kbd key={k} className="font-mono">
                          {keyLabel(k)}
                        </Kbd>
                      ))}
                    </span>
                  ) : (
                    it.hint && <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{it.hint}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          );
        })}
      </CommandList>
    </CommandDialog>
  );
}
