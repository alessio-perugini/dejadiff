import { AlarmClock, ArrowRight, ChevronRight, Layers, LoaderCircle, MessageSquare, MessageSquareReply, Sparkles } from 'lucide-react';
import { type MouseEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { GitHubAvatar } from '@/components/avatar';
import { CIIcon, EffortBadge, JiraChips, LabelChip, LiveDot, MergeChips, PRTitle } from '@/components/pr-bits';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { aiHref, aiKey, aiWanted, useAIReviews } from '@/features/shell/aireviews';
import { aiSays, type AITone } from '@/lib/aireview';
import { api, prPath } from '@/lib/api';
import { blockerLine, type FailedCheck, firstFailed } from '@/lib/blocker';
import { NO_ESTIMATE, sinceHolds } from '@/lib/effort';
import { askLanding } from '@/lib/landing';
import { num, plural, shortAge, when } from '@/lib/format';
import { usePref } from '@/lib/prefs';
import { prHash } from '@/lib/router';
import { labelName, useEmoji } from '@/lib/server-info';
import { coverage } from '@/lib/selection';
import { snooze, snoozes, type Wake, wakes } from '@/lib/snooze';
import type { Label, PR, Revision } from '@/lib/types';
import { cn } from '@/lib/utils';

// SECTION_TINT is the badge of a section's count, in its status's colour.
const SECTION_TINT: Record<string, [string, string]> = {
  success: ['bg-success/[0.06]', 'bg-success/15 text-success'],
  warning: ['bg-warning/[0.06]', 'bg-warning/15 text-warning'],
  danger: ['bg-danger/[0.06]', 'bg-danger/15 text-danger'],
  info: ['bg-info/[0.06]', 'bg-info/15 text-info'],
  violet: ['bg-violet/[0.06]', 'bg-violet/15 text-violet'],
  muted: ['bg-muted/30', 'bg-muted text-muted-foreground'],
};
import { listFocus, type ListPage, type OpenRow, opensTo, reviewTime, type Row, seenState, seenTitle } from './data';
import {
  effortSort,
  type Filters,
  foldedStatuses,
  grouped,
  listHash,
  narrowing,
  shownStatuses,
  STATUS_NAME,
  STATUS_TONE,
  statusEmpty,
  statusWhy,
  UNREAD,
} from './filters';

// The columns of a row, the same in every section so they line up down the
// page: your review, the pull request, its counters, effort, size, age.
export const ROW_GRID = 'grid grid-cols-[20px_minmax(0,1fr)_auto] md:grid-cols-[24px_minmax(0,1fr)_120px_56px_112px_48px] items-center gap-x-3';

// REVIEW_MARKS are the shapes of ReviewMark: a filled circle with a tick
// for a review of the head, its outline for a review of an earlier
// revision, an empty ring for none.
const REVIEW_MARKS = {
  done: (
    <>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="M4.75 8.25l2.25 2.25 4.25-4.5" fill="none" stroke="var(--background)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  stale: (
    <>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 8.25l2 2 4-4.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  none: <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.25" />,
};
const MARK_TONE = { done: 'text-success', stale: 'text-info', none: 'text-muted-foreground/45' };

// ReviewMark tells, at the start of a row, whether you reviewed the pull
// request: at its head, at an earlier revision (pushed to since), or not at
// all. Your review is the revision marked reviewed in dejadiff or the commit
// of your latest review on GitHub that approved or requested changes, the
// later of them. A pull request of yours, which you do not review, has none.
function ReviewMark({ sum, tracked }: { sum: OpenRow; tracked: PR | null }) {
  if (sum.status === 'mine') return <span role="img" aria-label="Your pull request" title="Your pull request" className="size-4" />;
  const revs = tracked?.revisions || [];
  const at = (sha: string) => revs.findLastIndex((r) => r.sha === sha && !r.missing);
  const marks = [tracked?.reviewed, sum.review].filter(Boolean) as string[];
  const mark = marks.sort((a, b) => at(b) - at(a))[0];
  const rev = mark ? revs[at(mark)] : undefined;
  const [kind, text] = !mark ? (['none', 'You have not reviewed it'] as const)
    : mark === sum.headOid ? (['done', `You reviewed it${rev ? ` at r${rev.n}` : ''}, its latest revision`] as const)
      : (['stale', `You reviewed ${rev ? `r${rev.n}` : 'an earlier revision'}; it was pushed to since`] as const);
  return (
    <span role="img" aria-label={text} title={text} className={cn('inline-flex size-4', MARK_TONE[kind])}>
      <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4">{REVIEW_MARKS[kind]}</svg>
    </span>
  );
}

// ROW_LABELS is how many labels a row shows; the others wait in a menu.
const ROW_LABELS = 3;

// RowLabels shows a row's labels, each a filter: the first ROW_LABELS, then,
// when there are more, a "+N" button whose menu lists them all, so the ones
// the line would cut are a click away. As the labels on the line, it is no
// stop for Tab: Label ▾ reaches them.
function RowLabels({ sum, labels, onLabel }: { sum: OpenRow; labels: Label[]; onLabel: (name: string) => void }) {
  const emoji = useEmoji();
  const chip = (l: Label) => (
    <LabelChip key={l.name} label={l} title={`Filter by ${labelName(l.name, emoji)}`} className="h-[18px] px-1.5 text-[11px]" onClick={(e) => {
      e.stopPropagation();
      onLabel(l.name);
    }} />
  );
  if (labels.length <= ROW_LABELS) return <>{labels.map(chip)}</>;
  const rest = labels.length - ROW_LABELS;
  const title = `${plural(labels.length, 'label')}: ${labels.map((l) => labelName(l.name, emoji)).join(', ')}`;
  return (
    <>
      {labels.slice(0, ROW_LABELS).map(chip)}
      <DropdownMenu>
        <DropdownMenuTrigger
          tabIndex={-1}
          data-key={`labels:#${sum.number}`}
          title={`${title}. Click for all of them`}
          aria-label={`${plural(rest, 'more label')}, ${title}`}
          className="h-[18px] rounded-full border px-1.5 text-[11px] text-muted-foreground hover:bg-accent"
          onClick={(e) => e.stopPropagation()}
        >
          +{rest}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{plural(labels.length, 'label')}: click one to filter by it</DropdownMenuLabel>
          {labels.map((l) => (
            <DropdownMenuItem key={l.name} title={`Filter by ${labelName(l.name, emoji)}`} onSelect={() => onLabel(l.name)}>
              <LabelChip label={l} className="border-transparent bg-transparent px-0" />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

// StackMenu is where a row stands in its stack, as "3/6" from the bottom, a
// menu that lists the pull requests of the stack, top first, as stacks are
// drawn, each a link to it; the row's own is marked.
function StackMenu({ owner, repo, sum }: { owner: string; repo: string; sum: OpenRow }) {
  const stack = sum.stack || [];
  const at = stack.findIndex((m) => m.number === sum.number) + 1;
  if (at < 1) return null;
  const title = [`Stacked: ${at} of ${stack.length} from the bottom`, (sum.stackedOn ?? 0) > 0 && `based on the branch of #${sum.stackedOn}`]
    .filter(Boolean).join(', ');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-key={`stack:#${sum.number}`}
        title={`${title}. Click for its pull requests`}
        aria-label={title}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
        onClick={(e) => e.stopPropagation()}
      >
        <Layers className="size-3.5" />
        <span aria-hidden="true">{at}/{stack.length}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Stack of {plural(stack.length, 'pull request')}, top first</DropdownMenuLabel>
        {stack.map((m, i) => ({ m, i })).reverse().map(({ m, i }) => {
          const here = m.number === sum.number;
          return (
            <DropdownMenuItem key={m.number} asChild className={cn(here && 'bg-accent/70')}>
              <a href={prHash({ owner, repo, number: m.number })} aria-current={here ? 'page' : undefined}>
                <span className="w-4 text-center text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                <PRTitle title={m.title || `#${m.number}`} className={cn('min-w-0 flex-1 truncate', here && 'font-medium')} />
                {m.draft && <span className="text-xs text-muted-foreground">draft</span>}
                <span className="font-mono text-xs text-muted-foreground">#{m.number}</span>
              </a>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// RowIcons are the counters of a row before its checks, each in a slot of
// its own width so they line up down the list: the review threads not
// resolved yet, then where it stands in its stack, then the checks.
function RowIcons({ owner, repo, sum }: { owner: string; repo: string; sum: OpenRow }) {
  const n = sum.unresolved || 0;
  const threads = `${plural(n, 'review thread')} not resolved`;
  return (
    <span className="flex items-center justify-end gap-1">
      <span className="w-11 text-right">
        {n > 0 && (
          <span role="img" aria-label={threads} title={threads} className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <MessageSquare className="size-3.5" />
            <span aria-hidden="true">{num(n)}</span>
          </span>
        )}
      </span>
      <span className="w-12 text-right">
        <StackMenu owner={owner} repo={repo} sum={sum} />
      </span>
      <CIIcon ci={sum.ci} />
    </span>
  );
}

// WaitingBadge counts the review threads waiting on your reply, as the
// Your turn filter of Conversations tells them, in its amber.
function WaitingBadge({ n }: { n: number }) {
  if (!n) return null;
  const why = `${plural(n, 'thread')} ${n === 1 ? 'waits' : 'wait'} on your reply`;
  return (
    <span role="img" aria-label={why} title={why} className="inline-flex items-center gap-1 font-medium text-warning tabular-nums">
      <MessageSquareReply className="size-3.5" />
      <span aria-hidden="true">{num(n)}</span>
    </span>
  );
}

// AIChip says how the AI review of a pull request goes while it runs, has
// findings that wait for you or ended badly, as a link to it: one with
// nothing left to do is not the list's to tell.
const AI_CHIP: Partial<Record<AITone, string>> = {
  info: 'border-info/30 bg-info/10 text-info',
  violet: 'border-violet/30 bg-violet/10 text-violet',
  danger: 'border-danger/30 bg-danger/10 text-danger',
  warning: 'border-warning/40 bg-warning/10 text-warning',
};
function AIChip({ owner, repo, number }: { owner: string; repo: string; number: number }) {
  const key = aiKey({ owner, repo, number });
  const a = useAIReviews().find((x) => aiKey(x) === key);
  if (!a) return null;
  const [says, tone] = aiSays(a);
  const text = a.status === 'running' ? `AI reviewing${a.total ? ` ${a.done || 0}/${a.total}` : ''}`
    : a.open ? `AI: ${plural(a.open, 'finding')}` : a.status === 'done' ? (a.seen ? '' : 'AI: no findings') : `AI review ${a.status}`;
  if (!text || a.status === 'cancelled') return null;
  return (
    <a
      href={aiHref(a)}
      tabIndex={-1}
      onClick={() => aiWanted.set(key)}
      title={`AI review of ${a.label || 'its diff'}: ${says}${a.newer ? `. r${a.newer} was pushed since` : ''}`}
      className={cn('inline-flex h-[18px] shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium tabular-nums hover:underline', AI_CHIP[tone] || 'border-border bg-muted')}
    >
      {a.status === 'running' ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : <Sparkles className="size-3" aria-hidden="true" />}
      {text}
    </a>
  );
}

// IdleChip marks a pull request gone quiet, as the server tells it (stale),
// with the days since its last activity, the date in its tooltip.
function IdleChip({ at }: { at: string }) {
  const days = Math.floor((Date.now() - Date.parse(at)) / 86400000);
  if (!(days >= 0)) return null;
  return (
    <span title={`No activity since ${when(at)}`} className="inline-flex h-[18px] shrink-0 items-center rounded border border-border bg-muted px-1.5 text-[11px] font-medium tabular-nums">
      idle {days}d
    </span>
  );
}

// SyncNote is what the line under a row's title says of its sync, when
// there is anything to say: that it is syncing or that its sync failed.
function SyncNote({ tracked, sync }: { tracked: PR | null; sync: Row['sync'] }) {
  if (sync === 'syncing') return <span className="animate-pulse text-info">syncing</span>;
  const failed = (sync && typeof sync === 'object' && sync.error) || tracked?.syncError;
  return failed ? <span className="text-danger" title={failed}>sync failed</span> : null;
}

// AskedAge is how long ago GitHub last asked the review a row waits for,
// yours or your team's, the date in its tooltip: after "asks @team" just
// the time, alone "asked 3d ago".
function AskedAge({ asks, at, shortText }: { asks: string; at: string; shortText: boolean }) {
  const age = shortAge(at);
  const ago = age === 'now' ? 'just now' : `${age} ago`;
  return (
    <span title={`GitHub asked ${asks === 'me' ? 'your review' : `the review of @${asks}`} on ${when(at)}`} className="tabular-nums">
      {shortText ? ago : `asked ${ago}`}
    </span>
  );
}

// useFailedCheck is the first failing check of the head of a row of yours
// whose checks fail, which the server lists for a tracked pull request
// only; null until then, and for any other row.
function useFailedCheck(owner: string, repo: string, sum: OpenRow, tracked: PR | null) {
  const key = sum.blocker?.kind === 'failing' && tracked ? `${sum.number}@${sum.headOid}` : '';
  const [got, setGot] = useState<{ key: string; check: FailedCheck | null }>({ key: '', check: null });
  useEffect(() => {
    if (!key) return;
    let live = true;
    api<{ checks: { name: string; url?: string; result: string }[] }>(`${prPath({ owner, repo, number: sum.number })}/checks`)
      .then((r) => live && setGot({ key, check: firstFailed(r.checks || []) }), () => {});
    return () => {
      live = false;
    };
  }, [owner, repo, sum.number, key]);
  return got.key === key ? got.check : null;
}

// NEXT_TONE colours the line of what blocks a pull request of yours.
const NEXT_TONE = { danger: 'text-danger', warning: 'text-warning', success: 'text-success', muted: 'text-muted-foreground' };

// BlockerActions end the line of a pull request of yours: Merge on one ready
// to merge, through the action dialog, which reads the merge state itself
// and offers auto-merge when GitHub still waits on something. A conflicting
// one gets nothing: GitHub cannot update a branch that conflicts, the author
// resolves it locally.
function BlockerActions({ sum, o }: { sum: OpenRow; tracked: PR | null; o: RowOptions }) {
  if (sum.blocker?.kind !== 'ready' || !sum.headOid) return null;
  return (
    <button
      type="button"
      data-key={`merge:#${sum.number}`}
      title="Merge it on GitHub, after a confirmation"
      onClick={(e) => {
        e.stopPropagation();
        askLanding({ kind: 'merge', pr: { owner: o.owner, repo: o.repo, number: sum.number }, head: sum.headOid, done: o.onSnoozed });
      }}
      className="ml-1 shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-highlight-text hover:bg-accent"
    >
      Merge…
    </button>
  );
}

// BlockerLine says, under the title of a row of yours, what comes next for
// it, in the tone of who it waits on: you in colour, others muted. Failing
// checks end with the first that fails, linked to its log, once the server
// listed them. The line is no stop for Tab, as the one above it.
function BlockerLine({ sum, tracked, o }: { sum: OpenRow; tracked: PR | null; o: RowOptions }) {
  const failed = useFailedCheck(o.owner, o.repo, sum, tracked);
  if (!sum.blocker) return null;
  const line = blockerLine(sum.blocker, sum.waiting || 0, failed);
  return (
    <div data-blocker={sum.blocker.kind} className={cn('mt-0.5 flex h-[18px] min-w-0 items-center gap-1 overflow-hidden text-xs whitespace-nowrap', NEXT_TONE[line.tone])}>
      <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
      <span title={line.title} className={cn(line.yours && 'font-medium')}>{line.text}</span>
      {line.check && (line.check.url
        ? (
            <a href={line.check.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} title={line.title} className="min-w-0 truncate font-medium hover:underline">
              {line.check.name}
              <span aria-hidden="true"> ↗</span>
            </a>
          )
        : <span className="min-w-0 truncate font-medium">{line.check.name}</span>)}
      <BlockerActions sum={sum} tracked={tracked} o={o} />
    </div>
  );
}

// RowSnooze ends the title of a tracked row: on a snoozed one Unsnooze, on
// any other a Snooze menu that shows while the pointer is over the row or
// the focus on it. Either changes the list, which onSnoozed reloads.
function RowSnooze({ sum, tracked, o }: { sum: OpenRow; tracked: PR | null; o: RowOptions }) {
  if (!tracked) return null;
  const set = (head: string, wake?: Wake) =>
    snooze({ owner: o.owner, repo: o.repo, number: sum.number }, head, wake).then(o.onSnoozed, (err: Error) => toast.error(err.message));
  if (sum.status === 'snoozed') {
    return (
      <button
        type="button"
        data-key={`unsnooze:#${sum.number}`}
        title="Put it back in its section"
        onClick={() => set('')}
        className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-highlight-text hover:bg-accent"
      >
        Unsnooze
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-key={`snooze:#${sum.number}`}
        title="Snooze: out of the inbox until its next push, a date, its checks passing or its approval"
        aria-label={`Snooze #${sum.number}`}
        className="shrink-0 rounded-md p-1 text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 max-md:hidden"
      >
        <AlarmClock className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Snooze: a push wakes it anyway</DropdownMenuLabel>
        {snoozes(sum.ci, sum.reviewDecision).map(([key, text, wake]) => (
          <DropdownMenuItem key={key} data-key={`snooze-${key}`} onSelect={() => set(sum.headOid, wake())}>{text}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const lines = (n: number) => `${num(n)} ${n === 1 ? 'line' : 'lines'}`;

// SizeText is the size of a revision without its generated files, which its
// title counts apart; all of it while the revision has no estimate.
function SizeText({ r }: { r: Revision & { additions?: number; deletions?: number; files?: number } }) {
  const e = r.effort;
  const all = `All told +${num(r.additions || 0)} −${num(r.deletions || 0)} in ${plural(r.files || 0, 'file')}`;
  const [add, del] = e ? [e.additions, e.deletions + (e.deletedLines || 0)] : [r.additions || 0, r.deletions || 0];
  const generated = e?.generated || 0;
  return (
    <span className="font-mono text-xs tabular-nums" title={all + (generated > 0 ? `, ${plural(generated, 'generated file')} with ${lines(e!.generatedLines || 0)} among them` : '')}>
      <span className={add ? 'text-success' : 'text-muted-foreground/50'}>+{num(add)}</span>{' '}
      <span className={del ? 'text-danger' : 'text-muted-foreground/50'}>−{num(del)}</span>
    </span>
  );
}

const dash = (title?: string) => <span className="text-muted-foreground/60" title={title}>—</span>;

// EffortCell is the review effort of a row: of its latest revision or, with
// sinceOn, of what is left since your review.
function EffortCell({ sum, tracked, sinceOn, unread }: { sum: OpenRow; tracked: PR | null; sinceOn: boolean; unread: boolean }) {
  // A tinted badge of the level's colour; on a row that no longer waits for
  // you it steps back.
  const cls = cn('min-w-8 justify-center', !unread && 'opacity-55 saturate-50');
  if (sinceOn && tracked?.reviewed) {
    if (tracked.reviewed === sum.headOid) return dash('Nothing left since your review');
    if (sinceHolds(tracked)) return <EffortBadge effort={tracked.sinceReview!} what="what changed since your review" lead="Left since your review: " levelOnly className={cls} />;
  }
  const sized = (tracked?.revisions || []).findLast((r) => !r.missing);
  if (!sized?.effort?.level) return dash(sized ? NO_ESTIMATE : undefined);
  return <EffortBadge effort={sized.effort} what={`r${sized.n} against its base`} levelOnly className={cls} />;
}

export interface RowOptions {
  owner: string;
  repo: string;
  sinceOn: boolean;
  onLabel: (name: string) => void;
  kept: Set<string>;
  flat: boolean;
  onSnoozed: () => void;
  // sel are the rows selected, selecting whether any is, and onPick
  // toggles a row, shift for a Shift-click.
  sel: ReadonlySet<number>;
  selecting: boolean;
  onPick: (n: number, shift: boolean) => void;
}

// RowCheck selects a row, in the place of its review mark: it shows while
// the pointer is over the row or the focus on it, and on every row while
// any is selected. It is no stop for Tab: x selects the row with the focus.
function RowCheck({ sum, tracked, o }: { sum: OpenRow; tracked: PR | null; o: RowOptions }) {
  const on = o.sel.has(sum.number);
  const shown = o.selecting || on;
  return (
    <span className="relative inline-flex size-4">
      <span className={cn('inline-flex', shown ? 'invisible' : 'group-hover/row:invisible group-focus-within/row:invisible')}>
        <ReviewMark sum={sum} tracked={tracked} />
      </span>
      <Checkbox
        tabIndex={-1}
        checked={on}
        data-key={`select:#${sum.number}`}
        aria-label={`Select #${sum.number}`}
        title="Select it (x); Shift-click selects the rows up to the one picked last"
        onMouseDown={(e) => e.shiftKey && e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          o.onPick(sum.number, e.shiftKey);
        }}
        className={cn('absolute inset-0 bg-background', !shown && 'invisible group-hover/row:visible group-focus-within/row:visible')}
      />
    </span>
  );
}

// InboxRow is a row of the list. Its section stays the one the server
// said; a pull request opened since only takes the mark of the one it
// moves to, until the list moves it. It leaves out the labels the list is
// filtered by, kept, which every row would repeat.
function InboxRow({ row: { sum, tracked, sync, seenNow }, o }: { row: Row; o: RowOptions }) {
  const picked = o.sel.has(sum.number);
  const href = prHash({ owner: o.owner, repo: o.repo, number: sum.number });
  const glyph = (seenNow && opensTo(sum, tracked)) || sum.status;
  const unread = UNREAD.has(glyph);
  const sized = (tracked?.revisions || []).findLast((r) => !r.missing);
  const latest = tracked?.revisions?.at(-1);
  const statusLine = tracked?.reviewed && tracked.reviewed !== sum.headOid ? 'Pushed after the revision you marked reviewed'
    : seenTitle(tracked, seenState(tracked, sum.headOid, sum.forcePushes));
  const asksWhy = sum.asks && (sum.asks === 'me' ? 'GitHub waits for your review' : `GitHub waits for a review of @${sum.asks}, a team you are in`);
  const asksShown = sum.asks && !(sum.asks === 'me' && glyph === 'review');
  // A click on the row opens it, unless it lands on a control or selects text.
  const onClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button, [role="menu"], [data-slot="dropdown-menu-trigger"]') || String(getSelection())) return;
    // Shift on a row picks the rows up to it, as on its checkbox.
    if (e.shiftKey && o.selecting) {
      o.onPick(sum.number, true);
      return;
    }
    location.hash = href;
  };
  return (
    <div
      onClick={onClick}
      data-row={sum.number}
      data-opens={opensTo(sum, tracked) || undefined}
      data-selected={picked || undefined}
      className={cn(
        ROW_GRID,
        'group/row cursor-pointer border-t px-4 py-2.5 transition-colors first:border-t-0 hover:bg-accent/40 has-[a.inbox-title:focus-visible]:bg-accent/60',
        picked && 'bg-highlight/10',
      )}
    >
      <RowCheck sum={sum} tracked={tracked} o={o} />
      <div className="flex min-w-0 items-center gap-3">
        <GitHubAvatar login={sum.author} size={28} className="max-sm:hidden" />
        <div className="min-w-0 flex-1">
          <a
            href={href}
            data-nav-item
            data-key={`#${sum.number}`}
            title={[sum.title, `${STATUS_NAME[glyph]}: ${statusLine}`, asksWhy].filter(Boolean).join('\n')}
            onFocus={(e) => {
              const rows = [...document.querySelectorAll('[data-inbox] a.inbox-title')];
              listFocus.lastRow = href;
              listFocus.lastRowIndex = Math.max(0, rows.indexOf(e.currentTarget));
              listFocus.lastRowOpens = opensTo(sum, tracked);
            }}
            className={cn(
              'inbox-title block text-sm outline-none focus-visible:underline md:truncate',
              unread ? 'font-semibold text-foreground' : 'text-muted-foreground',
            )}
          >
            <PRTitle title={sum.title} />
          </a>
          {/* The line under the title is clipped whole at its end. Its links
              are no stops for Tab: Label ▾ and the stack menu reach them. */}
          <div className="mt-0.5 flex h-[18px] min-w-0 items-center gap-x-2 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
            <span title={`Opened by ${sum.author || 'ghost'}`} className={cn(unread && 'text-foreground/75')}>{sum.author || 'ghost'}</span>
            <span className="font-mono">#{sum.number}</span>
            <JiraChips links={sum.jira} tabIndex={-1} />
            <SyncNote tracked={tracked} sync={sync} />
            {sum.status === 'snoozed' && tracked?.snooze && <span title={STATUS_NAME.snoozed}>snoozed {wakes(tracked.snooze)}</span>}
            {asksShown && (
              <span title={asksWhy || undefined} className={cn(sum.asks === 'me' && 'font-medium text-danger')}>
                {sum.asks === 'me' ? 'asks you' : `asks @${sum.asks!.split('/').pop()}`}
              </span>
            )}
            {sum.asks && sum.askedAt && <AskedAge asks={sum.asks} at={sum.askedAt} shortText={Boolean(asksShown)} />}
            <AIChip owner={o.owner} repo={o.repo} number={sum.number} />
            <MergeChips decision={sum.reviewDecision} mergeable={sum.mergeable} />
            <WaitingBadge n={sum.waiting || 0} />
            {sum.stale && <IdleChip at={sum.updatedAt} />}
            {/* A draft says so after its number, where neither its section
                nor its mark does. */}
            {sum.draft && glyph !== 'draft' && (o.flat || sum.status === 'mine') && <span>draft</span>}
            <RowLabels sum={sum} labels={(sum.labels || []).filter((l) => !o.kept.has(l.name.toLowerCase()))} onLabel={o.onLabel} />
          </div>
          <BlockerLine sum={sum} tracked={tracked} o={o} />
        </div>
        <RowSnooze sum={sum} tracked={tracked} o={o} />
      </div>
      <span className="max-md:hidden">
        <RowIcons owner={o.owner} repo={o.repo} sum={sum} />
      </span>
      <span className="text-center max-md:hidden">
        <EffortCell sum={sum} tracked={tracked} sinceOn={o.sinceOn} unread={unread} />
      </span>
      <span className="text-right max-md:hidden">{sized ? <SizeText r={sized} /> : dash()}</span>
      <span
        className="text-right text-xs text-muted-foreground tabular-nums"
        title={[`Updated ${when(sum.updatedAt)}`, latest?.at && `last push ${when(latest.at)}`, tracked?.syncedAt && `synced ${when(tracked.syncedAt)}`]
          .filter(Boolean).join(' · ')}
      >
        <span className="md:hidden">
          <CIIcon ci={sum.ci} className="mr-1.5" />
        </span>
        {shortAge(sum.updatedAt)}
      </span>
    </div>
  );
}

// ColumnHeads names the columns over the first card, after the checkbox
// that selects every row shown, or none.
export function ColumnHeads({ all, onAll }: { all?: 'none' | 'some' | 'all'; onAll?: () => void }) {
  return (
    <div className={cn(ROW_GRID, 'px-4 pb-1.5 text-[11px] font-medium tracking-wide text-muted-foreground/80 uppercase max-md:hidden')}>
      <span className="inline-flex">
        {onAll && (
          <Checkbox
            checked={all === 'all' ? true : all === 'some' ? 'indeterminate' : false}
            data-key="select-all"
            aria-label={all === 'all' ? 'Select none' : 'Select every row shown'}
            title={all === 'all' ? 'Select none (Esc)' : 'Select every row shown'}
            onClick={(e) => {
              e.preventDefault();
              onAll();
            }}
          />
        )}
      </span>
      <span aria-hidden="true">Pull request</span>
      <span />
      <span aria-hidden="true" className="text-center">Effort</span>
      <span aria-hidden="true" className="text-right">Size</span>
      <span aria-hidden="true" className="text-right">Updated</span>
    </div>
  );
}

// shownRows are the rows a page of the list draws, in their order: by the
// sort, or in sections, the rows of the sections shown and open.
export function shownRows(page: ListPage, f: Filters): Row[] {
  const rows = [...page.rows.values()];
  if (!grouped(f)) return rows;
  const folded = foldedStatuses(f);
  const counts = page.data.counts || {};
  return shownStatuses(f).filter((s) => counts[s] && !folded.has(s)).flatMap((s) => rows.filter((row) => row.sum.status === s));
}

// InboxTable lays out a page of the list. Grouped by status, with two
// sections shown or more, each section that has pull requests comes as a
// card under its header, in section order, its first rows and, when it has
// more, a link to it alone; a folded one is its header alone. Else the rows
// come in the sort's order, in one card. Every row keeps its glyph.
export function InboxTable({ owner, repo, page, f, me, meError, onLabel, onFold, onSnoozed, sel, onPick, onAll }: {
  owner: string;
  repo: string;
  page: ListPage;
  f: Filters;
  me: string;
  meError: string;
  onLabel: (name: string) => void;
  onFold: (status: string) => void;
  onSnoozed: () => void;
  sel: ReadonlySet<number>;
  onPick: (n: number, shift: boolean) => void;
  onAll: () => void;
}) {
  const flat = usePref('flat');
  usePref('folded');
  const { data } = page;
  const rows = [...page.rows.values()];
  const counts = data.counts || {};
  const shown = shownStatuses(f);
  const folded = foldedStatuses(f);
  const sections = grouped(f);
  const foldedLeft = sections && shown.some((s) => folded.has(s) && counts[s] > 0);
  if (!rows.length && !foldedLeft) {
    let text = 'No open pull request matches these filters.';
    if (data.open === 0) text = `No open pull requests in ${owner}/${repo}.`;
    else if (f.statuses.join() === 'mine' && !me) text = `Who you are on GitHub is not known, so dejadiff cannot tell your pull requests: ${meError || 'GitHub has not said yet'}`;
    else if (f.statuses.length === 1 && !narrowing({ ...f, statuses: [] })) text = statusEmpty(f.statuses[0]);
    return <div className="rounded-xl border border-dashed bg-card/50 px-6 py-14 text-center text-sm text-muted-foreground">{text}</div>;
  }
  const o: RowOptions = {
    owner,
    repo,
    sinceOn: f.sinceReview && (f.effort.length > 0 || effortSort(f)),
    onLabel,
    // The filters match a label in any case, as GitHub does: so do the rows.
    kept: new Set(f.labels.map((l) => l.toLowerCase())),
    flat,
    onSnoozed,
    sel,
    selecting: sel.size > 0,
    onPick,
  };
  const all = coverage(sel, shownRows(page, f).map((r) => r.sum.number));
  if (!sections) {
    return (
      <div data-inbox>
        <ColumnHeads all={all} onAll={onAll} />
        <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
          {rows.map((row) => <InboxRow key={row.sum.number} row={row} o={o} />)}
        </div>
      </div>
    );
  }
  return (
    <div data-inbox className="space-y-3">
      <ColumnHeads all={all} onAll={onAll} />
      {shown.filter((s) => counts[s]).map((s) => {
        const open = !folded.has(s);
        const mine = open ? rows.filter((row) => row.sum.status === s) : [];
        const why = statusWhy(s, me);
        const time = reviewTime(data, [s]);
        return (
          <section
            key={s}
            data-status={s}
            data-fold-item
            aria-expanded={open}
            className="overflow-hidden rounded-xl border bg-card shadow-xs"
          >
            <div
              className={cn('flex items-center gap-2.5 px-3 py-2', open ? 'border-b bg-muted/40' : 'cursor-pointer hover:bg-accent/40')}
              onClick={open ? undefined : () => onFold(s)}
            >
              <button
                type="button"
                data-key={`sec:${s}`}
                data-fold-toggle
                aria-expanded={open}
                aria-label={`${open ? 'Fold' : 'Unfold'} ${STATUS_NAME[s]}, ${num(counts[s] || 0)}${time ? `, ${time.text}` : ''}`}
                title="Fold or unfold this section (za)"
                onClick={(e) => {
                  e.stopPropagation();
                  onFold(s);
                }}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />
              </button>
              <LiveDot tone={STATUS_TONE[s]} className="size-2" />
              <h2 className="text-sm font-semibold" title={why[0].toUpperCase() + why.slice(1)}>{STATUS_NAME[s]}</h2>
              <span className={cn('rounded-full px-1.5 text-xs font-medium tabular-nums', counts[s] ? SECTION_TINT[STATUS_TONE[s]]?.[1] : 'bg-muted text-muted-foreground')}>{num(counts[s] || 0)}</span>
              {time && <span data-time className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground" title={time.title}>{time.text}</span>}
              <span aria-hidden="true" className="truncate text-xs text-muted-foreground max-sm:hidden">{why}</span>
            </div>
            {open && mine.map((row) => <InboxRow key={row.sum.number} row={row} o={o} />)}
            {open && counts[s] > mine.length && (
              <a href={listHash(owner, repo, { ...f, statuses: [s] }, 1)} data-key={`more:${s}`} className="block border-t px-4 py-2 pl-[52px] text-xs text-highlight-text hover:underline">
                Show all {num(counts[s])} in {STATUS_NAME[s]} <span aria-hidden="true">→</span>
              </a>
            )}
          </section>
        );
      })}
    </div>
  );
}
