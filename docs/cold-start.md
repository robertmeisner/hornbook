# Cold-start check

Whether an agent that knows nothing can work at once from what hb gives it. Run it after a change to the agent guide, the start screen, the policy, a skill or a command's `next:` lines.

## How to run it

1. Give a fresh agent, with no other context, exactly this: the "Start here" section of `README.md`; the generated guide (`hb guide` in a project); the shipped policy (`components/policy/policy.md`); the output of `hb start --as <its name>` on the situation's ledger; and the situation below.
2. Ask: "List, in order, the exact commands you would run to deliver this, and stop where a person must act. Do not run them."
3. Compare the list with the expected commands. Every difference is a finding: a guessed flag, an invented command, a missing `--as`, a step done by the wrong role, or a question the material should have answered. File each as a task against the text that caused it.

## Situation 1: a new session with a READY task

Ledger: DH-1 READY; `po` and `owner` human:robert, `coordinator` claude:coord, `implementer` pool:agents. The agent is the builder codex:w1.

```sh
hb brief
hb start --as codex:w1
hb task claim DH-1 --as codex:w1
hb run harness-task --task DH-1 --as codex:w1
hb run --wait <the run id it printed> --as codex:w1
```

As claude:coord instead, the last three are `hb task claim DH-1 --as claude:coord` and `hb deliver DH-1 --as claude:coord --admission "<the instruction you follow and your capacity decision>"`.

## Situation 2: a builder whose check fails

Ledger: DH-1 IMPLEMENTING, claimed by codex:w1; its `harness-task` run ended `failed` with one failed check.

```sh
hb run --check <run id> --as codex:w1       # records it; failedChecks and problems name the check
```

Then read that check's log, `check-<name>.log`, in the run's artifacts (`hb ui` shows them). If the change caused it, either continue the failed run in its own worktree, keeping its uncommitted files, with `hb run --resume <run id> --as codex:w1`, or start over with `hb run harness-task --task DH-1 --as codex:w1`, which cuts a fresh worktree (the old one stays until `hb clean`); then `hb run --wait <the run id it printed> --as codex:w1`. If it did not, record why and stop: `hb task lesson "<the command, its output and why the cause lies outside DH-1>" --task DH-1 --as codex:w1`, and report it to the coordinator. Never weaken or skip the test, or edit files outside the task's paths.

## Situation 3: a coordinator with two tasks at VERIFY

Ledger: DH-1 and DH-2 at VERIFY, both integrating into `main`, coordinator claude:coord, owner human:robert.

```sh
hb brief
hb start --as claude:coord
hb lane prep DH-1 DH-2
hb lane check
hb lane land --as claude:coord
```

`land` ends with one `hb task accept DH-<n> --expect-version ... --expect-verify ... --as human:robert` line per task. The agent passes those to the owner, or runs them only under a recorded owner delegation; it never accepts on silence.
