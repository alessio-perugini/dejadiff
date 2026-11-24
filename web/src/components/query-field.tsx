import { Search, X } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, type Ref, useImperativeHandle, useRef, useState } from 'react';
import { escaped } from '@/lib/format';
import { cn } from '@/lib/utils';

// A qualifier a search box suggests: key: with a hint, and the values it
// takes where it has any, each with a hint and how to draw it.
export interface SuggestKey {
  key: string;
  hint: string;
  values?: () => { value: string; hint?: string; node?: ReactNode }[];
}

// SEARCH_OPS are the operators a search box suggests, with what each does.
const SEARCH_OPS = [['AND', 'both sides hold'], ['OR', 'either side holds'], ['NOT', 'leaves out what follows']] as const;

interface Suggestion {
  text: string;
  show: ReactNode;
  hint?: string;
  done?: boolean;
  op?: boolean;
}

export interface QueryFieldHandle {
  focus(): void;
  select(): void;
  input: HTMLTextAreaElement | null;
}

const quote = (v: string) => (/[\s()"]/.test(v) ? `"${v.replaceAll('"', '')}"` : v);
const oneLine = (t: string) => t.replace(/\r\n?|\n/g, ' ');

// QueryField is a search box that reads whole however long its search: a
// textarea of one line that wraps and grows a line at a time, which takes no
// line break (Enter is onEnter's, and a pasted one turns to a space). Its ×
// clears it. Under it, for the word at the caret, it suggests the
// qualifiers and operators that word begins, and with key: typed the values
// of that key that hold what follows it, or those values for a bare word.
// ↓ and ↑ pick a suggestion, Tab takes the one picked or the first, Enter
// the one picked (else onEnter), a click takes one and Esc closes the list.
export function QueryField({ value, onChange, onEnter, keys, placeholder, label, className, trailing, ref }: {
  value: string;
  onChange: (v: string) => void;
  onEnter?: (e: KeyboardEvent) => void;
  keys: () => SuggestKey[];
  placeholder?: string;
  label: string;
  className?: string;
  trailing?: ReactNode;
  ref?: Ref<QueryFieldHandle>;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const at = useRef({ begin: 0, caret: 0, word: '', before: '' });
  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    select: () => input.current?.select(),
    get input() {
      return input.current;
    },
  }));

  // The word at the caret starts after the last space or parenthesis not
  // in quotes, and after a - that leaves it out.
  const word = (s: string, caret: number) => {
    let begin = 0;
    let quoted = false;
    for (let i = 0; i < caret; i++) {
      if (s[i] === '"') quoted = !quoted;
      else if (!quoted && /[\s()]/.test(s[i])) begin = i + 1;
    }
    if (s[begin] === '-' && begin < caret) begin++;
    return { begin, caret, word: s.slice(begin, caret), before: s.slice(0, begin).trim() };
  };
  const matching = (values: ReturnType<NonNullable<SuggestKey['values']>>, part: string) => {
    const hits = values.filter((v) => v.value.toLowerCase().includes(part));
    return [...hits.filter((v) => v.value.toLowerCase().startsWith(part)), ...hits.filter((v) => !v.value.toLowerCase().startsWith(part))];
  };
  const suggestions = (): Suggestion[] => {
    const w = at.current.word.toLowerCase();
    const colon = w.indexOf(':');
    const all = keys();
    if (colon > 0) {
      const k = all.find((x) => x.key === w.slice(0, colon));
      const part = w.slice(colon + 1).replaceAll('"', '');
      return k?.values ? matching(k.values(), part).map((v) => ({ text: `${k.key}:${quote(v.value)}`, show: v.node || v.value, hint: v.hint, done: true })) : [];
    }
    const out: Suggestion[] = all.filter((k) => k.key.startsWith(w)).map((k) => ({ text: `${k.key}:`, show: `${k.key}:`, hint: k.hint }));
    // AND and OR join to what comes before; NOT may start the search.
    const word = at.current.word;
    const ops = SEARCH_OPS.filter(([op]) => (at.current.before || op === 'NOT') && op.startsWith(word.toUpperCase()) && op !== word);
    out.push(...ops.map(([op, hint]) => ({ text: op, show: op, hint, done: true, op: true })));
    if (w) {
      for (const k of all.filter((x) => x.values)) {
        out.push(...matching(k.values!(), w).filter((v) => v.value.toLowerCase().startsWith(w)).slice(0, 3)
          .map((v) => ({ text: `${k.key}:${quote(v.value)}`, show: <>{k.key}:{v.node || v.value}</>, hint: v.hint, done: true })));
      }
    }
    return out.filter((it) => it.text.toLowerCase() !== w);
  };
  const open = () => {
    const el = input.current;
    if (!el || document.activeElement !== el) return;
    at.current = word(el.value, el.selectionStart ?? el.value.length);
    const next = suggestions().slice(0, 12);
    setItems(next);
    setActive((a) => Math.min(a, next.length - 1));
  };
  const close = () => {
    setItems([]);
    setActive(-1);
  };
  // take puts a suggestion in place of the word at the caret, a space after
  // a whole term.
  const take = (i: number) => {
    const it = items[i];
    const el = input.current!;
    const s = el.value;
    const { begin, caret } = at.current;
    const after = s.slice(caret);
    const space = it.done && !/^\s/.test(after) ? ' ' : '';
    const next = s.slice(0, begin) + it.text + space + after;
    const pos = begin + it.text.length + space.length;
    onChange(next);
    setActive(-1);
    requestAnimationFrame(() => {
      el.setSelectionRange(pos, pos);
      open();
    });
  };
  const shown = items.length > 0;
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (!shown) {
      if (e.key === 'ArrowDown' && !e.altKey) {
        e.preventDefault();
        open();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        onEnter?.(e);
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % items.length : (a <= 0 ? items.length : a) - 1));
        return;
      case 'Tab':
        if (e.shiftKey || !at.current.word) return;
        e.preventDefault();
        take(Math.max(active, 0));
        return;
      case 'Enter':
        e.preventDefault();
        if (active < 0) {
          close();
          onEnter?.(e);
          return;
        }
        e.stopPropagation();
        take(active);
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
        setTimeout(open);
        return;
    }
    if (escaped(e)) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const listId = `suggest-${label.replace(/\W+/g, '-')}`;
  return (
    <div className={cn('relative min-w-0', className)}>
      <div className="flex min-h-8 items-start gap-2 rounded-md border bg-background px-2.5 py-[5px] shadow-xs transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 dark:bg-input/30">
        <Search className="mt-[3px] size-4 shrink-0 text-muted-foreground" />
        <textarea
          ref={input}
          rows={1}
          value={value}
          spellCheck={false}
          autoComplete="off"
          enterKeyHint="search"
          placeholder={placeholder}
          aria-label={label}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={shown}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          className="min-h-5 min-w-0 flex-1 resize-none bg-transparent text-sm leading-5 outline-none [field-sizing:content] placeholder:text-muted-foreground"
          onChange={(e) => {
            onChange(oneLine(e.target.value));
            setActive(-1);
            requestAnimationFrame(open);
          }}
          onFocus={() => setTimeout(open)}
          onClick={open}
          onBlur={close}
          onKeyDown={onKeyDown}
        />
        {value && (
          <button
            type="button"
            tabIndex={-1}
            title="Clear the search"
            aria-label="Clear the search"
            className="mt-px rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange('');
              input.current?.focus();
            }}
          >
            <X className="size-3.5" />
          </button>
        )}
        {trailing}
      </div>
      {shown && (
        <ul id={listId} role="listbox" className="absolute top-full left-0 z-50 mt-1 max-h-80 min-w-full overflow-auto rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md">
          {items.map((it, i) => (
            <li
              key={it.text}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                take(i);
              }}
              className={cn('flex cursor-default items-center gap-3 rounded-sm px-2 py-1.5', i === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60')}
            >
              <span className={cn('flex min-w-0 items-center gap-1 truncate', it.op ? 'font-semibold text-brand' : 'font-mono text-[13px]')}>{it.show}</span>
              {it.hint && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{it.hint}</span>}
            </li>
          ))}
          <li aria-hidden="true" className="border-t px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">↑↓ choose · Tab complete · Esc close</li>
        </ul>
      )}
    </div>
  );
}
