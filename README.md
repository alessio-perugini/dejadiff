# dejadiff

A small Reviewable-style viewer whose only job is to show what changed between
the pushes of a GitHub pull request, **force pushes included**.

GitHub's "compare" link after a force push diffs the old head against the new
one, so after a rebase you see every commit that landed on `master` in
between. dejadiff instead lists every revision of the branch and shows the
*interdiff*: the old revision is replayed onto the new base first, so only
what the author changed is left.

## Run

```sh
go run .            # http://localhost:7777
```

It runs on Linux, macOS 13 or newer and Windows 10 or newer, on amd64 and
arm64, built with Go 1.27. Flags: `-addr` (default `127.0.0.1:7777`), `-data`
(default `~/.local/share/dejadiff`, or `$XDG_DATA_HOME/dejadiff`), `-poll`
(background sync of the watched repositories, default `10m`, `0` disables).
Keep `-addr` on a loopback address: dejadiff only answers requests for
`localhost`, but that is a Host header anyone who reaches the port can send,
and the API acts with your GitHub token.

It needs git 2.52 or newer on `PATH` (`git diff --max-depth`) and stops at
the start with an older one. The git of Xcode, of Debian and of Ubuntu
before 26.04 is older: install one with `brew install git` on macOS,
`winget install --id Git.Git` on Windows, or from `ppa:git-core/ppa` on
Ubuntu. It authenticates with `GH_TOKEN`/`GITHUB_TOKEN`, or with
`gh auth token`. On Windows a file whose name is not UTF-8 shows no diff: a
command line is UTF-16 there, so git cannot be given its name.

Open a repository (`owner/repo`) or a single pull request (its URL or
`owner/repo#123`) from the box in the top bar, or swap `github.com` for
`localhost:7777` in a repository or pull request URL.

### In a container

```sh
docker build -t dejadiff .
GH_TOKEN=$(gh auth token) docker run -d --name dejadiff -e GH_TOKEN \
  -p 127.0.0.1:7777:7777 -v dejadiff-data:/data dejadiff
```

or, with the `compose.yaml` here, `export GH_TOKEN=$(gh auth token)` (in
PowerShell `$env:GH_TOKEN = gh auth token`) and `docker compose up -d`.
Compose reads the token for every command, `logs` and `down` too, so set it
again in a new shell. The image, on Alpine, has git, difftastic and delta,
keeps its data in the `dejadiff-data` volume and runs dejadiff under tini,
which reaps the processes git leaves behind. Publish the port on
`127.0.0.1` only, as above, for the reason `-addr` stays on loopback. Flags
after the image name add to the image's own
(`docker run … dejadiff -poll 0`). A bind mount of a host directory as
`/data` needs `--user "$(id -u):$(id -g)"` to write to it.

`docker buildx build --platform linux/amd64,linux/arm64 -t dejadiff .`
builds the image for both: Go cross-compiles, but installing the other
architecture's packages needs QEMU emulation, which Docker Desktop has, and a
builder that keeps multi-platform images.

## What you get

- **Open pull requests** of every watched repository (one with tracked pull
  requests), as an inbox: in sections by review status, what needs you
  first. *Changed since your review* has the ones pushed to after the
  revision you marked reviewed, *Updated since you looked* the ones pushed
  to since you last opened them, *Not opened yet* the ones you have not
  opened here and *Up to date* the rest, nothing pushed since you last
  opened or reviewed them. *Your pull requests*, the ones you opened, and
  *Drafts*, the drafts of others, come last whatever their state. Each pull
  request is in one section, the first of that order that holds, your own
  and the drafts first; a sync never moves one to another, opening it or
  marking it reviewed can. dejadiff tells your own by the login of its
  token: without GitHub it cannot, and they fall where the others would.
  The nav on the left lists the sections, and a click on one shows it
  alone. Its counts keep to every other filter, so they add up to the
  pull requests the list shows. *Up to date*, your pull requests and the
  drafts start folded, a header alone where their rows would be. A click on a
  folded header opens it, a click on the arrow of an open one folds it, `za`
  does either, and the browser remembers. *Group by status* off shows them
  all in one list by the sort, each row still marked with its status. 25 per
  page, across the sections that are open, most recently updated first unless
  sorted otherwise; a sort orders the rows within each section. The poller
  syncs the 25 most recently updated pull requests right away when dejadiff
  starts and on every poll; the page you open is synced when you open it,
  whatever the grouping, and after that the poller keeps its pull requests
  current. A sync only asks GitHub for the pull requests that are new or got
  pushed to, all of a page in one query and one fetch. The list itself is
  shared by the poller and the pages: asked for again within 15 seconds it
  stands as it is, unless a sync found one of its pull requests moved or no
  longer open, and later GitHub is asked only for the pull requests updated
  since. Every poll lists them all again, which also picks up labels
  renamed, recoloured or deleted. The tracked pull requests it shows unmoved
  count as synced, so opening one from the list does not ask GitHub again.
  Asking GitHub takes up to a few seconds, so meanwhile a page shows the
  list, and a pull request its stack, as dejadiff last listed them; right
  after it starts, the list shows the pull requests it tracks as they were
  last synced, without their stacks. Without GitHub they stay, with the
  error. The tracked pull requests that are no longer open fold away under
  the list, in *Closed, still tracked*, which the nav's entry of that name
  opens. *Stop watching*, in the ⋯ menu at the head of the list, forgets
  the tracked pull requests of a repository; its mirror and saved views
  stay. Each row shows the title, its number, the pull request it is
  stacked on and its labels; what was pushed since your review or since
  you looked, else its revisions and force pushes; the size of the latest
  revision without its generated files, which its title counts apart; its
  review effort; its author; and when it was last updated, with the last
  push and the last sync on hover. A click anywhere on a row opens it.
  Filter by text, by authors and labels, by review effort (*Effort*), and
  by drafts, force pushes and pushes since you looked or since your review
  (*More*). Authors and labels are picked from searchable lists: a tick
  keeps the pull requests with one, *not* leaves them out, like your own, a
  bot's or the *wip* ones; a pull request needs every label ticked and one
  of the authors ticked. The levels of *Effort*, XS to XL, keep the ones
  picked: of the latest revision, as the list shows it, or with *Size what
  is left since your review* of what is left for you, that is what changed
  since the revision you marked reviewed, all of it where you marked none,
  and nothing where you marked the head. Pull requests dejadiff has no
  estimate for yet, not tracked or synced before it estimated effort, wait
  out of a list filtered by effort while the page syncs them, 100 at a
  time, and lists them again; the count says how many still wait, and which
  failed, and the counts of the sections leave them out until they are
  sized. Clicking a label on a row filters by it too. Labels show as a dot
  in their GitHub colour and their name, whose `:emoji:` codes show as
  emoji; the chips of the filters keep the tint. Sort by the last update,
  the least recent first too; by number, which follows creation, newest or
  oldest first; or by review effort, the least or the most first: the level
  the list shows, then the minutes, of the latest revision or, with *Size
  what is left since your review*, of what is left for you. Pull requests
  without a level come last either way: the ones with nothing left for
  you, and the ones dejadiff has no estimate for yet, which the page syncs
  as it does for the effort filter, and puts in their place. A row pushed
  to since its last sync is placed by the estimate it had until the page
  syncs it, then takes its new place.
- **Saved views**: *Save view…* opens a box next to the filters to name
  them, with the sort and the sections picked, and keeps them for that
  repository, on the server, so every browser, `localhost` and `127.0.0.1`
  alike, sees them; a name in use replaces that one's filters, as the
  button says. They line up in the nav on the left of the list, above it
  in a narrow window, under *Saved views*, each with how many pull
  requests it keeps: a click applies one, each is a link to open in
  another tab, and the one the list shows is lit and names the list. Next
  to each, ☆ makes it the default, ✎ renames it in place and × deletes it
  once you confirm, in place too. The button at the top of the nav folds
  it to a thin strip, or to its title above the list, and opens it again;
  the browser remembers. Change the filters of the one you applied and
  *Update* puts the change in it. The default applies when you open the
  repository: from the nav, the box in the top bar or a GitHub URL. The
  link back from a pull request returns to the list as you left it, when
  that was the last list you looked at, and opens the repository
  otherwise. A link that carries filters keeps them, and *Clear filters*
  shows every open pull request, most recently updated first, reload
  included, as its address says (`all=1`). The nav also lists the watched
  repositories, the one shown with its count of open pull requests.
- **Revisions**: every head the branch pointed to, from GitHub's
  force-push events, every head a sync of dejadiff found, and the current
  head. GitHub keeps no record of a normal push, so pushes between two
  syncs come as one revision. The left column of a pull
  request has two tabs, *Files* and *Revisions*, and the browser remembers
  the one picked. *Revisions* lists them oldest first under the day of
  their push, one line each: the revision, *first push*, *pushed*
  (fast-forward) or *force-pushed*, *rebased* when its merge base moved,
  a tick on the one you marked reviewed, and the time. The node on the
  rail tells the kind by its shape; the two revisions compared and the ones
  between them are banded. Opened, with its arrow or `za`, a revision
  shows its head commit, who pushed it when that is not the author, what
  that push changed, what the whole pull request held then, and its
  commits, the new ones marked; the one on the right opens by itself.
  What a push changed is its revision against the one before it that
  GitHub still has, the first one against its merge base, replayed as in
  any diff: `+186 −84 · 4 files`, *only rebased onto 0d2c23b* when it only
  moved the branch to a new base, and the files that did not replay
  cleanly. The title of each line says it too. It is computed when the
  *Revisions* tab or the *Compare* menu asks for it, without whitespace
  changes when the diff hides them, and never stored.
- **Diff between any two revisions** (`r2 → r5`) or of a revision against its
  merge base (`base → r5`), picked in the *Compare* menu at the left of the
  bar, which names the two revisions compared (`c` opens it). Its presets
  compare *Since your review*, the *Latest push*, *Since you last looked*
  (before this visit) and the *Whole pull request*, each up to the latest
  revision, sized when that is known, and say why when one does not apply.
  Under them every push, newest first, with its kind, what it changed, its
  commits and time: tick the left side in *From* and the right side in
  *To*, then *Compare*. When the base moved, the left revision is replayed
  onto the right one's base with `git merge-tree`, without touching a work
  tree, so renames on the base branch are followed. Files that don't replay
  cleanly are flagged and keep git's conflict markers, so you see how the
  conflict was resolved. A sentence over the diff names the range, or its
  preset, how many commits are new or rewritten and by whom, whether the
  base moved, about how long the review takes and what you marked reviewed,
  and lists the new commits.
- **Commits tab**, beside *Changes*, the files of the diff: `git range-diff` between two revisions, which pairs the
  commits and shows how each patch changed; the tab says how many commits
  of the right side are new. Resting the pointer on the tab, or on a link
  to a view of the stack, starts computing it, so it is mostly there by
  the click.
- **Stacks**: a pull request based on the branch of another open one is
  stacked on it, as Graphite, git-spice, spr or a hand-made stack leave them.
  A strip under the title shows the stack from its base branch up, the list
  says which pull request a row is stacked on, and *Whole stack* shows all
  of its changes in one diff, each file tagged with the pull requests that
  change it. The *Stack* tab of the left column lists every pull request of
  the stack; pick any stretch of it, from one up to another. A fork's
  branch, the default branch, a branch two pull requests share and one more
  than five are based on, like a develop branch, start no stack. Each pull
  request is taken at its latest revision: one not stacked again on the
  latest of the one below gets its own changes replayed onto it, as
  restacking would, and is flagged, with the files that do not replay
  cleanly. *Since my review* compares with the revisions you marked
  reviewed, replayed onto the stack's base when it moved, so only what the
  authors changed shows; a pull request without a mark, and the ones above
  it, show in full, and the Commits tab pairs each one's commits. *Mark
  stack reviewed* marks every pull request shown. The pull requests of a
  stack get tracked when you open it.
- **Commit-by-commit diffs** of any revision, from its commits in the
  *Revisions* tab or the new commits listed over the diff, with prev/next
  navigation. Commits that are new or rewritten since the previous revision
  are marked.
- **Updated since you looked**: opening a pull request remembers the head
  its branch had, force pushes included. The list puts the ones pushed to
  since you last opened them in *Updated since you looked*, with the
  revisions that came since, and the ones nothing was pushed to since in
  *Up to date*, in the muted text of what you have read. *Pushed since you
  looked* and *Pushed since your review*, in *More*, keep the pull requests
  pushed to since you last opened them, or since the revision you marked
  reviewed, in any section: unlike the sections, they keep drafts and your
  own pull requests too.
- **Mark reviewed**: next time, the pull request opens on the changes since
  the revision you marked. The list puts the ones with newer pushes in
  *Changed since your review*, with the revisions that came since and
  about how long they take to review.
- **Viewed**: ticking *Viewed* on a file keeps, with the pull request, the
  blob the file has on the right side of the diff. In a diff that shows the
  whole of the file's changes, as GitHub's does, that is from the base or
  from the revision you marked reviewed, the file then shows as viewed in
  every diff of the pull request, and of its commits, whose right side has
  that same blob, in any browser: a push that leaves the file alone keeps
  the mark, one that changes it, a rebase that brings it changes from the
  base too, clears it. Any other diff, a commit or a range from another
  revision, may show only part of the file's changes: there the box reads
  *Viewed · r2→r5* (*Viewed · this commit* in a commit), and the mark holds
  only in a diff between the same two versions of the file. The *Files*
  tab ticks the files viewed and counts them on a meter. The diff of a
  stack shows each pull request whole: a file is viewed when a member shown
  has it marked at the blob it has on top of the stack, and ticking it
  marks it on the members whose own changes touch it. A mark made in one
  diff does not undo one made at another blob in another.
- **Viewed on GitHub**: the marks of the whole file at the blob it has in
  the pull request's diff on GitHub, from the merge base to the latest push,
  are GitHub's own *Viewed*. Opening a pull request, and syncing it, read
  GitHub's: the first time dejadiff sends GitHub the marks it has there, so
  neither loses one, and from then on GitHub's hold, so a file ticked or
  cleared on GitHub is on dejadiff too. Ticking or clearing one in dejadiff
  tells GitHub first, and when GitHub says no the box goes back with its
  error. GitHub marks a file as its latest push has it, so a mark that lands
  on a push dejadiff has not synced yet is taken back, and the error says to
  sync. The pull requests of a stack are read when the diff of the stack
  shows them. Marks at older blobs, and the ones that hold for one diff
  only, stay in dejadiff: GitHub has no diff to keep them in.
- **CI status**: a glyph before the title of each row of the list and next
  to the state in the header of the pull request says whether the checks
  of its head pass (✓), fail (✗) or still run (●); its tooltip says it in
  words. No glyph means the head has no checks. The state comes with the
  list and each sync, so it is as fresh as the row it sits on. Click the
  glyph in the header to list the checks under it, failing ones first,
  each linked on GitHub, and from then on it counts the failing or pending
  ones; an Actions job that did not pass folds its steps open with
  *Steps*. *Refresh* asks GitHub again.
- **Review threads**: the review threads of the pull request, read from
  GitHub when you open it and at each sync that brings a push, are listed
  at the top of their file, in every diff that shows the file: on which
  line, or on the file, tagged *resolved*, *outdated* or *pending* (a
  review of yours not submitted on GitHub), each comment with its author,
  tagged *bot* when an app wrote it, and its age, and the thread with a
  link to it on GitHub. Their text shows as written, never as HTML, so a
  script in a comment is only text. *Review threads* in the *View* menu
  picks which ones the files show: *Open* (the default), *All*, or *None*;
  *Show threads by bots* leaves out, when off, the threads only apps
  wrote, as Copilot's reviewer. A resolved thread folds to one line, its
  first words, and opens on a click. A thread with a reply of yours always
  shows. A file counts the threads it leaves out, with *Show* to show them
  in that file. The sentence over the diff counts the open threads on files
  it does not show, with a link to the diff from the base, which shows
  them all, and in the *Files* tab a file's row counts its open threads.
  Placing threads under their lines is still to come.
- **Writing a review**: comment on a line, on a file, or answer a thread,
  and post it all to GitHub as one review. Clicking a line number opens a
  box at the foot of the diff, over the keys at the bottom of the window,
  *Comment* in a file's header comments on the file, *Reply* answers a
  thread; `Ctrl-Enter` saves, and `Esc` goes back to the diff with the box
  and its text kept. Each comment is a draft, kept with the pull request on
  the server, so a reload or another browser finds it: under its line,
  wherever the file is as it was when you wrote it, listed at the top of
  its file, and counted, in the accent, on the file's row of the *Files*
  tab. GitHub takes a line comment only on the pull request's diff at its
  latest push, on a changed line or one of the 3 around it, so lines take
  one only where the right side of the diff is the latest revision, and the
  left side only in the diff from the base; the sentence over the diff says
  so when the view takes no line comments, its tooltip has GitHub's whole
  rule, and the box of any other line says why it takes none and offers to
  comment on the file. With difftastic or delta, which
  draw no lines of their own, only files take comments. *Submit review*, in
  the bar with the number of your drafts, lists every draft, takes the
  review's own text and *Comment*, *Approve* or *Request changes*, and says
  where it posts, as whom and on which push, before *Post review* posts it,
  which the header and the bottom of the window then say. A push since
  leaves a comment in place when it leaves its file alone; one on a file it
  changed is named, to delete or write again, and a push dejadiff has not
  synced stops the post until you sync. The review starts pending on
  GitHub, takes each comment and is submitted; when a step fails, it is
  deleted again, and the drafts stay. Posting needs a token that can write
  pull request reviews, the `repo` scope that `gh auth login` grants, or
  *Pull requests: write* for a fine-grained token; without it GitHub's
  refusal shows, with what the token needs. A review you started on GitHub
  and did not submit stops the post until you submit or discard it there,
  and your own pull request takes *Comment* only.
- **Review effort**: how long a careful review takes, from XS (a quick look,
  up to 50 lines) through S (200), M (400, one sitting) and L (1,200, half a
  day) to XL. It counts added lines, removed lines at half and a minute a
  file, at 300 lines an hour, after the code review research of SmartBear and
  Cisco, Kemerer and Paulk, and Google. A moved line counts once, as a
  removed line. Generated files, pure renames and
  the lines of deleted files are left out. The list shows it for the latest
  revision and, once you marked one reviewed, for what changed since; the
  compare view for the diff it shows. A chip reads the level and about how
  long the reading takes, as *M · ~45 min*; hover it for what it counted.
  A pull request synced before dejadiff estimated effort gets its estimate
  the next time the list shows it; one estimated before dejadiff counted
  moved lines keeps its estimate until the next push, or *Sync with
  GitHub* in the ⋯ menu of the pull request.
- **Generated files**: a file counts as generated when `.gitattributes` marks
  it `linguist-generated` or `linguist-vendored`, as on GitHub; when it
  starts with a `Code generated … DO NOT EDIT.`, `@generated` or
  `<auto-generated` line; or by its path (`*.pb.go`, lock files, `vendor/`,
  minified files, snapshots and the like; a Go file only by its header).
  `linguist-generated=false` keeps a file hand-written, and
  `linguist-vendored=false` turns off the paths of vendored code for it.
  Generated files wear a dashed tag that says why, come
  last in the file tree and the diff in a group of their own (or stay in
  place, with *Group generated* off in the *Files* tab), and their diffs start
  closed. The counts keep their lines apart.
- **Code owners**: the files of a diff come by code owner, after the
  CODEOWNERS file GitHub reads (`.github/CODEOWNERS`, else `CODEOWNERS`,
  else `docs/CODEOWNERS`) on the base branch as it was at the latest push,
  when GitHub asked the code owners for their reviews; the last rule that
  matches a file decides. First *Your review*: the files whose owners
  are you, or a team you are in, through a team under it too; on a pull
  request of yours, or a stack of yours, it reads *Owned by you*. Then a
  group for each other set of owners, then the files no rule gives an
  owner. A file's header names its owners, yours lit, a team without its
  organization (`backend` for `@acme/backend`); resting the pointer on them
  shows their full names and the rules of CODEOWNERS that decide the file.
  dejadiff asks GitHub who the token is and its teams in the repository's
  organization, which takes the `read:org` scope that `gh auth login`
  grants; without it only the files you own yourself count, and the file
  tree says so. An owner named by an email address is never taken for you. A
  diff waits a second at most for GitHub's answer, and is drawn again when
  it comes. Turning *Group by owner* off, in the *Files* tab, leaves the
  files in place, the ones you own marked with a dot; with *Group
  generated* on, the generated files come last of their group. The whole
  stack takes the owners of its bottom's base branch for every member.
  After a rebase GitHub may also ask the owners of files that came in from
  the base branch, which are not the pull request's: dejadiff leaves them
  out.
- **Massive diffs**: a diff arrives as its list of files with their line
  counts; a file's patch is fetched when the file is open and near the
  screen, the files on screen first, batched with its neighbours (with an
  external engine each file on its own, so it shows as soon as it is
  rendered), and a big patch is drawn 400 lines at
  a time as you scroll, dropping what is far away. Files over 2000 changed
  lines start closed, lines over 1000 characters are cut until clicked. A
  diff of 2000 files and 280k changed lines opens in under half a second and
  scrolls through a 120k-line file without stalling.
- **Moved code**: lines removed in one place and added in another, within a
  file or across files, are dimmed in the built-in view. They are found
  much as `git diff --color-moved` finds them: runs with 20 letters or
  digits in all, as for git, and, unlike git, at least 3 lines that have
  one, so a closing brace or an error check does not count. A run may
  change its indentation, by the same amount on every line; the same lines
  indented again in place have not moved. A line edited inside a moved
  block shows as changed. The first line of a move links to where it went
  or came from. A removed line moves once, with the longest run that takes
  it, so a shorter copy shows as new code. Generated files take no part,
  and a diff of more than 100,000 changed lines, theirs included, is not
  searched.
- **Moved files**: a deleted file and an added one where a third or more
  of the smaller one, and a fifth of the bigger, moved to or from the other
  show as one renamed file, `old → new`, with only what changed in it. Git,
  and GitHub, pair a rename only when half of the bigger file is the same,
  so a file that moved and grew or shrank, such as a test moved with its
  package and extended, would show as a deletion and an addition with
  every kept line marked moved. The diff of a revision from its base keeps
  them apart, as GitHub lists them, so that review threads, line comments
  and *Viewed* go by GitHub's paths there.
- **Diff engines**: in the *View* menu of the bar, pick the built-in view,
  [difftastic](https://difftastic.wilfred.me.uk/) (`difft`, syntax-aware) or
  [delta](https://dandavison.github.io/delta/) (`delta`, syntax
  highlighting). An external engine renders each file on the server when the
  page loads it, laid out for the page's width and theme; files over 256 KB
  and binaries keep the built-in view. Engines that are not on `PATH` show
  as not installed.
- **Themes and styles**: the button at the right of the top bar picks three
  things apart, and the browser remembers them. The theme colours the page:
  System (as the operating system), Light, Dark, Dark dimmed, and a light
  and a dark high contrast. The diff theme colours the code: Auto (the
  page's), the GitHub ones, Solarized light and dark, and Dracula; delta
  follows it. The style shapes the page: Classic; Compact, smaller and
  denser, for big reviews; Cyber, a heads-up display with cut corners and a
  glow; and Terminal, all monospace and square.
- **Syntax colours**: the built-in view colours code by its language, told
  by the file's name: Go, TypeScript and JavaScript (JSX too), Python,
  shell, YAML, JSON, SQL, Markdown (its fenced code too), HTML and XML,
  CSS, Terraform, Dockerfile, Makefile, TOML and INI, Protobuf, Hurl, and
  more; other files stay plain. Each side of a hunk is coloured from its
  first line on, so a comment or string that opened above the hunk is not
  known. Moved code stays dimmed.
- Unified/split view and hide whitespace, in the *View* menu, which the
  browser remembers; word-level highlights.
- **Keys, as in vim**: every page works from the keyboard. `?` lists the
  keys, or the button in the top bar does.

## Keys

The keys work as vim's normal mode whenever the focus is not in a text box
or a list box; `Esc` leaves one and keeps its text. A count before a key
repeats it, as `5j`, and the keys typed half way show at the bottom right.
The keys of the page show at the bottom of the window, where the command
line and messages also show, and, while the box of a review comment has the
focus, its own keys; a window 720 pixels wide or narrower leaves them out.

- **Moving**: `j`/`k` go to the next or previous item: a pull request of the
  list or the header of a folded section, a file of the diff, a commit of
  the Commits tab, a link of the left column: a file of its tree, a
  revision or one of its commits, a pull request of the stack, a view of
  the nav. `gg` and `G` go to the first and the last, `12G` to the
  twelfth, and `Ctrl-d`/`Ctrl-u` half a screen. In a diff the current file
  is the one under the bars, as it always was, or the one the keys put the
  focus on; `Enter` opens or closes it.
- **Panes**: `h` goes to the left column, on what the page shows: in the
  *Files* tab the file under the bars; in the *Revisions* tab the commit
  shown or the revision on the right; in the *Stack* tab the top of the
  stack shown; on the list the view lit in the nav, else *All open*. `l`
  goes back to the list or the diff. `Enter` opens the link with the focus,
  and the focus stays on it, so `j Enter j Enter` steps through the files
  or the revisions. The files of the left column take one stop of `Tab`,
  and so do its revisions and the pull requests of its stack: the one the
  focus was on last. Its tabs take one stop too, the one shown: the arrow
  keys go to the other, and `Enter` shows it.
- **Folds**: `za` opens or closes the file, from the diff or from its row
  in the file tree, the commits of a revision in the *Revisions* tab, the
  section of the list the cursor is in, or the nav when the cursor is in
  it; `zo` and `zc` open and close it, `zR` and `zM` all the files, all the
  sections, or the commits of every revision. A list that shows one
  section, or is not grouped by status, says so.
- **Reviewing**: `]c`/`[c` go to the next or previous hunk, through the open
  files; with difftastic or delta, which draw no hunks, from file to file.
  `v` ticks Viewed. `]r`/`[r`, or `J`/`K`, step through the pushes, showing
  what each one changed; in a commit, through the commits of its revision.
  `c` opens the *Compare* menu: there `j`/`k` go down and up the column
  of the radio with the focus, `f` and `t` tick *From* and *To* on its
  row, `Space` ticks the radio with the focus, `Enter` compares, and `Esc`
  or `c` closes it. `gt`/`gT` switch Changes and Commits; with the cursor in
  the left column, its *Files* and *Revisions* tabs; on a list the
  repository, in the order of the nav. `gs`
  switches this pull request and the whole stack. `-` goes up, as in
  vim-vinegar: from a commit to its revisions, from a pull request to the
  list, where the focus is on its row; when opening it moved it into a
  folded section, such as *Up to date*, the focus goes to the row now in
  its place and the bottom of the window says where it went.
  `Ctrl-o`/`Ctrl-i` go back and forward.
- **Searching**: `/` focuses the filter box of the list, and `Enter` there
  goes to the first pull request. On a pull request it finds a file by its
  path, or a commit by its subject, as you type (lower case matches either
  case), and `n`/`N` find the next and the previous. With the cursor in the
  file tree, `/` focuses its filter box, which hides the files whose path
  does not hold the text, in the tree and not in the diff; `Enter` or `↓`
  there goes to the first file left, and `Esc` back to the file the cursor
  was on. `]]`/`[[` turn the pages of the list.
- **Commands**, after `:`: `:w` marks the revision on the right, or the
  stack, reviewed; on the list `:w name` saves the filters as a view
  (`:w! name` replaces it) and `:w` alone updates the view picked. `:wq`
  (or `:x`) marks and goes up, `:q` goes up. `:e owner/repo#123` opens a
  pull request or a repository, `:e` alone syncs this one, `:e!` rebuilds
  every revision. `:12` goes to item 12. `:set split`, `nosplit`, `ws`
  (`iwhite`), `nows`, `threads=all` (or `open`, `none`), `nobots`,
  `engine=delta`, `theme=dark`, `difftheme=dracula`, `style=terminal`
  change the options, `:set` alone lists them, and
  `:colo dracula` sets the diff theme.
- **Everything else**: `Tab` reaches every control, `Space` and `Enter` use
  it. In an author or label picker, `↓` or `Enter` goes from its box to the
  entries, `j`/`k` move among them and `/` goes back to the box; a picker
  closes when the focus leaves it. In the *Effort*, *More*, *Sort*, *View*
  and ⋯ menus `j`/`k` move and `Enter` or `Space` ticks; `Esc` closes them.
  In the box of a review comment, `Ctrl-Enter` (`Cmd-Enter` on a Mac) saves
  the draft.

The keys take `Ctrl-d`, `Ctrl-u`, `Ctrl-o` and `Ctrl-i` from the browser,
never in a text box. Extensions such as Vimium and Tridactyl take the keys
first: exclude dejadiff's address in them.

## How it keeps old revisions

Each repository is mirrored as a bare repo under `<data>/repos/`, where a
name Windows keeps for a device, like the `con` organization, gets an `@` in
front. Every
revision's commit is fetched by SHA and pinned under `refs/dejadiff/pull/<n>/`,
so commits dropped by a force push stay around locally even after GitHub
garbage-collects them. The background poller makes sure that happens soon
after each push of a tracked pull request. Revisions GitHub had already
dropped before dejadiff saw them show up as unavailable.

Nothing is downloaded twice: a sync asks GitHub only for the force pushes
newer than the ones it keeps, fetches only the commits the mirror lacks,
all of them in one fetch, and computes only the new revisions. *Sync with
GitHub*, in the ⋯ menu of a pull request, computes all its revisions again.

Tracked pull requests live in `<data>/state.json`, with the review you are
writing on each, saved views in `<data>/filters.json`. Stop watching and
Remove forget the drafts of a review not posted yet. The server only answers
on localhost, because it acts with your GitHub token.
