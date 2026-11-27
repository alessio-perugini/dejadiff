import type { ReactNode } from 'react';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { setPref, usePref } from '@/lib/prefs';
import { CommandLine } from '../keys/CommandLine';
import { HelpDialog } from '../keys/HelpDialog';
import { AppSidebar } from './AppSidebar';
import { CloneDialog } from './CloneDialog';
import { CommandPalette } from './CommandPalette';
import { LandingDialog } from './LandingDialog';
import { Topbar } from './Topbar';

// AppShell lays out every page: the sidebar, the top bar and the page. The
// sidebar folds apart on the list and on a pull request, whose diff wants
// the width.
export function AppShell({ pr, children }: { pr: boolean; children: ReactNode }) {
  const key = pr ? 'prSidebarHidden' : 'sidebarHidden';
  const hidden = usePref(key);
  return (
    <TooltipProvider delayDuration={300}>
      <SidebarProvider open={!hidden} onOpenChange={(open) => setPref(key, !open)}>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <Topbar />
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          <CommandLine />
        </SidebarInset>
        <CommandPalette />
        <HelpDialog />
        <CloneDialog />
        <LandingDialog />
        <Toaster position="bottom-right" />
      </SidebarProvider>
    </TooltipProvider>
  );
}
