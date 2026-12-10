# Setup

The Setup view shows how the harness is set up for the project: the release, the accounts and keys, the components, the models, the settings and the roles. It opens at `/p/<project>/setup`, with a link per part at the top. Back to the [manual](index.md); words in hb's own sense link to the [glossary](glossary.md).

The view is read-only: it changes no setting and never shows a key's value. Each part names the sources it was read from and says when one could not be read; while a part is still being computed, the top line and each place that waits for `hb doctor` show a waiting place: a sliding bar, a clock of how long the read has run and a countdown to the page's next look, and the page looks again every 5 seconds until every part has answered (a bar stands still when the system asks for less motion). The facts are read when the page starts and kept until it restarts, and a recent `hb doctor` result, up to 15 minutes old, is reused across a restart.

## Release and builder

### What it shows

The active release, its version, the hb version and revision that built it, the previous release, the hb version reading it now, and Updates on GitHub: whether the GitHub origin of the hb source checkout has a newer release, newer source, both, or neither (current), or why it could not be checked, with when it was checked.

### The rule

The release facts come from the active release's own record and the previous release and current hb from `hb doctor --json`. The versions shown are the pinned ones. Updates on GitHub is read from a stored answer on each visit; the page checks GitHub itself at most once a day per repository and only after 15 minutes with no runs in progress in the named projects, with one read-only lookup that sends no credentials.

### How to use it

Check that the active release is the one you expect after an activation, and name it when you report a problem. To look for newer pinned versions, follow the update guide the part links to (`hb outdated`).

## Providers and accounts

### What it shows

One row per model account the release uses, such as claude or codex, with whether it is signed in and how much of its usage limit is used and when it resets; then one row per key a step needs, with the key's name and whether it is present or missing.

Under them, Workflow authentication lists each provider profile of the active release, one row per route: the profile, the route's type (an API key, a CLI sign-in or a keyless Pi vendor), the variable or account folder it uses, and whether it is ready. The profile a fresh run takes is marked "Default for fresh runs". Without a profile roster the block says runs use the conventional route, the account and key rows above; a profile in the manifest that the active release does not hold is listed as in the manifest, not in the active release. When a run can select a profile, a line under the table reads "Next ready fallback:" with the first other profile a run could start on, or "none", followed by "Skipped:" with each profile passed over and its reason.

### The rule

The accounts come from the release's agents and their sign-in state and usage from `hb doctor`. The keys are those the project manifest's provider keys, the release's model picks and the provider profiles name; each is checked only for being set in the page's environment, and its value is never read into the page.

The profile routes, their sign-in state and their reset times come from `hb doctor`; an API key is named set or not set in the UI process, read there like the keys above, and a CLI account signed in, signed out or unknown. A key that is set shows configuration only: it does not prove API access, and a Pi key says nothing of the Pi runtime, which is probed only for a keyless route. The default is shown only when the release can select a profile for a run.

The next ready fallback is the first profile after the default, in the roster's order, whose routes all are ready (an API key set in the UI process, a CLI account signed in, a keyless Pi runtime that answers), none of which is held by a usage-limit reset still to come, and none of which uses the same account (the same type and reference) as a route of the default, so a Pi route on the default's own API key is never offered. A profile passed over gets the first reason that applies: `no account route`, `unavailable` (a key not set or an account signed out), `unverified` (a sign-in doctor could not check), `held until <reset>` or `same account as the default`. The line is advice only: nothing switches to that profile by itself, and a run uses it only when started with `--profile <id>`. A release without a roster, with an unavailable roster or with a roster only shows no such line.

### How to use it

A signed-out account or a missing key stops the steps that need it, so fix it before starting a run. An account at its limit explains a run that waits; the reset time says when it can go on. When the default profile's account is signed out or at its limit, the next ready fallback names the profile to start the next run on with `--profile`.

## Components

### What it shows

One row per component of the release, such as Archon or RTK: its kind, its pinned version, the installed version, whether it is active with its hooks, and whether it is signed in. Each row folds an About with what the component is, why the harness uses it and what it changes.

### The rule

The rows and their pins come from the release record, and the installed, active and signed-in states from `hb doctor`. A component's pin is exact, and changing it is a task of its own; a disabled component is marked.

### How to use it

Compare Pinned with Installed: a difference is what `hb doctor` warns about and `hb install` fixes. Open About to learn what a component does before you ask to change it.

## Models

### What it shows

The model source and the default provider, model and effort, then the step mapping: for each workflow step, its provider, model and effort. Under it, the provider profiles that are allowed and the default one.

### The rule

The mapping is the release's, as built from the project's model set; the provider profiles come from `hb doctor`. A step not in the mapping runs on the default. The figures of a run are reported per [cohort](glossary.md#cohort), the models and efforts this mapping sets.

### How to use it

Read which model and effort each step runs on before comparing runs in Metrics. A change to the mapping is a change to the project's settings and a new release, never an edit here.

## Settings

### What it shows

One row per setting, with its value and the file it came from: Jev mode, the model set, the spend limits, the checks, LFS in runs, the [fast lane](glossary.md#fast-lane) and its caps, the number of parallel places, admission and pump confirmation.

### The rule

The values come from the project manifest (`hornbook.json`), the project's hb settings (`hb.json`) at the pinned revision and `hb brief --json`. A setting not set shows its default and says so.

### How to use it

Check a setting here when a run behaves differently than you expect, such as more lanes at once or a stricter check. Change it in its file through a task; the Source column says which file.

## Roles and delegations

### What it shows

Who holds each role (owner, product owner, coordinator and implementer), the coordinator default for new tasks, and every delegation on the ledger with its role, delegate, delegator, scope and when it was recorded, newest first.

### The rule

The role holders come from `hb start --json`, read from the tasks' fields and the role defaults, and the delegations from `hb brief --json`, read from the backlog ledger's receipts. The ledger is the authority; this part only shows it.

### How to use it

Find who can approve a task, accept it or decide a question before you ask. A delegation that is missing or wrong is recorded on the ledger by the person who holds the role, never changed here.
