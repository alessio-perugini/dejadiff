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
`CHANGELOG.md`, publishes the GitHub release and builds the binaries and the container image.

To rebuild the binaries and image of an existing release, run the "Release Please" workflow by
hand with its tag.
