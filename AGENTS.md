# Hornbook project rules

These are the rules for the Hornbook repository. The shipped policy (`components/policy/policy.md`) and the hb-delivery skill still apply; this file adds the rules specific to this project. `human:robert` is the owner and `claude:dh-coordinator` is the coordinator. Roles and delegations are set by the receipts on the backlog ledger, shown by `hb task history`; that ledger, not this summary, is the authority.

This file holds the rules for everyone. If you coordinate, or work with a person in an interactive session, first read [docs/coordinator-rules.md](docs/coordinator-rules.md) in full, in parts if your tool cuts long output, and again after your context was summarised: its rules bind you. Three of them concern every agent:

- Every code change goes through a claimed task and hb's workflows. An interactive session starts with `hb brief`.
- Public pushes, publication and upstream submissions require the owner’s explicit current authorization. Workflow state (the ledger, logs, receipts and task branches) is never pushed to GitHub. Upstream proposals are small, name the root cause in the upstream source with a minimal reproduction, and never mention Hornbook, hb or its workarounds.
- Every command that starts new model-backed work on Hornbook itself takes `--profile claude-subscription`. Never switch the profile or the model silently. When the profile or its model is not available, the work stays pending: no older model, other provider or paid API route takes its place.

## Working on hb itself

Hornbook (hb) gives a project one setup for AI agents: rules and skills, a task ledger, and workflows that build, review and land tasks. This repository is its own source. Change the shipped parts where they are written, in `components/`, `src/` and `docs/`; the copies in `.archon/workflows/hornbook/`, `.hornbook/` and the installed `hb-*` skills come from a built release, and the next one replaces them. Lines that say never to change a shipped workflow are for projects that use hb.

hb must also work from a linked worktree, which has no run records of its own; in a project that keeps its tasks and branches on a private remote instead of origin; beside runs and projects on an older release; on Windows; and in projects that are not code. When you draft a task, name the ones the change touches.

## Workflow nodes are bounded

Inside a workflow node an agent performs only that node's assignment, once. It does not start workflow runs, claims or backlog writes because of the rules in this file; rules that ask for those address the coordinator and interactive sessions, as the Orchestration line of the shipped policy says.

## Owner rule: contributions to Hornbook (DH-2561)

Direct outside contributors to GitHub Issues for bugs, ideas and typos. Only repository collaborators may open pull requests in this repository. Keep security reports private as described in [SECURITY.md](SECURITY.md).

## Backlog thinning is every agent's work

Every agent helps thin and groom the backlog within the bounds of its role. `human:robert` set this rule in the coordinator session on 2026-11-19 after a merge of overlapping tasks. Overlapping tasks collided in lanes on 2026-11-18 (DH-972/973, DH-974/983 and DH-959/805).

1. **Filing.** An agent about to file a task (`hb task new`, `hb task lesson` without `--task`, `hb task improvement`) first looks for an open task with the same purpose or the same files and adds its context to it with `hb task lesson <text> --task <id>`. A lesson is context and never new scope; new scope for a READY or later task is the PO's `hb task scope-change <id> --reason ... --regrill`.
2. **The groom's overlap line.** The `draft` step of hornbook-groom lists the open tasks that overlap the groomed one in paths or purpose, with a proposal for each (merge, close, or keep both and say which lands first), in one `Backlog overlap:` line of the proposal's Implementation Notes, for the PO to decide. The synthesize step only merges reviewer findings.
3. **The coordinator's thinning after every batch.** The coordinator merges tasks with the same outcome or the same change to the same code into the one that goes on, puts duplicates and obsolete ideas to the PO to close, and pauses work that waits on an owner decision. A duplicate or merged task is closed only after its outcome is in the survivor's criteria. In this thinning, and when an agent writes new tasks, put small repairs of one theme or one file that nobody has claimed together into one task, each part with its own criterion that a person can see, until the task fills one build: in code and text roughly 100 to 600 changed lines where a strong model builds and up to about 300 with another one, in other work as much as one person reviews in one sitting. Different themes, risky changes and work that needs another approval stay separate, and are put in order where they share a file. One urgent or lone small repair is still a task of its own. The owner gave this direction on 2026-12-24. Reason: every task pays the same price for its start, checks, review and landing, however small it is. Tracked by DH-2819.
4. **The shipped text.** The shipped policy (the `Friction` rule), the hb-coordinator skill (`Keep the backlog worth working from`) and the hb-delivery skill (`backlog.md` and `coordinator-playbook.md`) state it, so agents in every project do it; this section states it for this project.

Workflow steps keep their bounds: they propose, and only the coordinator or PO writes the backlog. An overlap is never a finding, a refusal or a `material:` question, and no command or gate checks it. Tracked by DH-996.

## Owner rule: ordinary local implementation

For an authorized task, agents choose the files, helpers, methods and proportionate related improvements needed to deliver the approved outcome. Paths and plans guide ownership and planning, not exhaustive file or method restrictions; Scope, Excluded, explicit user restrictions, read-only roles, secrets and external authority remain binding. Notes alone grant no authority. Before editing newly identified paths, check current ownership in one batch; stop for blocked or unknown ownership. The read is not a reservation or permission.

## Owner rule: private details stay out of the backlog

Hornbook keeps its workflow ledger private and publishes reviewed source. In new task cards, Implementation Notes, receipts, commit messages, pull requests, issues, release notes and other public material, summarize the outcome, scope, limits and decision source in your own words. Identify the source by role and date or a suitable task reference. Never include private chat quotations, personal data, raw logs or secrets. Historical quotations are not examples to follow. Leave past records unchanged.

Coordinators, product owners and every other agent name an account by its profile or role, such as the work subscription, never by its e-mail address. People's e-mail addresses, home folder paths and other private details stay out of task text, notes, reasons, decision summaries, commit messages and committed files; an actor id such as `human:robert` is not a private detail. The shipped policy, the hb-coordinator skill and the hb-po skill state the same rule. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-15, after both subscription addresses were found in this project's task records. Tracked by DH-2186; the check that refuses such addresses is DH-2187 and the removal of those already recorded is DH-2188.

Commits in this project are made under the address `integration.commitEmails` in `hornbook.json` lists (the owner's GitHub no-reply address), and each landing stops on a newer commit under any other address, or on a newer commit's message or an added line that holds a private e-mail address, a home-folder path or the machine's name ([landing privacy](docs/guide/landing-privacy.md)). `human:robert` asked for it in the Claude Code desktop coordinator session on 2026-12-18, after their private address was found on most of main's commits: "make sure that in this project we wont make same mistakes again". Tracked by DH-2383.

## Owner rule: tasks are written for people

Every task is written for the people who read the backlog: a plain title that says in plain words what a person gains, an opening of two to four plain sentences that a newcomer understands (what changes, for whom, and what is in and out), and acceptance criteria that state the outcome a person can see before the check that proves it. Technical detail follows the opening. A grill reports a breach as a should finding, never a blocker, and `hb task save` warns without refusing when a title or an opening holds code, a file path or a function call. Existing tasks are not rewritten. `human:robert` set this rule on 2026-12-08: "we need to modify po and coordinator skills: task titles and acceptance criteria are not written for people - language must be directed to people; in the task description the first sentences should be written in a way that people are able to understand the scope of the task". Tracked by DH-1690.

## Owner rule: every role knows the rules that make hb work best

Product owners, implementers and reviewers each know the rules under which hb works best: each unit of work in its own file (the hb-project-shape skill) and focused tests that run alone (the hb-testing skill). The hb-po, hb-implementer and hb-review skills name both, and the groom's draft and grill steps and the recheck step carry both in their prompts, as a should finding and never a reason to run a test suite. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-18: "POs and impelemnters and reviewers should be aware of the rules that if applied best work with hb (like code decomposition, test structure etc)". Tracked by DH-2365.

## Owner rule: every skill says when to use it

Every skill delivered to Claude Code or Codex says when to use it in its description. This includes the guide, standalone skills, nested plugin skills and selected Codex copies. Put a condition after “use” or “load” in the same sentence, for example “Load this skill whenever you act as coordinator.” For manual skills, require explicit invocation. `test/skill-condition.test.mjs` checks the default inventory. The build warns once per component and skill when the condition is missing and continues without rewriting custom skills. `human:robert` set this rule in the Claude Code desktop coordinator session on 2026-12-19: "every skill should say When to use a skill", "like when you assume coordinator role use this .." and "condition". Tracked by DH-2402 and DH-2472.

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

## Standing facts about this machine and setup (DH-929)

Facts that no file the groom generates can show; `facts.json` in a groom's artifacts folder carries the others (providers per workflow step, core count, the integration branch and its newest activation):

- A build works only from its claim baseline: it never merges, rebases, pulls or cherry-picks another branch during the run.
- A release is activated while runs are in flight, and each run finishes on the release it started on.
- This project runs hb from its own checkout (`node bin/hb.mjs`), not from the shared hb clone on this machine.
- Release activations reach `main` by fast-forward, so its tip moves under tasks groomed or run on an older baseline.
- On this machine at most three checks run at once (`heavyChecks` 3). Measured on 20 to 22 December 2026, a landing check took about 19 minutes alone and 27 beside others, so a suite time or capacity estimate uses these times; a load above 40 is a sign that something unusual runs.
