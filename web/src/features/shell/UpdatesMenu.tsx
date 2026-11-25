import { Bell } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LiveDot, PRTitle } from '@/components/pr-bits';
import { plural } from '@/lib/format';
import { prHash } from '@/lib/router';
import { cn } from '@/lib/utils';
import { type NotifyState, notifyState, setNotify, type UpdateReason, updateWhy, useUpdates } from './updates';

const TONE: Record<UpdateReason, 'danger' | 'warning' | 'violet' | 'info'> = { review: 'danger', waiting: 'warning', changed: 'violet', updated: 'info' };

const NOTIFY_HINT: Record<NotifyState, string> = {
  on: 'While this page is open and you look elsewhere',
  off: 'While this page is open and you look elsewhere',
  blocked: 'Blocked by the browser: allow them in the site settings',
  unsupported: 'This browser has no desktop notifications',
};

// UpdatesMenu is the bell of the top bar: how many open pull requests have
// something new for you, which ones and why, and the switch of the desktop
// notifications.
export function UpdatesMenu() {
  const updates = useUpdates();
  const [notify, setNotifyState] = useState<NotifyState>(notifyState);
  const n = updates.length;
  return (
    <DropdownMenu onOpenChange={(open) => open && setNotifyState(notifyState())}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label={n ? `Updates: ${plural(n, 'pull request')} with something new` : 'Updates'}
          title={n ? `${plural(n, 'pull request')} with something new for you` : 'Nothing new'}
        >
          <Bell />
          {n > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white tabular-nums">
              {n > 9 ? '9+' : n}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="flex items-baseline justify-between text-xs text-muted-foreground">
          Updates
          {n > 0 && <span className="font-normal tabular-nums">{n}</span>}
        </DropdownMenuLabel>
        {n === 0 ? (
          <p className="px-2 pt-1 pb-3 text-sm text-muted-foreground">
            Nothing new. Reviews asked of you, replies waiting on you and pushes since you last looked show here.
          </p>
        ) : (
          <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
            {updates.map((u) => (
              <DropdownMenuItem key={`${u.owner}/${u.repo}#${u.number}`} asChild className="items-start gap-2.5 py-2">
                <a href={prHash(u)}>
                  <LiveDot tone={TONE[u.reason]} className="mt-1.5 size-2" />
                  <span className="min-w-0 flex-1">
                    <PRTitle title={u.title} className="line-clamp-2 text-sm leading-snug" />
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      <span className={cn(u.reason === 'review' && 'font-medium text-danger', u.reason === 'waiting' && 'font-medium text-warning')}>{updateWhy(u)}</span>
                      {' · '}
                      <span className="font-mono">
                        {u.repo}#{u.number}
                      </span>
                      {' · '}
                      {u.author}
                    </span>
                  </span>
                </a>
              </DropdownMenuItem>
            ))}
          </div>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={notify === 'on'}
          disabled={notify === 'unsupported'}
          onSelect={(e) => {
            e.preventDefault();
            if (notify === 'blocked') return;
            setNotify(notify !== 'on').then(setNotifyState);
          }}
          className="items-start"
        >
          <span className="flex flex-col">
            <span>Desktop notifications</span>
            <span className={cn('text-xs text-muted-foreground', notify === 'blocked' && 'text-warning')}>{NOTIFY_HINT[notify]}</span>
          </span>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
