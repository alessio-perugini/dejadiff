import { FolderGit2, Plus } from 'lucide-react';
import { GitHubAvatar } from '@/components/avatar';
import { Logo } from '@/components/logo';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import { useRepos } from '@/lib/repos';
import { useHash } from '@/lib/router';
import { useSidebarValue, useViewer } from './slots';
import { openPalette } from './CommandPalette';

// AppSidebar is the left column of every page: the brand, what the page
// puts in it (a repository's inbox and saved views), the watched
// repositories, and who you are on GitHub.
export function AppSidebar() {
  const content = useSidebarValue();
  const viewer = useViewer();
  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader className="h-14 flex-row items-center gap-2 px-4">
        <a href="#/" className="flex items-center gap-2 font-semibold tracking-tight text-sidebar-foreground">
          <Logo />
          <span className="text-[15px]">
            deja<span className="text-brand">diff</span>
          </span>
        </a>
      </SidebarHeader>
      <SidebarContent className="gap-0 pb-2">
        {content}
        <RepoList />
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border p-3">
        {viewer ? (
          <a
            href={`https://github.com/${viewer.login}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2.5 rounded-md px-1 py-1 hover:bg-sidebar-accent"
            title="You on GitHub"
          >
            <GitHubAvatar login={viewer.login} size={30} />
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[13px] font-medium text-sidebar-foreground">{viewer.login}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {viewer.teams.length ? `${viewer.teams.length} team${viewer.teams.length === 1 ? '' : 's'}` : 'GitHub'}
              </span>
            </span>
          </a>
        ) : (
          <span className="px-1 text-xs text-muted-foreground">Local review for GitHub pull requests</span>
        )}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function RepoList() {
  const repos = useRepos();
  const hash = useHash();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Repositories</SidebarGroupLabel>
      <SidebarMenu>
        {(repos || []).map((r) => {
          const href = `#/r/${r.owner}/${r.repo}`;
          const active = hash.startsWith(href + '?') || hash === href || hash.startsWith(`#/pr/${r.owner}/${r.repo}/`);
          return (
            <SidebarMenuItem key={href}>
              <SidebarMenuButton asChild isActive={active} size="sm" className="font-mono text-[13px]">
                <a href={href}>
                  <FolderGit2 className="text-muted-foreground" />
                  <span className="truncate">
                    {r.owner}/<span className="text-sidebar-foreground">{r.repo}</span>
                  </span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
        <SidebarMenuItem>
          <SidebarMenuButton size="sm" className="text-muted-foreground" onClick={() => openPalette()}>
            <Plus />
            <span>Open a repository</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
