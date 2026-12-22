# Hornbook project rules

These are the rules for the Hornbook repository. The shipped policy (`components/policy/policy.md`) and the hb-delivery skill still apply; this file adds the rules specific to this project. `human:robert` is the owner and `claude:dh-coordinator` is the coordinator. Roles and delegations are set by the receipts on the backlog ledger, shown by `hb task history`; that ledger, not this summary, is the authority.

## Workflows are mandatory

Every task is refined with `hb run harness-groom --task <id>`, and every code change, including review repairs, goes through a claimed task and `hb run harness-task`. Outside workflows the coordinator only adjudicates findings, integrates branches, verifies results, builds and activates releases (see Release and use), pushes and publishes (see Publishing), records decisions (including task notes and new tasks for a new binding rule), runs the small throwaway experiment of a comparison before a task is groomed, whose code never lands (see Owner rule: compare independent solutions before an uncertain choice), updates `docs/costs.md`, and updates the optimisation log after each batch of acceptances (see Optimisation log). A new coordinator session runs `hb brief` first and acts on it, then continues from there. A broken workflow is reported and recorded in the task, never silently bypassed. Enforced or tracked by DH-18 and DH-19.

Eligible tasks may use the owner-approved fast lane in place of the full groom; approval, independent review and owner acceptance remain required. All other tasks use the mandatory workflows above.

Use the fast lane for small fixes that meet its caps and have yet to be groomed. Before grooming, the coordinator checks eligibility, writes the eligible fix's task card with one to three observable acceptance criteria, and records `hb task fast-lane <id> --attest observable`. The PO then approves READY without harness-groom. On any doubt, the coordinator sends the task through the ordinary groom route with `hb task fast-lane <id> --full`. A task that has already been through harness-groom keeps the full route. `human:robert` set this rule in the coordinator session on 2026-11-26. Tracked by DH-1087.

## Workflow nodes are bounded

Inside a workflow node an agent performs only that node's assignment, once. It does not start workflow runs, claims or backlog writes because of the rules in this file; these rules address the coordinator and interactive sessions, as the Orchestration line of the shipped policy says.

## Split tasks and the parent handoff

A claimed task, or one whose task branch already holds commits of its own, is fixed: groom tightens it and moves what does not fit to Excluded, and it is never split and needs no coordinator keep-whole decision. A fixed task's split drafts are never turned into children, even from an exhausted run whose final synthesis carries `SPLIT-FIXED`; the run's `split-state.json` records the verdict.

After `hb run --check` records a harness-groom run whose last round has no mismatch and whose `rounds/<last>/split/` holds drafts, the coordinator creates the children with `hb task split <parent> --run <run> --as <coordinator>`: in one ledger write it creates one child per draft with the draft's sections and fields, links each to the parent with `parent_task_id`, and carries the draft's grill receipts into it (docs/guide/tasks.md, "split"). A `DH-34.1`-style label in a draft or repair is a placeholder, not a task (`hb task status <id>` says `task: no task`); only the ledger's assigned IDs and parent links say what exists and who can work on it. The command maps each placeholder to the assigned ID in the parent and the children, their dependencies included.

A linked parent is not work: it is not claimed or assigned for implementation (`claim` refuses it, `next` skips it, `hb deliver` stops at it), and its stage follows its children. The coordinator reconciles every parent acceptance criterion with the child ID that delivers it (`groom` reports `parent-coverage`), moves each parent dependency to the children that need it (`groom` reports a parent's own dependencies as ignored), and treats the grills `hb task split` carries into each child from the parent's last groom round as that child's own grills. The coordinator grooms a child again with `hb run hornbook-groom --task <child id>` only when the child's text changed after the split or a carried grill left a blocker open; each child still passes its own READY approval, gates and dependencies (DH-1660). A repair that refers to placeholder child IDs, or that needs child outcomes, waits until those children exist and those outcomes are delivered.

An existing parent claim or a missing child reference is resolved through the ledger gates, not by assigning the parent: release a claim recorded before the task became a parent (`hb task release <parent> --reason ...`), fix or remove a link that names a task that does not exist, and use the applicable PO scope gate (`hb task scope-change <parent> --reason ... [--regrill]`) for a change to approved parent text. Workflow nodes never write the backlog or bypass approval; the coordinator does this handoff outside the node.

## Release and use

A change to an outside component's pin (Archon, RTK, Ponytail, egm or ds, in `profiles/default/hornbook.json`) goes through a task, tracked by DH-151. The task records the old and new version or commit, the release notes read, and the check and run results. A pin is exact, and an exact pin whose release has moved is refused rather than taken; the upgrade order is in the guide's "Keeping the harness up to date" section.

At least once a week, and after each acceptance batch in which the `hb doctor` line names a newer release, the coordinator runs `hb outdated` and files one upgrade task per newer pinned component, with the old and new version and the release-notes link, unless one is already open (DH-151). Nothing is upgraded automatically.

After a builder batch lands, the coordinator activates a development build in isolated staging with `node bin/hb.mjs upgrade --bump patch` before starting new workflows. Check `hb doctor` and a short workflow run, roll back and file a task on failure. Keep the activation in staging for local checks. Staging `main` uses a filesystem remote. Before migration starts, only the coordinator may transfer checked daily work to private GitHub on `codex/hornbook-delivery`. The project disables pump releases, refuses `hb release` before commit or push and runs no tag hook. Follow the migration limits below for GitHub `main`.

The activation does not wait for runs in flight to end, since every run finishes on the release it started on (DH-730): each run is checked against the release it started on, named in its `provenance.json` (DH-100), and a build works only from its claim baseline and never merges, rebases, pulls or cherry-picks another branch during the run (DH-103); `hb apply`, `upgrade`, `install`, `activate` and `rollback` refuse only while a run, running or paused, works in this checkout itself (`--no-worktree`), while an integration run (a landing) is running or paused, while a launch is not yet named, or when the runs in progress cannot be read (DH-663). So the only runs waited for are a landing integration run and a `--no-worktree` run. A task branch cut before a release is brought up to date before its next run: a branch with no commits outside `origin/<integration>` is restarted from it by releasing the task, having the PO approve it again and claiming it (DH-102), and a branch with commits of its own is updated by its claimant with the merge `hb run` prints when origin's branch holds an older harness release. Tracked by DH-27, DH-53, DH-55, DH-56, DH-100, DH-102, DH-103, DH-663 and DH-746.

This project runs hb from its own checkout (`node bin/hb.mjs`) for the coordinator, the pump and the lane runner, and a release no longer moves the shared hb clone at `~/tools/hornbook`, which other projects on this machine run. The shared clone moves only by the coordinator's decision, every few major releases. The coordinator may ask the other project's agent questions but gives it no instructions. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-01: "every few major releases update hb in central clone - there is another claude thread that is working on diary project connected to it, do not tell it what to do but you can ask questions". Tracked by DH-1333.

## Keep routine checks local (DH-2440)

Run routine checks locally, including routine release checks. Pushes and tags never start hosted CI. Only the coordinator may request hosted minutes.

**Before migration only.** Reserve Mac-only checks for a large batch that needs a real Mac. Count three distinct private integration lanes successfully pushed to the remote as one batch. Exclude local-only work and backlog pushes. If a batch is still running, let it cover overlapping requests.

Follow [the hosted run instructions](docs/testing.md#the-hosted-run) to request one advisory Mac and inspect the suite and smoke results. File or advance a task for each failure. This follows the owner's Hornbook Codex chat direction of 2026-12-19 and the coordinator's batch decision of 2026-12-20.

For private promotion before migration (DH-2465), fix known failures locally. With separate owner authorization for the finished batch, dispatch once with `gh workflow run ci.yml --repo robertmeisner/hornbook --ref codex/hornbook-delivery -f full=true` (historically about 430 billed minutes). Record the run ID and both full GitHub tips. Run `node scripts/verify-release.mjs --run <run-id> --delivery <delivery-sha> --main <main-sha>` with those values. Require the exact delivery commit and successful suite and smoke steps on Linux, Windows and macOS in one current attempt. Repair failures and request a fresh full run for any changed candidate.

With separate permission to promote, repeat the check immediately before fast-forwarding private GitHub `main` to that exact SHA. Stop on moved refs, changed attempt or missing, skipped, cancelled, advisory or failed evidence. Never rebuild, tag or publish during promotion.

**From migration start.** Stop private GitHub transfers, advisory dispatches and private promotion. Every release requires a separately owner-authorized full hosted run on the exact sanitized candidate. Require successful suite and smoke steps on Linux, Windows and macOS in one current attempt. Advisory Mac results never qualify. Stop without current evidence and obtain a fresh authorized full run for any changed candidate. Publication requires separate owner permission.

For fresh Jev requests, ask for `jev-1.16.0` and accept only that reported version, even if the launcher uses `jev-latest` internally. Report mismatches and never retry a refusal with an alias (DH-2455).

## Owner rule: model choice for Hornbook development (DH-2612)

**Choose the profile explicitly.** Pass `--profile claude-subscription` to every command that starts new model-backed work on Hornbook itself, including grooming, implementation, fixes and independent review. The intended model is Claude Opus 5.6 on the work subscription. Without `--profile`, hb still falls back to `codex-builds`, as the next section describes. That fallback is not the choice for new Hornbook work.

**Confirm the model used.** The profile requests the `opus` alias. It resolved to Opus 5.6 locally on Claude Code 2.1.354, the first compatible release, but a later release may resolve it differently. Check the CLI version before launch. Then read `resolvedModel` for each step under `bindings` in `hb run --check <run>`, and the run's profile and account folder as the next section says. An alias or requested model alone confirms nothing.

**Never switch silently.** If the profile, subscription or model is unavailable or a command refuses the profile, leave that work pending and tell the person. Do not use an older model, another provider or a paid API route instead. If a run resolved to another model, report it and start no more runs until the cause is fixed. Runs in flight keep the profile, account and model map they started with. Review stays independent of the implementer, even on the same model.

**Tell the person first.** When you start or take over an interactive session on Hornbook, open your first message with your own model and effort (or “unknown”), the selected workflow profile, and the model and effort of each planned step. Group identical steps, and label each value as planned or observed. Report any change or mismatch promptly, and a planned switch before you make it. For example: “Planned: `claude-subscription`, Opus 5.6 at high effort for all steps except groom synthesize at medium. Observed: none yet.” Take efforts from the active release's profile and any task card override.

This rule covers this project only. It grants no permission and calls for no external action or extra model call. Workflow nodes send no such notice. The owner made this choice in the project chat on 2026-12-21. See also DH-2011 and DH-2608.

## Claude account for fresh runs

A fresh run here without `--profile` uses `codex-builds` (DH-2011). Its Claude steps use the owner's own subscription in `~/.claude`, the same folder as `claude-personal` (DH-1772). For the `claude-only` model set, choose `--profile claude-personal` for that subscription or `--profile claude-subscription` for the work subscription in `~/.claude-work`. The coordinator reads each run's profile and `claudeConfig` folder (in its `provenance.json` and `hb run --check`) and reports a run on a profile or folder other than the one it was started with as a defect, never as a silent fallback. A run started with `--profile codex-builds`, on the `claude-personal` Claude folder and the `codex` Codex folder, is what was asked for. A run in flight keeps the profile, folder and model map it started with. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-09: "i want you to switch to subscription profile for <the work account>" and "same cohort as before". Tracked by DH-1543 and DH-1772.

The `codex-builds` profile uses Codex `gpt-6.3-astra` at low effort for implement, implement-continue and fix. It uses the same model at high effort for the hornbook-task and hornbook-recheck reviews and all four hornbook-groom steps (draft, grill-structure, grill-risk and synthesize, DH-2019). For new runs, `hornbook-conflict.resolve` also uses Astra at high effort (DH-2111). All remaining steps, including `hornbook-conflict.repair`, use Claude as `claude-personal` does. `human:robert` chose it in the coordinator chat on 2026-12-12 for building and code review (DH-1998). This computer's own Codex on PATH is 0.177.3 or newer, so builds need no PATH change. The build's preflight and launch show the profile's loop effort unless the task card sets the effort, in which case they name the task as the source.

## Owner rule: contributions to Hornbook (DH-2561)

Direct outside contributors to GitHub Issues for bugs, ideas and typos. Only repository collaborators may open pull requests in this repository. Keep security reports private as described in [SECURITY.md](SECURITY.md).

## Publishing

Only the coordinator may publish to this repository or submit upstream issues and pull requests, subject to the current owner reservation below. It first reviews and approves the exact text and patch, and sweeps everything that will become public (files, history, commit messages and tags) for mistakes, secrets and private material, then records each link and its approval in the related task. Upstream proposals are small, name the root cause in the upstream source with a minimal reproduction, and never mention Hornbook, hb or its workarounds. Tracked by DH-9 and DH-15.

Closing a fixed issue of this repository is the coordinator's own work. Once every task that fixes an issue of robertmeisner/hornbook is DONE, the coordinator closes that issue with a short comment naming the fixing task id(s) and the release that shipped the fix. Before posting, it reviews the comment for secrets and private material; after posting, it records the issue link and its approval on each fixing task. The grant covers issues of robertmeisner/hornbook only and only this closing comment: it gives no right to reopen, edit, label or otherwise comment on issues, to close issues of other repositories, or to push, publish, release or submit upstream. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-08: "You can close closed issues on gh". Tracked by DH-1664.

## Authority and decisions

`human:robert` said “onwer should own and represent the business side of product” in the Hornbook Codex project chat on 2026-12-13 (DH-2117). The owner represents the business, sets the intended outcome and weighs its value against cost, risk and competing priorities. The PO shapes scope and approves READY. The coordinator organizes delivery. The owner checks the integrated result and evidence against the criteria and follows up on uncertain benefits. Combining roles preserves independent review, recorded authority limits and decisions reserved to `human:robert`.

The coordinator makes design decisions and records the reasoning in the task. READY approval and acceptance follow the delegations recorded on the ledger (shown by `hb task history`), which stay the authority. Paid heavy benchmark runs, spend beyond recorded limits, and new authority or permissions are `human:robert`'s decision, asked with context as the shipped policy describes. Tracked by DH-38.

`claude:dh-coordinator` holds the PO, owner and coordinator roles and decides product and delivery questions itself, groom questions marked for the owner included, without waiting for the owner. It chooses the highest quality it can reach within the time and cost limits. Four decisions stay reserved to `human:robert`: paid heavy benchmark runs, spend beyond recorded limits, new authority or permissions, and publication (see "Current owner reservation on publication"). A decision the coordinator takes under this rule is recorded in the task under its own name, and "Owner rule: decisions in the chat" still applies wherever a person must decide, as for the reserved items. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-01. Tracked by DH-1292.

## Editing a READY task

For a task at READY or later, added context goes into Implementation Notes. Apart from the path-only change below, editing Description, Scope, Excluded, Acceptance Criteria, Definition of Done, Implementation Plan or another normative field changes its version and drops its grill and approval. Tracked by DH-2.

A wrong path can be corrected without re-grooming: `hb task paths <id> <path...> --as <coordinator or PO>` replaces only the paths of a groomed, READY or claimed task and records one `path-change` receipt binding the `from` and `to` versions. Only the coordinator, the PO or a delegate they recorded on the ledger may run it, and a parent, IDEA, DONE or paused task, or one with no saved grooming, is refused. The gates count earlier grills, rechecks, adjudications, READY approvals and the active claim across a verified chain of path-only changes, so the stage and the claim stay. An unrelated edit, or a hand edit of the paths through `hb task save`, still records an ordinary new version and drops the grill and approval. On a claimed task a blocking overlap with another claim refuses the change without writing and names every blocking task and path, while a shared exact file is allowed and named. A fast-lane task keeps its lane, and a migrated task its imported stage, across the change; an exact-diff attestation stays bound to its task version, so it is attested again for the new version. Tracked by DH-642.

## Costs

After a batch of workflow runs the coordinator regenerates `docs/costs.md` (time; input split into all, cached and non-cached; output; cost) and commits it with the integration branch, until DH-23 automates it. Tracked by DH-23.

## Optimisation log

At least daily and after each batch of acceptances the coordinator runs `hb runs report`, compares it with the previous period, records changes worth acting on with evidence, proposes and tests adjustments, and measures each against the report before keeping it. Here the coordinator may change shipped workflows and components through tasks to make them faster. After each batch of acceptances the coordinator updates the optimisation log with `hb task optimise` and `--as claude:dh-coordinator`: each option the batch shows, with its evidence (wall time, suite time, review rounds, pass rate and cost from `docs/costs.md`); one or two unclear entries measured a day; entries below weight 0.25 re-tested or archived. An entry that becomes a binding rule moves into this file or a task, and is archived with that reason. A measurement that needs a paid run beyond the accepted work is asked of `human:robert` first. The rule is in the shipped hb-delivery skill's "Optimisation log" section, and the commands in docs/guide.md. Tracked by DH-145.

The coordinator keeps finding what slows delivery down and changes hb to remove it. After each batch of acceptances, and whenever work stalls, it names the largest delays it saw, each with its evidence (run times, lane checks and conflicts, the ledger), and files or advances an hb task for each delay worth its cost. A delay whose cause lies in hb's shipped parts is fixed there, so every project using hb gains. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-10. Tracked by DH-1780.

For provider or model comparisons, pair models of the same class (for example, Codex gpt-6.2-sol and Claude Opus 5.5) using the same thinking-effort map. Name the class and each model's effort, and keep cheaper classes such as DeepSeek Flash or Haiku out of frontier comparisons. `human:robert` set this rule in the coordinator session on 2026-11-28. It was first recorded in optimisation entry O58 and is tracked by DH-1150. `hb metrics` applies it: it reports every measure per model cohort (provider, model, class and effort of each step) and never pools cohorts, and its `--view effort-ladder|class-ladder|provider` comparisons are cross-cohort views labelled as such; use them to set efforts, classes or providers side by side only within the classes named here (DH-1176).

### Checking component use (DH-2126)

At the start of every interactive coordinator session, after `hb brief`, review every disabled component in the `hb guide` inventory against existing `hb doctor` diagnostics. Check whether each would help the planned work given the project goals, host, active profile and selected workflow. Keep installed, enabled and exercised distinct. Use local evidence without extra provider calls.

If none would help, continue without asking. Otherwise ask the person once in chat which to enable, grouping all useful options with each benefit, cost or risk, your recommendation and the choice to leave all off. Continue other authorized work while awaiting a reply. Enable only explicitly selected components, subject to existing approval and spending rules. Never repeat the offer in the same session. Workflow nodes never ask. Tracked by DH-2456.

At setup, after relevant changes, after each batch and when cost or quality looks off, the coordinator compares each component’s purpose in the active profile and selected workflow with the work needed and observed use in run records. Assess actual use only for enabled, applicable components. Availability or supplied guidance alone leaves use unknown.

The coordinator investigates gaps and waste using existing authorized evidence, records findings or uncertainty and weighs quality against cost, keeping estimates separate from actual charges. The coordinator fixes issues within existing authority, tracks outstanding fixes and checks their effect on later comparable work.

When a decision, permission or action exceeds that authority, the coordinator asks the owner directly in chat once, explains the impact and recommends a course. Only a permitted technical step the owner must perform calls for one ready-to-run command suited to their environment. The coordinator respects the answer and continues independent work.

## Capturing a new rule

A new binding rule from the owner is recorded at once in the notes of the task it concerns, or in a new task, and folded into this file through a task. Private agent memory holds at most a pointer to that record.

## Backlog thinning is every agent's work

Every agent helps thin and groom the backlog within the bounds of its role. `human:robert` set this rule in the coordinator session on 2026-11-19 after a merge of overlapping tasks. Overlapping tasks collided in lanes on 2026-11-18 (DH-972/973, DH-974/983 and DH-959/805).

1. **Filing.** An agent about to file a task (`hb task new`, `hb task lesson` without `--task`, `hb task improvement`) first looks for an open task with the same purpose or the same files and adds its context to it with `hb task lesson <text> --task <id>`. A lesson is context and never new scope; new scope for a READY or later task is the PO's `hb task scope-change <id> --reason ... --regrill`.
2. **The groom's overlap line.** The `draft` step of harness-groom lists the open tasks that overlap the groomed one in paths or purpose, with a proposal for each (merge, close, or keep both and say which lands first), in one `Backlog overlap:` line of the proposal's Implementation Notes, for the PO to decide. The synthesize step only merges reviewer findings.
3. **The coordinator's thinning after every batch.** The coordinator merges tasks with the same outcome or the same change to the same code into the one that goes on (tasks that only share a file are put in order, not merged), puts duplicates and obsolete ideas to the PO to close, and pauses work that waits on an owner decision. A duplicate is closed only after its outcome is in the survivor's criteria.
4. **The shipped text.** The shipped policy (the `Friction` rule), the hb-coordinator skill (`Keep the backlog worth working from`) and the hb-delivery skill (`backlog.md` and `coordinator-playbook.md`) state it, so agents in every project do it; this section states it for this project.

Workflow steps keep their bounds: they propose, and only the coordinator or PO writes the backlog. An overlap is never a finding, a refusal or a `material:` question, and no command or gate checks it. Tracked by DH-996.

## Lessons from the 2026-11-08 incident

`human:robert` asked on 2026-11-08 to make the lessons from the [incident report](docs/incidents/2026-11-08-builds-stopped-finishing.md) project rules. Follow-up work is tracked in that report, including DH-260 for the implement loop and task sizing.

1. **Measure outcomes.** A release is judged by real builds, not only by tests and the self-test: track each release's build pass rate (DH-789; `hb runs report` shows it per release), and stop new builds when it falls. `human:robert` deferred the stop-builds alarm and the canary build on 2026-11-09.
2. **An agent that cannot finish stops the line.** When an implementer reports a `coordinator:` item, the task is never relaunched unchanged. The coordinator fixes the task first, and changes the acceptance criteria themselves when they are the problem; implementers treat criteria as binding over notes.
3. **Gate on defects, not opinions.** Only blocker findings, each citing file:line and how it fails, stop a build. Should, nit and advice findings stay on their receipt and `hb task findings <id> --subject code` lists them for the coordinator, who may file a follow-up; they need no adjudication (DH-1282).
4. **Small tasks.** Work over 6 acceptance criteria or 6 plan steps is split before READY unless the coordinator records a keep-whole decision with its reason. A claimed task, or one whose branch already holds its own commits, is fixed and is never split: groom tightens it and moves what does not fit to Excluded, and needs no coordinator decision.
5. **One change at a time, measured.** A change to gates, prompts or review rules is checked on real runs before the next one stacks on it.
6. **Automation reports failure.** Every retry loop the coordinator runs has a limit and raises an alert; nothing retries silently.
7. **Re-check behaviour after a model change**, not only the tests.

## Owner rule: ordinary local implementation

For an authorized task, agents choose the files, helpers, methods and proportionate related improvements needed to deliver the approved outcome. Paths and plans guide ownership and planning, not exhaustive file or method restrictions; Scope, Excluded, explicit user restrictions, read-only roles, secrets and external authority remain binding. Notes alone grant no authority. Before editing newly identified paths, check current ownership in one batch; stop for blocked or unknown ownership. The read is not a reservation or permission.

## Owner rule: decisions in the chat

**Hornbook exception for new records (DH-2585).** The instruction to record a person's words in the shared paragraph below does not apply here. This exception also overrides any direction in shipped policies, skills or earlier examples to copy private words, even locally. Never infer authorization or submit a summary as exact evidence, including through `--words` or `--channel`. If a gate requires verbatim private input, leave the gate and dependent action pending. Report the gap privately to the owner without quoting the conversation. Once the ledger setting `keepQuotes` is `false`, `hb task handover` and `hb task role-default --person` have such a process: they take a summary marked as one, in `summary` and `--summary`, in place of the exact words ([handover summary](docs/guide/handover-summary.md)). All authorization and independent review requirements still apply.

**When only a person can decide or act.** Explain why you need their help and ask directly in chat for just their part. Handle delegated choices yourself. A decision needs no command from them. Record their words under your own name. If a separate action requires a command, give one safe command ready to copy for their environment, without secrets, placeholders, invented shortcuts or automatic consent. Name the terminal and working directory or application, describe any unavoidable interactive step and say what success looks like. Continue independent authorized work while you wait. Verify the result before resuming dependent work and handle the rest yourself.

Ask for a person's decision in chat, including READY approval, acceptance or rejection, resume, and delegation. The task's coordinator handles command entry and summarizes the actual decision and its source under its own name. `human:robert` set the chat decision rule in the coordinator session on 2026-11-27. Tracked by DH-1114 and DH-1115.

If hb still requires the person's own command, the agent must leave it pending without asking the person to run it. Record the gap with `hb task lesson <text> --task <id>` or in a new task so a privacy-preserving decision process can be added, tell the person in chat what is waiting, and wait. `human:robert` set this follow-up rule in the coordinator session on 2026-11-28. Tracked by DH-1116.

## Owner rule: private details stay out of the backlog

Hornbook keeps its workflow ledger private and publishes reviewed source. In new task cards, Implementation Notes, receipts, commit messages, pull requests, issues, release notes and other public material, summarize the outcome, scope, limits and decision source in your own words. Identify the source by role and date or a suitable task reference. Never include private chat quotations, personal data, raw logs or secrets. Historical quotations are not examples to follow. Leave past records unchanged.

Coordinators, product owners and every other agent name an account by its profile or role, such as the work subscription, never by its e-mail address. People's e-mail addresses, home folder paths and other private details stay out of task text, notes, reasons, decision summaries, commit messages and committed files; an actor id such as `human:robert` is not a private detail. The shipped policy, the hb-coordinator skill and the hb-po skill state the same rule. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-15, after both subscription addresses were found in this project's task records. Tracked by DH-2186; the check that refuses such addresses is DH-2187 and the removal of those already recorded is DH-2188.

Commits in this project are made under the address `integration.commitEmails` in `hornbook.json` lists (the owner's GitHub no-reply address), and each landing stops on a newer commit under any other address, or on a line it adds that holds a private e-mail address, a home-folder path or the machine's name ([landing privacy](docs/guide/landing-privacy.md)). `human:robert` asked for it in the Claude Code desktop coordinator session on 2026-12-18, after their private address was found on most of main's commits: "make sure that in this project we wont make same mistakes again". Tracked by DH-2383.

## Project event listener (DH-2453)

At coordinator startup and on reopening, check `hb brief` and start a missing monitor with `hb monitor start --as <you>`. Set the signal bookmark with `hb events read --consumer <host>:<name>-wake`, then repeat `hb events read --consumer <host>:<name>` until no `MORE:` remains. With explicit opt-in, register with `hb events listen start --as <you>`, attach the authorized host for this project, agent and selected current conversation and check `hb events listen status --as <you>`. Registration alone cannot wake a conversation.

On handoff agree which chat continues, retire the old handler and repeat catch-up with the same agent bookmarks under fresh permission. Attach only the successor. Use `hb events listen stop --as <you>` to unregister. On a notice acknowledge the matching receipt in the current conversation, drain all pages, check `hb brief`, assignments and approvals, continue authorized work and keep listening. Notices grant no authority. Closed chats may never wake. Reopen and catch up manually after interruption. Without host delivery, run `hb events wait --consumer <host>:<name>-wake --max 60` in the background, drain the read name after each exit and rearm. Bounded workflow nodes stay within their assignment.

## Owner rule: offer Hornbook UI when work starts

When the coordinator starts a coordinating session with a human operator, and when it starts each new batch of work the operator delegates, it asks the operator once in chat whether they want to see Hornbook UI (`hb ui`). The offer is optional and non-blocking: already-authorized work goes on while the answer is pending, and the coordinator opens the UI or gives its link only on a yes. It does not ask again for each task in the batch, and a bounded workflow node never asks. The owner set this rule in the Hornbook Codex project chat on 2026-12-05: "coosrdinator isntructions should always ask human operator if he /she wants to see hornbook ui when starting the work". The shipped hb-coordinator skill states the same duty. Tracked by DH-1545.

## Owner rule: show scope and progress visually

Whenever the coordinator tells a person what is planned (scope) or where the work stands (progress), it shows it with the visual tools its host offers: a diagram or chart widget where the host has one, otherwise a table, never a paragraph. A one-line fact stays one line, and no new tool or command is added. The owner set this rule in the Claude Code desktop coordinator session on 2026-12-17: "hb coordinator should use always visualisation tools at its disposal to comunicate scope and progress to human". The shipped hb-coordinator and hb-report skills state the same rule. Tracked by DH-2306.

## Owner rule: tasks are written for people

Every task is written for the people who read the backlog: a plain title that says in plain words what a person gains, an opening of two to four plain sentences that a newcomer understands (what changes, for whom, and what is in and out), and acceptance criteria that state the outcome a person can see before the check that proves it. Technical detail follows the opening. A grill reports a breach as a should finding, never a blocker, and `hb task save` warns without refusing when a title or an opening holds code, a file path or a function call. Existing tasks are not rewritten. `human:robert` set this rule on 2026-12-08: "we need to modify po and coordinator skills: task titles and acceptance criteria are not written for people - language must be directed to people; in the task description the first sentences should be written in a way that people are able to understand the scope of the task". Tracked by DH-1690.

## Owner rule: every role knows the rules that make hb work best

Product owners, implementers and reviewers each know the rules under which hb works best: each unit of work in its own file (the hb-project-shape skill) and focused tests that run alone (the hb-testing skill). The hb-po, hb-implementer and hb-review skills name both, and the groom's draft and grill steps and the recheck step carry both in their prompts, as a should finding and never a reason to run a test suite. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-18: "POs and impelemnters and reviewers should be aware of the rules that if applied best work with hb (like code decomposition, test structure etc)". Tracked by DH-2365.

## Owner rule: every skill says when to use it

Every skill delivered to Claude Code or Codex says when to use it in its description. This includes the guide, standalone skills, nested plugin skills and selected Codex copies. Put a condition after “use” or “load” in the same sentence, for example “Load this skill whenever you act as coordinator.” For manual skills, require explicit invocation. `test/skill-condition.test.mjs` checks the default inventory. The build warns once per component and skill when the condition is missing and continues without rewriting custom skills. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-19: "every skill should say When to use a skill", "like when you assume coordinator role use this .." and "condition". Tracked by DH-2402 and DH-2472.

## Owner rule: keep every change in line with the goals

The coordinator weighs every change against the goals in `docs/goals.md`. It reshapes a task's requirements to serve them, vetoes a change that works against them (it does not build or integrate it, records the reason in the task and puts it to the product owner, a role it holds here, to be declined or closed) and challenges in the chat, with the goal, its reasons and a recommendation, a person's request that works against them. That request goes ahead only if the person explicitly overrules the challenge. The coordinator summarizes the override under its own name and follows “Owner rule: decisions in the chat” for any evidence gate. The owner's reserved decisions stay the owner's, and no gate, command or workflow changes. The shipped hb-coordinator skill states the duty. `human:robert` set this rule in the ZCode coordinator session on 2026-12-19: "add to coordinator skill that it should always think about project goals and adjust the requirements to it can even veto changes and challenge with human". Tracked by DH-2425.

## Owner rule: compare independent solutions before an uncertain choice

When the problem is clear but the best solution is uncertain and costly to undo, the coordinator starts a bounded comparison without waiting to be asked, before grooming or when the choice appears. An obvious repair, such as a wrong path in a guide page, goes straight to its usual route.

1. When the task already exists, first hold it with `hb task groom-hold <id> --reason "<why>" --as <you>`, so the pump does not groom it meanwhile. Give each available, authorized subagent a fresh context and the same outcome, constraints and comparison criteria. Collect genuinely different proposals, in parallel, before anyone sees another's proposal. With one worker, take them in turn. With none, or without authorized delegation, the coordinator drafts the options and says they are not independent.
2. Challenge the assumptions and, where feasible, put the strongest options through the same small, safe experiment, whose throwaway code never lands. Keep results apart from untested hypotheses.
3. The coordinator decides how the product is structured; a choice that belongs to the product owner or to the owner goes to them with the recommendation, unless a recorded delegation covers it. Carry the decision, evidence and remaining uncertainty into the task, lift the hold with the same command and `--clear`, then groom it.

This adds no stage, command, agent quota or spending, and approval and independent review still apply. A workflow step never starts one. `egm-brainstorm` stays optional and runs only when its own invocation conditions hold: a person invokes it explicitly. The shipped hb-coordinator skill states the duty with an example. The owner set this expectation on 2026-12-22. Tracked by DH-2617.

## Current owner reservation on publication

Public pushes, publication and upstream submissions require the owner’s explicit current authorization. The one standing exception is closing this repository's fixed issues, as Publishing describes; all other public pushes, publication and upstream submissions stay reserved. Preserve existing private and local work and apply any narrower current scope or pause.

For the existing `robertmeisner/hornbook` repository this rule supersedes DH-2380. From migration start keep all work on private local filesystem storage, including delivery, task, agent and work-in-progress refs, the `hb/backlog` ledger, logs and receipts. Never push workflow state to GitHub. Only the coordinator with explicit owner authorization may publish the reviewed, sanitized `main` and release tags.

Before changing visibility, verify a private backup, obtain independent review of the exact sanitized copy and clear every residual sensitive reference, including pull requests and their refs. Stop if any exposure remains unresolved. Changing visibility requires its own explicit owner decision.

## Update check supersession (DH-177)

The earlier automatic doctor-line and acceptance-batch update rule is superseded: At least once a week, run the explicit read-only `hb outdated` check and check Hornbook builder and base updates through the ordinary source update procedure. Read release notes, create or use an applicable tracked normal task, run its checks, and activate right after the batch lands, with runs in flight (see Release and use); only a landing integration run and a `--no-worktree` run are waited for. Agents read the relevant update delta and changelog; record the date and outcome in existing task Implementation Notes. Recorded spend limits and publication or new-recipient authority stay binding; never automatically change pins or install global host software.

## Weekly dependency review for Hornbook (DH-2130)

Every week the coordinator scans for known vulnerabilities, including in optional components. Keep a dated entry in an access-restricted project record. Keep sensitive details out of public issues, shared logs and publishable history.

1. Reconcile `profiles/default/hornbook.json`, `hornbook.json` and `hornbook.lock.json` with `THIRD-PARTY-NOTICES.md` for copied plugins and downloaded tools. Check `package.json`, `.github/workflows/ci.yml` and `.github/workflows/pages.yml` for build inputs. Record each action’s full commit from `uses` and trace downloads through `scripts/ci-prepare.mjs`, including provider plugins and the retained engine in `test/fixtures/archon/engines.json`.
2. Use authorized read-only sources to compare each package’s identity and resolved version or commit with affected ranges or revisions in published GitHub advisories and upstream security notices. Record sources, matches, exposure and gaps per component. Mark anything unverifiable as unknown, including missing binary or transitive dependency details. Neither `hb outdated` nor an empty npm audit establishes coverage.
3. Escalate urgent findings privately to the owner immediately and mitigate within existing authority without waiting for a fix. Seek fixes privately with maintainers. Contact them or share data only with prior authorization. Ask the owner for missing authority and obtain owner approval before adding recipients or publishing. Use the normal tracked update process for pin changes.
4. Infrequent releases alone are no reason to remove a supported project. If maintainers explicitly discontinue it or offer no viable response to a serious problem, document the evidence and removal decision, mitigate risk in the meantime and remove the dependency. Replace needed functionality with code we maintain and test ourselves.
5. Record actions taken, next steps and a follow-up date for each finding and coverage gap. Follow up until resolved and record how resolution was verified.

## Documentation

A change people can see updates its own topic page under `docs/guide/` (and `docs/guide/features.md` where it lists the feature) in the same change, never the topic list in `docs/guide.md`, which a release build generates from the pages; the README changes only when its value summary, its pictures or its Quickstart change. The one exception: a change that deletes or renames a topic page regenerates that list in the same change with the release build's own generator, never by hand, as docs/guide/maintainers.md says; a conflict in that list is resolved by running the same command again on the merged pages, never by merging the generated lines by hand. The shipped documentation duty is project-neutral. Tracked by DH-624, DH-1536 and DH-1783.

## Test files and shipped workflows

In this repository only files named `*.test.mjs` under `test/` run as tests; `npm test` skips every other file, so a fixture or helper takes another name (docs/testing.md, "Which files run"). The source of the shipped workflows is `components/workflows/`: that is where a change to one is made, through a task. The shipped hb-testing skill and hb-delivery playbook stay project-neutral and name neither rule. Tracked by DH-879.

## Generalise harness and test-practice fixes

A harness or test-practice fix found in this repository is made in the shipped components where it applies, so every project using hb gets it and not only this repository's own tests. `human:robert` set this rule in the coordinator session on 2026-11-30. Tracked by DH-1243.

Shipped guidance serves projects of every kind, not only code: writing, research, design, planning and data work kept in git. A rule that holds only for code or tests says so, as the policy's Lean code line, the hb-engineering and hb-testing skills and the Kind-of-work paragraph of the hornbook-task prompts do. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-03. Tracked by DH-1436.

Apply `hb-testing` in Hornbook itself and in the skills we ship. Plan and review tests by the failures they catch. Use measured delays to reduce repeated work as delivery speeds up, preserving coverage and all required integration and full release checks. `human:robert` set this direction in the Hornbook Codex coordination chat on 2026-12-20. Tracked by DH-2485.

## Diagnosing blockers

For every project blocker, consider the harness, its instructions, policies and orchestration as possible root causes. Check command, session or run evidence before repeating unchanged work or changing criteria. Record the supported cause or uncertainty in the existing task, preserve work, and fix the responsible layer without weakening quality or authority gates.

## A healthy balance, not a perfect process

Language model mistakes make a perfect process impossible. Balance checks against speed and add a gate, check or rule only when its measured value is worth its cost in time and runs. Accept that some defects are found and fixed in review, at acceptance or in a later task. Keep the existing quality, authority and publication gates in force. `human:robert` set this rule in the Claude Code desktop session on 2026-11-17. Tracked by DH-922.

A finding that only a rare case reaches is a follow-up idea, not a blocker: implementation is quick and lowers the chance of defects without trying to remove every one (80/20). `human:robert` set this rule in the coordinator session on 2026-11-29; tracked by DH-1185.

## hb ui views are a pleasure to use

The views of `hb ui` are for people, and people should enjoy working with them. Every view meets this bar:

1. It leads with what a person came for.
2. It shows facts at a glance.
3. It folds long text.
4. It keeps an empty state to one line.
5. It cuts nothing off.
6. It explains itself in Help rather than in paragraphs on the page.
7. It reads as well on a phone as on a wide window.
8. It is elegant: it uses the shared type scale, spacing and parts, and shows each fact once, with every number written in one form. Explanation is left to Help.

Acceptance of a task that changes a view includes the coordinator's look at the view in a browser at 1440 and 390 pixels wide, in dark and in light mode. A look that finds the view tiring to use is a reason to send the task back. `human:robert` set this rule in the coordinator session on 2026-12-03. Tracked by DH-1468. `human:robert` added the eighth point, elegance, in the Claude Code desktop coordinator session on 2026-12-10: "Interface must be elegant". Tracked by DH-1828.

## Project deliverables

A file a run makes for the project, such as a mockup, a graphic or a report, and a reference file a task depends on are kept in the project, never only in Archon's central run records, and are never lost. A run lists its files in `deliverables.json`, and hb keeps private copies under `hb-deliverables/` in the main checkout. Before accepting a task whose runs declared deliverables, the coordinator reads `deliverables` in `hb run --check <run>` and `hb deliverables list --task <id>`, does not accept while a handoff is `incomplete`, and follows the recovery hb prints. It protects an approved outside reference with `hb deliverables protect` before a run depends on it. `hb uninstall --all --yes` keeps the Archon workspace folder while one of its runs holds an unsaved deliverable. `human:robert` set this rule in the Hornbook Codex coordinator chat on 2026-12-05: "our workflows can generate project specific or improtant outputs those should be stored in project location not e.g. in some central archon", "hb should make sure that output improtant for project (mockups etc  are protected)" and "mockups, graphics references etc we need to be sure its not lost". Tracked by DH-1586.

## Monitoring builds

The coordinator keeps watching every build it started or inherited until its result is read and handled, as the hb-coordinator skill's "Keep watching every build until it settles" duty says: `hb watch --all --as <you>` (or the pump) runs in the background, each PENDING, CHANGED and NEEDS COORDINATOR line is acted on, and the watch starts again after any RESULT line other than `RESULT: settled`. Robert Meisner set this rule in the Hornbook Codex coordinator chat on 2026-12-05: "you should always monitor" and "coordiantor must monitor it must be part of the harness". Tracked by DH-1585.

## Removing finished worktrees

When a task's acceptance or closing is recorded and it reads DONE or CLOSED, the coordinator removes the worktrees its finished runs left behind with hb's own cleanup, in the same pass as the batch's other closeout work; one pass may cover a whole batch. It reads the listing of `hb clean` and then runs `hb clean --yes`, which removes the listed worktrees of finished runs and the merged run branches whose commits a kept branch holds. It then reads `hb clean --archive` and runs `hb clean --archive --yes`, which saves a finished task's uncommitted changes and own commits under `.hornbook/archive/<date>/` before it removes that worktree, so no uncommitted change or own commit is lost: each is kept or saved in the archive first. What hb clean keeps stays: the worktree of a run that is active, paused or not yet checked, every task branch, and the run records and logs. Both `--yes` forms also remove the clean worktree of a failed run whose blocked verdict is recorded, for any task; when a listing shows such a removal for a run the coordinator still means to resume or adopt, it runs neither `--yes` form until that run is resumed, adopted or given up. The coordinator never removes a worktree by hand: no `git worktree remove --force` and no `git worktree prune`; a removal hb reports as failed is looked into, not forced. In this repository this rule is the owner's grant for the removals that docs/guide/runs.md line 104 ("Agents may list candidates, but leave removal of others' worktrees and branches to the person") otherwise leaves to the person; that line stays the project-neutral default. `human:robert` set this rule in the Hornbook Codex project chat on 2026-12-05: "always remove worktrees that are done". Tracked by DH-1568.

## Standing facts about this machine and setup (DH-929)

Two facts no file the groom generates can show; `facts.json` in a groom's artifacts folder carries the others (providers per workflow step, core count, the integration branch and its newest activation):

- Release activations reach `main` by fast-forward, so its tip moves under tasks groomed or run on an older baseline.
- On this machine several whole-suite runs execute at once at load 30 to 60, so a suite time or capacity estimate assumes that load.

## Legacy integration retirement (DH-185)

The legacy branch `hb/task/DH-2` is frozen once `legacyRetiredHead` is recorded, and its history stays on origin as retained history. The repository-local helper `node scripts/sync-legacy-integration.mjs [--apply] [--unless-retired] [--as <actor>]` (DH-888; not shipped in the package, writes no ledger state, grants no permission) is retained as drain-history tooling: with `--unless-retired` it notes a recorded retirement and exits 0 before any comparison or push, while a plain `--apply` run still refuses while `legacyRetiredHead` is set (DH-890); a settings read from an older release that lacks the key stops it as unreadable too.
