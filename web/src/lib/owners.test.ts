import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mineWhy, ownership, type Me, type OwnedFile } from './owners.ts';

const owned = (...names: string[]): OwnedFile => ({ owners: { names, rules: [{ line: 1, pattern: '*' }] } });
const me: Me = { login: 'Alice', teams: ['acme/web', 'acme/eng'] };

test('ownership', async (t) => {
  const cases: { name: string; me: Me | undefined; path?: string; file: OwnedFile; yours: boolean }[] = [
    { name: 'owned by your login', me, path: 'CODEOWNERS', file: owned('@alice'), yours: true },
    { name: 'owned by a team you are in', me, path: 'CODEOWNERS', file: owned('@acme/web'), yours: true },
    { name: 'owned by a team above yours', me, path: 'CODEOWNERS', file: owned('@other', '@ACME/Eng'), yours: true },
    { name: 'owned by someone else', me, path: 'CODEOWNERS', file: owned('@bob', '@acme/api'), yours: false },
    { name: 'a team of another org', me, path: 'CODEOWNERS', file: owned('@other/web'), yours: false },
    { name: 'an email address is never you', me, path: 'CODEOWNERS', file: owned('alice@acme.com'), yours: false },
    { name: 'no rule matches it', me, path: 'CODEOWNERS', file: {}, yours: false },
    { name: 'a rule that names no owner', me, path: 'CODEOWNERS', file: owned(), yours: false },
    { name: 'teams unknown: only your login counts', me: { login: 'alice', teams: [], teamsError: 'no read:org' }, path: 'CODEOWNERS', file: owned('@acme/web'), yours: false },
    { name: 'GitHub has not said who you are', me: undefined, path: 'CODEOWNERS', file: owned('@alice'), yours: false },
    { name: 'GitHub could not say', me: { error: 'offline' }, path: 'CODEOWNERS', file: owned('@alice'), yours: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(ownership(c.me, c.path, ['bob'])!.yours(c.file), c.yours));
  await t.test('no CODEOWNERS', () => assert.equal(ownership(me, undefined, ['bob']), null));
});

test('mineWhy', async (t) => {
  const files = [owned('@bob'), owned('@acme/web')];
  const cases: { name: string; me: Me | undefined; path?: string; files: OwnedFile[]; want: RegExp | null }[] = [
    { name: 'some files are yours', me, path: '.github/CODEOWNERS', files, want: null },
    { name: 'no CODEOWNERS', me, files, want: /no CODEOWNERS file/ },
    { name: 'GitHub has not said', me: undefined, path: 'CODEOWNERS', files, want: /^Asking GitHub/ },
    { name: 'GitHub could not say', me: { error: 'offline' }, path: 'CODEOWNERS', files, want: /: offline$/ },
    { name: 'none is yours', me, path: 'CODEOWNERS', files: [owned('@bob'), {}], want: /^None of these files is yours: CODEOWNERS gives none to @Alice or a team/ },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const why = mineWhy(ownership(c.me, c.path, ['bob']), c.files);
      if (c.want) assert.match(why ?? '', c.want);
      else assert.equal(why, null);
    });
  }
});

test('authored', async (t) => {
  const cases: { name: string; authors: (string | undefined)[]; want: boolean }[] = [
    { name: 'your pull request', authors: ['alice'], want: true },
    { name: 'a stack all yours', authors: ['ALICE', 'Alice'], want: true },
    { name: 'a stack with another author', authors: ['alice', 'bob'], want: false },
    { name: 'an author GitHub lost', authors: [undefined], want: false },
  ];
  for (const c of cases) await t.test(c.name, () => assert.equal(ownership(me, 'CODEOWNERS', c.authors)!.authored, c.want));
});
