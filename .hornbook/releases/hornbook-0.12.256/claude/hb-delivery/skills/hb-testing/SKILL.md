---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

- Test the behaviour the acceptance criteria name: reviewers map tests to criteria, and tests of internals break on every refactor.
- A new test must fail without your change; run it once with only the non-test change reverted, in a scratch commit or a separate worktree and never by stashing in a shared checkout: a test that passes either way proves nothing.
- Keep each new or changed test file within the time budget the project documents, or under one minute per file where it documents none, and add as little time to each check as you can: every build waits for the slowest file.
- Build expensive fixtures once per file and copy them; keep every temporary file under the project's one test temporary folder and remove it at the end: repeated setup dominates run time, and stray folders slow virus scans and fill disks.
- A test, probe or scratch run that starts Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home: a project Archon registers stays in its home and shows in the Archon Web UI, so a leftover has to be removed by hand. When a probe needs a provider plugin, run `archon provider add` in that folder, and remove the folder at the end.
- Call code in the test process; start real processes, repositories, remotes or CLIs only in the few end-to-end tests that need them: starting a process costs a tenth of a second to a second on Windows.
- Split test files by concern and share no state between files: the runner runs files in parallel, and shared state makes results depend on order.
- Name each test file the way the project's own test command expects, and give a fixture or helper module a name that command does not run: the command runs only the files it matches, so a misnamed test is skipped without a word and a helper named like a test runs as one.
- No network, sleeps or wall-clock time; pass in clocks and fakes: they make tests slow and flaky.
- Never weaken, skip or delete a test to make a change pass; if a test is wrong, say why in the commit: a weakened test hides the regression it was written to catch.
- Run the tests nearest your change while you work, and the full suite once before you hand the change over, unless a later step of your workflow runs it: the full run is slow and needed only once.
