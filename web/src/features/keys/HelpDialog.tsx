import { Fragment } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useStore } from '@/lib/store';
import { helpOpen } from '../shell/help';
import { COMMANDS, COMPARE_KEYS, KEYS, NATIVE } from './keys';

const keyLabel = (k: string) => k.replace(/^C-/, 'Ctrl-');

function Rows({ title, rows, command = false }: { title: string; rows: [string, string][]; command?: boolean }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([keys, what]) => (
          <Fragment key={keys}>
            <dt className="flex flex-wrap items-start gap-1">
              {(command ? [keys] : keys.split(' ')).map((k) => (
                <Kbd key={k} className="font-mono">
                  {keyLabel(k)}
                </Kbd>
              ))}
            </dt>
            <dd className="text-muted-foreground">{what}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

// HelpDialog lists the keys and the commands, drawn from the tables of
// keys.ts. Escape, q or ? closes it, as a click outside it does.
export function HelpDialog() {
  const open = useStore(helpOpen);
  const keys = (where: string) => KEYS.filter((k) => k[1] === where).map(([k, , what]) => [k, what] as [string, string]);
  return (
    <Dialog open={open} onOpenChange={helpOpen.set}>
      <DialogContent
        className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-3xl"
        onKeyDown={(e) => {
          if (e.key !== 'q' && e.key !== '?') return;
          e.preventDefault();
          helpOpen.set(false);
        }}
      >
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>Keys</DialogTitle>
          <DialogDescription>As in vim: a count before a key repeats it.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <div className="grid gap-6 px-6 py-5 md:grid-cols-2">
            <div className="space-y-6">
              <Rows title="Everywhere" rows={keys('all')} />
            </div>
            <div className="space-y-6">
              <Rows title="Pull request list" rows={keys('list')} />
              <Rows title="Pull request" rows={keys('pr')} />
              <Rows title="In the Compare menu" rows={COMPARE_KEYS} />
              <Rows title="Commands" rows={COMMANDS} command />
              <Rows title="And the browser’s" rows={NATIVE} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
