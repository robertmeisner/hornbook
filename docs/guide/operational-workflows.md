# Hornbook guide: Operational workflows

A procedure the coordinator keeps repeating by hand, such as a staging release, can become a workflow of the project's own: hb runs it step by step, records each run and shows it in hb ui. This page builds one bash-only example.

## When a procedure is worth a workflow

A procedure done by hand leaves no run record, so nobody can see in hb ui where it stands, and a step missed on one repeat goes unnoticed. The second time a step is done by hand or by a script, the coordinator files a task that says what hb lacked. Whether the answer is a workflow is judged case by case; there is no fixed count of repeats. It weighs how often the procedure recurs, how many steps it has, whether a person needs to follow it, and the risk of a missed or misordered step. When a workflow is worth it, the coordinator delivers that task like any other change: groom, READY, a build with hornbook-task, landing, then a release that installs it.

## A worked example: a staging release

The workflow lives in a workflows component of the project's own, one folder per workflow, for example `harness/ops-workflows/staging-release/staging-release.yaml`. It has four bash steps and no model step, so a run costs no tokens:

```yaml
name: staging-release
# hb:about Puts the checked-out commit on the staging server, checks that staging serves it and records what went out. It reads the staging host and its token from the environment, so neither is committed.
description: Release the checked-out commit to staging, check it and record it.
nodes:
  - id: preflight # hb:gate
    # hb:about Checks that the run uses the active release and that every staging setting is present, before anything changes.
    # hb:lane Prepare
    bash: |
      set -euo pipefail
      node .archon/workflows/hornbook/.shared/gate.mjs verify {{releaseId}} {{coreDigest}}
      node .archon/workflows/hornbook/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" staging-release "$ARGUMENTS"
      : "${STAGING_HOST:?export STAGING_HOST before hb run}"
      : "${STAGING_DIR:?export STAGING_DIR before hb run}"
      : "${STAGING_TOKEN:?export STAGING_TOKEN before hb run}"

  - id: verify
    # hb:about Builds the commit and runs its tests, so a broken commit never reaches staging.
    # hb:lane Check
    depends_on: [preflight]
    bash: |
      set -euo pipefail
      npm ci
      npm test
      npm run build

  - id: run
    # hb:about Copies the build to the staging server and asks it to switch to the new build.
    # hb:lane Release
    depends_on: [verify]
    bash: |
      set -euo pipefail
      rsync -a --delete dist/ "$STAGING_HOST:$STAGING_DIR/"
      printf 'header = "Authorization: Bearer %s"\n' "$STAGING_TOKEN" | curl -fsS --config - -X POST "https://$STAGING_HOST/admin/reload" > /dev/null

  - id: record
    # hb:about Checks that staging serves the released commit and writes what went out into the run's records.
    # hb:lane Release
    depends_on: [run]
    bash: |
      set -euo pipefail
      commit=$(git rev-parse HEAD)
      curl -fsS "https://$STAGING_HOST/version" | grep -qx "$commit"
      printf '{"commit":"%s","host":"%s","at":"%s"}\n' "$commit" "$STAGING_HOST" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$ARTIFACTS_DIR/staging-release.json"
      echo "staging serves $commit"
```

What each part does:

- **`# hb:gate` on `preflight`.** hb's build refuses a workflow without a gate, and `hb run --check` blocks a run whose gate did not complete. Its first two lines are the provenance step every shipped workflow starts with: they check that the run uses the active, pushed release and write `provenance.json`, which names the release the run started on. `{{releaseId}}` and `{{coreDigest}}` are filled in by the build.
- **`# hb:about` and `# hb:lane`.** One plain sentence for the workflow and for each step; hb ui shows them, and the build warns about a step without one. A script step that starts an AI agent also takes a bare `# hb:agent`, and hb ui then says so instead of `automatic check`. Archon ignores all three.
- **`set -euo pipefail`.** A failed command fails its step, and the steps after it do not run.
- **The four steps.** `preflight` checks before anything changes, `verify` checks the commit, `run` changes staging, and `record` checks the result and keeps it. Your own commands replace `npm`, `rsync` and `curl`.

## Machine paths and secrets stay out of the repository

The staging host, its folder and its token differ per machine and must never be committed or printed. The example reads them from environment variables: hb passes the environment of the shell that runs `hb run` on to the Archon process, and Archon passes it to every bash step. Keep the values in a file outside the repository and load it in that shell before you start the run, for example with `set -a; . <your file>; set +a`.

- A missing variable stops `preflight` with the variable's name and the message after `:?`, never with a value, before anything changes.
- Archon keeps every line a step prints in the run's records, so a step never prints a secret and never turns on `set -x`. The token reaches `curl` on its standard input (`--config -`), so it is neither printed nor visible in the process list.
- `record` writes the host name into the run's records; leave it out if your host name is itself private.

## Installing it

Add the folder as a component of its own, then build and install a release that holds it:

```bash
hb component add ops-workflows workflows --local ./harness/ops-workflows
hb upgrade
```

[Deliver the reviewed setup to integration](getting-started.md#commit-and-push) and verify that the branch you will run from also holds the release. A project workflow may only add files: it cannot take a shipped workflow's name or put files in `.shared/`, and the build stops with a duplicate-path error if it does.

Check a change to a project workflow before it lands with `hb build --dry-run`. It runs the whole release build, every rule included, in a scratch folder under the system temporary folder, and writes nothing in the project: no lock file, state folder or release. A mistake, such as a step with its own `provider:` line where `workflow-models.yaml` sets the model, prints the build's own refusal with the workflow, the step and the line, and the command exits 1; a clean build prints `"dryRun": true`, the release id it would build and [what setup would add, change and remove](getting-started.md#see-what-setup-adds-first). The dry run stops at the first refusal, as the build does, and takes no `--bump`.

## Running it and what hb records

Start it from the branch to release, after its commits are pushed:

```bash
hb run staging-release --as <host>:<name>
hb run --wait <run-id>
```

`hb run` starts the run under a supervisor and prints its id. The run's journal line goes into `runs.jsonl` in the project state folder and its artifacts folder holds `provenance.json` and the `record` step's `staging-release.json`. `hb run --check <run-id> --as <you>` records the verdict: `passed` when the run completed with its gate, and `blocked`, with the reason, when a step failed or the gate did not complete. `hb runs report` counts the workflow's runs, passes, wall time and cost under its own name. A run without a task keeps no [deliverables](runs.md#workflow-deliverables), and the artifacts folder is cleaned up later, so a project that needs a lasting release log has `record` write it to a place it keeps.

## What hb ui shows

The [Workflows view](ui-workflows.md#the-workflows-view-in-hb-ui) lists the workflow under `Available workflows` marked `This project`, with the first sentence of its top `# hb:about` line, its step count and its usual time once it has passed runs; its definition page shows each step with its `# hb:about` text and lane. Each run is a row in the runs table with its state, its current step and its elapsed time, and the run's page shows each step's state and time, so a person can see where a release stands and which step failed.

## With the pump and hb lane

The [pump](parallel.md#keeping-the-places-full) starts only the runs of task delivery, such as builds, grooms and adjudications; it never starts a project workflow, so a staging release is started by the coordinator or a person. Under `hb pump --total N` a running staging release takes one of the N places, like any other run of the project. [`hb lane`](parallel.md#integrating-several-tasks-in-one-batch) lands task branches and does not wait for or start a project workflow; start the staging release after the lane has landed and pushed the commits you want on staging. Run it in its own worktree, as `hb run` does by default: while a run with `--no-worktree` works in the main checkout, `hb upgrade` and the other activation commands refuse to run.

## The full workflow format

The `hb-archon` skill, from the optional `authoring` component, holds the full workflow format: node types, gates, rounds, tokens, output quoting and the route from a project's own workflows component to a run. The `authoring` component is off by default: `hb component enable authoring` only edits `hornbook.json`, so run `hb upgrade` to build and install the skill.
