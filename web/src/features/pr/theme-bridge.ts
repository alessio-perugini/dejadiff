import { DIFF_THEMES, THEMES, deltaSyntax } from '@/lib/theme';

// The engine reads the theme lists and delta's syntax themes from here.
export { DIFF_THEMES, THEMES };
export const DELTA_SYNTAX_OF = new Proxy({} as Record<string, string>, { get: (_, k: string) => deltaSyntax(k) });
