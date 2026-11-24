import { ChevronDown } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface PickerItem {
  name: string;
  // match is the text the filter box searches, the name by default.
  match?: string;
}

// FilterPicker picks labels or authors to filter on from a searchable list:
// a tick keeps the pull requests with one, "not" leaves them out. The
// entries picked come first as it opens, and stay where they are while it
// is open, so that one does not move under the pointer as it is picked. item
// draws an entry, notTitle says what leaving one out does, and onPick(name,
// how) keeps it ('keep'), leaves it out ('leave') or stops filtering by it
// (''). Down or Enter goes from the filter box to the entries, j and k or
// the arrows move among them, / goes back to the box and Escape closes.
export function FilterPicker<T extends PickerItem>({ title, noun, items, kept, left, item, notTitle, onPick }: {
  title: string;
  noun: string;
  items: T[];
  kept: string[];
  left: string[];
  item: (i: T) => ReactNode;
  notTitle: (name: string) => string;
  onPick: (name: string, how: 'keep' | 'leave' | '') => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [first, setFirst] = useState<Set<string>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const query = useRef<HTMLInputElement>(null);
  const n = kept.length + left.length;
  const needle = q.trim().toLowerCase();
  const shown = items
    .filter((i) => !needle || `${i.name} ${i.match || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(first.has(b.name)) - Number(first.has(a.name)));
  const onKeyDown = (e: KeyboardEvent) => {
    const ticks = [...(list.current?.querySelectorAll<HTMLElement>('[data-tick]') || [])];
    const go = (to?: HTMLElement | null) => {
      e.preventDefault();
      to?.focus();
    };
    const target = e.target as HTMLElement;
    if (target === query.current) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') go(ticks[0]);
      return;
    }
    const i = ticks.findIndex((t) => t.closest('li')!.contains(target));
    if (i < 0) return;
    if (e.key === 'j' || e.key === 'ArrowDown') go(ticks[i + 1]);
    else if (e.key === 'k' || e.key === 'ArrowUp') go(i > 0 ? ticks[i - 1] : query.current);
    else if (e.key === '/') go(query.current);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setFirst(new Set([...kept, ...left]));
          setQ('');
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn('gap-1.5 font-normal', n > 0 && 'border-ring/50')} data-key={`${noun}s`}>
          {title}
          {n > 0 && <span className="rounded-full bg-brand/15 px-1.5 text-xs font-medium text-brand tabular-nums">{n}</span>}
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" onKeyDown={onKeyDown} onOpenAutoFocus={(e) => {
        e.preventDefault();
        query.current?.focus();
      }}>
        <div className="border-b p-2">
          <input
            ref={query}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Filter ${noun}s`}
            aria-label={`Filter ${noun}s`}
            className="h-8 w-full rounded-md border bg-background px-2.5 text-sm outline-none focus:border-ring dark:bg-input/30"
          />
        </div>
        <ul ref={list} className="max-h-80 overflow-y-auto p-1">
          {shown.map((i) => {
            const on = kept.includes(i.name);
            const out = left.includes(i.name);
            return (
              <li key={i.name} className="group flex items-center gap-2 rounded-sm px-2 py-1 hover:bg-accent/60">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                  <Checkbox data-tick data-key={`${noun}:${i.name}`} checked={on} onCheckedChange={(c) => onPick(i.name, c ? 'keep' : '')} />
                  <span className="flex min-w-0 flex-1 items-center gap-2">{item(i)}</span>
                </label>
                <button
                  type="button"
                  data-key={`${noun}!:${i.name}`}
                  aria-pressed={out}
                  title={out ? `Stop leaving out ${i.match || i.name}` : notTitle(i.name)}
                  onClick={() => onPick(i.name, out ? '' : 'leave')}
                  className={cn(
                    'h-6 shrink-0 rounded-md border px-1.5 text-xs transition-colors',
                    out ? 'border-danger/40 bg-danger/15 text-danger' : 'text-muted-foreground opacity-60 group-hover:opacity-100 hover:bg-accent focus-visible:opacity-100',
                  )}
                >
                  not
                </button>
              </li>
            );
          })}
          {!shown.length && <li className="px-2 py-3 text-center text-sm text-muted-foreground">No {noun} matches.</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
