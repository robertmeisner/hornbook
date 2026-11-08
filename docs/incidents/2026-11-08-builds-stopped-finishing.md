# Incident 2026-11-08: builds stopped finishing

**Status:** mitigated in hornbook-0.12.53 to 0.12.57; follow-ups open (see the end).
**Owner:** human:robert. **Coordinator:** claude:dh-coordinator.

## Summary

For most of 2026-11-08, harness-task builds on Linux almost never reached DONE. In the 25 hours analysed, 175 build runs produced 62 "passed" runs but only 9 tasks reached DONE, and from about 09:00 to 14:00 no build finished at all. About 13 agent-hours and 170M tokens went into runs that could not succeed. Two releases failed along the way: 0.12.49 did not validate, and 0.12.50 moved about 45 DONE tasks back to earlier stages and was rolled back.

There was no single defect. Five causes compounded, and the coordinator's own automation hid the failure rate.

## Impact

- Development throughput near zero for about five hours, after a day of low completion.
- 113 of 175 build runs blocked. About 60 of them were relaunches of tasks that could not be finished as written.
- Two releases rolled back or refused: 0.12.49 (Codex strict mode refused a review output schema) and 0.12.50 (a new gate applied retroactively).
- The owner had to raise the alarm three times before the cause was found.

## Root causes

1. **The implement prompt rewarded stopping.** It said: "The deliverable of this stage is a commit on this branch… commit before you end your turn. A reply without a commit fails this stage." Codex gpt-6.1-terra followed it literally: one commit per try, then stop. The implement loop also stopped as soon as a commit existed and the checks passed, so partial work went to review.
2. **Reviews blocked on "should" findings and never converged.** Of 252 review findings, 180 were "should" and 44 were blockers. A single "should" meant verdict "changes". Each re-review covered the whole change again, and findings went 63, 48, then 45 over three rounds, so three rounds never settled.
3. **Tasks impossible as written were relaunched unchanged.** Three kinds of task could not succeed:
   - declared `paths` too narrow to change the tests a change needs;
   - acceptance criteria contradicting existing code or tests;
   - criteria needing evidence only the coordinator can produce: several full-suite passes, another platform, child tasks that did not exist, an upstream change.

   The implementer said so correctly on the first try. The coordinator's drive loops relaunched the same task anyway: DH-34 11 times, DH-51 10 times, DH-206 6 times.
4. **Tasks too large for one build run** (DH-214, DH-10, DH-30). The implementer finished a slice, and reviewers repeated the same blockers.
5. **Flaky timing tests at the final gate.** Nine runs that review had approved were thrown away. Causes:
   - deadlines that started before a child process was ready;
   - wall-clock windows;
   - background git maintenance.

## Contributing factors

- **Strictness compounded.** Each rule added was reasonable alone, but nobody checked their combined effect:
  - a fix must commit (DH-28);
  - accepted findings need repair evidence (DH-194);
  - a completeness check (DH-245).
- **Automation absorbed failure.** Drives and feeders retried silently, so a 0% pass rate looked like normal churn.
- **Releases measured structure, not outcomes.** The release checks ran unit tests (stub providers), a self-test with no AI step, doctor and a DONE count. None ran a real build.
- **A model change was not followed by a behaviour check.** DeepSeek gave way to Terra, which follows prompts more literally.
- **Coordinator errors during the incident:**
  - editing scripts that were running;
  - a task description lost to an empty duplicate section;
  - edits lost in a ledger stash;
  - orphaned runs left by stopping loops;
  - a hasty patch that weakened a safety rule, caught by the self-test.
- **Ledger fragility.** Each of these reset progress:
  - a note on a claimed task changed its version and broke the claim (DH-237);
  - the board service rewrote the ledger's config.yml;
  - a GitHub outage blocked releases (DH-259).

## What went well

- The release checks worked as designed:
  - the DONE count caught 0.12.50 and the release was rolled back;
  - the self-test caught a broken emergency patch before builds used it.
- Three independent read-only analyses (gate strictness, run forensics, best practice) agreed, with numbers.
- The new needs-decision stop worked on its first real case (DH-25).
- The direct fixes came with proof: each flaky test 3 times alone, 3 consecutive clean full suites, and 1244 tests passing on the merged fixes.

## Timeline (2026-11-08, Linux)

| Time | Event |
|---|---|
| 00:48 | Release 0.12.48: every step on Codex gpt-6.1-terra; builds repeatedly end at the review-round limit |
| morning | 0.12.49 refused by Archon validation (Codex strict mode rejects the review output schema); fixed by DH-223 |
| 07:36 | Release 0.12.50 (DH-28, DH-191, DH-166, DH-31, DH-67, DH-111, DH-110, DH-162, DH-194, DH-206, DH-208, DH-223) |
| 08:29 | Rolled back to 0.12.48: 0.12.50 moved about 45 DONE tasks back (DH-194 gate applied retroactively); DH-236 filed |
| 09:22 | Release 0.12.51 (DH-236); every build after it blocks, mostly at fix-check; owner: "no task finished successfully" |
| 11:21 | Release 0.12.52 (DH-245 completeness check, via the emergency path); builds now stop "implement incomplete" |
| ~12:00 | Owner declares an emergency and authorizes bypassing the process (recorded on DH-38) |
| 12:19 | Release 0.12.53: 5 tries; verify: items; run-note rules (tests and docs allowed outside paths) |
| 12:44 | Release 0.12.54: implement prompt works to a finished task, commits are checkpoints |
| ~13:00 | Three independent analyses; forensics finds about 60 of 113 blocked runs were blind relaunches |
| 13:19 | Release 0.12.55: blocker-only reviews, converging re-reviews, fix may decline, coordinator: stop; its self-test catches a broken patch |
| 13:25 | Release 0.12.56: corrected patch, full suite 1217 tests 0 fail |
| 14:15 | Release 0.12.57: direct fixes (DH-224 flaky tests, DH-260 loop stop and rerun pass, DH-217 groom paths and splits), merged suite 1244 tests 0 fail |

Times are commit times on the integration branch; "morning" and "~" times are approximate.

## Lessons

1. **Measure outcomes.** Every release is proven by a real canary build, and a falling build pass rate stops new builds (DH-248).
2. **An agent that cannot finish stops the line.** Never relaunch a task unchanged after it reports a coordinator item. Fix the task first, and fix the acceptance criteria, not just the notes: implementers treat criteria as binding over notes.
3. **Gate on defects, not opinions.** Only blocker findings, each citing file:line and how it fails, stop a build. Should and nit findings go to adjudication.
4. **Small tasks.** Work over 6 acceptance criteria or 6 plan steps is split before READY.
5. **One change at a time, measured.** Stacked rule changes need their combined effect checked on real runs.
6. **Automation reports failure.** Every retry loop has a limit and raises an alert; nothing retries silently.
7. **Re-check agent behaviour after a model change**, not only the tests.

## Follow-ups

| Item | Task |
|---|---|
| Canary build per release and a pass-rate alarm | DH-248 |
| Rest of the progress-based implement loop; size split enforced | DH-260 |
| Independent recheck and acceptance of the three direct fixes | DH-224, DH-260, DH-217 |
| A note must not change the version a claim binds to | DH-237 |
| An upstream outage must not block releasing local changes | DH-259 |
| Execution-level test of loop exhaustion; emergency mode in the guide | DH-258 |
| Tasks paused for rescoping | DH-153, DH-42, DH-34 |
