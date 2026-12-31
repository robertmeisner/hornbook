# Hornbook guide: When a remote does not answer

For a local checkout, when the server that holds a project's branches is silent or away, hb stops waiting after a minute of silence, names the remote, and keeps showing what it fetched last.

This happens when a computer wakes up on another network, a VPN drops, or a server accepts a connection and then sends nothing. Git alone can wait for many minutes, or without end.

## What you see

- **A project [opened by its address](ui-remote.md).** `hb ui --remote <URL>` opens the page while it reads. When no backlog was fetched before and none comes, its pages say that the backlog cannot be read. Otherwise they keep the last state, say how old it is and name the reading that failed. Check the `hb/backlog` branch and sign in through Git or your SSH agent separately. hb tries again every minute while you look, and the other projects do not wait.
- **The local panel.** `hb ui` opens on the backlog it fetched last and asks the remote in the background, then again every minute while somebody looks at the project. While the remote stays silent, also after it had answered before, the top bar says how old that backlog is, as `Backlog 12 min old`, the terminal names the reason once, and hb goes on asking. When the remote answers, the page shows the newest backlog by itself. Only a project whose backlog was never fetched on this computer has nothing to show, so its first start waits for the remote, up to the limit; when that fails, the panel opens on the other projects and asks again every minute while somebody looks.
- **A local project whose remote wants a sign-in.** A user name, a password or a key passphrase cannot be typed for a read in the background. The panel still opens at once, and its terminal names the command to run, `hb --project <folder> task list`. Run it in another terminal and answer the question there; the page then moves to the newest backlog within a minute. hb does not ask that remote again until you did, and the top bar says how old the shown backlog is. The same happens when a sign-in runs out while the panel is open.
- **A command that needs the newest state**, such as `hb task new` or `hb task list`, ends with one sentence: `cannot fetch hb/backlog from origin: the remote does not answer; run the command again once it does`. Nothing was written. A read shows the last fetched state when you add `--no-fetch`.
- **The brief.** `hb brief` goes on with the last fetched backlog and says `the remote does not answer` beside the parts it could not check.
- **A step of a run.** The steps that load a task for a groom, load findings, load or check a recheck, or prepare a conflict merge need the newest state, so such a step fails with one line, as `GATE FAILED: cannot fetch the ledger from origin: the remote does not answer`. Start the run again once the remote does. A build that only wanted the task's current notes goes on without them, and its `task-notes.md` says that the remote does not answer.

## The limit

hb stops waiting for a remote once nothing at all has come from it for 60 seconds. The same limit holds while the connection is being made and while hb waits for the answer, over HTTPS and over SSH. Every byte and every new sign of progress starts the count again, also the sign of life a server sends while it prepares its answer, so a transfer that moves is never cut off, however slow it is. You have the same minute to confirm a sign-in, for example with a tap on your phone.

A read that ended by this limit is not tried again, so a command waits about a minute. When a connection comes up and then goes silent, it can be up to two. A read that lost its connection, or did not find the server's name, is tried again up to three times with short pauses. When your system or SSH gives up on a connection before hb does, you get the same sentence, and hb does not try again either.

The limit covers fetching and listing branches, in hb's commands and in the steps of a run, on `origin` as on a private remote. Each read of a task's current notes between two tries of a build is also ended after a minute in all, even while something still comes. A remote on the same computer has no such limit, and a push keeps git's own behaviour. hb passes the limit to the one git process, changes none of your Git settings and writes nothing about the connection to disk. Your own settings win:

- `ConnectTimeout` and `ServerAliveInterval` in your SSH configuration stay as they are.
- `http.lowSpeedTime` in your Git settings replaces the 60 seconds from the request on; git applies it itself, together with `http.lowSpeedLimit`.
- `GIT_HTTP_LOW_SPEED_TIME=<seconds>` in the environment replaces the 60 seconds, for a network where a working connection is often silent for longer.

## What the limit does not cover

- **Several addresses.** SSH counts the limit for each address of a host, so a host with several can take several minutes.
- **A password asked while the connection is being made.** A password or key passphrase that SSH asks for then, also at a jump host, has to be typed within the minute. Over HTTPS, git asks between two requests, and there you can take your time.
- **Shared SSH connections.** A connection shared through `ControlMaster` keeps the settings it was opened with.
- **`ServerAliveInterval 0`.** In your SSH configuration this counts as not set, so hb's limit applies.
- **Other SSH programs.** One other than OpenSSH, or one named by `GIT_SSH`, runs without hb's limit.
- **A conflict run on an older task branch.** When the task branch still holds hb's scripts from a release without this limit, the step that prepares the merge fetches from `origin` with plain git.
- **Your own trace.** A read over HTTPS has no limit while you trace it with `GIT_TRACE_CURL` or `GIT_CURL_VERBOSE`.
- **A helper of git on Windows.** When git has failed while a program it started still waits for the server, hb goes on after about two seconds with git's message. On Linux and macOS it also ends that program; on Windows the program can stay behind until its connection closes.
