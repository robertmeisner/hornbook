---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

For each important failure, choose the smallest check that runs alone and would expose it. Test logic by calling the function. If components can disagree about what they exchange, exercise them together in process. Start a real process in isolation when the failure depends on the entry point.

- **One Markdown report.** For text or data, inspect an observable result for each criterion. Read the rendered report, compare its totals with the source and run applicable structural checks such as link validation.
- **A command updates the wrong target.** Before fixing it, see a reproduction fail. Call the selector if it chooses incorrectly. If argument parsing drops the target only at launch, invoke the real command against two temporary records and check that only the requested one changes.

If two process tests reach the same branch, ask what would break unnoticed without each. Keep distinct launch risks. For another input to the same logic, cover the case in process. Compare added time and disk writes with project budgets using measurements with and without the extra work where available. Label estimates separately.

Both examples follow existing check permissions and all required integration and full release gates. Avoid repeating a full run the workflow already performs.

The following rules apply to code and tests.

- Test behavior named by acceptance criteria. Reviewers map tests to criteria.
- A behaviour test targets the address or function it tests, never the page root or a layout. A check that only proves a sentence was written is left to the task's acceptance inspection, not kept as a permanent test; structural checks such as links resolving and no conflict markers stay.
- Check a change to something drawn for people, such as a page, a chart or a rendered document, in its drawn form at the sizes and themes people use, where the project can render it: its source text does not show what people see.
- A new test must fail without your change. For a defect, write the test that reproduces it before the fix and see it fail on unchanged code. If no test can show the defect, say why. Run the new test with only non-test changes reverted in a scratch commit or worktree without stashing in a shared checkout.
- Keep each new or changed test file within the time budget the project documents (under one minute per file otherwise). Minimize added check time. Measure a test's disk writes as well as its time.
- Build costly fixtures once per file and copy or clone them cheaply, and keep every temporary file under the project's one test temporary folder and remove it at the end. Prefer a RAM-backed folder, else disk, with an override.
- Link or share a large read-only file instead of copying it per test, and keep such a file out of any folder a fixture helper copies. When a test reads a Git repository, fetch only the depth a test reads.
- A test, probe or scratch run starting Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home. If a probe needs a provider plugin, run `archon provider add` in that folder, and remove the folder at the end. A project may pin two Archon engines; each keeps its own receipts (see the guide).
- Call code in-process. Start real processes, repositories, remotes or CLIs only in the few end-to-end tests that need them. A test that starts a real repository turns off the background work that tool starts on its own: a test that creates Git repositories turns Git's automatic maintenance and garbage collection off in its isolated Git configuration (`maintenance.auto = false`, `gc.auto = 0`), so a background lock file such as `.git/objects/maintenance.lock` never appears in what the test compares.
- Wait on an event instead of polling with new processes. A reused lock is waited for, naming its holder; a wait loop counts an item it fails to clear as still waiting and fails at its deadline; a failed parse of child output shows status, stdout and stderr. A wait that reaches its deadline without the event fails, naming what it waited for, and never goes on as if the event had come.
- A test's local socket keeps its address short or uses a name without a path, and its listen fails at once with the reason when it cannot open.
- Size parallel test workers by `HB_HEAVY_WORKERS` where it is set, so checks sharing a machine do not overload it.
- Split test files by concern. Share no state between files. Put a rule that reads a whole tree, which no single changed file selects, in a fast file of its own that every build runs, apart from tests with slow setup. A guard test that reads every file of a kind runs in the changed tier whenever a file of that kind changes: list it as a reader of that kind of file, because it imports none of them directly.
- A guard that caps a count per file fails only on growth the change makes: it allows the larger of a recorded allowance and the file's count at the merge base with the integration branch, never the exact count at its own baseline, which goes stale as other work lands. A test of a shared list checks a lower bound, not an exact number.
- Name each test file the way the project's own test command expects. Give fixtures and helpers a name that command does not run.
- No network, sleeps or wall-clock time. Inject clocks and fakes. Show load-sensitivity with an injected clock, a stubbed timer or a lowered limit, never with CPU busy loops, stress tools or many parallel suites, and start no more processes than the checks need: real load on a shared machine fails other work.
- A stand-in for a real program, command or service honours or asserts the arguments the real one interprets, such as a filter or an identifier, so a call the real one would answer differently fails the test: a stand-in that ignores them lets a wrong call pass every check. Copy the reply from a real call and never add a field just because the code under test expects it.
- A fake clock that moves on an event another process causes keeps a case certain only when the code under test reads that event again after its last time check, or when the clock moves only after the code has read the event.
- Never weaken, skip or delete a test to make a change pass. If a test is wrong, say why in the commit.
- Run nearest tests while working and the full suite once before handoff unless your workflow runs it. Wait for a test run you started in the background to exit, by its exit status or its own process id being gone, or for the end line in its output file only while checking that process is still alive, so the wait ends however the run ends; never wait on a process search such as `pgrep -f` or `ps` piped to `grep` whose pattern your waiting command itself contains: that search always finds the waiting command, so the wait never ends until its timeout.
