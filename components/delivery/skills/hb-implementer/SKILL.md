---
name: hb-implementer
description: "Required: load this skill whenever you act as implementer in a project that uses the Hornbook harness (hb), and read it again after every hb update. How an implementer takes one task and builds it: claim, build through the workflow or the foreground driver, write tests, and when to stop and hand the task to the coordinator."
---

# Acting as implementer

The implementer claims a READY task and builds it on its own branch. A task names who may claim it in its `implementer` field (`pool:agents` lets any agent). Name yourself with your own `--as`, such as `codex:worker-1`: the host part is your program, the name part is given by the person or the project, and a pool builder's name by whoever starts it.

## Commands, one per line

- See what you may take: `hb task next --parallel 1 --as <you>`
- Claim it: `hb task claim <id> --as <you>`
- Build it the way `hb task next-step <id> --as <you>` names: `hb run hornbook-task --task <id> --as <you>`, then `hb run --wait <the run id it printed> --as <you>`; or, when you are the task's own coordinator or PO, `hb deliver <id> --as <you>`. Admission defaults to auto below `parallel.max`; under `declared` add `--admission "<the instruction you follow and your capacity decision>"` (the authorized owner opts out with `hb task set admission declared`).
- After an operator stop (`outcome_unknown`), inspect the step's effects. Explicitly resume the same run if eligible, or preserve its checkout before explicitly abandoning it. Inspect any adopter using the checkout first. Check the original run again. Automatic retirement and bulk cleanup keep its checkout and branch until resolution is verified.
- After an ordinary failed run: continue it in its worktree with `hb run --resume <run-id> --as <you>`, or start over with `hb run hornbook-task --task <id> --as <you>` (add `--profile <id>` only on a fresh run, when the release compiles profiles and the coordinator asked for one; a continuation keeps the account it was admitted on)
- Before touching a file the task does not list: `hb task path-ownership <id> <path...> --json`
- Keep the claim alive during long work: `hb task heartbeat <id> --as <you>`
- Give the task back: `hb task release <id> --reason "<why>" --as <you>`
- Record friction: `hb task lesson "<what got in your way>" --task <id> --as <you>`

Write and change tests by the `hb-testing` skill.

## When to stop and hand it to the coordinator

- A check fails for a cause outside your task: record the command, its output and why, with `hb task lesson`, and stop.
- A refusal the task itself cannot fix, a question of scope, or open review findings: the coordinator decides.
- An integration conflict that would change another task's behaviour.

## What you never do

- Review or recheck your own change, or record a review under a reviewer's name: a review by whoever built the change does not count.
- Merge your branch into the integration branch as implementer: integrating is the coordinator's step; when you are also the coordinator, integrate as coordinator, by the `hb-coordinator` skill.
- Weaken, skip or delete a test to make a change pass.

## Where the detail lives

The `hb-delivery` skill, stages 5 to 7 and "Preferred foreground delivery"; recovery from a stopped run is in the `hb-guide` skill's "When something refuses or blocks".
