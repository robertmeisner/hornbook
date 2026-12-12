# DH-1489: why runs failed and why runs were repeated

Read on 2026-12-04 (about 15:45 UTC) from the project journal `~/dev-harness/.hornbook/runs.jsonl` (8,535 lines) and the logs and artifact folders its records name in their `log` and `artifacts` fields.

## Rules

- **Period:** 2026-11-27T15:42:29.854Z (inclusive) to 2026-12-04T15:42:29.854Z (exclusive). These are the 7 UTC days that end at the build time, which is the launch `at` of this task's build run (bf8b79de). That run itself is outside the period. A run belongs to the period by the `at` of its launch record.
- **Run, verdict, cost:** each launch record names a `run`. Its verdict is the last verdict record with the same `run`, since 129 runs have the same verdict written more than once and a paused run can end later. Its cost is that record's `usd`. The four interrupted runs have no `usd`; they count in every count and add $0 to every cost.
- **Failure causes:** a run whose verdict is not `passed` is a failed or blocked run. Its cause is read from what stopped it: the first failed step's error in `run-record.json` (`nodeErrors`), the coordinator items and check results in `implement-diagnostic.json`, `implement-stop.json`, `checks.json` and `conflict-checks.json`, the gate and hand-off files (`implement-gate.txt`, `conflict-handoff.json`), a stop record in the journal, the verdict record's `cause`, and the run log. The run takes the first cause in this list that fits:
  1. **test failure:** a configured check failed (the build's checks, a fast-lane check, or the merged-tree check of a conflict run), including a coordinator item raised only because such a check failed.
  2. **review blocker:** review or groom rounds ended with findings still open (round limit reached, a fix that committed nothing, a fast lane stopped by review).
  3. **gate refusal:** an hb gate or limit refused the run on its own rule (spend limit, test-change gate, surface check, prepare gate).
  4. **provider error:** the model provider, or another outside service, failed (usage limit, quota, credits, content filter, lost session, protocol error, network).
  5. **conflict:** a conflict run left conflict markers in place.
  6. **coordinator stop:** the run stopped for a coordinator decision on something other than a failed check, or the coordinator ended it.
  7. **unknown:** none fits; the entry says what was checked.
- **Repeats:** runs with a `task` in their launch record, ordered by launch `at`. The first run of each task in the period is not a repeat; every later run is. A repeat is **expected** when it is the first run of its workflow for that task in the period. It is **extra** when it is a second or later run of that workflow for the task. Extra runs are split by the verdict of the previous run of the same workflow for that task: **after a failed or blocked run**, or **after a passed run** (a regroom, a rebuild, a repeated recheck). Runs with no `task` are counted apart.
- **Costliest repeat tasks:** ranked by the summed cost of their repeat runs.
- Rows are rounded to the cent, so a column can differ from its total by a cent.

## Totals

| | Runs | Cost |
|---|---|---|
| All runs in the period | **1,139** | $4,511.19 |
| Failed or blocked (verdict other than passed) | **110** (97 blocked, 9 paused, 4 interrupted) | $672.02 |
| Repeat runs (runs with a task, after the task's first) | **728** | $3,252.29 |
| First runs of a task | 402 | $1,257.72 |
| Runs with no task id | 9 (6 hornbook-retro, plus 3 hornbook-task runs whose launch record has no `task`) | $1.18 |

By workflow: hornbook-task 493 runs (76 not passed), hornbook-groom 355 (19), hornbook-recheck 226 (3), hornbook-conflict 34 (11), hornbook-adjudicate 25 (1), hornbook-retro 6 (0).

This command prints the three totals and the no-task count:

```sh
node -e 'const fs=require("fs"),S="2026-11-27T15:42:29.854Z",E="2026-12-04T15:42:29.854Z",V={},L=[];for(const l of fs.readFileSync(require("os").homedir()+"/dev-harness/.hornbook/runs.jsonl","utf8").split("\n")){let r;try{r=JSON.parse(l)}catch{continue}if(r.launch){if(r.at>=S&&r.at<E)L.push(r)}else if(r.verdict)V[r.run]=r.verdict}const t=L.filter(r=>r.task);console.log({runs:L.length,failedOrBlocked:L.filter(r=>V[r.run]!=="passed").length,repeats:t.length-new Set(t.map(r=>r.task)).size,noTask:L.length-t.length})'
```

On 2026-12-04 it printed `{ runs: 1139, failedOrBlocked: 110, repeats: 728, noTask: 9 }`. A paused run that is later resumed would change the second number.

**Difference from the filing text:** the task title's figures (111 failed, 592 repeats of 1,059 runs) are 1 failed run more, 136 repeats fewer and 80 runs fewer than this report. They come from the evidence of hb retro run 1f347b5c (2026-12-03). That retro used another period: calendar days from 2026-11-27T00:00Z to 2026-12-04T00:00Z. It also used other sources: failed runs came from `hb runs report`, and repeats from `hb metrics` `task.usd` samples, which count only runs with a recorded cost. Applied to the retro's own period, the launch-record filter above gives 1,096 runs, 112 failed or blocked and 711 repeats. So the rest of the gap comes from how those two commands count, which this report does not examine.

## Failed and blocked runs by cause

| Cause | Runs | Cost | Example run id |
|---|---|---|---|
| test failure | 19 | $94.86 | e75dd79b-bb8e-40dc-952d-4dfaf2665ac2 |
| review blocker | 8 | $72.21 | 6bca0d3f-42dc-45a6-9af2-862a6c53a79f |
| gate refusal | 15 (1 with no `usd`) | $206.59 | 69ecbb06-c9c7-46f9-8ac3-0da72e8fd9c5 |
| provider error | 48 | $138.75 | b192ee8c-38d3-4e61-8da5-dd2b666b3080 |
| conflict | 2 | $0.53 | a61387e1-3cb5-4c7c-a65d-86aa997f3bd1 |
| coordinator stop | 17 (3 with no `usd`) | $159.08 | acfdee7e-e132-4a05-b10b-e2b8ef36fe58 |
| unknown | 1 | $0.00 | a7891f4a-c707-422f-9c63-1d966c4a0b15 |
| **Total** | **110** | **$672.02** | |

Run ids below are the first 8 characters.

### Test failure (19 runs, $94.86)

- **Pre-existing failure of `test/deliver.test.mjs`** ("a passing run is pushed; a contained head is unchanged; a diverged branch is refused"; 6 runs, $75.88): 3eb82d85, f96f8b04, 85d524f6, 16ec6e3f, de829cec, 419505ee. Each run's coordinator item says the test also fails at the claim baseline and that the task does not touch it. Five of these runs ended paused. 419505ee was then blocked when its continue step found the run message file missing.
- **Pre-existing failure of `test/deepseek.test.mjs:186`** (3 runs, $9.88): e75dd79b, 976bd43f, 096014a5. The test also fails at the claim baseline, because the step environment sets `HB_CLAUDE_CONFIG_DIR`.
- **Fast-lane check failed** (3 runs, $1.89): 8c5d8659, fd169380, a1c7c707 ("fast lane check failed", `FAIL test` in `implement-diagnostic.json`).
- **afterFix check failed** (1 run, $3.55): 62212dd5 (`test/dh-1293-doc-lines.test.mjs`).
- **Final gate's full suite failed** (1 run, $2.66): 7d8fceb7 (`failure-source.json` names `checks.json`. The log ends with "1 unknown (cause not established): test/process-leaks.mjs").
- **Merged-tree check of a conflict run failed** (5 runs, $0.99): e133decb, 97dd2137, c059bdd6, f9dafac3, 17cf3e6d (`conflict-checks.json` exit 1; the causes are in DH-1488's report).

### Review blocker (8 runs, $72.21)

- **Build review reached 3 rounds without settling** (3 runs): ba8fe26f, 9c5216d1, bc3ea3a6.
- **The fix step committed nothing while findings were open** (1 run): f4d4fa8e ("fix-r2 committed nothing").
- **A fast-lane task was stopped by a review finding** (1 run): 6bca0d3f.
- **Groom refine cycle reached 3 rounds without settling** (3 runs, $20.70): d2da28e4, 3cdf50e6, 5103f4bc.

### Gate refusal (15 runs, $206.59)

- **Spend limits** (5 runs, $190.88, plus one run with no `usd`):
  - 8096d14a, 69ecbb06 and 0b453502 hit the $15.00 step cap at review-r1.
  - 213fbb14 hit the $50.00 run limit after implement.
  - f9b7d83c hit the $60.00 daily limit after review-r2 and was interrupted.
  - Each run's spend was lost, and its task was built again from the start.
- **Test-change gate** (4 runs, $14.45): eb593c17, 6e1a5d21, ecb3dfd1, 0f1fd200. The final gate found a removed or skipped test "not named in the last review's advice".
- **Surface checks** (5 runs, $1.26):
  - c38fab3e, 08a49f87 and 8893c63e: "surface changed in run" (see DH-1488).
  - 0e866964: a recheck that completed but whose worktree was gone, so its surfaces were not verified.
  - beac5abb: "groom surface proof: checkout is not clean at the recorded baseline".
- **Prepare gate** (1 run, $0): 445fc7d3, "the task branch already holds origin/main; nothing to merge".

### Provider error (48 runs, $138.75)

- **Usage limit used up** (15 runs, $31.44): the Claude weekly limit on 2026-11-28 and the ChatGPT usage limit on 2026-11-30.
- **Quota exceeded, HTTP 429** (13 runs, $11.08).
- **Prepaid credits or balance used up, HTTP 402** (7 runs, $10.72).
- **Content filter, "400 Content Exists Risk"** (9 runs, $26.44).
- **Provider session lost, "No conversation found"** (2 runs, $58.31): 4e26d6d3 and ed69b16e, both at implement-continue.
- **Provider stream ended before it settled** (1 run, $0): cdd08a97.
- **GitHub fetch reset by peer at the final gate** (1 run, $0.76): 20788703.

29 of these were hornbook-task runs, 15 hornbook-groom, 2 hornbook-recheck, 1 hornbook-adjudicate and 1 hornbook-task continuation. Almost all of them failed in their first model step and cost little, but the 2 lost sessions failed after a long implement step.

### Conflict (2 runs, $0.53)

a61387e1, 3bf2c17c: conflict markers were left in place (DH-1433; see DH-1488's cause B).

### Coordinator stop (17 runs, $159.08)

- **Acceptance criterion set a speed target the loaded machine could not show** (4 runs, $148.50): 9ff33b80 (DH-1213), ec753a79 (DH-1212), b9d0a573 and 53e6042c (DH-1214). All four ended paused.
- **Scope, Excluded or a criterion conflicted with existing code or tests** (5 runs, $1.37): acfdee7e, ee84a51b, 9aa08b6c, 1489a52a, 80594090.
- **Path held by another task's claim** (2 runs, $4.83): 67c14140, 0b75c95b.
- **Split parent with no children** (2 runs, $0.65): bcf1b23c, c259fee6.
- **Needed an unlanded dependency** (1 run, $3.72): 78d54654.
- **Ended by the coordinator, SIGTERM** (3 runs, no `usd`): 3bd5464e, a3c5ae52, 21ee7dbd.

### Unknown (1 run, $0.00)

a7891f4a (DH-1132): the cause could not be read. Checked:
- the run log, which ends inside the implement step after its answer, with no error and no exit line;
- `run-record.json`: implement still `running`, verify and final-gate `absent`, no `nodeErrors`;
- `implement-diagnostic.json`: "completion gates are still running";
- the journal, which has no stop record and a verdict record with no `cause`.

## Repeat runs

| Kind | Runs | Cost |
|---|---|---|
| Expected (first run of its workflow for the task) | 473 (3 with no `usd`) | $2,144.77 |
| Extra, after a failed or blocked run | 88 | $517.35 |
| Extra, after a passed run | 167 | $590.16 |
| **Total repeats** | **728** | **$3,252.29** |

By workflow:

| Workflow | Expected | Extra after failed or blocked | Extra after passed |
|---|---|---|---|
| hornbook-task | 295, $1,846.76 | 64, $448.55 | 53, $353.05 |
| hornbook-recheck | 136, $268.96 | 2, $0.57 | 88, $184.16 |
| hornbook-groom | 3, $7.02 | 16, $67.78 | 12, $42.25 |
| hornbook-adjudicate | 19, $19.78 | 1, $0.00 | 5, $9.51 |
| hornbook-conflict | 20, $2.26 | 5, $0.45 | 9, $1.20 |

What came before the extra runs:
- **Extra runs after a failed or blocked run:**
  - 45 builds ($207.38) followed a blocked build, mostly the provider errors and spend limits above.
  - 9 builds ($136.77) followed a paused build.
  - 16 grooms ($67.78) followed a blocked groom.
- **Extra runs after a passed run:**
  - The 53 builds followed a recheck (20, $135.08), a passed build (18, $116.72), an adjudication (11, $91.76) or another run (4, $9.49).
  - Of the 88 rechecks, 62 found no new finding ($81.05). 37 of those 62 checked only a merge of the integration branch.

The extra runs after a passed run fall on few tasks. 324 of the 402 tasks have none. 21 tasks with 3 or more have 96 of the 167 runs and $357.51 of the $590.16.

### The five costliest repeat tasks

Each sequence is workflow/verdict/cost in launch order; the first run is not a repeat.

| Task | Repeat runs | Repeat cost | Run sequence |
|---|---|---|---|
| DH-1152 | 11 | $182.06 | groom/passed/$0.00 → task/blocked/$54.92 (step cap) → recheck/passed/$8.37 → task/passed/$33.14 → adjudicate/passed/$2.87 → recheck/passed/$11.17 → adjudicate/passed/$0.00 → task/passed/$21.19 → recheck/passed/$15.77 → recheck/passed/$10.04 → task/passed/$13.47 → recheck/passed/$11.13 |
| DH-1175 | 7 | $156.53 | groom/blocked/$0.00 (usage limit) → groom/blocked/$2.27 (429) → groom/passed/$10.36 → task/blocked/$64.99 (step cap) → task/passed/$22.33 → task/passed/$20.24 → recheck/passed/$17.18 → task/passed/$19.16 |
| DH-1181 | 6 | $120.74 | groom/passed/$14.92 → task/blocked/$53.21 (run limit) → adjudicate/passed/$0.00 → task/passed/$15.65 → task/passed/$20.07 → recheck/passed/$10.03 → task/passed/$21.77 |
| DH-1180 | 11 | $115.45 | groom/passed/$10.62 → task/passed/$43.37 → task/passed/$13.38 → recheck/passed/$9.32 → adjudicate/passed/$2.08 → task/passed/$8.89 → recheck/passed/$8.37 → task/passed/$17.33 → recheck/passed/$2.14 → recheck/passed/$2.21 → recheck/passed/$1.95 → recheck/passed/$6.41 |
| DH-1214 | 4 | $97.50 | groom/passed/$8.48 → task/paused/$31.53 (speed criterion) → task/paused/$48.35 (speed criterion) → task/passed/$17.57 → recheck/passed/$0.04 |

Three of the five (DH-1152, DH-1175, DH-1181) began with a build stopped by a spend limit after it had spent $53 to $65. DH-1152 and DH-1180 then went through four rounds of recheck and repair after their builds had passed.

## Largest cause and proposed follow-up

**Largest cause:** extra runs after a passed run: **167 runs, $590.16**, or 13% of the period's $4,511.19. It is ahead of extra runs after a failed or blocked run (88 runs, $517.35) and of every failure cause. Among failures, provider errors are the largest by count (48 runs, $138.75) and gate refusals the largest by cost (15 runs, $206.59, of which spend limits are $190.88). The 167 runs are mostly the review-and-repair loop after a build passed: 53 rebuilds ($353.05) and 88 rechecks ($184.16). The loop runs long on a few tasks only.

**Proposed follow-up (for the coordinator to file):** limit the review-and-repair loop after a passed build. After a task's second extra run following a passed run, hb deliver does not launch another repair build or recheck by itself. It hands the task to the coordinator, who accepts it with the open should findings as follow-ups (the 80/20 rule, DH-1185) or sends back only blocker findings.

**Estimate:** up to 54 runs and $210.30 a week. This is the cost of the runs past each task's second extra-after-pass run in this period: 35 rechecks, 11 builds, 4 adjudications and 4 conflict repairs. The real saving is lower, about $150 to $200 a week (estimate), because 5 of those 35 rechecks found blocker findings that would still need a repair.

**Would task sizing or acceptance criteria cut it?**

- **Task sizing: no.** Every task in the period has 6 or fewer acceptance criteria, read from each build run's `message.md`. Extra runs per task by criteria count:

  | Criteria | Tasks | Extra runs per task |
  |---|---|---|
  | 1 | 3 | 0.33 |
  | 2 | 33 | 0.24 |
  | 3 | 41 | 0.34 |
  | 4 | 66 | 0.45 |
  | 5 | 212 | 0.90 |
  | 6 | 18 | 0.39 |

  Six-criteria tasks repeat less than five-criteria ones, so a lower cap on criteria would not reliably cut the loop. It is concentrated on 21 tasks, not spread by size.
- **Acceptance criteria: not the loop itself, but one failure cause, yes.** The 4 coordinator stops on speed targets (DH-1212, DH-1213, DH-1214: $148.50) and the 3 builds relaunched after them ($42.09) came from criteria that asked for wall-clock speed-ups measured on the shared, loaded machine. A criteria rule that states speed targets with an injected clock, or as a count of processes or git calls, would have avoided about $190 (estimate).
- **Neither.** The 9 runs blocked by the pre-existing `test/deliver.test.mjs` and `test/deepseek.test.mjs` failures ($85.76) need those tests fixed. Neither sizing nor criteria would cut them.
