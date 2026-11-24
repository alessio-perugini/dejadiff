import { api } from './api';
import { viewerStore } from '@/features/shell/slots';

export interface Viewer {
  login?: string;
  teams?: string[];
  teamsError?: string;
  error?: string;
}

const viewers = new Map<string, Promise<Viewer>>();
// logins are who you are on GitHub, by repository, once GitHub said.
export const logins = new Map<string, { login: string; teams: string[] }>();

// viewerOf asks who you are on GitHub and which teams you are in. It never
// fails: an answer it could not have, or without your teams, says why, and
// is asked again next time.
export function viewerOf(owner: string, repo: string): Promise<Viewer> {
  const key = `${owner}/${repo}`;
  if (!viewers.has(key)) {
    viewers.set(key, api<Viewer>(`/repos/${owner}/${repo}/viewer`).then((me) => {
      if (me.login) {
        logins.set(key, { login: me.login, teams: me.teams || [] });
        viewerStore.set({ login: me.login, teams: me.teams || [] });
      }
      if (me.teamsError) viewers.delete(key);
      return me;
    }, (err: Error) => {
      viewers.delete(key);
      return { error: err.message };
    }));
  }
  return viewers.get(key)!;
}

// anyLogin is a login GitHub gave for any repository, or "".
export const anyLogin = () => [...logins.values()][0]?.login || '';
