# Setup

Setup tells you at the top whether anything in your project's harness needs repair, and what to do about it. Below that it shows how your work runs: which model does each job and which account or key it uses. Nothing on the page can change your setup.

The rest of the page shows how the harness is set up for the project: the accounts and keys, the models, the run profiles, the release, the components, the settings and the roles. It opens at `/p/<project>/setup`, with a link per part at the top. The parts stack in one column, and each has one "?" (How this works) beside its title that opens its section here. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

The view is read-only: it changes no setting and never shows a key's value. Each part says when a source it reads could not be read, and the Sources and guides fold after the last part lists, part by part, the sources it was read from and the guide sections that explain it; while a part is still being computed, the top line and each place that waits for `hb doctor` show a waiting place: a sliding bar, a clock of how long the read has run and a countdown to the page's next look, and the page looks again every 5 seconds until every part has answered (a bar stands still when the system asks for less motion). The facts are read when the page starts and kept until it restarts, and a recent `hb doctor` result, up to 15 minutes old, is reused across a restart. Every time reads like 14 Dec 2026, 19:14 UTC. No table has a fixed height, and on a narrow window each table row shows as a card with each value beside its column's name. A table of more than five rows shows the first five there and every row with a sign; a line such as "7 more rows" opens the rest.

The Help card defines the words the view uses: a job is a kind of work a run does, such as building or reviewing; a provider is the service whose model does a step, such as claude, codex or pi; a model is the AI model it runs; an effort is how hard the model thinks; an account or key is how hb signs in to a provider; and a profile is a named setup a run can choose, with its own accounts, keys and models.

## The first line

### What it shows

Nothing needs repair, or how many things do, with a list that names each thing once: what is wrong, whether a person or an agent repairs it, and the step. Beside it stands how many warnings `hb doctor` gave.

### The rule

The list joins what `hb doctor` reports with each account or key that this project's work needs now and that does not work: those of the steps of your runs, of the profile they use and of the default profile. A fault reported twice is one entry. A warning that names no fault is only counted, and the command prints it. While `hb doctor` is being read, or when it cannot be read, the line says that it is not known whether anything needs repair, and lists only what the page can tell without it.

### How to use it

Read this line first. Do the steps marked "A person" yourself, and give the others to your agent: **Copy for an agent** copies a text with the project, the fault, the step and the check, ready to paste. The page repairs nothing. When a step is done, run `hb doctor` to see that it helped; the page shows it after a restart, once the result it kept is more than 15 minutes old.

## How your work runs

### What it shows

A one-line definition, then which profile runs use, then one line per job: Building, Reviewing, Fixing, Grooming and Settling findings. Each line shows the job's provider, model and effort, the account or key it signs in with (with its folder or key name) and a ready or problem sign.

### The rule

The profile runs use is the one named by the newest run in the project's run journal (`runs.jsonl`); with none, the roster's default when a run can select a profile; with neither, no profile, and runs use the release's own mapping. A job is one workflow step: Building is `hornbook-task` implement, Reviewing its review, Fixing its fix, Grooming `hornbook-groom` draft and Settling findings `hornbook-adjudicate` propose. A job's provider, model and effort come from that profile's mapping in the release's `provider-profiles.json`, else from the release's mapping, else from the release default. It signs in with the profile route for its provider, as `hb doctor --all` reports it; without one, with the key the pick needs, or with the provider's usual account. A key is ready when hb ui finds it in the environment it was started in; an account when doctor reads it signed in. A sign-in that stops a job is in the list at the top, once for all the jobs it stops; so are a default profile that cannot run when runs use another one, and a profile runs use that the active release does not hold.

### How to use it

Read this part first when a run will not start or runs on a model you did not expect. For a job on a problem sign, the list at the top says what to do, such as signing an account in or setting a key where hb runs; the jobs on a ready sign can run now.

## Accounts and keys

### What it shows

A one-line definition, then two tables. Accounts lists each account hb signs in with: the usual claude and codex sign-ins the release uses, and each account folder a profile signs in with, with whether it is signed in and how much of its usage limit is left and when it resets. Keys lists each key a step or profile needs, by name, with what needs it and its state: present; not set, in amber, when this project's work needs it now; not set, not used, in grey, when it does not. A signed-out account that no work needs is grey too.

### The rule

The usual accounts come from the release's agents, and their sign-in state and usage from `hb doctor --all`; a profile's account folders and their state come from doctor's profile routes. The keys are those the project manifest's provider keys, the release's model picks and the provider profiles name; each is checked only for being set in the page's environment, and its value is never read into the page. A key that is present shows configuration only: it does not prove API access.

### How to use it

An amber sign stops work, so fix it before starting a run; the list at the top has the step. A grey one matters only when you start using what it names. An account with no usage left explains a run that waits; the reset time says when it can go on.

## Models

### What it shows

A one-line definition, then the model source and the default, labelled as being for steps not listed, then every step folded behind a count: for each workflow step its provider, model and effort, with the summary naming where they come from.

### The rule

The step table reads the same mapping as the jobs under How your work runs: the profile runs use, then the release's mapping, and a step in neither runs on the default. The release's mapping is built from the project's model set. The figures of a run are reported per [cohort](glossary.md#cohort), the models and efforts this mapping sets.

### How to use it

Open Every step when you need a step that is not among the jobs under How your work runs. A change to the mapping is a change to the project's settings and a new release, never an edit here.

## Run profiles

### What it shows

A one-line definition, the profiles a run may select with the default marked, then one row per route of each provider profile in the active release: the profile, the route's type (an API key, a CLI sign-in or a keyless Pi vendor), the variable or account folder it uses, and whether it is ready. The profile recent runs use is marked "Used by recent runs" and the default "Default". When a run can select a profile, a line under the table reads "Next ready fallback:" with the first other profile a run could start on, or "none", followed by "Skipped:" with each profile passed over and its reason. Without a profile roster the part says runs use the release's own mapping and the accounts and keys under Accounts and keys; a profile in the manifest that the active release does not hold is listed as in the manifest, not in the active release.

### The rule

The profile routes, their sign-in state and their reset times come from `hb doctor --all`; an API key is named `key found` or `key not found`, and a CLI account signed in, signed out or unknown. hb ui looks for the key only in the environment it was started in, and never shows its value. Hovering the label names the variable and what it means: a run on that profile started where the key is missing is refused before Archon starts, and a key found is configuration only: it does not prove API access. A Pi key says nothing of the Pi runtime, which is probed only for a keyless route. The default is shown only when the release can select a profile for a run, and the profile recent runs use is the one the newest run in the run journal names.

The next ready fallback is the first profile after the default, in the roster's order, whose routes all are ready (an API key marked `key found`, set in the environment hb ui was started in, a CLI account signed in, a keyless Pi runtime that answers), none of which is held by a usage-limit reset still to come, and none of which uses the same account (the same type and reference) as a route of the default, so a Pi route on the default's own API key is never offered. A profile passed over gets the first reason that applies: `no account route`, `unavailable` (a key marked `key not found` or an account signed out), `unverified` (a sign-in doctor could not check), `held until <reset>` or `same account as the default`. The line is advice only: nothing switches to that profile by itself, and a run uses it only when started with `--profile <id>`. A release without a roster, with an unavailable roster or with a roster only shows no such line.

### How to use it

When the profile runs use cannot run, start the next run on the profile the next ready fallback names, with `--profile`. Check which profile is the default before expecting a fresh run to use it.

## Release and builder

### What it shows

The active release, its version, the hb version and revision that built it, Built on: each ready-made harness from a Git address the project builds on with its version, or that none from a Git address is recorded (a release that records its layers has no such row; its Components part opens with the layers instead), the previous release, the hb version reading it now with the fingerprint of its files (a twelve-character code, not a git commit), a mark when that hb is newer or older than the builder, and Updates on GitHub: whether the GitHub origin of the hb source checkout has a newer release, newer source, both, or neither (current), or why it could not be checked, with when it was checked. When the lookup needs sign-in, the row says how to check by hand with `git ls-remote` where you are signed in to GitHub.

### The rule

The release facts come from the active release's own record and the previous release and current hb from `hb doctor --json`. The versions shown are the pinned ones. Built on lists the harnesses kept in git that the release records in its `bases.json`; when that record cannot be read, the row gives the reason. The row stays for a project built only on the harness shipped with hb and for a release built before hb recorded layers. Such a release does not record a harness taken from a folder, and when it records none from a Git address either, the row says both. A newer release of a project that builds on a harness from a Git address or a folder records every layer, the folder's included, and Components shows them. Updates on GitHub is read from a stored answer on each visit; the page checks GitHub itself at most once a day per repository and only after 15 minutes with no runs in progress in the named projects, with one read-only lookup that sends no credentials.

### How to use it

Check that the active release is the one you expect after an activation, and name it when you report a problem. A release built by an older hb keeps working: the project's coordinator takes the newer hb with a new release (`hb upgrade --bump patch`). An hb older than the builder refuses every command but the way out until hb itself is updated. To look for newer pinned versions, follow the update guide its row in Sources and guides links to (`hb outdated`).

## Components

### What it shows

When the project builds on a ready-made harness from a Git address or a folder, a small table of the layers comes first, the project at the top and the harness shipped with hb at the bottom. Each layer has its name, its version, where it comes from (this project, a Git address, a folder, or shipped with hb) and what it does: the components it brings, replaces with its own, changes, switches on, switches off or leaves out. The shipped layer gives only the number of its components.

Then one row per component of the release, such as Archon or RTK: its kind, its pinned version, the installed version, whether it is active with its hooks, and whether it is signed in. A sign under a component's name says what the list at the top says of it, such as a version other than the pinned one or a hook that waits for a person's trust. Each row folds an About with what the component is, why the harness uses it, what it changes and the skills it brings to its agents. In a release that records its layers, the fold also lists the workflows the component brings, and each skill and workflow has the first sentence of its description. A component that brings no skill or workflow has no such line, and one line below the table names the skills whose component the release does not record.

### The rule

The layers come from the release record, written when the release was built. A harness in a folder is recorded by its own name and version, never by the folder's path. A project built only on the harness shipped with hb, and a release built before hb recorded layers, show no layers table, no workflows and no description sentences; Built on stays under Release and builder there. The next release you build of a project on such a harness records its layers.

The rows and their pins come from the release record, the skills from that record and the release's own folders, where a folder without a `SKILL.md` is not listed as a skill, and the installed, active and signed-in states from `hb doctor --all`. A component's pin is exact, and changing it is a task of its own; a disabled component is marked.

### How to use it

Look for a sign first: the list at the top has the step that repairs it. Open About to learn what a component does and which skills and workflows it brings before you ask to change it. To see which harness a component came from, find the topmost layer that brings it or replaces it with its own: a change to its content belongs there.

## Settings

### What it shows

One row per setting, in words with its key in small type beside them, its value and the file it came from: Jev mode, the model set, the spend and token limits, the checks, large files in runs (Git LFS: fetched in full, or left as pointers except the files the checks read), the [fast lane](glossary.md#fast-lane), the task size (small or large) with where it comes from and every number in force, the builds at the same time, the check before new work starts (admission) and pump confirmation. A limit so high that nothing reaches it reads practically no limit; open it for its number.

### The rule

The values come from the project manifest (`hornbook.json`), the project's hb settings (`hb.json`) at the pinned revision and `hb brief --json`. A setting not set shows its default and says so.

### How to use it

Check a setting here when a run behaves differently than you expect, such as more lanes at once or a stricter check. Change it in its file through a task; the Source column says which file.

## Worktree space

### What it shows

How many worktrees successful and failed runs keep and how much disk space they take, how long ago that was estimated, and the command that renews the estimate. Without a saved estimate it says `Estimate unavailable.`

### The rule

Setup reads the estimate that was saved last and never scans the project itself, so the figures are as old as the page says. A worktree counts as successful only when every run that used it completed in Archon and passed in hb.

### How to use it

Run `hb clean --completed-worktrees-only --save-preview` in the project terminal and load Setup again. Without `--save-preview` the command shows the worktrees and leaves the saved figures as they are.

To remove the worktrees of successful runs and their branches, read that preview first, then run `hb clean --completed-worktrees-only --yes`. hb checks each one again and keeps the work of failed runs, so that you can still look into it. Keep `--completed-worktrees-only` in the command: plain `hb clean --yes` can also retire failed work. The guide page `docs/guide/clean-success.md` has the exact rules.

## Roles and delegations

### What it shows

Who holds each role (owner, product owner, coordinator and implementer), the coordinator default for new tasks, and every delegation on the ledger with its role, delegate, delegator, scope and when it was recorded, newest first, folded behind their count.

### The rule

The role holders come from `hb start --json`, read from who holds each role of the open tasks now, handovers counted, and the role defaults, and the delegations from `hb brief --json`, read from the backlog ledger's receipts. The ledger is the authority; this part only shows it.

### How to use it

Find who can approve a task, accept it or decide a question before you ask. A delegation that is missing or wrong is recorded on the ledger by the person who holds the role, never changed here.
