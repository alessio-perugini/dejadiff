import { toast } from 'sonner';
import { aiSays, type AISummary, attention } from '@/lib/aireview';
import { api } from '@/lib/api';
import { prHash } from '@/lib/router';
import { Store, useStore } from '@/lib/store';
import { notifyState } from './updates';

// The AI reviews of every pull request, for the pages other than their own:
// the top bar lists them, the rows of the list say how theirs goes, and one
// that ends while you are elsewhere says so. They are asked for every 3
// seconds while one runs, else every minute.
const RUNNING_EVERY = 3000;
const IDLE_EVERY = 60_000;

export const aiReviewsStore = new Store<AISummary[]>([]);
export const useAIReviews = () => useStore(aiReviewsStore);
export const aiKey = (a: { owner: string; repo: string; number: number }) => `${a.owner}/${a.repo}#${a.number}`;

// aiWanted is the pull request whose AI review was asked for from elsewhere:
// its page opens on it.
export const aiWanted = new Store<string>('');

// aiHref is where a review is read: on the diff it reviewed.
export const aiHref = (a: AISummary) => (a.view?.startsWith(prHash(a)) ? a.view : prHash(a));

export function openAIReview(a: AISummary) {
  aiWanted.set(aiKey(a));
  location.hash = aiHref(a);
}

// aiOnScreen is the pull request whose page shows its AI review: there the
// end of one needs no other word.
export const aiOnScreen = { key: '' };

let timer = 0;
let running = new Set<string>();

export async function pollAIReviews() {
  clearTimeout(timer);
  try {
    const list = await api<AISummary[]>('/ai-reviews');
    for (const a of list) if (running.has(aiKey(a)) && attention(a)) tell(a);
    running = new Set(list.filter((a) => a.status === 'running').map(aiKey));
    if (JSON.stringify(list) !== JSON.stringify(aiReviewsStore.get())) aiReviewsStore.set(list);
  } catch {
    // the server is down or busy: what was known stays
  }
  clearTimeout(timer);
  timer = window.setTimeout(pollAIReviews, running.size ? RUNNING_EVERY : IDLE_EVERY);
}

// tell says a review ended: a toast in the page, or a desktop notification,
// if they are on, while you look elsewhere.
function tell(a: AISummary) {
  const [says] = aiSays(a);
  const title = `AI review of ${a.repo}#${a.number}: ${says.charAt(0).toLowerCase()}${says.slice(1)}`;
  if (!document.hasFocus() && notifyState() === 'on') {
    const n = new Notification(title, { body: a.title, tag: `dejadiff-ai:${aiKey(a)}` });
    n.onclick = () => {
      window.focus();
      openAIReview(a);
      n.close();
    };
  }
  if (aiOnScreen.key === aiKey(a)) return;
  (a.status === 'done' ? toast.success : toast.error)(title, { description: a.title, duration: 10_000, action: { label: 'Open', onClick: () => openAIReview(a) } });
}
