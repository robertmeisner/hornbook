---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

- Test behavior named in the acceptance criteria. Tests of internals break on refactors.
- A new test must fail without your change. Run it once with only non-test changes reverted, in a scratch commit or separate worktree. Never stash in a shared checkout.
- Keep each new or changed test file within the time budget the project documents (under one minute per file otherwise). Minimize added check time.
- Build costly fixtures once per file and copy them, and keep every temporary file under the project's one test temporary folder and remove it at the end.
- A test, probe or scratch run starting Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder. Never use the person's Archon home. Run `archon provider add` there if a probe needs a plugin. Remove that folder at the end.
- Call code in-process. Start real processes, repositories, remotes or CLIs only in the few end-to-end tests that need them.
- Split test files by concern and share no state between files. They run in parallel.
- Name each test file the way the project's own test command expects. Give fixtures and helpers a name that command does not run.
- No network, sleeps or wall-clock time. Inject clocks and fakes.
- Never weaken, skip or delete a test to make a change pass. If a test is wrong, say why in the commit.
- Run nearest tests while working and the full suite once before handoff unless a later workflow step runs it.
