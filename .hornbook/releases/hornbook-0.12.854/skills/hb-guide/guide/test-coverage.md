# Hornbook guide: Test coverage in hb brief

Once a week one landing check also measures how much of each hb module the tests ran, and `hb brief` shows the totals and the least covered modules in a `test coverage` section, so a person sees where tests are missing without running anything.

It only reports: no threshold, gate, refusal or warning reads it, and builds, grooms and the other landing checks run as before.

**What is measured.** The lines and branches of each module under `src/` and `components/` that the tests ran in one whole-suite run, with Node 24's own coverage (`--experimental-test-coverage`). Test files, `bin/`, `scripts/` and everything else are left out. A module counts when the tests import it or when an hb process they start inherits the run's environment.

Two kinds of run count as not run, so the summary undercounts:

- a module a test copies to a temporary folder and runs from there (its path is outside `src/` and `components/`);
- a process started with a scrubbed environment that drops `NODE_V8_COVERAGE`, the variable Node uses to collect its coverage. Node passes it to every child it starts itself, even into a scrubbed environment, but another program in between (a shell, Git, Archon) may drop it.

A module that nothing loads during the run does not appear in the summary at all.

**When it runs.** On the first landing check of each UTC week, Monday to Sunday and whichever day that check runs, `hb lane check` passes `HB_TEST_COVERAGE` to the first afterFix or full command it actually runs, and to no other command. In this repository that is the changed tier (`npm run test:changed`), which a lane check runs as the whole suite. A coverage run leaves nothing out, not even the [3D world tests](../testing.md#the-3d-world-tests) that another landing check may skip. The week is taken by a marker, `integration/coverage/started-<date>` in the project's state folder, named after the Monday the week began and made with an exclusive create, so two landing checks never both ask. Quick commands, a reused pass, a full check the changed tier stood in for, the rerun of a failed file alone and the bisect never get it. When that command ends without writing the summary or its pending file, because it never collected (it ran named files, or the project's test command ignores the variable), the lane removes the week's marker, so a later landing check the same week asks again. A coverage run makes its pending file when it starts and leaves it when it does not pass, so a coverage run that fails, or is interrupted, fails that landing check as any failure does and uses up the week: the retry runs without coverage, no other landing check measures again until the next week, and the brief keeps showing the older result with its date.

The test runner (`test/run-suite.mjs`) honours the variable only on a whole-suite run; a named, quick or selected run ignores it, and so does any other project's test command. The coverage run keeps its scratch on the disk test root (`~/.dev-harness/test-tmp`), not the in-memory one, because Node's raw coverage files are large. It is slower than a plain run; that landing check's suite time shows the cost.

**Nested checks.** A test that starts its own coverage check gives it a separate summary file. Node also copies the nested check’s raw reports back to the parent. Each test file stages its child processes’ reports in a folder beside the one Node copies, so Node sees only files and both checks can finish their summaries.

When the test file exits, the runner makes restricted files readable and passes complete reports to Node. If a child stops partway through a write, the log names the incomplete file and the summary omits that child. Test failures still count. The disk-write and subscription environment fixtures turn off coverage for their children so the measurements and environment checks stay accurate.

**Where the summary is.** `.hornbook/integration/coverage/latest.json` (in the state folder, which Git ignores). The runner writes it when the run passed. When the suite failed but the lane's reruns of the failed files alone pass the check, the lane publishes the pending summary. A failed check or a run without a coverage event keeps the previous summary and leaves `latest.json.pending` beside it. An empty pending file still counts as the week’s attempt. It holds `at`, `totals` (`lines`, `coveredLines`, `branches`, `coveredBranches`) and `files`, one entry per module with the same counts and its path relative to the checked worktree, least covered lines first.

**Repeated loads.** Each relative path counts once. When Node reports several loads, a line counts as covered if any load reached it. Node also counts ignored lines as covered. For branches, and for lines in older summaries without line numbers, hb uses the largest observed total and the largest covered count separately for each path. This can undercount distinct hits across loads, but avoids counting the same hit twice. The brief combines repeated paths and recalculates totals and rankings without changing the saved file.

**Reading the brief section.** It comes after the profiles, for example:

```
test coverage
  2026-12-17: lines 71.2%, branches 64.0% of 178 modules
  least covered: src/a.mjs lines 3.1%, branches 0.0%
  least covered: src/b.mjs lines 12.5%, branches 8.3%
  summary: .hornbook/integration/coverage/latest.json
```

- The first line is the date of the run, the share of lines and of branches the tests ran over all measured modules, and how many modules were measured.
- Then the five least covered modules by line share, each with its line and branch share.
- The last line is the summary's path.
- Under `--json` the part is `coverage`: `{ at, totals, modules, least, path }`, or `{ unavailable }` when the summary cannot be read.

A project with no summary shows no section, and its JSON has no `coverage` key. A low share is a lead for a follow-up task, not a defect in itself.
