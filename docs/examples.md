# dejadiff examples

What you see in dejadiff after each kind of push, on three small pull
requests you can open yourself. Each example says what the author did, what
GitHub's compare link shows for that push, and what dejadiff shows.

| The author… | Pull request | Compare |
| --- | --- | --- |
| [rebased, nothing else](#rebased-nothing-else) | [#34](https://github.com/alessio-perugini/dejadiff/pull/34) | `r3 → r4` |
| [rebased and changed code](#rebased-and-changed-code) | #34 | `r4 → r5` |
| [rebased and only fixed a conflict](#rebased-and-only-fixed-a-conflict) | #34 | `r2 → r3` |
| [rebased, fixed a conflict and changed code](#rebased-fixed-a-conflict-and-changed-code) | #34 | `r1 → r2` |
| [rebased, then fixed what the new base broke](#rebased-then-fixed-what-the-new-base-broke) | #34 | `r5 → r6` |
| [amended a commit](#amended-a-commit) | [#35](https://github.com/alessio-perugini/dejadiff/pull/35) | `r1 → r2` |
| [squashed, reordered and reworded](#squashed-reordered-and-reworded) | #35 | `r2 → r3` |
| [pushed a commit on top](#pushed-a-commit-on-top) | [#36](https://github.com/alessio-perugini/dejadiff/pull/36) | `r1 → r2` |
| [merged the base into the branch](#merged-the-base-into-the-branch) | #36 | `r2 → r3` |

To follow along, enter `alessio-perugini/dejadiff#34` in the top bar, open
the *Compare* menu (`c`) and pick the two revisions. The pull requests
change a toy Go package, `demo/greet`, and each has a base branch of its
own, so nothing in them reaches `main`.

## Rebased, nothing else

The base branch got a new commit. The author rebased onto it and force
pushed, without touching their own commits.

- **GitHub's compare** shows `langs.go`, the file the base changed.
- **dejadiff** shows no file, under one line: *Only rebased onto 69f2e8f,
  no change in content*.

There is nothing to review. The *Revisions* tab says the same of that push,
so you can tell without opening it.

<details>
<summary>See it in dejadiff</summary>

![r3 → r4: only rebased, no change in content](features/example-rebase-only.webp)

</details>

## Rebased and changed code

The base moved again, and this time the author also changed `Farewell` to
trim the name.

- **GitHub's compare** shows three files: the two the author changed and
  the README the base changed.
- **dejadiff** shows the author's two files, `farewell.go` and
  `farewell_test.go`:

```diff
 func Farewell(name string) string {
-	return fmt.Sprintf("Goodbye, %s!", name)
+	return fmt.Sprintf("Goodbye, %s!", strings.TrimSpace(name))
 }
```

A line over the diff says it was rebased onto `7756e85`, and that the file
the base changed in between is left out.

<details>
<summary>See it in dejadiff</summary>

![r4 → r5: the two Farewell files](features/example-rebase-change.webp)

</details>

## Rebased and only fixed a conflict

The base changed the line right under one the pull request adds, so the
rebase stopped on a conflict. The author kept both sides and changed
nothing else.

- **GitHub's compare** shows three files, with the base's languages and
  README among them.
- **dejadiff** shows `greet.go` alone, tagged *conflict*, with a `!` in the
  file tree:

```diff
 func Greet(name string) string {
-<<<<<<< 5d0adc93b89466cfad96b61f3eae8f15a77c9171
-	if name == "" || name == "-" {
-=======
 	name = strings.TrimSpace(name)
-	if name == "" {
->>>>>>> a5fb50b7a1d60cb5b5ffd4bc24fc6bca506d1cf0
+	if name == "" || name == "-" {
 		name = "there"
 	}
```

The left side is the old revision replayed onto the new base, with git's
markers where it did not replay: the base's side first, then the author's.
The right side is what the author pushed. So the diff is the resolution:
here the `TrimSpace` line of the pull request is kept, and so is the
base's new condition.

<details>
<summary>See it in dejadiff</summary>

![r2 → r3: greet.go, tagged conflict](features/example-rebase-conflict.webp)

</details>

## Rebased, fixed a conflict and changed code

The first rebase of the pull request. The base changed the default name
from "world" to "there", on the lines the pull request rewrote. The author
took the base's side, updated a test to match, and fixed a typo on the way.

- **GitHub's compare** shows five files.
- **dejadiff** shows three. `greet.go` is tagged *conflict*:

```diff
 	if name == "" {
-<<<<<<< e073e309f7927166ff9f5b50e889904d8978bd5c
 		name = "there"
-=======
-		return Hello("en") + "!"
->>>>>>> ca53ad6637d6bfcd49f2413341fc343007dfd9a9
 	}
```

  `greet_test.go` and `farewell.go` are plain changes, the new expectation
  and the typo. A conflict fix and other changes in one push stay apart,
  each in its file.

<details>
<summary>See it in dejadiff</summary>

![r1 → r2: three files, greet.go tagged conflict](features/example-rebase-conflict-change.webp)

</details>

## Rebased, then fixed what the new base broke

The base dropped the comma from the greeting. The rebase went through with
no conflict, but a test of the pull request still expected the comma, so
the author fixed it.

- **GitHub's compare** shows `greet.go` and `greet_test.go`, the base's
  change and the author's mixed together.
- **dejadiff** shows `greet_test.go` with the author's two lines:

```diff
-	if got, want := Greet("  Ada "), "Hello, Ada!"; got != want {
+	if got, want := Greet("  Ada "), "Hello Ada!"; got != want {
```

Why they changed is in the *Base* tab, which appears when the base moved.
It lists the base commit that touched the pull request's files, *Drop the
comma from the greeting*, and shows its diff:

```diff
-	return fmt.Sprintf("%s, %s!", Hello("en"), name)
+	return fmt.Sprintf("%s %s!", Hello("en"), name)
```

<details>
<summary>See it in dejadiff</summary>

![r5 → r6: the test the author fixed](features/example-rebase-broke.webp)

![The Base tab of r5 → r6: the base commit that dropped the comma](features/example-rebase-broke-base.webp)

</details>

## Amended a commit

After a review the author changed the second of three commits, *Add
Whisper*, and force pushed. The base did not move.

- **GitHub's compare** shows the same two files as dejadiff here: with no
  rebase there is nothing to leave out.
- **dejadiff** shows `whisper.go` and `whisper_test.go`:

```diff
 func Whisper(name string) string {
-	return strings.ToLower(Greet(name))
+	return strings.ToLower(strings.TrimSuffix(Greet(name), "!"))
 }
```

What dejadiff adds is the *Commits* tab. It pairs the commits of the two
revisions as `git range-diff` does: *Add Shout* and *fix typo* are
unchanged, *Add Whisper* is changed, with the change to its patch.

<details>
<summary>See it in dejadiff</summary>

![r1 → r2: the two Whisper files](features/example-amend.webp)

![The Commits tab of r1 → r2: one commit changed](features/example-amend-commits.webp)

</details>

## Squashed, reordered and reworded

Before merging, the author tidied the history: *fix typo* squashed into
*Add Shout*, *Add Whisper* moved first and given a longer message. The
files are the same as before.

- **GitHub's compare** shows no difference in the files.
- **dejadiff** says *No changes* in *Changes*, and in *Commits*: *2 changed
  · 1 dropped*. *Add Whisper* changed its message only, *Add Shout* took in
  the typo fix, and *fix typo* is gone.

So you can check that a force push only tidied up, and see where each old
commit went.

<details>
<summary>See it in dejadiff</summary>

![The Commits tab of r2 → r3: two commits changed, one dropped](features/example-squash-commits.webp)

</details>

## Pushed a commit on top

The author pushed a second commit and rewrote nothing.

- **GitHub** lists the new commit on the pull request.
- **dejadiff** makes it a revision, *pushed*, and `r1 → r2` is that commit's
  two files.

GitHub records force pushes but not plain ones, so dejadiff only knows the
heads it saw: several pushes between two syncs come as one revision. A pull
request left open syncs by itself.

<details>
<summary>See it in dejadiff</summary>

![r1 → r2: the commit pushed on top](features/example-push.webp)

</details>

## Merged the base into the branch

The base got two commits, and the author merged it into the branch, as
GitHub's *Update branch* button does, then pushed.

- **GitHub's compare** shows the two files the merge brought in.
- **dejadiff** shows no file: *Only rebased onto fd9f0df, no change in
  content*. The revision is *pushed, rebased*, as its merge base moved.

A merge of the base reads like a rebase: what it brought in is left out of
*Changes* and shown in the *Base* tab.

<details>
<summary>See it in dejadiff</summary>

![r2 → r3: the merge of the base, no change in content](features/example-merge.webp)

</details>

## When a revision is unavailable

dejadiff fetches each revision by its commit and keeps it. A commit that a
force push dropped can only be fetched while GitHub still has it. If you
open one of these pull requests long after its pushes, an old revision may
show as unavailable, and it cannot be compared.
