# DH-1488: why hornbook-conflict repairs end blocked

Read on 2026-12-04 (06:03 UTC) from the project journal `.hornbook/runs.jsonl` (8,432 lines) and each blocked run's log and artifacts folder, as the journal's `log` and `artifacts` fields name them.

**Journal totals:** 33 finished hornbook-conflict runs (2026-12-02 12:44 UTC to 2026-12-04 04:54 UTC): 22 passed, **11 blocked**. Every launch record has a verdict. The task text says 12 blocked, but the journal holds 11. The blocked runs spent $1.83 in total.

The set of blocked runs is the output of this command, run from the main checkout:

```sh
node -e 'const fs=require("fs");for(const l of fs.readFileSync(".hornbook/runs.jsonl","utf8").split("\n")){let r;try{r=JSON.parse(l)}catch{continue}if(r.workflow==="hornbook-conflict"&&r.verdict==="blocked")console.log(r.run)}'
```

Each run has a verdict record and a launch record with the same `run`. `task` and `log` come from the launch record. `release` comes from the verdict record, and it matches the run's `provenance.json`, so it names the release the run executed on. The launch record's `deliveryLaunch.release` often names a later release, so this report does not use it.

## Blocked runs

| Run id | Task | Release | Reason, quoted | Cause |
|---|---|---|---|---|
| c38fab3e-c34b-4a84-b53e-dadaf3245f7a | DH-1375 | hornbook-0.12.322 | "surface changed in run: .archon/workflows/hornbook/.shared/identity.json" (17 such problems, all generated files) | A |
| 08a49f87-3e59-4cd5-b520-9956fa636e6c | DH-1375 | hornbook-0.12.323 | "surface changed in run: .archon/workflows/hornbook/.shared/identity.json" (16 such problems) | A |
| 8893c63e-f113-4218-86a1-aac4e876d96c | DH-1381 | hornbook-0.12.322 | "surface changed in run: .archon/workflows/hornbook/.shared/identity.json" (18 such problems) | A |
| e133decb-26b8-468f-9065-cb02db5d4d1a | DH-1380 | hornbook-0.12.322 | "docs/guide/runs.md: a line of the hb ui item is 2563 characters, over 2500" | D |
| c059bdd6-5001-462f-ba1b-731ecd89d364 | DH-1393 | hornbook-0.12.326 | "AssertionError [ERR_ASSERTION]: the page holds no script" | C |
| f9dafac3-5a50-48a1-a79e-9a538e44ea05 | DH-1393 | hornbook-0.12.326 | "AssertionError [ERR_ASSERTION]: the page holds no script" | C |
| a61387e1-3cb5-4c7c-a65d-86aa997f3bd1 | DH-1433 | hornbook-0.12.328 | "conflict markers remain in docs/guide/runs.md" | B |
| 3bf2c17c-55df-47a4-a01b-4b2f00ad4377 | DH-1433 | hornbook-0.12.332 | "conflict markers remain in README.md, docs/guide.md, docs/guide/runs.md, test/dh-1293-doc-lines.test.mjs" | B |
| 97dd2137-7869-4bf0-a046-b3614486b1cc | DH-1430 | hornbook-0.12.332 | "SyntaxError [Error]: Unexpected end of JSON input" (test/check-setup.test.mjs) | E |
| 445fc7d3-382c-4579-a2cf-f25c2e872e9e | DH-1430 | hornbook-0.12.338 | "GATE FAILED: the task branch already holds origin/main; nothing to merge" | F |
| 17cf3e6d-bcdc-46f3-b13f-2d7091440f5c | DH-1469 | hornbook-0.12.345 | "I left the test alone, as instructed: it predates the integration branch's help links" | C |

## Causes

### A. Release files merged in from main read as a surface change (3 runs)

- **Runs:** c38fab3e, 08a49f87, 8893c63e.
- **Evidence:** `run-record.json` `problems` (only "surface changed in run" entries). `conflict-checks.json` shows the `test` check passed (exit 0) in all three, so the merges themselves were good.
- **What happened:** main had moved to a newer harness release. The merge brought that release's generated files into the run, and the run record's surface check counted them as edits made by the run.
- **Covered:** yes, by DH-1385 ("a conflict run's surfaces merged in from theirs do not block it"). It was integrated at 2026-12-02 19:46 UTC, just as these runs were ending, and no later blocked run shows this problem.
- **About DH-1456:** the task notes name it as the fix for this cause, but it does not fix it. DH-1456's own text says the surface point of issue #117 "was fixed by DH-1385". DH-1456 itself makes `hb run` refuse an unknown workflow name, and that covers none of the 11 runs.
- **Follow-up:** none.

### B. The task moved the conflicted text into new files (2 runs)

- **Runs:** a61387e1, 3bf2c17c (both DH-1433).
- **Evidence:**
  - the resolve step's answer in each run's log: "Porting them means editing the non-conflicted `docs/guide/ui-backlog.md`, `ui-connections.md`, `ui-workflows.md` … I may not edit those." and "I may only change the four conflicted files."
  - `conflict-handoff.json`.
  - a61387e1 `suggestions.json`.
- **What happened:** DH-1433 moved the per-view paragraphs out of `docs/guide/runs.md` into `docs/guide/ui-*.md`. Meanwhile main edited those same paragraphs where they were. The resolver could not carry main's edits into the files the task had created, so it left the markers in place.
- **Covered:** no. This is the mirror image of issue #120. DH-1494's `carried` set lists only files that the *integration* side renamed or copied conflicted lines into (`carriedFiles` diffs merge base → theirs, in `components/workflows/.shared/gate.mjs`). Files that the *task* side moved lines into are not in it.
- **Run 3bf2c17c also needed a decision:** main had folded the Board and Backlog views into Tasks, so someone had to decide whether `ui-board.md` and `ui-backlog.md` should go. That run would still have been handed off.
- **Follow-up:** F1.

### C. Main changed behaviour that the task's own test pins, in a file the resolver may not edit (3 runs)

- **Runs:** c059bdd6, f9dafac3 (both DH-1393), 17cf3e6d (DH-1469).
- **Evidence:** the failing tests in each run's `conflict-check-test.log`, and the resolve step's answer in each run's log.
- **DH-1393:** git reported only `docs/guide/runs.md` as conflicted. Main's DH-1381 had added a theme-switch `<script>` to the page shell. DH-1393's own new test, `test/ui-backlog-detail.test.mjs` ("no scripting"), then failed on the merged tree. Git merged that test file cleanly, so it was not in the conflicted list and the resolver could not edit it. Run f9dafac3 was a relaunch of c059bdd6 with nothing changed, and it failed in the same way.
- **DH-1469:** main's DH-1463 added "How this works" links. The task's `test/ui-overview.test.mjs` expects the old HTML exactly. The resolver saw the failure and left the test unchanged, because the prompt says "do not edit any other file, including tests".
- **Covered:** no. These files are the task's own, not moved copies, so DH-1494's `carried` set does not include them. DH-1494 does help a little: the hand-off now names the failed check and the end of its output.
- **Follow-up:** F1.

### D. The resolver left a check failing in a file it was allowed to edit (1 run)

- **Run:** e133decb (DH-1380).
- **Evidence:** `conflict-check-test.log` (failing test `test/dh-1293-doc-lines.test.mjs`), and the resolve step's answer in the run log: "`test/ui-connections.test.mjs` passes 21 of 21. I ran only that file".
- **What happened:** the resolver merged DH-1379's and DH-1380's text about the Connections view into one bullet in `docs/guide/runs.md`, a conflicted file it was allowed to edit. The line came to 2,563 characters, over the 2,500 limit the doc-lines test enforces. The prompt only says the resolver "may run the closest tests", so it never ran the check that covers that file. The resolvers in the DH-1393 runs ran no tests at all.
- **Covered:** no. DH-1494 names the failed check in the hand-off, but the resolver still does not run the check or repair the failure before it answers.
- **Follow-up:** F2.

### E. A flaky test unrelated to the merge (1 run)

- **Run:** 97dd2137 (DH-1430).
- **Evidence:** `conflict-check-test.log` and `conflict.json`.
- **What happened:**
  - The test "interrupted post-fix refuses unsafe replay" failed in `test/check-setup.test.mjs` with "Unexpected end of JSON input". It failed at `JSON.parse` of the fixture's ready file, which was probably read before the writer finished.
  - Neither side of the merge changed that test or the code it covers. The conflicted files were `docs/guide/runs.md`, `src/ui-shell.mjs` and `test/ui-backlog-detail.test.mjs`.
  - The same test passed in 26 of the 27 conflict check logs that ran it.
- **Covered:** no. The finish gate refuses on any failed check. It does not rerun the failing file alone or apply the `known` fingerprints, as a build's stop check does.
- **Follow-up:** F3.

### F. Launched with nothing to merge (1 run)

- **Run:** 445fc7d3 (DH-1430).
- **Evidence:** the run log, and `run-record.json` `nodeErrors`: "the prepare step did not run" for the final gate.
- **What happened:** the run started at 11:05 UTC, four hours after 97dd2137 handed DH-1430 off for a hand merge, and by then the task branch already held main. The prepare gate refused the run, so it was recorded as blocked ($0 spent). That it was launched after the hand merge is an inference from the timing; no record shows it directly.
- **Covered:** no.
- **Follow-up:** F4.

### Unknown

None. A reason was found for every run in its own log or artifacts.

The DH-1458, DH-1462 and DH-1469 refusals that the task notes mention (task branch missing files the active release needs) were refused before any run was named. The journal has no launch record without a verdict, so they are not in the 11 runs above.

## Proposed follow-ups (for the coordinator to file)

**F1. hornbook-conflict lets the resolver edit the task's own changed files** (causes B and C, 5 runs)
- **Outcome:** `conflict.json` also lists the files the task branch changed since the merge base, including the files it moved lines into. The resolver may edit them, to carry main's edits into the task's moved text or to update a task test whose expected output main's intended change altered, never to weaken an assertion. The finish gate accepts those files and still refuses any other.
- **Paths:** `components/workflows/.shared/gate.mjs`, `components/workflows/hornbook-conflict/hornbook-conflict.yaml`, `test/conflict-workflow.test.mjs`, `docs/workflows.md`.
- **Lane-overlap check:** it would have prevented 17cf3e6d (DH-1469 and DH-1463 both claimed `src/ui-overview.mjs`), but neither DH-1393 run (DH-1393 shares only `docs/guide/runs.md` with DH-1381, and the break was in `src/ui-shell.mjs`). It would have prevented the two DH-1433 runs only by holding every hb ui task back behind `docs/guide/runs.md`, which is exactly what DH-1433 set out to end.

**F2. The conflict resolver runs the checks for the files it resolved before it answers** (cause D, 1 run)
- **Outcome:** the resolve prompt requires running the project's configured check tier that the finish gate runs (afterFix, else quick) on the merged tree before answering, and repairing a failure in a file it may edit. It hands off only what it cannot fix.
- **Paths:** `components/workflows/hornbook-conflict/hornbook-conflict.yaml`, `test/conflict-workflow.test.mjs`.
- **Lane-overlap check:** it would have prevented e133decb (DH-1380 and DH-1379 both claimed `src/ui-connections.mjs` and `test/ui-connections.test.mjs`).

**F3. The conflict finish gate classifies a failed check as a build's stop check does** (cause E, 1 run)
- **Outcome:** a failing test file that passes when rerun alone, or matches a recorded `known` fingerprint, no longer refuses the merge. A real failure still does.
- **Paths:** `components/workflows/.shared/gate.mjs`, `test/conflict-workflow.test.mjs`.
- **Separately:** the ready-file race at `test/check-setup.test.mjs` line 322 can go to the existing flaky-test work as a lesson.
- **Lane-overlap check:** no.

**F4. `hb run hornbook-conflict` refuses a task branch that already holds the integration branch, before launch** (cause F, 1 run)
- **Outcome:** it prints one line and starts no Archon run, so no blocked verdict is recorded.
- **Paths:** `src/archon.mjs`, `test/run-preflight.test.mjs`, `docs/guide/runs.md`.
- **Lane-overlap check:** no.

## Would a lane-overlap check have prevented any run?

**Lane overlap:** yes, but only for 2 of the 11 runs: e133decb and 17cf3e6d. Both came from two tasks claiming the same exact source file, which the project rules allow today. A check would have prevented the two DH-1433 runs only by holding every hb ui task back behind `docs/guide/runs.md`. It would have prevented none of the other 7.
