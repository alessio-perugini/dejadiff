import { type ReactNode, useEffect } from 'react';
import { Store, useStore } from '@/lib/store';

// The shell draws what the page in it gives: the crumbs and actions of the
// top bar, and the sidebar's body. A page sets them with the hooks below
// while it is shown.

export interface Crumb {
  label: ReactNode;
  href?: string;
  // menu, when set, is a dropdown the crumb opens: other repositories, say.
  menu?: { label: ReactNode; href: string; active?: boolean }[];
  mono?: boolean;
}

export const crumbsStore = new Store<Crumb[]>([]);
export const headerActionsStore = new Store<ReactNode>(null);
export const sidebarStore = new Store<ReactNode>(null);

// viewerStore is who the reader is on GitHub, as the last repository page
// learnt it; the sidebar's footer shows it.
export const viewerStore = new Store<{ login: string; teams: string[] } | null>(null);

export function useCrumbs(crumbs: Crumb[], deps: unknown[]) {
  useEffect(() => {
    crumbsStore.set(crumbs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function useHeaderActions(node: ReactNode, deps: unknown[]) {
  useEffect(() => {
    headerActionsStore.set(node);
    return () => headerActionsStore.set(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function useSidebarContent(node: ReactNode, deps: unknown[]) {
  useEffect(() => {
    sidebarStore.set(node);
    return () => sidebarStore.set(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export const useCrumbsValue = () => useStore(crumbsStore);
export const useHeaderActionsValue = () => useStore(headerActionsStore);
export const useSidebarValue = () => useStore(sidebarStore);
export const useViewer = () => useStore(viewerStore);

// setPageTitle names the browser tab; the update count goes before it.
let titleText = 'dejadiff';
let titleCount = 0;
export function setPageTitle(text: string) {
  titleText = text;
  document.title = titleCount ? `(${titleCount}) ${titleText}` : titleText;
}
export function setTitleCount(n: number) {
  titleCount = n;
  setPageTitle(titleText);
}
