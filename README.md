<p align="center">
  <img src="docs/logo.png" alt="dejadiff" width="360">
</p>

<p align="center">
  <b>See what changed between the pushes of a GitHub pull request, force pushes included.</b>
</p>

<p align="center">
  <a href="https://alessio-perugini.github.io/dejadiff/">Website</a> ·
  <a href="https://alessio-perugini.github.io/dejadiff/docs/install/">Docs</a> ·
  <a href="https://github.com/alessio-perugini/dejadiff/releases">Releases</a>
</p>

---

After a rebase, GitHub's *compare* link diffs the old head against the new
one, so you also see every commit that landed on the base branch in between.
dejadiff keeps every revision of the branch and shows the **interdiff**: it
replays the old revision onto the new base first, so you see only what the
author changed.

It is a small local web app, a single Go binary, in the spirit of
[Reviewable](https://reviewable.io/).

<p align="center">
  <a href="promo/dejadiff.mp4"><img src="promo/poster.webp" alt="Watch the dejadiff film" width="640"></a>
</p>
<p align="center"><sub>Every feature in a 2-minute film (<a href="promo/dejadiff.mp4">MP4</a>)</sub></p>

<p align="center">
  <a href="docs/features/interdiff.webp"><img src="docs/features/interdiff.webp" alt="Interdiff between two revisions" width="270"></a>
  <a href="docs/features/inbox.webp"><img src="docs/features/inbox.webp" alt="Review inbox" width="270"></a>
  <a href="docs/features/by-commit.webp"><img src="docs/features/by-commit.webp" alt="Reviewing one commit at a time" width="270"></a>
</p>
<p align="center"><sub>Interdiff between pushes · Review inbox · By commit</sub></p>

## Features

- **Every revision kept.** Each push and force push becomes a revision
  (`r1`, `r2`, …), pinned in a local mirror, so commits GitHub
  garbage-collects stay around.
- **Diff any two revisions**, or a revision against its base. Rebases are
  replayed with `git merge-tree`, and conflicts are flagged with git's
  markers left in.
- **Review inbox.** Open pull requests sorted into *Needs your review*,
  *Needs your teams' review*, *Changed since your review*, *Updated since you looked*, *Not opened yet*, *Not reviewed yet*
  and *Up to date*,
  with filters, sorting and saved views. Each row says whether it is
  approved, has changes requested or conflicts, and filters keep the ones
  approved, blocked, with failing checks or conflicts. Your own pull
  requests say what blocks each, the ones waiting on you first. Approving or
  requesting changes on GitHub marks the revision reviewed.
- **Commits view.** `git range-diff` between revisions, commit-by-commit
  diffs, and *By commit*: review several pushes together one commit at a
  time, marking each commit viewed.
- **Stacks.** Pull requests based on each other (Graphite, git-spice, spr or
  by hand) show as a stack, with one diff for the whole stack.
- **Review on GitHub.** Mark files *Viewed* (kept in sync with GitHub), read
  review threads and CI status, see who reviewed and who GitHub still
  waits for, and post line comments as one review.
- **Land it from dejadiff.** Merge a pull request or turn on auto-merge,
  bring its branch up to date with its base, and re-run failed Actions
  jobs, each after a dialog that names the revision it acts on.
- **Review effort** for each pull request, from XS to XL, with an estimate
  in minutes.
- **Smarter diffs.** Moved code and moved files are detected, generated files
  are grouped last, files are grouped by CODEOWNERS, changed images show
  old and new (side by side, swipe or onion skin), Markdown can be read
  rendered with its changed blocks marked, and big diffs load lazily (2,000
  files open in under half a second). The file tree's filter can be saved
  by name, for one repository or for all; saved filters turn on and off
  and chain, and any of them can be defaults.
- **Diff engines and themes.** The built-in view with syntax colours,
  [difftastic](https://difftastic.wilfred.me.uk/) or
  [delta](https://dandavison.github.io/delta/), several themes, and split or
  unified view.
- **Vim keys** on every page. Press `?` to list them.

See them all with screenshots in the
[feature tour](https://alessio-perugini.github.io/dejadiff/docs/features/), and
every detail in the [docs](https://alessio-perugini.github.io/dejadiff/docs/install/).

## Quick start

You need:

- [Go](https://go.dev/dl/) 1.27 or newer
- [git](https://git-scm.com/) 2.52 or newer on `PATH`
- a GitHub token in `GH_TOKEN` or `GITHUB_TOKEN`, or a logged-in
  [`gh`](https://cli.github.com/) CLI

```sh
git clone https://github.com/alessio-perugini/dejadiff.git
cd dejadiff
go run ./cmd/dejadiff
```

Open <http://localhost:7777>, then enter a repository (`owner/repo`) or a
pull request (`owner/repo#123`, or its URL) in the top bar. You can also
replace `github.com` with `localhost:7777` in any GitHub repository or pull
request URL.

### Open a GitHub page in dejadiff

A bookmarklet opens the GitHub pull request or repository you are looking
at in dejadiff. In Chrome, show the bookmarks bar (`Ctrl+Shift+B`),
right-click it, choose **Add page…**, and paste this as the URL:

```js
javascript:if(location.host==='github.com')location.href='http://dejadiff.localhost:7777'+location.pathname
```

On a pull request page, click it to open that pull request in dejadiff. It
does nothing on other sites. Change the address if dejadiff listens on
another port.

dejadiff runs on Linux, macOS 13+ and Windows 10+, on amd64 and arm64.

> **Older git?** Debian, Ubuntu before 26.04 and Xcode ship an older git.
> Get a newer one with `brew install git` (macOS),
> `winget install --id Git.Git` (Windows) or `ppa:git-core/ppa` (Ubuntu).

### With Docker

The image includes git, difftastic, delta and `ocr`, for the AI review. That
needs a model provider, [set once in the container](docs/manual.md#in-a-container).

```sh
export GH_TOKEN=$(gh auth token)
docker compose up -d
```

Or without Compose, with the image of the latest release:

```sh
GH_TOKEN=$(gh auth token) docker run -d --name dejadiff -e GH_TOKEN \
  -p 127.0.0.1:7777:7777 -v dejadiff-data:/data ghcr.io/alessio-perugini/dejadiff
```

Each release also has binaries for every platform on the
[releases page](https://github.com/alessio-perugini/dejadiff/releases).

See the [manual](docs/manual.md#in-a-container) for multi-platform builds and
bind mounts.

## Options

| Flag    | Default                   | Description                                              |
| ------- | ------------------------- | -------------------------------------------------------- |
| `-addr` | `127.0.0.1:7777`          | Address to listen on. Keep it on loopback.               |
| `-data` | `~/.local/share/dejadiff` | Data directory (`$XDG_DATA_HOME/dejadiff` if set).       |
| `-poll` | `10m`                     | How often to sync watched repositories. `0` disables it. |

Optional tools: install `difft` or `delta` to use them as diff engines, and
[`ocr`](https://open-codereview.ai/) to review a diff with AI, which sends it to
the model provider you set in `ocr` (see *AI review* in the
[manual](docs/manual.md)).

## Security

dejadiff acts with your GitHub token, so it is meant to run on your own
machine only. It answers only requests for `localhost` or a name under
`.localhost` (such as `dejadiff.localhost`, handy for tools that track time
by host), but anyone who can
reach the port can fake that, so keep `-addr` on a loopback address and
publish the container port on `127.0.0.1` only.

To post reviews the token needs the `repo` scope (or *Pull requests: write*
for a fine-grained token). To merge a pull request, turn on auto-merge or
update its branch, a fine-grained token also needs *Contents: write*, and
to re-run Actions jobs *Actions: write*; the `repo` scope covers both. To
group files by team ownership it needs `read:org`.

## Data

Everything lives in the data directory:

- `repos/`: a bare mirror of each repository, with every revision pinned
  under `refs/dejadiff/pull/<n>/`
- `state.json`: tracked pull requests and draft reviews
- `filters.json`: saved views
- `file-filters.json`: saved file filters, for every repository and for each
  one, and the global defaults each repository keeps off
- `clones.json`: the local clone of each repository, for *Open in editor*
- `ai-reviews.json`: the last AI review of each pull request
- `ai-models.json`: yours to write, if a model provider lists its models
  elsewhere than beside its endpoint, or needs other headers (see the manual)

A sync only fetches what is new, so nothing is downloaded twice.

## Development

```sh
go vet ./...
go test ./...
```

The command is [`cmd/dejadiff/`](cmd/dejadiff/), and its packages are in
[`pkg/`](pkg/): `git` reads the mirrors and computes the diffs, `github`
talks to GitHub, `tracker` keeps the revisions and reviews, and `server` is
the HTTP API. The UI in [`web/`](web/) is React with Vite, Tailwind CSS and
shadcn/ui. Its build, `web/dist`, is committed and embedded in the binary,
so `go run ./cmd/dejadiff` needs no Node. After changing the UI, rebuild it:

```sh
cd web
npm ci
npm run build
```

`npm run dev` serves the UI with hot reload on <http://localhost:5173> and
sends `/api` to a dejadiff on `127.0.0.1:7777` (`DEJADIFF=host:port` to change
it). See [ROADMAP.md](ROADMAP.md) for what is planned next.

## License

[Apache License 2.0](LICENSE)
