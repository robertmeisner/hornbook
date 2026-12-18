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

To start it at normal priority, stop it (`kill <pid>`) and start it again from a session that runs at niceness 0: a plain terminal, or on Linux with systemd, from your user's systemd, for example `systemd-run --user --collect --property=KillMode=process hb pump --as <you> --land --continuous --detach`. `ps -o ni= -p <pid>` shows a process's niceness. A pump reniced after its last cycle shows its recorded value until its next cycle.
