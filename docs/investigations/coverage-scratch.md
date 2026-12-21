# Where daily coverage uses disk

**Keep the current disk root.** The WSL lane passed 1,032 test files in about 31 minutes of suite time. Roughly 25,750 **raw coverage files alone** occupied 9.4 GiB at peak. Consolidation then took minutes in one process. Moving fixtures would leave that raw footprint on disk. The lane figures give no separate peak for fixtures, caches or reports, no peak memory and no matched ordinary time. They cannot tell us the total peak or the coverage overhead.

## What accumulates

On the first eligible landing check each UTC day, [the runner](../../test/run-suite.mjs) honors `HB_TEST_COVERAGE` only for a whole suite. Named runs ignore it. Ordinary WSL scratch already uses eligible shared memory. Daily collection sets `HB_TEST_TMP` to disk before choosing the root, keeping both project scratch and the run’s `iso-tmp` there to protect shared memory.

Node collects under `TMPDIR/node-coverage-*`. The [preload](../../test/process-leaks.mjs) stages descendants there until each test file exits, restores read access and moves valid JSON into the merge directory. It warns and skips truncated JSON. The runner also watches for unreadable files. Process count thus matters even when the [reporter](../../test/test-coverage-reporter.mjs) keeps only module counts under `src/` and `components/`. Unloaded modules, outside copies and descendants that lose collection can disappear from the report.

Test folders normally go on process exit. The runner attempts run-directory removal after leak checks if all leaked processes stopped. A kill, an earlier error or failed removal can leave files. The daily root override skips startup sweeping. A later ordinary run without an override can clear eligible entries older than a day, excluding retained areas such as the fixture cache. See [scratch rules](../testing.md) and [daily coverage](../guide/test-coverage.md).

## Matched local sample

On WSL2 with Node 24.24.0, repeat ordinary, daily, split in order three times in fresh miniature projects. Run `node --test --test-concurrency=1` with the process preload and registry. One test calls a ternary in `src/main.mjs`, then eight times writes a new 65,536-byte file and synchronously launches Node on a second ternary in `components/child.mjs`. Keep all eight files through merge. Use tmpfs for ordinary scratch, ext4 for daily, and move only the fixture payload to tmpfs for split. Both coverage modes use the runner’s coverage flags and reporter with a disposable pending destination. The exact commands and trials are in the DH-2550 task record.

| Median of three | Ordinary | Daily | Split |
| --- | ---: | ---: | ---: |
| Raw peak bytes / files | 0 / 0 | 1,712,639 / 9 | 1,712,639 / 9 |
| Other peak bytes / files | 524,367 / 9 | 524,367 / 9 | 524,446 / 10 |
| Concurrent disk peak bytes | 0 | 2,236,927 | 1,712,639 |
| Elapsed ms | 3,097 | 3,746 | 4,024 |
| Parent peak RSS KiB | 54,780 | 69,448 | 69,088 |

Sample logical file sizes and parent RSS about every 5 ms including a final check for raw leftovers. Short peaks can escape sampling. Other scratch includes transient process registrations. Independent maxima need not coincide. Disk counts exclude tmpfs, source, pending output and filesystem overhead. RSS excludes children and tmpfs accounting. Node elapsed time includes consolidation without a separate timer. Starting one-minute load ranged from 33.9 to 35.5. Daily took 649 ms longer by median and split added another 278 ms. Neither difference predicts lane speed. No raw files remained at command exit. Both disposable roots were removed after every trial.

## Evidence and decision

All six successful coverage trials matched after removing the timestamp. The child-only module covered 2/2 lines and 2/4 branches, main 1/1 and 2/3, total 3/3 and 4/7. No expected module was absent. Counts alone cannot prove that every repeated hit survived.

In each disk layout a forced test failure exited 1 with the same pending counts. An extra truncated child record produced a warning and exit 0 with those counts unchanged. This tests omission of a synthetic extra record. Losing a unique child could silently reduce totals for readers who miss the warning.

Separately, the runner’s settlement helper kept the previous summary on failure, left empty pending output unpublished and promoted nonempty output on success. Injecting `ENOSPC` at rename propagated the error and preserved both files. The [lane](../../src/test-coverage.mjs) can promote fresh nonempty pending output after successful isolated retries. A pending attempt spends the day. Neither size check proves valid JSON. The [coverage tests](../../test/dh-2328-test-coverage.test.mjs) cover the publication contract. These probes did not exercise actual disk exhaustion, interrupted summary writes, watcher races, lane retries or cross-filesystem fixture operations.

**Follow up only if all three matched pairs save disk and complete evidence agrees.** Here each pair saved 524,288–524,289 bytes (about 23% of sample disk peak), essentially the deliberately retained payload. The lane’s potential saving is unknown. The sample meets the storage test but leaves failure and full-suite equivalence open.

For G4 (cost), measure simultaneous raw and movable bytes during normal scheduled checks before funding a change. For G2 (quality), require repeated lower disk peaks with safe shared-memory headroom and compare against a matched same-revision daily baseline on scheduled runs. Check every module path, line and branch count, totals, child-only hits, missing records, warnings, exit status, pending and published state and cleanup. Require matching failure behavior in isolated fault checks too. Without comparable evidence, leave defaults alone.
