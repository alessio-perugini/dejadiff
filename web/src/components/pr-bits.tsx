import { CircleDot, GitMerge, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import type { ReactNode } from 'react';
import { CHECKS, GLYPHS, RESULT_TONE } from '@/lib/checks';
import { EFFORT_TONE, effortTime, effortTitle } from '@/lib/effort';
import { titleParts } from '@/lib/pr';
import { labelHex, labelName, useEmoji } from '@/lib/server-info';
import type { Effort, Label } from '@/lib/types';
import { cn } from '@/lib/utils';

// Small pieces of a pull request that the list and its page share.

// LabelChip is a GitHub label: its colour as a dot, its name with the
// emoji codes turned to emoji. A click, when given, filters by it.
export function LabelChip({ label, onClick, title, prefix, remove, className }: {
  label: Label;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
  prefix?: ReactNode;
  remove?: boolean;
  className?: string;
}) {
  const emoji = useEmoji();
  const Comp = onClick ? 'button' : 'span';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      title={title || label.name}
      onClick={onClick}
      className={cn(
        'inline-flex h-5 max-w-56 items-center gap-1.5 rounded-full border bg-background/40 px-2 text-xs leading-none text-muted-foreground',
        onClick && 'hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      <span className="size-2 shrink-0 rounded-full" style={{ background: labelHex(label.color) }} />
      {prefix && <span className="text-muted-foreground">{prefix}</span>}
      <span className="truncate">{labelName(label.name, emoji)}</span>
      {remove && <span aria-hidden="true" className="ml-0.5 opacity-70">×</span>}
    </Comp>
  );
}

// EffortBadge shows a review effort: its level and, unless levelOnly, about
// how long it takes; the title says what it counted.
export function EffortBadge({ effort, what, levelOnly, lead = '', className }: { effort: Effort; what: string; levelOnly?: boolean; lead?: string; className?: string }) {
  return (
    <span
      title={lead + effortTitle(effort, what)}
      className={cn('inline-flex h-5 items-center gap-1 rounded-md border bg-muted/50 px-1.5 text-xs tabular-nums', className)}
    >
      <b className={cn('font-semibold', EFFORT_TONE[effort.level])}>{effort.level}</b>
      {!levelOnly && effort.minutes > 0 && <span className="text-muted-foreground">· {effortTime(effort.minutes)}</span>}
    </span>
  );
}

// CIIcon is the mark of the checks of a pull request: the glyph of their
// state in its colour, named to a screen reader and in the title. With no
// checks it is an empty slot of the same width.
export function CIIcon({ ci, className }: { ci?: string; className?: string }) {
  const check = ci ? CHECKS[ci] : undefined;
  if (!check) return <span aria-hidden="true" className={cn('inline-block w-4', className)} />;
  return (
    <span role="img" aria-label={check[0]} title={check[2]} className={cn('inline-block w-4 text-center font-semibold', RESULT_TONE[check[1]], className)}>
      {GLYPHS[check[1]]}
    </span>
  );
}

// StateBadge is a pull request's state: open, draft, merged or closed.
export function StateBadge({ state, className }: { state: string; className?: string }) {
  const s = {
    open: { Icon: CircleDot, text: 'Open', cls: 'border-success/30 bg-success/10 text-success' },
    draft: { Icon: GitPullRequestDraft, text: 'Draft', cls: 'border-border bg-muted text-muted-foreground' },
    merged: { Icon: GitMerge, text: 'Merged', cls: 'border-violet/30 bg-violet/10 text-violet' },
    closed: { Icon: GitPullRequestClosed, text: 'Closed', cls: 'border-danger/30 bg-danger/10 text-danger' },
  }[state] || { Icon: CircleDot, text: state, cls: 'border-border bg-muted text-muted-foreground' };
  return (
    <span className={cn('inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium', s.cls, className)}>
      <s.Icon className="size-3.5" />
      {s.text}
    </span>
  );
}

// LiveDot is the small round status light of the reference look.
export function LiveDot({ tone = 'success', className }: { tone?: 'success' | 'warning' | 'danger' | 'info' | 'muted' | 'violet'; className?: string }) {
  const bg = { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', info: 'bg-info', muted: 'bg-muted-foreground/50', violet: 'bg-violet' }[tone];
  return <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', bg, className)} />;
}

// PRTitle writes a title with its ticket prefix apart, as the list does.
export function PRTitle({ title, className }: { title: string; className?: string }) {
  const { ticket, scope, rest } = titleParts(title);
  return (
    <span className={className}>
      {ticket && (
        <span className="font-normal text-muted-foreground">
          {ticket}
          {scope && <span className="opacity-70">{scope}</span>}:{' '}
        </span>
      )}
      {rest}
    </span>
  );
}
