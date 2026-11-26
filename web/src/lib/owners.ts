// Code owners: a diff names the CODEOWNERS file of the pull request's base
// and the code owners of each of its files, as GitHub asks for their
// reviews. The page asks GitHub once per repository who you are and which
// teams of its owner you are in (viewer.ts), to tell the files you own,
// yourself or through a team. It has no imports, so node --test runs it.

// Me is who GitHub said you are: undefined while it has not said, an error
// when it could not, your teams as org/slug, and why it could not say them.
export interface Me {
  login?: string;
  teams?: string[];
  error?: string;
  teamsError?: string;
}

export interface OwnerRule {
  line: number;
  pattern: string;
}

// OwnedFile is a file of a diff, with its code owners as CODEOWNERS names
// them (@login, @org/team or an email address) and the rules that do, or
// none when no rule matches it.
export interface OwnedFile {
  owners?: { names: string[]; rules: OwnerRule[] } | null;
}

export interface Ownership {
  me: { login: string; teams: string[] } | null;
  file: string;
  pending: boolean;
  error?: string;
  authored: boolean;
  isMe: (name: string) => boolean;
  yours: (f: OwnedFile) => boolean;
  rules: (f: OwnedFile) => string;
}

// ownership tells which code owners of a diff are you, after the CODEOWNERS
// file at path, null when its base has none: your login and your teams, as
// GitHub said. me is null while GitHub has not said, pending, or when it
// could not say, and error says why it could not, or why it could not say
// your teams. An email address is never you. authors are those of the pull
// requests shown: when they are all you, the files are owned by you rather
// than asking your review.
export function ownership(said: Me | undefined, path: string | undefined, authors: (string | undefined)[]): Ownership | null {
  if (!path) return null;
  const me = said?.login ? { login: said.login, teams: said.teams || [] } : null;
  const handles = new Set(me ? [me.login, ...me.teams].map((h) => `@${h}`.toLowerCase()) : []);
  const isMe = (name: string) => handles.has(name.toLowerCase());
  return {
    me,
    file: path,
    pending: said === undefined,
    error: said?.error || said?.teamsError,
    authored: Boolean(me) && authors.every((a) => a?.toLowerCase() === me!.login.toLowerCase()),
    isMe,
    yours: (f) => Boolean(f.owners?.names.some(isMe)),
    rules: (f) => (f.owners ? f.owners.rules.map((r) => `${path} line ${r.line}: ${r.pattern}`).join('\n') : `No rule of ${path} matches it`),
  };
}

// CODEOWNERS_PLACES are where GitHub looks for the CODEOWNERS file.
export const CODEOWNERS_PLACES = '.github/CODEOWNERS, CODEOWNERS or docs/CODEOWNERS';

// mineWhy says why Mine, which shows only your files, can't apply to the
// files of a diff, or null when some of them are yours.
export function mineWhy(owners: Ownership | null, files: OwnedFile[]): string | null {
  if (!owners) return `This diff has no code owners: the base branch has no CODEOWNERS file (${CODEOWNERS_PLACES})`;
  if (owners.pending) return 'Asking GitHub who you are';
  if (!owners.me) return `GitHub has not said who you are: ${owners.error}`;
  if (files.some(owners.yours)) return null;
  return `None of these files is yours: ${owners.file} gives none to @${owners.me.login}${owners.me.teams.length ? ' or a team you are in' : ''}`;
}
