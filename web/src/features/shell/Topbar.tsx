import { ChevronsUpDown, Keyboard, Search } from 'lucide-react';
import { Fragment } from 'react';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { openPalette } from './CommandPalette';
import { openHelp } from './help';
import { type Crumb, useCrumbsValue, useHeaderActionsValue } from './slots';
import { ThemeMenu } from './ThemeMenu';
import { useUpdates } from './updates';

// Topbar is the bar on top of every page: the sidebar's toggle, where you
// are, what the page adds, the updates, the palette, the keys and the theme.
export function Topbar() {
  const crumbs = useCrumbsValue();
  const actions = useHeaderActionsValue();
  const updates = useUpdates();
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <SidebarTrigger className="text-muted-foreground" />
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <BreadcrumbSeparator className="text-muted-foreground/50">/</BreadcrumbSeparator>}
              <BreadcrumbItem className="min-w-0">
                <CrumbView crumb={c} last={i === crumbs.length - 1} />
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {actions}
        {updates > 0 && (
          <a
            href="#/"
            title={`${plural(updates, 'pull request')} pushed to since you last opened ${updates === 1 ? 'it' : 'them'}`}
            className="hidden h-8 items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2.5 text-xs font-medium text-warning sm:inline-flex"
          >
            <span className="size-1.5 rounded-full bg-warning" />
            {updates} updated
          </a>
        )}
        <button
          type="button"
          onClick={openPalette}
          className="hidden h-8 w-64 items-center gap-2 rounded-md border bg-muted/40 px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent md:inline-flex"
        >
          <Search className="size-4" />
          <span>Open or jump to</span>
          <span className="ml-auto flex gap-1">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
        <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open or jump to" onClick={openPalette}>
          <Search />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={openHelp}>
          <Keyboard />
        </Button>
        <ThemeMenu />
      </div>
    </header>
  );
}

function CrumbView({ crumb, last }: { crumb: Crumb; last: boolean }) {
  const cls = cn('truncate', crumb.mono && 'font-mono text-[13px]');
  const label = crumb.href && !last ? (
    <BreadcrumbLink href={crumb.href} className={cls}>
      {crumb.label}
    </BreadcrumbLink>
  ) : (
    <BreadcrumbPage className={cn(cls, 'font-medium')}>{crumb.label}</BreadcrumbPage>
  );
  if (!crumb.menu?.length) return label;
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      {label}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Switch">
            <ChevronsUpDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          {crumb.menu.map((m, i) => (
            <DropdownMenuItem key={i} asChild className={cn(m.active && 'bg-accent')}>
              <a href={m.href}>{m.label}</a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
