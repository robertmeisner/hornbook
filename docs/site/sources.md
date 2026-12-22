# Sources of the page

Each statement of `site/index.html`, in the order of the page, with the place that proves it.

- **Guide:** files of the public repository at commit `802eb5e6ceb4`, version 0.12.717, read on 22 December 2026. The number is the line. In `92c4bf5930b0`, version 0.12.718, none of these statements had changed.
- **0.12.719:** a row that ends with this number was read or tried in version 0.12.719 on 22 December 2026, and its line numbers belong to that version.
- **Trial:** version 0.12.719, set up in an empty home folder on Linux x64, in a project with one commit on the branch `master`, with real downloads and without Claude Code or Codex on the PATH.
- **Record:** the demo project Postcard, branch `hb/backlog` at `b3d032c08d39`, folder `receipts/POST-2/`. All names there start with `20261222T`. Their times are UTC. The project is a demo that is not public, with real work on it. The makers of the page keep it.

## Opening

| Statement | Proof |
|---|---|
| Title, description and the preview for links (`og:` lines, `share.png`) | The same words as below in this table. The tests before the merge: `docs/guide/tasks.md:252` |
| An open-source tool for Git projects, MIT licence | `LICENSE:1`, `README.md:91` |
| Each task is written down | `README.md:21` |
| Built by one agent, reviewed by another | `README.md:10`, `docs/guide/overview.md:177`, `docs/guide/tasks.md:238` |
| You talk to one agent, the coordinator, which directs the others | `README.md:74`, `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69` |
| hb merges a change only after the review and the project's checks have passed | `README.md:10`, `README.md:30`, `docs/guide/tasks.md:252` (the merge starts only for the reviewed state, then the checks run on the exact merge) |
| An agent alone: you describe a change in a chat, read the diff yourself, the reasons stay in that chat | `README.md:46`. The commit stays too, so the page speaks only of the reasons. 0.12.719 |
| With hb, the task, the reviews and the decisions stay in Git | `README.md:46`, `README.md:60` |
| Tested on Windows and Linux, Macs with Apple silicon supported but not verified | `README.md:89`, `docs/capabilities.md:11-13` |

## One task, line by line

| Line | Proof |
|---|---|
| You, in the chat: the request | The request as it was sent to the coordinator, word for word. The makers of the page keep it |
| 03:33 Coordinator writes POST-2 with two results that can be checked | Record `T033344896Z-draft-b3a502f2.json`, and the Acceptance Criteria in the task file of POST-2 |
| 03:41 Task review: the square would cut the card, a rule forbids that | Record `T034133027Z-grill-9e871325.json`, finding G1 |
| 03:43 Coordinator weighs the remark and approves | Records `T034348759Z-adjudication-b374f60d.json`, `T034352268Z-po-decision-6999ea9e.json` |
| 03:49 Builder takes the task, a branch of its own | Record `T034925351Z-claim-6ff555c1.json` (branch `hb/task/POST-2`) |
| The whole card fits in the square, the sky of its picture fills the rest | Demo project, `main` at `ed47a76`, `public/editor.js:53-69` |
| 04:05 Code review finds a fault that stops the merge: the message that follows a click is out of sight | Record `T040551977Z-review-7500ff69.json`, finding R1, a blocker: in a window of 1536 by 695 pixels the message after a click stands below the visible edge. The reviewer is not the builder: actors `claude:reviewer` and `claude:download` |
| 05:21 Second review: repaired, a small remark becomes POST-6 | Records `T052151933Z-recheck-1d9c8785.json`, `T052230621Z-adjudication-25dfdaa6.json` |
| 05:24 `npm test` passes on the merged result, the change goes to `main` | Record `T052420191Z-verify-a323861c.json` (exit code 0) |
| Open: accept the result, or send it back | The task stands at ACCEPTANCE and its owner is a person. `README.md:20` |

## Who does what

| Statement | Proof |
|---|---|
| Your part: say what you want, answer, accept or send back | `README.md:20`, `README.md:74`, `README.md:82`, `README.md:84` |
| The coordinator writes tasks and rules, records decisions, directs the others | `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69`, `docs/readme-reference.md:473` |
| One agent builds in its own copy of the project | `docs/guide/overview.md:171`, `docs/guide/getting-started.md:194` |
| Another one reviews | `docs/guide/overview.md:177` |
| hb runs the commands that test the project before it merges | `docs/guide/tasks.md:252`, `docs/guide/customising.md:18` |
| Roles after a normal setup, can be changed, a person can approve each task | `docs/guide/tasks.md:9`, `docs/guide/tasks.md:310`, `README.md:32` |

## What it looks like

| Statement | Proof |
|---|---|
| The coordinator can open the app | `README.md:83` |
| `hb ui` is a page on your own computer that changes nothing | `docs/guide/runs.md:87`, `README.md:56` |
| Two merged tasks wait for your answer, one of them is the example | The picture. Both tasks stand at ACCEPTANCE in the record, and `README.md:20` puts that stage after the merge |
| The project is a demo, the work on it is real | The record of POST-2, in the rows of "One task, line by line" |
| Tasks and decisions are kept in the project's Git repository | `README.md:21`, `docs/readme-reference.md:473` |
| A workflow has fixed steps, and four of them are review, saving the review, repair and its check | `README.md:61`, `docs/capabilities.md:44`, `docs/guide/runs.md:15`, and the picture |
| The full records of runs stay on your computer | `docs/guide/run-records.md:5`, `docs/guide/runs.md:114`. Git ignores `.hornbook/runs.jsonl` in the demo project |
| A short result goes into the task | `docs/workflows.md:1008-1009` (verdict, commit and findings), `docs/guide/runs.md:151` (tokens and cost). 0.12.719 |

Pictures of the app, taken on 22 December 2026 from the demo projects: `overview*` is `/p/postcard/overview`, all four taken within one minute, while POST-1 and POST-2 waited for acceptance. The wide ones leave out the bar at the top, because it shows how busy the computer was with other work. `decision*` is `/p/postcard/decisions`. `plan*` is a part of `/p/shift-swap/workflows/def/hornbook-task`, "Step graph". Nothing in them was changed. The logo is a smaller copy of the project's own `docs/assets/logo.png`.

## Start with one message

| Statement | Proof |
|---|---|
| The message | `README.md:74`, with the public address in place of `<hornbook-location>`, as `README.md:77` asks |
| Claude Code or Codex in the project folder, a plain web chat cannot | `README.md:71` |
| The agents that hb starts work with your rights and do not ask before a command | The row about the agents' rights under "What it does not do" |
| 1. Checks Node.js and Git, asks once: where hb is kept, names, Claude Code only or Codex too | `README.md:79-80`, `docs/readme-reference.md:8-12` |
| 2. Sets up, shows the test commands, tells you if the remote could show the tasks | `README.md:81` |
| 2. Then it saves the new files in Git and pushes them | `docs/readme-reference.md:25`. 0.12.719 |
| 3. You do what only you can do. The message tells it to ask before anything costs money | `README.md:82`, `README.md:74` |
| 4. Writes the goal and a first task, offers to open the app, you decide about the result | `README.md:83-84` |
| 4. Other agents then refine the task, and this first AI run alone can use millions of tokens | `docs/readme-reference.md:27`, `docs/guide/getting-started.md:485` (two measured first runs: 7.2 and 4.3 million tokens). 0.12.719 |
| Files beside yours, `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` untouched | `docs/guide/getting-started.md:217`, `docs/guide/overview.md:44`. The code writes nothing there (`src/brief.mjs:451` in 0.12.687) |
| 783 files in a trial | The trial: its setup commit holds 783 files, 345 of them in `.hornbook/releases`. 0.12.719 |
| For Codex also `config.toml` and `hooks.json` in `.codex`, unless Git tracks them | `docs/guide/getting-started.md:213`, `docs/guide/getting-started.md:382`, `docs/readme-reference.md:298` |
| The first workflow on Codex marks the project as trusted in Codex's settings in the home folder | `docs/readme-reference.md:677`. 0.12.719 |
| What `hb uninstall` removes | Tried on 22 December 2026 by the reviewer of this page, in copies of the demo project, with 0.12.687 and 0.12.717: of the 656 files 324 went and 332 stayed (329 in `.hornbook/releases`, `.hornbook/.gitignore`, `hornbook.json`, `hornbook.lock.json`). `docs/guide/uninstall.md:32` |
| What stays after `hb uninstall`: the saved releases, `hornbook.json` and its lock file, the run records, the `backlog` folder, the downloaded programs | The trial: `hornbook.json`, `hornbook.lock.json`, `.hornbook` (releases and build), `backlog` and the downloaded programs were still there. The run records: `docs/guide/uninstall.md:32`. 0.12.719 |
| The branches on the Git remote stay, `hb uninstall --all` lists what is left | `docs/guide/uninstall.md:40-42` |
| The commands, their order, and that they start no AI workflow | `README.md:94-107`, with the public address in place of `<hornbook-url>` |
| If `modelSet` is missing, the AI steps run on Codex | `docs/readme-reference.md:20`, `docs/guide/getting-started.md:144`. The reviewer of this page saw it missing in a new project |
| `--local-remote` makes a Git remote on your own computer and names the only branch `main`, leave it out if there is a remote | `docs/readme-reference.md:18`, `docs/guide/getting-started.md:38`. The trial: `master` became `main`. 0.12.719 |
| Find out who can read your Git remote, because `apply` puts the list of tasks there | `README.md:107`, `docs/readme-reference.md:19-21` |
| Workflows see only what has been pushed, `apply` prints the commands that stage the files | `docs/guide/getting-started.md:48`, `docs/readme-reference.md:21` |
| `hb` stands for the path of the clone | `docs/guide/getting-started.md:108` |

## What it needs

| Statement | Proof |
|---|---|
| Computer | `README.md:89`, `docs/capabilities.md:7-13` |
| The first test run on a Mac failed 54 of 8,174 tests | `docs/investigations/dh-2432-macos-failures.md:3-9`, `docs/capabilities.md:13`. Two more were cancelled |
| Programs | `README.md:88` |
| Archon runs the workflows, RTK shortens what commands print for the agents | `docs/guide/overview.md:152`, `docs/guide/getting-started.md:175`. 0.12.719 |
| Archon and RTK are downloaded into the home folder | `docs/guide/getting-started.md:147`, `docs/readme-reference.md:672`, `docs/guide/overview.md:7` (the home folder, unless `HB_HOME` names another one) |
| Agent: Claude Code, Codex or the coding agent Pi | `README.md:90`, `profiles/default/hornbook.json:49` (what Pi is) |
| `hb upgrade` needs Claude Code installed, but not signed in | `docs/guide/getting-started.md:14`, `docs/readme-reference.md:75`. Tried by a reviewer: with Codex and no Claude Code, `hb upgrade` ended with exit code 1 and activated nothing. With Claude Code installed but not signed in, it worked. 0.12.719 |
| Project | `README.md:91` |
| Each run has its own full copy in the home folder, `hb clean` shows which old copies can go | `docs/guide/getting-started.md:194`, `docs/guide/runs.md:217`, `docs/guide/runs.md:106`, `docs/guide/runs.md:111` |
| About 600 MB before the first run | The trial: 466 MB in the home folder (141 MB in hb's store, 325 MB for Archon's provider programs), and 124 MB for a clone of the public repository. 0.12.719 |
| The first setup, downloads included, took nine minutes | The trial: `hb apply` took 550 seconds, `hb init` one. 0.12.719 |
| Up to three tasks are built at once by default, up to two more can be refined beside them, both can be lowered | `docs/guide/parallel.md:43`, `docs/guide/parallel.md:56`, `docs/guide/parallel.md:145`. 0.12.719 |
| The guide gives no figure for memory | Nothing found in the guide on 22 December 2026 |

## What it does not do

| Statement | Proof |
|---|---|
| The steps of a workflow run with your rights and do not ask before a command. Their own copy is not a sandbox, an agent can reach other files | `docs/guide/models.md:273` ("What guards a Codex step"), `docs/guide/models.md:279` ("What guards a Pi step"), `docs/readme-reference.md:182`, `docs/capabilities.md:49`. Records of real steps: Claude Code ran with `permissionMode: bypassPermissions`, Codex with `approval_policy: never` and `danger-full-access`. 0.12.719 |
| Several agent sessions per task, millions of tokens per run | `docs/guide/tasks.md:238`, `docs/guide/models.md:7`, `docs/guide/getting-started.md:485` |
| More tokens than a plain chat | Small tests by the makers of the page. The guide has no such comparison |
| Dollar limits for a new project, no firm ceiling, subscription not counted by default | `docs/guide/models.md:21`, `docs/guide/models.md:7`, `docs/guide/models.md:18`, `docs/guide/models.md:44`. 0.12.719 |
| Work on Codex never counts toward them, because Codex reports no prices | `docs/guide/models.md:7`, `docs/guide/models.md:25`, `docs/readme-reference.md:619`. 0.12.719 |
| Its checks are the commands that test your project | `docs/guide/customising.md:18` |
| An agent can read a rule and still break it | `docs/guide/parallel.md:37`, `docs/capabilities.md:61-62` |
| It guards its own merges, a plain `git push` goes around them | `docs/guide/landing.md:25`, `docs/capabilities.md:49` |
| The change is on `main` before you accept, another branch can be named | `README.md:20`, `docs/guide/tasks.md:254`, `docs/guide/landing.md:48`, `docs/guide/landing.md:65` |
| A run goes on after the chat, no promise after a shutdown | `docs/guide/runs.md:265`, `docs/guide/runs.md:294` |
| Decisions go there with the words you used | `docs/guide/tasks.md:17`. 0.12.719 |
| Tasks and unfinished work go to the Git remote, a second private remote is possible | `README.md:107`, `docs/guide/getting-started.md:187`, `docs/guide/getting-started.md:276-278` |

## Add your own rules, skills and workflows

| Statement | Proof |
|---|---|
| A rule, with its example | `docs/guide/customising.md:11` |
| A skill, with its command | `docs/guide/customising.md:9` |
| A workflow, a staging release as example, with its command | `docs/guide/operational-workflows.md:3`, `docs/guide/operational-workflows.md:80` |
| It saves and pushes the changed files | `docs/guide/operational-workflows.md:84`, `docs/guide/getting-started.md:48`. 0.12.719 |
| `hb upgrade` puts it in force, `hb rollback` goes back | `docs/guide/customising.md:9`, `docs/readme-reference.md:53`, `docs/readme-reference.md:317` |
| Here `hb` stands for the path of the clone | `docs/guide/getting-started.md:108`, `README.md:97-104` |
| Another field can keep its own set in a Git repository | `docs/guide/customising.md:13`, `docs/guide/customising.md:148` |

## Footer

| Statement | Proof |
|---|---|
| The licence does not cover the names, the logo, or the photos and tools of others | `TRADEMARKS.md:3`, `THIRD-PARTY-NOTICES.md:26` |
