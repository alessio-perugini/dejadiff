import { Store } from '@/lib/store';

// The keyboard help dialog: the keys module fills it, the top bar's button
// and ? open it.
export const helpOpen = new Store(false);
export const openHelp = () => helpOpen.set(true);
