# Changelog

Notable changes, newest first. The project has no release tags yet, so each entry names the commit that activated or added the change (`git show <commit>`). Versions are the builder's own (`hb --version`). Changes after the newest entry are in the commit history.

## 0.12.143 - 2026-11-14 (577ac09c9)

- The test suite reporter is repaired; first-run fixes.

## 0.12.142 - 2026-11-14 (acf0ace01)

- A repaired notice for old names, a Claude configuration folder fix, a quick tier of checks, and the licence holder.

## 0.12.141 - 2026-11-14 (3d8786a9d)

- Review coverage, a ledger lookup repair and first-run fixes.

## 0.12.138 - 2026-11-14 (644a0f210)

- Repairs to the check setup and to the Claude configuration.

## 0.12.120 - 2026-11-12 (3ed872bf4)

- Checking a finished run again never turns its verdict into blocked.
- `hb upgrade` builds a new release when only `hb` itself changed.

## 0.12.110 - 2026-11-11 (8e7f0eb1a)

- Several tasks per integration (`hb lane`), `hb pump`, closing tasks, goal fit, the coordinator skill and focused test runs.

## 0.12.94 - 2026-11-10 (1eeeb44bc)

- `hb clean` works with a hosted origin, `hb apply` fails honestly, and a project can add its own workflow skill.

## 0.12.83 - 2026-11-09 (072be7dac)

- Implementation retries are bounded.

## 0.12.70 - 2026-11-09 (37284b185)

- Grooming refuses task defects, and checks run after each fix.

## 0.12.55 - 2026-11-08 (4a6cae13c)

- Reviews block only on blockers and converge; a fix may decline a finding; items that need the coordinator stop the implement step.

## 0.12.51 - 2026-11-08 (b8f91c6d6)

- The repair-evidence gate applies only to new acceptances, with a batch of fixes to the backlog, the apply setup and the review gates.

## Earlier - 2026-11-02 to 2026-11-03

- 2026-11-03 (b834a201a): recurring workflows, host-side receipts and the `hb-delivery` skill.
- 2026-11-02 (7cfe21851): the first activated harness, 0.1.0, and a fix to unpacking tools on Windows.
- 2026-11-02 (39ed25ff6): the harness builder core, its components and tests.
