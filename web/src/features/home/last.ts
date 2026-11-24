import { Store } from '@/lib/store';

// lastRepoPage is the address of the repository page last shown, where #/
// goes back to.
export const lastRepoPage = new Store<string | null>(null);
