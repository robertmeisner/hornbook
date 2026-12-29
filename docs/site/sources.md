# Sources of the page

Each statement of `site/index.html`, in the order of the page, with the place that proves it.

- **Guide:** files of the public repository at commit `802eb5e6ceb4`, version 0.12.717, read on 22 December 2026. The number is the line. In `92c4bf5930b0`, version 0.12.718, none of these statements had changed.
- **0.12.719:** a row that ends with this number was read or tried in version 0.12.719 on 22 December 2026, and its line numbers belong to that version.
- **Third round:** a row that ends with these words was read on 22 December 2026 in the files as the third round of this page leaves them, after version 0.12.719. The setup texts changed in that round, so its line numbers belong to that state.
- **Fourth round:** a row that ends with these words was read on 23 December 2026 in the files as the fourth round leaves them, after version 0.12.720. The setup texts changed again.
- **Fifth round:** a row that ends with these words was read on 29 December 2026 in the files as the fifth round leaves them, after version 0.12.856. The setup asks fewer questions, and the commands install `hb` once.
- **Trial:** version 0.12.719, set up in an empty home folder on Linux x64, in a project with one commit on the branch `master`, with real downloads and without Claude Code or Codex on the PATH.
- **Record:** the demo project Postcard, branch `hb/backlog` at `b3d032c08d39`, folder `receipts/POST-2/`. All names there start with `20261222T`. Their times are UTC. The project is a demo that is not public, with real work on it. The makers of the page keep it.

## Opening

| Statement | Proof |
|---|---|
| Title, description and the preview for links (`og:` lines, `share.jpg`) | The same words as below in this table. The tests before the merge: `docs/guide/tasks.md:252` |
| An open-source tool for Git projects, MIT licence | `LICENSE:1`, `README.md:91` |
| Each task is written down | `README.md:21` |
| Built by one agent, reviewed by another | `README.md:10`, `docs/guide/overview.md:177`, `docs/guide/tasks.md:238` |
| You talk to one agent, the coordinator, which directs the others | `README.md:74`, `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69` |
| hb merges a change only after the review and the project's checks have passed | `README.md:10`, `README.md:30`, `docs/guide/tasks.md:252` (the merge starts only for the reviewed state, then the checks run on the exact merge) |
| An agent alone: you describe a change in a chat and read the diff yourself, the reasons stay in that chat | `README.md:46`. The commit stays too, so the page speaks only of the reasons. 0.12.719 |
| With hb, the task, the reviews and the decisions stay in Git | `README.md:46`, `README.md:60` |
| Tested on Windows and Linux, Macs with Apple silicon supported but not verified | `README.md:89`, `docs/capabilities.md:11-13` |

## One task, line by line

| Line | Proof |
|---|---|
| You, in the chat: the request | The request as it was sent to the coordinator, word for word. The makers of the page keep it |
| 03:33 Coordinator writes POST-2 with two results that can be checked | Record `T033344896Z-draft-b3a502f2.json`, and the Acceptance Criteria in the task file of POST-2 |
| 03:41 Task review: before anything is built. To fill the square edge to edge, the card would have to be cut, and a rule forbids that | Record `T034133027Z-grill-9e871325.json`, finding G1 |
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
| The project is a demo, but the work on it is real | The record of POST-2, in the rows of "One task, line by line" |
| Tasks and decisions are kept in the project's Git repository | `README.md:21`, `docs/readme-reference.md:473` |
| A workflow has fixed steps, and four of them are review, saving the review, repair and its check | `README.md:61`, `docs/capabilities.md:44`, `docs/guide/runs.md:15`, and the picture |
| The full records of runs stay on your computer | `docs/guide/run-records.md:5`, `docs/guide/runs.md:114`. Git ignores `.hornbook/runs.jsonl` in the demo project |
| A short result goes into the task | `docs/workflows.md:1008-1009` (verdict, commit and findings), `docs/guide/runs.md:151` (tokens and cost). 0.12.719 |

Pictures of the app in its Dark theme, taken on 22 December 2026 from the demo projects: `overview*` is `/p/postcard/overview`, both taken within one minute, while POST-1 and POST-2 waited for acceptance. The wide one leaves out the bar at the top, because it shows how busy the computer was with other work. `decision*` is `/p/postcard/decisions`. `plan*` is a part of `/p/shift-swap/workflows/def/hornbook-task`, "Step graph". Nothing in them was changed. The logo is a smaller copy of the project's own `docs/assets/logo.png`. The photo behind the title, `trails-dark.webp`, is the one behind the title of the app's task pages, the same file as in `src/ui-assets/`. `THIRD-PARTY-NOTICES.md` names its author and licence under that name; the link picture holds it too.

## Start with one message

| Statement | Proof |
|---|---|
| The message | `README.md:74`, word for word: `test/site.test.mjs` compares the two. Third round |
| Claude Code or Codex in the top folder of the Git repository, a plain web chat cannot | `README.md:71`, `docs/guide/getting-started.md:12`, `docs/readme-reference.md:20`. Fourth round |
| The branch that hb should merge into, normally the main branch, or another one such as `staging` | `docs/readme-reference.md:21` (hb merges into the branch that is checked out at the setup), `docs/guide/landing.md:48`, `docs/guide/landing.md:65`. Fourth round |
| Put your own unfinished changes away, or commit them on another branch, because the setup pushes every commit of the branch you are on. Check that Git ignores files with passwords | `docs/guide/getting-started.md:151`, `docs/readme-reference.md:22`, `docs/readme-reference.md:31`, `README.md:88`. Two readers' trials of version 0.12.719: the setup of that version pushed an unfinished change, an unignored `.env` and private notes. The coordinator's trial of the third round: a commit that had not been pushed went along. Fourth round |
| The agents that hb starts have your rights and run commands without asking you | The row about the agents' rights under "What it does not do" |
| 1. Checks Node.js and Git, asks three questions (what the project is for, what should get better first, under what name you accept the work), says in one message how it does the rest, installs nothing before the yes | `docs/readme-reference.md`, "Start here", steps 1 and 2. `README.md`, "Quickstart". `test/readme-start.test.mjs` counts the questions. Fifth round |
| 2. Sets up, shows the test commands, asks you what to do if others can read your Git remote | `docs/readme-reference.md:24`, `README.md:81`. Fourth round |
| 2. Then it commits the files that hb made and pushes your branch | `docs/readme-reference.md:26`. The coordinator's trial of the third round: 783 files in the commit, no unfinished change, no draft and no `.env` on the remote. A commit that had not been pushed went along. Third round |
| 3. You do what only you can do. The message tells it to ask before the first AI run and before anything costs money, hb itself does not ask | `README.md:82`, `README.md:74`. A reader's trial: `hb deliver` started a run without a question about money. Third round |
| 4. Writes the goal and a first task, offers to open the app | `README.md:83-84` |
| 4. Other agents then refine the task, and this first AI run alone can use millions of tokens | `docs/readme-reference.md:27`, `docs/guide/getting-started.md:485` (two measured first runs: 7.2 and 4.3 million tokens). 0.12.719 |
| 4. The coordinator approves the refined task and has it built, you decide about the finished work | `docs/readme-reference.md:27-28`, `README.md:84`. Third round |
| 5. On another day, open a new chat in the same folder and ask it to go on as your coordinator | `docs/readme-reference.md:35`. Third round |
| The commands, their order, and that they start no AI workflow | `README.md`, "Quickstart", up to `hb doctor`: only its last line, `hb deliver`, starts AI work, and the page leaves that one out. `test/site.test.mjs` compares the clone command. The implementer ran the README's block as written, without `hb deliver`, in a throwaway project: every line ended with exit code 0. Fifth round |
| `npm install` makes `hb` a command for every project on this computer. It runs from the folder `hornbook`, which has to stay | `docs/readme-reference.md`, "Start here", step 3. Fifth round |
| If npm may not write to its global folder (`EACCES`), leave the `npm install` line out and type `node ../hornbook/bin/hb.mjs` in place of `hb` | `README.md`, "Quickstart", the sentence below the block; `docs/readme-reference.md`, "Start here", step 3. The page shows no `bin/hb.mjs` line of its own |
| `codex:builder` is the name under which hb records your coordinator, `claude:` or `codex:` and a word of your choice | `docs/readme-reference.md:10`, `docs/readme-reference.md:22`. Third round |
| If `modelSet` is missing, the AI steps run on Codex | `docs/readme-reference.md:20`, `docs/guide/getting-started.md:144`. The reviewer of this page saw it missing in a new project |
| `"modelSet": "sonnet-only"` runs them on Claude Code only | `docs/guide/models.md:87`, `docs/readme-reference.md:12`. Third round |
| The name of a branch that is not called `main` goes into the line with `"target"` | `docs/readme-reference.md:21`, `docs/readme-reference.md:23`. The coordinator's trials: `hb init` wrote `main`, and it was changed to `master` in the third round and to `staging` in the fourth. Fourth round |
| `--local-remote` makes a Git remote on your own computer and renames the only branch to `main`, leave it out if there is a remote | `docs/readme-reference.md:23`, `docs/guide/getting-started.md:38`. The trial: `master` became `main`. Fourth round |
| Find out who can read your Git remote, because `apply` puts the list of tasks there. A second, private remote is set up first | `README.md:132`, `docs/readme-reference.md:24`, `docs/guide/getting-started.md:286-299`. Fourth round |
| Workflows see only what has been pushed, `apply` prints the commands that stage exactly these files | `docs/guide/getting-started.md:44`, `docs/guide/getting-started.md:48`, `docs/readme-reference.md:22`. Third round |
| The README goes on to a first task | `README.md`, "Quickstart", from `hb task new` on. Fifth round |

## What it changes

| Statement | Proof |
|---|---|
| Files beside yours, `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` untouched | `docs/guide/getting-started.md:217`, `docs/guide/overview.md:44`. The code writes nothing there (`src/brief.mjs:451` in 0.12.687) |
| 783 files in a trial, nearly all of them in four folders | The trial: its setup commit holds 783 files, 345 of them in `.hornbook/releases`. The coordinator's trial of the third round: outside `.hornbook`, `.archon`, `.claude/skills` and `.agents/skills` it held only `hornbook.json` and `hornbook.lock.json`. 0.12.719 |
| For Codex also `config.toml` and `hooks.json` in `.codex`, unless Git tracks them | `docs/guide/getting-started.md:213`, `docs/guide/getting-started.md:382`, `docs/readme-reference.md:298` |
| hb gives its rules to every Claude Code chat in the project and to Codex in the terminal once the project is trusted there, and they tell the agent to work through hb | `components/policy/policy.md:6`, `docs/capabilities.md:62`, `docs/capabilities.md:64`. A reader's trial: the session hook of a built release printed "Work goes through hb and the installed workflows". Third round |
| A chat in the Codex app gets only one sentence that says so and sends its agent to hb's guide | `docs/agent-guide.md:3`, `docs/capabilities.md:35`, `docs/capabilities.md:64`. An offline trial with `codex app-server` 0.177.3: with instructions of the app's own the rules did not arrive, the sentence in the list of skills did. Not yet seen in the real app |
| After the push, the rules also reach the Claude Code chats of your colleagues, not their Codex chats | The hook is one of the pushed files. The two files in `.codex` stay on the computer: `docs/readme-reference.md:116`. Third round |
| The first workflow on Codex marks the project as trusted in Codex's settings in the home folder | `docs/readme-reference.md:677`. 0.12.719 |
| hb may ask you to add RTK, which shortens what commands print, to Claude Code's settings, that changes every project on this computer, hb works without it | `docs/guide/getting-started.md:81`, `docs/guide/getting-started.md:147`, `docs/guide/getting-started.md:175`, `docs/readme-reference.md:39`. A reader's trial: `hb doctor` gave the person the step `rtk init -g --auto-patch`, which added a hook on every Bash command to the user's own settings of Claude Code. Fourth round |
| `hb pump` starts new runs, `hb monitor` records what happens, both go on by themselves, stop them before `hb uninstall` | `docs/guide/pump-detach.md:17`, `docs/guide/parallel.md:111`, `docs/guide/monitor.md:3`, `docs/guide/monitor.md:23`. The trials: both ran on after `hb uninstall`, and `hb monitor stop` still ended the monitor. Fourth round |
| The removal holds for your colleagues once it is committed and pushed | `docs/guide/uninstall.md:24` (the removed files show as deleted in Git). The hook that gives their chats the rules is one of these files. Fourth round |
| What `hb uninstall` removes | Tried on 22 December 2026 by the reviewer of this page, in copies of the demo project, with 0.12.687 and 0.12.717: of the 656 files 324 went and 332 stayed (329 in `.hornbook/releases`, `.hornbook/.gitignore`, `hornbook.json`, `hornbook.lock.json`). `docs/guide/uninstall.md:32` |
| What stays after `hb uninstall`: the saved releases, `hornbook.json` and its lock file, the run records, the `backlog` folder, the downloaded programs, the entries in the settings of Claude Code and Codex in your home folder | The trial: `hornbook.json`, `hornbook.lock.json`, `.hornbook` (releases and build), `backlog` and the downloaded programs were still there. The run records: `docs/guide/uninstall.md:32`. The RTK hook in Claude Code's settings: `docs/guide/uninstall.md:48`. The project's entry in Codex's settings: no line of `docs/guide/uninstall.md` names its removal. Fourth round |
| The branches on the Git remote stay, `hb uninstall --all` lists most of what is left | `docs/guide/uninstall.md:40-42`. Its list names neither the downloaded programs nor the settings. Fourth round |

## What it needs

| Statement | Proof |
|---|---|
| Computer | `README.md:89`, `docs/capabilities.md:7-13` |
| The first test run on a Mac failed 54 of 8,174 tests | `docs/investigations/dh-2432-macos-failures.md:3-9`, `docs/capabilities.md:13`. Two more were cancelled |
| Programs: Node.js 22, Git 2.38 | `README.md:95`, `docs/readme-reference.md:77`, `docs/guide/getting-started.md:11` (`hb integrate` asks Git for the result of a merge with `git merge-tree --write-tree`, `src/integrate.mjs:444`. That option came with Git 2.38, so without it hb cannot land a task). DH-2722 |
| Archon runs the workflows, RTK shortens what commands print for the agents | `docs/guide/overview.md:152`, `docs/guide/getting-started.md:175`. 0.12.719 |
| Archon and RTK are downloaded into the home folder | `docs/guide/getting-started.md:147`, `docs/readme-reference.md:672`, `docs/guide/overview.md:7` (the home folder, unless `HB_HOME` names another one) |
| Agent: Claude Code, Codex or the coding agent Pi | `README.md:90`, `profiles/default/hornbook.json:49` (what Pi is) |
| `hb upgrade` needs Claude Code installed, but not signed in | `docs/guide/getting-started.md:14`, `docs/readme-reference.md:75`. Tried by a reviewer: with Codex and no Claude Code, `hb upgrade` ended with exit code 1 and activated nothing. With Claude Code installed but not signed in, it worked. 0.12.719 |
| Project: a Git repository with a commit and a command for its tests, set up in its top folder | `docs/guide/getting-started.md:12`, `docs/guide/getting-started.md:143`, `docs/readme-reference.md:20`. The coordinator's trial of the fourth round in a subfolder: `hb apply` listed only the release folder to save, and 433 files that the release needs stayed out of the commit. Fourth round |
| Each run has its own full copy in the home folder, `hb clean` shows which old copies can go | `docs/guide/getting-started.md:194`, `docs/guide/runs.md:217`, `docs/guide/runs.md:106`, `docs/guide/runs.md:111` |
| About 600 MB before the first run | The trial: 466 MB in the home folder (141 MB in hb's store, 325 MB for Archon's provider programs), and 124 MB for a clone of the public repository. 0.12.719 |
| The first setup, downloads included, took nine minutes | The trial: `hb apply` took 550 seconds, `hb init` one. 0.12.719 |
| Up to three tasks are built at once by default, up to two more can be refined beside them, both can be lowered | `docs/guide/parallel.md:43`, `docs/guide/parallel.md:56`, `docs/guide/parallel.md:145`. 0.12.719 |
| We have no figure for memory yet | Nothing found in the guide on 22 December 2026 |

## What it does not do

| Statement | Proof |
|---|---|
| The agents in a workflow have your rights and run commands without asking you. Their own copy is not a sandbox, an agent can reach other files | `docs/guide/models.md:273` ("What guards a Codex step"), `docs/guide/models.md:279` ("What guards a Pi step"), `docs/readme-reference.md:182`, `docs/capabilities.md:49`. Records of real steps: Claude Code ran with `permissionMode: bypassPermissions`, Codex with `approval_policy: never` and `danger-full-access`. 0.12.719 |
| Several agent sessions per task, millions of tokens per run | `docs/guide/tasks.md:238`, `docs/guide/models.md:7`, `docs/guide/getting-started.md:485` |
| More tokens than a plain chat | Small tests by the makers of the page. The guide has no such comparison |
| Two measured first tasks of November 2026, with an older version: refining about 9 and 6 dollars, building about 1 dollar each | `docs/guide/getting-started.md:485-486` ($8.57 and $6.48, $1.06 and $1.01, version 0.8.0, 11 November 2026). Third round |
| 10 dollars a run and 25 a day for a new project | `docs/guide/models.md:21`. Third round |
| The limit is not a firm ceiling, work on a subscription does not count by default | `docs/guide/models.md:21`, `docs/guide/models.md:7`, `docs/guide/models.md:18`, `docs/guide/models.md:44`. 0.12.719 |
| Work on Codex never counts toward it, because Codex reports no prices | `docs/guide/models.md:7`, `docs/guide/models.md:25`, `docs/readme-reference.md:619`. 0.12.719 |
| Its checks are the commands that test your project | `docs/guide/customising.md:18` |
| An agent can read a rule and still break it, a rule that must always hold belongs in a check | `docs/guide/parallel.md:37`, `docs/capabilities.md:61-62` |
| It guards its own merges, a plain `git push` gets past it | `docs/guide/landing.md:25`, `docs/capabilities.md:49` |
| The change is on `main` before you accept, another branch can be named | `README.md:20`, `docs/guide/tasks.md:254`, `docs/guide/landing.md:48`, `docs/guide/landing.md:65` (the last two also for a branch that takes changes only by pull request) |
| Sending a task back does not take the change out, it stays until the repair is merged | `docs/guide/tasks.md:276`. `hb task reject` writes a record of the decision and changes no branch of code (`components/backlog/commands/closing.mjs:158`). Fourth round |
| A run goes on after the chat, and one that a shutdown cuts off may have to start again | `docs/guide/runs.md:265`, `docs/guide/runs.md:294` |
| With `hb pump`, new runs can start for hours after the chat is closed, or without an end with `--continuous` | `docs/guide/pump-detach.md:17`, `docs/guide/parallel.md:111`, `docs/guide/parallel.md:145`, `docs/guide/parallel.md:158` (360 cycles, about one minute apart), `docs/guide/pump-continuous.md:3`. Fourth round |
| Decisions go there with the words you used | `docs/guide/tasks.md:17`. 0.12.719 |
| The agents' commits carry the name and e-mail address that Git has for you | `docs/guide/landing-privacy.md:26`. A reader's trial: the commits of code carried them, the commits with the tasks did not. Third round |
| Tasks, decisions and unfinished work go to the Git remote | `docs/readme-reference.md:24`, `README.md:132`. Fourth round |
| A second, private remote can hold them, if the agent hears of it before the setup, because adding it in Git alone is not enough | `docs/readme-reference.md:24`, `docs/guide/getting-started.md:187`, `docs/guide/getting-started.md:291`. The coordinator's trial of the fourth round: with `workflowRemote` in `hornbook.json` before `hb apply`, the public remote did not change. Fourth round |
| Finished work then goes there too, and you publish it yourself | `docs/guide/getting-started.md:304`, `docs/guide/getting-started.md:311`. Fourth round |

## Add your own rules, skills and workflows

| Statement | Proof |
|---|---|
| A rule, with its example | `docs/guide/customising.md:11` |
| A skill, with its command | `docs/guide/customising.md:9` |
| A workflow, a staging release as example, with its command | `docs/guide/operational-workflows.md:3`, `docs/guide/operational-workflows.md:80` |
| It commits and pushes the changed files | `docs/guide/operational-workflows.md:84`, `docs/guide/getting-started.md:48`. 0.12.719 |
| `hb upgrade` puts it in force, `hb rollback` goes back | `docs/guide/customising.md:9`, `docs/readme-reference.md:53`, `docs/readme-reference.md:317` |
| Another field can keep its own set in a Git repository | `docs/guide/customising.md:13`, `docs/guide/customising.md:148` |

## Read on

| Statement | Proof |
|---|---|
| The guide, topic by topic | `docs/guide.md:26` (the heading "Topics" that the link points to). Third round |

## Footer

| Statement | Proof |
|---|---|
| The licence does not cover the names, the logo, or the photos and tools of others | `TRADEMARKS.md:3`, `THIRD-PARTY-NOTICES.md:26` |
