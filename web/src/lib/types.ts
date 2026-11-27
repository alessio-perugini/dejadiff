// The shapes the Go server sends (tracker.go, github.go, effort.go, git.go).
// Fields the pages do not read yet are left out; an index signature keeps
// the rest reachable while the port goes on.

export interface Label {
  name: string;
  color: string;
}

export interface Effort {
  level: 'XS' | 'S' | 'M' | 'L' | 'XL' | string;
  minutes: number;
  additions: number;
  deletions: number;
  moved?: number;
  files: number;
  generated?: number;
  generatedLines?: number;
  renames?: number;
  deletedLines?: number;
}

export interface SinceReview extends Effort {
  from: string;
  to: string;
}

export interface Commit {
  sha: string;
  subject: string;
  author: string;
  date: string;
  committed: string;
  merge?: boolean;
}

export interface Revision {
  n: number;
  sha: string;
  base?: string;
  kind: 'initial' | 'push' | 'force-push' | string;
  actor?: string;
  at: string;
  rebased?: boolean;
  missing?: boolean;
  commits?: Commit[];
  effort?: Effort;
}

export interface ForcePush {
  before?: string;
  after?: string;
  actor?: string;
  at: string;
}

export interface Draft {
  id: string;
  path?: string;
  line?: number;
  startLine?: number;
  side?: string;
  blob?: string;
  thread?: string;
  body: string;
  at: string;
  // Set when a push changed or deleted the lines the draft is on: the lines
  // as they read when it was written, and where it was. line, startLine and
  // blob above already point at the nearest lines of the new head.
  changed?: { old: string[]; line: number; startLine?: number; gone?: boolean };
}

export interface Seen {
  head: string;
  forcePushes: number;
  at: string;
}

export interface PR {
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  author: string;
  labels: Label[] | null;
  ci?: string;
  reviewDecision?: string;
  mergeable?: string;
  baseRef: string;
  headRef: string;
  baseOid?: string;
  revisions: Revision[] | null;
  forcePushes: number;
  reviewed?: string;
  seen?: Seen;
  snooze?: { head: string; until?: string; on?: 'checks' | 'approved' };
  syncedAt: string;
  syncError?: string;
  pushes?: ForcePush[];
  basePushes?: ForcePush[];
  sinceReview?: SinceReview;
  viewed?: Record<string, string[]>;
  rangeViewed?: Record<string, string[]>;
  viewedCommits?: string[];
  nodeId?: string;
  review?: { body?: string; drafts?: Draft[] };
  // codeOwners are the code owners of its files, as the page last read them.
  codeOwners?: string[];
  [key: string]: unknown;
}

export interface PRSummary {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  author: string;
  updatedAt: string;
  baseRef: string;
  headRef: string;
  headOid: string;
  labels: Label[] | null;
  ci?: string;
  reviewDecision?: string;
  mergeable?: string;
  forcePushes: number;
  crossRepo?: boolean;
  defaultHead?: boolean;
  review?: string;
  requested?: string[];
  requestedAt?: Record<string, string>;
  unresolved?: number;
  // waiting counts the review threads waiting on your reply, among the
  // last 20, and waitingAt is when the latest of their last comments came.
  waiting?: number;
  waitingAt?: string;
  // changesBy are the reviewers whose verdict asks for changes.
  changesBy?: string[];
  // bot is set when an app opened it, as Dependabot or Renovate.
  bot?: boolean;
}

// JiraLink is a Jira ticket a pull request names and its page, when
// dejadiff is given a Jira URL.
export interface JiraLink {
  key: string;
  url: string;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface SavedFilter {
  name: string;
  query: string;
  default?: boolean;
}
