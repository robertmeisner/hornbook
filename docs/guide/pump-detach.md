# Hornbook guide: A pump that outlives its chat

`hb pump --detach` starts the pump so that it keeps running after the chat or terminal that started it ends; this page says how to start it, where its output goes, how to see its state and how to stop it.

A pump started in the foreground is a child of the terminal or chat that starts it, so it stops when that chat restarts or closes, and nothing starts it again. Add `--detach` to any pump command, for example from a Claude Code or Codex chat:

```sh
hb pump --as claude:coordinator --economy --land --continuous --detach
```

**Start.** `--detach` goes with every other pump option. The command first makes every check a foreground `hb pump` makes (its options, the release, the task script and the agent-session gates), so a refusal is printed in the chat. When a pump already runs for the project, it starts nothing, exits 1 and names that pump's process. Otherwise it starts the same pump with the same options in a process session of its own, with no terminal, and waits up to 15 seconds for that pump to take the project's pump lock. It then prints `pump started (process <pid>); output in <log path>` and exits 0. On a busy machine the new pump can hold the lock but be too busy in its first cycle to answer with its process id; when the wait ends that way and the started pump is still running, it keeps that pump, prints `pump started (process <pid>); the pump lock's holder was too busy to confirm its process; output in <log path>` and exits 0. When the pump ends first or does not take the lock in time, it prints `pump did not start: <the log's last line>` and exits 1.

**Output.** The detached pump appends everything it prints, its `NEEDS COORDINATOR:` lines included, to `monitor/pump.log` in the state folder of the project's primary checkout (`.hornbook/monitor/pump.log`), also when it was started from a linked worktree. A pump it hands over to on a release or hb change writes to the same log. hb does not trim the log.

**State.** `hb monitor status` and `hb brief` show a detached pump as they show any pump; [the pump monitor](monitor.md#pump-monitor) writes its changes to the event feed.

**Stop.** A detached pump runs until it ends by itself, at its cycle limit or on an error, or until a person ends its process with `kill <pid>`, using the process id its start printed or that a second `hb pump`'s refusal names. Closing or restarting the chat that started it does not stop it. It is not started again after a machine or WSL restart; that is [login startup](startup.md).

**A detached continuous pump at a release activation.** A `--continuous --detach` start carries the agent session of the chat that started it to the pump, as a foreground pump carries its own. At each release activation such a pump moves to the new release once the session that started it (or its WSL relay session), or a current agent session of the pump's actor, such as the coordinator's next chat, has run `hb start` on that release; otherwise it waits and, after 60 minutes, ends with `handoff-refused` and a `NEEDS COORDINATOR:` line. See [Hand-over](pump-continuous.md#hand-over).

## A pump keeps the priority of the session that starts it

A pump, detached or not, runs at the processor priority (on Linux and macOS, the niceness) of the chat or terminal that starts it, and so do its landing checks. If that session itself runs lowered, at niceness 15 for example, it starts a pump whose landings lose the processor to every other piece of work on the computer. hb starts its workflow runs 10 priority steps below the hb that starts them, as the Shared cores item of [Working in parallel](parallel.md#working-in-parallel) says, and never changes the priority of the pump or its landing checks.

Another program can also lower a pump that is already running, and with it the work the pump starts from then on: for example another project's script that lowers this project's processes while its own checks run. `hb brief` and `hb doctor` then name the lowered pump the same way, and a restart at normal priority holds only until that program acts again.

The pump records its niceness in its status file (`monitor/pump-status.json`, key `niceness`) when it starts and at each cycle; on Windows it records none. When that niceness is above 0:

- `hb brief`'s [pump line](flow.md) ends with `; runs lowered at niceness 15, so its landing checks run slowly: stop it and start it again from a session at normal priority`, followed by a link to this section.
- `hb doctor` warns `pump: process <pid> runs lowered at niceness 15, ...` while that pump holds the project's pump lock and has not ended.

To start it at normal priority, stop it (`kill <pid>`) and start it again from a session that runs at niceness 0: a plain terminal, or on Linux with systemd, from your user's systemd, for example `systemd-run --user --collect --property=KillMode=process --setenv=PATH="$PATH" --property=EnvironmentFile=<key file> hb pump --as <you> --land --continuous --detach` (keep your tools and keys: see [the next section](#a-pump-restarted-from-systemd-keeps-the-persons-path-and-keys)). `ps -o ni= -p <pid>` shows a process's niceness. A pump reniced after its last cycle shows its recorded value until its next cycle.

## A pump restarted from systemd keeps the person's PATH and keys

A systemd user unit gets systemd's own environment, not the one of your terminal: a PATH without your own folders (where `git-lfs`, `pnpm` or a Node version manager live) and none of the key variables a profile reads. A pump started that way runs, but its landing checks fail on a missing tool, for example `git: 'lfs' is not a git command`, and the lane blames the integration branch. So the restart recipe above passes both:

- `--setenv=PATH="$PATH"` gives the unit your PATH.
- `--property=EnvironmentFile=<key file>` loads the key variables from the private file that holds them (one `NAME=value` per line, readable only by you).

Never put a key value in `--setenv`: it would show in the process list and in the unit. The pump records the names of the commands its checks and lanes need that its own PATH lacks, in its status file (key `missingCommands`, a sorted list; `[]` when none; none on Windows): `git`, `node`, the program of each command in the project's `checks`, and `git-lfs` when the project tracks Git LFS files. The program is the command's first word after any variables set in front of it (`npm` in `CI=1 npm test`), or the whole path when it stands in quotes, as in `"./my tools/run" --all`. Where hb cannot read the program it lists nothing for that command, and the check itself reports what it misses: a command that begins with a shell word (`cd tools && ./run`) or a bracket (`(npm test)`), one that sets its own `PATH`, and a program written with a backslash or a variable (`./my\ tools/run`, `$TOOLS/run`). A program given with a folder is looked for in that folder, starting from the project folder, and is listed only when no executable file is there. A program that is not there and whose path Git ignores, such as `./node_modules/.bin/vitest`, is not listed, because the [check setup](checks.md#check-setup) may install it in the landing's own worktree. hb does not announce such a program either when nothing installs it, or when the setup only links the project's own folder and the program is missing there: the check then fails and names it. For the commands in the list, `hb doctor` warns `pump: process <pid> cannot find git-lfs on its PATH, ...`, or for a program given with its folder `pump: process <pid> cannot start ./tools/run: the file is not there or not executable, ...`, while that pump holds the project's pump lock and has not ended, and adds nothing for an ended or dead pump, an empty list, or a status from an older release. For a command missing on the PATH, stop the pump and start it again with the recipe above. For a missing file, put it there or correct the check, then restart the pump, which reads the list only when it starts.
