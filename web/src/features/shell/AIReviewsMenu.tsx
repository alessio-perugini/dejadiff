import { LoaderCircle, Sparkles } from 'lucide-react';
import { useEffect } from 'react';
import { LiveDot, PRTitle } from '@/components/pr-bits';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { aiSays, type AISummary, type AITone, attention } from '@/lib/aireview';
import { ago, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { aiHref, aiKey, aiWanted, pollAIReviews, useAIReviews } from './aireviews';

const TEXT: Record<AITone, string> = { info: 'text-info', violet: 'text-violet', danger: 'text-danger', warning: 'text-warning', muted: '' };

function Progress({ a }: { a: AISummary }) {
  return (
    <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <span className="block h-full rounded-full bg-info transition-[width]" style={{ width: `${a.total ? Math.max(4, (100 * (a.done || 0)) / a.total) : 4}%` }} />
    </span>
  );
}

// AIReviewsMenu follows the AI reviews from any page: its button turns while
// one runs and counts those that ended since you looked, and its menu lists
// the last one of each pull request, a link to it. Before the first one it
// is not there: a review starts from a pull request.
export function AIReviewsMenu() {
  const list = useAIReviews();
  useEffect(() => void pollAIReviews(), []);
  if (!list.length) return null;
  const running = list.filter((a) => a.status === 'running');
  const fresh = list.filter(attention).length;
  const says = [running.length && `${plural(running.length, 'AI review')} running`, fresh && `${fresh} finished since you looked`].filter(Boolean).join(', ');
  const one = running.length === 1 ? running[0] : null;
  return (
    <DropdownMenu onOpenChange={(open) => open && pollAIReviews()}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('relative gap-1.5 px-2 font-normal', running.length > 0 && 'text-info', fresh > 0 && running.length > 0 && 'pr-4')} aria-label={says || 'AI reviews'} title={says || 'AI reviews'}>
          {running.length ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
          {running.length > 0 && (
            <span className="text-xs tabular-nums max-sm:hidden">{one ? (one.total ? `${one.done || 0}/${one.total}` : 'AI') : running.length}</span>
          )}
          {fresh > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-violet px-1 text-[10px] leading-none font-semibold text-background tabular-nums">{fresh}</span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="text-xs text-muted-foreground">AI reviews</DropdownMenuLabel>
        <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
          {list.map((a) => {
            const [text, tone] = aiSays(a);
            return (
              <DropdownMenuItem key={aiKey(a)} asChild className="items-start gap-2.5 py-2">
                <a href={aiHref(a)} onClick={() => aiWanted.set(aiKey(a))}>
                  {a.status === 'running' ? <LoaderCircle className="mt-0.5 size-3.5 animate-spin text-info" />
                    : attention(a) ? <LiveDot tone={tone === 'muted' ? 'violet' : tone} className="mt-1.5 size-2" /> : <span className="mt-1.5 size-2" />}
                  <span className="min-w-0 flex-1">
                    <PRTitle title={a.title} className="line-clamp-2 text-sm leading-snug" />
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      <span className={cn('font-medium', TEXT[tone])}>{text}</span>
                      {' · '}
                      <span className="font-mono">{a.repo}#{a.number}</span>
                      {a.label && ` · ${a.label}`}
                      {a.endedAt && a.status !== 'running' && ` · ${ago(a.endedAt)}`}
                      {a.newer && <span className="text-warning"> · r{a.newer} pushed since</span>}
                    </span>
                    {a.status === 'running' && <Progress a={a} />}
                  </span>
                </a>
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
