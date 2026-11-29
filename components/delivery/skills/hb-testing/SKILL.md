---
name: hb-testing
description: Write and design fast, focused automated tests that prove the change and keep every build quick. Use whenever you write, change or review tests.
---

# Writing tests

- Test behavior named by acceptance criteria. Reviewers map tests to criteria.
- A new test must fail without your change. For a defect, write the test that reproduces it before the fix and see it fail on unchanged code for the defect itself. If no test can show the defect, say why. Run the new test with only non-test changes reverted in a scratch commit or separate worktree without stashing in a shared checkout.
- Keep each new or changed test file within the time budget the project documents (under one minute per file otherwise). Minimize added check time.
- Build costly fixtures once per file and copy them, and keep every temporary file under the project's one test temporary folder and remove it at the end.
- A test, probe or scratch run starting Archon sets `ARCHON_HOME` to a new folder under the project's test temporary folder, never the person's Archon home. If a probe needs a provider plugin, run `archon provider add` in that folder, and remove the folder at the end. A project may pin two Archon engines side by side: the baseline `0.14.0` keeps that `ARCHON_HOME`, and another pinned engine uses `<base>/hornbook-engines/<version>`, so a test that exercises both puts each engine and its receipts in its own home and never points one engine's binary at the other's home. A real-engine rehearsal is opt-in and model-free, reads checksum-verified binaries from the runner's source store, and keeps every home under the test temporary folder.
- Call code in-process. Start real processes, repositories, remotes or CLIs only in the few end-to-end tests that need them.
- Split test files by concern. Share no state between files.
- Name each test file the way the project's own test command expects. Give fixtures and helpers a name that command does not run.
- No network, sleeps or wall-clock time. Inject clocks and fakes.
- Never weaken, skip or delete a test to make a change pass. If a test is wrong, say why in the commit.
- Run nearest tests while working and the full suite once before handoff unless a later step of your workflow runs it.
