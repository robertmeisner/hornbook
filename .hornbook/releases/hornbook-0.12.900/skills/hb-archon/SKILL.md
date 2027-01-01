---
name: hb-archon
description: Create, change or validate harness workflows (the Archon YAML in a workflows component) for the pinned Archon 0.21.2. Use whenever you create, change or validate a harness workflow, or add a project's own workflows component.
---

# hb-archon: building harness workflows

The pinned version is Archon **0.21.2** (tag `v0.21.2`): <https://github.com/coleam00/Archon/tree/v0.21.2>. Historical observations below identify the version tested, which may be 0.14.0 where the text says so. Deeper paths in that repository's documentation were not checked offline; do not cite them as settled. What 0.21 refuses in a workflow that 0.20 accepted: <https://archon.diy/upgrading/0-21/>.

Every claim below carries one tag:

- **enforced**: `hb build` (`src/build.mjs`), the in-run gate (`.shared/gate.mjs`) or `hb run` (`src/run-prepare.mjs`, `src/run-preflight.mjs`) refuses the violation;
- **recorded**: a recorded run, a reproduction in `docs/upstream/DH-9/evidence.md`, or the local Archon 0.13.2 validator or `--help` output shows it;
- **convention**: every current workflow does it, nothing checks it;
- **unverified**: none of those sources settles it; the mark names what was checked.

Long excerpts are in [examples.md](examples.md), copied from `components/workflows/`, `src/build.mjs` and `src/models.mjs`. Paths below are relative to the harness source; in an installed project the workflows live in `.archon/workflows/hornbook/`.

## Node types

The harness uses three Archon node types (the 0.13.2 validator also accepts `command`, `loop_group`, `approval`, `wait`, `cancel`, `script`, `include` and `workflow`; recorded: validator error "must have either 'command', 'prompt', 'bash', 'loop', …"):

- `prompt`: a model step, for example `plan` in `hornbook-task.yaml`. `hb build` requires every non-loop prompt node to declare `context: fresh` or `context: { resume: <node> }`, and a read-only node (`mutates_checkout: false`) to start fresh or resume its own previous round (enforced: `checkSessionRules`).
- `bash`: a fixed script, for example `provenance` and every `# hb:gate` node.
- `loop`: exactly one, `implement` in `hornbook-task.yaml`, with a configurable `max_iterations` and an `until_bash` stop check (see examples.md). Loop nodes ignore `systemPrompt`, so the implement prompt (and each fix prompt, where a `systemPrompt` would break the resumed session's cache) holds the node core as text through `{{policy-core}}` (`nodeCore` and `inlinePolicyCore` in `src/build.mjs`: every policy rule except the twelve that are only for sessions, the `policy.append` lines and a closing paragraph), while the other AI nodes get the same text as `systemPrompt: {{policy}}`; Archon 0.13.2 ignores `maxBudgetUsd` on them (`capSteps` comment).

`hb_rounds` is not an Archon type. It is a harness block that `expandRounds` unrolls into ordinary nodes, so each round is visible in the graph:

- inner node `<id>` becomes `<id>-r1` … `<id>-rN`;
- after each round a `<cycle>-check-rN` bash node (`trigger_rule: all_done`) prints `settled` or `open` from `until_bash`;
- a later round's first node waits on the previous check and the loop's own `depends_on`, and runs only `when: "$<cycle>-check-r(N-1).output == 'open'"`;
- the optional `guard_bash` and `continue_after` keys are set together or not at all (`hb_rounds needs both guard_bash and continue_after`, enforced in `expandRounds`), and `continue_after` must name an inner node (`continue_after names no inner node: <id>`). With them, each check and the final `<cycle>` node start with `if ! <guard_bash>; then … exit 1; fi`, and a later round's first node also depends on `<continue_after>-r(N-1)`. `hornbook-task` uses them so a failed `fix-check` or round check stops the loop;
- the optional `stop_bash` key runs first in each check and the final `<cycle>` node, and a non-zero exit fails that node with its output, so no later round starts. Both shipped cycles set it to `gate.mjs credits-stop`, which fails when a step stopped because the provider account has no credits (DH-2421);
- a final `<cycle>` node prints `<cycle> settled` or fails with `<cycle> reached its limit of N rounds without settling`;
- `{{round}}` in an inner node becomes the round number (`save-review … {{round}}` in `hornbook-task.yaml`). Outside `hb_rounds` it is an unknown token and fails the build (enforced: test `a build fails on {{round}} outside an hb_rounds block`).

The three `hb_resume` rules (all enforced in `expandRounds`): the only value is `previous` ("hb_resume must be \"previous\""); it cannot be combined with `context` ("set either hb_resume or context, not both"); it is allowed only inside `hb_rounds` ("hb_resume is only allowed inside hb_rounds"). Round 1 then starts `context: fresh` and round N gets `context: { resume: <id>-r(N-1) }`. Example: `draft` in `hornbook-groom.yaml` and `review` in `hornbook-task.yaml` (examples.md).

Superseded designs, not current: harness workflows use **no approval node**, because "Archon cannot record who approved, and the coordinator adjudicates first" (`hornbook-groom.yaml` comment above `final-gate`; `hornbook-adjudicate.yaml` says the same for confirmation). Multi-node review rounds are written as `hb_rounds`, never as a native `loop` or `loop_group`; the only native `loop` is `implement`.

## Format

- **Layout** (enforced by the gate): workflow `<name>` lives at `<name>/<name>.yaml` inside the component. The `provenance` command in `.shared/gate.mjs` hashes `.archon/workflows/hornbook/<name>/<name>.yaml` into `workflowDigest` and fails if it is missing. This is separate from the core digest: `coreDigest` in `src/build.mjs` hashes the release's plugins (`.claude/skills/hb-<component>`, each holding `.claude-plugin/plugin.json`), the `bin/` and `rules/` files installed in the project state folder, and `.shared/` (without `jev.json`), not the workflow YAML; a skill installed as a folder of its own, such as `hb-guide` or `hb-archon`, is not in it, and the gate's `coreDigest` takes the same files.
- **Gates** (enforced: `checkGateRules`, test `gate rules reject skippable gates`): at least one node marked `# hb:gate` after its id ("workflow has no # hb:gate node"); a gate takes no `when:`; a gate with a conditional (`when:`) ancestor needs `trigger_rule: all_done`, as `final-gate` in every shipped workflow has. A gate cannot sit inside `hb_rounds`; gate on the cycle node instead (`expandRounds`).
- **About and lane** (read: `src/workflow-about.mjs`; `hb build` warns, test `test/workflow-about.test.mjs`): write one `# hb:about <text>` line at the top of the file saying what the workflow is for, and under every step one `# hb:about <text>` line directly below its `- id:` line saying what the step does and why; hb ui shows these lines on the workflow diagrams. Open each text with one plain sentence a newcomer understands, with no file name, command, flag, step id or task id, and put the technical detail after it. An optional `# hb:lane <name>` beside it puts the step in a named lane (for example `Drafter`), and a bare `# hb:agent` under a `bash` or `script` step says that its script starts an AI agent, so hb ui does not call the step an automatic check. Archon ignores all three. Put a step's markers directly under its `- id:` line, with only comment lines between, indented like the step's keys: a step with `hb_rounds` requires that indent, and other steps' markers are read at any indent. The build prints one warning per workflow naming the workflow and each step without a `# hb:about` line; the workflows of a pinned git base (an `extends: "git:..."` layer), which the project cannot edit, are summed up in one line per base naming its reference, pinned version and workflows. It refuses an empty marker or two `# hb:about` (or `# hb:lane`) markers under one step; a marker anywhere else is ignored. A `#hb-jev` or `#hb-nojev` step takes its marker with the same prefix.
- **Rounds** (enforced: `expandRounds`): `hb_rounds` needs `max`, `until_bash` and `nodes`; inner `depends_on` is written inline; the first node of a round cannot use `when`; nothing outside may name an inner node in `depends_on` or `$<id>.output`, so outside nodes may only depend on the cycle (`final-gate` depends on `review-cycle`).
- **Provenance node** (enforced by the gate; every shipped workflow starts with it): `provenance # hb:gate` runs `gate.mjs verify {{releaseId}} {{coreDigest}}`, which only checks the ledger, the release, surface drift and the core digest, then `gate.mjs provenance`, which writes `$ARTIFACTS_DIR/provenance.json` with `baseline` from `git rev-parse HEAD` (examples.md).
- **Checks**: `hornbook.json` `checks` is written to `.shared/checks.json`; `gate.mjs checks` runs each and names the project manifest in its failure when there are none (for example, "set checks in hornbook.json"). A project that declares `"checks": "none"` gets an empty `.shared/checks.json` and a `.shared/checks-declaration.json` naming the manifest file and line instead, and each check gate records itself `not-applicable` and runs nothing. Whenever any workflows component is present, the builder writes `.shared/policy.md`, `.shared/checks.json`, `.shared/test-budget.json`, `.shared/check-limit.json` (the `checkLimitSeconds` of each check, and `quiet` when the project sets `checkQuietSeconds`) and `.shared/identity.json`, plus each `shared` component folder, such as `egm` from `"shared": { "egm": "egm:agents" }` (`buildRelease`).
- **Build tokens** (enforced: `renderWorkflows`): `{{provider}}`, `{{model}}`, `{{effort}}`, `{{releaseId}}`, `{{coreDigest}}`, `{{policy}}` and `{{workflowPlugins}}` (the JSON list of `<plugin name>@skills-dir` ids from `archon.workflowPlugins`; use it only as `#hb-claude plugins: {{workflowPlugins}}` on prompt nodes, never on loop nodes, where Archon ignores it); `{{policy-core}}` and `{{skill-rules:name}}` are not tokens but markers that stand alone on a line and take its indentation; `{{policy-core}}` inlines the node core, `{{skill-rules:name}}` inlines a skill under one line that names it and says not to load it again, and the build refuses a dollar sign or a double brace in the policy text because Archon reads both in a prompt; any other `{{name}}` fails with "unknown token". A line `#hb-claude <yaml>` is kept, without the marker, only when the provider is `claude` (such as `#hb-claude skills: [my-skill]`; name there only a skill the release installs for Claude as a folder of its own, because `archon validate` refuses one that ships inside a plugin, such as `hb-engineering`, which a step gets through `{{skill-rules:name}}`). `#hb-jev` lines are kept only with `jev: true` in `hornbook.json`, `#hb-nojev` lines only without it (`hornbook-adjudicate.yaml`).
- **Skills in prompts** (enforced): `{{skill:name}}` renders as `$name` for Codex and `the name skill` otherwise, and fails unless `name` is in `archon.workflowSkills` ("is not in archon.workflowSkills"). `{{skill-rules:name}}`, alone on its line, inlines the body of the skill's SKILL.md (front matter removed) into the prompt, indented to that line, for steps that cannot load a skill themselves (Codex steps, and Claude steps that only name it in text). It takes the same allowlist, and fails on a dollar sign or a template token in the body; the build names the node. `archon` merges key by key (`src/manifest.mjs`), so a project's `workflowSkills` list **replaces** the profile's; repeat the profile's entries you still use.
- **Effort hint** (enforced: `resolveModels` and `renderWorkflows`, test `test/effort-hint.test.mjs`): `hb_effort: <effort>` on an AI node is that step's default effort in place of `archon.effort`, for light work. An effort the model mapping gives the step wins, also through `default`; without a mapping the build writes the hint as the node's `effort:`. No rendered workflow contains the key. `synthesize` in `hornbook-groom.yaml` uses `hb_effort: medium`. A node still may not name `provider:`, `model:` or `effort:` itself.
- **A step skipped by `when:`** (observed with Archon 0.14.0 in a bash-only probe on 2026-11-11; relied on by `save-synthesis` in `hornbook-groom.yaml`): `$x.output` of the skipped node is the empty string in a bash body, also under `set -u`. A node with `trigger_rule: none_failed_min_one_success` runs when one dependency completed and another was skipped, and is skipped when all of them were.
- **Convention, not a builder rule**: every current bash body starts with `set -euo pipefail`. `src/build.mjs` does not check it, although `docs/decision-record.md` ("Blocking rules") reads as if `hb build` did. Keep it: a failed command must fail the node.
- **Output quoting** (enforced: `checkGateRules`): Archon substitutes `$node.output` already single-quoted, so outside `when:` lines assign it to a variable first, then quote the variable: `out=$review.output` then `printf '%s' "$out"`. A line with `"$x.output…` fails the build. `when:` lines are exempt; `when: "$x.output == 'open'"` is their normal form.

Archon 0.14.0 can complete an exhausted native loop with its last output. The `implement-result` gate checks completion even then, and `verify` depends on both it and `implement` and checks the final commit and checks.

## Behaviours at Archon 0.13.2

| Behaviour | At 0.13.2 | Source | Tag |
|---|---|---|---|
| Output substitution and quoting | `$x.output` and `$x.output.field` are substituted into bash and prompts as single-quoted values; assign before quoting outside `when:` | `checkGateRules` and its test; `save-review` | enforced |
| Skipped-node outputs | A node whose dependency failed or was skipped is skipped, unless it has `trigger_rule: all_done` (check nodes and `final-gate` still run). A skipped node uses no model. `context: { resume: x }` fails when `x` was skipped. The text `$x.output` becomes when `x` was skipped is **unverified**: checked `src/build.mjs`, `docs/workflows.md`, `docs/evidence.md`, `docs/capabilities.md`, the DH-9 evidence and `archon validate workflows`, which accepted an `all_done` node reading a conditional node's output without settling its value. Read artifacts, not a possibly skipped node's output | `docs/workflows.md` ("Two kinds of loop", "Shared sessions", the run-outcome tables) | recorded, value unverified |
| Trigger rules | Accepted values: `all_success`, `one_success`, `none_failed_min_one_success`, `all_done`. Only a failed node fails a run; a skip does not, which is why gates use `all_done` | validator error for an invalid `trigger_rule`; `checkGateRules`, `expandRounds`, `docs/capabilities.md` row "Final gate cannot be skipped", test `gate rules reject skippable gates`; `docs/decision-record.md` "Blocking rules" | enforced, recorded |
| Approval outcomes | `approval_received` records `{ via, occurrence, decision, comment }` and no approver identity; `archon workflow approve --comment` attaches text; `workflow respond <run-id> <decision>` resolves a paused gate | Candidate 2 in `docs/upstream/DH-9/evidence.md`; `archon --help` | recorded |
| Loop and round limits | `loop.max_iterations` is required; at the limit the loop fails with `Loop node 'implement' exceeded max iterations (3) …`. The `hb_rounds` limit node fails with `<cycle> reached its limit of N rounds without settling` | validator error "'loop.max_iterations' Invalid input"; `hornbook-task.yaml`; `docs/workflows.md` "Two kinds of loop"; `expandRounds` | recorded, enforced |
| Checkout baseline | A node's environment has no run-start commit (only its own `checkoutStart` in `ARCHON_NODE_EXECUTION`, which moves after a commit). So `provenance.json` records the run's own HEAD, and hb reads Archon's run detail field `checkout_baseline.commit` from `workflow get` (`verifyRun` passes it to `runRelease`) | Candidate 3 in `docs/upstream/DH-9/evidence.md`; `src/run-verify.mjs` | recorded |

## From a project workflows component to a run

`<store>` is selected under `HB_HOME` or the OS home: `.hornbook` wins when present or neither name exists, and `.dev-harness` is used only when it alone exists. It is separate from project state; see `hb guide overview#user-store` for overlap refusals and mixed-release cautions.

Prerequisites: Archon installed with `hb tools` (the pinned binary under `<store>/tools/archon/0.21.2/`), and Claude Code for the `hb validate` load check.

1. `hb component add <id> workflows --local <path>`: one folder per workflow, `<path>/<name>/<name>.yaml`.
2. `hb build`: builds a candidate under the active project state folder and updates the project lock. In a new project those paths are `.hornbook/build/` and `hornbook.lock.json`. Building activates nothing.
3. `hb validate <release-dir>`: checks the candidate in a disposable project (`claude plugin validate`, the Claude session load check, `archon validate workflows` for every workflow). A release built with provider profiles also validates each variant under `<profile>/<workflow>` in that disposable project and seeds the deduplicated union of every profile's required providers and the conventional render's providers into the throwaway engine home, so a render the engine rejects is named by its profile; the profiled candidate's Claude probe runs without ambient credentials or routing overrides. Validating never changes the active harness.
4. Activate one way: `hb install <release-dir>` (activates unless `--no-activate`); `hb activate <release-id>`; or `hb upgrade`, which updates pins, builds with a **minor** bump by default, validates and activates unless `--no-activate`. `hb rollback` returns to the previous release.
5. Review the activation and commit only its setup files. Use the commands under “Setup files to save” from `hb apply` or `hb activate`. An activated `hb upgrade` stages them for you. Check `settings.integration` in `hb task list --json`. With authority, deliver only the intended changes to that branch on the workflow remote (`workflowRemote` when set, otherwise `origin`). On a different branch arrange a reviewed transfer. If detached or unsure, preserve the setup and verify the target first. Refresh the refs and confirm the release with `hb doctor --all` and on the run's actual base. See `hb guide getting-started#commit-and-push` and `hb guide updating#a-release-task-in-a-consumer-project`.
6. `hb run <workflow> [message]`, or `hb run hornbook-task --task <ID> --as <host>:<name>`.

Why step 5 matters: every workflow starts with `verify` in `components/workflows/.shared/gate.mjs`. Its two activation stops are the push checks: "no .hornbook/ledger.json; activation is not committed and pushed" and "worktree holds <release>, workflow expects <release>; activation not pushed". Its drift stop ("harness surfaces drifted") and core-digest stop ("core digest differs …") are separate checks. `hb guide getting-started` says the same: "Workflows only see what has been pushed."

`hb run` starts Archon with `--base` set to the current branch, or `hb/task/<id>` for a `--task` hornbook-task run (`preflightRun`, `runWorkflow`). The run's worktree is cut from that base, and the workflow definition comes from the checkout `hb run` started in (Candidate 9). Whether Archon 0.13.2 cuts the worktree from the local ref or from `origin/<ref>` is **unverified**: checked `src/run-preflight.mjs` and `src/run-start.mjs`, Candidate 9 (its base branch existed both locally and on a local bare `origin`) and `archon --help` ("worktree cut-from + PR target"). The push requirement therefore comes from the guide and the `verify` gate, not from a checked Archon behaviour.

## A project's own workflows component

- All workflows components are copied into one `archon/hornbook/` folder. A second one may only **add** files: a path another component already provides, such as a shipped workflow name (`hornbook-task/hornbook-task.yaml`) or a `.shared/` file (`.shared/gate.mjs`), stops the build with a duplicate-path error; choose another path for the new component (enforced: `buildRelease`; test in `test/backlog-builder.test.mjs`).
- `shared` maps of all workflows components are merged (`buildRelease`).
- `.shared/gate.mjs` belongs to the default `workflows` component. Your workflows can call it; projects keep the shipped component and propose changes upstream.
- Every workflow needs a `# hb:gate` (enforced at build). After a run, `verifyRun` blocks the run with "gate <id> is <state>" when a gate did not complete and with "workflow has no declared gates" when the release declares none (`src/run-verify.mjs`).
- Add domain-specific workflows in a component of your own. Propose changes to shipped workflows upstream; never give a project workflow a shipped name or put `.shared/` files in a second component.

## Deliverables a run keeps

A step that makes a file the project needs after the run names it in `$ARTIFACTS_DIR/deliverables.json`: `{ "files": [<path relative to $ARTIFACTS_DIR>], "project": [<path relative to the project root>] }`. Both keys are optional arrays of strings. A list without any entry, such as `{"files":[]}`, means that the run has nothing to keep: its deliverables are `complete` with no items and hb prints no warning. Invalid base declarations and unknown keys are malformed (one `unsafe` item, `deliverables.json`). After a final run, `hb run` and `hb run --check` copy each `files` entry into the main checkout at `hb-deliverables/<task id>/<run id>/files/<path>`, kept private by `hb-deliverables/.gitignore`, and write `manifest.json` beside `files/`. A `project` entry is recorded, not copied, when the run's branch holds it. Statuses: `preserved`, `in-project`, `missing` (recovery: start a new run of the task), `unsafe` (absolute, `..`, a symbolic link, not a regular file or malformed; recovery: correct the declaration in a new run, since a re-check gives the same result), `conflict` (a different file at the destination stays; recovery: move it aside, then `hb run --check <run>`). The summary's `deliverables` field and a stderr line report them; the verdict and exit code do not change. The harness fixes only how files are declared and kept, never what a deliverable holds. See `hb guide runs#workflow-deliverables`.

To keep an approved original and highlight only the finished MP4 viewing copy and PNG poster, use this declaration in `$ARTIFACTS_DIR/deliverables.json`. Omit private drafts, reference inputs and recordings without consent.

```json
{
  "files": ["approved-original.mov", "viewing-copy.mp4", "poster.png"],
  "previews": ["viewing-copy.mp4", "poster.png"]
}
```

The UI limits previews to 32 MiB per file. A larger approved original can still be preserved.

Each optional `previews` array entry must match a safe relative path in `files` exactly. Paths under `references/` are excluded even with different case, dot segments, repeated separators or backslashes. A non-array or one invalid entry cancels all markers without changing preservation or cleanup. Only selected artifacts with status `preserved` get `preview: true` in the manifest and run summary.

## Editing rules from Harness2

From Harness2 (arXiv 2610.14224, Appendix H), used as stated in DH-7; the paper was not fetched:

1. Trace every change to an observed run moment.
2. Give tool errors one bounded fallback and a stop condition.
3. Use scripts for repeated deterministic work, skills with a trigger line for narrow procedures, hooks only for enforced invariants, and short always-on guidance otherwise.
4. Ship every script a text names.
5. Keep the shape of a deliverable in the request, not in the harness.
