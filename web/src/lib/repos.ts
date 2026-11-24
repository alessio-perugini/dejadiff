import { api } from './api';
import { Store, useStore } from './store';
import type { RepoRef } from './types';

// reposStore are the watched repositories, which the sidebar and the
// command palette list.
export const reposStore = new Store<RepoRef[] | null>(null);
export const useRepos = () => useStore(reposStore);
export const refreshRepos = () => api<RepoRef[]>('/repos').then((r) => (reposStore.set(r), r)).catch(() => reposStore.get() || []);
