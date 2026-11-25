import { api } from '@/lib/api';
import { plural } from '@/lib/format';
import { prefs, setPref } from '@/lib/prefs';
import { refreshRepos, reposStore } from '@/lib/repos';
import { prHash } from '@/lib/router';
import { Store, useStore } from '@/lib/store';
import { anyLogin, viewerOf } from '@/lib/viewer';
import { setTitleCount } from './slots';

// The open pull requests with something new for you, polled every minute:
// a review GitHub asks of you, review threads waiting on your reply, or a
// push since you last opened one. Opening one clears it until the next push
// or the next comment waiting on you. The tab's title and icon carry the
// count, the bell in the top bar lists them, and a desktop notification, if
// turned on, says which ones are new while you look elsewhere.
const UPDATES_EVERY = 60_000;

export type UpdateReason = 'review' | 'waiting' | 'changed' | 'updated';
export interface Update {
  owner: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  head: string;
  updatedAt: string;
  reason: UpdateReason;
  // waiting counts the review threads waiting on your reply, and waitingAt
  // is when the latest of their last comments came.
  waiting?: number;
  waitingAt?: string;
}

export const UPDATE_REASON: Record<UpdateReason, string> = {
  review: 'Review requested',
  waiting: 'Replies wait on you',
  changed: 'Pushed since your review',
  updated: 'Pushed since you looked',
};

export const updatesStore = new Store<Update[]>([]);
export const useUpdates = () => useStore(updatesStore);

const keyOf = (u: Update) => `${u.owner}/${u.repo}#${u.number}`;
// known are the updates of the last poll, by pull request, as reason and
// head, or the last reply for one waiting on you: one that is not there, or
// is there for another reason, head or reply, is new.
let known: Map<string, string> | null = null;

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

// login is who you are on GitHub, asked of the first watched repository
// when no page asked yet, so that your own pull requests stay out and the
// reviews asked of you count from the first poll, on the home page too.
async function login() {
  if (anyLogin()) return anyLogin();
  const repos = reposStore.get() ?? (await refreshRepos());
  if (repos[0]) await viewerOf(repos[0].owner, repos[0].repo);
  return anyLogin();
}

export async function pollUpdates() {
  let items: Update[];
  try {
    const me = await login();
    ({ items } = await api<{ items: Update[] }>(`/updates?me=${encodeURIComponent(me)}`));
  } catch {
    return; // the server is down or busy: the title keeps its count
  }
  const sig = (u: Update) => `${u.reason}:${u.reason === 'waiting' ? u.waitingAt : u.head}`;
  const fresh = known ? items.filter((u) => known!.get(keyOf(u)) !== sig(u)) : [];
  known = new Map(items.map((u) => [keyOf(u), sig(u)]));
  updatesStore.set(items);
  setTitleCount(items.length);
  drawFavicon(items.length);
  notify(fresh);
}

export function startUpdates() {
  pollUpdates();
  setInterval(pollUpdates, UPDATES_EVERY);
}

// notify shows a desktop notification for each update new since the last
// poll, or one for all of them when they are many, while the page does not
// have the focus: looking at it, the bell says enough. Clicking one opens
// its pull request here. The tags keep a notification per pull request,
// however many tabs are open.
function notify(fresh: Update[]) {
  if (!fresh.length || notifyState() !== 'on' || document.hasFocus()) return;
  const show = (title: string, body: string, tag: string, hash: string) => {
    const n = new Notification(title, { body, tag, icon: faviconBase || undefined });
    n.onclick = () => {
      window.focus();
      location.hash = hash;
      n.close();
    };
  };
  if (fresh.length >= 3) {
    const asked = fresh.filter((u) => u.reason === 'review').length;
    show('dejadiff', `${plural(fresh.length, 'pull request')} with something new${asked ? `, ${asked} asking your review` : ''}`, 'dejadiff-updates', '#/');
    return;
  }
  for (const u of fresh) show(`${updateWhy(u)} · ${u.repo}#${u.number}`, `${u.title}\nby ${u.author}`, `dejadiff:${keyOf(u)}`, prHash(u));
}

// updateWhy says why an update is there, how many replies wait on you for
// those.
export const updateWhy = (u: Update) =>
  u.reason === 'waiting' && u.waiting ? `${u.waiting} ${u.waiting === 1 ? 'reply waits' : 'replies wait'} on you` : UPDATE_REASON[u.reason];

// notifyState is what the desktop notifications do: on, off, blocked by
// the browser or unsupported by it.
export type NotifyState = 'on' | 'off' | 'blocked' | 'unsupported';
export function notifyState(): NotifyState {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return prefs.get().notify && Notification.permission === 'granted' ? 'on' : 'off';
}

// setNotify turns desktop notifications on or off, asking the browser for
// permission the first time it is turned on. It returns what is in effect.
export async function setNotify(on: boolean): Promise<NotifyState> {
  if (!('Notification' in window)) return 'unsupported';
  if (on && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
  setPref('notify', on && Notification.permission === 'granted');
  return notifyState();
}
