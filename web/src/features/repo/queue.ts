import { api } from '@/lib/api';
import { parseHash, prHash } from '@/lib/router';
import { logins, viewerOf } from '@/lib/viewer';
import { say } from '@/features/keys/registry';
import { type Filters, filterKey, filterParams, filtersFrom, grouped, idleDays, STATUS_NAME } from './filters';

// The queue of the inbox: ]p and [p on a pull request open the next and the
// previous one of its section, in the order the inbox shows them, with the
// filters and the sort of the view it was opened from. The server orders
// them from the listing it already has (queue in queue.go), without asking
// GitHub.

// from is the view of the inbox the pull requests were opened from, as the
// query of its filters, and the section each row was in there, by number,
// which reviewing it may move it out of. It lasts as long as the tab.
interface From {
  owner: string;
  repo: string;
  query: string;
  sections: Record<string, string>;
}

const KEY = 'dejadiff.queue';
let from: From | null = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
})();
const keep = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(from));
  } catch {
    // a tab that keeps nothing walks the inbox until it reloads
  }
};

// fromRepo is the view the pull requests of owner/repo were opened from: the
// one remembered, else the whole inbox.
function fromRepo(owner: string, repo: string): From {
  if (from?.owner !== owner || from?.repo !== repo) from = { owner, repo, query: '', sections: {} };
  return from;
}

// keepSection keeps the section pull request number is walked in, which
// it stays in for ]p and [p.
export function keepSection(owner: string, repo: string, number: number, section: string) {
  if (section) fromRepo(owner, repo).sections[number] = section;
  keep();
}

// rememberInbox keeps the view of the inbox a page of the list shows, and
// the section of each of its rows, for ]p and [p on the pull requests
// opened from it.
export function rememberInbox(owner: string, repo: string, f: Filters, rows: { number: number; status: string }[]) {
  const query = filterKey(f);
  const kept = fromRepo(owner, repo);
  if (kept.query !== query) [kept.query, kept.sections] = [query, {}];
  for (const r of rows) kept.sections[r.number] = r.status;
  keep();
}

export interface QueueEntry {
  number: number;
  title: string;
}

// Queue is where a pull request sits in its section of the inbox, as the
// server tells it (queuePage), and the name of that section.
export interface Queue {
  section: string;
  index: number;
  count: number;
  prev?: QueueEntry;
  next?: QueueEntry;
  name: string;
}

// queueOf asks where pull request number sits in the view of the inbox it
// was opened from: the same filters, sort, sections and login.
export async function queueOf(owner: string, repo: string, number: number): Promise<Queue> {
  const view = fromRepo(owner, repo);
  const f = filtersFrom(new URLSearchParams(view.query));
  const qs = filterParams(f, 1);
  qs.set('idle', String(idleDays()));
  const me = logins.get(`${owner}/${repo}`) || (await viewerOf(owner, repo));
  if (me.login) qs.set('me', me.login);
  for (const t of me.teams || []) qs.append('team', t);
  if (grouped(f)) qs.set('group', 'status');
  qs.set('number', String(number));
  if (view.sections[number]) qs.set('section', view.sections[number]);
  const q = await api<Omit<Queue, 'name'>>(`/repos/${owner}/${repo}/queue?${qs}`);
  const one = q.section || (f.statuses.length === 1 ? f.statuses[0] : '');
  return { ...q, name: one ? STATUS_NAME[one] : 'the list' };
}

// arrival is what the command line says once the pull request walked to
// opens, which clears the line: where it sits in its section.
let arrival = '';
export const takeArrival = () => {
  const said = arrival;
  arrival = '';
  return said;
};

// walkQueue opens the pull request dir on from the one shown in its section
// of the inbox, or says there is none: it never goes on to another section.
export async function walkQueue(dir: 1 | -1) {
  const r = parseHash(location.hash);
  if (r.name !== 'pr') return;
  let q: Queue;
  try {
    q = await queueOf(r.owner, r.repo, r.number);
  } catch (err) {
    say(`Could not read the inbox: ${(err as Error).message}`, true);
    return;
  }
  const now = parseHash(location.hash);
  if (now.name !== 'pr' || now.number !== r.number) return; // moved on meanwhile
  if (!q.index) {
    say(`#${r.number} is not among the open pull requests dejadiff knows`, true);
    return;
  }
  const to = dir > 0 ? q.next : q.prev;
  if (!to) {
    say(`${dir > 0 ? 'Last' : 'First'} in ${q.name}`, true);
    return;
  }
  // The one opened stays in the section it was walked in.
  keepSection(r.owner, r.repo, to.number, q.section);
  arrival = `#${to.number} ${to.title} · ${q.index + dir} of ${q.count} in ${q.name}`;
  location.hash = prHash({ owner: r.owner, repo: r.repo, number: to.number });
}
