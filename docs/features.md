# dejadiff features

Every feature at a glance. Details live in the [manual](manual.md).
Screenshots show pull requests of [cli/cli](https://github.com/cli/cli).

- [Inbox](#inbox)
- [Pull request](#pull-request)
- [Revisions](#revisions)
- [Commits](#commits)
- [Stacks](#stacks)
- [Files](#files)
- [Diff view](#diff-view)
- [Review](#review)
- [Keyboard](#keyboard)

---

## Inbox

Open pull requests, sorted by what needs you first.

![Inbox](features/inbox.webp)

- **Sections**: *Needs your review*, *Needs your teams' review*, *Changed
  since your review*, *Updated since you looked*, *Not opened yet*, *Not
  reviewed yet*, *Up to date*, *Your pull requests*, *Drafts*, *Snoozed*.
- **Row badges**: CI ✓ ✗ ●, review effort, size, comments, stack position,
  *changes requested*, *conflicts*, *idle 47d*, Jira links.
- **Your own pull requests** say what blocks them.
- **Updates bell** counts pull requests with something new for you.

**Filters**: author, label, effort, pushes, review decision, checks, conflicts.

![Review filter](features/inbox-review-menu.webp)

**Effort**: XS to XL, with an estimate in minutes.

![Effort filter](features/inbox-effort-menu.webp)

**Saved views**: save the filters under a name (`:w name`).

![Saved view](features/saved-view.webp)

**Bulk actions**: select rows (`x`), then snooze, mark seen or approve.

![Bulk selection](features/inbox-select.webp)

---

## Pull request

![Pull request header](features/pr.webp)

- **Header**: revisions and force pushes, review effort, checks, labels.
- **Reviewers**: verdict of each, and who GitHub still waits for.
- **Code owners** of the changed files.
- **Description** card, with what changed in it since you viewed it.

**⋯ menu**: sync, copy checkout command, local clone, snooze, merge,
auto-merge, update branch.

![More menu](features/pr-more-menu.webp)

**Checks**: every job, its steps and the end of a failed log. Re-run failed jobs.

![Checks](features/checks.webp)

---

## Revisions

Every push and force push is a revision (`r1`, `r2`, …), kept in a local mirror.

**Compare any two revisions**, or one against its base. Presets: *Since
your review*, *Latest push*, *Since you last looked*, *Whole pull request*.

![Compare menu](features/compare-menu.webp)

**Interdiff**: rebases are replayed, so you see only what the author changed.
The [examples](examples.md) show it for each kind of push.

![Interdiff after a rebase](features/interdiff.webp)

**Conflicts** of the replay are flagged, with git's markers left in.

![Conflict markers](features/conflicts.webp)

**Base tab**: what the base branch brought in between.

![Base tab](features/base.webp)

---

## Commits

**Commits tab**: `git range-diff` between two revisions.

![Range-diff](features/commits.webp)

**By commit**: review several pushes one commit at a time.

![By commit](features/by-commit.webp)

---

## Stacks

Pull requests based on each other (Graphite, git-spice, spr, by hand)
show as a stack. *Whole stack* is one diff for all of them.

![Whole stack](features/whole-stack.webp)

---

## Files

**File tree**: grouped by code owner, with viewed progress and effort left.

![File tree](features/file-tree.webp)

**Filter** with text, globs and `!`. Save filters, chain them, make them default.

![File filter](features/file-filter.webp)

- **Mine**: only the files you own (`gm`).
- **Generated files** grouped last.
- **Moved code** dimmed, **moved files** shown as renames.
- **Images** side by side, swipe or onion skin.
- **Markdown** rendered, changed blocks marked.
- **Massive diffs** load lazily: 2,000 files open in under half a second.

**Dependency updates**: lock files open on a table of package changes.

![Dependency updates](features/deps.webp)

---

## Diff view

**Built-in**, with syntax colours.

![Built-in engine](features/builtin.webp)

**difftastic**

![difftastic](features/difftastic.webp)

**delta**

![delta](features/delta.webp)

**Split view** (`:set split`).

![Split view](features/split.webp)

**View menu**: layout, whitespace, comment-only changes, threads, bots,
grouping, engine, algorithm, editor.

![View menu](features/view-menu.webp)

**Themes**: light, dark, dimmed, high contrast, and diff themes.

![Dark theme](features/dark.webp)

- **Unchanged lines** expand 20 at a time or all at once.
- **Open in editor** (VS Code, Cursor, JetBrains, custom), at the line.
- **On GitHub**: jump to the same line on GitHub.

---

## Review

- **Mark reviewed** (`:w`): next time it opens on what changed since.
- **Viewed** files, kept in sync with GitHub.
- **Review threads** under their lines, following code that moved.
- **Line comments** and **suggested changes**, posted as one review.
- **AI review** by [Open Code Review](https://open-codereview.ai/), with your
  own model provider, only when you ask: follow it from any page, then turn
  its findings into drafts.
- **Next file not viewed** (`]u`), **next pull request** (`]p`).

**Conversations** (`gc`): the discussion and every review thread.

![Conversations](features/conversations.webp)

---

## Keyboard

**Vim keys** on every page. `?` lists them.

![Keys](features/keys.webp)

**Command palette** (`Ctrl-K`): run any action, jump to a file or revision,
open a pull request.

![Command palette](features/palette.webp)
