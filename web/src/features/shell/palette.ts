import { useEffect, useRef } from 'react';
import type { Rankable } from '@/lib/palette';
import { Store } from '@/lib/store';

// PaletteItem is a line of the command palette: a place it goes to (href)
// or an action it runs (run), in a group. The groups Actions, Files and
// Revisions come first, in that order, then the others as they were added.
// An action with a key shows it, so the palette teaches the keys.
export interface PaletteItem extends Rankable {
  // id tells it from every other item of the palette.
  id: string;
  href?: string;
  // run runs once the palette has closed, with the focus back on the page.
  run?: () => void;
  // hint is shown at the right when there is no key: a number, a size.
  hint?: string;
  // title says it in full, as the pointer rests on it.
  title?: string;
}

export const paletteOpen = new Store(false);
export const openPalette = () => paletteOpen.set(true);

// The sources are asked for their items each time the palette opens, so
// they say what holds then: the files of the diff shown, which are viewed.
const sources = new Set<() => PaletteItem[]>();

// addPaletteItems adds a source of items to the palette; it returns what
// takes it out. A page adds its own as it mounts:
//
//   const drop = addPaletteItems(() => [{ id: 'pr merge', group: 'Actions', label: 'Merge', run: merge }]);
export function addPaletteItems(source: () => PaletteItem[]): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

// paletteItems are the items of every source, as they are now.
export const paletteItems = () => [...sources].flatMap((s) => s());

// usePaletteItems adds a component's items while it is mounted. They are
// read as the palette opens, so they always see its latest state.
export function usePaletteItems(source: () => PaletteItem[]) {
  const ref = useRef(source);
  ref.current = source;
  useEffect(() => addPaletteItems(() => ref.current()), []);
}
