import { AlarmClock, AlarmClockOff, Check, ChevronDown, Eye, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { api, prPath } from '@/lib/api';
import { approvals } from '@/lib/deps';
import { num, plural } from '@/lib/format';
import { choices, skipped, split } from '@/lib/selection';
import { snooze, snoozes } from '@/lib/snooze';
import { seenState, type Row } from './data';

// SNOOZES are every choice of a Snooze menu, in its order, as a row whose
// checks fail and whose approval is missing offers them.
const SNOOZES = snoozes('FAILURE', 'REVIEW_REQUIRED');

// offers are the keys of the snooze choices a row takes: none before it is
// tracked, as RowSnooze.
const offers = (row: Row) => (row.tracked ? snoozes(row.sum.ci, row.sum.reviewDecision).map(([key]) => key) : []);

// SKIP_WHY says which rows a snooze choice leaves out.
const SKIP_WHY: Record<string, string> = {
  checks: 'whose checks pass or that have none',
  approved: 'that are approved or need no review',
};

// Mark seen changes a row synced to its head (synced) that was not opened
// at it yet (unseen).
const synced = (row: Row) => Boolean(row.tracked?.revisions?.some((r) => r.sha === row.sum.headOid && !r.missing));
const unseen = (row: Row) => seenState(row.tracked, row.sum.headOid, row.sum.forcePushes) !== 'seen';

// BulkBar acts on the rows selected at once: snooze them, unsnooze them,
// mark them seen, as opening each does, or clear the selection. An action
// that does not apply to some of them leaves those out and says how many.
// Each goes through the endpoint of a single pull request, all at once,
// and onDone lists the page again.
export function BulkBar({ owner, repo, rows, onClear, onDone }: {
  owner: string;
  repo: string;
  rows: Row[];
  onClear: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const ref = (row: Row) => ({ owner, repo, number: row.sum.number });

  // run calls act on each row of apply and says what came of it: done, as
  // "Snoozed 3", then what was skipped and what failed.
  const run = async (apply: Row[], done: string, skips: string, act: (row: Row) => Promise<unknown>) => {
    setBusy(true);
    const results = await Promise.allSettled(apply.map(act));
    setBusy(false);
    const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`#${apply[i].sum.number}: ${(r.reason as Error).message}`] : []));
    const ok = apply.length - failed.length;
    if (ok) toast.success(`${done} ${plural(ok, 'pull request')}${skips}`);
    else if (!failed.length) toast(`Nothing to do${skips}`);
    if (failed.length) toast.error(`${plural(failed.length, 'pull request')} failed`, { description: failed.join('\n') });
    onDone();
  };

  const snoozing = choices(rows, SNOOZES.map(([key]) => key), offers);
  const sleeping = split(rows, (row) => row.sum.status === 'snoozed');
  const seeing = split(rows, (row) => synced(row) && unseen(row));
  const notSynced = seeing.skip.filter((row) => !synced(row)).length;
  const approving = approvals(rows, (row) => row.sum, synced);
  const of = (n: number) => (n < rows.length ? `${num(n)} of ${num(rows.length)}` : '');

  return (
    <div
      role="toolbar"
      aria-label="Act on the pull requests selected"
      data-bulk
      className="sticky top-14 z-20 mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border bg-card/95 px-3 py-1.5 text-sm shadow-sm backdrop-blur"
    >
      <span className="mr-1 font-medium tabular-nums">{num(rows.length)} selected</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" data-key="bulk-snooze" disabled={busy || !snoozing.length} title="Snooze them: out of the inbox until their next push, a date, their checks passing or their approval">
            <AlarmClock />
            Snooze
            <ChevronDown className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Snooze: a push wakes each anyway</DropdownMenuLabel>
          {snoozing.map(([key, s]) => {
            const [, text, wake] = SNOOZES.find(([k]) => k === key)!;
            const why = SKIP_WHY[key] || 'not synced yet';
            return (
              <DropdownMenuItem
                key={key}
                data-key={`bulk-snooze-${key}`}
                title={s.skip.length ? `Snoozes ${num(s.apply.length)} of the ${num(rows.length)}; skips ${num(s.skip.length)} ${why}` : undefined}
                onSelect={() => {
                  const at = wake();
                  run(s.apply, 'Snoozed', skipped(s.skip.length, why), (row) => snooze(ref(row), row.sum.headOid, at));
                }}
              >
                <span className="flex-1">{text}</span>
                {s.skip.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{of(s.apply.length)}</span>}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        variant="ghost"
        size="sm"
        data-key="bulk-unsnooze"
        disabled={busy || !sleeping.apply.length}
        title={sleeping.apply.length ? 'Put them back in their sections' : 'None of them is snoozed'}
        onClick={() => run(sleeping.apply, 'Unsnoozed', skipped(sleeping.skip.length, 'not snoozed'), (row) => snooze(ref(row), ''))}
      >
        <AlarmClockOff />
        Unsnooze
        {sleeping.apply.length > 0 && sleeping.skip.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{of(sleeping.apply.length)}</span>}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        data-key="bulk-seen"
        disabled={busy || !seeing.apply.length}
        title={seeing.apply.length ? 'Mark them seen at their latest push, as opening each does: Updated since you looked and Not opened yet let them go' : 'Every one is seen at its latest push already, or not synced yet'}
        onClick={() => run(seeing.apply, 'Marked seen', skipped(seeing.skip.length - notSynced, 'already seen') + skipped(notSynced, 'not synced yet'),
          (row) => api(`${prPath(ref(row))}/seen`, { method: 'POST', body: { head: row.sum.headOid, forcePushes: row.sum.forcePushes } }))}
      >
        <Eye />
        Mark seen
        {seeing.apply.length > 0 && seeing.skip.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{of(seeing.apply.length)}</span>}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        data-key="bulk-approve"
        disabled={busy || !approving.apply.length}
        title={approving.apply.length ? 'Approve on GitHub the ones a bot opened whose checks pass'
          : 'None of them was opened by a bot with its checks passing and synced at its head'}
        onClick={() => {
          const n = approving.apply.length;
          const them = n === 1 ? ['It was', 'its'] : ['They were', 'their'];
          if (!confirm(`Approve ${plural(n, 'pull request')} on GitHub? ${them[0]} opened by a bot and ${them[1]} checks pass.`
            + (approving.skips ? `\n\nThe others are left out${approving.skips}.` : ''))) return;
          run(approving.apply, 'Approved', approving.skips, (row) => api(`${prPath(ref(row))}/review/submit`, {
            method: 'POST',
            body: { event: 'APPROVE', body: '', drafts: [], head: row.sum.headOid },
          }));
        }}
      >
        <Check />
        Approve
        {approving.apply.length > 0 && approving.skip.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{of(approving.apply.length)}</span>}
      </Button>
      <Button variant="ghost" size="sm" data-key="bulk-clear" className="ml-auto text-muted-foreground" title="Select none (Esc)" onClick={onClear}>
        <X />
        Clear
      </Button>
    </div>
  );
}
