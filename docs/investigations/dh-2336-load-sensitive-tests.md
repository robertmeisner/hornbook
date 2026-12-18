# DH-2336: why four test files were recorded as load-sensitive

The checks gate reruns a failing test file alone and, when it passes there, records the failure as load-sensitive in the main checkout's fingerprint record. On 2026-12-17 that record held 22 such hits on four files. This report gives, for each file, the recorded hits, how they were classified, the cause found and what DH-2336 changed. Only two of the four files fail because of a busy machine; the other two failed on their own content.

## Summary

| File | Recorded hits | Classification | Cause | Change in DH-2336 |
|---|---|---|---|---|
| `test/dh-1293-doc-lines.test.mjs` | 10 | flaky: also failed alone at the task head | content: a guide or README line over its length cap | none; not a load problem |
| `test/check-setup.test.mjs` | 7 | suite-only: passed alone | a contender gate waited for a heavy-check slot past the 60-second ready-marker wait, and the test then read a marker that was never written | the contender takes no slot, and a marker wait that runs out fails naming the marker |
| `test/hornbook-workflow-names.test.mjs` | 3 | flaky: also failed alone at the task head | content: the list of shipped workflows changed | none; not a load problem |
| `test/run-detach.test.mjs` | 2 | suite-only: passed alone | the record-lock cleanup, before the DH-1445 and DH-1538 fixes; it now also started five git processes every 50 ms while waiting on a young git lock file | the cleanup waits with one timer and starts no git process meanwhile |

The evidence is the fingerprint record and the classification results of the runs it names, as quoted in DH-2336's Implementation Notes; a build cannot read run records itself.

## test/dh-1293-doc-lines.test.mjs: 10 hits, content failures

Hits from the runs of DH-1371, DH-1393, DH-1394, DH-1400, DH-1461, DH-1681, DH-1685, DH-1695, DH-1728 and DH-1775, none newer than 2026-12-10. Every one was classified "flaky": the file passed at the claim baseline and also failed when run alone at the task's head, with the changed files not touching the test. Every recorded failure also failed alone, on an assertion about content: for example "docs/guide/features.md: a line of the hb ui item is 297 characters, over 260" (DH-1695) and "README.md: a line of the hb ui item is 202 characters, over 200" (DH-1400). The task's own text change broke the line cap. That is a real failure the gate filed as load-sensitive. Nothing in the test changes; the misfiled entries are an open question for the coordinator (the gate's classification is outside this task).

## test/hornbook-workflow-names.test.mjs: 3 hits, content failures

Hits from the runs of DH-1273 and DH-1733. Like dh-1293-doc-lines, every recorded failure also failed alone at the task's head, on a content assertion: "Expected values to be strictly deep-equal:", where the list of shipped workflows had changed. Nothing in the test changes. Because that first failure line is generic, a later real failure of this file could match a recorded entry and pass as known; that is part of the same open question.

## test/check-setup.test.mjs: 7 hits, a load failure

Hits from the runs of DH-1402, DH-1603, DH-1614, DH-1622 and DH-2225, all "suite-only": they failed in the whole suite and passed alone. The DH-2225 run of 2026-12-16 failed "interrupted post-fix contender respects a failure completed before its lock admission" after 61,664 ms with `ENOENT: no such file or directory, open '.../hb-post-fix-retry-.../ready'`, and the file then passed alone in 94,653 ms. DH-1402 and DH-1603 failed with the same ENOENT on `ready`.

Cause. The interrupted post-fix cases start a real gate (the contender) and wait for the ready marker its check writes, using the shipped `whenReady` helper. `whenReady` calls its callback after a 60-second ceiling whether or not the file exists, and the test passed `resolve` as that callback, so a late marker became a read of a missing file. The contender was started with the test's own environment. The fixture's other gate commands set `HB_HEAVY_CHECKS` to 0, but the contender did not, so it waited for a heavy-check slot before running its checks. Under `npm test` every test file of one suite run shares one isolated slot store (`iso-hb-home`, default limit 2). In a landing, other test files' gates hold those slots, and the contender can wait more than 60 seconds before its check writes `ready`. The DH-1678 done marker fixed a partial read of `ready`, not this.

Reproduced without load. The fixture now runs the contender against a slot store whose only slot a live process (the test itself) holds, so a contender that asks for a slot never gets one. At the red commit the interrupted cases failed with ENOENT on `ready` once the 60-second wait ran out, and a new case whose check never writes its marker failed with the same ENOENT.

Change. Both contenders get `HB_HEAVY_CHECKS` 0, the same admission setting as the fixture's other commands; the check grace stays at its default, because these cases test the gate's stop path. Every marker wait now goes through `markerWait`, which fails with "ready marker <file> did not come within <n> ms" when the ceiling passes without the marker, and ends the contender it started. No assertion was removed or loosened, and no timeout was raised. The shipped hb-testing skill states the general rule: a wait that reaches its deadline without the event fails, naming what it waited for.

## test/run-detach.test.mjs: 2 hits, a load failure already fixed, and wasted processes

Hits from the runs of DH-1347 and DH-1360, both "suite-only" and both from 2026-12-02, before the DH-1445 and DH-1538 fixes to the record-lock cleanup in `test/run-detach-helpers.mjs`. No later hit is recorded, so those fixes are taken to have removed the load failure.

What remained. DH-2319's landing-time report found one case taking 57.6 seconds instead of about 2, with 1,104 git starts. While a killed process's git lock file was younger than 60 seconds, `clearRecordLocks` polled every 50 ms and started five git processes on each poll. The lock only becomes removable with time, so those processes did no work, and on a busy machine they add to the load.

Change. While only younger git lock files are in the way, `clearRecordLocks` waits with one timer until the youngest is 60 seconds old, until one of them is gone (watched without starting a process, so a lock a live git process held briefly ends the wait at once) or until its deadline. Then it reads once more. The deadline failure that names the ref and the lock file is unchanged, and so is the 60-second age (making it shorter would need a product change). A new case in `test/record-lock-stale.test.mjs` counts git starts with an injected clock and timer. At the red commit it saw one wait per 50 ms poll; after the change it sees one wait, with one round of git reads before it and one after. This saves processes, not time: the wait for a young lock is as long as before.

## Open question for the coordinator

The gate records a failure that also fails alone at the task head as load-sensitive, and such an entry stays reusable for the whole window. 13 of the 22 hits above are content failures of that kind. DH-2336's Open Questions recommend a separate task that records only suite-only failures as load-sensitive, after which the 13 entries for dh-1293-doc-lines and hornbook-workflow-names are removed from the main checkout's record.
