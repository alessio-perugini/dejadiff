# Roadmap

The features planned for dejadiff, in priority order: value for a daily
reviewer against effort on the code as it is. Each one has a GitHub issue,
where it is discussed; this file carries its whole spec, so work on it can
start from the repository alone.

## Working on an item

- Read its section: the problem, the proposal, the open questions and
  *Done when*.
- Settle an open question with the user before writing code for it.
- Tick the *Done when* boxes as they come true. When all are ticked, set
  the item to *done* in the table below and close its issue from the
  commit that finishes it (`Closes #N`).
- A change to what an item covers goes into its section here and into its
  issue, together.

## Items

Sizes: S a few hours, M a day or two, L about a week.

| Issue | Feature | Priority | Size | Status |
|---|---|---|---|---|
| [#1](https://github.com/alessio-perugini/dejadiff/issues/1) | [Take the reviewed mark from my latest GitHub review](#1-take-the-reviewed-mark-from-my-latest-github-review) | now | S | done |
| [#2](https://github.com/alessio-perugini/dejadiff/issues/2) | [Add review requests, review decision, checks and conflicts to the inbox](#2-add-review-requests-review-decision-checks-and-conflicts-to-the-inbox) | now | M | done |
| [#3](https://github.com/alessio-perugini/dejadiff/issues/3) | [Add keyboard shortcuts and a link to the line on GitHub](#3-add-keyboard-shortcuts-and-a-link-to-the-line-on-github) | now | S | done |
| — | [Merge, update the branch and re-run failed jobs from dejadiff](#35-merge-update-the-branch-and-re-run-failed-jobs-from-dejadiff) | now | M | done |
| — | [Run actions and jump to files from the command palette](#37-run-actions-and-jump-to-files-from-the-command-palette) | now | S | done |
| [#4](https://github.com/alessio-perugini/dejadiff/issues/4) | [Show GitHub review threads on the diff (read only)](#4-show-github-review-threads-on-the-diff-read-only) | next | M | done |
| [#5](https://github.com/alessio-perugini/dejadiff/issues/5) | [Keep per-file Viewed across pushes and browsers](#5-keep-per-file-viewed-across-pushes-and-browsers) | next | M | done |
| [#6](https://github.com/alessio-perugini/dejadiff/issues/6) | [Search the diff and filter its files by path](#6-search-the-diff-and-filter-its-files-by-path) | next | M | done |
| [#7](https://github.com/alessio-perugini/dejadiff/issues/7) | [Expand the context around hunks](#7-expand-the-context-around-hunks) | next | M | done |
| — | [Show review threads on the lines their code moved to](#33-show-review-threads-on-the-lines-their-code-moved-to) | next | M | done |
| — | [Say what blocks each of my own pull requests](#34-say-what-blocks-each-of-my-own-pull-requests) | next | M | done |
| [#8](https://github.com/alessio-perugini/dejadiff/issues/8) | [Write review comments and submit a review from dejadiff](#8-write-review-comments-and-submit-a-review-from-dejadiff) | later | L | done |
| [#9](https://github.com/alessio-perugini/dejadiff/issues/9) | [One review inbox across all watched repositories](#9-one-review-inbox-across-all-watched-repositories) | later | M | open |
| [#10](https://github.com/alessio-perugini/dejadiff/issues/10) | [Show what came in from the base when a revision is rebased](#10-show-what-came-in-from-the-base-when-a-revision-is-rebased) | later | S | done |
| [#11](https://github.com/alessio-perugini/dejadiff/issues/11) | [Notify on pushes and review requests](#11-notify-on-pushes-and-review-requests) | later | S | done |
| [#12](https://github.com/alessio-perugini/dejadiff/issues/12) | [Dim moved code](#12-dim-moved-code) | later | M | done |
| [#13](https://github.com/alessio-perugini/dejadiff/issues/13) | [Distribute dejadiff as a binary](#13-distribute-dejadiff-as-a-binary) | later | S | open |
| — | [Read dependency updates at a glance](#36-read-dependency-updates-at-a-glance) | later | M | done |
| — | [Show images and Markdown as they look](#38-show-images-and-markdown-as-they-look) | later | M | done |
| — | [Save file filters and hide comment changes](#39-save-file-filters-and-hide-comment-changes) | later | M | open |
| [#14](https://github.com/alessio-perugini/dejadiff/issues/14) | [Summarize an interdiff with AI](#14-summarize-an-interdiff-with-ai) | bet | M | open |
| [#15](https://github.com/alessio-perugini/dejadiff/issues/15) | [Shared multi-user deployment with GitHub OAuth](#15-shared-multi-user-deployment-with-github-oauth) | bet | L | open |
| [#16](https://github.com/alessio-perugini/dejadiff/issues/16) | [GitLab and Bitbucket support](#16-gitlab-and-bitbucket-support) | bet | L | open |

Is dejadiff a personal tool or one for the team? For the team, #13
(distribution) and #9 (inbox across repositories) move up, and #3
(shortcuts) moves down.

## Now: high value, little effort

### 1 Take the reviewed mark from my latest GitHub review

[Issue #1](https://github.com/alessio-perugini/dejadiff/issues/1) · size S

#### Problem

Marking a revision reviewed is a manual click. When I approve or comment on GitHub, dejadiff doesn't know, and a pull request I reviewed before dejadiff tracked it opens on the full diff instead of on the changes since my review. *Since my review*, the effort since review and the *Changed since your review* section all depend on a mark I may forget to set.

#### Proposal

Ask GitHub for the viewer's latest review that approved or requested changes, in the pull request query and in the `Summary` fragment of the lists (`reviewsField` in `github.go`). When that review's commit is one of the pull request's revisions and comes after the revision in `PR.Reviewed` (`tracker.go`), move the mark to it. Pending reviews don't count. A mark set by hand on a later revision stays.

#### Settled

- Only *Approve* and *Request changes* count, not a review that only comments. `viewerLatestReview` returns comments too, so the query reads `reviews(last: 20, states: [APPROVED, CHANGES_REQUESTED, DISMISSED])` and keeps the viewer's latest: a push dismisses stale approvals in many repositories, and only those two kinds can be dismissed. A review older than the last 20 of them is missed.
- A mark cleared by hand comes back at the next sync: nothing more is stored.
- A reviewed commit that is no revision, because the branch was pushed on normally before a sync saw it, becomes one, before the first head it is an ancestor of, at the next rebuild.
- A review that moves the mark of a pull request without new revisions rebuilds it, which reuses its revisions, to estimate what changed since. The poll and the list sync such a pull request.

#### Done when

- [x] Approving or requesting changes on GitHub moves the mark at the next sync.
- [x] A later revision marked by hand keeps its mark.
- [x] The list shows the right *since review* effort without opening the pull request.
- [x] README describes it.

### 2 Add review requests, review decision, checks and conflicts to the inbox

[Issue #2](https://github.com/alessio-perugini/dejadiff/issues/2) · size M

#### Problem

The list is an inbox already, in sections by what was pushed since I reviewed or looked, with size, revisions and pushes, but it does not show the rest of what decides which pull request to open next: whether my review is requested, whether it is already approved or blocked, whether its checks pass and whether it conflicts. For that I still go to GitHub.

#### Proposal

Add to the `Summary` fragment (`summaryFragment` in `github.go`), which every sync already asks for:

- `reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }` and `viewer { login }`
- `reviewDecision`
- `statusCheckRollup { state }`
- `mergeable`

Add them to the inbox: a *Needs your review* section, before *Changed since your review*, or a toggle that keeps those pull requests in any section, and small chips on each row (approved, changes requested, checks failing or pending, conflicts). Add the filters *Needs my review*, *Checks failing* and *Conflicts*, kept in saved views and in the address like the others. Together with the effort filter, the list becomes "my reviews today, quickest first".

#### Notes

- A request to one of my teams needs my teams, which needs the `read:org` scope. Start with requests to me directly, and check whether `viewerLatestReviewRequest` already covers teams.
- `mergeable` is `UNKNOWN` until GitHub computes it: show nothing then.
- Watch the GraphQL cost of a page of 25 with the extra fields.

#### Settled

- *Needs your review* and *Needs your teams' review* are sections, and the CI glyph of a row is its checks chip.
- A page of 25 still costs 1 point with `reviewDecision` and `mergeable`. `reviewDecision` is the slow one, as GitHub weighs the branch protection of each pull request: pages one after another took long enough for GitHub to give up on one, so a whole listing now asks for the numbers of the open pull requests first, then their details in batches of 25 asked all at once.
- The *Review* menu filters by decision (approved or changes requested), failing checks and conflicts. The search takes GitHub's `review:` and adds `checks:` and `is:conflicting`.

#### Done when

- [x] Rows show review decision, checks and conflicts.
- [x] *Needs my review* keeps the pull requests whose review is requested from me.
- [x] Saved views and the address carry the new filters.
- [x] README describes them.

### 3 Add keyboard shortcuts and a link to the line on GitHub

[Issue #3](https://github.com/alessio-perugini/dejadiff/issues/3) · size S

#### Problem

Switching revision, marking a file viewed or marking a revision reviewed needed the mouse, with `j`/`k` between files the only shortcuts; the shortcuts below now cover them. Commenting still happens on GitHub, and finding the same line there by hand is slow.

#### Proposal

Shortcuts, ignored while typing in a text box: done, as vim's keys, which the *Keys* section of [the manual](docs/manual.md#keys) lists in full (`KEYS` in `web/src/features/keys/keys.ts`). The ones this item asked for:

- `]r` / `[r`, or `J` / `K`: next / previous push as *to*, with what it changed
- `]c` / `[c`: next / previous hunk
- `za`, `zo`, `zc`: open or close the current file
- `v`: toggle *Viewed* on the current file
- `:w`: mark the *to* revision reviewed
- `?`: a dialog that lists them

On each line of the right side, a link that opens it on GitHub: `https://github.com/<owner>/<repo>/pull/<n>/files#diff-<sha256(path)>R<line>` when the right side is the pull request's head, else the file at that commit (`/blob/<sha>/<path>#L<line>`), whose line numbers are the ones shown. The left side's lines get the same at the left commit, or `L<line>` on the *Files changed* page when it is the base, but none when it was replayed onto a new base, a tree GitHub does not have. A file's header links the file, and `gx` opens the line in view.

#### Done when

- [x] Every shortcut above works and is listed by `?`.
- [x] No shortcut fires inside an input, select or textarea.
- [x] The line link opens the same line on GitHub, for the head and for older revisions.

### 35 Merge, update the branch and re-run failed jobs from dejadiff

Issue to open · size M

#### Problem

Once a pull request is approved, the last steps send me to GitHub: merging it, re-running a flaky job, bringing the branch up to date with its base. The checks list already shows the failed job and the end of its log (`checks.go`), with no way to act on it.

#### Proposal

- *Re-run* on a failed job of GitHub Actions in the checks list, and *Re-run failed jobs* on its run: `POST /repos/{owner}/{repo}/actions/jobs/{job}/rerun` and `.../actions/runs/{run}/rerun-failed-jobs`. The checks list has the job's id already. Checks of other apps keep their link to GitHub.
- *Update branch* in the ⋯ menu of the header when the base has moved on: `updatePullRequestBranch`, by merge or by rebase, with `expectedHeadOid`. A rebase becomes a new revision at the next sync, like any force push.
- *Merge* when GitHub says it can be merged, with the methods the repository allows (`mergeCommitAllowed`, `squashMergeAllowed`, `rebaseMergeAllowed`), and *Enable auto-merge* when it waits on checks or reviews (`enablePullRequestAutoMerge`). Both send `expectedHeadOid`, so a push in between makes GitHub refuse.
- Each one asks first, in a dialog that names the action and the revision it acts on. A refusal shows GitHub's message.

The token needs more for these: Actions write to re-run, Contents write to merge and update the branch. The README's *Security* section lists them.

#### Settled

- A merge takes GitHub's default commit message, for squash too: nothing to edit in dejadiff for now.
- No key merges: *Merge* and *Update branch* are in the header's ⋯ menu and the command palette, always behind the dialog.
- What the ⋯ menu offers comes from one read of GitHub when the page opens and at each sync (`GET .../merge`, `mergeStateStatus` and the `viewerCan…` fields): *Merge* on `CLEAN`, `UNSTABLE` and `HAS_HOOKS`, *Enable auto-merge* on `BLOCKED` and `BEHIND` when `viewerCanEnableAutoMerge`, *Update branch* when `viewerCanUpdateBranch`, which GitHub sets only when the base has moved on. Turning auto-merge off stays on GitHub.
- The merge and update endpoints take any pull request, tracked or not, so the inbox (#34) can land one never opened here. They answer with the state after; the caller syncs.
- *Re-run failed jobs* goes by a job, whose run the server reads from GitHub when re-running, so the checks read stays as it was. It shows when more than one job failed; one failed job has *Re-run* alone.
- The dialog does not send a write when GitHub's head is not the one shown: it says to sync first. `expectedHeadOid` still covers a push in between.

#### Done when

- [x] A failed Actions job can be re-run from the checks list, and shows as pending at the next sync.
- [x] *Update branch* merges or rebases; a rebase shows as a new revision.
- [x] *Merge* and *Enable auto-merge* work, and fail cleanly when the head moved.
- [x] README and manual describe them.

### 37 Run actions and jump to files from the command palette

Issue to open · size S

#### Problem

⌘K or `:e` opens the palette (`CommandPalette.tsx`), which opens a pull request or a repository, and lists the pull requests of the list (`paletteItems` in `RepoPage.tsx`). Everything else is a vim key or a menu. A new user finds actions only by reading `?`, and on a pull request of 300 files a file is found through the tree or `/path:`.

#### Proposal

- An *Actions* group: every action of `KEYS` (`web/src/features/keys/keys.ts`) the page can run now, with its key shown on the right, so the palette teaches the keys. Picking one runs it as its key does.
- The actions of the ⋯ menus that have no key: snooze, ask again for a review, open in the editor, copy the checkout command.
- On a pull request, its files by fuzzy path, the ones not viewed first, and its revisions and compares (`r3`, *Since your review*).

#### Settled

- One list in groups (*Actions*, *Files*, *Revisions*, then the ones there today), filtered by what is typed: no prefixes.
- A page adds its items with `addPaletteItems(() => items)` (`web/src/features/shell/palette.ts`), which returns what takes them out, or `usePaletteItems` in a component. An item has an `id`, a `group`, a `label`, an `href` or a `run`, and an optional `key` shown at its right. The sources are asked as the palette opens, so they say what holds then; a `run` runs once the palette has closed and given the focus back, so it acts as its key does.
- The matching is `lib/palette.ts`: a key typed matches its action first, in its case; then a part of a file's name, a part of a label, a keyword where a word starts; the letters in order only for paths (`srvgo`), since a sentence would match most anything. Files not viewed come before the viewed ones that match as well. A group shows 200 lines at most.
- *Actions* takes the keys of `KEYS` that work on the page and `:w`, `:wq`, `:q`; on a pull request *Sync with GitHub* (`:e!`), *Copy checkout command* of the latest revision, *Local clone…*, the *Snooze* choices and *Ask … for a review again*. Open in the editor is `go`, the file in view.
- *Revisions* takes the *Compare* presets that apply, then each revision, the latest first, as what its push changed.

#### Done when

- [x] Every action `?` lists can be found and run from the palette, with its key shown.
- [x] A file of the open pull request can be jumped to from the palette.

## Next: the core of a review tool

### 4 Show GitHub review threads on the diff (read only)

[Issue #4](https://github.com/alessio-perugini/dejadiff/issues/4) · size M

#### Problem

The review conversation lives on GitHub. In dejadiff I can't see what was asked on a line, or check in the new revision whether the author addressed it, which is most of what a re-review is about.

#### Proposal

Fetch `reviewThreads` with the pull request: `path line originalLine startLine diffSide isResolved isOutdated` and `comments { author { login } body createdAt commit { oid } originalCommit { oid } }`.

- Anchor a thread under its line when the right side of the diff is the commit GitHub places it on: `commit` + `line` for a current thread, `originalCommit` + `originalLine` for an outdated one.
- Otherwise list the file's threads at the top of the file, each with the revision it was written on.
- Resolved threads start folded.
- On the pull request page, sum up the open threads, flagging those on files changed since my review: "did they address my comments?".

Carrying threads across revisions through the interdiff's line mapping can come later.

#### Security

Comment bodies are Markdown written by others. Render them sanitized, so no script, handler or `javascript:` link in them runs: the page talks to an API that acts with my GitHub token, so a script injected in a comment could act as me.

#### Notes

#8 reads the threads already, to reply to them (`GitHub.ReviewThreads`, `GET /api/prs/{owner}/{repo}/{number}/threads`), and lists them at the top of their file with their text as plain text, and the *Files* tab counts the open ones of each file. The *View* menu picks the threads shown (open, all or none, with or without the ones bots wrote), and resolved ones fold to a line. Threads go under their line when the right side is the head (`line`), or the commit they were written on (`originalLine`, from the first comment's `originalCommit`), and at the top of the file otherwise, each card naming the revision it was written on. The note over the diff counts the open threads on files changed since my review, from the *Since your review* diff. The pull request page sums up the open threads I started, *touched* or not since my comment (`markTouched`, from each thread's first commit to the latest revision). Comments show as Markdown: the threads read GitHub's `bodyHTML` with their `body`, and the page shows it as it shows the description, through `safeHTML`, whose rules (`web/src/lib/safehtml.ts`) drop scripts, frames, SVG, MathML, handlers and links other than http, https and mailto, and make relative sources point at github.com. The threads under a line are written out as HTML and read again, so the elements whose content reads differently the second time go too. A suggestion's block in GitHub's HTML is swapped for the page's own diff of it. Drafts stay text.

#### Done when

- [x] Threads show on their line for the revision they belong to, and at the top of the file otherwise.
- [x] Resolved and outdated threads are told apart.
- [x] The summary counts the open threads on files changed since my review.
- [x] The summary counts my open threads whose lines changed since my comment.
- [x] A comment containing HTML or a script is sanitized: nothing in it runs.

### 5 Keep per-file Viewed across pushes and browsers

[Issue #5](https://github.com/alessio-perugini/dejadiff/issues/5) · size M

#### Problem

*Viewed* lives in localStorage under `dejadiff:viewed:<page>@<from>..<to>:<path>` (`fileSection` in `web/src/features/diff/diff.js`). A new push or another compare range loses it, and so does another browser, or `127.0.0.1` instead of `localhost`: the problem saved filters had before they moved to the server. It hurts most on the L/XL pull requests the effort estimate says to review over several sittings.

#### Proposal

Keep it on the server with the tracked pull request: for each path, the blob of its right side when it was marked viewed. A file shows as viewed in any diff whose right side has the same blob for that path, so a push that changes the file clears it by itself, and one that doesn't keeps it. A rebase changes the blob of every file the base touched; when the file's patch against its merge base is the same before and after, as `git patch-id` compares it, the mark carries over to the new blob.

The diff's file list needs the right side's blob id, if it doesn't carry it already. The file list summary can count "12 of 40 files viewed".

#### Done when

- [x] *Viewed* survives a reload, a new push that leaves the file alone and another browser.
- [x] A push that changes the file clears it.
- [x] A rebase that leaves the file's patch alone keeps it; one that conflicted on the file clears it.
- [x] Stack views either follow or say they don't: they follow, a file viewed when a member shown has it marked at the blob it has on top of the stack.

### 6 Search the diff and filter its files by path

[Issue #6](https://github.com/alessio-perugini/dejadiff/issues/6) · size M

#### Problem

A big diff is drawn 400 lines at a time and the lines far from the screen are dropped (`CHUNK` in `web/src/features/diff/diff.js`), and closed files aren't drawn at all. The browser's find misses text that is in the diff, without saying so.

#### Proposal

- A search box (`/`, and `Ctrl+F` while a diff is shown) that searches on the server across the patches of the diff on screen, returns the hits as file and line, and jumps from one to the next (`Enter` / `Shift+Enter`), opening and drawing the file. Shows "3 of 17".
- A path filter. The *Files* tab of the left column already has one that keeps the files whose path holds a text, in the tree and not in the diff; this one adds globs and `!` to leave out (`!*_test.go`), and applies to the diff too.

#### Settled

- `/` searches the text, as vim's does, and `/path:` finds a file by its path as `/` did before; the Commits tab keeps `/` for a commit's subject.
- Plain text, smart case. The hits of generated files come last; a search stops at 1,000 hits and says so.
- The server runs git for each search rather than keeping the patches: the diff keeps none on the server.
- With an external engine a hit goes to its file, not its line.

#### Done when

- [x] Searching finds text in closed files and in lines not drawn yet, and jumps to it.
- [x] The path filter hides the files it leaves out, from the tree and the diff.
- [x] The browser's own find is still reachable (e.g. a second `Ctrl+F`).

### 7 Expand the context around hunks

[Issue #7](https://github.com/alessio-perugini/dejadiff/issues/7) · size M

#### Problem

The context is fixed at 3 lines (`diffOptions` in `server.go`). Looking at the code around a change is the most common gesture in a review, and today it means opening the file elsewhere.

#### Proposal

Expanders between hunks and at both ends of a file: "20 more lines" up and down, and "whole file". An endpoint returns a range of lines of a blob. The blobs are in the mirror already, the trees `git merge-tree --write-tree` writes for replayed revisions included. The lines in a gap are the same on both sides, only their numbers differ, so both columns stay aligned in the split view.

The built-in view only: external engines keep their own output.

#### Done when

- [x] Expanding works between hunks, above the first and below the last, in unified and split views.
- [x] It works on a replayed (rebased) left side.
- [x] Line numbers stay right on both sides.

### 33 Show review threads on the lines their code moved to

Issue to open · size M

#### Problem

A thread shows under its line only when the right side is the head or the commit it was written on (#4). In the interdiff of a re-review, `r2 → r3`, a thread written on r2 sits at the top of its file, away from the code that answers it. `markTouched` (`addressed.go`) already tells whether the author changed its lines, not where they are now.

#### Proposal

Map the thread's lines from its commit to the right side shown, through the same blob-to-blob hunks `follow` and `mapLine` use (`addressed.go`), as drafts are moved after a push (`anchor.go`).

- Lines still there: the card goes under the line they map to, with a note "written on r2, line 40".
- Lines changed since: the card opens with the lines it was written on quoted, as a moved draft shows them (`LineChange`).
- Lines deleted: the card stays at the top of the file and says so.
- A renamed file is followed, as `fileSteps` does.

#### Settled

- Only onto the right side. The left side keeps today's placement.
- A resolved thread stays folded wherever it lands.
- The page asks for the lines of the diff it shows, `POST .../threads/lines` with the right side and the threads it read, so GitHub is not read again on each compare. The server maps each thread blob to blob from its commit to that revision's head (`threadSpots`), the base branch's changes included, since what counts is where the code is there.
- Followed: threads on the right side written on a commit of the revision shown or an earlier one, that GitHub's own line does not already place. That includes an outdated thread in a diff to the latest push.
- Lines changed go under the nearest lines, as a moved draft does (`mapLines`). Gone means every line was deleted with nothing put in its place; then the card sits at the top of the file.
- A diff between two revisions leaves out the lines neither changed: a followed thread on one of those is listed at the top of the file, with its note, as drafts are.

#### Done when

- [x] In `rN → rM`, a thread written on an earlier revision shows under the line its code is on in rM.
- [x] A thread whose lines changed shows the lines it was written on.
- [x] A thread whose lines are gone stays at the top of the file and says so.
- [x] A rename is followed.

### 34 Say what blocks each of my own pull requests

Issue to open · size M

#### Problem

The inbox is made for reviewing. *Your pull requests* lists the ones I opened, with the same chips as the others, but not what I need as their author: who still has to approve, which threads wait on my answer, what keeps the merge back. The pull request page knows most of it (code owners in `approvals.go`, reviewers, `Waiting` in `PRSummary`); the list does not say it.

#### Proposal

Each row of *Your pull requests* gets one line saying what comes next, the first that holds:

- conflicts with the base: *Update branch* (#35);
- failing checks: the first failed check, linked to its log;
- threads waiting on your reply: their count (`Waiting`);
- reviews missing: who, code owners first, and how long they have been asked;
- nothing: *Ready to merge*, with *Merge* (#35).

The section is sorted by that line, the ones waiting on me first. The listing gives most of it (`summaryFragment`): add the logins already asked and the latest review of each. Code owners need the files, so they show once the pull request was opened here.

The line can land before #35, without the actions.

#### Settled

- *Your pull requests* stays where it is; its rows are sorted by the line, the ones waiting on you first.
- The server works out the line (`blocker` in `blocker.go`), as it sorts. It adds four cases to the list: *Changes requested by @x* (waits on you, until you ask them again), *Draft*, *Needs an approval, nobody is asked* (`REVIEW_REQUIRED` with no request) and *Checks running*. The order is conflicts, failing checks, replies, changes requested, draft, reviews asked, nobody asked, checks running, ready. The sort puts the ones on you first in that order, *Ready to merge* last of them, then reviews asked and checks running.
- The listing adds `latestOpinionatedReviews(first: 20)` for who asked for changes. A page of 25 still costs 7 points, as before.
- The failing check is not in the listing: `statusCheckRollup.contexts` on every row would weigh far more than the few own rows that fail. The row asks the checks of its head (`/checks`) once tracked, which the list does right away; until then it says *Checks failing*.
- The code owners are stored on the pull request (`PR.CodeOwners`) when its page reads the reviewers and owner sets, so the list orders the reviewers asked without reading git.
- An explicit sort wins over the line. A page drawn from dejadiff's own summaries, before GitHub answers, has no line: they lack who is asked.
- `mergeStateStatus` is left out: a branch behind a base that protection requires up to date still reads *Ready to merge*.
- #35 attaches *Update branch* and *Merge* in `BlockerActions` (`web/src/features/repo/InboxTable.tsx`), which ends the line and renders nothing yet.

#### Done when

- [x] Each row of your pull requests says in one line what blocks it.
- [x] The ones waiting on you come first.
- [x] With #35, the ready ones offer *Merge*. The conflicting ones offer nothing: GitHub cannot update a branch that conflicts with its base.

## Later: valuable, but costs or risks more

### 8 Write review comments and submit a review from dejadiff

[Issue #8](https://github.com/alessio-perugini/dejadiff/issues/8) · size L

#### Problem

Even with the threads shown (#4), replying, commenting and approving still need GitHub, so the review loop doesn't close in dejadiff.

#### Proposal

Draft comments on lines and replies to threads, kept on the server until I submit them all as one review, *Comment*, *Approve* or *Request changes*, with `addPullRequestReview` (`commitOID`, `event`, `body`, `threads`).

#### Constraints

- GitHub takes line comments only on lines of the pull request's diff against its base, at the commit given. A line of an interdiff has to map to its line in the head; the left side of an interdiff, an old revision, can't take one. Offer a comment on the file there, or say why not.
- It needs a token that can write pull request reviews. Today reading is enough, so check and explain when it is missing.
- Whatever is submitted is public to the repository. *Submit* shows what will be posted, and where, and asks to confirm.

Depends on #4.

#### Settled

- #4 is not done, so this item reads the threads itself, to reply to them: from GitHub, as the pull request opens and at each sync that brings a push, listed at the top of their file with their text as plain text and *Reply*. Placing them under their lines, the summary and folding stay with #4.
- `addPullRequestReview` with `threads` takes neither comments on a file nor replies, so a review is posted as GitHub's own page does: `addPullRequestReview` with the head and no event starts it pending, `addPullRequestReviewThread` (a line, or `subjectType: FILE`) and `addPullRequestReviewThreadReply` add each draft, and `submitPullRequestReview` gives it the text and the verdict. When a step fails the pending review is deleted, after reading whether a submit whose answer got lost went through.
- A line comment keeps the blob its line is counted in. It holds while the file keeps that blob at the head, and at the post it is checked against GitHub's merge base and the hunks of the diff there, so a push or a moved base that changes it stops the post and names it.
- A sync that brings a new head moves each line draft from its blob to the file's blob at the new head, on its side (the head's on the right, its merge base's on the left), through their diff and a rename from the old head (`movedDrafts`). Lines that only moved get their new number; changed or deleted ones put the draft on the nearest line with `changed`, the old lines, and the post refuses it until the user keeps it there, makes it a file comment, or discards it (`POST .../drafts/{id}/settle`).
- A line takes a comment only where the right side is the latest revision, which maps its lines to the head one to one, and on the left side only in the diff from the base. Lines are single: no ranges.
- The token is not checked up front: its scopes say nothing for a fine-grained token. The post's first write starts an empty pending review, so a refusal there costs nothing and shows GitHub's message with what the token needs.
- Suggested changes: *Suggest* in the composer of a comment on lines of the head puts them, read from the head, in a ` ```suggestion ` block, which GitHub posts as a suggestion. A suggestion in a thread or a draft shows as a diff of the lines it is on against its own: a thread's from the hunk GitHub quotes over it, a draft's from the head. Replies, written in their thread's card, have no *Suggest*.

#### Done when

- [x] A review with line comments, replies and a verdict lands on GitHub as one review.
- [x] Drafts survive a reload.
- [x] Lines that can't take a comment say so.
- [x] A missing write permission shows a clear message.

### 9 One review inbox across all watched repositories

[Issue #9](https://github.com/alessio-perugini/dejadiff/issues/9) · size M

#### Problem

The list is per repository. With several watched repositories, I go through each to find what waits for me.

#### Proposal

The nav's *Repositories* group already switches between the watched repositories. What is left is one inbox across them: a page that lists the open pull requests of every watched repository together, in the same sections, with a repository column and the same filters, first of all *Needs my review* (#2), effort and *since my review*. The poller already syncs every watched repository, so this is mostly a view over data dejadiff has. Saved views for this page too.

Depends on #2.

#### Done when

- [ ] One page lists the open pull requests of all watched repositories.
- [ ] Filters and saved views work there as on a repository.

### 10 Show what came in from the base when a revision is rebased

[Issue #10](https://github.com/alessio-perugini/dejadiff/issues/10) · size S

#### Problem

A revision tagged *rebased* moved its merge base. dejadiff flags the files that don't replay cleanly and keeps the conflict markers, but doesn't show what changed on the base under the pull request's files, which is what explains a conflict resolution or a change the author had to make.

#### Proposal

When the two revisions compared have different merge bases (`from.base`, `to.base`), a *Base* view: the diff from the old merge base to the new one, limited to the files the pull request changes in either revision, with the base commits that touched them (`git log old..new -- <paths>`).

#### Done when

- [x] A compare across a rebase offers the *Base* view, and one without a rebase doesn't.
- [x] It shows only the files the pull request changes, with their base commits.

### 11 Notify on pushes and review requests

[Issue #11](https://github.com/alessio-perugini/dejadiff/issues/11) · size S

#### Problem

The poller knows when a tracked pull request got pushed to, but I find out only when I open the list.

#### Proposal

The open page asks the local server every minute or so, which costs nothing, and:

- puts a count in the tab title, favicon and a bell that lists them: pull requests pushed to since I looked, new since my review, and my review requests;
- optionally shows a desktop notification (browser `Notification` API), opt-in.

No background service beyond the page.

#### Done when

- [x] The tab title and favicon show the count and clear it as I open the pull requests.
- [x] Desktop notifications are off until I turn them on.
- [x] The bell lists them with why, and a notification names the pull request and opens it.

### 12 Dim moved code

[Issue #12](https://github.com/alessio-perugini/dejadiff/issues/12) · size M

#### Problem

A refactor that moves a block shows it as a big deletion plus a big addition. It is hard to tell moved code from changed code, and the effort estimate counts it in full.

#### Proposal

Detect runs of at least 3 lines removed in one place and added in another within the diff, as `git diff --color-moved` does, and draw them in a muted style, with a link between the two ends.

#### Settled

Moved lines count less in the effort estimate: a moved line counts once, as a removed line, where it lands, and nothing where it left. A moved pair reads like half an added line instead of one and a half.

#### Done when

- [x] Moved blocks are drawn apart from changed ones, within a file and across files.
- [x] A moved block with an edit inside shows the edit.

### 13 Distribute dejadiff as a binary

[Issue #13](https://github.com/alessio-perugini/dejadiff/issues/13) · size S

#### Problem

Running dejadiff today means a checkout and either the right Go toolchain or building the container image (`Dockerfile`, `compose.yaml`). There is nothing to download ready-made. That's fine for one person, but in the way of anyone else trying it. The page is embedded already (`//go:embed web` in `server.go`), so one binary would do.

Already done: dejadiff stops at the start on a git older than 2.52 (`checkGit` in `git.go`), the image ships git, difftastic and delta, and CI tests on Linux, macOS and Windows and builds the image for amd64 and arm64.

#### Proposal

- Rename the module from `dejadiff` to `github.com/alessio-perugini/dejadiff`, so `go install …@latest` works (with `GOPRIVATE` while the repository is private).
- On tags, release binaries for Linux, macOS and Windows, amd64 and arm64 (GoReleaser), and push the image CI already builds to the GitHub container registry.
- Optionally, a sample systemd user unit and launchd plist to keep the binary running, as `restart: unless-stopped` does for the container.

Its priority goes up if the team is to use dejadiff.

#### Done when

- [ ] `go install` works.
- [ ] A tag publishes the binaries and the image.

### 36 Read dependency updates at a glance

Issue to open · size M

#### Problem

Renovate and Dependabot open many pull requests whose diff is mostly a lock file. dejadiff marks lock files generated and leaves them closed (`generatedNames` in `generated.go`). That is right for a feature, but in a dependency update the lock file is the change, and its raw diff (`go.sum`, `package-lock.json`) can't be read.

#### Proposal

- Over each changed lock file, a table of the packages it changes: name, old version → new version, added or removed. Major bumps are marked. Start with the formats that keep one entry per package version: `go.sum`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `uv.lock`, `poetry.lock`. The others keep the raw diff.
- The release notes the bots put in the description already show beside the diff.
- *Approve* in the inbox's bulk bar (`BulkBar.tsx`), for the selected pull requests whose checks pass, through the review submit (`SubmitReview`). The ones it skips are named, as for *Snooze*.

#### Settled

- Bulk *Approve* only takes pull requests opened by a bot (a login ending in `[bot]`, or an app) whose checks pass, never your own. It asks first, naming how many.
- `go.mod` and `package.json` stay as they are: they read well enough.
- A lock file dejadiff can read opens on its table, the updated packages first, then the added and the removed; its raw diff stays closed under it until *Load diff*. `go.work.sum` and `npm-shrinkwrap.json` are read too, as `go.sum` and `package-lock.json`.
- Major means the major number changes. A minor bump under 1.0 is not marked: `golang.org/x` modules bump theirs every month.
- The server reads both blobs and compares the packages; the page asks once the file comes near the screen. GitHub's listing names an app without "[bot]", so the inbox rows say `bot` from the author's type.
- Bulk *Approve* takes only rows synced at their head, as the review submit needs, and posts no draft comments.

#### Done when

- [x] A changed lock file shows its version changes as a table above the raw diff.
- [x] Several selected pull requests can be approved at once, skipping those with failing checks.

### 38 Show images and Markdown as they look

Issue to open · size M

#### Problem

A binary file shows only "Binary file changed." (`web/src/features/diff/diff.js`), so a changed icon or screenshot can't be reviewed. A changed document reads as Markdown source, and a notebook as JSON.

#### Proposal

- An endpoint that serves a file of the mirror at a revision, with its type from the extension, `X-Content-Type-Options: nosniff` and a `sandbox` CSP. SVG is only ever shown in an `<img>`, never inline, as it can carry scripts.
- Images (PNG, JPEG, GIF, WebP, SVG): old and new side by side with their sizes, plus *Swipe* and *Onion skin* as on GitHub.
- Markdown: a *Rendered* toggle on the file that shows the new side rendered, through the same sanitizer as comments (`safehtml.ts`), with the changed blocks marked.

#### Settled

- Markdown is rendered by GitHub's `POST /markdown` in its `markdown` mode, as its file view renders a file, then sanitized by `safehtml.ts`. The `gfm` mode, made for comments, turns every line break into `<br>` and breaks the paragraphs of hard-wrapped documents.
- Notebooks are left out for now: images and Markdown first.
- Two endpoints, `GET …/blob` (an image's bytes) and `GET …/markdown` (GitHub's HTML), take `from`, `to`, `side` (`old` or `new`) and `path`, as the page has them for a file of a diff. They refuse unless `to` is a revision, a commit or the base of one of the pull request, `from` is one of those too, the parent of the commit `to`, or a revision replayed onto the base of `to` (the tree `compare` writes), and `from..to` changes `path`. `/blob` serves only the image extensions, `/markdown` only Markdown ones.
- An image goes out typed by its extension with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` and `Cross-Origin-Resource-Policy: same-origin`. The page fetches it and shows it in an `<img>` through a `blob:` URL, which gives its size in bytes too.
- A binary image always shows as an image. An SVG is text in git, so it shows its diff, and *Rendered* shows it as the other images. A deleted Markdown file has no *Rendered*. The diff of a stack shows no previews: its ends are no one pull request's.
- Changed blocks: the top-level blocks of GitHub's HTML of both sides pair by their longest common run (`lib/preview.ts`), before links are made absolute, as the two sides' commits differ. In a changed list only the items the old side has not got are marked. Removed blocks are not marked.
- Relative links and images in a Markdown file point where GitHub points them: `blob/<sha>/<folder>/` for a link, `raw/<sha>/<folder>/` for a source, at the right side's commit; `safeHTML` takes a resolver for that.

#### Done when

- [x] A changed image shows old and new.
- [x] A Markdown file can be read rendered, sanitized.
- [x] Nothing served from the mirror runs a script.

### 39 Save file filters and hide comment changes

Issue to open · size M

#### Problem

The filter box of the file tree (`pathFilter` in `web/src/features/diff/diff.js`) takes words, globs and `!`, but its text lives in `page.treeQuery` alone: it is gone at the next pull request, and the same `!*_test.go !*.pb.go` is typed again for every review. A change that rewrites comments, doc comments or license headers shows as much as one that changes code, and counts as much in the effort estimate, when a reviewer often wants the code first.

#### Proposal

- **Saved file filters**: a menu beside the filter box lists named filters, each a text of the box (*No tests* = `!*_test.go`). A click turns one on or off, and several chain: a file shows only when every filter on keeps it, and the box's own text too. *Save…* names the box's text, ✎ renames, × deletes, ☆ makes one a default. A filter is saved for every repository or for the one shown.
- **Hide comments**: a toggle like *Hide whitespace* that leaves out the changes made only to comments, on the server, so the file list, the counts, the effort, the moves and the search agree with what is drawn; the comment lines of a hunk that changes code too are dimmed.

#### Settled

- Saved file filters live on the server in `<data>/file-filters.json`, as `{"global": [...], "repos": {"owner/repo": [...]}}`, each `{name, query, default}`, like the list's saved views (`SavedFilter` in `store.go`). `GET`/`PUT /api/file-filters` read and write the global ones, `GET`/`PUT /api/repos/{owner}/{repo}/file-filters` a repository's. Names are unique within a scope, case aside.
- Saved filters chain: the ones on show as chips above the box, each with × to turn it off, and a file shows only when every chip's filter keeps it and the box's text does (each filter's own words read as the box reads them: plain words keep a file that matches any, a `!` word drops one). The chips apply everywhere the box does: the tree, the diff, Mine, the triage counts, `]u`/`[u` and the search. Turning a filter on leaves the box's text alone; the filters on, like the box's text, carry across the diffs of a pull request.
- Any number of filters are defaults, in both scopes. When a diff of a repository opens (pull request, commit, comparison, stack), every default of that repository and every global one turn on, unless the filters on were changed on that pull request since the page loaded. A global default can be turned off for one repository from its ☆ in that repository's menu (*Not by default here*), kept as `"off": {"owner/repo": ["name"]}` in `file-filters.json`.
- Filters on are never silent: the tree's head names them and says how much they hide together (*No tests + No generated hide 30 of 40 files*), and the menu's button is lit with how many are on.
- The menu lists the repository's filters, then the global ones, marked as such, each ticked while on. `:filter name, name` turns those on, `:filter` alone turns every one off; the command palette toggles each.
- Hide comments is the pref `hideComments` (`dejadiff:hide-comments`), sent as `nocom=1` with `ws` and `algo` (`diffParams` in `web/src/lib/prefs.ts`), `:set nocomments` / `:set comments`, and a toggle next to *Hide whitespace*. On the server it is `DiffOptions.IgnoreComments`, which reaches every place `IgnoreSpace` does: the file list, the patches, the moves, the effort and the search.
- The server leaves out a change whose every added and removed line is a comment or blank, as git's `-I<regex>` (`--ignore-matching-lines`) does, with the comment style of the file's extension: `//` and `/* … */` lines (including ` * ` continuations) for the C family, Go, Rust, Java, Kotlin, Swift, JS/TS, C#, Scala, PHP, Dart; `#` for Python, shell, Ruby, Perl, YAML, TOML, Makefiles, Dockerfiles, R, Nix, HCL; `--` for SQL, Lua, Haskell; `;` for Lisps and INI. A file of no known style, Markdown and text files above all, is left whole. A `#!` line, a C preprocessor line (`#include`, `#define`) and a Rust attribute (`#[…]`) are code.
- A line that holds code and a trailing comment is code. Python docstrings are strings, not comments, and stay.
- In a hunk the server keeps, a line whose tokens are all comments (`com` in `lib/syntax.js`) is dimmed, as moved lines are, while Hide comments is on.
- The tree's foot says how many files Hide comments left out entirely, like the moved lines it dims; a file whose only changes were comments leaves the list.
- With difftastic the toggle is off and its tooltip says why: difftastic diffs on its own.

#### Done when

- [ ] A file filter can be saved for every repository or for one, turned on and off from the menu, `:filter` and the palette, renamed and deleted.
- [ ] Several filters chain, each narrowing what the others and the box leave, and the tree says what they hide together.
- [ ] Every default filter turns on when a diff opens, and a global one can be kept off in one repository.
- [ ] Hide comments leaves out comment-only changes from the file list, the patches, the counts, the effort, the moves and the search, by the file's comment style.
- [ ] Comment lines in a hunk that changes code too are dimmed.
- [ ] The manual and the keys dialog describe both.

## Bets: ideas kept, not planned

### 14 Summarize an interdiff with AI

[Issue #14](https://github.com/alessio-perugini/dejadiff/issues/14) · size M

#### Idea

A *Summarize* button that sums up `rN → rM` in a few lines: changes grouped by intent ("renamed X", "addressed the comment on Y", "only rebased"), with links to the files. Only on click, never by itself.

#### Blocker

It sends source code to an external API. That needs an OK on data policy before any work. If it gets one: opt-in, off by default, key from the environment.

### 15 Shared multi-user deployment with GitHub OAuth

[Issue #15](https://github.com/alessio-perugini/dejadiff/issues/15) · size L

#### Idea

Today everyone runs their own dejadiff, which answers only on localhost because it acts with their GitHub token. A shared instance would need a GitHub OAuth or GitHub App login, state per user (reviewed marks, seen heads, viewed files, saved views), shared mirrors, and webhooks instead of polling.

#### Why not now

It changes the security model completely. It is worth it only if the team adopts dejadiff and installing it per person (#13) turns out to be the bottleneck.

### 16 GitLab and Bitbucket support

[Issue #16](https://github.com/alessio-perugini/dejadiff/issues/16) · size L

#### Idea

Put a forge interface over `github.go` and support GitLab merge requests (which keep their diff versions natively) and Bitbucket pull requests (which expose force pushes poorly).

#### Why not now

No demand: the repositories dejadiff is used on are on GitHub. Parked until that changes.
