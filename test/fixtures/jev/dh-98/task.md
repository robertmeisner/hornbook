---
milestone: 'M2 Cheaper and parallel'
priority: medium
id: DH-98
title: 'Jev mode: an optional setting runs the adjudication proposal on Jev, with the agent as fallback, and hb task jev-check advises the coordinator'
status: DONE
created_date: '2026-11-05 09:32'
labels: []
dependencies: []
ordinal: 96
po: 'human:robert'
owner: 'human:robert'
coordinator: 'claude:dh-coordinator'
implementer: 'pool:agents'
baseline: 'hb/task/DH-2'
integration: 'hb/task/DH-2'
environment: 'This Windows machine: Node 24, Git for Windows, the repository''s npm test, the installed Archon for hb validate and for the two scratch harness-adjudicate runs, and the installed Jev launcher run only without --live, which validates a request locally and calls nothing. Every Jev answer comes from a stub launcher.'
paths: ['docs/workflows.md', 'docs/guide.md', 'README.md', 'src/manifest.mjs', 'src/build.mjs', 'src/archon.mjs', 'bin/hb.mjs', 'components/workflows/harness-adjudicate/harness-adjudicate.yaml', 'components/workflows/.shared/gate.mjs', 'components/backlog/lib/jev.mjs', 'components/backlog/task.mjs', 'components/delivery/skills/hb-delivery/SKILL.md', 'test/jev.test.mjs', 'test/jev-build.test.mjs', 'test/fixtures/jev/', 'test/workflows-doc.test.mjs']
permissions: 'Local remote push only. No live Jev call: tests and the scratch runs use a stub launcher named by HB_JEV_LAUNCHER, and the installed launcher may run only without --live. The installed Archon may run hb validate and, in one scratch git project under the system temp folder with its own local remote, two harness-adjudicate runs; the fallback run calls that project''s propose model once, on one finding. Nothing touches this project''s ledger or origin.'
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Some workflow steps use a full AI agent only to pick one answer from a few, such as whether a review finding should be accepted, rejected or deferred. Jev, a typed decision service already set up on Robert's computer, makes that kind of judgment faster and more cheaply. This task adds an optional project setting: when it is on, those steps ask Jev first and fall back to the agent whenever Jev is unsure or unavailable. It also gives the coordinator a read-only command that asks Jev for a second opinion before confirming an adjudication or an acceptance.

Robert, 2026-11-05: "Jev could be option in config if enabled its used where it makes sense instead of agents". DH-99 turns the setting on in dev-harness and measures it.

Rule: Jev replaces a step when its output is only choices, yes/no answers or scores over evidence it is handed, plus references to that evidence, and no later step needs prose it writes. Jev reads only what the request carries and returns, per question, a status (`selected`, `needs_review` or `scored`), a value, a probability and a margin; the shared launcher exits 2 when any answer needs review and 1 on any failure.

Outcome:
1. docs/workflows.md records the inventory under that rule before any code. Expected result: only `harness-adjudicate.propose` and the coordinator's two reading checks qualify; the drafter, Grill reviewers, synthesizer, planner, design reviewer, implementer, code reviewer and fixer write prose that later steps read, so they stay agents.
2. harness.json takes an optional `"jev": true`, off by default. When it is on, harness-adjudicate gets a script step `propose-jev` that asks Jev for every open finding in one request and turns the answers into the same proposal the agent writes. If Jev cannot answer cleanly, the agent `propose` step runs as today. The run shows which path ran.
3. Gates stay deterministic and never read a Jev probability; the coordinator still confirms every proposal by its digest.
4. `hb task jev-check <id> --for adjudication|acceptance` prints Jev's answer per finding or acceptance criterion with the reference it cites. It advises and writes nothing.
5. The guide and README say what is sent to Jev, so a project can decide whether that data may leave the machine.
6. Every request names the `jev-latest` alias, so each call uses the newest stable Jev; nothing pins a Jev model, and the model version each result reports is kept with the run evidence (Robert, 2026-11-05: "uzywaj najnowszej wersji jev"). `jev-check --for acceptance` also takes screenshots, such as a UI the task built, and then asks through the launcher's `decide-images` route (Robert: "it allows to asses images too").
<!-- SECTION:DESCRIPTION:END -->

## Scope

<!-- SECTION:HB_SCOPE:BEGIN -->
- Inventory table and its doc test in docs/workflows.md.
- The `jev` setting in harness.json: validation, rendering of harness-adjudicate, and `.shared/jev.json` in the release.
- A shared module, components/backlog/lib/jev.mjs, used by gate.mjs and task.mjs: launcher lookup, the call, request builders for adjudication and acceptance, and answer conversion.
- The `propose-jev` node and `gate.mjs jev-adjudicate`, with the fallback to `propose`.
- The route line in `hb run --check` for adjudicate runs.
- `hb task jev-check`, read only, with `--image` for acceptance.
- Tests with a stub launcher that enforces Jev's request rules, the two scratch runs at verify, and docs: docs/workflows.md, docs/guide.md, README.md and one sentence each in steps 3 and 10 of the hb-delivery skill.
<!-- SECTION:HB_SCOPE:END -->

## Excluded

<!-- SECTION:HB_EXCLUDED:BEGIN -->
- Turning Jev on in dev-harness and the trial: DH-99.
- Storing, copying or reading the Jev key; the shared launcher holds it.
- Any gate, receipt or stage that depends on a Jev answer or probability.
- Jev for harness-groom, harness-task or harness-selftest steps; routing tasks to model sets.
- Images in `propose-jev` and in adjudication checks; recording screenshots on the ledger.
- Machines without the shared launcher, which keep the agent step; live Jev calls anywhere in this task.
<!-- SECTION:HB_EXCLUDED:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 docs/workflows.md has a "Jev mode" section whose inventory table has one row per model node of harness-groom, harness-task and harness-adjudicate and one per coordinator check (adjudication, acceptance), each with its output, Jev or agent, and the reason; only `harness-adjudicate.propose` and the two checks say Jev. test/workflows-doc.test.mjs fails when a model node has no row.
- [ ] #2 harness.json accepts `"jev": true` or `false`, inherited from an `extends` profile unless the project sets it; any other value fails the build with `harness.json: jev must be true or false`.
- [ ] #3 No rendered workflow contains a `#hb-jev` or `#hb-nojev` line. With `jev` absent or false, harness-adjudicate has no `propose-jev` node, its `propose` depends on `load` as now, and the release has no `.shared/jev.json`.
- [ ] #4 With `jev` true, the release has `.shared/jev.json`, harness-groom and harness-task equal the off build, and `hb validate <release>` passes. In a scratch project on that release with one open should task finding, `hb run harness-adjudicate --task <id>` passes twice: with a stub that answers cleanly, the run record shows `propose-jev` output `jev`, `propose` skipped and a proposal whose reason names Jev; with a stub that exits 1, `propose-jev` output `agent`, `propose` completed and the agent's proposal saved. Both runs show `save-proposal` and `final-gate` completed, and `hb run --check` prints the matching `proposed by:` line.
- [ ] #5 `propose-jev` makes one call `node <launcher> decide <abs request> --live` with `"model": "jev-latest"`, asking per open finding a Choice of accepted, rejected or deferred and a Choice of the reference to cite among candidates: the task file and source receipt under `evidence/`, and `<head>:<path>` for each file a code finding names. It writes `jev/request.json`, `jev/response.json` and `jev/route.json` and prints only `jev` or `agent` on stdout.
- [ ] #6 On the Jev path the saved `proposal.json` lists each finding once with Jev's disposition, the chosen reference as its only evidence and a reason naming Jev, the returned model, probability and margin; it passes the same save-adjudication checks as an agent proposal. `route.json` records the returned model.
- [ ] #7 `propose-jev` prints `agent`, with the cause in `route.json`, when the launcher file is missing, exits 1, prints no JSON or exceeds 120 s; exits 2 or any decision is `needs_review`; a code finding names no file present at its head; the request exceeds 200,000 characters; or the converted proposal fails the proposal checks. One test per cause.
- [ ] #8 No gate reads `jev/` files: final-gate and check-adjudication are unchanged, and `hb run --check <run> --digest <sha256>` confirms a Jev-path proposal exactly as an agent one.
- [ ] #9 `hb run --check <run>` on an adjudicate run with `jev/route.json` prints `proposed by: jev <model>` or `proposed by: agent (<cause>)` on stderr; stdout is still exactly the proposal bytes.
- [ ] #10 `hb task jev-check <id> --for adjudication [--subject task|code]` prints `Jev <model>`, then `<receipt>#<finding>: <disposition> (<status> p=<probability>) cites <reference>` per open material finding; `--for acceptance` prints `#<n>: met|not met (<status> p=<probability>) cites <reference>` per acceptance criterion, judged over the task file and its valid verify, review and recheck receipts; `--json` gives the same data. It exits 0 when Jev answered, `needs_review` included.
- [ ] #11 `--for acceptance --image <file>` (repeatable, PNG or JPEG) sends the images as assets through `decide-images`, and an image can be cited by its path; any other file type, or `--image` with `--for adjudication`, is refused with `task: --image takes PNG or JPEG files for --for acceptance`.
- [ ] #12 jev-check leaves the ledger tip and backlog/ unchanged; without `.shared/jev.json` in the active release it refuses with `task: Jev is off in this project; set "jev": true in harness.json`; acceptance without a verify receipt refuses with `task: <id> has no verify receipt to check`; a missing or failing launcher, a timeout or an over-limit request exits 1 with `task: Jev call failed: <cause>`.
- [ ] #13 The launcher is HB_JEV_LAUNCHER when set, else `<LOCALAPPDATA>/Jev/bin/jev.mjs`; every request names `jev-latest` and no other Jev model appears in the harness; no file the harness writes contains a key; the tests use only a stub launcher.
- [ ] #14 The stub launcher exits 1 with `{"error":"Request failed validation or transport"}`, as the installed one does, on arguments or a request that break the installed validators' rules listed in the Implementation Notes, with one test per rule. Tests assert the full request for an adjudication with a task and a code finding and for an acceptance check with an image: question IDs, Choice labels, the finding, receipt and file texts in state, and each asset id named in state. The installed launcher without `--live` prints `"status":"dry_run"` for every request the tests kept and for the scratch Jev run's `jev/request.json`.
- [ ] #15 docs/guide.md and README.md describe the setting, the fallback, jev-check, and what is sent to Jev: task file text, finding texts, their source receipts, the files a code finding names at its head, for acceptance the verify, review and recheck receipts, and any `--image` file. The harness-adjudicate section of docs/workflows.md covers `propose-jev` in its node table, its route, the skipped `propose` node and the extra artifacts; the doc test reads `#hb-jev ` lines as nodes.
- [ ] #16 `npm test` passes.
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 The first commit on the task branch changes only docs/workflows.md (the inventory) and test/workflows-doc.test.mjs.
- [ ] #2 New and changed tests follow the hb-testing skill; the stub launcher covers success, exit 1, exit 2, no JSON, timeout, a `decide-images` call and each refused rule.
- [ ] #3 Independent review of the whole change is recorded and its material findings are adjudicated.
- [ ] #4 The integrated head passes `npm test`, and the verify receipt records the `hb validate` result for a release built with `jev` true, both scratch runs' node states and outputs (#4) and the dry validations (#14).
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Write the inventory table in docs/workflows.md and commit it with the test change alone. test/workflows-doc.test.mjs: strip a leading `#hb-jev ` or `#hb-nojev ` marker before `yamlNodes` parses a line; every node it reads as `model` in the three workflows needs an inventory row.
2. src/manifest.mjs: `validate` refuses a non-boolean `jev`; the spread in `loadManifest` already lets a project override a profile.
3. src/build.mjs: in `renderWorkflows`, before `applyModels` and `expandRounds`, keep lines marked `#hb-jev ` and drop lines marked `#hb-nojev ` when `jev` is true, the reverse otherwise, as `#hb-claude` does. With `jev` true, write `archon/harness/.shared/jev.json` (`{"enabled":true}`) before `coreDigest` runs.
4. harness-adjudicate.yaml: add the `#hb-jev` bash node `propose-jev` after `load` (`gate.mjs jev-adjudicate "$ARTIFACTS_DIR"`); give `propose` `#hb-jev` lines `depends_on: [propose-jev]` and `when: "$propose-jev.output == 'agent'"` beside its `#hb-nojev` `depends_on: [load]`; give `save-proposal` a Jev variant on `[propose-jev, propose]` with `trigger_rule: all_done` that reads `jev/route.json` and pipes `jev/output.json` or `$propose.output` into `save-adjudication`. If Archon fails on a skipped node's output, the scratch runs (step 12) show it and the variant changes until both pass.
5. components/backlog/lib/jev.mjs: `launcher(env)`; `callJev(route, requestFile, env)` spawns `node <launcher> decide|decide-images <file> --live` with a 120 s timeout, treats exit 2 with JSON as an answer, and returns `{model, decisions}` or a cause; `adjudicationRequest` builds state (goal, task text, findings, receipt texts, named files) and questions `d<i>` (`choice` accepted/rejected/deferred, described as in the `propose` prompt) and `c<i>` (`choice` over candidate references); `acceptanceRequest` builds `noul` `m<n>` and `choice` `c<n>` per criterion, images as assets `image-<k>` named in an object state; `toProposalOutput` builds the `{findings}` the agent would return. The 200,000-character limit counts the request without image data.
6. A code finding's files are the paths from `git ls-tree -r --name-only <head>` that occur in its text as whole tokens, optionally followed by `:<line>`; each is read with `git show <head>:<path>`.
7. gate.mjs `jev-adjudicate`: read `selection.json` and the evidence, build and save the request, call, save the response, convert, run `buildProposal`, `checkProposal` and `evidenceProblems`, write `jev/output.json` and `jev/route.json`, print `jev` or `agent`. Diagnostics go to stderr; it catches every error and never fails the run.
8. src/archon.mjs and bin/hb.mjs: `inspectProposal` reads `jev/route.json` when present; the CLI prints the `proposed by:` line on stderr.
9. task.mjs `jev-check`: refuse when `.archon/workflows/harness/.shared/jev.json` is absent; reuse the `findings` selection for adjudication and `countedReceipts(...).valid` for acceptance; cite ledger files as `<ledger>:<path>` and code as `<head>:<path>`; write the request to a temporary file and remove it; add the command to HELP.
10. Tests: test/fixtures/jev/ holds a stub launcher that checks its arguments and request against the Notes' rules and refuses as the real one does, copies each accepted request to the folder HB_JEV_STUB_KEEP names, and answers from a fixture chosen by an environment variable; plus a 280 × 280 PNG. test/jev.test.mjs covers #5 to #14, test/jev-build.test.mjs the build parts of #2 to #4.
11. Docs: a "Jev mode" subsection in the guide's "Making it yours", a README paragraph, the adjudicate changes in docs/workflows.md, and one advisory sentence each in hb-delivery steps 3 (Adjudicate) and 10 (Acceptance).
12. Verify: with the task head's bin/hb.mjs, make a scratch git project under the system temp folder (`hb init --local-remote`, `"jev": true`, `hb apply`, `hb tools`, `hb task init`), add a task, record a grill receipt with one should finding, and run harness-adjudicate with HB_JEV_LAUNCHER set to the stub, answering cleanly and then exiting 1. Run `npm test -- test/jev.test.mjs` with HB_JEV_STUB_KEEP set, then the installed launcher without `--live` on each kept request and the Jev run's `jev/request.json`. Record all results in the verify receipt.
<!-- SECTION:PLAN:END -->

## Open Questions

<!-- SECTION:HB_QUESTIONS:BEGIN -->
- [x] material: owner: To prove that both routes of the changed adjudication workflow really run (review finding F1), the verify step runs it twice in a throwaway scratch project. In the second run Jev is made to fail on purpose, so the normal AI agent step proposes instead, and that calls the scratch project's configured AI model once, on one short finding. Everything else in the check is free and touches neither this project's backlog nor Jev. If you allow it, the check runs as written in AC #4. If not, the second run swaps the agent step for a fixed script stand-in: that proves the wiring, but not that the agent step is still reached and saved. May the verify step spend that one model call? Recommendation: yes; it costs about one small adjudication. Answer (coordinator as owner delegate, 2026-11-05, under Robert's standing approval for normal run spend): yes, one model call on one short finding is allowed, as AC #4 is written.
<!-- SECTION:HB_QUESTIONS:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Jev facts read on 2026-11-05: C:/Users/<user>/AppData/Local/Jev/README.md, config.json, bin/jev.mjs, bin/text-entry.py, bin/image-entry.mjs, bin/images.mjs and the jev-skill package's jev.py (`validate_request`, `build_report`). config.json selects `jev-latest` for text and images; the entries accept a request `model` of `jev-latest` and replace it with the configured model, and the result's `model` is the resolved version (at least jev-1.14.0). Choice takes 2 to 255 labels; `needs_review` when probability < 0.8 or margin < 0.15; Noul is `selected` when max(p, 1-p) >= 0.8. A successful call prints `{mode, transport, model, jev_called, decisions: {<id>: {status, value, probability, margin}}}`; any failure prints `{"error":"Request failed validation or transport"}` and exits 1. Without `--live` the launcher validates locally, prints `{"status":"dry_run","jev_called":false,...}` and needs no key.

Rules the stub enforces (from those validators):
- Arguments: exactly `decide|decide-images <absolute path>` plus optional `--live`.
- Text request: only `model`, `state`, `questions`; `model` one of jev-latest, jev-1.14.0, jev-1.13.0, typesafe/jev-1.13 (the harness always sends jev-latest); `state` a string, object or array; `questions` a non-empty object keyed by non-empty ids; each question only `type`, `instructions`, `criteria`; `type` lowercase `choice`, `noul` or `score`; non-empty `instructions`; `choice` criteria an object of 2 to 255 non-empty labels whose descriptions are text, objects, arrays or null; `noul` criteria absent or exactly `true` and `false`; finite JSON values.
- Image request: the same plus `assets`; `state` a string or object, never an array; `assets` a non-empty object; every asset id occurs in a string of state, instructions or criteria and is at most 1,024 bytes; each asset is `{type: "image" (optional), format: png|jpg|jpeg, data_base64}` in canonical base64, at most 16 MiB, sides 280 to 1568 px; the whole body at most 32 MiB.

Archon `when` on a bash node's output is already used by the unrolled rounds (`$<cycle>-check-r<n>.output == 'open'`), and `checkGateRules` requires `trigger_rule: all_done` on final-gate, which it already has. `hb run` passes its environment to Archon (`archonEnv` spreads `process.env`), so HB_JEV_LAUNCHER reaches the bash nodes; `verifyRun` records every node's state and output preview in the run record, which is the evidence AC #4 reads. The launcher path is resolved at run time, not baked into the release, so release content is the same on every machine; if Archon's bash nodes do not inherit LOCALAPPDATA, the step falls back with the cause "launcher missing" and DH-99 will show it.

Draft round of 2026-11-05: the earlier Excluded line on images contradicted Description item 6 and Robert's words; images are now in scope for `jev-check --for acceptance` only, passed with `--image`, because the harness records no screenshots of its own. Step 9 of hb-delivery is Verify, so the acceptance sentence goes in step 10. The open finding R1 of receipts/DH-98/20261105T094800911Z-grill-7a47a981.json concerns a split parent; this version is not split, so it no longer applies.

Draft round 2: F1 (S1, R1): AC #4's rendered-node shape checks are replaced by two real runs in a scratch project, one per route, with the authority named in permissions and its one model call put to the owner. F2 (R2): the stub now enforces the installed validators' rules (listed above), the tests assert full requests, and the installed launcher's free dry validation checks the kept requests (AC #14).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
<!-- SECTION:FINAL_SUMMARY:END -->
