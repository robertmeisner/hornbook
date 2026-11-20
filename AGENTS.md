# Hornbook project rules

These are the rules for the Hornbook repository. The shipped policy (`components/policy/policy.md`) and the hb-delivery skill still apply; this file adds the rules specific to this project. `human:robert` is the owner and `claude:dh-coordinator` is the coordinator. Roles and delegations are set by the receipts on the backlog ledger, shown by `hb task history`; that ledger, not this summary, is the authority.

## Workflows are mandatory

Every task is refined with `hb run harness-groom --task <id>`, and every code change, including review repairs, goes through a claimed task and `hb run harness-task`. Outside workflows the coordinator only adjudicates findings, integrates branches, verifies results, builds and activates releases (see Release and use), pushes and publishes (see Publishing), records decisions (including task notes and new tasks for a new binding rule), updates `docs/costs.md`, and updates the optimisation log after each batch of acceptances (see Optimisation log). A new coordinator session runs `hb brief` first and acts on it, then continues from there. A broken workflow is reported and recorded in the task, never silently bypassed. Enforced or tracked by DH-18 and DH-19.

Eligible tasks may use the owner-approved fast lane in place of the full groom; approval, independent review and owner acceptance remain required. All other tasks use the mandatory workflows above.

## Workflow nodes are bounded

Inside a workflow node an agent performs only that node's assignment, once. It does not start workflow runs, claims or backlog writes because of the rules in this file; these rules address the coordinator and interactive sessions, as the Orchestration line of the shipped policy says.

## Split tasks and the parent handoff

A claimed task, or one whose task branch already holds commits of its own, is fixed: groom tightens it and moves what does not fit to Excluded, and it is never split and needs no coordinator keep-whole decision. A fixed task's split drafts are never turned into children, even from an exhausted run whose final synthesis carries `SPLIT-FIXED`; the run's `split-state.json` records the verdict.

After `hb run --check` records a harness-groom run whose last round has no mismatch and whose `rounds/<last>/split/` holds drafts, the coordinator creates each child with `hb task new <draft title>`, copies every section and field of the draft except its id and status into the child, adds `parent_task_id: <parent id>`, and saves it. A `DH-34.1`-style label in a draft or repair is a placeholder, not a task (`hb task status <id>` says `task: no task`); only the ledger's assigned IDs and parent links say what exists and who can work on it. Map each placeholder to the assigned ID in the parent's acceptance criteria, notes and dependencies before it is used.

A linked parent is not work: it is not claimed or assigned for implementation (`claim` refuses it, `next` skips it, `hb deliver` stops at it), and its stage follows its children. The coordinator reconciles every parent acceptance criterion with the child ID that delivers it (`groom` reports `parent-coverage`), moves each parent dependency to the children that need it (`groom` reports a parent's own dependencies as ignored), and grooms each child with `hb run harness-groom --task <child id>` before its implementation, so each child passes its own grill, READY decision, gates and dependencies. A repair that refers to placeholder child IDs, or that needs child outcomes, waits until those children exist and those outcomes are delivered.

An existing parent claim or a missing child reference is resolved through the ledger gates, not by assigning the parent: release a claim recorded before the task became a parent (`hb task release <parent> --reason ...`), fix or remove a link that names a task that does not exist, and use the applicable PO scope gate (`hb task scope-change <parent> --reason ... [--regrill]`) for a change to approved parent text. Workflow nodes never write the backlog or bypass approval; the coordinator does this handoff outside the node.

## Release and use

A change to an outside component's pin (Archon, RTK, Ponytail, egm, ds or shunt, in `profiles/default/harness.json`) goes through a task, tracked by DH-151. The task records the old and new version or commit, the release notes read, and the check and run results. A pin is exact, and an exact pin whose release has moved is refused rather than taken; the upgrade order is in the guide's "Keeping the harness up to date" section.

At least once a week, and after each acceptance batch in which the `hb doctor` line names a newer release, the coordinator runs `hb outdated` and files one upgrade task per newer pinned component, with the old and new version and the release-notes link, unless one is already open (DH-151). Nothing is upgraded automatically.

After a builder change is integrated into the task's integration branch, the coordinator builds and activates a new release here right after the batch lands and before starting any new workflow run (`hb upgrade --bump patch`, until a harness-release workflow exists), commits and pushes the activation, checks `hb doctor` and a short workflow run, and rolls back and files a task if it breaks. The activation does not wait for runs in flight to end, since every run finishes on the release it started on (DH-730): each run is checked against the release it started on, named in its `provenance.json` (DH-100), and a build works only from its claim baseline and never merges, rebases, pulls or cherry-picks another branch during the run (DH-103); `hb apply`, `upgrade`, `install`, `activate` and `rollback` refuse only while a run, running or paused, works in this checkout itself (`--no-worktree`), while an integration run (a landing) is running or paused, while a launch is not yet named, or when the runs in progress cannot be read (DH-663). So the only runs waited for are a landing integration run and a `--no-worktree` run. A task branch cut before a release is brought up to date before its next run: a branch with no commits outside `origin/<integration>` is restarted from it by releasing the task, having the PO approve it again and claiming it (DH-102), and a branch with commits of its own is updated by its claimant with the merge `hb run` prints when origin's branch holds an older harness release. Tracked by DH-27, DH-53, DH-55, DH-56, DH-100, DH-102, DH-103, DH-663 and DH-746.

## Publishing

The coordinator may push and publish on GitHub itself: this repository, and upstream issues and pull requests. It first reviews and approves the exact text and patch, and sweeps everything that will become public (files, history, commit messages, ledger) for mistakes, secrets and private material, then records each link and its approval in the related task. Upstream proposals are small, name the root cause in the upstream source with a minimal reproduction, and never mention Hornbook, hb or its workarounds. Tracked by DH-9 and DH-15.

## Authority and decisions

The coordinator makes design decisions and records the reasoning in the task. READY approval and acceptance follow the delegations recorded on the ledger (shown by `hb task history`), which stay the authority. Paid heavy benchmark runs, spend beyond recorded limits, and new authority or permissions are `human:robert`'s decision, asked with context as the shipped policy describes. Tracked by DH-38.

## Editing a READY task

For a task at READY or later, added context goes into Implementation Notes. Apart from the path-only change below, editing Description, Scope, Excluded, Acceptance Criteria, Definition of Done, Implementation Plan or another normative field changes its version and drops its grill and approval. Tracked by DH-2.

A wrong path can be corrected without re-grooming: `hb task paths <id> <path...> --as <coordinator or PO>` replaces only the paths of a groomed, READY or claimed task and records one `path-change` receipt binding the `from` and `to` versions. Only the coordinator, the PO or a delegate they recorded on the ledger may run it, and a parent, IDEA, DONE or paused task, or one with no saved grooming, is refused. The gates count earlier grills, rechecks, adjudications, READY approvals and the active claim across a verified chain of path-only changes, so the stage and the claim stay. An unrelated edit, or a hand edit of the paths through `hb task save`, still records an ordinary new version and drops the grill and approval. On a claimed task a blocking overlap with another claim refuses the change without writing and names every blocking task and path, while a shared exact file is allowed and named. A fast-lane task keeps its lane, and a migrated task its imported stage, across the change; an exact-diff attestation stays bound to its task version, so it is attested again for the new version. Tracked by DH-642.

## Costs

After a batch of workflow runs the coordinator regenerates `docs/costs.md` (time; input split into all, cached and non-cached; output; cost) and commits it with the integration branch, until DH-23 automates it. Tracked by DH-23.

## Optimisation log

At least daily and after each batch of acceptances the coordinator runs `hb runs report`, compares it with the previous period, records changes worth acting on with evidence, proposes and tests adjustments, and measures each against the report before keeping it. Here the coordinator may change shipped workflows and components through tasks to make them faster. After each batch of acceptances the coordinator updates the optimisation log with `hb task optimise` and `--as claude:dh-coordinator`: each option the batch shows, with its evidence (wall time, suite time, review rounds, pass rate and cost from `docs/costs.md`); one or two unclear entries measured a day; entries below weight 0.25 re-tested or archived. An entry that becomes a binding rule moves into this file or a task, and is archived with that reason. A measurement that needs a paid run beyond the accepted work is asked of `human:robert` first. The rule is in the shipped hb-delivery skill's "Optimisation log" section, and the commands in docs/guide.md. Tracked by DH-145.

## Capturing a new rule

A new binding rule from the owner is recorded at once in the notes of the task it concerns, or in a new task, and folded into this file through a task. Private agent memory holds at most a pointer to that record.

## Backlog thinning is every agent's work

The owner (`human:robert`, 2026-11-19, in the coordinator session after a merge of overlapping tasks) said: "such general backlog thinning and grooming should be part of every agents work". Overlapping tasks collided in lanes on 2026-11-18 (DH-972/973, DH-974/983 and DH-959/805). The rule has four parts:

1. **Filing.** An agent about to file a task (`hb task new`, `hb task lesson` without `--task`, `hb task improvement`) first looks for an open task with the same purpose or the same files and adds its context to it with `hb task lesson <text> --task <id>`. A lesson is context and never new scope; new scope for a READY or later task is the PO's `hb task scope-change <id> --reason ... --regrill`.
2. **The groom's overlap line.** The `draft` step of harness-groom lists the open tasks that overlap the groomed one in paths or purpose, with a proposal for each (merge, close, or keep both and say which lands first), in one `Backlog overlap:` line of the proposal's Implementation Notes, for the PO to decide. The owner's "in its synthesis" is read as the groom's own output: the synthesize step only merges reviewer findings and adds none of its own.
3. **The coordinator's thinning after every batch.** The coordinator merges tasks with the same outcome or the same change to the same code into the one that goes on (tasks that only share a file are put in order, not merged), puts duplicates and obsolete ideas to the PO to close, and pauses work that waits on an owner decision. A duplicate is closed only after its outcome is in the survivor's criteria.
4. **The shipped text.** The shipped policy (the `Friction` rule), the hb-coordinator skill (`Keep the backlog worth working from`) and the hb-delivery skill (`backlog.md` and `coordinator-playbook.md`) state it, so agents in every project do it; this section states it for this project.

Workflow steps keep their bounds: they propose, and only the coordinator or PO writes the backlog. An overlap is never a finding, a refusal or a `material:` question, and no command or gate checks it. Tracked by DH-996.

## Lessons from the 2026-11-08 incident

From [docs/incidents/2026-11-08-builds-stopped-finishing.md](docs/incidents/2026-11-08-builds-stopped-finishing.md), recorded at the owner's request ("Yes, record it"):

1. **Measure outcomes.** A release is judged by real builds, not only by tests and the self-test: track each release's build pass rate (DH-789; `hb runs report` shows it per release), and stop new builds when it falls. The stop-builds alarm and the canary build are deferred (owner, 2026-11-09).
2. **An agent that cannot finish stops the line.** When an implementer reports a `coordinator:` item, the task is never relaunched unchanged. The coordinator fixes the task first, and changes the acceptance criteria themselves when they are the problem; implementers treat criteria as binding over notes.
3. **Gate on defects, not opinions.** Only blocker findings, each citing file:line and how it fails, stop a build. Should and nit findings go to adjudication.
4. **Small tasks.** Work over 6 acceptance criteria or 6 plan steps is split before READY unless the coordinator records a keep-whole decision with its reason. A claimed task, or one whose branch already holds its own commits, is fixed and is never split: groom tightens it and moves what does not fit to Excluded, and needs no coordinator decision.
5. **One change at a time, measured.** A change to gates, prompts or review rules is checked on real runs before the next one stacks on it.
6. **Automation reports failure.** Every retry loop the coordinator runs has a limit and raises an alert; nothing retries silently.
7. **Re-check behaviour after a model change**, not only the tests.

## Owner rule: ordinary local implementation

For an authorized task, agents choose the files, helpers, methods and proportionate related improvements needed to deliver the approved outcome. Paths and plans guide ownership and planning, not exhaustive file or method restrictions; Scope, Excluded, explicit user restrictions, read-only roles, secrets and external authority remain binding. Notes alone grant no authority. Before editing newly identified paths, check current ownership in one batch; stop for blocked or unknown ownership. The read is not a reservation or permission.

## Current owner reservation on publication

The owner reserves authorization for public pushes, publication and upstream submissions. The older standalone Publishing grant above does not authorize those actions without the owner's current instruction. Preserve existing private and local work and apply any narrower current scope or pause.

## Update check supersession (DH-177)

The earlier automatic doctor-line and acceptance-batch update rule is superseded: At least once a week, run the explicit read-only `hb outdated` check and check Hornbook builder and base updates through the ordinary source update procedure. Read release notes, create or use an applicable tracked normal task, run its checks, and activate right after the batch lands, with runs in flight (see Release and use); only a landing integration run and a `--no-worktree` run are waited for. Agents read the relevant update delta and changelog; record the date and outcome in existing task Implementation Notes. Recorded spend limits and publication or new-recipient authority stay binding; never automatically change pins or install global host software.

## Documentation

A change people can see updates `docs/guide.md` and the README in the same change. The shipped documentation duty is project-neutral. Tracked by DH-624.

## Test files and shipped workflows

In this repository only files named `*.test.mjs` under `test/` run as tests; `npm test` skips every other file, so a fixture or helper takes another name (docs/testing.md, "Which files run"). The source of the shipped workflows is `components/workflows/`: that is where a change to one is made, through a task. The shipped hb-testing skill and hb-delivery playbook stay project-neutral and name neither rule. Tracked by DH-879.

## Diagnosing blockers

For every project blocker, consider the harness, its instructions, policies and orchestration as possible root causes. Check command, session or run evidence before repeating unchanged work or changing criteria. Record the supported cause or uncertainty in the existing task, preserve work, and fix the responsible layer without weakening quality or authority gates.

## A healthy balance, not a perfect process

A perfect process is not possible, because the language models that do the work make mistakes; the project keeps a healthy balance between checks and speed instead of closing every gap with another gate. A gate, check or rule is added only where its measured value is worth its cost in time and runs. Some defects are accepted: they are found in review, at acceptance or in a later task, and fixed there. This does not weaken the existing quality, authority or publication gates, which stay as they are. It records the owner's words of 2026-11-17, in Polish: "wpisz w zasady projektu ze zrobienie diealnego procesu nie ejst mozliwe z pwoodu bledow popelnianych przez llmy - potrzebuejmy zdrowego balansu" (put in the project rules that making an ideal process is not possible because of the mistakes LLMs make; we need a healthy balance). Tracked by DH-922.

## Standing facts about this machine and setup (DH-929)

Two facts no file the groom generates can show; `facts.json` in a groom's artifacts folder carries the others (providers per workflow step, core count, the integration branch and its newest activation):

- Release activations reach `main` by fast-forward, so its tip moves under tasks groomed or run on an older baseline.
- On this machine several whole-suite runs execute at once at load 30 to 60, so a suite time or capacity estimate assumes that load.

## Integration migration in progress (DH-185)

`main` is the neutral integration target and the baseline for new work. Tasks that already have approvals, claims or runs targeting `hb/task/DH-2` finish on their approved target. Their mismatch warnings are expected; do not rewrite their fields, versions, approvals, claims or history merely to normalize the branch name. New tasks, IDEA tasks, run-filed ideas and split children use baseline and integration `main` before first grooming. When filing a new IDEA from an approved source task, preserve the original source's target, approvals and history unchanged; set only the new IDEA's baseline and integration to `main` in the normal preapproval save before its first groom, without inheriting the source's approval or scope-changing the source.

Before enabling `legacyIntegration`, the coordinator confirms that every ledger writer uses the compatible release, that no workflow run is in progress, and that the legacy branch's own task has no unreleased active claim. Retained work and claims are preserved; an unknown writer or claim stops the transition. Under the existing owner delegation, set `legacyIntegration` to `hb/task/DH-2` and validate `integration` as `main` only when fresh origin heads are equal. Record the writer check, no-run check, heads, setting result and doctor result in DH-185. This does not grant publication or new permissions.

While older targets drain, synchronize after landings and activation: use one project lane at a time and mirror `main` and `hb/task/DH-2` with fast-forward pushes only, never force or history replay. For each mirror operation, make at most three fresh comparisons: if equal, stop; otherwise verify that one head is an ancestor of the other, then advance only the lagging remote branch under existing push authority and compare again. Stop on divergent history, a failed or unreadable operation, unknown ownership or authority, or unequal heads after the third comparison; preserve both branches and report in the task. Do not keep retrying or start the next lane against unequal heads.

The repository-local helper `node scripts/sync-legacy-integration.mjs [--apply --as <actor>]` (DH-888; not shipped in the package, writes no ledger state, grants no permission) makes that comparison and, only when asked, that one move. Without `--apply` (plan mode) it reads `integration` and `legacyIntegration` from the ledger, compares fresh origin heads and prints the plan: equal, which branch would be fast-forwarded to which head, or divergent. It changes no ref on origin, no local ref outside `refs/remotes/origin/hb/*`, and takes no lock. With `--apply --as <actor>` (apply mode) it holds the target locks of both branches and, once `integration.allow` names the actor for the lagging branch, pushes the leading head to it by one ordinary push, in at most three comparisons and two pushes, each comparison starting with a fresh settings read. It exits 0 only when the two heads are equal at the end, and exits 1 without a further push on divergent heads, a missing branch, an unreadable origin or ledger, an unset or changed `integration` or `legacyIntegration`, a recorded `legacyRetiredHead` (a settings read without that key, from an older release, stops it as unreadable too), a held lock, an unlisted actor, an unfinished integration run or open lane on either branch, a refused or failed push, or unequal heads after the third comparison; each stop is reported in the task. Run it from the coordinator's project checkout after a landing, never against another branch.

The legacy branch is retained for history and for approved work until nothing needs it. A later task decides its retirement and removes this temporary mirror rule; no permanent paired integration branch is introduced.

The drain, the helper and the mirror rule end only when `legacyRetiredHead` is recorded, which the setting allows only after its checks pass. From then on a finished task that names the legacy branch keeps its stage and its recorded branch name while the frozen head is an ancestor of the origin-tracking `main` tip, and the helper stops before any comparison or push; a settings read from an older release that lacks the key stops it as unreadable too.
