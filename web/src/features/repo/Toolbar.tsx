import { ArrowUpDown, ChevronDown, Rows3, X } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { FilterPicker } from '@/components/picker';
import { LabelChip } from '@/components/pr-bits';
import { QueryField, type QueryFieldHandle } from '@/components/query-field';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { EFFORT_LEVELS, EFFORT_MEANING, EFFORT_SHORT } from '@/lib/effort';
import { num, plural } from '@/lib/format';
import { setPref, usePref } from '@/lib/prefs';
import { labelHex, labelName, useEmoji } from '@/lib/server-info';
import { cn } from '@/lib/utils';
import type { OpenPage } from './data';
import { DECISIONS, effortSort, type Filters, SORTS } from './filters';

type Pick = (name: string, how: 'keep' | 'leave' | '') => void;

const keepOpen = (e: Event) => e.preventDefault();

function MenuButton({ children, n, title, dataKey, className }: { children: ReactNode; n?: number; title: string; dataKey: string; className?: string }) {
  return (
    <DropdownMenuTrigger asChild>
      <Button variant="outline" size="sm" title={title} data-key={dataKey} className={cn('gap-1.5 font-normal', (n ?? 0) > 0 && 'border-ring/50', className)}>
        {children}
        {(n ?? 0) > 0 && <span className="rounded-full bg-highlight-soft px-1.5 text-xs font-medium text-highlight-text tabular-nums">{n}</span>}
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </Button>
    </DropdownMenuTrigger>
  );
}

// Toolbar is the search box and the menus that filter and order the list.
// The menus stay open while their controls apply the filters.
export function Toolbar({ f, q, setQ, onEnter, data, apply, pickLabel, pickAuthor, regroup, searchRef }: {
  f: Filters;
  q: string;
  setQ: (q: string) => void;
  onEnter: () => void;
  data: OpenPage | null;
  apply: (next: Filters) => void;
  pickLabel: Pick;
  pickAuthor: Pick;
  regroup: () => void;
  searchRef: Ref<QueryFieldHandle>;
}) {
  const emoji = useEmoji();
  const flat = usePref('flat');
  const idle = usePref('idleDays');
  const labels = data?.labels || [];
  const authors = data?.authors || [];
  // Without a level or an effort sort there is nothing to size, and the
  // address drops it.
  const sizing = f.effort.length > 0 || effortSort(f);
  const pushes = (f.draft ? 1 : 0) + (['forced', 'updated', 'unreviewed', 'waiting', 'stale'] as const).filter((k) => f[k]).length;
  const states = (f.decision ? 1 : 0) + (['failing', 'conflicts'] as const).filter((k) => f[k]).length;
  const sortText = SORTS.find(([value]) => value === f.sort)![1];
  return (
    <div className="flex flex-wrap items-start gap-2 max-sm:[&>*:first-child]:basis-full">
      <QueryField
        ref={searchRef}
        className="min-w-48 flex-1 basis-48"
        value={q}
        onChange={setQ}
        onEnter={onEnter}
        label="Filter the pull requests"
        placeholder="Filter, or label: author: OR NOT"
        trailing={<Kbd className="mt-px">/</Kbd>}
        keys={() => [
          { key: 'label', hint: 'has the label', values: () => labels.map((l) => ({ value: l.name, hint: num(l.count), node: <LabelChip label={l} className="h-[18px]" /> })) },
          { key: 'author', hint: 'opened it', values: () => authors.map((a) => ({ value: a })) },
          { key: 'branch', hint: 'its branch holds' },
          { key: 'title', hint: 'its title holds' },
          { key: 'is', hint: 'draft, ready, conflicting, snoozed, waiting or stale', values: () => [{ value: 'draft', hint: 'drafts' }, { value: 'ready', hint: 'ready for review' },
            { value: 'conflicting', hint: 'conflicts with its base' }, { value: 'snoozed', hint: 'snoozed' },
            { value: 'waiting', hint: 'replies wait on you' }, { value: 'stale', hint: `idle ${idle}d or more` }] },
          { key: 'review', hint: 'its review decision', values: () => [{ value: 'approved', hint: 'approved' },
            { value: 'changes_requested', hint: 'changes requested' }, { value: 'required', hint: 'waits for a required review' }, { value: 'none', hint: 'no review required' }] },
          { key: 'checks', hint: 'its checks', values: () => [{ value: 'failing', hint: 'a check failed' }, { value: 'pending', hint: 'still running' },
            { value: 'passing', hint: 'all pass' }, { value: 'none', hint: 'no checks' }] },
        ]}
      />
      <>
        <FilterPicker
          title="Author"
          noun="author"
          items={authors.map((name) => ({ name }))}
          kept={f.authors}
          left={f.notAuthors}
          item={(a) => <span className="truncate">{a.name}</span>}
          notTitle={(name) => `Leave out the pull requests by ${name}`}
          onPick={pickAuthor}
        />
        <FilterPicker
          title="Label"
          noun="label"
          items={labels.map((l) => ({ ...l, match: labelName(l.name, emoji) }))}
          kept={f.labels}
          left={f.notLabels}
          item={(l) => (
            <>
              <span className="size-2 shrink-0 rounded-full" style={{ background: labelHex(l.color) }} />
              <span className="truncate">{labelName(l.name, emoji)}</span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">{l.count}</span>
            </>
          )}
          notTitle={(name) => `Leave out the pull requests labelled ${labelName(name, emoji)}`}
          onPick={pickLabel}
        />
        <DropdownMenu>
          <MenuButton n={f.effort.length} title="Filter by review effort" dataKey="effort">Effort</MenuButton>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Review effort</DropdownMenuLabel>
            {EFFORT_LEVELS.map((l) => (
              <DropdownMenuCheckboxItem
                key={l}
                data-key={`effort:${l}`}
                title={`Review effort ${l}: ${EFFORT_MEANING[l]}`}
                checked={f.effort.includes(l)}
                onSelect={keepOpen}
                onCheckedChange={(on) => apply({ ...f, effort: on ? [...f.effort, l] : f.effort.filter((e) => e !== l) })}
              >
                <b className="w-6">{l}</b>
                <span className="text-muted-foreground">{EFFORT_SHORT[l]}</span>
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              data-key="effort:since"
              disabled={!sizing}
              checked={sizing && f.sinceReview}
              onSelect={keepOpen}
              onCheckedChange={(sinceReview) => apply({ ...f, sinceReview })}
              title={sizing
                ? 'Size what is left to review: what changed since the revision you marked reviewed, all of it where you marked none, nothing where you marked the head'
                : 'Pick an effort level or sort by effort first'}
            >
              Size what is left since your review
            </DropdownMenuCheckboxItem>
            {!sizing && <p className="px-2 pb-1.5 pl-8 text-xs text-muted-foreground">Pick a level or sort by effort first</p>}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <MenuButton n={pushes} title="Filter by draft, by pushes and by replies waiting on you" dataKey="more">Pushes</MenuButton>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Drafts</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={f.draft} onValueChange={(draft) => apply({ ...f, draft })}>
              {([['', 'Drafts and ready', 'all'], ['ready', 'Ready for review', 'ready'], ['draft', 'Drafts only', 'draft']] as const).map(([value, text, k]) => (
                <DropdownMenuRadioItem key={k} value={value} data-key={`more:draft:${k}`} onSelect={keepOpen}>{text}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Pushed</DropdownMenuLabel>
            {([
              ['forced', 'Force-pushed', 'Keeps the pull requests that were force-pushed'],
              ['updated', 'Pushed since you looked', 'Keeps the pull requests pushed to since you last opened them, in any section, drafts and yours included'],
              ['unreviewed', 'Pushed since your review', 'Keeps the pull requests pushed to after the revision you marked reviewed, in any section, drafts and yours included'],
            ] as const).map(([name, text, title]) => (
              <DropdownMenuCheckboxItem key={name} data-key={`more:${name}`} title={title} checked={f[name]} onSelect={keepOpen} onCheckedChange={(on) => apply({ ...f, [name]: on })}>
                {text}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Replied</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              data-key="more:waiting"
              title="Keeps the pull requests with review threads waiting on your reply: open, and the last word someone else's, on your pull request or in a thread you wrote in, among the last 20 threads (is:waiting)"
              checked={f.waiting}
              onSelect={keepOpen}
              onCheckedChange={(waiting) => apply({ ...f, waiting })}
            >
              Waiting on your reply
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              data-key="more:stale"
              title={`Keeps the pull requests with no activity for ${plural(idle, 'day')} or more, drafts and snoozed ones aside; :set idle=N changes the days (is:stale)`}
              checked={f.stale}
              onSelect={keepOpen}
              onCheckedChange={(stale) => apply({ ...f, stale })}
            >
              {idle ? `Idle ${idle}d or more` : 'Idle (off: :set idle=7)'}
            </DropdownMenuCheckboxItem>
            <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">In any section, drafts and yours too</p>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <MenuButton n={states} title="Filter by review decision, checks and conflicts" dataKey="state">Review</MenuButton>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Review decision</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={f.decision} onValueChange={(decision) => apply({ ...f, decision })}>
              {DECISIONS.map(([value, text]) => (
                <DropdownMenuRadioItem key={value} value={value} data-key={`state:${value || 'any'}`} onSelect={keepOpen}>{text}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Merge</DropdownMenuLabel>
            {([
              ['failing', 'Checks failing', 'Keeps the pull requests a check of whose head failed'],
              ['conflicts', 'Conflicts', 'Keeps the pull requests that conflict with their base, as GitHub last computed it'],
            ] as const).map(([name, text, title]) => (
              <DropdownMenuCheckboxItem key={name} data-key={`state:${name}`} title={title} checked={f[name]} onSelect={keepOpen} onCheckedChange={(on) => apply({ ...f, [name]: on })}>
                {text}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </>
      <div className="ml-auto flex items-center gap-2">
        {/* Grouped, the list comes in sections by review status; off, it is
            one list by the sort. The browser remembers. */}
        <Button
          variant={flat ? 'outline' : 'secondary'}
          size="sm"
          data-key="group"
          aria-pressed={!flat}
          title="Show the pull requests in sections by review status; off, one list by the sort"
          className="font-normal"
          onClick={() => {
            setPref('flat', !flat);
            regroup();
          }}
        >
          <Rows3 />
          <span className="max-2xl:sr-only">Group by status</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" data-key="sort" title={`Sort the pull requests: ${sortText.toLowerCase()} first`} className="font-normal">
              <ArrowUpDown />
              <span className="max-sm:sr-only">{sortText}</span>
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Sort by</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={f.sort} onValueChange={(sort) => apply({ ...f, sort })}>
              {SORTS.map(([value, text]) => (
                <DropdownMenuRadioItem key={value} value={value} data-key={`sort:${value || 'updated'}`}>{text}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

// Chip is a filter set now, whose click stops filtering by it.
export function Chip({ children, title, onClick }: { children: ReactNode; title: string; onClick: () => void }) {
  return (
    <button type="button" title={title} onClick={onClick} className="inline-flex h-6 items-center gap-1 rounded-full border bg-muted/40 px-2.5 text-xs hover:bg-accent">
      {children}
      <X className="size-3 opacity-70" />
    </button>
  );
}
