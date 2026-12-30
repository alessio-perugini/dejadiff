# dejadiff manual

Everything dejadiff does, in detail. For a short introduction, see the
[README](../README.md).

## Run

```sh
go run ./cmd/dejadiff   # http://localhost:7777
```

It runs on Linux, macOS 13 or newer and Windows 10 or newer, on amd64 and
arm64, built with Go 1.27. Flags: `-addr` (default `127.0.0.1:7777`), `-data`
(default `~/.local/share/dejadiff`, or `$XDG_DATA_HOME/dejadiff`), `-poll`
(background sync of the watched repositories, default `10m`, `0` disables),
`-jira-url` and `-jira-projects` (the Jira links, below).
Keep `-addr` on a loopback address: dejadiff only answers requests for
`localhost` or a name under `.localhost` (`http://dejadiff.localhost:7777`
works with no setup), but that is a Host header anyone who reaches the port can send,
and the API acts with your GitHub token.

It needs git 2.52 or newer on `PATH` (`git diff --max-depth`) and stops at
the start with an older one. The git of Xcode, of Debian and of Ubuntu
before 26.04 is older: install one with `brew install git` on macOS,
`winget install --id Git.Git` on Windows, or from `ppa:git-core/ppa` on
Ubuntu. It authenticates with `GH_TOKEN`/`GITHUB_TOKEN`, or with
`gh auth token`. On Windows a file whose name is not UTF-8 shows no diff: a
command line is UTF-16 there, so git cannot be given its name.

With `-jira-url` (or `DEJADIFF_JIRA_URL`) set to your Jira, as
`https://example.atlassian.net`, the Jira keys a pull request names, as
`ABC-123`, link to `<url>/browse/ABC-123`: on its inbox row and in the
header of its page. The keys come from its title and head branch, as
`team/ABC-123_short_description`, and on its page from its description
too. A key is upper case, two letters or more, a dash and a number, with
no letter or digit right before or after it. `-jira-projects` (or
`DEJADIFF_JIRA_PROJECTS`), as `ABC,XYZ`, takes only those projects; with
none, any project is taken but `UTF-8`, `SHA-256`, `ISO-8601` and the like.
dejadiff never calls Jira: it only links. Without a URL it shows no link.

Open a repository (`owner/repo`) or a single pull request (its URL or
`owner/repo#123`) from the box in the top bar, or from the first page's
own while nothing is tracked yet, or swap `github.com` for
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
again in a new shell. The image, on Alpine, has git, difftastic, delta and `ocr`,
keeps its data in the `dejadiff-data` volume and runs dejadiff under tini,
which reaps the processes git leaves behind. Publish the port on
`127.0.0.1` only, as above, for the reason `-addr` stays on loopback. Flags
after the image name add to the image's own
(`docker run … dejadiff -poll 0`). Compose passes `DEJADIFF_JIRA_URL` and
`DEJADIFF_JIRA_PROJECTS` from your shell or `.env`, when set. A bind mount of a host directory as
`/data` needs `--user "$(id -u):$(id -g)"` to write to it.

The AI review needs a model provider, set once in the container and kept in
the `dejadiff-data` volume, under `/data/ocr`; the image has no key. Set it
there, with the container's name or id for `docker exec`:

```sh
docker compose exec dejadiff ocr config provider
```

or copy the settings `ocr` has on your computer, its key included:

```sh
docker compose exec -T dejadiff sh -c 'umask 077; mkdir -p /data/ocr; cat > /data/ocr/config.json' < ~/.opencodereview/config.json
```

It is a copy: a change on your computer needs copying again. An
`api_key_cmd` runs in the container, which has no password manager: use a
key there. `ai-models.json`, if you have one, goes to `/data` the same way.
A model on your computer, as Ollama's, is at `http://host.docker.internal`
rather than `localhost`, and must listen on more than loopback; with
`docker run` on Linux add `--add-host host.docker.internal:host-gateway`,
which Compose has.

`docker buildx build --platform linux/amd64,linux/arm64 -t dejadiff .`
builds the image for both: Go cross-compiles, but installing the other
architecture's packages needs QEMU emulation, which Docker Desktop has, and a
builder that keeps multi-platform images.

## What you get

- **Open pull requests** of every watched repository (one with tracked pull
  requests), as an inbox: in sections by review status, what needs you
  first. *Needs your review* has the ones GitHub asks your own review of,
  *Needs your teams' review* those it asks the review of a team you are in,
  *Changed since your review* the ones pushed to after the
  revision you marked reviewed, *Updated since you looked* the ones pushed
  to since you last opened them, *Not opened yet* the ones you have not
  opened here, *Not reviewed yet* the ones you opened but have reviewed no
  revision of, by marking it or by approving or requesting changes on
  GitHub, and *Up to date* the rest, nothing pushed since you last
  reviewed them. *Your pull requests*, the ones you opened, and
  *Drafts*, the drafts of others, come last whatever their state, then
  *Snoozed*. Each pull
  request is in one section, the first of that order that holds, the
  snoozed ones, your own and the drafts first; a sync never moves one to
  another, opening it or marking it reviewed can, and so can GitHub asking
  a review or no longer asking it. dejadiff tells your own by the login of its
  token: without GitHub it cannot, and they fall where the others would. *Snooze*, the clock at the end of a
  row's title while the pointer is over it, or in the ⋯ menu of a pull
  request's header, takes one out of its section until its next push,
  until its checks pass, until it is approved, until tomorrow at 9:00 or
  for a week. *Until its checks pass* shows only while the head has checks
  that have not passed, *Until it is approved* only while GitHub requires
  a review it has not got. A new revision wakes it whichever you pick, and
  so does the date passing, or the checks or the approval as the latest
  listing or sync sees them, and then it goes back to the section it would
  be in. Its row in *Snoozed* says what it waits for, *until checks pass*,
  *until approved* or a date, and has *Unsnooze*. The snooze is kept with the pull request, so every browser
  sees it.
  To act on several pull requests at once, select their rows: a row's
  checkbox shows in the place of its review mark while the pointer is over
  the row or the focus on it, and on every row while any is selected. `x`
  selects the row with the focus or clears it, Shift-click picks every row
  from the one picked last to it, and the checkbox over the list selects
  every row shown, or none. A bar over the list then counts them and has
  *Snooze*, with the choices of a row's, *Unsnooze*, *Mark seen*, which
  marks each seen at its latest push as opening it does, so it leaves
  *Updated since you looked* or *Not opened yet*, *Approve*, and *Clear*;
  `Esc` clears too. *Approve* posts an approving review on GitHub for each
  pull request a bot opened (Dependabot, Renovate or another app) whose
  checks pass, at the push dejadiff synced; it asks first, saying how many,
  and never takes one a person opened, yours included. An action that does
  not apply to some of the rows, as *Until its checks pass* to one whose
  checks pass, *Unsnooze* to one not snoozed, *Mark seen* to one seen
  already or *Approve* to one with failing checks, leaves those out: the
  bar says *2 of 5* next to it, and the message after it how many it skipped. The selection
  stays while the rows do, through a sort, a filter or a fold, and keeps
  only the ones still shown.
  The nav on the left lists the sections, and a click on one shows it
  alone. Its counts keep to every other filter, so they add up to the pull
  requests the list shows; a section with none is dimmed. *Up to date*,
  your pull requests, the drafts and *Snoozed* start folded, a header alone where
  their rows would be. A click on a folded header opens it, a click on the
  arrow of an open one folds it, `za` does either, and the browser
  remembers. Resting the pointer on a section's name says what it holds. A section is its name, its count and how long
  reviewing all of it takes, folded or not, with no mark
  of its own: *Needs your review · 5 · ~2h10*. *Group by status* off shows them all in one list by the
  sort, which says its review time in its head. A draft its section does not name, as your own, says *draft* after its number. In sections,
  the list is one page with the first 10 pull requests of every open
  section, so each shows however long the ones before it; a section with
  more ends in a link that shows it alone. A section alone, or the list not
  grouped, has 25 per page. The rows come most recently updated first
  unless sorted otherwise; a sort orders the rows within each section. The
  rows of the reviews asked of a team say *asks @team* first after the
  title, as do the rows not grouped that ask your own review, *asks you*,
  and the title's tooltip says it too. After it, or alone in *Needs your
  review*, comes how long ago GitHub asked that review, *asked 3d ago*, its
  date in the tooltip: the latest request, so one removed and asked again
  counts from the new one. GitHub tells it from the last 100 review
  requests of the pull request, and a request older than those shows none.
  GitHub tells who it asks in its listing, which a page drawn before GitHub
  answers does not have yet. Each row of *Your pull requests* has a line
  under its title that says what comes next for it, the first that holds:
  *Conflicts with the base*; *Failing:* and the first check that fails,
  linked to its log, once dejadiff tracks the pull request (*Checks
  failing* until then); how many review threads wait on your reply;
  *Changes requested by @bob*, until you ask them again; *Draft: mark it
  ready for review*; *Waiting on* the reviewers GitHub still asks, code
  owners first, and how long ago the first of them was asked; *Needs an
  approval, nobody is asked* when the reviews the repository requires are
  missing and GitHub asks nobody; *Checks running*; else *Ready to merge*,
  followed by *Merge…*, which opens the same dialog as the pull request's
  ⋯ menu.
  The code owners are those of the files of its diff, which dejadiff knows
  once you opened the pull request here. Unless sorted otherwise, the
  section puts the ones waiting on you first, in that order with *Ready to
  merge* last of them, then those waiting on a review or on their checks.
  The line too needs GitHub's listing. The
  head of the list counts the pull requests the folded sections hold apart,
  as the list leaves them out, and the head and the foot of the list say
  which rows of how many the page shows, when the list takes more than one. The poller syncs the 25 most recently updated pull requests right
  away when dejadiff starts and on every poll; the page you open is synced
  when you open it, whatever the grouping, and after that the poller keeps
  its pull requests current. A sync only asks GitHub for the pull requests
  that are new or got pushed to, all of a page in one query and one fetch.
  The list itself is shared by the poller and the pages: asked for again
  within 15 seconds it stands as it is, unless a sync found one of its pull
  requests moved or no longer open, and later GitHub is asked only for the
  pull requests updated since: first which ones, then the details of the
  open ones, in batches asked all at once, so the list after a day away
  comes in a few seconds. Every poll lists them all again, the same way:
  first the numbers of the open ones, then their details in batches asked
  all at once, about ten seconds for 200; this also picks up labels
  renamed, recoloured or deleted. The tracked pull requests
  it shows unmoved count as synced, so opening one from the list does not
  ask GitHub again. Asking GitHub takes up to a few seconds, so meanwhile a
  page shows the list, and a pull request its stack, as dejadiff last
  listed them, with a pulsing dot on the list's ⋯ button, or on the
  stack's *Whole stack*, until GitHub answers; right after it starts, the list shows the pull requests it
  tracks as they were last synced, without their stacks. Without GitHub
  they stay, with the error. The tracked pull requests that are no longer
  open fold away under the list, in *Closed, still tracked*, which the
  nav's entry of that name opens: each with a dot of its state's colour,
  its state and revisions, and *Remove*, which stops tracking it: at once
  for a merged one, after asking for one closed unmerged. *Stop
  watching*, in the ⋯ menu at the head of the list, forgets the tracked
  pull requests of a repository; its mirror and saved views stay. Each row
  shows the title, its number, the pull request it is stacked on and its
  labels, but the ones the list is filtered by; what was pushed since your
  review or since you looked, as *r3 → r5*, or *→ r5* where the head you
  reviewed or saw is no revision dejadiff has, with *since review* or
  *since seen* after it where its section does not say which, else its
  revisions and force pushes; the size of the latest revision without its
  generated files, which its title counts apart; its review effort; its
  author; and when it was last updated, with the last push and the last
  sync on hover. Under the title, small chips say *approved* or *changes
  requested*, GitHub's review decision, and *conflicts* when it conflicts
  with its base; nothing while a required review is still awaited, or
  before GitHub has computed the merge, which the next poll picks up. With
  a Jira URL set (see *Run*), a chip after its number names each Jira
  ticket its title or head branch names, *ABC-123 ↗*, and opens it in Jira
  in a new tab. An
  amber speech bubble counts the review threads waiting on your reply, by
  the rule of *Your turn* in *Conversations*: open, and the last word
  someone else's, on your pull request or in a thread you wrote in. It
  reads the last 20 threads of each pull request, so a reply in an older
  one shows only in *Your turn* once you open it; *Waiting on your reply*,
  in *Pushes*, or `is:waiting` keeps the pull requests it counts, in any
  section. A grey *idle 12d* chip marks a pull request gone quiet: no
  activity for 7 days or more, the date of the last one on hover.
  Activity is GitHub's last update of the pull request, which a push, a
  comment, a review or an edit moves. Drafts and snoozed pull requests
  never get it, since they are quiet on purpose. `:set idle=14` changes
  the days, `:set idle=0` turns the chip off, and `:set idle` tells the
  days set; your browser remembers them. *Idle 7d or more*, in *Pushes*,
  or `is:stale` keeps those pull requests, in the address and in saved
  views like the other filters; a saved view counts by the days you set.
  A click anywhere on a row opens it. Filter by text, by authors
  and labels, by review effort (*Effort*), by drafts, force pushes, pushes
  since you looked or since your review, replies waiting on you and idle
  pull requests (*Pushes*), and by review decision, failing checks and conflicts
  (*Review*).
  The text box searches as GitHub does: each word must show in the
  number, title, author or branch, in either case, and a `"quoted
  phrase"` as it is; `OR` keeps either side, `NOT` or a `-` before a word
  leaves out what holds, `AND` may join words too, and parentheses group:
  `(login OR auth) -label:wip`. `NOT` binds tightest, then `AND`, then
  `OR`; the operators count only in upper case. `label:`, `author:`,
  `branch:` and `title:` look at that field alone (a label or author by
  its whole name), `is:draft` and `is:ready` at the draft state,
  `is:snoozed` at a snooze not woken yet, `is:waiting` at the threads
  waiting on your reply, `is:stale` at the idle chip, `is:conflicting` at a conflict with the base, `review:approved`,
  `review:changes_requested`, `review:required` and `review:none` at the
  review decision, as on GitHub, and `checks:failing`, `checks:pending`,
  `checks:passing` and `checks:none` at the checks of the head. A search
  cut short reads as far as it makes sense: a missing `)` closes at the
  end. A long search wraps over as many lines as it takes, so it always
  reads whole, and its `×` clears it. While you type, a list under the box suggests for the word at the
  caret the qualifiers and operators it begins, the labels (with how many
  open pull requests have each) and authors after `label:` and
  `author:`, and the labels and authors a bare word begins; `↓`/`↑`
  pick one, `Tab` takes the one picked or the first, `Enter` the one
  picked (with none picked it searches as before), a click takes one
  and `Esc` closes the list.
  Authors and labels are picked from searchable lists: a tick keeps the
  pull requests with one, *not* leaves them out, like your own, a bot's or
  the *wip* ones; a pull request needs every label ticked and one of the
  authors ticked. *not* shows on the entry under the pointer or with the
  focus, an entry left out is struck through, and the ones picked come
  first as a list opens. The levels of *Effort*, XS to XL, keep the ones
  picked: of the latest revision, as the list shows it, or with *Size what
  is left since your review*, which waits for a level or a sort by effort,
  of what is left for you, that is what changed since the revision you
  marked reviewed, all of it where you marked none, and nothing where you
  marked the head. Pull requests dejadiff has no estimate for yet, not
  tracked or synced before it estimated effort, wait out of a list filtered
  by effort while the page syncs them, 100 at a time, and lists them again;
  the count says how many still wait, and which failed, and the counts of
  the sections leave them out until they are sized. Clicking a label on a
  row filters by it too. A row shows its first three labels; with more,
  *+N* after them opens a list of them all, where a click filters by one
  too. Labels show as a dot in their GitHub colour and
  their name, whose `:emoji:` codes show as emoji; the chips of the filters
  keep the tint. Sort by the last update, the least recent first too; by
  number, which follows creation, newest or oldest first; or by review
  effort, the least or the most first: the level the list shows, then the
  minutes, of the latest revision or, with *Size what is left since your
  review*, of what is left for you. Pull requests without a level come last
  either way: the ones with nothing left for you, and the ones dejadiff has
  no estimate for yet, which the page syncs as it does for the effort
  filter, and puts in their place. A row pushed to since its last sync is
  placed by the estimate it had until the page syncs it, then takes its new
  place. *Waiting longest* puts first the reviews GitHub asked of you or
  your team longest ago, *Waiting shortest* the latest; the pull requests
  that ask neither, or whose request is older than those GitHub tells,
  come last either way.
- **Saved views**: *Save view…* opens a box next to the filters to name
  them, with the sort and the sections picked, and keeps them for that
  repository, on the server, so every browser, `localhost` and `127.0.0.1`
  alike, sees them; a name in use replaces that one's filters, as the
  button says. They line up in the nav on the left of the list, above it in
  a narrow window, under *Saved views*, each with how many pull requests it
  keeps: a click applies one, each is a link to open in another tab, and
  the one the list shows is lit and names the list. Next to each, ☆ makes
  it the default, ✎ renames it in place, Enter keeping the new name and Esc
  the old one, and × deletes it once you confirm, in place too. On a touch
  screen each view keeps its ☆, and the one the list shows ✎ and × as well.
  The button at the top of the nav folds it to a thin strip, or to its
  title above the list, and opens it again; the browser remembers. Change
  the filters of the one you applied and *Update* puts the change in it.
  The default applies when you open the repository: from the nav, the box
  in the top bar or a GitHub URL. The link back from a pull request returns
  to the list as you left it, when that was the last list you looked at,
  and opens the repository otherwise. A link that carries filters keeps
  them, and *Clear filters* shows every open pull request, most recently
  updated first, reload included, as its address says (`all=1`). The nav
  also lists the watched repositories, the one shown in bold with its count
  of open pull requests.
- **Revisions**: every head the branch pointed to, from GitHub's
  force-push events, every head a sync of dejadiff found, and the current
  head. GitHub keeps no record of a normal push, so pushes between two
  syncs come as one revision. When the pull request goes to another base
  branch, every revision is counted from that one, as GitHub does. A pull request left open syncs by itself
  when GitHub has something new for it, a push, a comment or a review: the
  page asks every 30 seconds while its tab is shown, and when it is shown
  again, with a conditional request that costs no rate limit while nothing
  changed. The header of a pull request counts its
  force pushes, and once it has scrolled away the top bar names the pull
  request after its number. The left column of a pull
  request has two tabs, *Files* and *Revisions*, and the browser
  remembers the one picked; the review threads have a view of their own
  (see **Conversations** below). Drag
  the column's right edge to widen or narrow it (or focus the edge and
  use the arrow keys); the browser remembers the width, and a double
  click on the edge puts it back. *Revisions* lists them oldest first under the day of
  their push, one line each: the revision, *first push*, *pushed*
  (fast-forward) or *force-pushed*, *rebased* when its merge base moved,
  a tick on the one you marked reviewed, and the time. The node on the
  rail tells the kind by its shape; the two revisions compared and the ones
  between them are banded. Opened, with its arrow (faint on a closed one
  until the pointer is on its line) or `za`, a revision
  shows its head commit, who pushed it when that is not the author, what
  that push changed, what the whole pull request held then, and its
  commits: the new ones first, then a line that unfolds the ones the
  revision before had already, which it does by itself when the commit
  shown is one of them; the one on the right opens by itself.
  What a push changed is its revision against the one before it that
  GitHub still has, the first one against its merge base, replayed as in
  any diff: `+186 −84 · 4 files`, *no change in content* when it only
  moved the branch to a new base (its kind says *rebased*, and its tooltip
  onto what), and the files that did not replay
  cleanly. The title of each line says it too. It is computed when the
  *Revisions* tab or the *Compare* menu asks for it, without whitespace
  or comment changes when the diff hides them, and never stored: with
  *Hide comments* a push that changed nothing but comments says *comments
  only*, and the title of one that changed more counts the files left out.
- **Diff between any two revisions** (`r2 → r5`) or of a revision against its
  merge base (`base → r5`), picked in the *Compare* menu at the left of the
  bar, which names the two revisions compared (`c` opens it). Its presets
  compare *Since your review*, the *Latest push*, *Since you last looked*
  (before this visit) and the *Whole pull request*, each up to the latest
  revision, sized when that is known; one that does not apply is only its
  name, with why in its tooltip. Under them every push, newest first, with
  its kind, what it changed, its commits and time: tick the left side in
  *From* and the right side in *To*, then *Compare*. When the base moved,
  the left revision is replayed onto the right one's base with
  `git merge-tree`, without touching a work tree, so renames on the base
  branch are followed. Files that don't replay cleanly are flagged and keep
  git's conflict markers, so you see how the conflict was resolved: each
  wears a *conflict* tag in its header and a `!` in the file tree. The
  diff starts right under the bar: a line over it shows only what is out
  of the ordinary, a range that only rebased (*Only rebased onto 956ac17,
  no change in content*), where comments go when not on these lines, and
  open review threads on files this diff does not show.
- **Commits tab**, beside *Changes*, the files of the diff: `git range-diff` between two revisions, which pairs the
  commits and shows how each patch changed; the tab says how many commits
  the right side has, merges left out as range-diff leaves them out. A
  line over them counts them by status, *13 unchanged · 6 new*, its
  unchanged, changed and new adding up to the tab's number, its dropped
  ones the left side's. Each commit is its status and its two sides
  (an unchanged one leaves its status unsaid, as the count says it),
  `3: abc1234 → 4: def5678`, in slots of one width so the subjects start in
  line: a commit both revisions share is written once, one rebased with
  its patch unchanged is `3: abc1234 ↻ 4: def5678`, and a new or dropped
  one leaves the other slot empty. A commit with no patch to show, new,
  dropped or unchanged, is a line; a changed one is a card, whose header stays
  under the bars while its patch scrolls by, and the patch folds on a click
  of the header, or with `za`. Resting the pointer on the tab, or on a link
  to a view of the stack, starts computing it, so it is mostly there by
  the click.
- **Base tab**, after *Commits*, only when the two revisions compared have
  different merge bases: what the base branch brought in between, which the
  Changes tab leaves out. It is the diff from the older merge base to the
  newer one, limited to the files the pull request changes in either
  revision, drawn like any other diff, under a list of the base commits
  that touched those files (`git log old..new -- <files>`), oldest first,
  each linked to GitHub. It explains a conflict resolution, or a change the
  author had to make after the rebase. Its *Viewed* ticks last while the
  page is open: the files there are the base's, so neither dejadiff nor
  GitHub keeps them.
- **Stacks**: a pull request based on the branch of another open one is
  stacked on it, as Graphite, git-spice, spr or a hand-made stack leave them.
  A strip under the title shows the stack from its base branch up, a pull
  request not stacked on the latest revision of the one below with a
  dashed edge, the list
  says which pull request a row is stacked on, and *Whole stack* shows all
  of its changes in one diff, each file tagged with the pull requests that
  change it (in the file tree a dot of each one's colour, five at most). The *Stack* tab of the left column lists every pull request of
  the stack; pick any stretch of it, from one up to another. Each is a row
  on a rail with no frame of its own, this pull request's title the one in
  bold. The rows outside a stretch fade, and its bottom and top say so in
  a tag that ends their numbers, clear of the tags of its state. A fork's
  branch, the default branch, a branch two pull requests share and one more
  than five are based on, like a develop branch, start no stack. Each pull
  request is taken at its latest revision: one not stacked again on the
  latest of the one below gets its own changes replayed onto it, as
  restacking would, and is flagged, with the files that do not replay
  cleanly: the first three, the others folded under their count, each
  linked to its file when the diff has it. *Since my review* compares with
  the revisions you marked reviewed, replayed onto the stack's base when it
  moved, so only what the authors changed shows; a pull request without a mark, and the ones above
  it, show in full, and the Commits tab pairs each one's commits, under a
  heading with its revisions and counts. The note
  over the diff is a sentence and a row of short facts, as a pull
  request's, and since your review lists each pull request with the
  revisions it went between. Both need a mark on the bottom of the stack;
  without one the note says so, and with one *Commits* goes to *Since my review* from *All
  changes*. *Mark stack reviewed* marks every pull request shown. The pull requests of a
  stack get tracked when you open it.
- **Commit-by-commit diffs** of any revision, from its commits in the
  *Revisions* tab or the *Commits* tab, with prev/next
  navigation. Commits that are new or rewritten since the previous revision
  are marked. A commit's message keeps to 80 columns, and one of more
  than ten lines shows its first eight, the rest under *N more lines*.
- **By commit**: the third tab beside *Changes* and *Commits* reviews the
  pushes of the range compared, *Since your review* say, together and one
  commit at a time: the commits the right revision has and the left one
  has not, all of them from the base, oldest first. The tab counts the
  ones viewed, `2/7`, and opens the first not viewed yet. The bar names the
  range and the commit, `r2→r5 · commit 3 of 7`, steps through the range's
  commits only (`J` and `K` too), and has *Mark commit viewed*, which
  marks it and goes on to the next one not viewed (`V`; on a commit viewed
  it clears the mark). Once every commit is viewed the bar offers *Mark r5
  reviewed*, as `:w` does. The marks are kept with the pull request, by
  commit, so a rebase that rewrites a commit clears its mark; GitHub has
  no Viewed for a commit and is not told. In the *Revisions* tab a commit
  viewed wears a tick.
- **Updated since you looked**: opening a pull request remembers the head
  its branch had, force pushes included. The list puts the ones pushed to
  since you last opened them in *Updated since you looked*, with the
  revisions that came since, and the ones nothing was pushed to since in
  *Not reviewed yet* until you review a revision, then in *Up to date*, in
  the muted text of what you have read. *Pushed since you
  looked* and *Pushed since your review*, in *Pushes*, keep the pull requests
  pushed to since you last opened them, or since the revision you marked
  reviewed, in any section: unlike the sections, they keep drafts and your
  own pull requests too.
- **Updates**: the bell in the top bar counts the open pull requests with
  something new for you, and so do the tab's title and icon: a review
  GitHub asks of you by name, review threads waiting on your reply (*2
  replies wait on you*), as the list's bubble counts them, or a push since
  you last opened one, after the revision you marked reviewed or not.
  Opening one clears it until the next push, or the next comment waiting
  on you; for drafts and your own pull requests only the replies count,
  and the snoozed ones and reviews asked of a team stay out. A snoozed one
  comes back when it wakes, by a push, a date, its checks passing or its
  approval, for whatever it has new then. The bell
  lists them, reviews asked first, then the replies, each opening its pull
  request. *Desktop notifications*, at its foot, off until you turn it on,
  says which pull request got new, while a dejadiff page is
  open and you look elsewhere; a click opens it. Three or more at once
  come as one.
- **Mark reviewed**: next time, the pull request opens on the changes since
  the revision you marked. The list puts the ones with newer pushes in
  *Changed since your review*, with the revisions that came since and
  about how long they take to review.
- **Next pull request**: on a pull request, `]p` opens the next one of its
  section of the list and `[p` the one before, in the order the list shows
  them: the filters and the sort of the view you opened it from, or of the
  whole list when you came from elsewhere, and in one list across the
  sections when the list is not grouped by status. A pull request stays in
  the section you found it in, though reviewing it moved it on. At either
  end they say so, *Last in Needs your review*, and never go on to another
  section. Once you post a review, or mark the revision or the stack
  reviewed, the bar shows *Next: #123 title*, a link to the next one, and
  the bottom of the window says it too. They go by the list dejadiff last
  had from GitHub, without asking it again.
- **Reviewed on GitHub**: approving or requesting changes on GitHub marks
  the revision you reviewed at the next sync, and at once when you post
  the review from dejadiff, also when a later push
  dismissed the review; a review that only comments does not. A later
  revision you marked by hand keeps its mark, while a mark you cleared comes
  back. When the author pushed on normally before dejadiff saw the commit you
  reviewed, that commit becomes a revision of its own, so the pull request
  still opens on what changed since your review. Only your last 20 such
  reviews and others' together are read, so one older than that is missed.
- **Viewed**: ticking *Viewed* on a file keeps, with the pull request, the
  blob the file has on the right side of the diff. In a diff that shows the
  whole of the file's changes, as GitHub's does, that is from the base or
  from the revision you marked reviewed, the file then shows as viewed in
  every diff of the pull request, and of its commits, whose right side has
  that same blob, in any browser: a push that leaves the file alone keeps
  the mark, and one that changes it clears it. A rebase changes the blob of
  every file the base touched, so when a new push gives a file viewed
  another blob, dejadiff compares the file's patch from its merge base, as
  `git patch-id` does, before and after: when the author's change to the
  file is the same, only on another base, the mark carries over to the new
  blob. A push that changes the patch, or a rebase that conflicted on the
  file, clears it. Any other diff, a commit or a range from another
  revision, may show only part of the file's changes: there the box reads
  *Viewed · r2→r5* (*Viewed · this commit* in a commit), and the mark holds
  only in a diff between the same two versions of the file. The *Files*
  tab ticks the files viewed and counts them on a meter. The diff of a
  stack shows each pull request whole: a file is viewed when a member shown
  has it marked at the blob it has on top of the stack, and ticking it
  marks it on the members whose own changes touch it. A mark made in one
  diff does not undo one made at another blob in another.
- **Next file not viewed**: `]u` and `[u` go to the next or previous file
  not ticked *Viewed*, in the order the diff shows them, the groups of code
  owners and generated files too, opening it and putting its header under
  the bars; `3]u` goes three on. Past the last file they go round to the
  first, saying so at the bottom of the window as vim's search does
  (*search hit BOTTOM, continuing at TOP*), and with every file viewed they
  say *Every file is viewed* and stay. With the cursor in the *Files* tab
  they move it to the row of such a file, or the head of a folded group
  holding one. *Go to the next file not viewed after Viewed* in the *View*
  menu, or `:set autonext`, has ticking *Viewed*, with `v` or its box, go on
  to the next file not viewed; it is off until you turn it on, and the
  browser remembers it.
- **Viewed on GitHub**: the marks of the whole file at the blob it has in
  the pull request's diff on GitHub, from the merge base to the latest push,
  are GitHub's own *Viewed*. Opening a pull request, and syncing it, read
  GitHub's: the first time dejadiff sends GitHub the marks it has there, so
  neither loses one, and from then on GitHub's hold, so a file ticked or
  cleared on GitHub is on dejadiff too. GitHub drops a mark when a push
  changes the file's blob; one dejadiff carried over a rebase it sends
  again. Ticking or clearing one in dejadiff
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
  list and each sync, so it is as fresh as the row it sits on. Beside the
  state of an open pull request, *Approved* or *Changes requested* and
  *Conflicts* say the same as the chips of its row. Click the
  glyph in the header to list the checks under it: the failing and pending
  ones, each linked on GitHub, then the passing and skipped ones folded
  under their count, open when nothing failed. From then on its tooltip
  counts the failing or pending ones; an Actions job that did not pass
  folds its steps open with *Steps*, the ones that passed folded the same
  way. *Refresh* asks GitHub again.
  A failed Actions job, and each failed step of it, has *Log*: the last
  50 lines of the step's log, as plain text without times or colours,
  opened at its end, with a link to the full log on GitHub. On the job
  it is the step that failed, found by the step groups and errors in the
  log, or the end of the whole log when there are none. The log is read
  from GitHub when you open it, never while listing or syncing, and up to
  16 MB. A token that may not read Actions logs (classic: repo scope;
  fine-grained: Actions read) gets a note that says so instead.
  A failed Actions job also has *Re-run*, and when more than one job
  failed, *Re-run failed jobs*, which runs every failed job of that job's
  workflow run again, with the jobs they need. Checks of other apps keep
  their link to GitHub. Each asks first (see *Merge and update the
  branch*), then the checks are read again and the pull request synced,
  which shows the jobs pending once GitHub has queued them. Re-running
  takes *Actions: write* with a fine-grained token, or the `repo` scope.
- **Merge and update the branch**: the ⋯ menu of an open pull request
  offers what GitHub lets you do now, read when the page opens and at
  each sync. *Merge…* when GitHub says it can be merged, with the methods
  the repository allows (merge commit, squash, rebase), the one GitHub
  offers you first picked; *Enable auto-merge…* instead when it waits on
  required reviews or checks and auto-merge is allowed, and *Auto-merge
  on* while it is. *Update branch…* when the base has moved on, by a merge
  or a rebase; a rebase rewrites the branch, and the next sync shows it as
  a new revision, as any force push. A merge takes GitHub's default
  commit message, squash included. No key merges: each opens a dialog
  that names the action, the pull request and the revision it acts on,
  such as *r3, 1a2b3c4*, and waits for you to confirm. The write tells
  GitHub the head you saw, so a push you have not synced makes GitHub
  refuse it; when GitHub already has a newer head the dialog says so and
  lets you sync first. A refusal shows GitHub's message in the dialog,
  with what the token takes when it lacks the permission: *Contents:
  write* and *Pull requests: write* with a fine-grained token, or the
  `repo` scope. The pull request syncs once GitHub took the write.
- **Description**: the description of the pull request, as GitHub renders
  it and sanitized again, as the comments are (see *Review threads*), is a
  card over the diff: who wrote it and when, a link to GitHub,
  where it is edited, and *Viewed*, which folds it until the description
  or the title changes (`v` and `za` work on it when it has the focus). A
  click on its header folds or unfolds it; a long one shows its first
  lines, the rest under *Show more*. Read from GitHub when you open the
  pull request, at each sync and after you post a review.
  *Viewed* keeps the title and the description's Markdown as the page
  showed them when you ticked it, so an edit made while the page was open
  still counts. When either changed since, the card unfolds with *Changed
  since you viewed it* and *Show changes*, which puts in place of the
  description what changed in its Markdown and title, by line with the
  changed words marked, as plain text, a few unchanged lines around each
  change. Ticking *Viewed* again takes what it shows now as the new
  starting point; clearing it forgets the old one.
- **Discussion**: the pull request's own conversation, outside the code,
  is the first entry of *Conversations* (see below) and what it shows
  first. Its card in the list gives the last words said, who said them
  and when, and how many comments and reviews there are. Read, it is a
  feed, oldest first under the day: the comments and the reviews at full
  length, a review's verdict and revision beside its author, and between
  them, as quiet lines, the opening, the pushes, each a link to what it
  changed with the one you marked reviewed tagged, and the reviews with
  no words. An app's comment, such as Copilot's, folds to its line and
  opens on a click. *Comment on GitHub ↗* opens the pull request there,
  and older comments GitHub did not send have a link there too. The code
  takes the whole width beside the left column: there is no column at
  its right.
- **Reviewers**: a line under the header of the pull request says who
  reviewed it, with the verdict of their latest review, approved (✓),
  changes requested (✗), commented (○) or dismissed (–), and who GitHub
  still waits for (●), people and teams. An approval or a request for
  changes outweighs a later comment, as on GitHub, and a reviewer asked
  again after a review waits, their last verdict in the tooltip. A review
  of an older revision than the head names it, such as *r4*, a link to
  what they have not seen: the compare from it to the latest revision,
  its size in the tooltip when dejadiff knows it already. A review of a
  commit that is not a revision dejadiff has says so in the tooltip and
  links nothing. On your own pull request, a reviewer of an older
  revision that GitHub does not wait for again has *Re-request*: it asks
  GitHub for their review again, and they show as waited for (●). When
  GitHub refuses, its message shows, with what the token takes when it
  lacks the permission. Each review links to it on GitHub. A second line,
  *Code owners*, has a chip for each set of code owners of the pull
  request's whole diff (see *Code owners*): ✓ with who approved, ● while
  none of them has, or ? when dejadiff can't tell. Past three, the
  approved sets fold behind their count, which unfolds them when clicked.
  The tooltip names the set's owners, how many files they own, and for a
  waiting set which of them GitHub asks for a review. The lines are read
  from GitHub when you open the pull request, at each sync and after you
  post a review.
- **Review threads**: the review threads of the pull request, read from
  GitHub when you open it and at each sync that brings a push, are cards
  under the line they are on, in the built-in view; in split view under
  their side. In a diff whose right side is the latest push (and whose
  left side is its base, for a thread on the left side) a thread goes on
  the line GitHub finds it on now. In a diff whose right side is the
  revision or commit a thread was written on, as `base → r3` for one
  written on r3, it goes on the line it was written on, outdated or not
  (on the left side, when the left side is that revision's base). A
  thread on the right side written on an earlier revision, as one written
  on r2 in `r2 → r3`, or an outdated one in a diff to the latest push,
  goes on the lines its code is on in the right side: dejadiff follows
  them from the commit it was written on through the diff to that
  revision, and through a rename of the file. Its card says where it was
  written, as *Written on r2, line 40*; when the lines changed since, it
  goes under the nearest ones and quotes the lines it was written on;
  when they are all gone, it stays at the top of the file and says so.
  A thread on the file, one with no line in the revision shown, or one on a
  line the diff does not draw, is listed at the top of its file instead,
  in every diff that shows the file. A card's head says *Open thread* or
  *Resolved thread*, the lines it is drawn on, `+21` on the right side
  and `−21` on the left, the revision it was written on, as `r3`, and
  *outdated* when the code changed since, with the pictures of who wrote
  in it; it folds the card. Each comment shows its author's picture,
  name, *bot* when an app wrote it, its age, and *pending on GitHub* when
  it is in a review of yours not submitted there; *Reply* answers the
  thread, *Resolve* marks it resolved on GitHub and *Unresolve* opens it
  again, when GitHub lets you, and *GitHub ↗* opens it there. A thread
  you resolve or unresolve stays where it is while the page is open,
  whatever the *View* menu shows, folded once resolved and open once not,
  so the other button undoes it; *Conversations* and the counts follow
  at once, the count of threads not resolved on the list of open pull
  requests at its next listing. When GitHub refuses, the card's foot says
  why in GitHub's words, and for a token without the right what it takes:
  the repo scope with a classic token, or Pull requests: write with a
  fine-grained one. Comments show as GitHub renders their Markdown, as the
  description does: code, links, lists, quotes and @mentions, a link
  opening in a new tab. The HTML is sanitized again before it shows:
  scripts, frames, forms, styles, SVG, event handlers and links that are
  not http, https or mailto go, so nothing in a comment runs. A suggested
  change keeps its small diff (see *Writing a review*). Your drafts, not
  posted yet, show their text as written, with only inline code as code,
  and the line of a resolved thread's first words drops the backticks. *Review
  threads* in the *View* menu picks which ones the files show: *Open*
  (the default), *All*, or *None*;
  *Show threads by bots* leaves out, when off, the threads only apps
  wrote, as Copilot's reviewer. A resolved thread folds to one line, its
  first words, and opens on a click; a thread you fold or open stays so
  while the page is open. A thread with a reply of yours always shows,
  open, your reply in it. A file counts the threads it leaves out, with *Show* to show them
  in that file. The note over the diff counts the open threads on files
  it does not show, with a link to the diff from the base, which shows
  them all, and, once you have marked a revision reviewed, the open
  threads, whoever started them, on files changed since your review, with
  a link to *Since your review*. In the *Files* tab a file's row counts
  its open threads.
- **Your threads**: under the reviewers, *Your threads: 3 of 5 touched
  since your comment* counts the open review threads you started and how
  many of them the author touched since: whether a revision pushed after
  your comment changed the lines the thread is on, or the 3 lines around
  them. It compares the commit your first comment was on with the latest
  revision, as the interdiff does, so what a rebase pulled in from the base
  branch does not count; a thread on the left side is followed from the
  base to that commit first. A click opens the list: each thread, *touched*,
  *file deleted* or *not touched*, its file and lines on the commit you
  wrote it on and its first words, and a click opens it in
  *Conversations*. Hovering one says from which revision to which, and the
  file's new path when it was renamed since. A thread started on a commit
  dejadiff never had, pushed before it tracked the pull request and gone
  from GitHub since, says *can’t tell*. A thread on a line a deleted file
  had counts as touched only once the file is back.
- **Conversations**: the switch at the top right of the header, *Code* or
  *Conversations*, or `gc`, puts the Discussion and the review threads in
  place of the code;
  `gc` again, or *Code*, goes back to where you were in the diff. The
  switch counts the open threads, and in amber the ones waiting on you;
  once the header has scrolled away the same way in and out sits in the
  top bar. The view has two parts. Down the left the Discussion comes
  first, then, under *Review threads*, the threads to pick, under a row
  for each file that stays at the top while its
  threads scroll: who started each one, its line, when its last comment
  came, its first words and the start of the last reply, how many
  comments it holds and who else wrote in it, marked *outdated*, *bot*,
  *Your turn* or *Resolved*. A meter over them says how many are
  resolved. The chips *Open* and *Resolved* pick the threads by state,
  with their counts; pressed again, every thread shows. *Your turn* shows
  only the threads waiting on you: open, and the last word someone
  else's, on your pull request or in a thread you wrote in. The search
  box, *Filter comments*, finds words in the comments, their authors and
  the files, with `AND`, `OR`, `NOT`, `-`, quotes and parentheses as in
  the list's text box, and `author:`, `file:` and `is:resolved`,
  `is:open`, `is:outdated`, `is:bot`, `is:waiting` or `is:mine`,
  suggested as you type. The funnel beside it, *Filters*, adds *Started
  by* and *Commented by* someone, a *File*, *Outdated* and *Bots* (any,
  hide, or only), *You wrote in it* and *Your drafts*; folded, the
  filters set show as chips that clear them. They last while the page
  does. At the right the thread picked is read whole: its file, whether
  it is open, its lines, the code it is on as GitHub quotes it with the
  lines commented on lit (*Show lines above* shows the rest of the
  hunk, then the file over it as it was at the commit commented on, 20
  lines at a time or all at once, up to its top), then every comment at reading size, your drafts, *Write a
  reply…*, *Resolve* and *GitHub ↗*. *Previous* and *Next*, or `j` and
  `k`, step through the Discussion and the threads in the list's order; a thread you
  resolve stays read until you move on, even when the list hides
  resolved ones. *Show in diff* goes back to the code at the thread,
  under its line or over its file; one on a file the diff does not show
  takes you to the diff from the base at the latest push first. In a
  window 900 pixels wide or narrower the list and the thread take turns,
  with *← All conversations* to go back. A stack's diff has no threads of its
  own: open one of its pull requests.
- **Writing a review**: comment on a line, on a file, or answer a thread,
  and post it all to GitHub as one review. Clicking a line number opens a
  box at the foot of the diff (`Shift`-click a second number on the same
  side to comment on the lines between, within one hunk, as on GitHub), over the keys at the bottom of the window,
  *Comment* in a file's header comments on the file; `Ctrl-Enter` saves,
  and `Esc` goes back to the diff with the box and its text kept. *Reply*
  answers a thread in its card: a box opens at the card's foot, with
  *Cancel* and *Save draft*; `Ctrl-Enter` saves, and `Esc` leaves the box,
  its text kept, or closes it while it is empty, leaving a draft as it was. *Edit* on a reply of yours
  opens it there too. A comment or a reply not saved yet is there again
  when you come back from another page, and the browser asks before it closes
  or reloads the page over one. Each comment is a draft, kept with the pull request on
  the server, so a reload or another browser finds it: under its line,
  wherever the file is as it was when you wrote it, with *Edit* and
  *Delete*, listed at the top of its file, where its line is then a link
  that goes to it (a draft on a line the diff leaves out, as a diff between
  two revisions does the lines neither changed, keeps its *Edit* and
  *Delete* in the list until an expander shows the line), counted, by a
  filled bubble, on the file's row of the *Files* tab, and counted, in the
  accent, on *Submit review*. GitHub takes a line comment only on the
  pull request's diff at its latest push, on a changed line or one of the 3 around it, so lines take
  one only where the right side of the diff is the latest revision, and the
  left side only in the diff from the base; the note over the diff says
  so when the view takes no line comments, its tooltip has GitHub's whole
  rule, and the box of any other line says why it takes none, naming the
  line's side and revision, and offers to comment on the file. With difftastic or delta, which
  draw no lines of their own, only files take comments. *Submit review*, in
  the bar with the number of your drafts, says where it posts, as whom and
  on which push, takes the review's summary and *Comment*, *Approve* or
  *Request changes*, and lists every draft it posts with them, before
  *Post review* posts it,
  which the line under the title, with a link to the review, and the
  bottom of the window then say. *Approve* and *Request changes* also mark
  the push it posts on reviewed, unless you marked a later one. A push
  since you wrote a comment on lines takes it along once dejadiff syncs the
  push: a fast-forward, a force push and a rebase alike, through the file's
  diff from the version the comment was written on to the new head, on its
  side, and to the file's new path when it was renamed. A comment whose
  lines only moved goes to their new number. One whose lines the push
  changed or deleted is not moved quietly: it goes to the nearest line,
  marked *Line changed since you wrote this*, with the lines as they read
  when you wrote it, and waits for you. *Keep here* posts it on the
  nearest lines, *On the file* makes it a comment on the file, and
  *Delete* discards it; the file list tags it *line changed*, and *Submit
  review* shows the same choice, and does not post the review with it
  until you choose. Comments on files and replies stay where they are. A
  push dejadiff has not synced stops the post until you sync. The review starts pending on
  GitHub, takes each comment and is submitted; when a step fails, it is
  deleted again, and the drafts stay. Posting needs a token that can write
  pull request reviews, the `repo` scope that `gh auth login` grants, or
  *Pull requests: write* for a fine-grained token; without it GitHub's
  refusal shows, with what the token needs. A review you started on GitHub
  and did not submit stops the post until you submit or discard it there,
  and your own pull request takes *Comment* only.
- **Suggested changes**: in the box of a comment on lines of the right
  side, the latest revision, *Suggest* (or `Ctrl-G`) puts those lines, as
  the head has them, in a ```` ```suggestion ```` block where the caret is.
  Edit them into the change you want; posted, GitHub shows the comment as
  a suggestion its author can commit. The left side takes none, as on
  GitHub. A suggestion in a thread or in a draft shows as a small diff of
  the lines it is on, `−`, against the ones it suggests, `+`, with the lines
  both keep: a thread's lines as they were when it was started, from the
  hunk GitHub quotes, a draft's as the head has them. When those lines are
  not at hand, as when GitHub's hunk stops short of them, the suggested
  lines show alone. It is all text, never HTML.
- **AI review**: *AI review* in the bar, in the header or in the command
  palette opens a tab of the left column, beside *Files* and *Revisions*,
  where [Open Code Review](https://open-codereview.ai/) reviews the diff
  shown, whichever two revisions or commit it compares, but not the diff of
  a stack. Install it where dejadiff runs, and set its model provider and
  API key, which dejadiff never sees; the tab shows how until it is there:

  ```sh
  npm install -g @alibaba-group/open-code-review
  ocr config provider
  ```

  It runs only when you press *Start review*, as it sends code out: the
  diff, the title of the pull request and the files of the repository its
  model asks to read go to the provider you set, and to nobody else. A
  local model keeps them on your machine. Your GitHub token is not passed
  on. While it runs, the tab shows how many files are done, which ones the
  model has, what it does right now (the file it reads, the text it
  searches) and the findings so far, all read from the log `ocr` keeps of
  each review under `~/.opencodereview/sessions`. You can leave: a review
  goes on with the page closed. The ✦ in the top bar lists the reviews of
  every pull request, running and ended, and counts the ones that ended
  since you looked; the row of a pull request in the list says how its own
  goes; and one that ends while you are elsewhere says so, as a desktop
  notification too when those are on.

  *Model*, over the button that starts it, picks the model: the one set in
  `ocr`, any other of the providers set there, or one you type by its name.
  Under it is the provider the code goes to. The choice is for the reviews
  started from this browser, which remembers it, and leaves the settings of
  `ocr` alone; each review says which model did it. The models listed are
  the ones `ocr` knows and the ones each provider says it has: as the tab
  opens, dejadiff asks every provider set in `ocr` that speaks OpenAI's or
  Anthropic's API for them, at `/models` beside its endpoint, with the
  headers set for it in `ocr`. The key goes along only to a provider that
  refuses to answer without, and only one written in `ocr`'s settings:
  dejadiff neither shows nor keeps it. Names that say a model writes no
  review, as an embedding, are left out. For a provider with no such list,
  search for a name and use it as typed. A provider with a `models` list of
  its own in `ocr` offers only that one. When a provider
  lists its models elsewhere, or by another header, say so in
  `ai-models.json` in the data directory, by its name in `ocr`:
  `{"my-gateway": {"url": "https://…/models", "headers": {"x-team": "lists"}}}`,
  either of the two. The headers go with the reviews of
  that provider too, as a gateway may route both by them, and `ocr`'s own
  settings stay. A new provider is set with
  `ocr config provider`.

  Its findings are listed in the tab, by file: one clicked shows in the
  diff, under its line, or over its file when it has none, and the file
  tree counts them. *Add to review* makes one a draft, with its suggested
  change when it replaces those very lines, to edit and post with your
  review; on lines GitHub takes no comment on, it goes on the file.
  *Dismiss* takes it off, and can be undone. Nothing reaches GitHub until
  you submit the review. *Copy as prompt* hands the findings on to Claude
  Code or another coding agent: Markdown with the pull request, the commit
  reviewed and each finding you did not dismiss, with its file, lines, code
  and suggested change, that asks the agent to check each before fixing it.
  *Save as .md* downloads the same, and *Copy* on a finding takes that one
  alone. A review that failed says why and what to try,
  and after a push the tab says which revision it was about and links to
  what changed since. The last review of each pull request is kept across
  restarts; one that dejadiff was stopped in the middle of says it was
  interrupted, and starts over. The Docker image has `ocr`: see
  [In a container](#in-a-container) for its settings.
- **Review effort**: how long a careful review takes, from XS (a quick look,
  up to 50 lines) through S (200), M (400, one sitting) and L (1,200, half a
  day) to XL. It counts added lines, removed lines at half and a minute a
  file, at 300 lines an hour, after the code review research of SmartBear and
  Cisco, Kemerer and Paulk, and Google. A moved line counts once, as a
  removed line. Generated files, pure renames and
  the lines of deleted files are left out. The list shows it for the latest
  revision and, once you marked one reviewed, for what changed since; the
  compare view for the diff it shows, in the sentence over the diff and in
  the file tree, beside how many files are viewed. A chip reads the level
  and about how long the reading takes, as *M · ~45 min*; hover it for what
  it counted. The list sums the minutes of the chips it shows in the header
  of each section, *~45 min* or *~2h10*, and in the tooltip of its entry in
  the nav, keeping to every filter as the counts do; the pull requests
  with no estimate yet are left out, and the tooltip says how many.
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
  Generated files wear a dashed tag that says why, come last in the file
  tree and the diff in a group of their own (or stay in place, with *Group
  generated files last* off in the *View* menu, or `:set nogroupgen`), and
  their diffs start closed. The counts keep their lines apart: the head of
  the file tree counts every file, as the tab does, and only the lines
  written by hand, its title the generated ones'. The *View*
  menu's row is off on a diff with no generated files.
- **Dependency updates**: a changed lock file that keeps one entry per
  package version (`go.sum`, `package-lock.json`, `yarn.lock`,
  `pnpm-lock.yaml`, `Cargo.lock`, `uv.lock`, `poetry.lock`) opens on a
  table of the packages it changes: name, old version → new version, or
  *added* and *removed*, the updated ones first, a major bump marked. Its
  raw diff stays closed under the table until *Load diff*. A dash stands
  for a side with no version of its own, when the lock file keeps several
  versions of a package and only one of them goes or comes. Other lock
  files keep their raw diff alone, and `go.mod` and `package.json` read
  well enough as they are.
- **Code owners**: the files of a diff come by code owner, after the
  CODEOWNERS file GitHub reads (`.github/CODEOWNERS`, else `CODEOWNERS`,
  else `docs/CODEOWNERS`) on the base branch as it was at the latest push,
  when GitHub asked the code owners for their reviews; the last rule that
  matches a file decides. First *Your review*: the files whose owners
  are you, or a team you are in, through a team under it too; on a pull
  request of yours, or a stack of yours, it reads *Owned by you*. Then a
  group for each other set of owners, then the files no rule gives an
  owner. A file's header names its owners, yours lit, a team without its
  organization (`web` for `@acme/web`); resting the pointer on them
  shows their full names and the rules of CODEOWNERS that decide the file.
  dejadiff asks GitHub who the token is and its teams in the repository's
  organization, which takes the `read:org` scope that `gh auth login`
  grants; without it only the files you own yourself count, and the file
  tree says so. An owner named by an email address is never taken for you. A
  diff waits a second at most for GitHub's answer, and is drawn again when
  it comes. Turning *Group files by code owner* off, in the *View* menu or
  with `:set nogroupowners`, leaves the files in place, the ones you own
  marked with a dot; with generated files grouped, they come last of their
  group. The *View* menu's row is off, and says why, when the base branch
  has no CODEOWNERS file. Grouped, *Your review* counts your files, and the
  head of the file tree says only when none is; not grouped, the head
  counts them. The whole stack takes the owners of its bottom's
  base branch for every member. After a rebase GitHub may also ask the
  owners of files that came in from the base branch, which are not the
  pull request's: dejadiff leaves them out.
  A set of code owners has approved when one of them has a latest review
  that approves and is not dismissed: a person by their login, a team
  when the approver is a member of it or of a team under it. Approvals by
  people outside every set count for none. The sets are those of the
  whole diff of the pull request, from its base, whatever diff you look
  at, and each group of the file tree and the diff wears the mark of its
  sets after its name: ● if one waits, else ? if dejadiff can't tell for
  one, else ✓. To tell a team's approvals, dejadiff lists the members of
  the owner teams it needs, once each time it reads the reviewers: none
  when nobody approved, nor for a set a person owning it by name
  approved. Without `read:org`, for a secret team the token can't see,
  or for an owner named by an email address, a set someone else approved
  reads *can't tell*, and its tooltip says why. A stack's diff shows no
  marks.
- **Mine**: the *Mine* chip beside the file tree's filter box, `gm`, or
  `:set mine` shows only the files whose code owners include you, yourself
  or through a team, as *Your review* counts them: the tree and the diff
  hide the others, and the head of the tree reads *8 of 40 files are
  yours*. It goes with the filter box, which then filters your files; with
  the triage chips; with `]u`/`[u`, which step through the files shown; and
  with the search of the text, which looks in them alone. Grouped by code
  owner, only *Your review* stays. It works the same on a commit, a
  comparison and a stack. The browser remembers it from one pull request to
  the next. The chip is off, and its tooltip says why, on a diff whose base
  branch has no CODEOWNERS file, while GitHub has not said who you are, and
  on a diff with no file of yours; the diff then shows every file.
- **Massive diffs**: a diff arrives as its list of files with their line
  counts; a file's patch is fetched when the file is open and near the
  screen (it reads *Loading diff…* until it comes), the files on screen
  first, batched with its neighbours (with an external engine each file on
  its own, so it shows as soon as it is rendered), and a big patch is
  drawn 400 lines at a time as you scroll, dropping what is far away. Files over 2000 changed
  lines start closed, lines over 1000 characters are cut until clicked. A
  diff of 2000 files and 280k changed lines opens in under half a second and
  scrolls through a 120k-line file without stalling. The browser's own find
  sees only the lines drawn, so `/` (or `Ctrl-F`, `Cmd-F` on a Mac) searches
  the text of the whole diff on the server instead, in the patches the diff
  shows, with its whitespace, comment and algorithm options, whatever the engine:
  open files and closed ones, lines drawn or not. The search is plain text,
  in either case unless it holds an upper-case letter. `Enter` goes to the
  first hit at the file on screen or after it, opening the file, drawing
  the lines it is in and marking it, and says which it is, *3 of 17*; the
  search stays open, `Enter` going to the next hit and `Shift-Enter` to the
  one before, and after `Esc` `n`/`N` do. The hits of generated files come
  after the others, and a search stops at 1,000 hits, which it says
  (*1,000+*). With an external engine a hit goes to its file. The filter
  box of the file tree keeps the files whose path holds a word or matches
  a glob (`*`, `**`, `?`), and leaves out the ones that match a word after
  a `!`: `*_test.go`, `api/*.go`, `!*_test.go`, `vendor/ !*.pb.go`. A
  glob matches the file or a folder it is in, from any folder on, or from
  the top with a leading `/`, and case does not count. It hides the files
  it leaves out in the tree and the diff, and the search keeps to the
  files it leaves. A second `Ctrl-F`, in the search, is the browser's own
  find.
- **Saved file filters**: the bookmark beside the file tree's filter box
  opens the filters you saved, each a text of the box under a name (*No
  tests* for `!*_test.go`), the repository's first, under its name, then
  the ones for every repository, under *Every repository*. A click turns
  one on, ticked, or off again, and the menu stays open to turn on
  another. The filters on chain: each shows as a chip above the box, with
  × to turn it off, and a file shows only when every filter on keeps it
  and the box's own text does too. Each filter's words read as the box
  reads them, so `api/ web/` keeps a file under either, while *API*
  (`api/`) on with *Web* (`web/`) on keeps only a file under both. They hide what they
  leave out everywhere the box does: in the tree, the diff, *Mine*, the
  counts of the triage chips, `]u` and `[u`, and the search. Turning one
  on leaves the box's text alone,
  and the filters on, like the box's text, stay as they are across the
  diffs of a pull request. *Save…* names the box's text, for the
  repository shown or for every one, and turns that filter on in its
  place, emptying the box; a name in use there takes the new text, as its
  button says (*Replace*). Next to each, ☆ makes it a default and ★ makes
  it none; any number of filters of either list are defaults. On one for
  every repository, ★ asks first: *Not by default here* keeps it a
  default everywhere but in the repository shown, where its ★ shows
  struck through and a click makes it a default there again, and *Not a
  default* makes it none anywhere, forgetting where it was kept off: made
  a default again, it turns on in every repository. ✎ renames a filter in place, `Enter`
  keeping the new name and `Esc` the old one, and × deletes it once you
  confirm, in place too; one that is on stays on under its new name, or
  turns off as it goes. On a touch screen each keeps its ☆, ✎ and ×. They
  live on the server, in `file-filters.json`, so every browser sees them,
  and names are unique within a list, case aside. When a diff of the
  repository opens (a pull request, a commit, a comparison or a stack),
  every default of the repository turns on, and every default for every
  repository that it does not keep off. Turn a filter on or off on a pull
  request and its defaults stop turning on there: the filters you chose
  stay on, whichever of its diffs you open, until you reload the page.
  Filters on are never silent: the bookmark is lit with how many are on,
  and the head of the tree names them and says how much they hide
  together, *No tests hides 12 of 40 files* or *No tests + No generated
  hide 30 of 40 files* (with *Mine* on, after your files); that count
  leaves out what the box's own text hides. `:filter No tests` turns one
  on, the repository's before the one for every repository of that name,
  and `:filter No tests, No generated` turns on several, a comma between
  two names, as names may hold spaces; the others on stay on. `:filter`
  alone turns every one off, and leaves the box's text. The command
  palette turns each on or off, as *Turn on file filter: No tests ·
  owner/repo* or *Turn off file filter: No tests · every repository*, its
  hint saying whether it is on, so the one for every repository can be
  picked there even when the repository has one of its name, with *Turn
  off every file filter* while any is on. A text that keeps every file, as
  `!` alone, is no filter to save.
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
  show as one renamed file, with only what changed in it. The header of a
  renamed file names only the part of its path that changed, as git's
  diffstat does, `src/{old → new}/main.go`; its title has both paths. Git,
  and GitHub, pair a rename only when half of the bigger file is the same,
  so a file that moved and grew or shrank, such as a test moved with its
  package and extended, would show as a deletion and an addition with
  every kept line marked moved. The diff of a revision from its base keeps
  them apart, as GitHub lists them, so that review threads, line comments
  and *Viewed* go by GitHub's paths there.
- **Keep the function in sight**: *Keep the function in sight* in the
  *View* menu, or `:set pinfn` (`:set nopinfn` lets it go again), keeps
  one line under a file's header while you scroll the file, to say which
  function the code under it is in: first the header of the hunk, with the
  function git names in it, then each line of the hunk that starts a
  function, found as git finds the one a hunk header names, by a letter,
  an underscore or a dollar in its first column. So a declaration that is
  no function is kept in sight too, an `import` or a `const`, and a method
  indented in its class is not: the line above it that starts in the first
  column stays. An added or deleted file, which has no hunk header, keeps
  its functions alone. Only the built-in view does it; it is off until you
  turn it on, and the browser remembers it.
- **Hide comments**: *Hide comment changes* in the *View* menu, or
  `:set nocomments` (`:set comments` shows them again), leaves out the
  changes made only to comments, as `git diff -I` does: a change whose
  every removed and added line is a comment or blank goes, from the file
  list, the line counts, the review effort, moved code, the search and
  what each push changed, so they agree with what is drawn. A comment is told by the file's
  extension: `//` and `/* … */` lines, with the ` * ` lines of a block,
  in the C family, Go, Rust, Java, Kotlin, Swift, JavaScript and
  TypeScript, C#, Scala, PHP and Dart; `#` in Python, shell, Ruby, Perl,
  YAML, TOML, Makefiles, Dockerfiles, R, Nix and HCL; `--` in SQL, Lua
  and Haskell; `;` in Lisps and INI. A file of any other kind, Markdown
  and text files above all, is left whole, as is one renamed from one
  kind to another. A line with code before its comment is code, as are a
  `#!` line, a C preprocessor line (`#include`, `#define`) and a Rust
  attribute (`#[…]`); a Python docstring is a string. The comments a
  build reads are code too: in Go a `//` with a word right after it
  (`//go:build`, `//go:embed`, `//nolint`), a `// +build` line and a cgo
  `// #include`, and in a Dockerfile a parser directive, `# name=value`
  (`# syntax=…`, `# escape=…`). A comment changed
  next to code changed stays, in the hunk with it, and its lines are
  dimmed as moved code is. A file whose only changes are to comments
  leaves the list, and the foot of the file tree says how many files it
  left out (*3 comment-only files hidden*). A renamed one stays as a
  rename, as does one whose mode changed: with no line left, it says
  that its comment changes are hidden, and the foot counts it apart. A
  range that only rebased and changed comments says so over the diff,
  rather than that nothing changed. difftastic diffs the files on its own, so with it the box is
  off and the comments show. The browser remembers it.
- **Images and Markdown as they look**: a changed PNG, JPEG, GIF or WebP
  shows its old and new versions side by side, each with its size in
  pixels and bytes, on a checkerboard that shows what is transparent;
  *Swipe* lays the new one over the old with a slider that moves the line
  between them, and *Onion skin* fades the new one in over the old; the
  next image takes the way picked last. An added or deleted image shows
  its one side. An SVG or a Markdown file has a *Rendered* button in its header
  that shows it as it looks instead of its diff, and shows the diff again:
  an SVG as the images are, and a Markdown file as GitHub renders it (its
  Markdown API, in the mode of its file view),
  the blocks that are new or changed against the old side marked in green,
  and in a changed list only the items that are. Its links and images point
  where GitHub points them, from the file's place at the right side's
  commit. A deleted Markdown file has no *Rendered*, nor do the files of
  the diff of a stack. The files come from the mirror, written by whoever
  wrote the pull request, while the page acts with your token, so none
  can run a script: the server serves an image only from a diff of the
  pull request, both of its ends the pull request's own and its path one
  the diff changes, typed by its extension, never sniffed, and in a
  sandbox that runs nothing should it be opened as a page; the page shows
  it only in an `<img>`, where an SVG runs no script. GitHub's HTML of a
  Markdown file is sanitized as comments are.
- **Diff engines**: in the *View* menu of the bar, pick the built-in view,
  [difftastic](https://difftastic.wilfred.me.uk/) (`difft`, syntax-aware) or
  [delta](https://dandavison.github.io/delta/) (`delta`, syntax
  highlighting). An external engine renders each file on the server when the
  page loads it, laid out for the page's width and theme; files over 256 KB
  and binaries keep the built-in view. Engines that are not on `PATH` show
  as not installed.
- **Diff algorithm**: in the *View* menu, or `:set algo=histogram`, pick how
  git pairs the lines of a file: Myers, git's default and GitHub's, or
  histogram, which anchors on lines that are rare in the file, such as a
  function's signature, rather than on braces and blank lines, so a block
  that moved or grew reads as one. It applies to the built-in view and
  delta, and to the file list's line counts, the review effort shown for
  the diff and moved code; difftastic pairs lines its own way. The effort
  the list shows and where GitHub takes line comments stay as GitHub's
  diff has them. The browser remembers it.
- **Themes**: the menu at the right of the top bar picks two things apart,
  each choice taking effect as it is ticked, and the browser remembers
  them. The theme colours the page: System (as the operating system),
  Light, Dark, Dark dimmed, and a light and a dark high contrast. The diff
  theme colours the code: Auto (the page's), the GitHub ones, Solarized
  light and dark, and Dracula; delta follows it. The page takes its shape
  after shadcn/ui: neutral greys, outlined controls on soft shadows,
  rounder cards and a ring round the focus.
- **Syntax colours**: the built-in view colours code by its language, told
  by the file's name: Go, TypeScript and JavaScript (JSX too), Python,
  shell, YAML, JSON, SQL, Markdown (its fenced code too), HTML and XML,
  CSS, Terraform, Dockerfile, Makefile, TOML and INI, Protobuf, Hurl, and
  more; other files stay plain. Each side of a hunk is coloured from its
  first line on, so a comment or string that opened above the hunk is not
  known. Moved code stays dimmed.
- Unified/split view, hide whitespace and hide comments, in the *View* menu, which the
  browser remembers, each of its rows naming the `:set` that does the
  same; word-level highlights. An added or deleted file shows
  its one side in either view, without the empty half.
- **Unchanged lines**: the band above a hunk holds its header and the
  arrows that show the lines the patch leaves out, 20 at a time from the
  hunk above or below, or all at once, with how many it hides; lines shown
  up from a hunk go between the band and the header, which stays on its
  hunk. The band above the first hunk shows lines up from it, or all of
  them from the top of the file. The band at the end of a file shows the
  rest of the file. The lines shown are numbered on both sides, a
  replayed (rebased) left side included, in unified and split view.
- **Open in editor**: set the folder of your own clone of a repository
  with *Local clone…* in the ⋯ menu of its list or of one of its pull
  requests. The server checks it is a git work tree whose `origin` is that
  repository, says why when it is not, and keeps it in `clones.json`, so
  every browser uses it; it must be a path on the machine dejadiff runs on.
  Pick the editor in the *View* menu, which the browser remembers: VS Code,
  Cursor, JetBrains (through the Toolbox, which knows the project by the
  clone's folder name) or *Custom*, a link with `{path}` and `{line}` in it,
  such as `subl://open?url=file://{path}&line={line}`. Then the line of the
  right side under the pointer shows an icon at its end, and each file's
  header has one, for its first line, that open the file there; a click on
  a line's number still comments on it. They open your clone as it is,
  which may be at another commit than the diff. Without a clone they say
  how to set one.
- **Copy checkout command**: the ⋯ menu of a revision in the *Revisions*
  tab, and that of the pull request for its latest revision, copy a command
  that checks the revision out in your clone, `git fetch <mirror>
  refs/dejadiff/pull/<n>/<sha> && git switch --detach FETCH_HEAD`. It
  fetches from dejadiff's mirror, so it works after GitHub has dropped the
  commit; run in a container, the mirror's path is the container's.
- **On GitHub**: a line under the pointer shows ↗ at the right of its
  code, which opens the same line on GitHub. When the right side is the
  latest push it is the pull request's *Files changed*, where a comment
  goes, and so is the left side when it is the base; any other revision
  or commit opens the file as it has it, at the line, in the numbers the
  diff shows. A left side replayed onto a new base is a tree dejadiff
  wrote, which GitHub does not have, so its lines have no link and the ↗
  says why. *GitHub ↗* in a file's header opens the file the same way,
  and `gx` the current file at the line at the top of the screen. The
  diff of a stack has no links: GitHub has no diff of it.
- **Keys, as in vim**: every page works from the keyboard. `?` lists the
  keys, or the button in the top bar does.
- **Command palette**: `Ctrl-K` (`Cmd-K` on a Mac) or the box in the
  top bar runs what the page offers, goes to a file or a revision, and
  opens a pull request or a repository (see *Keys*).

## Keys

The keys work as vim's normal mode whenever the focus is not in a text box
or a list box; `Esc` leaves one and keeps its text. A count before a key
repeats it, as `5j`, and the keys typed half way show at the bottom right.
The keys of the page show at the bottom of the window, where the command
line and messages also show, and, while the box of a review comment has the
focus, its own keys; a window 720 pixels wide or narrower, or a touch
screen, leaves them out, and the *Keys* button and the keys spelled under
the *Compare* menu too.
While the command line asks for a command or a search it turns into a text
box, and after `:` it names the usual commands until you type.

The command palette, `Ctrl-K` (`Cmd-K` on a Mac) or the box in the top
bar, finds what the keys do without knowing them: one list in groups,
filtered by what you type, with no prefix to learn.

- *Actions*: every key `?` lists that works on the page shown, with the key
  at the right, so the palette teaches the keys, and `:w`, `:wq` and `:q`.
  On a pull request, the actions of the ⋯ menus too: *Sync with GitHub*
  (`:e!`), *Copy checkout command*, *Local clone…*, the *Snooze* choices or
  *Unsnooze*, *Ask … for a review again* for each reviewer the header
  offers it for, and *Merge…*, *Enable auto-merge…* or *Update branch…*
  when the menu offers them. On a diff of files, *Turn on file filter: …*
  or *Turn off file filter: …* for each saved file filter, and *Turn off
  every file filter* (`:filter`) while any is on (see *Saved file
  filters*). `go`, in the list, opens the file in view in your editor.
  Picking one runs it as its key does, once the palette has closed.
- *Files*: on a pull request, the files of the diff shown, by their path:
  the letters typed in order are enough, `srvgo` finds `server.go`, a
  match in the file's name comes before one in its folders, and the files
  not ticked *Viewed* before the others. Picking one opens it and puts it
  under the bars, from *Conversations* too.
- *Revisions*: the comparisons of the *Compare* menu that apply, as *Since
  your review*, then each revision, the latest first, as what its push
  changed.
- Then the open pull requests of the list, by title, number or author, and
  the watched repositories; a pull request or a repository typed as
  `owner/repo#123`, `owner/repo` or a GitHub URL opens directly.

A key typed matches its action first, in its case: `K` is not `k`.

- **Moving**: `j`/`k` go to the next or previous item: a pull request of the
  list or the header of a folded section, a file of the diff, a commit of
  the Commits tab, a link of the left column: a file of its tree, a
  revision or one of its commits, a pull request of the stack, a view of
  the nav. `gg` and `G` go to the first and the last, `12G` to the
  twelfth, and `Ctrl-d`/`Ctrl-u` half a screen. In a diff the current file
  is the one under the bars, as it always was, or the one the keys put the
  focus on, and the file tree lights it as the diff scrolls, scrolling
  itself, not the page, to keep it in sight; `Enter` opens or closes it.
  The item the keys are on is lit whole, with a bar down its left edge, as
  vim's cursorline: a row of a list or a menu, a folded section's header, a
  file's or a commit's header. The bar is the cursor's alone; what is
  picked or shown, as the file under the bars, the commit shown or an
  unread pull request, is never marked by it.
- **Panes**: `h` goes to the left column, on what the page shows: in the
  *Files* tab the file under the bars, or the head of the folded group
  that holds it; in the *Revisions* tab the commit
  shown or the revision on the right; in the *Stack* tab the top of the
  stack shown; in *Conversations* the thread picked in the list; on the
  list the view lit in the nav, else *All open*. `l` goes back to the
  list or the diff, or in *Conversations* to the thread read. `Enter` opens the link with the focus,
  and the focus stays on it, so `j Enter j Enter` steps through the files
  or the revisions. In the file tree a folded group is one stop of `j` and
  `k`, its head, which `Enter` opens. The files of the left column take one stop of `Tab`,
  and so do its revisions, the threads of *Conversations* and the pull requests of its stack: the one the
  focus was on last. Its tabs take one stop too, the one shown: the arrow
  keys go to the other, and `Enter` shows it. In a window 900 pixels wide
  or narrower the left column stands above the diff, folded to its tabs,
  with a line under them for the share of files viewed: `h` or a tab
  opens it, the tab shown folds it again, and so do a file, a revision, a
  commit clicked in it and `l`.
- **Folds**: `za` opens or closes the file, from the diff or from its row
  in the file tree, the description when it has the focus, the patch of a changed commit in the Commits tab, the
  commits of a revision in the *Revisions* tab, the
  section of the list the cursor is in, or the nav when the cursor is in
  it; `zo` and `zc` open and close it, `zR` and `zM` all the files or patches, all the
  sections, or the commits of every revision, the unchanged ones too. A
  list that shows one section, or is not grouped by status, says so.
- **Reviewing**: `]c`/`[c` go to the next or previous hunk, through the open
  files; with difftastic or delta, which draw no hunks, from file to file.
  `v` ticks Viewed, of the file or, with the focus on it, the description.
  `]u`/`[u` go to the next or previous file not viewed, going round past
  either end (see *Next file not viewed*); in the *Files* tab, to its row.
  `]p`/`[p` open the next or previous pull request of its section of the
  list (see *Next pull request*).
  `gx` opens the current file on GitHub at the line at the top of the
  screen, or the whole file from the file tree. `]r`/`[r`, or `J`/`K`, step through the pushes, showing
  what each one changed; in a commit, through the commits of its revision.
  `c` opens the *Compare* menu: there `j`/`k` go down and up the column
  of the radio with the focus, `f` and `t` tick *From* and *To* on its
  row, `Space` ticks the radio with the focus, `Enter` compares, and `Esc`
  or `c` closes it. `gt`/`gT` switch Changes and Commits; with the cursor in
  the left column, its *Files* and *Revisions* tabs; on a list the
  repository, in the order of the nav. `gc` switches the code and
  *Conversations*, where `j`/`k` step through the threads, `/` goes to
  their search box and keys that act on the diff, as `v`, say to go back
  to the code first. `gs`
  switches this pull request and the whole stack. `-` goes up, as in
  vim-vinegar: from a commit to its revisions, from a pull request to the
  list, where the focus is on its row; when opening it moved it into a
  folded section, such as *Up to date*, the focus goes to the row now in
  its place and the bottom of the window says where it went.
  `Ctrl-o`/`Ctrl-i` go back and forward. `go` opens the file in your
  editor at the line at the top of the screen, or its first line. `gm`
  turns *Mine* on and off, showing only the files you own as code owner
  (see *Mine*), or says why it can't.
- **Searching**: `/` focuses the filter box of the list, and `Enter` there
  goes to the first pull request. On a diff it searches the text of the
  whole diff (see *Massive diffs*), as `Ctrl-F` does: `Enter` goes to the
  next hit and `Shift-Enter` to the one before, the search staying open
  until `Esc`, and `n`/`N` go on after it; a second `Ctrl-F` there is the
  browser's own find. `/path:` and a path finds a file by its path, and in
  the Commits tab `/` a commit by its subject, as you type (lower case
  matches either case), `n`/`N` the next and the previous. `/` keeps vim's
  meaning, the text, and the path takes a prefix since the file tree's
  filter finds a file by its path too. With the cursor in the
  file tree, `/` focuses its filter box, which hides the files it leaves
  out, with globs and `!` (see *Massive diffs*), in the tree and the diff,
  each group of
  the tree saying how many of its files are left, *3 of 16*, without its
  lines, which count all 16; `Enter` or `↓`
  there goes to the first file left, or to the head of the folded group
  that holds it, and `Esc` back to the file the cursor
  was on. `]]`/`[[` turn the pages of the list. `x` selects the pull
  request with the focus, to act on the ones selected at once, and `Esc`
  clears the selection (see *Open pull requests*).
- **Commands**, after `:`: `:w` marks the revision on the right, or the
  stack, reviewed; on the list `:w name` saves the filters as a view
  (`:w! name` replaces it; filters a view already keeps stay under its
  name) and `:w` alone updates the view picked. `:wq`
  (or `:x`) marks and goes up, `:q` goes up. `:e owner/repo#123` opens a
  pull request or a repository, `:e` alone syncs this one, `:e!` rebuilds
  every revision. `:filter name, name` turns those saved file filters on,
  chained with the others on and the file tree's filter box, and
  `:filter` alone turns every one off (see *Saved file filters*). `:12` goes to item 12. `:set split`, `nosplit`, `ws`
  (`iwhite`), `nows`, `nocomments`, `comments`, `pinfn`, `threads=all` (or `open`,
  `none`), `nobots`,
  `nogroupowners`, `nogroupgen`, `mine`, `autonext`, `idle=14`, `engine=delta`, `algo=histogram`, `theme=dark`, `difftheme=dracula`
  change the options, `:set` alone lists them, and
  `:colo dracula` sets the diff theme.
- **Everything else**: `Tab` reaches every control, `Space` and `Enter` use
  it. In an author or label picker, `↓` or `Enter` goes from its box to the
  entries, `j`/`k` move among them and `/` goes back to the box; a picker
  closes when the focus leaves it. In the *Effort*, *Pushes*, *Review*, *Sort*, *View*,
  ⋯, theme and saved file filters menus `j`/`k` move and `Enter` or `Space` ticks; `Esc` closes them.
  In the box of a review comment, `Ctrl-Enter` (`Cmd-Enter` on a Mac) saves
  the draft, and on lines of the right side `Ctrl-G` suggests a change to
  them.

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
writing on each and the description you marked Viewed, saved views in `<data>/filters.json`. Stop watching and
Remove forget the drafts of a review not posted yet. The server only answers
on localhost, because it acts with your GitHub token.
