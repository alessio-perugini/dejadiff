# Contributing

## Commit messages

Commits and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org):
`type(scope): subject`, with the scope optional. CI checks this on every pull request.

| Type | Effect on the next release |
| --- | --- |
| `fix:` | patch (0.1.0 → 0.1.1) |
| `feat:` | minor (0.1.0 → 0.2.0) |
| `feat!:`, `fix!:` or a `BREAKING CHANGE:` footer | minor while in 0.x, major after 1.0 |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `perf:`, `build:`, `style:`, `revert:` | none |

## Releases

[release-please](https://github.com/googleapis/release-please) keeps a release pull request open
on `main` while there are unreleased `feat` or `fix` commits. Merging it tags the version, writes
`CHANGELOG.md`, creates a draft GitHub release, builds the binaries and the container image, and
publishes the release once they are all in place.

Releases are immutable: once published, their files cannot change. If a build fails, the release
stays a draft. Re-run the failed jobs, or run the "Release Please" workflow by hand with its tag.
