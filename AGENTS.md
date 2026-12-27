# Hornbook project rules

These rules add to the shipped policy and the hb-delivery skill. `human:robert` is the owner, `claude:dh-coordinator` the coordinator; receipts on the backlog ledger (`hb task history`) set roles and delegations and are the authority. Who set a rule and why: [rule history](docs/rule-history.md). Before a job for which a line names a section of [rule procedures](docs/rule-procedures.md), read that section: it binds.

If you coordinate, or work with a person in an interactive session, first read [docs/coordinator-rules.md](docs/coordinator-rules.md) in full, in parts if your tool cuts long output, and again after your context was summarised: its rules bind you. Three of them concern every agent:

- Every code change goes through a claimed task and hb's workflows. An interactive session starts with `hb brief`.
- Public pushes, publication and upstream submissions require the owner’s explicit current authorization. The only exceptions are the coordinator’s two standing permissions, for a further version of Hornbook and for closing a fixed issue ([limits](docs/coordinator-rules.md#current-owner-reservation-on-publication)). Workflow state (the ledger, logs, receipts and task branches) is never pushed to GitHub. Upstream proposals are small, name the root cause in the upstream source with a minimal reproduction, and never mention Hornbook, hb or its workarounds.
- Every command that starts new model-backed work on Hornbook itself takes `--profile claude-subscription`. Never switch the profile or the model silently. When the profile or its model is not available, the work stays pending: no older model, other provider or paid API route takes its place.

## Working on hb itself

- This repository is hb's own source: change shipped parts in `components/`, `src/` and `docs/`. The copies in `.archon/workflows/hornbook/`, `.hornbook/` and the installed `hb-*` skills come from a built release, which replaces them. Lines against changing a shipped workflow are for projects that use hb.
- hb must also work from a linked worktree, which has no run records of its own; in a project with its tasks and branches on a private remote instead of origin; beside runs and projects on an older release; on Windows; and in projects that are not code. A task you draft names those it touches.
- Rules here that ask for runs, claims or backlog writes address the coordinator and interactive sessions; a workflow node performs only its own assignment, once.
- For an authorized task, choose the files, helpers, methods and proportionate related improvements the outcome needs. Paths and plans guide; Scope, Excluded, explicit user restrictions, read-only roles, secrets and external authority bind. Notes alone grant no authority. Before editing newly identified paths, check their ownership in one batch; stop for blocked or unknown ownership. The check reserves and permits nothing.
- Direct outside contributors to GitHub Issues for bugs, ideas and typos. Only repository collaborators may open pull requests. Keep security reports private ([SECURITY.md](SECURITY.md)).

## Backlog thinning is every agent's work

Every agent helps thin and groom the backlog within its role. Workflow steps propose; only the coordinator or PO writes the backlog. An overlap is never a finding, a refusal or a `material:` question; no command or gate checks it.

1. **Filing.** An agent about to file a task, idea or improvement first looks for an open task with the same purpose or the same files and adds its context there with `hb task lesson <text> --task <id>`. A lesson is never new scope; for a READY or later task that is the PO's `hb task scope-change <id> --reason ... --regrill`.
2. **The groom's overlap line.** The `draft` step lists the open tasks that overlap in paths or purpose, each with a proposal (merge, close, or keep both and say which lands first), in one `Backlog overlap:` line of the Implementation Notes, for the PO to decide. The synthesize step only merges reviewer findings.
3. **The coordinator's thinning after every batch.** The coordinator merges tasks with the same outcome or the same change to the same code into the one that goes on, puts duplicates and obsolete ideas to the PO to close, and pauses work that waits on an owner decision. A duplicate or merged task is closed only after its outcome is in the survivor's criteria. Then, and when an agent writes new tasks, put small repairs of one theme or one file that nobody has claimed together into one task, each part with its own criterion that a person can see, until the task fills one build: in code and text roughly 100 to 600 changed lines where a strong model builds and up to about 300 with another one, in other work as much as one person reviews in one sitting. Different themes, risky changes and work that needs another approval stay separate, and are put in order where they share a file. One urgent or lone small repair is still a task of its own.
4. **The shipped text.** The policy, hb-coordinator and hb-delivery state this for every project.

## What you write

- **Private details.** In new task cards, Implementation Notes, receipts, commit messages, pull requests, issues, release notes and other public material, summarize the outcome, scope, limits and decision source in your own words, the source by role and date or a task reference. Never include private chat quotations, personal data, raw logs or secrets; only a receipt on the private ledger may hold short exact words where a gate needs them. Historical quotations are not examples to follow; leave past records unchanged.
- **People and accounts.** Name an account by its profile or role, never by its e-mail address. People's e-mail addresses, home folder paths and other private details stay out of task text, notes, reasons, decision summaries, commit messages and committed files; an actor id such as `human:robert` is not one.
- **Commits** use an address from `integration.commitEmails` in `hornbook.json`. A landing stops on a newer commit under another address, or whose message or an added line holds a private e-mail address, a home-folder path or the machine's name ([landing privacy](docs/guide/landing-privacy.md)).
- **Tasks are written for people:** a title that says in plain words what a person gains, an opening of two to four plain sentences a newcomer understands (what changes, for whom, what is in and out), then technical detail, and criteria that state the outcome a person can see before its check. A grill reports a breach as a should finding, never a blocker; `hb task save` warns without refusing when a title or an opening holds code, a file path or a function call. Existing tasks are not rewritten.
- **Documentation.** A change people can see updates its own topic page under `docs/guide/` (and `docs/guide/features.md` where it lists the feature) in the same change, never the topic list in `docs/guide.md`, which a release build generates from the pages; the README changes only when its value summary, its pictures or its Quickstart change. Never write or merge that list by hand. When you delete or rename a page, or the list conflicts: section "Deleting or renaming a topic page".
- **Skills.** When you write or change a skill hb delivers: section "Skill descriptions".

## Test files and shipped workflows

In this repository only files named `*.test.mjs` under `test/` run as tests; a fixture or helper takes another name (docs/testing.md, "Which files run"). The source of the shipped workflows is `components/workflows/`: change one there, through a task. The shipped documentation duty, hb-testing skill and hb-delivery playbook stay project-neutral; the last two name neither rule.

## Generalise harness and test-practice fixes

- A harness or test-practice fix found here is made in the shipped components where it applies, so every project using hb gets it. Shipped guidance serves every kind of project kept in git, not only code: a rule that holds only for code or tests says so.
- Product owners, implementers and reviewers each know two rules: each unit of work in its own file (hb-project-shape) and focused tests that run alone (hb-testing). The hb-po, hb-implementer and hb-review skills and the prompts of the groom's draft and grill steps and the recheck step name both, as a should finding and never a reason to run a test suite.
- Apply `hb-testing` in Hornbook itself and in the skills we ship: plan and review tests by the failures they catch, and use measured delays to reduce repeated work, preserving coverage and all required integration and full release checks. Test each behaviour once, at the cheapest place that catches its failure: extend the existing test first, and join tests only with the proof `hb-testing` asks for.

## Judgement

- For every blocker, consider the harness, its instructions, policies and orchestration as root causes. Check command, session or run evidence before repeating unchanged work or changing criteria. Record the supported cause or uncertainty in the existing task, preserve work, and fix the responsible layer without weakening quality or authority gates.
- Add a gate, check or rule only when its measured value is worth its cost in time and runs, and accept that some defects are found and fixed in review, at acceptance or in a later task. A finding only a rare case reaches is a follow-up idea, not a blocker. Existing quality, authority and publication gates stay in force.
- `hb ui` views are a pleasure to use. When you change, review or accept one: section "Views of hb ui".

## Standing facts

- A build works only from its claim baseline: it never merges, rebases, pulls or cherry-picks another branch during the run.
- A release is activated while runs are in flight, and each run finishes on the release it started on.
- This project runs hb from its own checkout (`node bin/hb.mjs`), not from the shared hb clone on this machine.
- Release activations reach `main` by fast-forward, so its tip moves under tasks groomed or run on an older baseline.
- On this machine at most three checks run at once (`heavyChecks` 3). Time and capacity estimates use measured times: a landing check took about 19 minutes alone and 27 beside others; a load above 40 is a sign that something unusual runs.
