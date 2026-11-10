# DH-198: Jev review fallbacks on 2026-11-07

Both cited runs are real, and their outcome survives in the backlog ledger. In each run four **disposition** answers (`d<index>`) came back from Jev with a status other than `selected`, while every reference-choice answer (`c<index>`) was selected; the gate therefore routed the whole adjudication to the agent, as documented. Why those four answers were marked for review cannot be recovered: the run directories that held `jev/request.json`, `jev/response.json` and `jev/route.json` are gone, and the Archon records in this workspace now begin more than two hours after the runs. No harness defect and no root cause is established. The recommendation is to keep the fallback and record the response's per-decision status, probability and margin on the next occurrences before deciding whether anything should change.

## The cited runs

| Run | Task | Adjudicated (UTC) | Release | Open findings | Route cause | Recorded dispositions |
|---|---|---|---|---|---|---|
| `190810ac-821f-46ea-83f4-9101a0673b04` | DH-187 | 2026-11-07 17:25:02 | dev-harness-0.12.42 | 6: S1 S2 S3 R1 R2 R3 | `Jev needs review on d1, d3, d4, d5` | S1 rejected, S2 accepted, S3 rejected, R1 (blocker) rejected, R2 accepted, R3 rejected |
| `f5bc8235-00e7-41e0-8420-488c83b5bcc4` | DH-28 | 2026-11-07 19:37:45 | dev-harness-0.12.42 | 5: S1 S2 R1 R2 R3 | `Jev needs review on d0, d1, d2, d3` | all five rejected |

The adjudication receipts are the primary surviving record:

- `receipts/DH-187/20261107T172502291Z-adjudication-d18c93de.json`
- `receipts/DH-28/20261107T193745500Z-adjudication-ba112820.json`

Each receipt names its run, task version, release, `scriptHash`, the source receipts and every recorded disposition. The same run IDs and the raw route causes appear in the retrospective's own filing commit `96bec3dd` on `hb/backlog` ("Improvement DH-198: jev-fallback:jev-needs-review-on-dn-dn-dn-dn", 2026-11-07 20:38:01 +0100, recorded by `hb:retrospective` in the `Hb-Actor` trailer, release dev-harness-0.12.42). The commit's task body lists exactly these two runs and causes, and it was written 16 seconds after the second adjudication was recorded. The current DH-198 task card is that idea after grooming and the merge of DH-186, DH-189, DH-199, DH-200 and DH-202.

Question ids: for each finding at position `i`, `d<i>` is its disposition choice and `c<i>` is the choice of which cited reference best settles it (`components/backlog/lib/jev.mjs:210-221`; the same code at the release's commit is cited below). The route cause names only questions whose status was not `selected`. So the two causes prove that no `c` answer was unselected in either run, and that four `d` answers were.

The finding behind each index is reconstructed, not directly observed. The adjudication receipt's `sources` lists the two grill receipts in order (DH-187: `7dc7fae8` then `e47a20f6`; DH-28: `621b9042` then `7fc9b38e`), open findings are taken from those receipts in receipt order and finding order (`components/backlog/lib/state.mjs:263-277`), and each request question uses the finding's position (`components/backlog/lib/jev.mjs:303`). That gives:

- DH-187: d0=S1, d1=S2, d2=S3, d3=R1, d4=R2, d5=R3; unselected S2, R1, R2, R3.
- DH-28: d0=S1, d1=S2, d2=R1, d3=R2, d4=R3; unselected S1, S2, R1, R2.

The recorded dispositions in each receipt also appear in exactly this finding order, and the receipts' `sources` order matches the grill receipt timestamps. The original `selection.json`, request and response are missing, so an unknown reordering cannot be excluded from a retained file; the reconstruction is consistent with every surviving record.

The recorded dispositions are the **agent's** proposal, written after the fallback and confirmed by the coordinator. They are not Jev's answers and cannot be used to infer what Jev would have decided.

## Available evidence and its limits

Available:

- The two adjudication receipts above, with run, task version, release, script hash, source receipts and dispositions.
- The retrospective's filing commit `96bec3dd`, with the raw causes and the two-run grouping.
- The surrounding draft, grill and recheck receipts for both tasks, which establish the finding sets and the task revisions (see below).
- The exact release is in the repository. Activation commit `4d8b773a` ("Activate dev-harness-0.12.42…", 2026-11-07 11:14 +0100) commits `.harness/active.json` naming `dev-harness-0.12.42` (content `74e93ad2…`, builder revision `ff24fffde2162d0d145cd22eec7d265b2d7f5019`) together with the installed `.harness/bin` and `.archon` sources. The hash that `components/backlog/task.mjs` computes over its own directory, applied to that commit's `.harness/bin`, is `2cd44ab0…` — exactly the `scriptHash` in both receipts. The release's `jev.mjs`, gate, workflow, guide and tests can therefore be read directly: `.harness/bin/lib/jev.mjs` and `.archon/…` at `4d8b773a`, and the tests at its builder revision `ff24fffd`.
- Current `HEAD` source and tests, which contain the same fallback path.

Missing:

- `artifacts/runs/190810ac-…/` and `artifacts/runs/f5bc8235-…/`, and with them `jev/route.json`, `jev/request.json`, `jev/response.json`, `selection.json`, `provenance.json` and every node log. `ls` on both paths says "No such file or directory".
- The Archon records of the runs. `archon workflow runs --json --limit 2000` (pinned Archon 0.14.0 binary) returns 1049 runs, the earliest with `started_at` 2026-11-07T22:02:14Z, and neither cited ID occurs. `archon workflow get <id>` answers "Workflow run not found" for both. `archon workflow artifacts` and `workflow logs` therefore have nothing to read.
- Per-run cost data. `docs/costs.md` has no line for either ID; its per-run table begins at 2026-11-07 22:02 (line 386), and the DH-28 and DH-187 rows in that table come from later retained runs.
- The original `.harness/friction.jsonl` history. The retained file begins at 2026-11-07T22:27:07Z, and none of its Jev entries carries the cause seen here.
- The installed launcher version and thresholds used on 2026-11-07. The copy on this machine (`~/.local/share/jev/jev.py`, file mtime 2026-11-10) computes `needs_review` for a choice when probability < 0.8, margin < 0.15, margin = 0, or the chosen value is a review label (`jev.py:174-200`), but it is three days younger than the runs and is not part of this repository. It cannot establish what marked these answers, or with which model or thresholds.

`hb clean` does not remove run records, artifacts, logs or `.harness/runs.jsonl` (`src/clean.mjs:1-3`), so ordinary cleanup does not explain the loss. The retained Archon state simply begins after the runs. The reason it begins there is outside this investigation.

Consequence: the surviving evidence can establish that Jev returned unselected disposition answers; it cannot establish **why** the service or launcher marked them.

## How a non-selected answer becomes the agent fallback

1. `load-findings` snapshots the open material findings and their receipts into `selection.json` (`components/workflows/.shared/gate.mjs:1006-1040`; 2026-11-07 snapshot has the same step).
2. `jevStep` builds the request (task text plus each finding's source receipt) and calls `askAdjudicationAsync` with `stopOnReview: true` (`gate.mjs:1148`).
3. `adjudicationSteps` packs the findings into requests of at most 96,000 characters, writes `request<N>.json`, and calls the launcher. Exit 2 is still an answer whose decisions need review (`components/backlog/lib/jev.mjs:41-43`); any valid JSON response is parsed whatever the exit code (`jev.mjs:95-105`).
4. The gate writes `response<N>.json` before judging it (`jev.mjs:322`; in the 0.12.42 snapshot, `.harness/bin/lib/jev.mjs:260`). That file held each decision's `status`, `value`, `probability` and `margin` — the evidence now missing.
5. `needsReview` returns every `d<i>` and `c<i>` whose `status !== 'selected'` (`jev.mjs:278-279`; snapshot lines 216-217). The predicate is broader than the status name: any status other than `selected` counts.
6. With `stopOnReview`, a non-empty list returns `{ ok: false, cause: "Jev needs review on …" }` (`jev.mjs:323-324`; snapshot line 262).
7. `jevStep`'s fallback writes `jev/route.json` as `{ route: 'agent', cause, requests }` and prints `agent` (`gate.mjs:1104-1108`; the 0.12.42 snapshot writes the same record at `.archon/workflows/harness/.shared/gate.mjs:538-541` and asks with `stopOnReview: true` at line 559). The workflow's `propose` node runs only when `propose-jev` answered `agent`, and `save-proposal-jev` only when it answered `jev` (`.archon/workflows/harness/harness-adjudicate/harness-adjudicate.yaml:30, 73-75`; snapshot lines 30 and 73). No Jev proposal is written; the agent writes the proposal that is later confirmed.
8. The retrospective then reads `jev/route.json`, normalizes the cause and records a finding (`src/retrospect.mjs:36, 84-92`); repeated runs are filed as one improvement idea with each run and raw cause in the body (`src/retrospect.mjs:279`). That is how DH-198 was created. The detector reports the route, never the probability.

Intended behavior, stated in the guide: "If the launcher … marks any answer `needs_review` … `propose-jev` prints `agent` and the agent's `propose` runs as it does today" (`docs/guide.md:680`; the 0.12.42 snapshot has the same sentence in `.claude/skills/hb-guide/guide.md:509`, and `.agents/skills/hb-guide/guide.md:509`). Tests cover each step:

- mixed selected/unselected statuses (`test/jev.test.mjs:122-125`),
- the whole-run fallback cause, including the `needs-review` stub (`test/jev.test.mjs:232-250`; the builder revision has the same test at line 195; stub statuses at `test/fixtures/jev/stub.mjs:118-121`),
- a decision left unselected in a later request (`test/jev-requests.test.mjs:89-97`),
- `hb task jev-check`, which deliberately does **not** stop (`stopOnReview: false`, `components/backlog/task.mjs:1143`) and prints each answer's status and probability (`task.mjs:1153`; guide `docs/guide.md:682`).

No defect in that path is supported by the evidence. The only supported defect found in the surrounding records is in the retrospective's suggested reproduction: for a `jev-fallback` cause it tells the reader to make the launcher exit 1 (`src/retrospect.mjs:90`), which reproduces a failed call (`Jev failed: …`), not a `needs_review` answer. The stub already supports a deterministic mixed response (`test/fixtures/jev/stub.mjs:114`), and the routing tests above already reproduce the fallback without a live service. That text is a reporting nit, not a cause of these fallbacks.

## What the surviving evidence shows about these two runs

- **All reference choices were selected.** The cause lists only `d` indices, so no `c` question was unselected. A reference-choice problem does not explain these two runs. (DH-186's separate cause, `jev-needs-review-on-cn`, shows that `c`-only fallbacks did occur elsewhere that day; its proposed fix to choice criteria would not by itself have prevented these two.)
- **The dispositions were decided against a newer task revision than the findings.** In both runs the findings were raised against one task version and the adjudication was bound to a later one:

  | Task | Grill version | Draft(s) before adjudication | Adjudication version |
  |---|---|---|---|
  | DH-187 | `89d8e7cd…` (17:03:40Z) | `6a21c2b8` → `0c0efbb9…` | `0c0efbb9…` (17:25:02Z) |
  | DH-28 | `6a61edf1…` (19:13:44Z) | `d048ce64`, `656d8dc0` → `88311846…` | `88311846…` (19:37:45Z) |

  The rechecks at the final version reported no new findings, but the open findings still carried the earlier version's text. The Jev request pairs them with the final task text, and the recorded dispositions repeatedly reason about "the selected revision" versus "the earlier task version" (for example DH-28 S1: "The finding applies to the earlier task version"). That is a genuine judgment situation, not evidence that Jev was wrong.
- **The normalized cause is a shape, not the same decision pattern.** `normalizeCause` replaces every digit with `n` (`src/retrospect.mjs:36`), so DH-187's `d1, d3, d4, d5` and DH-28's `d0, d1, d2, d3` both become `jev-needs-review-on-dn-dn-dn-dn`. The two runs share the shape "four disposition answers unselected", not the same questions. "Repeated" in the task title therefore does not mean an identical request repeated.
- **The same day produced several different shapes.** The merged duplicates record needs-review on `c0` alone (DH-186), `d0, c1` (DH-189), `d1, d2, d3` (DH-199), all six questions (DH-200), and a separate launcher-not-found cause (DH-202). The cited pair is the only two-run grouping with four unselected dispositions, but needs-review was not confined to one request shape that day. No evidence supports a single request-format defect explaining all of them.

## Hypotheses, labelled as such

- **H1 — launcher confidence rule (plausible, unverified).** Jev returned low probability or low margin for those four dispositions, and the launcher marked them `needs_review`. The lost `response.json` would show it directly. The current local launcher's rule is known (above), but its version postdates the runs.
- **H2 — genuine uncertainty from the task revision (plausible, unverified).** The findings describe an older task text; the request asks for dispositions against the newer one. Some answers turned on that difference (the disposition reasons say so). Whether that is what pushed Jev under its confidence bar cannot be shown without the response values.
- **H3 — request evidence or criteria (weakened, not excluded).** The adjudication request gives Jev the task text, finding text, source receipts and citations. For these two runs every reference-choice answer was selected, so the citation choices were not the problem; the disposition questions could still have been poorly framed. No evidence isolates this.
- **H4 — harness routing bug (not supported).** The code path matches the guide and is covered by tests, including mixed statuses and later requests. Nothing in the surviving record contradicts it.
- **H5 — launcher or service defect (not supported, not excluded).** A bad `needs_review` decision by the launcher or service would look the same from the harness. Without the response and launcher version, this cannot be distinguished from H1/H2.

## Recommendation

1. **Keep the fallback unchanged.** It is the documented, tested behavior; weakening it is excluded by this task and unsupported by the evidence.
2. **Collect the missing evidence on the next occurrences.** The gate already writes `jev/response.json` (status, probability, margin per question) before it decides. A small follow-up task should persist a bounded summary of it somewhere that survives the run workspace — for example the improvement task body the retrospective files, or a run-record field — so a later investigation does not depend on run-artifact retention. This is a change to retrospective or run-record behavior and belongs in its own task.
3. **Preview deliberately before an adjudication.** With Jev on, `hb task jev-check <id> --for adjudication --json` prints each answer's status and probability without stopping (`task.mjs:1113-1153`; guide `docs/guide.md:682`). It is read-only but does make a live Jev call, and it does not print margin or guarantee the adjudication's answers will match. Use it only under the coordinator's ordinary authority.
4. **Reassess after a small sample.** With the recorded values for about three needs-review fallbacks, compare each unselected decision's probability and margin with the launcher's threshold. If most sit just under it or on zero-margin ties, the lever is the launcher policy (outside this repository) or the adjudication request; if they sit far below, the answers were genuinely uncertain and the fallback is working as intended. Any threshold change is a launcher change, not a harness change, and needs its own task.
5. **Fix the retrospective's reproduction text separately.** It currently suggests an exit-1 launcher for every Jev fallback (`src/retrospect.mjs:90`); the accurate deterministic reproduction is a valid response with unselected decisions, which the stub and the tests already exercise. This is the DH-189 finding merged into this task and remains open.

No live Jev call, no run and no publication was made for this investigation. The cited runs were not re-run.

## Commands and results

Read-only checks, run from the task worktree unless a path says otherwise:

- `ls artifacts/runs/190810ac* artifacts/runs/f5bc8235*` under the project's `artifacts/runs` → both "No such file or directory".
- `archon workflow runs --json --limit 2000` (pinned 0.14.0 binary) → 1049 runs, earliest `started_at` 2026-11-07T22:02:14.000Z, neither cited ID present.
- `archon workflow get 190810ac-821f-46ea-83f4-9101a0673b04` and `… f5bc8235-00e7-41e0-8420-488c83b5bcc4` → "Workflow run not found" for both.
- Read the two adjudication receipts with Node (`JSON.parse`), printing `run`, `at`, `harness`, `taskVersion`, `sources` and `dispositions`. The printed values are in the tables above.
- `git show 96bec3dd --no-patch` on `hb/backlog` → `Hb-Actor: hb:retrospective` (git author `hb task <hb@localhost>`), date 2026-11-07 20:38:01 +0100, `Hb-Release: dev-harness-0.12.42`, `Hb-Script: 2cd44ab0…`, subject "Improvement DH-198: jev-fallback:jev-needs-review-on-dn-dn-dn-dn". `git show 96bec3dd:'tasks/dh-198 - Jev-fell-back-to-the-agent-jev-needs-review-on-dn-dn-dn-dn.md'` shows the two runs and raw causes.
- Read the draft, grill and recheck receipts for DH-187 and DH-28 with Node. The task versions and times in the revision table are theirs.
- Release match: `git show 4d8b773a:.harness/active.json` names `dev-harness-0.12.42` with builder revision `ff24fffd…`; recomputing the script hash the way `components/backlog/task.mjs:30-41` does (sorted relative file names, each `name\0sha256(latin1 text with CRLF→LF)\n`, then SHA-256 of the join) over `git ls-tree` + `git cat-file` for `4d8b773a:.harness/bin` gave `2cd44ab0…`, the value in both receipts. The same computation over `ff24fffd:components/backlog` gives the same value.
- `git show 4d8b773a:.harness/bin/lib/jev.mjs` and `git show 4d8b773a:.archon/workflows/harness/.shared/gate.mjs` give the snapshot line numbers quoted above; `git show 4d8b773a:.archon/workflows/harness/harness-adjudicate/harness-adjudicate.yaml` has `propose-jev` at `when: "$propose-jev.output == 'agent'"` (line 30) and `save-proposal-jev` at line 73.
- `grep -n '190810ac\|f5bc8235' docs/costs.md` → no matches. The first per-run row is `e0494b46` at 2026-11-07 22:02 (line 386).
- `head -1 .harness/friction.jsonl` (in the main checkout) → first entry `2026-11-07T22:27:07.000Z`.
- `ls /home/user/.archon/workspaces/robertmeisner/hornbook/artifacts/runs/ | grep -E '^190810ac|^f5bc8235'` → no match; 1046 run directories exist.

## Checks

Run one at a time, focused on the traced path:

- `node --test test/jev.test.mjs` → 53 tests, 53 pass, 0 fail (20.7 s).
- `node --test test/jev-requests.test.mjs` → 10 tests, 10 pass, 0 fail (9.9 s).
- `node --test test/retrospect.test.mjs` → 55 tests, 55 pass, 0 fail (6.6 s).

The full `npm test` suite was not run: this is a documentation-only change, and the project instructions say the checks gate runs the configured checks after a complete report; the three files above cover the request, routing and retrospective paths this report traces.

## Verification note

Every repository reference above resolves at `HEAD`; the release references resolve at the activation commit `4d8b773a` or its builder revision `ff24fffd`, as named. Snapshot line numbers are from those commits, not from `HEAD`. All queries were read-only. No credential file, live Jev request, workflow run or publication was touched.
