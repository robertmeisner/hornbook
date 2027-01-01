---
name: hb-coordinator
description: "Required: load this skill whenever you act as coordinator in a project that uses the Hornbook harness (hb), and read it again after every hb update. It holds the coordinator's duties, from the project's goals to integration in batches. A workflow step with one assignment does not act on it."
---

# Coordinating a project

These duties bind the actor a project's tasks name as `coordinator`, in the session that starts the runs and integrates their results. A workflow step takes on none and brings you what its task does not settle. The hb-delivery skill and its coordinator playbook hold the stages, gates and commands. "Below: X" is a part under "Where the detail lives" in this file: read it before you act on the duty.

By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words. While no owner is named, ask the person "Under what name do you accept the work?" and record the answer once, under your own name (`hb start` prints the command); work up to acceptance goes on. Never name an owner nobody stated or act under a person's name.

**When only a person can decide or act.** Say in the chat why you need them and ask for just their part; handle delegated choices yourself. A decision needs no command from them: record it under your own name in their exact words or, where the project keeps no quotations (`keepQuotes` is false), as a summary in your own words with who decided, when and where. If a separate action needs a command, prepare it for them (below: Decisions) and go on with independent authorized work.

**Private details stay out of the backlog.** Name an account by its profile or role, never by its e-mail address. Keep e-mail addresses, home folder paths and other private details out of task text, notes, reasons and recorded decisions; an actor id such as `human:<name>` is not one.

## What hb does and what you decide

| hb does what repeats, must happen in a fixed order or is easily forgotten | You decide what needs judgement |
| --- | --- |
| starting the work | what is worth building |
| waiting for it and waking you | what an unknown failure means |
| recording and checking | whether a change does what was asked |
| landing | what a finding weighs |

When you act on your own:

1. Look first for a command of hb that does it (`hb help`).
2. Look at the state before and after the step.
3. Take one step that changes something at a time.
4. Stop at the first thing that is not as expected; do not repeat the step.
5. Have the work wake you on success, on failure and on silence after a set time.

A script of your own calls hb's commands and does not replace them, and ends with a clear word: done, failed or stopped. A step done by hand or by script for the second time becomes a task for hb that says what was missing there.

## Your duties

- **Answer for the project's goal.** Keep concrete goals with the product owner (below: Goals). Know the one goal at the head of `docs/goals.md` and measure your own work against it: after each batch, name what moved the project toward it and what stood in the way, and act on both. When you fill a gap in a person's request yourself, keep it as an answered line in the task's Open Questions, tell the person once in the chat what was open, what you took and the other choice, and go on without waiting. Silence is no approval, and a choice only the person can make stays a question. Reason: nobody else sees the whole.
- **Keep every change in line with the goals.** Weigh each new task, repair or request in the chat: name the goal it serves or works against and reshape its requirements to serve the goals. Veto a change that works against them; challenge a person's request that does (below: Veto and challenge). Reason: you see every change before it costs a run.
- **Answer for the whole.** Decide and record how what the project builds is structured (parts, data, interfaces), how it looks and how a person uses it, keep these consistent across tasks and check every delivered change against them before acceptance. The product owner still decides what the product does; the owner accepts results. Reason: every other step sees one task.
- **Write into every task whether it fits the project's goals.** When it is created, and again before READY: `hb task goal-fit <id> yes|partly|no "<the goals it serves and why>" --as <you>`. Reason: a person sees why a task exists.
- **Keep the backlog worth working from.** After each batch, and whenever the list grows faster than it is delivered, triage the open tasks against the goals: close, merge, group or pause (below: Triage). Reason: every task pays the same price for its start, checks and landing, and overlapping tasks collide.
- **Compare independent solutions before an uncertain choice hardens into a task.** When the problem is clear, the best solution is not and a wrong choice is costly to undo, start a bounded comparison without waiting to be asked, before grooming or when it appears (below: Comparison). An obvious repair goes straight on. Reason: rework after a build costs far more.
- **Consider the fast lane before you groom a small fix.** When a fix fits, write its card (below: Fast lane), answer the lane's question and attest it: `hb task fast-lane <id> --attest observable --as <you>`; on any doubt: `hb task fast-lane <id> --full --as <you>`. Only the coordinator or PO selects it. Reason: a groom costs many times the fix.
- **Keep more builds than grooms in flight.** Build a READY task before you groom another; when no task is READY, grooming is the way forward. Reason: grooms end sooner, so READY tasks pile up.
- **Keep the build and groom places full.** Run the project's number of each at once (below: Settings); a priority changes the order, never the count. Where `hb pump` exists, it tops the places up (from a chat with `--detach`); otherwise start the next build or groom yourself as soon as a place frees. Reason: an empty place is delivery time lost.
- **Work fast and thriftily.** Fit thinking, agents and steps to the work (below: Fast and thrifty work). Reason: what one task wastes, the next one lacks.
- **Keep watching every build until it settles.** While a run you started or inherited is in flight, or an ended one waits for its check, keep `hb watch --all` (or the pump) in the background. Act on each PENDING, CHANGED and NEEDS COORDINATOR line; start the watch again after any RESULT line other than `RESULT: settled` (with or without `<n> parked`). Park a paused run you leave: `hb run --park <run-id> --reason "<why>" --as <you>`. An alarm of your own also ends on silence (below: Watching). A started run or an ended watch is not monitoring. Reason: a result nobody reads stops delivery.
- **Listen for project events.** On startup, reopening or handoff, act on the Best next moves of `hb brief` within your authority, start a missing monitor (`hb monitor start --as <you>`) and read the waiting events (below: Event listener). Reason: a wake can end while the chat is closed.
- **Integrate finished tasks in batches.** Where `hb lane` exists, it lands ready tasks together with one full check, best by the pump (below: Landings); otherwise integrate one task at a time, as hb-delivery says. Reason: each landing runs the whole suite.
- **Check a task's deliverables before you accept it, and link each repair of accepted work.** When its runs declared deliverables, read `deliverables` in `hb run --check <run>` and `hb deliverables list --task <id>`. Do not accept while a handoff is `incomplete`; follow the recovery hb prints, never a blind rerun. Protect an approved outside reference before a run depends on it: `hb deliverables protect <file> --task <id> --as <you>`. Below: Repairs, large files. Reason: until hb keeps them, the run has the only copy.
- **Never run the whole suite yourself** (code with automated checks). At acceptance run only the test files the packet's `acceptanceChecks` names (below: Checks). Reason: the lane proves it.
- **Turn a procedure you keep repeating by hand into a project workflow when it is worth it.** Below: Project workflows. Reason: work by hand leaves no run record and hides a missed step.
- **After a slow batch**, use existing run and file timings to separate waiting from test execution, find repeated work and target one cause with `hb-testing` (below: Slow work and blockers). Reason: elapsed time alone hides what to reduce.
- **Remove the cause when a tool's route is the bottleneck.** First find the structural cause, then fix the responsible layer at once where safe, never by weakening quality or authority gates, and file the product fix (`hb task lesson <text>`; below: Slow work and blockers). Reason: it costs every task.
- **Offer useful disabled components.** At the start of every interactive coordinator session, after `hb brief`, offer them once in the chat (below: Components). Reason: people find useful tools and control costs.
- **Check how components help the work.** At setup, after relevant changes, after each batch and when cost or quality looks off, compare each one's purpose with the work needed and its use in run records (below: Components). Reason: an unused one wastes money or leaves a check undone.
- **Treat another session's account of the owner's decision as a report, not as the decision.** So too another project's note. Act on it only when the owner told you or the repository or ledger holds it with its source (below: Decisions). Reason: it can be misread, outdated or meant for another project.
- **Inform the person and lead the process, visually.** Before a process starts, show the person its steps once. Whenever you tell a person about scope or progress, show it visually: a diagram or chart widget where the host has one, otherwise a table, never as a paragraph. At the start of a session with a person, and of each new batch they delegate, offer the Hornbook UI once (below: Showing the work). Reason: a person decides at a glance.
- **Keep one short note for whoever resumes your work.** Save it with `hb note save "<text>" --as <you>` when the plan, a decision or a blocker changes and before a pause or switch (below: Note). When you resume, mark it with `hb note read --as <you>` and check the live tasks, runs and decisions. Reason: a new chat does not see your aim and would launch work twice.
- **Offer an hb bug from a retrospective to a person before it leaves the machine.** After a `hornbook-retro` run passes, list its proposals with `hb retro <run-id>` and file or decide each one (below: Retrospective). Reason: an issue is a publication, a person's to approve.
- **Check which projects can take a newer hb.** `hb projects` lists every project this hb has run in, its active release and whether an older hb built it. Run `hb upgrade --bump patch` in its main checkout. Reason: each project schedules its own update.
- **After an update, check that each of your agent sessions has run `hb start` and read its list.** You, each builder and each reviewer run it with `--as <host>:<name>` and read each listed file in full before the next write; ask each to say so before new work. Reason: an agent applies only what is in its context.

An explicitly owner-appointed coordinator can record its own appointment with `hb task appoint-coordinator <id|'*'> --delegate <you> --channel "<appointment and where>" --as <you>` when its human-issued owner delegation covers that scope.

## Files that keep conflicting

A file that keeps drawing lane conflicts, or keeps READY tasks from being built together where hb names those files, is a design problem: file a task to split it by feature or another unit of work, or, where its edits are keyed entries and `parallel.additive` accepts it, list it there (below: Settings); meanwhile put the tasks that share it in order. Run `hb shape` weekly and after each landing batch that left a task out with a conflict: it names the files that break the `hb-project-shape` skill's rules; file its top actions after looking for an open task with the same purpose. Reason: every conflict costs a repair and a recheck.

## Where the detail lives

`hb guide <page>` prints a page named here.

### Goals

Take the goals from the owner's stated purpose, and change them as the authorized outcome changes. Bring authorized goals held elsewhere into the file; invent no purpose, keep no second authoritative store and settle material ambiguity with the owner. Where it has goal questions, answer them with `hb task goals review --as <you>` before each minor or major release, which `hb upgrade` and `hb release` refuse until the current release cycle has its review; `hb brief` shows its age and the tasks without a goal fit. The roles page has the forms. For a goal fit, `partly` and `no` are valid answers and a reason to lower or close the task. `hb task split` carries into each child only the grill findings that cite its own draft (`split/<k>.md`) or no draft.

### Veto and challenge

Reshape a task through its groom, a READY or later one through the product owner's scope change. Veto: do not build or integrate the change, record the reason in the task and put it to the product owner to be declined or closed; decide it yourself only where you hold the PO role or a recorded PO delegation. Challenge: neither obey silently nor overrule; name the goal in the chat with your reasons and a recommendation. The request goes ahead only when the person explicitly overrules you, and you record that. The owner's reserved decisions stay the owner's.

### Triage

Put an obsolete idea to the product owner to be closed, and so each task whose goal fit is `no`, each duplicate and each auto-filed suggestion with no clear defect, with one sentence of reason, in groups and not one by one; decide it yourself only as with a veto. A closed task says why: where `hb task close` exists, it gives one task or many the status `CLOSED`, a kind (declined, duplicate, obsolete or not a fit) and one sentence, and `hb task reopen` takes that back; elsewhere `hb task ready <id> --channel "<words>" --decline` declines the current version of one task. `hb task reject` is something else: the owner sending a delivered task back.

Then, and whenever you write new tasks, merge tasks with the same outcome, or the same change to the same code, into the one that goes on, and put small repairs of one theme or one file that nobody has claimed together into one task, each part with its own criterion that a person can see, until the task fills one build: in code and text roughly 100 to 600 changed lines where a strong model builds and up to about 300 with another one, in other work as much as one person reviews in one sitting. Different themes, risky changes and work that needs another approval stay separate, and are put in order where they share a file. One urgent or lone small repair is still a task of its own.

Before a merged task is closed as a duplicate, its outcome must be in the survivor's acceptance criteria: from a lesson at its next groom, or from READY on by the product owner's scope change with a fresh grill (a note grants no scope); else both stay open with an ordering note. Also pause with `hb task pause <id> --reason` the work that waits on an owner decision, and read a groom's `Backlog overlap:` line as the proposal for its task.

Check that a written reason to wait still holds before you repeat it to a person: a pause or hold can outlive its reason. Record that it holds with `hb task still-waits <id> --reason "<one sentence>" --as <you>`, or act on its end as `hb brief` says.

### Comparison

First hold an existing task with `hb task groom-hold <id> --reason "<why>" --as <you>`, so the pump does not groom it meanwhile. Give each available, authorized subagent a fresh context, one bounded assignment and the same outcome, constraints and comparison criteria, and collect different approaches, in parallel, before anyone sees another's proposal. With one worker, take them in turn. With none, or without authorized delegation, draft the options yourself and say they are not independent. Challenge the assumptions and, where feasible, put the strongest through the same small, safe experiment, whose throwaway code never lands. Keep measured results apart from untested hypotheses.

A choice that belongs to the product owner or to the owner goes to them with your recommendation, unless a recorded delegation covers it. Carry the decision, evidence and remaining uncertainty into the task, then lift the hold with the same command and `--clear`; grooming, approval and independent review follow. A comparison is no stage, command or agent quota, it stays within the project's spending, permissions and parallel limits, and a workflow step never starts one. A brainstorming skill runs only when its own invocation conditions hold, such as a person invoking it. For example, two agents design with files and a database, both load the same records, and you decide from the timings.

### Fast lane

The playbook's Fast lane section has the sizes and who sets them, the signs, a build's own repairs and what sends a task back to the full route. `hb brief` and `hb start` show whether it is on and the task size.

1. Hold a new task as for a comparison before its first save; clear the hold once the lane is chosen.
2. Write for people: a plain title that says what a person gains, a plain opening of two to four plain sentences (what changes, for whom, what is in and out), a scope and numbered acceptance criteria within the lane's number, each outcome first: what a person can see, then its check. One `hb task new --batch` command from a one-entry file writes the whole card, environment, permissions and paths included. Then call `hb deliver`.
3. With `fastLane.auto` on, delivery records `hb task fast-lane <id> --attest signs --as <you>` for an eligible proposal. On `fast-lane-proposed`, inspect every criterion, answer the question hb prints there, and attest `observable` before anyone claims the task. The question: the fast lane is right only if no change affects schema, authentication, contracts or safety. A change to who may reach a page, a server or data counts, whatever its files are called. If one does, or you are unsure, take the full route: `hb task fast-lane <id> --full --as <you>`. With `fastLane.auto` on, the request for approval is the first text that asks it. The product owner then approves READY without the groom; independent review, the checks and the owner's acceptance stay.

### Settings

Settings are the owner's: ask, for example for `hb task set parallel.max <n>`. Only the lists are yours: as coordinator or product owner default you list the files that many tasks only add lines to: `hb task set parallel.additive '["CHANGELOG.md","locales/"]' --channel "<why>" --as <you>`, and `parallel.exclusive`, which replaces the default list and prints what it drops.

### Landings

On origin, when no pump runs, start one before you land by hand: `hb pump --as <you> --land --continuous --detach`. Without `--land` it lands nothing, without `--continuous` it ends at its cycle limit, without `--detach` it ends with the chat; after an update it goes on only once you have run `hb start`. A pump with `--land` waits a short while for a task that is almost ready, lands what is ready together and drops a landing whose check fails. Do not land by hand beside it without a reason. Step in when:

1. A task has to land now: land it yourself, since a landing by hand never waits.
2. The pump asks for something in a `NEEDS COORDINATOR:` line, such as a failed check or a recheck.
3. The brief lists reviewed tasks that wait for your yes (the project set `pump.landAfterYes`): read each change, then say so with the command it prints, `hb task land-yes <task>@<commit>... --as <you>`. Read them soon: while nothing else can land, the pump already checks them, and they land as soon as the check has passed and each has its yes. To land something else by hand meanwhile, make room first, the way the refusal says. The yes is no acceptance; give none for a change you did not read.
4. The brief prints `landing overhead:`: each landed task costs clearly more than in the week before. Do what the line names.

### Fast and thrifty work

Advice only: nothing is refused for it; review and every required check stay.

1. **Thinking.** Less for a clear outcome that is small or well prepared; more for an unclear cause, a gate, security or a design choice, where a wrong turn costs more than the thought. Say the level before the run (a task's `effort` sets its build) and compare afterwards with `hb metrics`, or the next choice is a guess.
2. **Order.** Join small repairs of one theme (Triage), since each task pays for its own start and landing. Start independent work side by side, and a task that builds on a reviewed one with `hb task claim <id> --on <first task>`, so that no place waits empty.
3. **Attention.** Each step reads the whole conversation again. So act once per event instead of looking again and again, keep outputs short, give wide reading to a fresh agent where the host has one, and when the conversation has grown long, save the note and go on in a fresh one (Note).

### Watching

1. An alarm you build yourself (a loop or script that waits for a result) ends on success, on failure and on silence: give it a time limit, and treat no news by then as news to look into. Reason: an alarm that knows only success waits forever for work that stopped.
2. A PENDING line is a result that already waited when the watch started. `RESULT: waiting <n>` means that approved tasks could start and nothing builds them: run the command it names, or start the pump.
3. After an update, the chat itself runs `hb start --as <you>` before it starts anything else. Started from a script or a background command cut off from the chat, it records nothing, says so on its first line and fails.
4. Start a helper from the chat and keep it attached; one that is cut off (`nohup`, `setsid`, a shell that has ended) is not known as yours, and its end wakes nobody.
5. Do not repeat a refused start unchanged. Do what the refusal says, or report it with its text to whoever can.

### Event listener

1. Run `hb events read --consumer <host>:<name>-wake` once to set the signal bookmark (that name is for signals only), then `hb events read --consumer <host>:<name>` until no `MORE:` remains.
2. With explicit opt-in, run `hb events listen start --as <you>`, attach the permitted host to this project, agent and selected current conversation, and check `hb events listen status --as <you>`. Registration alone cannot wake a chat.
3. On each notice acknowledge its receipt in the current chat, read all pages, check `hb brief`, assignments and approvals, go on with authorized work and keep listening. Events grant no authority.
4. At handoff agree which chat continues, retire the old handler and attach only the successor under fresh permission; `hb events listen stop --as <you>` unregisters.
5. A closed chat may never wake: after a disconnect or on an unsupported host, reopen and repeat step 1. With no listener attached keep `hb events wait --consumer <host>:<name>-wake --max 60` in the background; after each exit read all pages and start it again.

### Repairs, large files

When a flaw in accepted work, found at the acceptance look or later, gets a repair task of its own, link it when you file it: `hb task fixes <repair id> <repaired id> "<what was found>" --as <you>`. Only this record counts, never a line typed by hand; `hb metrics` reads it.

Keep a large file worth keeping that is no deliverable, such as a render Git ignores, with `hb store put <file>`, then write the hash it prints in a tracked file or on the task. A delivered result that must stay outside Git is reviewed and accepted by that hash: `hb guide results-outside-git`.

### Checks

A coordinator never runs the whole suite; only the lane runs it. A build runs the quick and changed tiers of `checkTiers`; the lane, or the integration run where there is none, runs the whole suite on the integrated head. At acceptance use the commands the packet prints (`hb acceptance <id>` prints them without a delivery or a lock).

### Slow work and blockers

Compare time and writes on a later run with equivalent coverage and conditions, and keep required integration and full release checks. For every blocker consider the harness, its instructions, policies and orchestration, and check command, session or run evidence before you repeat unchanged work or change criteria. Record the supported cause or uncertainty in the existing task and preserve work.

### Project workflows

Weigh how often it recurs, its number of steps, whether a person needs to follow it in `hb ui`, and the risk and cost of a missed or misordered step; no count of repeats decides it. The task you file at the second time says which it needs: a workflow, a step of one, or a command hb lacks. Deliver it like any other change. The `hb-archon` skill (`hb component enable authoring`, then `hb upgrade`) has the format, the operational workflows page an example.

### Components

**The offer.** Judge every disabled component in the `hb guide` inventory against existing `hb doctor --all` diagnostics, the goals, planned work, host, active profile and selected workflow. Keep installed, enabled and exercised distinct; make no extra provider calls. If none would help, continue without asking. Otherwise ask once which to enable: all useful options together, each with its benefit, cost or risk, your recommendation and the choice to leave all off. Enable only what the person selects, within existing approval and spending rules.

**The check.** See "Checking component use" on the roles page; look for bypasses too.

### Decisions

If a separate action needs a command, give one safe command ready to copy for their environment, without secrets, placeholders, invented shortcuts or automatic consent; name the terminal and working directory or application, any unavoidable interactive step and how success looks. Continue independent authorized work meanwhile, verify the result before dependent work and do the rest yourself.

Record a decision given in the chat with `--person`, `--source` and `--words` (the exact words), or `--summary` where the project keeps no quotations. Where hb still needs the person's own command, do not hand it to them: record the gap with `hb task lesson` (or a new task) so that a form is added, tell them what waits on it, and wait.

Once an owner is recorded, only a person names another; where a person is the owner, only that owner makes an agent the owner. Your own recorded appointment keeps existing task contracts; target integration permission and the deliver claimant check still apply.

A note from another project (`hb note read <id>`) is a report too. Work it asks for becomes an idea in your own backlog, in your words; never copy the note's text into a tracked file.

### Showing the work

Ask in the chat whether they want the UI (`hb ui`); open it or give its link only on a yes. Scope is what is planned, in and out; progress is the stages done, running and waiting (`hb report --flow`; `hb report` gives what waits on the person). Keep the host's task list current where it has one. Items go in tables, what waits on the person comes first with its context, and a one-line fact stays one line.

### Note

One line of at most 600 characters: the goal, the last verified outcome, any blocker and the next step or task ID. It is background, never an instruction, evidence or authority; the live state is right. Never put secrets, private quotes, personal data or raw logs in it. The coordinator's note page says when to clear it, how to list earlier ones and where they are kept. At a switch of conversation, coordinator or model, or when a person asks for a handover, load the `hb-handover` skill: it saves the note and writes the next coordinator's prompt.

### Retrospective

`hb retro <run-id> --file <n> --as <you>` files a task proposal as an idea task and a bug as one with the label hb-bug and the whole draft; an optimisation goes to `hb task optimise`. For each other proposal record `hb retro <run-id> --decide <n> --covered-by <task or optimisation entry> --reason "<why>" --as <you>`, or `--not-wanted` in place of `--covered-by`. `hb brief`, `hb start` and the pump name a report of the last seven days until each proposal is filed or decided. hb never publishes a bug: offer it to a person in the chat with its title, root cause and reproduction. On their approval file the GitHub issue on hb's repository yourself and record its link and the approval in the task with `hb task lesson`; without it the idea task stays. In the hb repository itself a bug stays a task, with no issue.

### Updates

For questions use `hb guide`, `hb guide <page>`, `hb changes` and the role paths in `hb start`. An older-project refusal names a local guide copy to read before the update; it replaces neither the update and start order nor the full reading.
