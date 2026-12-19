# Everyday Hornbook commands: local setup audit, December 2026

Setup worked offline with the pinned dependencies already available. The scratch task stayed at **REFINING** when asked to go READY without grooming. All ten workflows returned the expected preflight decisions; only selftest cleared preflight. One guide discrepancy affects readers counting lines: **start** printed 94 lines, not 40 or fewer, when its role card is included.

These are observations from `hb 0.12.675 revision 8155e52cd7fa21135add8ae45013d4473acd1476` (`hb --version`, exit 0), source release `hornbook-0.12.675`, scratch release `project-0.1.0`. Linux x64, Node 24.24.0, Git 2.56.0. The outer build used pi-openai; the new project used `hb:default` with Codex `gpt-6.1-terra`, no signed-in coding tools, API keys or owner, and no profile override. No model calls or workflow launches in the fixture. A pass for a refusal covers **only** that refusal. Successful approval, authenticated operation, real runs, populated queues and removal were not tested.

## Repeat from a fresh project

Use a new private `hb-` temporary directory outside the checkout. Call the checkout `B` and the temporary root `D`. In a clean environment retain the original `HB_READONLY`, use only the Node bin directory and system commands on PATH, set `HOME`, `HB_HOME`, `ARCHON_HOME` and `TMPDIR` to separate new directories `home`, `store`, `archon` and `tmp` under `D`. Use a fictional Git author and committer, no system Git config, `GIT_ALLOW_PROTOCOL=file`, automatic maintenance and GC off and npm offline. Use `hb` below for `node "$B/bin/hb.mjs"`.

This checks activation, **not downloads**. Before applying, stage local copies under `$HB_HOME/.hornbook`: `tools/archon/0.19.0`, `tools/rtk/1.4.0` and the complete `cache/git/<commit>` snapshots for Ponytail 5.4.0 and EGM 0.2.0 at the builder lock's commits. Copy the matching v0.19.0 Claude, Codex and Pi provider receipts and binaries into `$ARCHON_HOME/hornbook-engines/0.19.0/plugins` preserving layout. Check that `toolInstalled` finds both tools and `providerPlan` in `src/tools.mjs` has no additions; stop if anything would need downloading. The Pi CLI component is disabled.

```sh
mkdir -p "$D/project/docs"
cd "$D/project"
git init -q -b main
echo 'G1: Make setup clear.' >docs/goals.md
echo '{"name":"audit","private":true,"scripts":{"test":"node -e \"process.exit(0)\""}}' >package.json
git add . && git commit -m initial
npm run test
hb init --local-remote --as codex:audit
git remote -v
# Continue only with both URLs under the disposable store.
cp "$B/hornbook.lock.json" .
hb apply --as codex:audit
git add -A --pathspec-from-file=.git/hb-setup-paths --pathspec-file-nul
git add -f .hornbook/releases/project-0.1.0
git commit -qm setup && git push origin main
```

The sample test and local push both exited 0. The origin was bare (`git --git-dir="$(git remote get-url origin)" rev-parse --is-bare-repository` printed `true`). Continue in order through the table. The two setup rows refer to the commands above, not a second invocation.

## Setup, task and status checks

| Guide | Command or edit | Expected | Observed and verdict (exit) |
|---|---|---|---|
| [Getting started](../guide/getting-started.md) | `hb init --local-remote --as codex:audit` | Create manifest, infer check and supply origin | Pass (0): `manifest: created`, `npm run test`, fetch and push under the scratch store's `remotes`. |
| [Getting started](../guide/getting-started.md) | `hb apply --as codex:audit` | Activate release, initialize ledger and name files to save | Pass (0): `Activated project-0.1.0.`, backlog commit, integration main, 406 paths plus forced release folder. |
| [Tasks](../guide/tasks.md) | `hb task new "Explain setup" --description "Help new readers get started. Cover local setup only." --as codex:audit` | Create a task file with defaults | Pass (0): `created PROJ-1`, PO and coordinator `codex:audit`, implementer pool. |
| [Tasks](../guide/tasks.md) | `sed -i '/SECTION:HB_SCOPE:BEGIN/a Local setup instructions only.' backlog/tasks/proj-1*.md` then `hb task save PROJ-1 --as codex:audit` | Persist Scope between markers | Pass (0 for save): `saved PROJ-1`; show below returned the inserted sentence. |
| [Roles](../guide/roles.md) | `hb task goal-fit PROJ-1 yes "G1: clarify local setup" --as codex:audit` | Record the coordinator's answer and reason | Pass (0): `goal fit noted on PROJ-1`; show returned `Goal fit (coordinator): yes, G1: clarify local setup`. |
| [Tasks](../guide/tasks.md) | `hb task ready PROJ-1 --channel "Ungroomed gate probe" --as codex:audit` | Refuse missing grill and incomplete fields without approval | Pass (1): `PROJ-1 is not READY`, `no grill receipt` and seven missing sections/fields. `git rev-parse hb/backlog` unchanged before and after. |
| [Tasks](../guide/tasks.md) | `hb task show PROJ-1` | Read back state and edits | Pass (0): `status: REFINING`, Scope and goal fit as above. |
| [Runs](../guide/runs.md) | `hb brief --as codex:audit` | Summarize state and next action | Pass (0): activation committed and pushed, no drift, groom PROJ-1 next. |
| [Runs](../guide/runs.md), [Updating](../guide/updating.md) | `hb start --as codex:audit` | Show goal, release, roles and next command on a screen of at most 40 lines | Pass for content (0): G1, project-0.1.0, coordinator and PO, groom PROJ-1. **Fail for total output length** if read as a command limit; see below. |
| [Getting started](../guide/getting-started.md) | `hb doctor` | Inspect components, ledger, drift and missing setup | Pass (0): Archon installed, Codex auth false, one REFINING task, `drift none`, next steps for Codex CLI and RTK hook. No installation attempted. |
| [Monitor](../guide/monitor.md) | `hb events read --consumer codex:audit` | Print only available events | Pass (0): empty; repeating with `--json` (0) confirmed `events: []`, `more: 0`, bookmark sequence 0. |
| [Parallel work](../guide/parallel.md) | `hb lane status` | Report current lane and next action | Pass (0): `no lane; start one with: hb lane prep <task>...`. |
| [Runs](../guide/runs.md) | `hb clean` | List candidates only; keep active release | Pass (0): zero worktrees, local or origin branches to remove; kept active build and release. |

### Where the start screen ends

After the setup and task steps above, repeat the start command with streams separated:

```sh
hb start --as codex:audit >"$D/out" 2>"$D/err"
echo "$?"
wc -l "$D/out" "$D/err"
grep -n '^role card:' "$D/out"
```

```text
0
94 SCRATCH/out
 0 SCRATCH/err
23:role card: the rules of your roles in this release (read them; the skills named hold the detail)
```

[Runs](../guide/runs.md) says “one read-only screen of at most forty lines”. The summary alone is 22 lines, within that limit. [Updating](../guide/updating.md) also promises the role card; its presence is expected. The discrepancy is in treating the screen as the entire stdout stream, not missing guidance or an unexpected release-change notice. A reader stopping at line 40 would miss part of the card.

## Workflow preflights

The ten directories under `components/workflows` matched the installed workflow names under `.archon/workflows/hornbook` (excluding `.shared`). For **each** row the reference is [Runs: `--preflight`](../guide/runs.md): report requirements without launching, exit 1 for unmet requirements and 0 otherwise. The command is `hb run NAME --preflight --as codex:audit` followed by the arguments shown. “Login” below means the actual diagnostic `unmet: Codex login is missing; run codex login`. The eight AI workflows were expected to report that gap. The other two were expected to say they needed no AI sign-in.

| NAME | Arguments | Expected check | Observed and verdict (exit) |
|---|---|---|---|
| `hornbook-adjudicate` | `--task PROJ-1 --subject task` | Flag missing sign-in | Pass (1): login; no finding disposition tested. |
| `hornbook-conflict` | `--task PROJ-1` | Flag sign-in and missing claim | Pass (1): login and `PROJ-1 has no active claim`. |
| `hornbook-groom` | `--task PROJ-1` | Flag sign-in with PO set | Pass (1): login; no PO refusal. |
| `hornbook-integrate` | `--task PROJ-1` | No AI; reject premature integration | Pass (1): no AI step, `integrate refused [wrong-stage]: PROJ-1 is at REFINING, not VERIFY`. |
| `hornbook-judge` | `--task PROJ-1` | Flag missing sign-in | Pass (1): login; no evidence that the task qualifies for judgment. |
| `hornbook-maintain` | None | Flag sign-in without requiring a task | Pass (1): login; no task requested, no estimate available. |
| `hornbook-recheck` | `--task PROJ-1 --subject task` | Check task target and flag sign-in | Pass (1): login; no target error. |
| `hornbook-retro` | None | Flag sign-in without requiring a task | Pass (1): login; no task requested. |
| `hornbook-selftest` | None | No AI; clear local checks | Pass (0): `steps: none`, own worktree, disk reported, `launch checks: Archon run-state checks unknown without an Archon process`. |
| `hornbook-task` | `--task PROJ-1` | Flag sign-in and require claimant | Pass (1): login and `PROJ-1 must be claimed by codex:audit before a run (claim: none)`. |

After the sequence, `git status --short` was empty and `test ! -e .hornbook/runs.jsonl` succeeded. Preflight is not proof of a successful launch, including for selftest.
