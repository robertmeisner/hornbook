---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

These rules apply to code and tests. For text or data, inspect each criterion instead.

Pick the smallest independent check for each risk.

- Markdown report or other text or data: inspect each outcome, e.g. compare rendered totals with sources. Keep structural checks like link validation.

Respect check permissions and all integration and full release gates.

- Test behavior named by acceptance criteria. A row or an assertion proves one as well as a test of its own.
- Extend before you add: give the test that already runs this behaviour or prepares this state a row or an assertion. Add a case only for a fault no existing case catches, and a file only for a unit that has none (a task is not a unit). One case may prove several criteria.
- Two cases are the same when every plausible fault that fails one fails the other. For another setting, route or platform run only the case that shows the difference.
- Join or replace tests only when every fault they caught is still caught: for each check that goes, put one small fault into the code, see a remaining test fail, undo the fault, and list check, fault and failing `<test file>:<line>` in a commit message of the change. A check without such a line stays.
- When you prove your own change with faults that do not depend on each other, try them side by side: each in a copy of its own, only with the tests that cover it, and as many at once as the machine gives places (each run waits for its own by the `hb slot` rule below). Wait for all of them in the same turn. A copy holds your committed change in a new folder whose name starts with `hb-`, directly under the system's temporary folder, with the project's check setup. A fault counts only when the covering tests pass in its copy before you put it in and then an assertion about it fails; a setup or import error is no caught fault. Commit no fault, and remove the copies you made.
- Ask for a fault on the old code, or try one there to prove your change, only when the task claims that the old tests missed it. The reproduction of a defect is not such a fault: its test must still fail on the unchanged code.
- A behaviour test targets the address or function it tests, never the page root or a layout. A check that only proves a sentence was written is left to the task's acceptance inspection, not kept as a permanent test; structural checks such as links resolving and no conflict markers stay.
- Where rendering is available, inspect changed pages, charts and documents as rendered at the sizes and themes people use. Look at what moves or changes by itself in several pictures over the movement (as a guide five to ten within a second or two for flicker, one per stage of a longer course) and compare them for flicker, what stands still and what stays too long; a still result needs one picture only per size and theme.
- A new test must fail without your change. For a defect, write the test that reproduces it before the fix and see it fail on unchanged code. If no test can show the defect, say why. Run the new test with only non-test changes reverted in a scratch commit or worktree without stashing in a shared checkout.
- Keep each new or changed test file within the time budget the project documents (under one minute per file otherwise). Minimize added check time. Measure a test's disk writes as well as its time.
- Build costly fixtures once per file and copy or clone them cheaply, and keep every temporary file under the project's one test temporary folder and remove it at the end. Prefer a RAM-backed folder, else disk, with an override. Cases that only read share one fixture.
- Link or share a large read-only file instead of copying it per test, and keep such a file out of any folder a fixture helper copies. When a test reads a Git repository, fetch only the depth a test reads. When it needs a copy of a local one, borrow the objects (`git clone --shared`) instead of copying them; such a copy lasts only as long as the repository it borrows from.
- A test, probe or scratch run starting Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home. If a probe needs a provider plugin, run `archon provider add` in that folder, and remove the folder at the end. A project may pin two Archon engines; each keeps its own receipts (see the guide).
- Starting a program costs far more than the rule it checks. Call the code that holds the rule, in process, for every variant, and prepare the starting state the same way, not through a chain of commands. Start the real command once per behaviour that only a start shows, such as an exit code. Reserve real repositories, remotes and servers for end-to-end needs. Disable background work in test repositories, including Git maintenance and garbage collection in isolated config (`maintenance.auto = false`, `gc.auto = 0`).
- Wait on an event instead of polling with new processes. Wait for reused locks and name the holder. Count uncleared items as pending. Fail at the deadline naming the missing event. On child output parse errors show status, stdout and stderr.
- Use short or pathless local socket addresses. Fail immediately with the reason if listen fails.
- Put `hb slot --short --` in front of a run of a few named test files that you start yourself, and `hb slot --` in front of a longer one, so that it takes its turn beside other work on the machine. It may wait first, so start it in the background where you can. Where the project's own way to run tests waits for its turn by itself, use neither.
- Size parallel test workers by `HB_HEAVY_WORKERS` where it is set, so checks sharing a machine do not overload it.
- Split files by concern without shared state. Run whole-tree guards in separate fast files on every build. A guard test that reads every file of a kind runs in the changed tier whenever a file of that kind changes. Register it as a reader of that kind.
- A guard that caps a count per file fails only on growth the change makes: it allows the larger of a recorded allowance and the file's count at the merge base with the integration branch, never the exact count at its own baseline, which goes stale as other work lands. A test of a shared list checks a lower bound, not an exact number.
- Name each test file the way the project's own test command expects. Give fixtures and helpers a name that command does not run.
- No network, sleeps or wall-clock time. Inject clocks and fakes. Show load-sensitivity with an injected clock, a stubbed timer or a lowered limit, never with CPU busy loops, stress tools or many parallel suites, and start no more processes than the checks need: real load on a shared machine fails other work.
- Fakes must honor or assert all meaningful arguments, including filters and IDs. Copy real replies without inventing fields.
- If another process triggers a clock advance, read the event again after the last time check or advance only after the code reads the event.
- Never weaken, skip or delete a test to make a change pass. If a test is wrong, say why in the commit.
- Run nearest tests while working and the full suite once before handoff unless your workflow runs it. Where the test tool can select one case, run only the case you work on, and run the whole file once before you hand over. Run the related test files of a change together in one command when the project's command takes several. Wait for background tests by exit status or PID disappearance. If watching for a final output line, also check that PID so early exits end the wait. Avoid process searches like `pgrep -f` or `ps | grep` that match the waiter itself.
