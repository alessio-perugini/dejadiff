import { Archive, Inbox, Pencil, Star, Trash2 } from 'lucide-react';
import { type MouseEvent, useEffect, useRef } from 'react';
import { LiveDot } from '@/components/pr-bits';
import { Button } from '@/components/ui/button';
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { escaped, num } from '@/lib/format';
import { Store, useStore } from '@/lib/store';
import type { SavedFilter } from '@/lib/types';
import { type OpenPage, reviewTime } from './data';
import { cn } from '@/lib/utils';
import { type Filters, filtersFrom, listHash, STATUS_KEYS, STATUS_NAME, STATUS_TONE, statusWhy, UNREAD } from './filters';

// NAV_TONE colours the count of a section that waits for you.
const NAV_TONE: Record<string, string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  info: 'text-info',
  violet: 'text-violet',
  muted: '',
};

// NavState is what the repository page gives its part of the sidebar: the
// inbox and its counts, the saved views and the closed pull requests.
export interface NavState {
  owner: string;
  repo: string;
  f: Filters;
  counts: Record<string, number> | null;
  // times are the review times of the sections, as the page has them.
  times: Pick<OpenPage, 'minutes' | 'noEstimate'> | null;
  open: number | null;
  me: string;
  meError: string;
  saved: SavedFilter[];
  savedCounts: Record<string, number>;
  lit: SavedFilter | undefined;
  closed: number;
  saveError: string;
  // editing is the saved view the nav renames or asks to delete, in place
  // of its entry.
  editing: { name: string; how: 'rename' | 'delete' } | null;
  apply: (f: Filters) => void;
  setDefault: (name: string, on: boolean) => void;
  startEditing: (name: string, how: 'rename' | 'delete') => void;
  stopEditing: () => void;
  rename: (name: string, to: string) => Promise<string | null>;
  remove: (name: string) => void;
  showClosed: () => void;
}

export const navStore = new Store<NavState | null>(null);

// RepoNav draws the repository's part of the sidebar from navStore: the
// inbox, All open and each section with its count; the saved views; and
// the closed pull requests still tracked. One entry is lit at most: the
// saved view the list shows, else the inbox entry of its statuses.
export function RepoNav() {
  const s = useStore(navStore);
  if (!s) return null;
  const { owner, repo, f } = s;
  const key = `${owner}/${repo}`;
  // navLink opens filters: it is a link, so it opens in a new tab as any
  // link does, and a plain click applies the filters in place.
  const onLink = (next: Filters) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    s.apply(next);
  };
  const inboxEntry = (st: string) => {
    const statuses = st ? [st] : [];
    const on = !s.lit && f.statuses.join() === statuses.join();
    const unknown = st === 'mine' && !s.me;
    const n = s.counts && !unknown ? (st ? s.counts[st] ?? 0 : STATUS_KEYS.reduce((sum, x) => sum + (s.counts![x] || 0), 0)) : null;
    const next = { ...f, statuses };
    const time = unknown ? null : reviewTime(s.times, st ? [st] : STATUS_KEYS);
    return (
      <SidebarMenuItem key={st || 'all'}>
        <SidebarMenuButton asChild isActive={on} size="sm" className={cn(n === 0 && 'text-muted-foreground')}>
          <a
            href={listHash(owner, repo, next, 1)}
            onClick={onLink(next)}
            data-key={`inbox:${st || 'all'}`}
            aria-current={on ? 'page' : undefined}
            title={[st ? `${STATUS_NAME[st]}: ${statusWhy(st, s.me)}` : `Every open pull request of ${key} the other filters keep`, time?.title]
              .filter(Boolean).join('\n')}
          >
            {st ? <LiveDot tone={n ? STATUS_TONE[st] : 'muted'} className="mx-[5px] size-1.5" /> : <Inbox className="text-muted-foreground" />}
            <span className="truncate">{st ? STATUS_NAME[st] : 'All open'}</span>
          </a>
        </SidebarMenuButton>
        {unknown ? (
          <SidebarMenuBadge title={`Who you are on GitHub is not known: ${s.meError || 'GitHub has not said yet'}`}>—</SidebarMenuBadge>
        ) : (
          n != null && <SidebarMenuBadge className={cn('tabular-nums', st && n > 0 && UNREAD.has(st) && NAV_TONE[STATUS_TONE[st]])}>{num(n)}</SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    );
  };
  return (
    <>
      <SidebarGroup>
        <SidebarGroupLabel>Inbox</SidebarGroupLabel>
        <SidebarMenu>
          {inboxEntry('')}
          {STATUS_KEYS.map(inboxEntry)}
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupLabel>Saved views</SidebarGroupLabel>
        <SidebarMenu>
          {s.saved.map((v) => <SavedEntry key={v.name} s={s} v={v} onLink={onLink} />)}
        </SidebarMenu>
        {s.saved.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No saved views yet. Filter the list, then Save view…</p>}
        {s.saveError && <p role="alert" className="px-2 py-1 text-xs text-danger">{s.saveError}</p>}
      </SidebarGroup>
      {s.closed > 0 && (
        <SidebarGroup className="pt-0">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="sm" data-key="nav:closed" title="The pull requests dejadiff tracks that are no longer open" onClick={s.showClosed}>
                <Archive className="text-muted-foreground" />
                <span>Closed, still tracked</span>
              </SidebarMenuButton>
              <SidebarMenuBadge className="tabular-nums">{num(s.closed)}</SidebarMenuBadge>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      )}
    </>
  );
}

// SavedEntry is a saved view in the nav, lit when the list shows it, with
// its count and buttons that make it the default, rename it and delete it;
// or, while it is renamed or deleted, the box for its new name or the
// question.
function SavedEntry({ s, v, onLink }: { s: NavState; v: SavedFilter; onLink: (f: Filters) => (e: MouseEvent) => void }) {
  const key = `${s.owner}/${s.repo}`;
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const editing = s.editing?.name === v.name ? s.editing.how : null;
  useEffect(() => {
    if (editing === 'rename') {
      input.current?.focus();
      input.current?.select();
    } else if (editing === 'delete') cancel.current?.focus();
  }, [editing]);
  if (editing === 'rename') {
    return (
      <SidebarMenuItem data-name={v.name}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const why = await s.rename(v.name, input.current!.value.trim());
            if (why) {
              input.current!.setCustomValidity(why);
              input.current!.reportValidity();
            }
          }}
        >
          <input
            ref={input}
            defaultValue={v.name}
            required
            maxLength={100}
            aria-label="New name"
            data-act="name"
            placeholder="Enter renames · Esc cancels"
            title="Enter renames · Esc cancels"
            onInput={(e) => e.currentTarget.setCustomValidity('')}
            onKeyDown={(e) => escaped(e) && s.stopEditing()}
            // Clicking or tabbing away leaves the name as it was.
            onBlur={() => setTimeout(() => document.activeElement !== input.current && s.editing?.how === 'rename' && s.stopEditing())}
            className="h-7 w-full rounded-md border bg-background px-2 text-sm outline-none focus:border-ring dark:bg-input/30"
          />
        </form>
      </SidebarMenuItem>
    );
  }
  if (editing === 'delete') {
    const question = `Delete “${v.name}”?`;
    return (
      <SidebarMenuItem data-name={v.name} role="group" aria-label={question} onKeyDown={(e) => escaped(e) && s.stopEditing()} className="flex items-center gap-1 px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-xs">{question}</span>
        <Button variant="destructive" size="xs" data-act="confirm" onClick={() => s.remove(v.name)}>Delete</Button>
        <Button ref={cancel} variant="ghost" size="xs" data-act="cancel" onClick={() => s.stopEditing()}>Cancel</Button>
      </SidebarMenuItem>
    );
  }
  const on = s.lit?.name === v.name;
  const title = [...new URLSearchParams(v.query)].map(([k, val]) => `${k}=${val}`).concat(v.default ? [`${key} opens with it`] : []).join('\n');
  const n = s.savedCounts[v.name];
  const icon = 'size-6 shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground';
  return (
    <SidebarMenuItem data-name={v.name} className="group/saved">
      <SidebarMenuButton asChild isActive={on} size="sm" className="pr-20 group-hover/saved:pr-24">
        <a
          href={listHash(s.owner, s.repo, filtersFrom(new URLSearchParams(v.query)), 1)}
          onClick={onLink(filtersFrom(new URLSearchParams(v.query)))}
          title={title}
          aria-current={on ? 'page' : undefined}
          data-act="open"
        >
          <span className="truncate">{v.name}</span>
        </a>
      </SidebarMenuButton>
      <span className="absolute top-0.5 right-1 flex items-center gap-0.5">
        {n != null && <span className="px-1 text-xs text-muted-foreground tabular-nums group-focus-within/saved:hidden group-hover/saved:hidden">{num(n)}</span>}
        <button
          type="button"
          data-act="default"
          className={cn(icon, 'inline-flex items-center justify-center', v.default ? 'text-warning' : 'hidden group-focus-within/saved:inline-flex group-hover/saved:inline-flex')}
          title={v.default ? `Default: ${key} opens with it. Click to open it on every open pull request` : `Make it the default: ${key} opens with it`}
          aria-label={v.default ? `Default: ${key} opens with it` : `Make it the default: ${key} opens with it`}
          onClick={() => s.setDefault(v.name, !v.default)}
        >
          <Star className={cn('size-3.5', v.default && 'fill-current')} />
        </button>
        <button type="button" data-act="rename" title={`Rename “${v.name}”`} aria-label={`Rename “${v.name}”`}
          className={cn(icon, 'hidden items-center justify-center group-focus-within/saved:inline-flex group-hover/saved:inline-flex')}
          onClick={() => s.startEditing(v.name, 'rename')}>
          <Pencil className="size-3.5" />
        </button>
        <button type="button" data-act="delete" title={`Delete “${v.name}”`} aria-label={`Delete “${v.name}”`}
          className={cn(icon, 'hidden items-center justify-center hover:text-danger group-focus-within/saved:inline-flex group-hover/saved:inline-flex')}
          onClick={() => s.startEditing(v.name, 'delete')}>
          <Trash2 className="size-3.5" />
        </button>
      </span>
    </SidebarMenuItem>
  );
}
