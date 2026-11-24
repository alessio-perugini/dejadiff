import { api } from '@/lib/api';
import { plural } from '@/lib/format';
import { prefs, setPref } from '@/lib/prefs';
import { Store, useStore } from '@/lib/store';
import { anyLogin } from '@/lib/viewer';
import { setTitleCount } from './slots';

// The open pull requests pushed to since you last opened them, polled every
// minute: the tab's title and icon carry the count, and a desktop
// notification says when it grows, if turned on.
const UPDATES_EVERY = 60_000;
export const updatesStore = new Store(0);
export const useUpdates = () => useStore(updatesStore);
let last: number | null = null;

let faviconBase = '';
function drawFavicon(count: number) {
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icon) return;
  faviconBase ||= icon.href;
  if (!count) {
    icon.href = faviconBase;
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#111217';
  ctx.beginPath();
  ctx.roundRect(0, 0, 32, 32, 7);
  ctx.fill();
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.arc(21, 21, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(count > 9 ? '9+' : String(count), 21, 22);
  icon.href = canvas.toDataURL('image/png');
}

export async function pollUpdates() {
  let count: number;
  try {
    ({ count } = await api<{ count: number }>(`/updates?me=${encodeURIComponent(anyLogin())}`));
  } catch {
    return; // the server is down or busy: the title keeps its count
  }
  if (last !== null && count > last && prefs.get().notify && 'Notification' in window && Notification.permission === 'granted') {
    new Notification('dejadiff', { body: `${plural(count, 'pull request')} pushed to since you last opened ${count === 1 ? 'it' : 'them'}`, tag: 'dejadiff-updates' });
  }
  last = count;
  updatesStore.set(count);
  setTitleCount(count);
  drawFavicon(count);
}

export function startUpdates() {
  pollUpdates();
  setInterval(pollUpdates, UPDATES_EVERY);
}

// setNotify turns desktop notifications on or off, asking the browser for
// permission the first time it is turned on. It returns what is in effect.
export async function setNotify(on: boolean) {
  if (!('Notification' in window)) return false;
  if (on && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
  const v = on && Notification.permission === 'granted';
  setPref('notify', v);
  return v;
}
