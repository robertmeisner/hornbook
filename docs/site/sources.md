# Sources of the page

Each statement of `site/index.html`, in the order of the page, with the place that proves it.

- **Guide:** files of the public repository at commit `802eb5e6ceb4`, version 0.12.717, read on 22 December 2026. The number is the line. In `92c4bf5930b0`, version 0.12.718, none of these statements had changed.
- **Record:** the demo project Postcard, branch `hb/backlog` at `b3d032c08d39`, folder `receipts/POST-2/`. All names there start with `20261222T`. Their times are UTC. The project is invented and not public. The makers of the page keep it.

## Opening

| Statement | Proof |
|---|---|
| Title, description and the preview for links (`og:` lines, `share.png`) | The same words as below in this table. The tests before the merge: `docs/guide/tasks.md:252` |
| An open-source tool for Git projects, MIT licence | `LICENSE:1`, `README.md:91` |
| Each task is written down | `README.md:21` |
| Built by one agent, reviewed by another | `README.md:10`, `docs/guide/overview.md:177`, `docs/guide/tasks.md:238` |
| You talk to one agent, the coordinator, which directs the others | `README.md:74`, `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69` |
| hb merges a change only after the review and the project's checks have passed | `README.md:10`, `README.md:30`, `docs/guide/tasks.md:252` (the merge starts only for the reviewed state, then the checks run on the exact merge) |
| An agent alone: you describe a change in a chat, read the diff yourself, keep only the chat | `README.md:46` |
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
| The whole card stands in the square, its sky fills the rest | Demo project, `main` at `ed47a76`, `public/editor.js:53-69` |
| 04:05 Code review finds a fault that stops the merge | Record `T040551977Z-review-7500ff69.json`, finding R1, a blocker: in a window of 1536 by 695 pixels the message after a click stands below the visible edge. The reviewer is not the builder: actors `claude:reviewer` and `claude:download` |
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
| Tasks and decisions are kept in the project's Git repository | `README.md:21`, `docs/readme-reference.md:473` |
| A workflow has fixed steps, and four of them are review, saving the review, repair and its check | `README.md:61`, `docs/capabilities.md:44`, `docs/guide/runs.md:15`, and the picture |
| Records of runs stay on your computer | `docs/guide/run-records.md:5`, `docs/guide/runs.md:114`. Git ignores `.hornbook/runs.jsonl` in the demo project |

Pictures of the app, taken on 22 December 2026 from the demo projects: `overview*` is `/p/postcard/overview`, all four taken within one minute, while POST-1 and POST-2 waited for acceptance. The wide ones leave out the bar at the top, because it shows how busy the computer was with other work. `decision*` is `/p/postcard/decisions`. `plan*` is a part of `/p/shift-swap/workflows/def/hornbook-task`, "Step graph". Nothing in them was changed. The logo is a smaller copy of the project's own `docs/assets/logo.png`.

## Start with one message

| Statement | Proof |
|---|---|
| The message | `README.md:74`, with the public address in place of `<hornbook-location>`, as `README.md:77` asks |
| Claude Code or Codex in the project folder, a plain web chat cannot | `README.md:71` |
| 1. Checks Node.js and Git, asks once: where hb is kept, names, Claude Code only or Codex too | `README.md:79-80`, `docs/readme-reference.md:8-12` |
| 2. Sets up, shows the test commands, tells you if the remote could show the tasks | `README.md:81` |
| 3. You do what only you can do. The message tells it to ask before anything costs money | `README.md:82`, `README.md:74` |
| 4. Writes the goal and a first task, offers to open the app, you decide about the result | `README.md:83-84` |
| Files beside yours, `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` untouched | `docs/guide/getting-started.md:217`, `docs/guide/overview.md:44`. `docs/readme-reference.md:742` says otherwise about `AGENTS.md`. The code writes nothing there (`src/brief.mjs:451` in 0.12.687) |
| 656 files in the demo project | Its commit `515df10`, "Set up Hornbook 0.12.687": 656 files, 95,653 lines |
| For Codex also `config.toml` and `hooks.json` in `.codex`, unless Git tracks them | `docs/guide/getting-started.md:213`, `docs/guide/getting-started.md:382`, `docs/readme-reference.md:298` |
| What `hb uninstall` removes and what stays | Tried on 22 December 2026 by the reviewer of this page, in copies of the demo project, with 0.12.687 and 0.12.717: of the 656 files 324 went and 332 stayed (329 in `.hornbook/releases`, `.hornbook/.gitignore`, `hornbook.json`, `hornbook.lock.json`). `docs/guide/uninstall.md:32` |
| The branches on the Git remote stay, `hb uninstall --all` lists what is left | `docs/guide/uninstall.md:40-42` |
| The commands, their order, and that they start no AI workflow | `README.md:94-107`, with the public address in place of `<hornbook-url>` |
| If `modelSet` is missing, the AI steps run on Codex | `docs/readme-reference.md:20`, `docs/guide/getting-started.md:144`. The reviewer of this page saw it missing in a new project |
| `--local-remote` only without a remote | `README.md:107`, `docs/readme-reference.md:18` |
| `apply` puts the list of tasks on the Git remote | `README.md:107`, `docs/readme-reference.md:19-21` |
| Workflows see only what has been pushed, `apply` prints the commands that stage the files | `docs/guide/getting-started.md:48`, `docs/readme-reference.md:21` |
| `hb` stands for the path of the clone | `docs/guide/getting-started.md:108` |

## What it needs

| Statement | Proof |
|---|---|
| Computer | `README.md:89`, `docs/capabilities.md:7-13` |
| The first test run on a Mac failed 54 of 8,174 tests | `docs/investigations/dh-2432-macos-failures.md:3-9`, `docs/capabilities.md:13`. Two more were cancelled |
| Programs | `README.md:88` |
| Archon and RTK are downloaded into the home folder | `docs/guide/getting-started.md:147`, `docs/readme-reference.md:672`, `docs/guide/overview.md:7` (the home folder, unless `HB_HOME` names another one) |
| Agent | `README.md:90` |
| Project | `README.md:91` |
| Each run has its own full copy in the home folder, `hb clean` shows which old copies can go | `docs/guide/getting-started.md:194`, `docs/guide/runs.md:217`, `docs/guide/runs.md:106`, `docs/guide/runs.md:111` |
| Up to three tasks at once by default, can be lowered | `docs/guide/parallel.md:43`, `docs/readme-reference.md:31` |
| The guide gives no figure for memory | Nothing found in the guide on 22 December 2026 |

## What it does not do

| Statement | Proof |
|---|---|
| Several agent sessions per task, millions of tokens per run | `docs/guide/tasks.md:238`, `docs/guide/models.md:7`, `docs/guide/getting-started.md:485` |
| More tokens than a plain chat | Small tests by the makers of the page. The guide has no such comparison |
| Dollar limits for a new project, subscription not counted by default | `docs/guide/models.md:21`, `docs/guide/models.md:7`, `docs/guide/models.md:18` |
| Its checks are the commands that test your project | `docs/guide/customising.md:18` |
| An agent can read a rule and still break it | `docs/guide/parallel.md:37`, `docs/capabilities.md:61-62` |
| It guards its own merges, a plain `git push` goes around them | `docs/guide/landing.md:25`, `docs/capabilities.md:49` |
| The change is on `main` before you accept, another branch can be named | `README.md:20`, `docs/guide/tasks.md:254`, `docs/guide/landing.md:48`, `docs/guide/landing.md:65` |
| A run goes on after the chat, no promise after a shutdown | `docs/guide/runs.md:265`, `docs/guide/runs.md:294` |
| Tasks and unfinished work go to the Git remote, a second private remote is possible | `README.md:107`, `docs/guide/getting-started.md:187`, `docs/guide/getting-started.md:276-278` |

## Add your own rules, skills and workflows

| Statement | Proof |
|---|---|
| A rule, with its example | `docs/guide/customising.md:11` |
| A skill, with its command | `docs/guide/customising.md:9` |
| A workflow, a staging release as example, with its command | `docs/guide/operational-workflows.md:3`, `docs/guide/operational-workflows.md:80` |
| `hb upgrade` puts it in force, `hb rollback` goes back | `docs/guide/customising.md:9`, `docs/readme-reference.md:53`, `docs/readme-reference.md:317` |
| Here `hb` stands for the path of the clone | `docs/guide/getting-started.md:108`, `README.md:97-104` |
| Another field can keep its own set in a Git repository | `docs/guide/customising.md:13`, `docs/guide/customising.md:148` |

## Footer

| Statement | Proof |
|---|---|
| The licence does not cover the names, the logo, or the photos and tools of others | `TRADEMARKS.md:3`, `THIRD-PARTY-NOTICES.md:26` |
