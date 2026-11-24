import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { setPref, usePref } from '@/lib/prefs';
import { DIFF_THEMES, THEMES } from '@/lib/theme';

const ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

// ThemeMenu picks the page's theme and the diff's.
export function ThemeMenu() {
  const theme = usePref('theme');
  const diffTheme = usePref('diffTheme');
  const Icon = ICONS[theme] || Monitor;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Theme" title="Theme">
          <Icon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Theme</DropdownMenuLabel>
        {THEMES.map(([key, name]) => {
          const I = ICONS[key];
          return (
            <DropdownMenuItem key={key} onSelect={() => setPref('theme', key)}>
              <I />
              {name}
              {theme === key && <Check className="ml-auto" />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Palette className="mr-2 size-4 text-muted-foreground" />
            Diff colours
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-52">
            {DIFF_THEMES.map(([key, name]) => (
              <DropdownMenuItem key={key} onSelect={() => setPref('diffTheme', key)}>
                {name}
                {diffTheme === key && <Check className="ml-auto" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
