---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

These rules apply to code and tests. For text or data, inspect each criterion instead.

Pick the smallest independent check for each risk. Call a function for logic, exercise components together in process for mismatches and isolate a real invocation for launch failures.

- Markdown report or other text or data: inspect each outcome, e.g. compare rendered totals with sources. Keep structural checks like link validation.
- Wrong target: first see a failing reproduction in the selector or, if launch drops the argument, run the command on two temporary records and assert only the requested one changes.

When two process tests exercise the same branch, ask what each alone catches. Keep distinct launch coverage and test other inputs in process. Compare measured extra time and writes with project budgets. Label estimates separately. Respect check permissions and all integration and full release gates.

- Test behavior named by acceptance criteria. Reviewers map tests to criteria.
- A behaviour test targets the address or function it tests, never the page root or a layout. A check that only proves a sentence was written is left to the task's acceptance inspection, not kept as a permanent test; structural checks such as links resolving and no conflict markers stay.
- Check a change to something drawn for people, such as a page, a chart or a rendered document, in its drawn form at the sizes and themes people use, where the project can render it: its source text does not show what people see.
- A new test must fail without your change. For a defect, write the test that reproduces it before the fix and see it fail on unchanged code. If no test can show the defect, say why. Run the new test with only non-test changes reverted in a scratch commit or worktree without stashing in a shared checkout.
- Keep each new or changed test file within the time budget the project documents (under one minute per file otherwise). Minimize added check time. Measure a test's disk writes as well as its time.
- Build costly fixtures once per file and copy or clone them cheaply, and keep every temporary file under the project's one test temporary folder and remove it at the end. Prefer a RAM-backed folder, else disk, with an override.
- Link or share a large read-only file instead of copying it per test, and keep such a file out of any folder a fixture helper copies. When a test reads a Git repository, fetch only the depth a test reads.
- A test, probe or scratch run starting Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home. If a probe needs a provider plugin, run `archon provider add` in that folder, and remove the folder at the end. A project may pin two Archon engines; each keeps its own receipts (see the guide).
- Call code in-process. Reserve real processes, repositories, remotes and CLIs for end-to-end needs. Disable background work in test repositories, including Git maintenance and garbage collection in isolated config (`maintenance.auto = false`, `gc.auto = 0`).
- Wait on an event instead of polling with new processes. Wait for reused locks and name the holder. Count uncleared items as pending. Fail at the deadline naming the missing event. On child output parse errors show status, stdout and stderr.
- A test's local socket keeps its address short or uses a name without a path, and its listen fails at once with the reason when it cannot open.
- Size parallel test workers by `HB_HEAVY_WORKERS` where it is set, so checks sharing a machine do not overload it.
- Split files by concern without shared state. Run whole-tree guards in separate fast files on every build. A guard test that reads every file of a kind runs in the changed tier whenever a file of that kind changes. Register it as a reader of that kind.
- A guard that caps a count per file fails only on growth the change makes: it allows the larger of a recorded allowance and the file's count at the merge base with the integration branch, never the exact count at its own baseline, which goes stale as other work lands. A test of a shared list checks a lower bound, not an exact number.
- Name each test file the way the project's own test command expects. Give fixtures and helpers a name that command does not run.
- No network, sleeps or wall-clock time. Inject clocks and fakes. Show load-sensitivity with an injected clock, a stubbed timer or a lowered limit, never with CPU busy loops, stress tools or many parallel suites, and start no more processes than the checks need: real load on a shared machine fails other work.
- Fakes must honor or assert all meaningful arguments, including filters and IDs. Copy real replies without inventing fields.
- A fake clock that moves on an event another process causes keeps a case certain only when the code under test reads that event again after its last time check, or when the clock moves only after the code has read the event.
- Never weaken, skip or delete a test to make a change pass. If a test is wrong, say why in the commit.
- Run nearest tests while working and the full suite once before handoff unless your workflow runs it. Wait for a test run you started in the background to exit, by its exit status or its own process id being gone, or for the end line in its output file only while checking that process is still alive, so the wait ends however the run ends; never wait on a process search such as `pgrep -f` or `ps` piped to `grep` whose pattern your waiting command itself contains: that search always finds the waiting command, so the wait never ends until its timeout.
