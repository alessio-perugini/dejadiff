import { ChevronLeft, ChevronRight } from 'lucide-react';
import { GitHubAvatar } from '@/components/avatar';
import { PRTitle } from '@/components/pr-bits';
import { Button } from '@/components/ui/button';
import { api, prPath } from '@/lib/api';
import { num, plural } from '@/lib/format';
import { setPref, usePref } from '@/lib/prefs';
import { stateOf } from '@/lib/pr';
import { prHash } from '@/lib/router';
import type { PR } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { dropRepoPages, type OpenPage } from './data';
import { type Filters, listHash, PAGE_SIZE } from './filters';

const STATE_DOT: Record<string, string> = { merged: 'bg-violet', closed: 'bg-danger', open: 'bg-success', draft: 'bg-muted-foreground' };

// ClosedTable lists tracked pull requests that are no longer open, each
// with a button that stops tracking it. Under the list they fold away, as
// the browser remembers; alone, without a list, they show under title.
export function ClosedTable({ closed, title, folds, onRemoved }: { closed: PR[]; title: string; folds: boolean; onRemoved: () => void }) {
  const open = usePref('closedOpen');
  if (!closed.length) return null;
  const remove = async (pr: PR) => {
    // A merged pull request is done with: it goes at once. A closed one may
    // still be opened again, so that asks first.
    if (pr.state !== 'MERGED' && !confirm(`Stop tracking ${pr.owner}/${pr.repo}#${pr.number}? dejadiff forgets its review marks and review comments not posted yet.`)) return;
    try {
      await api(prPath(pr), { method: 'DELETE' });
      // The repository's other pages kept still list it.
      dropRepoPages(pr.owner, pr.repo);
      onRemoved();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };
  const list = (
    <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
      {closed.map((pr) => {
        // Its state is a dot of its colour where the list's rows have their
        // mark, so that the titles start where theirs do.
        const state = stateOf(pr);
        const n = (pr.revisions || []).length;
        return (
          <div key={pr.number} className="grid grid-cols-[24px_minmax(0,1fr)_auto_auto] items-center gap-x-3 border-t px-4 py-2.5 first:border-t-0 hover:bg-accent/40">
            <span aria-hidden="true" className={cn('mx-auto size-2 rounded-full', STATE_DOT[state] || 'bg-muted-foreground')} />
            <div className="flex min-w-0 items-center gap-3">
              <GitHubAvatar login={pr.author} size={28} className="max-sm:hidden" />
              <div className="min-w-0">
                <a href={prHash(pr)} title={pr.title} data-nav-item data-key={`#${pr.number}`} className="inbox-title block truncate text-sm text-muted-foreground hover:text-foreground focus-visible:underline outline-none">
                  <PRTitle title={pr.title || '(untitled)'} />
                </a>
                <div className="mt-0.5 flex gap-2 text-xs text-muted-foreground">
                  <span>{pr.author || 'ghost'}</span>
                  <span className="font-mono">#{pr.number}</span>
                </div>
              </div>
            </div>
            <span className="text-xs text-muted-foreground" title={plural(n, 'revision')}>
              {state} · r{n}
            </span>
            <Button variant="outline" size="xs" title={`Stop tracking #${pr.number}`} onClick={() => remove(pr)}>
              Remove
            </Button>
          </div>
        );
      })}
    </div>
  );
  if (!folds) {
    return (
      <section className="mt-6 space-y-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {list}
      </section>
    );
  }
  return (
    <section data-closed className="mt-8 space-y-2">
      <button
        type="button"
        data-key="closed"
        aria-expanded={open}
        onClick={() => setPref('closedOpen', !open)}
        className="flex items-center gap-2.5 rounded-md px-1 py-1 text-sm font-semibold hover:text-foreground"
      >
        <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-90')} />
        {title}
        <span className="rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums">{num(closed.length)}</span>
      </button>
      {open && list}
    </section>
  );
}

// rowsShown says which rows of how many the page shows, in the same words
// at the head of the list and at its foot.
export function rowsShown(data: OpenPage) {
  const from = (data.page - 1) * PAGE_SIZE + 1;
  return `${num(from)}–${num(from + data.prs.length - 1)} of ${num(data.total)}`;
}

// Pager links the pages of the list; ]] and [[ follow the links rel names.
export function Pager({ owner, repo, data, f }: { owner: string; repo: string; data: OpenPage; f: Filters }) {
  if (data.pages <= 1) return null;
  const link = (p: number, label?: string, rel?: string, title?: string) => {
    const off = p < 1 || p > data.pages || p === data.page;
    return (
      <Button key={`${p}${label || ''}`} asChild={!off} variant={p === data.page && !label ? 'secondary' : 'ghost'} size="sm" disabled={off} className="min-w-8 tabular-nums">
        {off ? <span>{label || p}</span> : <a href={listHash(owner, repo, f, p)} rel={rel} title={title}>{label || p}</a>}
      </Button>
    );
  };
  return (
    <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-1">
      <span className="text-xs text-muted-foreground">{rowsShown(data)}</span>
      <span className="flex-1" />
      {link(data.page - 1, '‹ Prev', 'prev', 'Previous page ([[)')}
      {Array.from({ length: data.pages }, (_, i) => link(i + 1))}
      {link(data.page + 1, 'Next ›', 'next', 'Next page (]])')}
    </nav>
  );
}

// PagerCompact says which rows of how many the page shows, with the pages
// before and after it, at the head of the list.
export function PagerCompact({ owner, repo, data, f }: { owner: string; repo: string; data: OpenPage; f: Filters }) {
  if (!data.prs.length || data.pages <= 1) return null;
  const link = (p: number, prev: boolean) => {
    const title = prev ? 'Previous page ([[)' : 'Next page (]])';
    const Icon = prev ? ChevronLeft : ChevronRight;
    if (p < 1 || p > data.pages) {
      return <Button variant="ghost" size="icon-sm" disabled aria-hidden="true"><Icon /></Button>;
    }
    return (
      <Button asChild variant="ghost" size="icon-sm">
        <a href={listHash(owner, repo, f, p)} rel={prev ? 'prev' : 'next'} title={title} aria-label={title}><Icon /></a>
      </Button>
    );
  };
  return (
    <nav aria-label="Pages" className="flex items-center gap-0.5">
      <span className="mr-1 text-xs text-muted-foreground tabular-nums">{rowsShown(data)}</span>
      {link(data.page - 1, true)}
      {link(data.page + 1, false)}
    </nav>
  );
}
