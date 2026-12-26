# Hornbook guide: When a remote does not answer

When the server that holds a project's branches is silent or away, hb stops waiting after a short limit, names the remote, and keeps showing what it fetched last.

This happens when a computer wakes up on another network, a VPN drops, or a server accepts a connection and then sends nothing. Git alone can wait for many minutes, or without end.

## What you see

- **The panel.** `hb ui` opens on the backlog it fetched last and asks the remote in the background. While the remote stays silent, the top bar says how old that backlog is, as `Backlog 12 min old`, the terminal names the reason once, and hb asks again by itself every minute while somebody looks at the project. When the remote answers, the page shows the newest backlog by itself. Only a project whose backlog was never fetched on this computer has nothing to show, so its first start waits for the remote, up to the limit.
- **A panel whose remote wants a sign-in.** A user name, a password or a key passphrase cannot be typed for a read in the background. The panel still opens at once, and its terminal names the command to run, `hb --project <folder> task list`. Run it in another terminal and answer the question there; the page then moves to the newest backlog within a minute. hb does not ask that remote again until you did.
- **A command that needs the newest state**, such as `hb task new` or `hb task list`, ends with one sentence: `cannot fetch hb/backlog from origin: the remote does not answer; run the command again once it does`. Nothing was written. A read shows the last fetched state when you add `--no-fetch`.
- **The brief.** `hb brief` goes on with the last fetched backlog and says `the remote does not answer` beside the parts it could not check.

## The limit

- **No connection.** hb gives up on one try when a connection is not made within 12 seconds. It tries four times with short pauses, so a command waits about a minute.
- **A connection, then silence.** Over HTTPS, a server that took the request may still be preparing its answer, so hb waits until nothing at all has come for 60 seconds, and does not repeat such a read. Every byte counts, also the sign of life a server sends while it prepares. Over SSH, hb ends a connection whose other side has not reacted for 12 seconds; a server that is only busy still reacts.

A transfer that moves is never cut off, however slow it is, and neither is a person who is typing a password. A remote on the same computer has no such limit, and a push keeps git's own behaviour.

The limits cover fetching and listing branches. hb passes them to the one git process, changes none of your Git settings and writes nothing about the connection to disk. Your own settings win:

- `ConnectTimeout` and `ServerAliveInterval` in your SSH configuration stay as they are.
- `http.lowSpeedTime` in your Git settings replaces the 60 seconds; git applies it itself, together with `http.lowSpeedLimit`.
- `GIT_HTTP_LOW_SPEED_TIME=<seconds>` in the environment replaces the 12 seconds, and five times that number the 60, for a network where a working connection is often silent for longer.
- An SSH program other than OpenSSH, or one named by `GIT_SSH`, runs without hb's limit, and so does a read over HTTPS while you trace it with `GIT_TRACE_CURL` or `GIT_CURL_VERBOSE`.
