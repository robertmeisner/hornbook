# DH-2170: rejections for a test failing after the merge with main

Most of the 22 owner rejections in DH-2170's table failed on the build's own tree, in a test its checks did not run. Only one failed because of a rule already on main at the build's last stop check, and six failed on a test or file that reached main later. Today's quick tier would catch 8 of them in the build's own checks. The new main trial adds one, plus the second test of DH-1677.

## Classes and columns

- **a**: the failing rule or file was on main before the build's last stop check, and not in the build's tree.
- **b**: it reached main after that stop check, including from a task in the same lane.
- **c**: the failing test was in the build's own tree, which already failed it, but the build's checks did not run it.
- **d**: not a merge failure.

Other columns:

- **Release** and the stop-check time come from the last run receipt before the rejection (`receipts/<id>/*-run-*.json` on `hb/backlog`: `release`, `at`, `head`).
- **Quick then** says whether the failing test was in the quick tier of main at that stop check.
- **DH-1778** says whether the build's own checks, with today's quick tier, would have failed it on the build head. That quick tier is DH-1778's tree-wide rules plus the later additions of DH-1819, DH-1850 and DH-1976.
- **Trial** says whether today's quick tier fails the test on the head merged with main as it stood at the stop check. A conflicting merge means the trial is skipped.
- **Evidence** names the commit and time (UTC) at which the rule or failing file reached main, along with the replay result.

## Rejections

| Task | Rejected | Failing test | Release | Class | Quick then | DH-1778 | Trial | Evidence |
|---|---|---|---|---|---|---|---|---|
| DH-1552 | 12-09 01:23 | backlog-documents | 0.12.396 | c | no | no | no | rule 81082af30a 11-30 09:14; head fails (runs.md:404, 407) |
| DH-1561 | 12-09 05:20 | backlog-documents | 0.12.397 | c | no | no | no | rule 81082af30a 11-30 09:14; head fails (local-remote.md:5) |
| DH-1701 | 12-10 00:31 | workflow-about-shipped | 0.12.402 | c | no | yes | yes | 200-character rule (DH-1422) a50f644c81 12-03 05:50; head fails |
| DH-1776 | 12-10 05:05 | workflow-about-shipped | 0.12.412 | c | no | yes | yes | 400-character rule (DH-1422) a50f644c81 12-03 05:50; head fails |
| DH-1674 | 12-10 05:42 | hornbook-state-folder | 0.12.397 | c | no | yes | yes | rule be5d3561e9 11-28 18:46, in quick since DH-1778 c0b0c80b17 12-10 06:06; head fails |
| DH-1793 | 12-10 09:57 | ui-responsive | 0.12.414 | c | no | yes | no | font floor dc26e345b7 12-09 19:29; head fails; merge conflicts |
| DH-1737 | 12-10 10:46 | ui-own-runs | 0.12.414 | b | no | no | no | DH-1693 ce19951234 12-10 09:29, after the stop check (08:56) |
| DH-1807 | 12-10 13:00 | dh-776-node-policy | 0.12.415 | c | no | yes | yes | cap 5de2f19b6f 12-10 09:55; head fails (29,721) |
| DH-1677 | 12-10 16:25 | guide-links | 0.12.415 | b | no | no | no | runs.md reached 600 lines at 259e0b908b 12-10 14:38, after the stop check (11:25); second test workflow-about-plain (DH-1689 4e3a1e6afe 12-10 09:29) is class a, trial yes |
| DH-1752 | 12-10 17:43 | ui-responsive | 0.12.417 | c | no | yes | yes | font floor dc26e345b7 12-09 19:29; head fails (setup 11px) |
| DH-1742 | 12-10 22:46 | guide-index | 0.12.412 | b | no | no | no | 300-character rule f12ed8f1a2 12-10 18:38, after the stop check (04:08) |
| DH-1757 | 12-10 22:47 | guide-index | 0.12.414 | b | no | no | no | 300-character rule f12ed8f1a2 12-10 18:38, after the stop check (08:43) |
| DH-1864 | 12-11 02:22 | legacy-integration-sync | 0.12.422 | c | no | no | no | test afc127ffdc 11-20 20:46; head fails |
| DH-1880 | 12-11 02:49 | ui-shared-parts | 0.12.422 | b | no | no | no | ui-overview-tracks.mjs (DH-1779) 1762019037 12-11 02:26, after the stop check (02:20) |
| DH-1880 | 12-11 03:26 | ui-shared-parts | 0.12.422 | a | no | no | yes | ui-board.mjs (DH-1840) 9d4f01bdc8 12-11 02:50, before the stop check (02:57); head passes, merge fails |
| DH-1837 | 12-11 04:42 | ui-shared-parts | 0.12.422 | b | no | no | no | test (DH-1880) eaf26f53c0 12-11 04:25, after the stop check (02:08) |
| DH-1943 | 12-11 22:00 | ui-theme | 0.12.431 | c | no | yes | no | rule 31b835fb02 12-11 18:59; head fails; merge conflicts |
| DH-1945 | 12-11 23:11 | ui-view-styles | 0.12.433 | c | no | yes | yes | rule 00d17708bb 12-11 19:23; head fails |
| DH-2028 | 12-13 00:51 | backlog-overlap | 0.12.457 | c | no | no | no | test da78e88f11 11-29 23:37; head fails |
| DH-2033 | 12-13 04:03 | ui-run-header | 0.12.462 | c | no | no | no | test 012c10b9ba 12-11 07:22; head fails |
| DH-2080 | 12-13 07:51 | backlog-overlap | 0.12.474 | c | no | no | no | test 8888b8d3c9 12-13 01:56; head fails |
| DH-2126 | 12-13 19:32 | dh-1432-central-files | 0.12.496 | c | no | no | no | test fe7ee8ff51 12-10 13:44; head fails |

Every release is `hornbook-0.12.x`. No value was missing from the receipts, so no row says unknown.

## Counts

- a, on main before the last stop check: 1 (DH-1880 03:26), plus DH-1677's second test.
- b, landed after it, same lane included: 6 (DH-1737, DH-1677, DH-1742, DH-1757, DH-1880 02:49, DH-1837).
- c, in the build's own tree but not run by its checks: 15.
- d, not a merge failure: 0.
- DH-1778's build checks (today's quick tier): 8 yes, 14 no.
- The trial: 7 yes. The build's own checks already catch six of those, so the trial alone catches 1, plus DH-1677's second test.

The estimate in the task notes was about a third class a and a third same-lane, and this measurement does not support it. Most rejections were class c, in tests that still sit outside the quick tier: backlog-documents, backlog-overlap, ui-run-header, ui-own-runs, legacy-integration-sync and dh-1432-central-files. The changed tier selects a test from the paths a change touches, so this points at the changed tier's selection rules more than at the merge.

## Method

The measurement used read-only git and ran no provider.

1. Fetch the ledger and main: `git fetch origin +refs/heads/hb/backlog:refs/remotes/origin/hb/backlog +refs/heads/main:refs/remotes/origin/main`.
2. For each row, read the owner decision with `outcome: reject` nearest the table's time, and the last run receipt before it: `git ls-tree --name-only origin/hb/backlog:receipts/<id>` and `git show origin/hb/backlog:receipts/<id>/<file>`.
3. For the main tip at the stop check and at the rejection: `git rev-list -1 --first-parent --before=<time> origin/main`.
4. For the last commit that touched the test, and the first-parent commit of main that contains it: `git log origin/main -1 --before=<time> -- test/<name>.test.mjs`, then a binary search with `git merge-base --is-ancestor`. Where a rejection names another file or task, its `Integrate DH-<n>` commit from `git log --first-parent --grep` is used instead.
5. For quick-tier membership: the `QUICK_NAMES` and `SCANS` lists of `test/run-suite.mjs`, plus `test/scan/`, read with `git show <rev>:test/run-suite.mjs`.
6. For the replay: the failing test file was run with `node --test`, with the `HB_*` variables removed, on three trees. Each tree was exported with `git archive` into a scratch folder.
   - the build head;
   - `git merge-tree --write-tree` of the head with main at the stop check;
   - the same merge with main at the rejection.

   Each failure was checked against the assertion named in the rejection reason. On 2026-12-15 every replay ran in 0 to 14 s, at a load of about 12.
