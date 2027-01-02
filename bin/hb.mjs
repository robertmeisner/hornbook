#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { builderIdentity, startEnv, versionLine } from '../src/identity.mjs';
import { hbOrigin, originLine } from '../src/cli-origin.mjs';
import { STATE_DIRS, stateName, statePath } from '../src/names.mjs';
import { exists, readJson } from '../src/util.mjs';
import { HELP, EXAMPLE, WAKE_HELP } from '../src/help-text.mjs';
import { guardActor, guardProject, withLocalGit } from './hb-gates.mjs';

// The verified host snapshot binds this capability to its CLI and push implementation. 2: hb run routes its launch,
// continuation and delivery to the private workflow route (DH-1074); a host with an older marker is refused for writes.
const WORKFLOW_PUSH_GUARD = 2;
// 1: this CLI's hb deliver forwards an explicit --profile to its fresh AI launches (DH-1171). A retained host without the
// marker may read --profile for hb run only and would drop it here, so hb deliver refuses before handing it over.
const DELIVER_PROFILE = 1;

// The agent pool's wrapper (DH-2142) passes Claude Code's and Codex's own arguments on, so it runs before hb parses any.
if (process.argv[2] === '__agent-pool') await (await import('../src/agent-pool.mjs')).agentPoolMain(process.argv.slice(3));
// So does hb slot (DH-2867), with the arguments of the command it runs.
if (process.argv[2] === 'slot') await (await import('../src/slot.mjs')).slotMain(process.argv.slice(3));

process.stdout.on('error', (e) => {
  if (e.code === 'EPIPE') process.exit(process.exitCode || 0);
  console.error(`hb: stdout: ${e.message.replace(/[\r\n]+/g, ' ')}`);
  process.exit(process.exitCode || 1);
});

// What `hb` alone prints: where to begin. The whole list is USAGE, behind hb help and hb --help.
const FIRST_SCREEN = `hb runs a project's tasks through AI workflows with your checks and your approval.

set up      hb init, then hb apply --as <host>:<name>
begin       hb start --as <host>:<name>
tasks       hb task new "<title>", then hb deliver <id> --as <host>:<name>
the state   hb report for a summary, hb brief for next steps, or hb ui in the browser
a problem   hb doctor
to read     hb guide (before setup: hb guide getting-started)

every command: hb help; one command: hb help <command>`;

const USAGE = `hb <command> [--project dir] [--help]

First project    hb guide     hb init     hb apply --as <host>:<name>
Pick up work     hb start --as <host>:<name>     hb report     hb brief
Find a problem   hb doctor     hb help <command>
Watch the work   hb ui

All commands
  init [--local-remote] [--as <host:name>] [--json]  write the project's manifest, hornbook.json, and name the next steps
  extract <folder>                      print the route that moves this project's own part of hornbook.json into a
    new domain harness folder that the project then extends; read only
  extract --into <folder> [--component <id>]... [--key <name>]... [--policy]
    print the route that moves only the selected local components, whole keys and policy.append lines into the
    domain folder the project already extends by git:<folder>@<range>; read only
  apply                                 install and configure the complete harness
  build [--bump patch|minor|major | --dry-run]  build a candidate release; activates nothing
    --dry-run checks the whole build in a scratch folder, such as a project's own workflows before landing,
    and lists what setup would add, change and remove; writes nothing in the project
  upgrade [component...] [--locked] [--bump patch|minor|major] [--no-activate] [--no-probe] [--accept <fingerprint> --reason <text>] [--as host:name]
    refresh pins (keep external pins with --locked), build, validate and check stages. Activation also replays recent runs
    --no-activate installs a checked candidate without replay, readiness or probes. It can write files and download tools
  upgrade --preview [--candidate <release-id>] [--json]
    compare active tasks offline against this hb with the project's pins, or a previously activated installed release
    local refs can be stale. Changes, agreement and no backlog exit 0. Unavailable evidence exits 1. See hb guide updating
  release [--bump patch|minor|major] [--no-push] [--accept-release-commands] --as <host:name> [--json]
    in a Hornbook source checkout with its own hb or a downstream project: locked upgrade, release.checks, one commit, one push, then release.after and hb task refresh of claimed task branches; puts the previous release back on a failure before the commit; --accept-release-commands allows commands that differ from the active release's record
  update [component...]                 re-resolve remote versions and show the diff
  diff <release-a> <release-b> [--json] compare two releases
  validate <release-dir>                check a candidate in a disposable project
  validate --domain <folder>            check a domain harness folder before tagging: its tracked *.test.mjs files, a
    build in a scratch project that extends it and the release check of that build; writes nothing in the folder
  install <release-dir> [--no-activate] add a release to the project
  activate <release-id> [--force]       make an installed release active
  rollback [--to <release-id>]          return to the previous release
  --ignore-unreadable-runs              activating commands: go on when Archon cannot list runs
  uninstall [--remove-records]          remove harness-owned content; the run records stay
    removes the files hb installed and its state files (ledger, active, pending, local, ui and providers .json)
    and keeps every other file under ${STATE_DIRS[0]}/ (${STATE_DIRS[1]}/ in a project on the old name): runs.jsonl, last-run*.log, releases/, build/,
    replaced/ and the rest. hb clean also leaves run records and Archon artifacts and logs, except as hb clean --records
    archives them and hb clean --yes removes the workflow copies of finished runs and the message
    folders ended runs left behind. A saved release no run used may be rebuilt by hb apply. --remove-records removes
    the kept records under the state folder too; it does not separately target an Archon workspace outside the state folder. It is refused inside a workflow run
  uninstall --all [--yes]               list what hb keeps outside the project folder; --yes removes it
    lists the project's run worktrees (under Archon's workspaces folder) and local hb/ branches, each with its size,
    uncommitted changes and the commits no other branch holds; Archon's workspace folder for the project; the project
    files and records --remove-records would remove; each hb/ branch on origin; and the folder of each other project it
    has notes with (hb note send). It changes nothing.
    --yes is refused while a run of the project is running or paused, and removes nothing then. Otherwise it removes,
    in this order: the clean run worktrees (git worktree remove, never forced), the local hb/ branches that are
    checked out nowhere (not hb/backlog or symbolic refs), the workspace folder with its artifacts, logs and state when only empty
    folders are left in its worktrees/, the hb/ branches on origin, the folder of the local remote hb init --local-remote made, the
    agreements and notes with other projects (on both sides; a file of notes hb cannot read stays), the project's origin
    setting, what --remove-records removes, and the project's entry in hb's list of projects. The records sweep can
    still delete a workspace nested inside the state folder even with a kept worktree. On any other origin it only
    prints the git push --delete commands. It then prints what stays: Archon's registration of the project
    (delete it in the Archon Web UI), the shared folders under the store, your own hooks, the backlog/ worktree and
    its local hb/backlog branch. --yes is refused inside a workflow run
  doctor [--all | --json]               say what needs repair and the next steps; --all adds the row of every component
  trust <folder>...                     print the Claude Code and Codex trust steps for each named project folder;
    performs none of them
  probe [--only <id>[,<id>]] [--paid] [--json] [--list]
    re-check the Jev, DeepSeek and Archon findings; free probes unless --paid or --only
  outdated [--json]                     check pinned components and git bases against newest upstream
    and, in the last row (hornbook), this hb against the newest published version of Hornbook
  deliverables protect <file> --task <id> --as host:name
    the task's coordinator or PO keeps a fixed copy of one file the task depends on in
    hb-deliverables/<task>/references/ of the main checkout; every later hornbook-task run of the task gets it
  deliverables list [--task <id>] [--json]  protected references and preserved run outputs, with their project paths
  store put <file> | get <hash> <dest> | verify [<hash>...] | prune [--yes] | sources <list> [--folder <name>=<path>]...
    keep a large file once by its SHA-256 in <git common dir>/hb-store, shared by every worktree; get and verify rehash it;
    prune lists objects no ref tip cites and that are over 7 days old, and removes them with --yes;
    sources only reads: it tells which files a list names as needed to change a finished result are still there
  bench [--resume] [--batch <k>] [--work <dir>] [--dataset <name> | --dataset-file <path>]
    [--instances <id>[,<id>] | --sample <n> [--seed <text>]] [--model <provider>/<model>] [--effort <level>] [--hb <path>]
    Start with a dataset and selection. Run both arms, grade each pair and save it. Resume with the saved settings,
    or grow a seeded sample. The report includes regressions, paired results and harness step costs.
    Set HB_CLAUDE_CONFIG_DIR for a Claude subscription login. Costs are list prices on subscriptions.
    hb guide benchmark
  bench-replay select [--source tests|landed] [--classes M,L] [--limit <n>] [--seed <text>] --out <file> [--json]
    list this project's DONE, landed tasks whose accepted change holds test files (--source tests, the default), or
    every DONE, landed task (--source landed), for a replay benchmark; writes only --out, which must be outside every
    git work tree; read only, no model call
  bench-replay validate --set <replay-set.json> [--task <id>] [--json]
    an instance is valid when its held-back tests fail at the baseline and pass at the accepted commit, and the full
    check passes there; runs in scratch copies with the project's checkTiers, no model call
  bench-replay grade --set <replay-set.json> --task <id> --worktree <dir> [--json]
    solved (the held-back tests pass on the attempt) and regressed (its full check fails where the baseline's passes);
    the worktree is left as it is
  bench-replay run --set <replay-set.json> --work <dir> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>]
    [--cross-class] [--batch <k>] [--resume] [--approved <text>] [--json]
    attempt each instance from its baseline with the harness (hb run on PATH) and one Claude Code session, on one
    model and effort; grade both and write <work>/cards/<task>-<arm>.json; more than 4 attempts need --approved;
    --arms names 2 to 4 arms {name, kind harness|direct, overlay, profile | models}: an overlay folder (files/ and
    variant.json's removed) goes in after hb apply or as one commit on the baseline and may not change the installed
    harness surface; a harness-kind arm may run on a provider profile of hornbook.json (its launches pass --profile) or
    a workflow-models.yaml file, else on the run's model; where the arms' models for a step differ, their model classes
    must be one known class unless --cross-class; each card's setup names the arm's profile or step models (null on the
    run's model); the provider must be claude only when a direct-kind arm runs; harness-kind arms run first
  bench-replay run --plan --set <replay-set.json> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>]
    [--cross-class] [--json]
    starts and spends nothing, at any size and without --approved or --work: it prints the tasks and attempts,
    each arm's setup, whether a run needs --approved, and an estimated cost: per harness-kind arm the sum of the
    replayed tasks' recorded run costs (tasks with none are named as unknown), per direct-kind arm its cap per attempt
  bench-replay report --work <dir> [--json]
    compare each arm's cards with the reference arm's (the first --arms arm; direct without --arms) per model and
    effort, overall, per size class and per kind of work; writes <work>/report.md and <work>/scorecard.json and
    changes no card; no model call
    hb guide bench-replay
  report [--since <iso>] [--now <iso>] [--json]
    the status panel: what needs you, what finished, active runs and claims,
    what is ready and the numbers; read only
  report --flow [--per-task] [--since <iso>] [--now <iso>] [--json]
    each stage with its count and the tasks that moved since, and what waits on a person: the data for a flow picture;
    --per-task gives each task's minutes in each stage and its person wait instead
  clean [--archive] [--yes] [--json]    list merged run branches, finished run worktrees, the workflow copies of
    finished runs, the message folders ended runs left behind and the browser folders a stopped command left on Linux; --yes removes them; task branches are always kept, and run records and logs too except as --records archives them. --archive also takes a DONE or CLOSED task's
    worktree kept only for its own commits, changes or an unfinished journal, or because several failed runs share it,
    and a no-run Archon worktree: it saves a
    bundle, a diff and, in a .media folder, the files the diff cannot hold, such as Git LFS media, in
    .hornbook/archive/<date>/ before removing the worktree, and leaves its branch. No removal takes a
    worktree while a Git repository inside it, a submodule included, holds commits or a stash that no remote is
    known to have; the line names the folder to move out. It also names
    each Archon engine home and program no listed project's active release pins, with its size and run count, or why
    it is still in use; it never removes one, as deleting an engine home deletes that engine's run records;
    on a private workflow remote it takes only the folders of landings and no branch
  clean --completed-worktrees-only [--save-preview | --yes] [--json]
    Compare successful and failed worktree estimates. Save the preview for this project's Setup page with --save-preview.
    Only --yes removes successful worktrees and their run branches. Failed work stays.
  clean --records --older-than <days> [--yes] [--json]
    list each run of a DONE or CLOSED task whose passed, blocked or interrupted verdict is that old, with its size;
    --yes packs each into .hornbook/records-archive/<run-id>.tar.gz with a line in index.jsonl, then removes its
    Archon artifacts, Archon log and launch log; tar -xzf restores them
  tools [--ref <ref> | --validation-only]  install active or ref pins. For isolated active-release checks, --validation-only skips provider registration. Run plain hb tools before runs
  sync                                  tools plus machine-local entries, for a fresh clone
  component add <id> <kind> (--git owner/repo | --git address | --local path) [--path sub]
    an address is https://, ssh://, user@host:path, file:// or an absolute path on this computer. The kind worlds adds
    3D worlds to Live in hb ui: hb upgrade puts them into the panel (hb guide ui-fun-worlds)
  component remove|enable|disable <id>
  component set <id> <key> <json>
  host import [--path source] [--check run-id]  retain the recorded local host
  recover run-journal --as host:name [--expect-journal <token> --confirm-reconciled --confirm-inactive-everywhere]
    preview damaged history or acknowledge exact gaps after independent coordinator checks
  recover delivery-lock --as host:name [--expect-lock <token> --confirm-inactive-everywhere]
    preview a damaged shared delivery lock or preserve and retire it after coordinator checks
  deliver <task> --as host:name [--admission text] [--digest sha256] [--profile <id>]  propose the fast lane or groom an unclaimed task,
    or resume or start delivery; confirms a weighing. Admission defaults to auto below parallel.max; the owner can
    require typed declarations with hb task set admission declared. --profile picks the allowed provider profile of the
    fresh runs this call starts (default: the first); existing runs keep theirs
    --override-quota keeps the warning but skips only the local subscription stop, including before claim and in batches
    every stop ends with its outcome and the next step in two plain lines; --json prints the whole result document
  deliver --batch <task> <task>... --as host:name [--admission text] [--profile <id>]  build each task to VERIFY one
    after another, then land the built ones through one lane (hb lane prep, check, land) with one suite run
  promote <task>... --to <branch>       print the pull request that carries accepted tasks from their integration branch
    to <branch>: its title and body, the gh command that opens it and the hb task landed line to record it once
    merged. It reads origin and the ledger and changes nothing; a task must be DONE and its commit on origin's
    integration branch and not on <branch>. hb guide landing#landing-on-a-protected-branch
  soak [<release-id>] [--work-fault <run-id>[,<run-id>...]]  say, condition by condition, whether the release (default:
    the active one) has run enough real work since its latest activation to be offered to other projects: a passed
    hornbook-groom run, a passed hornbook-task run, a landed task, five finished runs, no blocked run the harness may
    have caused unless --work-fault names it, no rollback, two hours. It reads and changes nothing; exits 1 while a
    condition is not met. hb guide soak
  cut <commit> [--release <release-id>] [--since <commit-or-tag>] [--work-fault <run-id>[,<run-id>...]] [--urgent "<reason>"]
    print the tag, push and GitHub release commands and the release notes that publish the release (default: the
    active one) as v<version> at <commit>: the commit is on origin's integration branch and holds the release in its
    active.json, and the release has soaked unless --urgent gives the reason. The notes are the version's entry in
    CHANGELOG.md at <commit>, or without one the tasks delivered since the newest v<x.y.z> tag on origin or --since;
    the GitHub command names a file with them in the system's temporary folder. It tags, pushes and publishes nothing;
    exits 1 with every cause.
    hb guide cut
  startup status | enable | disable [--yes]
    preview login after a restart, or confirm as a person with --yes
  pump --as host:name [--builds N] [--grooms M] [--once] [--cycles K] [--profile <id>] [--total N] [--economy] [--land [--lane N]] [--continuous] [--detach]  keep build and groom places full;
    --profile picks the allowed provider profile of every fresh run this pump starts (default: the first),
    the lane rechecks of --land included;
    --land (off by default) also records READY for a groom whose only missing gate is the PO approval, when the pump's
    actor is the task's PO or a PO delegate and pumpConfirm is on, unless the text has parts no independent reviewer
    has read, and lands the tasks at VERIFY through hb lane prep, check and land, waiting for the suite; it never
    accepts a task; it approves and claims no task under hb task start-hold, and approves a groom that left advice
    findings 3 minutes after its newest grill at the earliest;
    hb guide start-hold
    --land gathers: ready tasks wait for one that is about to be ready, at most as long as the last landing check took,
    and land at once when the batch is full, nothing is close or an open task depends on one of them; with
    "pump": { "landAfterYes": true } in hornbook.json a task lands only after its coordinator read the change and said
    so with hb task land-yes <task>@<commit>... --as <coordinator>; while nothing else can land, reviewed tasks are
    prepared and checked before that yes and land as soon as each has it; hb guide landing-together
    --lane N (1 to 30, only with --land) lands at most N tasks in one batch, over hornbook.json's pump.lane (default 5);
    --continuous runs with no cycle limit, not with --cycles or --once, and re-executes as a continuous pump on a
    release or hb change; hb guide pump-continuous
    --total N starts, claims and hands off nothing while N places are taken by the project's runs and launches,
    whoever started them; not with --land; hb guide pump-total
    --economy starts builds, small fixes and grooms by the free places of agentPool in hornbook.json, not with
    --builds, --grooms or --total; hb guide pump-economy
    --detach starts the same pump in a session of its own that outlives the chat or terminal that started it,
    output in monitor/pump.log of the state folder; prints its process; hb guide pump-detach
  run <workflow> [message] [--task ID --as host:name] [--profile id] [--branch b] [--no-worktree] [--detach]
    [--json]
    starts in the background and prints its run id (--detach is optional)
    --json prints one JSON object: the started run, or status "no-work" when nothing launched;
    hb guide run-no-work
    pass the task ID with --task ID for hornbook-task, hornbook-integrate, hornbook-adjudicate, hornbook-recheck,
    hornbook-conflict and hornbook-tryout
    hornbook-groom also accepts a positional task ID: hb run hornbook-groom APP-3 --as host:name launches as
    --task APP-3, with any further words as its notes
    --profile picks an allowed provider profile on a release that supports runtime selection (default: the first)
  run <workflow> --message-file <path> [same options]  message from a UTF-8 file, not words
  run hornbook-groom --task ID --as host:name --claimed
    groom a claimed task; only its coordinator or PO may, and the result is noted on the task
  run <workflow> --preflight [--task ID --as host:name]
    report requirements, estimate and worktree; starts nothing
    fresh run and preflight: --override-quota warns but skips only the local subscription stop for this invocation
    reports a misplaced positional task ID as unmet and shows the --task ID correction
  run --cancel <run-id>                cancel a supervised run and confirm its outcome
  run --retire <run-id> --as host:name --reason "<why>"
    retire a settled run whose artifacts are gone, so the brief stops asking for its check, or
    abandon and retire a pending run that never started (no owner, no step, over 30 minutes old)
  run --park <run-id> --reason "<why>" --as host:name
    park a paused run you coordinate: hb watch --all and hb brief show who and why, and nothing
    in Archon changes; unlike --handoff it moves the run to no other provider profile
  run --clear-route-hold <route> --as host:name
    clear a stored hold on a provider route (missing credits, or a usage limit the provider lifted
    early), so launches that use it start again
  run --resume <run-id> --as host:name  continue a hornbook-task run in place through Archon's
    resume, keeping its worktree, uncommitted files, release and claim: a failed run, or one still
    shown as running after a restart ended its process
  run --adopt <run-id> --as host:name   adopt an ownerless terminal hornbook-task run into a new
    Archon run on the same worktree; the original run stays as it was
  run --wait <run-id> --as host:name    wait until the run pauses or ends, then record its receipts
  run --answer <run-id> --as host:name  answer a hornbook-task run paused for a coordinator decision once
    every item has a recorded interpretation or --done answer, then let the same run continue
  run --check <run-id> --as host:name [--reverify]   re-check a paused or finished run and record its receipts;
    a run still going is reported as running and nothing is recorded; an adopted run
    reports its continuation; for an eligible recorded pass whose worktree is gone,
    the verdict is not reverified or re-recorded; the check may note a pending or changed build record on the task;
    --reverify verifies it again
  run hornbook-adjudicate --task ID [--subject task|code] --as host:name
    propose dispositions without recording them
  run hornbook-recheck --task ID --subject task|code [--head SHA] --as host:name
    propose a recheck without recording it. --head applies only to code
  run hornbook-recheck --task ID --subject code --require-step-boundary
    require the Linux x64 Codex boundary for a fresh code recheck
  run hornbook-tryout --task ID --as host:name
    let agents use a reviewed change and list the faults that hold up; records
    nothing until the coordinator confirms the list
  run --check <run-id> --as host:name [--digest sha256]
    adjudication, recheck or tryout: print the proposal or the list; with --digest, confirm it
  run --check <run-id> --as host:name --digest sha256 [--set-aside "<fault>: <reason>"]...
    tryout: hand its faults and tried repairs to the next build of the task, except those set aside
  run --recover-launch <launch-id> --as host:name
    bind an interrupted integration launch to its unique matching run
  run --handoff <run-id> --as host:name [--release-custody] [--json]
    continue a quota-stopped run held in hb custody on the next allowed profile of the same class
    (only with failover: true); --release-custody gives the held run back to its own recovery
  run hornbook-conflict --task ID --as host:name
    merge the integration branch into a claimed task branch that conflicts with it; an agent
    resolves the conflicted files and the files their code moved into, the finish gate refuses
    markers, other files or failing checks with a coordinator hand-off, and a passed run is
    delivered to hb/task/ID as a build is
  run hornbook-integrate --task ID --as host:name
    merge a VERIFY task in a worktree; the host checks it, updates
    the integration branch and records the verify receipt. Only the
    task's coordinator or PO may launch and finish it
  run --check <run-id> --as host:name [--reconcile | --close]
    integration: finish or retry; --reconcile settles, once, an update
    this clone pushed but the run cannot prove. The candidate is kept
    at refs/hb/integrate/<run>; --close ends a landing that has not
    begun its update, once its run has ended or when no engine home
    knows the run, so the task can be launched again. The launch
    actor or the task's coordinator or PO may close. See
    hb guide tasks#recovering-an-integration for the recovery
  lane prep <task>... | check [--detach] | land --as host:name | status [--json] | drop
    integrate several VERIFY tasks as one batch: prep merges them in order on a
    temporary worktree, check runs the release's checks once on the batch head,
    land pushes it and records one verify receipt per task. Where two tasks changed
    the same line, prep merges Markdown, YAML, JavaScript (.js, .mjs, .cjs) and
    JSON files word by word (no lock file, and no code or JSON of hb's own state
    folder), and hb's own lock file entry by entry; in every other file, or where
    both changed the same words, the task goes back to its builder.
    Only the coordinator or PO of every task may land; no task is accepted and no
    recheck is recorded: a reviewer records the recheck of a changed merge
  lane prep <task> --bootstrap-merge-suffix <text>
    start a one-task lane whose merge subject ends with <text>, only where the
    manifest at its start sets no integration.mergeMessageSuffix; a set value
    wins. The lane takes no other task and refresh refuses it: hb lane drop
  lane prep <task>... --by-pump [--before-yes]
    mark the new lane as one hb pump prepared (preparedBy: pump in hb lane status
    --json); the pump drops such a lane once when its check was interrupted and
    nothing was pushed, then prepares a new one. hb pump --land passes it itself;
    with --before-yes, also on lane drop, for a landing it checks before the
    coordinator's yes: hb lane land pushes that one only once each task has its yes,
    and a prep by hand is refused until hb lane drop has made room
  lane recheck --as host:name [--profile <id>]
    start hb run hornbook-recheck --head <merge> for every lane merge that has no
    recheck on the ledger, at most 4 at once, while hb lane check runs; waits and
    reports each task. It takes no lane lock, writes no lane state, records no recheck;
    --profile starts each run on that provider profile (default: as hb run does)
  lane split [<task>...]
    rebuild a lane that was not pushed without the named tasks, or with the
    first half of its tasks; a task whose merge conflicts is left out by prep
    with a hand-off file for its claimant
  lane refresh
    rebuild a lane that was not pushed on its branch's new tip when no commit
    the branch gained changes a file of the lane's tasks; run hb lane check again
  lane drop --give-up <task> --as host:name
    give up the verify receipt a lane landed in part owes a task; prints what the
    ledger then needs for it. The lane ends once no receipt is owed
  shape
    which of the project's files keep agents from working at once (lane conflicts, long shared files, slow
    checks) over the last 30 days, each with the hb-project-shape rule it breaks and one action; read only
  runs report [--days <n>] [--end <date>] [--json]
    report past runs by UTC day and workflow
  replay [--limit <n>] [--release <id>] [--json]
    re-derive the newest recorded runs' verdicts under a release's gates; exit 1 when one differs; read only
  ablate list [--json] | ablate plan --out <dir> [--json] | ablate report --full <work> --variants <dir> [--arm <name>] [--json]
    what each AGENTS.md ## section, hb-* skill and skill named by ablate.skills in hornbook.json is worth: list them
    with their size, write one variant per item with it absent (--out outside the project, new or empty), and compare
    one arm's replay cards (--arm, default harness) of the full set and each variant (pass rate, review rounds, wall
    time, cost; overall and per kind of work); cards of different graders are not compared; read only, no model call
  metrics [--since <date or timestamp>] [--until <date or timestamp>] | --change <release:ID|optimisation:O<n>|date:UTC-date-or-timestamp> [--window-days <n>] [--by day|week|release] | --view effort-ladder --step <workflow>.<step> --model <provider>/<model> | --view class-ladder --step <workflow>.<step> | --view provider --step <workflow>.<step> --class frontier|mid|light [--size S|M|L|XL] [--project <path>]... [--json]
    compare recorded runs across two adjacent UTC periods, or the periods either side of a named change, per model cohort and never pooled;
    --view sets cohorts side by side on purpose (cross-cohort comparison), with tokens and minutes per finished task;
    --size keeps a view to tasks of one size
  profile <task> [--json] | profile --since <date or timestamp> [--json]
    a task's timeline: each stage stay's working, waiting and person-wait time, each run step's wall time, tokens,
    checks and tool-call time by kind; --since gives per-stage medians over tasks first DONE since then; read only
  guide [<page>[#<section>]]            print the hb-guide skill for the active release, or one page or section of the guide
  ui [--project <dir>]... [--remote <URL>]... [--port <n>] [--legacy-console]  open one page for your projects, each by its folder or by its Git address
    Repeat either option. Give the Git address that holds the project's hb/backlog branch, a separate private one included.
    Use existing Git access without embedding secrets. With neither option, use the current folder. See hb guide ui-remote.
  ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json]
    draw one page of a running hb ui at 1440 and 390 px in Light, Dark and Green, save a screenshot of each and list
    what is cut off, scrolls sideways, overlaps or lies under another element; exit 1 with any finding; read only
  world new <folder> | world look <folder> [--port <n>] | world check <folder>
    make a 3D world for Live in hb ui: new copies a small example, look shows it as the panel would and prints the address,
    check says what to change. In any folder, without a project; look answers only this computer
  task <command> ...                    backlog commands; hb task help lists them
  brief [--json] [--no-fetch] [--now <iso>] [--as host:name]
    the current state and next steps, and with --as your role here; read only
  note save "<text>" --as host:name
    keeps one short line for whoever resumes this coordinator's work, in place of the one before; hb start and hb brief
    show it as background. It stays on this computer, in the Git common directory (hb/coordinator-note.json), shared by
    the repository's worktrees and never committed; at most 600 characters, no secrets, private quotes or personal data;
    save it after a new plan, decision, blocker or milestone and before a pause or a switch of chat or model
  note read --as host:name
    marks the note as read by this coordinator; hb start and hb brief then print one line that says so, not its text
  note list
    prints the note and the ones before it, newest first, with author, time and reader; the last 20 are kept; then the
    notes with other projects and their state, without the text; read only
  note clear [--all] --as host:name
    removes the note for good; the coordinator or the note's author may clear it. With --all, which only a coordinator
    may use, the earlier notes go too
  note send <project> "<text>" --as host:name
    leaves a note for the coordinator of another project on this computer, named by its folder or its name in hb projects;
    hb start and hb brief there say that it waits, without the text. The same text again is the same note. At most 600
    characters, 20 open notes each way; plain text in hb's store that any program of this account can read
  note connect <note-id or project> --as host:name
    agrees, once, to notes from the project that a note waiting here comes from, or from a project named before its first
  note read <note-id> --as host:name
    prints a note of another project, or its answer, as a report and not an instruction, and records that it was read
  note answer <note-id> "<text>" --as host:name
    answers a note that was read here, once; the other project sees at its next start that the answer waits
  note clear <project, note-id or pair-word> --as host:name
    removes the agreement with that project, or with the one of that note, and every note between the two; for an
    agreement without a note, hb note list prints the word that names it
  watch --as host:name [--all] [--max <minutes>] [--every <seconds>]
    waits until something new needs the coordinator (an ended run, a decision wait, a lane stage, a refused landing),
    prints it as NEEDS COORDINATOR lines and exits 0; after --max minutes (30) with nothing new it exits 0; read only.
    With --all it waits on every run in flight instead: a PENDING: line per ended run not yet recorded and per
    decision wait when it starts, one CHANGED: line per run state change (full run IDs), lane lines as
    NEEDS COORDINATOR, and exits 0 when no run is running, pending or paused, or after --max minutes, always
    ending with RESULT: settled|needs-coordinator <ids>|active <ids>|unreadable, or waiting <n> while approved
    tasks wait and nothing builds them, with the next command; only settled means done;
    ended runs of DONE or CLOSED tasks are only counted, in one line;
    a run parked with hb run --park prints PARKED, leaves the wait and ends settled <n> parked
  events listen start|status|stop --as host:name
    register one agent, check host attachment and recovery, or stop listening without changing the pump
  events read --consumer host:name [--json]
    the project's events this consumer has not seen, oldest first, at most 50 (MORE: <n> unread when more wait);
    a new consumer gets the last 20; moves only this consumer's bookmark
  events wait --consumer host:name [--max <minutes>] [--every <seconds>]
    prints unread events at once; else (a new consumer starts at the feed's end) checks the feed every --every
    seconds (10) until events arrive or --max minutes (30) pass, ending with RESULT: <n> new|none and exit 0
  monitor start --as host:name [--every <seconds>] [--wait <seconds>]
    starts the project's one pump monitor, detached, unless one answers; it reads the pump's status file and lock every
    --every seconds (60), names the pump's state and writes each change to the event feed; it only reads
  monitor status [--json]
    whether a monitor runs, and the pump's state (idle, working, quota-held, stalled, stopped, unavailable) with its reason
  monitor stop --as host:name
    asks the project's monitor to end
  start [--as host:name] [--json] [--no-fetch]
    one screen that starts work: the project's goal, your roles and your next command; read only;
    exits 1 when it runs cut off from the agent's chat that its environment names, so nothing was recorded
  help [<command> | task <command>]     this list, or one command's usage and an example
  changes [--since <release>] [--json]  the policy rules and skills the active release changed for agents
  suggestions [--json]                  the harness suggestions queued on this machine; read only
  intake github --label <label> --as host:name [--json]
    file the open GitHub issues that carry the label (read with gh) as IDEA tasks
    labelled intake, through hb task intake: once per issue, at most 5 per call
  retro <run-id> [--file <n> --as host:name | --decide <n> --covered-by <id>|--not-wanted --reason <text> --as host:name] [--json]
    the numbered proposals of a passed hornbook-retro run, each with its decision or that it waits for one;
    --file files a task or bug proposal as an idea task (a bug labelled hb-bug, with its whole draft), once each;
    --decide records that a proposal is covered by a task or an optimisation entry, or not wanted; it never publishes
    and a workflow step can neither file nor decide
  optimise review --as host:name [--json]  measure each due optimisation entry, settle it and file the action for a new drop;
    an entry with nothing to compare is not measured, with the reason: nothing is recorded and it stays due
  judge calibrate --as host:name [--count <n>] [--profile <id>] [--same-model] [--json]
    run the AI judge on accepted tasks whose outcome people know and report how often it agrees; within the day limit
  acceptance <id> [--json]              print one test command per file a delivered task's acceptance criteria name;
    exits 1 with the reason and no command when there is none; read only, takes no lock and runs no test
  slot [--short] -- <command> [args]
    waits its turn, then runs any heavy command (a test run, a compiler, a render, an export) with exactly these arguments
    and ends with its exit code; at the default limit one runs at a time, in one line with hb's own long checks. --short is
    for short work only, because all projects on the computer share its few places; it does not wait for long checks.
    Start a tool without the helper program it would leave running: on Linux that keeps the place taken until hb ends it
    for the next command. Inside an hb check, or with the limit off, the command starts at once
  projects [--json]                     the projects this hb has run in: active release, last hb used, behind or current
  doctor --pointer                    print only the lines that point an AGENTS.md at hb, to append to it
  version, --version`;

// DH-3065: a command that cannot be meant as typed is answered before any gate runs and before anything is written.
async function answerWrongTurn(turn) {
  const { wrongTurn } = await import('../src/wrong-turns.mjs');
  const lines = wrongTurn(turn);
  if (!lines) return;
  console.error(`hb: ${lines.join('\n')}`);
  process.exit(1);
}

// Only for help before installation. An installed project always supplies its own command reference.
function taskIntro(topic) {
  const name = topic === 'new' ? 'new "<title>"' : '<command>';
  return `usage: hb task ${name} --as <host>:<name>\nexample: hb task new "Show the total before payment" --as codex:coordinator\nBefore creating tasks, set up this project with hb init and hb apply. See hb guide getting-started. After setup, hb task help lists the commands for the installed version.`;
}

// hb task forwards to the project's pinned script, after checking it against the installed release.
const taskAt = process.argv.indexOf('task');
if (taskAt > 1 && process.argv.slice(2, taskAt).every((a, i, all) => a === '--project' || all[i - 1] === '--project')) {
  const { asksHelp } = await import('../components/backlog/lib/task-args.mjs');
  await answerWrongTurn({ project: path.resolve(taskAt > 2 ? process.argv[taskAt - 1] : '.'), cmd: 'task', typed: process.argv.slice(2),
    opts: asksHelp(process.argv.slice(taskAt + 1)) || process.argv.includes('--project') ? { help: true } : {} });
  const { forwardTask } = await import('./hb-project.mjs');
  await forwardTask(taskAt, taskIntro);
}

// parseArgs throws on a malformed command line. That is a usage error: one line on stderr, no stack trace.
function usageFailure(err) {
  const text = String(err?.message ?? err);
  const unknownOption = /Unknown option '([^']+)'/.exec(text);
  if (unknownOption) return `unknown option '${unknownOption[1]}'`;
  const unexpected = /Unexpected argument '([^']+)'/.exec(text);
  if (unexpected) return `unexpected argument '${unexpected[1]}'`;
  return text.split('\n')[0];
}

const invocationStarted = Math.floor(performance.timeOrigin);
let opts, positionals, tokens;
try {
  const options = {
    preview: { type: 'boolean' }, candidate: { type: 'string' },
    remote: { type: 'string', multiple: true }, folder: { type: 'string', multiple: true },
    'expect-journal': { type: 'string' }, 'confirm-reconciled': { type: 'boolean' },
    'expect-lock': { type: 'string' }, 'confirm-inactive-everywhere': { type: 'boolean' },
    version: { type: 'boolean' }, 'validation-only': { type: 'boolean' },
    days: { type: 'string' }, end: { type: 'string' }, until: { type: 'string' }, by: { type: 'string' }, change: { type: 'string' }, 'window-days': { type: 'string' }, view: { type: 'string' }, step: { type: 'string' }, class: { type: 'string' }, size: { type: 'string' }, project: { type: 'string', multiple: true }, bump: { type: 'string' }, json: { type: 'boolean' }, force: { type: 'boolean' },
    locked: { type: 'boolean' }, 'no-activate': { type: 'boolean' }, 'no-push': { type: 'boolean' }, 'accept-release-commands': { type: 'boolean' }, accept: { type: 'string' }, 'accept-replay': { type: 'string' }, 'no-fetch': { type: 'boolean' }, to: { type: 'string' }, branch: { type: 'string' }, 'no-worktree': { type: 'boolean' }, claimed: { type: 'boolean' },
    detach: { type: 'boolean' }, cancel: { type: 'string' }, wait: { type: 'string' }, resume: { type: 'string' }, adopt: { type: 'string' }, answer: { type: 'string' }, 'recover-launch': { type: 'string' }, retire: { type: 'string' }, park: { type: 'string' }, reason: { type: 'string' }, since: { type: 'string' }, now: { type: 'string' }, ref: { type: 'string' },
    port: { type: 'string' }, task: { type: 'string' }, as: { type: 'string' }, admission: { type: 'string' }, check: { type: 'string' }, subject: { type: 'string' }, head: { type: 'string' }, digest: { type: 'string' }, 'set-aside': { type: 'string', multiple: true }, git: { type: 'string' }, local: { type: 'string' }, path: { type: 'string' }, 'local-remote': { type: 'boolean' }, reconcile: { type: 'boolean' }, reverify: { type: 'boolean' }, close: { type: 'boolean' }, yes: { type: 'boolean' }, 'legacy-console': { type: 'boolean' },
    preflight: { type: 'boolean' }, 'override-quota': { type: 'boolean' }, 'require-step-boundary': { type: 'boolean' }, profile: { type: 'string' }, pointer: { type: 'boolean' }, flow: { type: 'boolean' }, 'per-task': { type: 'boolean' }, 'message-file': { type: 'string' }, help: { type: 'boolean', short: 'h' }, 'ignore-unreadable-runs': { type: 'boolean' }, 'clear-route-hold': { type: 'string' },
    batch: { type: 'boolean' }, builds: { type: 'string' }, grooms: { type: 'string' }, total: { type: 'string' }, cycles: { type: 'string' }, once: { type: 'boolean' }, land: { type: 'boolean' }, lane: { type: 'string' }, continuous: { type: 'boolean' }, economy: { type: 'boolean' },
    // A pump's hand-over (DH-1606), internal and so in no help or usage line.
    startup: { type: 'string' }, 'expect-release': { type: 'string' }, 'expect-hb': { type: 'string' }, 'carry-session': { type: 'string' },
    'work-fault': { type: 'string' }, urgent: { type: 'string' }, 'give-up': { type: 'string' }, 'bootstrap-merge-suffix': { type: 'string' }, 'by-pump': { type: 'boolean' }, 'before-yes': { type: 'boolean' }, label: { type: 'string' }, file: { type: 'string' }, decide: { type: 'string' }, 'covered-by': { type: 'string' }, 'not-wanted': { type: 'boolean' }, handoff: { type: 'string' }, 'release-custody': { type: 'boolean' },
    'completed-worktrees-only': { type: 'boolean' }, 'save-preview': { type: 'boolean' },
    limit: { type: 'string' }, domain: { type: 'boolean' }, release: { type: 'string' }, 'remove-records': { type: 'boolean' }, all: { type: 'boolean' }, archive: { type: 'boolean' }, records: { type: 'boolean' }, 'older-than': { type: 'string' },
    only: { type: 'string' }, paid: { type: 'boolean' }, list: { type: 'boolean' }, 'no-probe': { type: 'boolean' },
    dataset: { type: 'string' }, 'dataset-file': { type: 'string' }, instances: { type: 'string' }, sample: { type: 'string' },
    work: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, hb: { type: 'string' },
    into: { type: 'string' }, component: { type: 'string', multiple: true }, key: { type: 'string', multiple: true }, policy: { type: 'boolean' },
    max: { type: 'string' }, every: { type: 'string' }, consumer: { type: 'string' }, simulate: { type: 'boolean' }, classes: { type: 'string' }, out: { type: 'string' }, tap: { type: 'string' }, full: { type: 'string' }, variants: { type: 'string' }, arm: { type: 'string' }, set: { type: 'string' }, worktree: { type: 'string' }, approved: { type: 'string' },
    count: { type: 'string' }, 'same-model': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  };
  const argv = process.argv.slice(2);
  // Other commands, including run, still take a run ID after --resume.
  const benchCommand = (argv.includes('bench') || argv.includes('bench-replay'))
    && ['bench', 'bench-replay'].includes(parseArgs({ args: argv, options, strict: false, allowPositionals: true }).positionals[0]);
  if (benchCommand) Object.assign(options, { resume: { type: 'boolean' }, batch: { type: 'string' }, seed: { type: 'string' }, source: { type: 'string' } });
  if (benchCommand && argv.includes('bench-replay')) Object.assign(options, { arms: { type: 'string' }, 'cross-class': { type: 'boolean' }, plan: { type: 'boolean' } });
  ({ values: opts, positionals, tokens } = parseArgs({ args: argv, options, allowPositionals: true, tokens: true }));
  if (opts.preview || opts.candidate !== undefined) {
    if (positionals.length !== 1 || positionals[0] !== 'upgrade' || !opts.preview ||
        Object.keys(opts).some(k => !['preview', 'candidate', 'project', 'as', 'json'].includes(k)) ||
        (opts.candidate !== undefined && !/^[\w+-][\w.+-]*$/.test(opts.candidate))) throw new Error();
  }
  if (opts.remote && (positionals[0] !== 'ui' || positionals.length !== 1)) throw new Error("unknown option '--remote'");
  if (opts.folder && (positionals[0] !== 'store' || positionals[1] !== 'sources')) throw new Error("unknown option '--folder'");
  if (opts.simulate && (positionals[0] !== 'events' || positionals[1] !== 'wake')) throw new Error('--simulate requires hb events wake');
  if (positionals[0] !== 'recover' && (opts['expect-journal'] !== undefined || opts['confirm-reconciled'])) throw new Error('journal options require hb recover');
  if (positionals[0] !== 'recover' && (opts['expect-lock'] !== undefined || opts['confirm-inactive-everywhere'])) throw new Error('delivery lock options require hb recover');
  const metricsOption = ['until', 'by', 'change', 'window-days', 'view', 'step', 'class', 'size'].find(key => Object.hasOwn(opts, key));
  if (metricsOption && positionals[0] !== 'metrics') throw new Error(`unknown option '--${metricsOption}'`);
  if (opts.batch === true && positionals[0] !== 'deliver') throw new Error("unknown option '--batch'");
  if (opts['bootstrap-merge-suffix'] !== undefined && positionals[0] !== 'lane') throw new Error("unknown option '--bootstrap-merge-suffix'");
  if (opts['by-pump'] !== undefined && positionals[0] !== 'lane') throw new Error("unknown option '--by-pump'");
  if (opts['before-yes'] !== undefined && positionals[0] !== 'lane') throw new Error("unknown option '--before-yes'");
  if (opts['per-task'] && positionals[0] !== 'report') throw new Error("unknown option '--per-task'");
  if (opts.file !== undefined && positionals[0] !== 'retro') throw new Error("unknown option '--file'");
  const decideOption = ['decide', 'covered-by', 'not-wanted'].find((key) => Object.hasOwn(opts, key));
  if (decideOption && positionals[0] !== 'retro') throw new Error(`unknown option '--${decideOption}'`);
  if (opts['work-fault'] !== undefined && positionals[0] !== 'soak' && positionals[0] !== 'cut') throw new Error("unknown option '--work-fault'");
  if (opts.urgent !== undefined && positionals[0] !== 'cut') throw new Error("unknown option '--urgent'");
  if (opts.tap !== undefined && (positionals[0] !== 'ui' || positionals[1] !== 'inspect')) throw new Error("unknown option '--tap'");
  if (opts.source !== undefined && positionals[0] !== 'bench-replay') throw new Error("unknown option '--source'");
  if (opts['validation-only'] && positionals[0] !== 'tools') throw new Error("unknown option '--validation-only'");
  if (opts['validation-only'] && opts.ref !== undefined) throw new Error('--validation-only cannot be combined with --ref');
  if (opts.domain && positionals[0] !== 'validate') throw new Error("unknown option '--domain'");
  if (opts['dry-run'] && positionals[0] !== 'build') throw new Error("unknown option '--dry-run'");
  if (opts['dry-run'] && opts.bump !== undefined) throw new Error('--dry-run takes no --bump: a dry run never changes the version');
  const judgeOption = ['count', 'same-model'].find((key) => Object.hasOwn(opts, key));
  if (judgeOption && positionals[0] !== 'judge') throw new Error(`unknown option '--${judgeOption}'`);
  const extractOption = ['into', 'component', 'key', 'policy'].find(key => Object.hasOwn(opts, key));
  if (extractOption && positionals[0] !== 'extract') throw new Error(`unknown option '--${extractOption}'`);
  const handoffOption = ['expect-release', 'expect-hb', 'carry-session'].find((key) => opts[key] !== undefined && (positionals[0] !== 'pump' || (key === 'carry-session' && !opts.continuous)));
  if (handoffOption) throw new Error(`unknown option '--${handoffOption}'`);
  if (opts['completed-worktrees-only'] || opts['save-preview']) {
    const allowed = ['completed-worktrees-only', 'save-preview', 'yes', 'json', 'project', 'help'];
    if (positionals[0] !== 'clean' || positionals.length !== 1 || !opts['completed-worktrees-only'] ||
        (opts['save-preview'] && opts.yes) || Object.keys(opts).some(k => !allowed.includes(k))) {
      throw new Error('usage: hb clean --completed-worktrees-only [--save-preview | --yes] [--json]');
    }
  }
  if ((opts.records || opts['older-than'] !== undefined) && (positionals[0] !== 'clean' || !opts.records || opts.archive || !/^[1-9]\d*$/.test(opts['older-than'] ?? ''))) {
    throw new Error('usage: hb clean --records --older-than <days> [--yes] [--json], <days> a positive whole number, without --archive');
  }
} catch (err) {
  if (process.argv.slice(2).some(a => /^--(preview|candidate)(=|$)/.test(a))) {
    const reason = 'Use hb upgrade --preview [--candidate <release-id>] [--json] without upgrade actions';
    if (process.argv.includes('--json')) console.log(JSON.stringify({ status: 'unavailable', reason }));
    else console.error(reason);
  } else console.error(`hb: ${usageFailure(err)}; run: hb --help`);
  process.exit(2);
}
const [cmd, ...args] = positionals;
// `--project` repeats for `hb ui` and `hb metrics`; other commands use the last one given.
const namedProjects = opts.project === undefined ? [] : Array.isArray(opts.project) ? opts.project : [opts.project];
const project = path.resolve(namedProjects.at(-1) ?? '.');
// Dispatch before registration, session cleanup, probes or any ordinary upgrade action.
if (opts.preview) {
  const { previewUpgrade, formatImpact } = await import('../src/upgrade-impact.mjs');
  const result = await previewUpgrade(project, opts);
  const output = opts.json ? JSON.stringify(result) : formatImpact(result);
  await new Promise(resolve => process.stdout.write(output + '\n', resolve));
  process.exit(result.status === 'unavailable' ? 1 : 0);
}
const globalCommand = opts.version || !cmd || ['version', 'projects', 'suggestions', 'help', 'trust'].includes(cmd);
const plainHelp = !cmd && opts.help;
// Metrics and profile run their own gates per project. A remote-only dashboard has no local project to check or register.
const skipProjectGates = cmd === 'metrics' || cmd === 'profile' || (cmd === 'ui' && opts.remote && !namedProjects.length);

function printVersion() {
  const line = versionLine(builderIdentity({ writeCache: false }));
  console.log(line);
  console.error(`${line} ${originLine(hbOrigin(project)).replace(/^hb /, '')}`);
}

function validateOptions() {
  if (opts.admission !== undefined && cmd !== 'deliver') throw new Error('--admission applies only to hb deliver');
  if (opts.profile !== undefined && !['run', 'deliver', 'pump'].includes(cmd) && !(cmd === 'lane' && args[0] === 'recheck') && !(cmd === 'judge' && args[0] === 'calibrate')) throw new Error('--profile applies only to hb run, hb deliver and hb pump');
  if (opts.answer !== undefined && cmd !== 'run') throw new Error('--answer applies only to hb run');
  if (opts.lane !== undefined && cmd !== 'pump') throw new Error('--lane applies only to hb pump --land');
  if (opts.digest !== undefined && cmd !== 'deliver' && cmd !== 'run') throw new Error('--digest applies only to hb deliver and hb run --check');
  if (opts['set-aside'] && cmd !== 'run') throw new Error('--set-aside applies only to hb run --check');
  if (opts['require-step-boundary'] && cmd !== 'run') throw new Error('--require-step-boundary applies only to hb run');
  // A dry-run flag never reaches deliver, lane or pump, which would launch, merge and record (DH-1608).
  if (opts['override-quota'] && !['run', 'deliver'].includes(cmd)) throw new Error('--override-quota applies only to fresh runs and deliveries');
  if (opts.preflight && cmd !== 'run') throw new Error('--preflight applies only to hb run <workflow>');
}

// `hb --version` prints one line before any command dispatch; `hb version` keeps its JSON. A help request comes first.
// `hb help <command>` asks the same as `hb <command> --help`; `hb help task <command>` asks the task script.
const asked = opts.help || cmd === 'help';
// A plain Windows version probe needs one fresh identity for both orientation and output.
const versionProbe = process.env.HB_VERSION_PROBE === '1' && process.argv.length === 3 && cmd === 'version';
let probeBuilder;
const probeIdentity = async () => probeBuilder ??= builderIdentity({ writeCache: false, probe: true });
if (cmd && !asked && !versionProbe) await answerWrongTurn({ project, cmd, args, opts, typed: process.argv.slice(2), tokens });
const main = cmd && !asked && !versionProbe ? await import('./hb-main.mjs') : null;
if (main && opts.startup !== undefined) {
  try {
    if (cmd !== 'pump' || !opts.continuous || !opts.startup || Object.keys(opts).some(k => !['continuous', 'project', 'startup'].includes(k)))
      throw new Error('invalid startup invocation');
    const { loginSettings } = await import('../src/startup.mjs');
    Object.assign(opts, loginSettings(project, opts.startup));
    process.argv.push('--as', opts.as);
  } catch (e) { console.error('hb: ' + e.message); process.exit(1); }
}
if (main) await main.beforeProject(cmd, args, opts);
if (!plainHelp && !skipProjectGates) guardProject(project, opts.project !== undefined || !globalCommand, cmd === 'uninstall' && (opts['remove-records'] || (opts.all && opts.yes)));
let invocationGate;
if (!skipProjectGates) {
  if ((versionProbe && !exists(statePath(project, 'active.json'))) || !cmd || opts.version || cmd === 'trust') withLocalGit(() => guardActor(project, cmd, process.argv.slice(2)));
  else {
    const { guardStagedGitContext, guardStagedWorkflow, orientationGate, noHarnessProject } = await import('./hb-project.mjs');
    const staged = !globalCommand && !opts.help;
    if (staged) guardStagedGitContext();
    invocationGate = orientationGate(project, cmd, args, opts, process.argv.slice(2), noHarnessProject(project), versionProbe ? probeIdentity : undefined);
    if (versionProbe) await invocationGate;
    if (staged) {
      const projects = cmd === 'ui' && namedProjects.length ? namedProjects.map((dir) => path.resolve(dir)) : [project];
      const writesRefs = cmd === 'deliver' || (cmd === 'lane' && args[0] === 'land') || (cmd === 'clean' && opts.yes) || (cmd === 'uninstall' && opts.all && opts.yes);
      const cleanForm = cmd === 'clean' && ['archive', 'records', 'completed-worktrees-only'].find((form) => opts[form]);
      const named = cmd === 'uninstall' && opts.all ? 'uninstall --all' : cleanForm ? `clean --${cleanForm}` : cmd;
      for (const dir of projects) guardStagedWorkflow(dir, named, writesRefs);
    }
  }
}

if (!main) {
  if (versionProbe || (!asked && opts.version)) {
    try {
      validateOptions();
      if (opts['ignore-unreadable-runs']) throw new Error('--ignore-unreadable-runs applies only to hb apply, upgrade, install, activate and rollback');
      if (versionProbe) {
        const activeHarness = readJson(statePath(project, 'active.json'), { release: null }).release;
        console.log(JSON.stringify({ builder: await probeIdentity(), activeHarness }, null, 2));
      } else printVersion();
    } catch (err) {
      console.error(`hb: ${err.message}`);
      process.exitCode = err.exitCode ?? 1;
    }
  } else printHelp();
} else {
  await main.dispatch({ cmd, args, opts, project, namedProjects, invocationGate, invocationStarted,
    USAGE, WORKFLOW_PUSH_GUARD, DELIVER_PROFILE, validateOptions, printVersion });
}

function printHelp() {
  const helpFor = cmd === 'help' ? args[0] : cmd;
  const script = helpFor ? statePath(project, 'bin/task.mjs') : null;
  if (!helpFor) { console.log(cmd || opts.help ? USAGE : FIRST_SCREEN); process.exitCode = 0; }
  else if (helpFor === 'task' && !exists(script)) console.log(taskIntro(args[1]));
  else if (helpFor === 'task' && cmd === 'help' && args[1] && exists(script)) {
    process.exitCode = spawnSync(process.execPath, [script, 'help', args[1]], { stdio: 'inherit', cwd: project, env: { ...process.env, HB_PROJECT: project }, ...startEnv({ ...process.env, HB_PROJECT: project }), windowsHide: true }).status ?? 1;
  } else if (Object.hasOwn(HELP, helpFor)) {
    // The command's own lines of USAGE follow: each form, what it does and who may run it (hornbook-integrate, --close ...).
    const lines = USAGE.split('\n');
    const own = lines.flatMap((l, i) => {
      if (!new RegExp(`^ {2}${helpFor}\\b`).test(l)) return [];
      const more = [];
      for (let j = i + 1; j < lines.length && /^ {4}\S/.test(lines[j]); j++) more.push(lines[j]);
      return [l, ...more];
    });
    if (helpFor === 'events') own.push(WAKE_HELP);
    console.log([`usage: ${HELP[helpFor]}`, ...own, `example: ${EXAMPLE[helpFor].replaceAll('{state}', stateName(project))}`].join('\n'));
    process.exitCode = 0;
  }
  else { console.error(`hb: unknown command '${helpFor}'; run: hb --help`); process.exitCode = 2; }
}
