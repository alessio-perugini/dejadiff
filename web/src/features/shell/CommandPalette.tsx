import { ArrowRight, FolderGit2, GitPullRequest } from 'lucide-react';
import { useState } from 'react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { useRepos } from '@/lib/repos';
import { targetHash } from '@/lib/router';
import { Store, useStore } from '@/lib/store';

// PaletteItem is a place the palette jumps to; a page offers its own, the
// list its pull requests, say.
export interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  href: string;
  group: string;
  keywords?: string[];
}

export const paletteOpen = new Store(false);
export const paletteItems = new Store<PaletteItem[]>([]);
export const openPalette = () => paletteOpen.set(true);

// CommandPalette opens a pull request or a repository by name or URL, and
// jumps to the watched repositories and what the page offers. ⌘K or :e
// opens it.
export function CommandPalette() {
  const open = useStore(paletteOpen);
  const items = useStore(paletteItems);
  const repos = useRepos() || [];
  const [text, setText] = useState('');
  const target = targetHash(text);
  const go = (href: string) => {
    paletteOpen.set(false);
    setText('');
    location.hash = href;
  };
  const groups = new Map<string, PaletteItem[]>();
  for (const it of items) groups.set(it.group, [...(groups.get(it.group) || []), it]);
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => {
        paletteOpen.set(o);
        if (!o) setText('');
      }}
      title="Open or jump to"
      description="Open a pull request or a repository, or jump to one"
      className="sm:max-w-xl"
    >
      <CommandInput placeholder="owner/repo#123, owner/repo or a GitHub URL…" value={text} onValueChange={setText} />
      <CommandList className="max-h-[420px]">
        <CommandEmpty>Nothing matches. Type owner/repo or owner/repo#123.</CommandEmpty>
        {target && (
          <CommandGroup heading="Open">
            <CommandItem value={`open ${text}`} onSelect={() => go(target)} forceMount>
              {target.startsWith('#/pr/') ? <GitPullRequest /> : <FolderGit2 />}
              <span>
                Open <span className="font-mono">{target.replace(/^#\/(pr|r)\//, '').replace(/\/(\d+)$/, '#$1')}</span>
              </span>
              <ArrowRight className="ml-auto" />
            </CommandItem>
          </CommandGroup>
        )}
        {[...groups].map(([group, list]) => (
          <CommandGroup key={group} heading={group}>
            {list.map((it) => (
              <CommandItem key={it.id} value={`${it.label} ${it.hint || ''} ${it.id}`} keywords={it.keywords} onSelect={() => go(it.href)}>
                <GitPullRequest className="text-muted-foreground" />
                <span className="truncate">{it.label}</span>
                {it.hint && <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{it.hint}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {repos.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Repositories">
              {repos.map((r) => (
                <CommandItem key={`${r.owner}/${r.repo}`} value={`repo ${r.owner}/${r.repo}`} onSelect={() => go(`#/r/${r.owner}/${r.repo}`)}>
                  <FolderGit2 className="text-muted-foreground" />
                  <span className="font-mono">
                    {r.owner}/{r.repo}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
