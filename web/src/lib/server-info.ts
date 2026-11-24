import { api } from './api';
import { prefs } from './prefs';
import { Store, useStore } from './store';

// emoji maps GitHub's :emoji: codes to text. Until it arrives, or without
// GitHub, label names drop the codes.
export const emojiStore = new Store<Record<string, string>>({});
export const useEmoji = () => useStore(emojiStore);
export const labelName = (name: string, emoji = emojiStore.get()) =>
  name.replace(/\s*:([\w+-]+):/g, (_, code: string) => (emoji[code] ? ` ${emoji[code]}` : '')).trim() || name;
export const labelHex = (color: string) => `#${/^[0-9a-f]{6}$/i.test(color) ? color : '8c959f'}`;

// ENGINES are the diff engines; the external ones render each file on the
// server. enginesStore says which ones are installed.
export const ENGINES = [['builtin', 'Built-in'], ['difftastic', 'difftastic'], ['delta', 'delta']] as const;
export const ENGINE_COMMANDS: Record<string, string> = { difftastic: 'difft', delta: 'delta' };
export const enginesStore = new Store<Record<string, boolean>>({ builtin: true });
export const useEngines = () => useStore(enginesStore);

// ALGORITHMS are how git pairs the lines of a file (prefs.algo), for the
// built-in view and delta; difftastic pairs them itself.
export const ALGORITHMS = [['myers', 'Myers'], ['histogram', 'Histogram']] as const;

export function loadServerInfo() {
  api<Record<string, string>>('/emojis').then((e) => emojiStore.set(e)).catch(() => {});
  // A remembered engine no longer installed gives way to the built-in view.
  api<Record<string, boolean>>('/engines').then((found) => {
    enginesStore.set(found);
    if (!found[prefs.get().engine]) prefs.set((p) => ({ ...p, engine: 'builtin' }));
  }).catch(() => {});
}
