dejadiff is one program that runs on your machine and serves its page on
<http://localhost:7777>. It needs a GitHub token: `GH_TOKEN` or
`GITHUB_TOKEN`, or a logged-in [`gh`](https://cli.github.com/).

## With Docker

The image includes git, difftastic and delta.

```sh
GH_TOKEN=$(gh auth token) docker run -d --name dejadiff -e GH_TOKEN \
  -p 127.0.0.1:7777:7777 -v dejadiff-data:/data ghcr.io/alessio-perugini/dejadiff
```

## A release binary

Download the one for your platform from the
[releases page](https://github.com/alessio-perugini/dejadiff/releases),
for Linux, macOS and Windows on amd64 and arm64. It needs git 2.52 or newer
on `PATH`.

## With Go

```sh
go install github.com/alessio-perugini/dejadiff/cmd/dejadiff@latest
dejadiff
```

## Open a pull request

Enter a repository (`owner/repo`) or a pull request (`owner/repo#123`, or
its URL) in the top bar. You can also swap `github.com` for
`localhost:7777` in any GitHub repository or pull request URL. A
bookmarklet does it for the page you are on:

```js
javascript:if(location.host==='github.com')location.href='http://dejadiff.localhost:7777'+location.pathname
```

## Options
