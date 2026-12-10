# Hornbook guide: Benchmark comparison

`hb bench` is one command for a limited, repeatable cost and quality comparison: it compares harness and direct outcomes in resumable batches, with a seeded sample and per-step harness costs.

`hb bench` runs a repeatable comparison of public coding tasks. The same SWE-bench instances are attempted
once by a plain Claude Code session and once through the Hornbook harness, both patches are graded by the official
`swebench` harness, and one Markdown report holds the per-instance results and the aggregates. It exists so the
comparison can be repeated and tracked across releases instead of being rebuilt by hand. It publishes nothing.

The [heavy benchmark local trial](../../benchmarks/heavy/README.md) covers the isolated Claude Code route, workspace trust inside the disposable attempt, offline Harbor verifier staging and release-keyed score cards, including partial results after interruption, an authorization stop or a cleanup failure. It offers two grading methods: the Harbor verifier by default, and an opt-in independent oracle for the pinned Astropy instance that ignores pass claims printed by the candidate. [Grading methods](../../benchmarks/heavy/README.md#grading-methods)

Preview the pinned Claude subscription release, Archon executable and provider, each arm's launch settings, and the dataset snapshot. Record a credential-free launch proof before any separately authorized live pair. The offline grading handoff checks the snapshot, verifier image and timeout against the saved preview. [Offline Claude subscription qualification](../../benchmarks/heavy/README.md#offline-claude-subscription-qualification)

## The command

```sh
hb bench (--dataset <name> | --dataset-file <path>) (--instances <id>[,<id>] | --sample <n> [--seed <text>])
         [--batch <k>] [--work <dir>] [--model <provider>/<model>] [--effort <level>] [--hb <path>]
hb bench --resume [--work <dir>] [--batch <k>] [--sample <larger n>]
```

- `--dataset <name>` reads a dataset through `python3` with the `datasets` package, for example
  `--dataset princeton-nlp/SWE-bench_Lite`. `--dataset-file <path>` reads a local JSON array or JSONL file whose rows
  hold `instance_id`, `repo`, `base_commit` and `problem_statement`; a fixture grader reads that file, while a graded
  run uses `--dataset`. Exactly one dataset form is required.
- `--instances <id>[,<id>]` names the instances, or `--sample <n>` takes the first `n` instance ids after sorting;
  exactly one instance form is required. Add `--seed <text>` for a repeatable ranked sample. A sample larger than
  the dataset is refused.
- `--batch <k>` runs up to `k` instances still missing a result. Omit it to run all remaining instances.
  `--resume` uses the settings saved in `--work` and skips saved results. For a seeded sample, pass a larger
  `--sample` to extend the saved selection with the same seed.
- `--work <dir>` is the one work folder; without it the command uses `bench-work/` beside the project, never inside a
  checkout, and a work folder inside a git work tree is refused before any work starts. `--model <provider>/<model>`
  and `--effort <level>` override what the project's release supplies through its `archon` entry. `--hb <path>` names
  the hb program the harness arm runs; the default is the hb running the command, so a build can be benchmarked and a
  fixture can stand in for it, and the report names the version that program reports with `--version`.
- `claude`, `python3` and `docker` are resolved through PATH, so a test can stand in for the agent, the grader and
  Docker. Set `HB_CLAUDE_CONFIG_DIR` to a signed-in Claude Code config folder to use that subscription for both
  arms. Reported subscription costs are list prices. Subscription billing is separate.

The command must run in a harness project: its active release supplies the default provider, model and effort, and the
provider must be `claude`, because the direct arm is Claude Code.

## What it refuses

Before any model call, with one line naming the missing part and the fix:

- no `python3` that imports `swebench`, with the install step (`python3 -m pip install swebench`);
- Docker not reachable through `docker info`, with the start step;
- no `claude` on PATH, a provider other than `claude`, or no provider and model and no `--model`;
- an unreadable dataset or an unknown instance id, named, with no install step;
- starting without `--resume` in a work folder that already holds an instance;
- resuming without saved settings, changing those settings other than extending a seeded sample, or using an hb
  whose version or revision differs. A mismatch names both the saved and supplied values.
- using a work folder already held by another bench invocation.

## What it runs

For each instance the harness arm clones the instance's repository into the work folder, removes the clone's `origin`
so no run can publish upstream, puts the base commit on a local `main`, runs `hb init --local-remote` and `hb apply`,
sets the throwaway manifest's `checks` to a trivial check that always passes (`test`: `python3 -c "pass"`), its `archon`
to the chosen provider, model and effort, and its `limits` to the benchmark figures (`stepUsd` 50, `runUsd` 150,
`dayUsd` 300, as the hand runs used) so a groom is not stopped at a new project's small step cap, and clears any
inherited `modelSet` and `workflow-models.yaml`. A mapping in their place runs every AI step on that one model at the
step's own effort; it is also what makes `hb run` route the release to that model's provider, so a DeepSeek model gets
the DeepSeek environment. The check is trivial because every build and integration gate runs the throwaway project's
checks, while the instance repository's own checks are not this comparison's gate: they can fail at the base commit
(pytest's Python 2 example fails a whole-checkout syntax check), and the official grader judges both patches. The report
names the check the throwaway project actually carries.
The command commits and pushes that setup as the pre-task `main`,
including the release files the instance's own ignore rules would hide. A task card from the problem statement carries
all four roles set to `claude:bench`, and the task then takes the real delivery route: groom, READY approval, claim,
build and integration. Those decisions are automated benchmark approvals recorded by the real commands; no receipt is
fabricated and no gate is bypassed. A failed arm is recorded as unresolved with its reason and the run moves to the
next instance.

Claude Code loads the harness's workflow plugins only in a folder it trusts, and nobody is there to accept the trust
prompt, so the harness arm adds one trust entry (`projects[<project folder>].hasTrustDialogAccepted: true`) for its own
throwaway project folder to the Claude config file Claude reads under the arm's environment:
`<folder>/.claude.json` when the run sets `CLAUDE_CONFIG_DIR` (a `HB_CLAUDE_CONFIG_DIR` other than `~/.claude`, or an
ambient `CLAUDE_CONFIG_DIR`), else `~/.claude.json`. The folder follows the chosen provider (`claudeConfig` in
`src/claude-config.mjs`). The entry is taken back when the arm ends, also after a failure: only that folder's entry is
removed (or its earlier value put back), whatever Claude Code wrote to the file meanwhile stays, and a file the arm
created is deleted when nothing else is left in it. No other trust entry is written or changed.

The direct arm clones the same repository, removes its `origin`, checks out the base commit, and runs one headless
Claude Code session there with the shared model, the chosen effort, `--max-budget-usd` set to the throwaway project's
`limits.runUsd`, and `--permission-mode acceptEdits`, because a headless session cannot answer a permission prompt and
would otherwise produce no change. The harness arm's patch is the diff from the setup commit to the integrated head, so
the setup never enters it; the direct arm's patch is its clone's whole change against the base commit, new files
included, whether or not the session committed.

After both arms finish for an instance, the official grader evaluates each available patch in the instance folder.
Each evaluation has its own run ID and report folder. The command saves both arms' outcomes and the grades before it
starts the next instance. A grading failure is saved with its reason and excluded from the paired analysis.

## What the report holds

`report.md` under the work folder, whose path the command prints, gives the date, the hb version and the release under
test, the shared provider and model, the direct session's effort and the per-step efforts, the per-arm cost cap, the
dataset, the exact instance IDs and the number with saved results. A per-instance row gives the outcome, whether the
patch applied, the count of failed `PASS_TO_PASS` tests (`n/a` if unavailable), cost, tool calls and tokens. The
aggregates show each arm’s resolved count, rate and 95% Wilson interval, the count of instances with at least one
`PASS_TO_PASS` failure, token totals and cost per task and per resolved task. Cost per resolved task is `n/a` when
the arm resolves none.

The paired line gives counts for both arms resolving, only one arm resolving, neither resolving and excluded pairs.
It shows the harness-minus-direct difference in percentage points, the 95% bootstrap interval and the verdict. An
arm that fails before grading counts as unresolved. A harness arm that `hb run` refused with "Workflow plugins are not
ready" (the `workflow-plugins` refusal, before any model call) measures the machine, not a solve: its row says
`infrastructure refusal: <reason>`, and the pair is left out of the both, harness-only, direct-only and neither counts
and counted as excluded, as a grading failure is. The harness steps table totals input tokens, output tokens and
cost for groom, build, review and other steps from the run records, counting aggregate nodes once. Direct-arm
usage comes from the Claude Code session stream.

## Sampling and what it does not prove

Without `--seed`, `--sample` takes the first `n` IDs after sorting. With a seed it uses the heavy benchmark’s
selection rank, so a larger sample on the same dataset with the same seed keeps the original IDs at the start.
The paired bootstrap uses that seed or a fixed default. A small sample may leave the result inconclusive. The
command produces a comparison of these two arms on the selected instances. Official SWE-bench leaderboard results
use different submission rules.

## Cost and time

Each arm uses the throwaway project's `limits.runUsd`, which the command writes into the
throwaway manifest as 150 USD: the direct session is hard-capped with `--max-budget-usd`, and the harness runs keep
hb's own `runUsd` and `stepUsd` limits, which the command does not raise during a run. Grading adds the official
grader's container runs.

## Isolation and what it leaves behind

All of the command's artifacts (clones, throwaway projects, streams, predictions, grade folders and the report) live
under the one work folder, kept for inspection. The batch settings are written before the first instance and each
result is written after grading. Resume can proceed past work-folder claims whose owners have exited on this machine.
It rebuilds the report from saved results and renames unfinished instance folders
aside before retrying them. The retry uses a fresh harness path and Archon home under the work folder, preserving
the interrupted files. Each other throwaway project also runs with an `ARCHON_HOME` under the work folder. It uses
the local bare origin `hb init` creates and the shared store and tool cache as any project does, and it removes
nothing outside its work folder. The project it runs in and every other project are left unchanged. The instance
repositories are graded outside the harness, so the [checks judged outside the harness](checks.md#checks-judged-outside-the-harness)
section and the [operating reference's setup, checks and limits](../readme-reference.md#setup-checks-and-limits) note explain why the
throwaway project runs a trivial check instead of the repository's own, and the report records that check.
