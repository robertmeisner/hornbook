# Hornbook guide: When a remote does not answer

When the server that holds a project's branches is silent or away, hb stops waiting after a short limit, names the remote, and keeps showing what it fetched last.

This happens when a computer wakes up on another network, a VPN drops, or a server accepts a connection and then sends nothing. Git alone can wait for many minutes, or without end.

## What you see

- **The panel.** `hb ui` opens on the backlog it fetched last and asks the remote in the background. While the remote stays silent, the top bar says how old that backlog is, as `Backlog 12 min old`, the terminal names the reason once, and hb asks again every minute while somebody looks at the project. When the remote answers, the page shows the newest backlog by itself. Only a project whose backlog was never fetched on this computer has nothing to show, so its first start waits for the remote, up to the limit.
- **A command that needs the newest state**, such as `hb task new` or `hb task list`, ends with one sentence: `cannot fetch hb/backlog from origin: the remote does not answer; run the command again once it does`. Nothing was written. A read shows the last fetched state when you add `--no-fetch`.
- **The brief.** `hb brief` goes on with the last fetched backlog and says `the remote does not answer` beside the parts it could not check.

## The limit

hb gives up on one try when nothing at all comes for 12 seconds. It tries four times with short pauses, so a command waits about a minute. A transfer that moves is never cut off, however slow it is: only silence counts. A remote on the same computer has no such limit, and a push keeps git's own behaviour.

The limit covers fetching and listing branches, over HTTPS and over SSH. hb passes it to the one git process and changes none of your Git settings. Your own settings win:

- `http.lowSpeedLimit` and `http.lowSpeedTime` in your Git settings stay as they are, for the transfer itself.
- `GIT_HTTP_LOW_SPEED_TIME=<seconds>` in the environment replaces the 12 seconds everywhere, for a network where a working connection is often silent for longer.
- An SSH program other than OpenSSH, or one named by `GIT_SSH`, runs without hb's limit.
