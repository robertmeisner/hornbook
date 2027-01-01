# Sources of the page

Each statement of `site/index.html`, in the order of the page, with the place that proves it.

- **Guide:** files of the public repository at commit `802eb5e6ceb4`, version 0.12.717, read on 22 December 2026. The number is the line. In `92c4bf5930b0`, version 0.12.718, none of these statements had changed.
- **0.12.719:** a row that ends with this number was read or tried in version 0.12.719 on 22 December 2026, and its line numbers belong to that version.
- **Third round:** a row that ends with these words was read on 22 December 2026 in the files as the third round of this page leaves them, after version 0.12.719. The setup texts changed in that round, so its line numbers belong to that state.
- **Fourth round:** a row that ends with these words was read on 23 December 2026 in the files as the fourth round leaves them, after version 0.12.720. The setup texts changed again.
- **Fifth round:** a row that ends with these words was read on 29 December 2026 in the files as the fifth round leaves them, after version 0.12.856. The setup asks fewer questions, and the commands install `hb` once.
- **Sixth round:** a row that ends with these words was read on 29 December 2026 in the files as the sixth round leaves them, after version 0.12.862. The page shows new pictures and says what one can count on. These rows name a heading or a paragraph in place of a line, because lines move.
- **README:** `README.md` was written anew on 31 December 2026. Since then a row names one of its headings in place of a line, and the closed part under it where the words stand in one.
- **Trial:** version 0.12.719, set up in an empty home folder on Linux x64, in a project with one commit on the branch `master`, with real downloads and without Claude Code or Codex on the PATH.
- **Record:** the demo project Postcard, branch `hb/backlog` at `b3d032c08d39`, folder `receipts/POST-2/`. All names there start with `20261222T`. Their times are UTC. The project is a demo that is not public, with real work on it. The makers of the page keep it.

## Opening

| Statement | Proof |
|---|---|
| Title, description and the preview for links (`og:` lines, `share.jpg`) | The same words as below in this table. The tests before the merge: `docs/guide/tasks.md:252` |
| An open-source tool for Git projects, MIT licence | `LICENSE:1`, `README.md`, the licence badge under "Read on" |
| Each task is written down | `README.md`, "How a task gets done" and "Can't I just ask another agent to check?" |
| Built by one agent, reviewed by another | `README.md`, the second paragraph, `docs/guide/overview.md:177`, `docs/guide/tasks.md:238` |
| You talk to one agent, the coordinator, which directs the others | `README.md`, "What you do", `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69` |
| hb merges a change only after the review and the project's checks have passed | `README.md`, "Can't I just ask another agent to check?", `docs/guide/tasks.md:252` (the merge starts only for the reviewed state, then the checks run on the exact merge) |
| An agent alone: you describe a change in a chat and read the diff yourself, the reasons stay in that chat | `README.md`, "How hard can a download button be?", the last sentence: with one agent alone, finding the mistakes would have been your job. The commit stays too, so the page speaks only of the reasons |
| With hb, the task, the reviews and the decisions stay in Git | `README.md`, "Can't I just ask another agent to check?" |
| Tested on Windows, Linux and Macs with Apple silicon before a version is published | The row "Computer" under "What it needs". Sixth round |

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
| Open: accept the result, or send it back | The task stands at ACCEPTANCE and its owner is a person. `README.md`, "What you do" |

## Who does what

| Statement | Proof |
|---|---|
| Your part: say what you want, answer, accept or send back | `README.md`, "What you do" |
| The coordinator writes tasks and rules, records decisions, directs the others | `docs/guide/tasks.md:9`, `docs/guide/tasks.md:69`, `docs/readme-reference.md:473` |
| One agent builds in its own copy of the project | `docs/guide/overview.md:171`, `docs/guide/getting-started.md:194` |
| Another one reviews | `docs/guide/overview.md:177` |
| hb runs the commands that test the project before it merges | `docs/guide/tasks.md:252`, `docs/guide/customising.md:18` |
| Roles after a normal setup, can be changed, a person can approve each task | `docs/guide/tasks.md:9`, `docs/guide/tasks.md:310`, `README.md`, "What you do" |

## What it looks like

| Statement | Proof |
|---|---|
| The coordinator can open the app | `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", step 5. Sixth round |
| `hb ui` is a page on your own computer that changes nothing | `docs/guide/runs.md`, "Seeing what is going on" (it binds `127.0.0.1` only), `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", step 5. Sixth round |
| The app is real, the project is made up for the picture | `scripts/product-pictures.mjs` starts hb ui itself over a made-up project. Sixth round |
| Live: who works on what, what waits for you, and the row of boxes from idea to done | The picture, and `docs/guide/ui-fun-mode.md`. Sixth round |
| The board has a column for each stage, and a card for each task | The picture, and `docs/guide/features.md`, "How work moves". The columns have the names that the whole app uses, such as Idea, Refinement, Ready and Build: `src/ui-assets/fun/stage-names.mjs`. Sixth round |
| The checks run first, then another agent reviews, and what it finds is repaired and reviewed again | The picture, drawn from `components/workflows/hornbook-task/hornbook-task.yaml`, and `docs/guide/tasks.md`, "A task from idea to done", step 5: up to three rounds. Sixth round |
| Decisions are kept with the task, in the project's Git repository | `docs/guide/overview.md`, "Where work goes: branches and releases". Sixth round |

`node scripts/product-pictures.mjs` takes all pictures of the app, in its Dark theme: `live-*`, `board-*`, `steps-*` and `decision-*`, each for a wide window and, with `small` in its name, for a phone. The made-up project is called postcard and continues the example of this page: POST-2 is in work while other tasks wait, are ready or are done. The script chooses the part of the page that a picture shows. The wide pictures show the bar at the top of the app, but without its figures on how busy the computer is, because the script gives the app none. Nothing in a picture is changed afterwards. The README shows the two `live-*` files. The logo is a smaller copy of the project's own `docs/assets/logo.png`. The photo behind the title, `trails-dark.webp`, is the one behind the title of the app's task pages, the same file as in `src/ui-assets/`. `THIRD-PARTY-NOTICES.md` names its author and licence under that name; the link picture holds it too.

## Start with one message

| Statement | Proof |
|---|---|
| The message | `README.md`, "Quickstart", word for word: `test/site.test.mjs` compares the two. Third round |
| Claude Code or Codex in the top folder of the Git repository, a plain web chat cannot | `README.md`, "Quickstart", "Where the chat can run" in the closed part "What the agent does next, and what changes in your project", `docs/guide/getting-started.md:12`, `docs/readme-reference.md:20`. Fourth round |
| The branch that hb should merge into, normally the main branch, or another one such as `staging` | `docs/readme-reference.md:21` (hb merges into the branch that is checked out at the setup), `docs/guide/landing.md:48`, `docs/guide/landing.md:65`. Fourth round |
| Put your own unfinished changes away, or commit them on another branch, because the setup pushes every commit of the branch you are on. Check that Git ignores files with passwords | `docs/guide/getting-started.md:151`, `docs/readme-reference.md:22`, `docs/readme-reference.md:31`, `README.md`, "Quickstart", the box "Your unfinished work first". Two readers' trials of version 0.12.719: the setup of that version pushed an unfinished change, an unignored `.env` and private notes. The coordinator's trial of the third round: a commit that had not been pushed went along. Fourth round |
| The agents that hb starts have your rights and run commands without asking you | The row about the agents' rights under "What you can count on" |
| 1. Checks Node.js and Git, asks three questions (what the project is for, what should get better first, under what name you accept the work), says in one message how it does the rest, installs nothing before the yes | `docs/readme-reference.md`, "Start here", steps 1 and 2. `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", steps 1 and 2. `test/readme-start.test.mjs` counts the questions. Fifth round |
| 2. Sets up, shows the test commands, asks you what to do if others can read your Git remote | `docs/readme-reference.md:24`, `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", step 3. Fourth round |
| 2. Then it commits the files that hb made and pushes your branch | `docs/readme-reference.md:26`. The coordinator's trial of the third round: 783 files in the commit, no unfinished change, no draft and no `.env` on the remote. A commit that had not been pushed went along. Third round. Counted again on 31 December 2026: a new project gets 432 files (DH-3173) |
| 3. You do what only you can do. The message tells it to ask before the first AI run and before anything costs money, hb itself does not ask | `README.md`, "Quickstart", the message, and step 4 in the closed part "What the agent does next, and what changes in your project". A reader's trial: `hb deliver` started a run without a question about money. Third round |
| 4. Writes the goal and a first task, offers to open the app | `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", steps 5 and 6 |
| 4. Other agents then refine the task. This first AI run is the most thorough one and can use millions of tokens, most of them from the cache | `docs/guide/getting-started.md`, the two measured first runs: refining took 7.2 and 4.3 million tokens and cost more than building. `docs/guide/tasks.md`, "A task from idea to done": the project's checks, a draft and two reviewers, in up to three rounds. The cache: `docs/costs.md`, "Per run": 93 of 100 input tokens in 1,170 runs of `hornbook-groom`, 4.3 million on average. Sixth round |
| 4. The coordinator approves the refined task and has it built, you decide about the finished work | `docs/readme-reference.md:27-28`, `README.md`, "Quickstart", the closed part "What the agent does next, and what changes in your project", step 6. Third round |
| 5. On another day, open a new chat in the same folder and ask it to go on as your coordinator | `docs/readme-reference.md:35`. Third round |
| The commands, their order, and that they start no AI workflow | `README.md`, "Quickstart", the closed part "Run the commands yourself instead", up to `hb doctor`: only its last line, `hb deliver`, starts AI work, and the page leaves that one out. `test/site.test.mjs` compares the clone command. The implementer ran the README's block as written, without `hb deliver`, in a throwaway project: every line ended with exit code 0. Fifth round |
| `npm install` makes `hb` a command for every project on this computer. It runs from the folder `hornbook`, which has to stay | `docs/readme-reference.md`, "Start here", step 3. Fifth round |
| If npm may not write to its global folder (`EACCES`), leave the `npm install` line out and type `node ../hornbook/bin/hb.mjs` in place of `hb` | `README.md`, "Quickstart", the closed part "Run the commands yourself instead", the first point below the block; `docs/readme-reference.md`, "Start here", step 3. The page shows no `bin/hb.mjs` line of its own |
| `codex:builder` is the name under which hb records your coordinator, `claude:` or `codex:` and a word of your choice | `docs/readme-reference.md:10`, `docs/readme-reference.md:22`. Third round |
| If `modelSet` is missing, the AI steps run on Codex | `docs/readme-reference.md:20`, `docs/guide/getting-started.md:144`. The reviewer of this page saw it missing in a new project |
| `"modelSet": "sonnet-only"` runs them on Claude Code only | `docs/guide/models.md:87`, `docs/readme-reference.md:12`. Third round |
| The name of a branch that is not called `main` goes into the line with `"target"` | `docs/readme-reference.md:21`, `docs/readme-reference.md:23`. The coordinator's trials: `hb init` wrote `main`, and it was changed to `master` in the third round and to `staging` in the fourth. Fourth round |
| `--local-remote` makes a Git remote on your own computer and renames the only branch to `main`, leave it out if there is a remote | `docs/readme-reference.md:23`, `docs/guide/getting-started.md:38`. The trial: `master` became `main`. Fourth round |
| Find out who can read your Git remote, because `apply` puts the list of tasks there. A second, private remote is set up first | `README.md`, "Quickstart", the closed part "Run the commands yourself instead", the point on your Git remote below the block, `docs/readme-reference.md:24`, `docs/guide/getting-started.md:286-299`. Fourth round |
| Workflows see only what has been pushed, `apply` prints the commands that stage exactly these files | `docs/guide/getting-started.md:44`, `docs/guide/getting-started.md:48`, `docs/readme-reference.md:22`. Third round |
| The README goes on to a first task | `README.md`, "Quickstart", the closed part "Run the commands yourself instead", from `hb task new` on. Fifth round |

## What it changes

| Statement | Proof |
|---|---|
| Files beside yours, `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` untouched | `docs/guide/getting-started.md:217`, `docs/guide/overview.md:44`. The code writes nothing there (`src/brief.mjs:451` in 0.12.687) |
| 783 files in a trial, nearly all of them in four folders | The trial: its setup commit holds 783 files, 345 of them in `.hornbook/releases`. The coordinator's trial of the third round: outside `.hornbook`, `.archon`, `.claude/skills` and `.agents/skills` it held only `hornbook.json` and `hornbook.lock.json`. 0.12.719. The website still shows this older number: on 31 December 2026 `hb init` and `hb build --dry-run` in a new project counted 432 files for Git, 216 of them in `.hornbook/releases`, because the pages of the guide are no longer copied and the plugin `egm` starts switched off (DH-3173) |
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
| Computer: the systems, and that hb refuses any other | `README.md`, "Quickstart", the list of what you need in the closed part "Run the commands yourself instead", `docs/capabilities.md`, "Supported platforms". Sixth round |
| The whole test suite passes on Windows, Linux and Macs with Apple silicon before a version is published | `docs/testing.md`: every release requires a full hosted run on Linux, Windows and macOS that passed. Such runs passed on macOS for versions 0.12.831, 0.12.835, 0.12.841, 0.12.853, 0.12.854 and 0.12.855: `docs/capabilities.md`, the row `darwin-arm64`. Sixth round |
| Programs: Node.js 22, Git 2.38 | `README.md`, "Quickstart", the list of what you need in the closed part "Run the commands yourself instead", `docs/readme-reference.md:77`, `docs/guide/getting-started.md:11` (`hb integrate` asks Git for the result of a merge with `git merge-tree --write-tree`, `src/integrate.mjs:444`. That option came with Git 2.38, so without it hb cannot land a task). DH-2722 |
| Archon runs the workflows, RTK shortens what commands print for the agents | `docs/guide/overview.md:152`, `docs/guide/getting-started.md:175`. 0.12.719 |
| Archon and RTK are downloaded into the home folder | `docs/guide/getting-started.md:147`, `docs/readme-reference.md:672`, `docs/guide/overview.md:7` (the home folder, unless `HB_HOME` names another one) |
| Agent: Claude Code, Codex or the coding agent Pi | `README.md`, "Quickstart", the list of what you need in the closed part "Run the commands yourself instead", `profiles/default/hornbook.json:49` (what Pi is) |
| `hb upgrade` needs Claude Code installed, but not signed in | `docs/guide/getting-started.md:14`, `docs/readme-reference.md:75`. Tried by a reviewer: with Codex and no Claude Code, `hb upgrade` ended with exit code 1 and activated nothing. With Claude Code installed but not signed in, it worked. 0.12.719 |
| Project: a Git repository with a commit and a command for its tests, set up in its top folder | `docs/guide/getting-started.md:12`, `docs/guide/getting-started.md:143`, `docs/readme-reference.md:20`. The coordinator's trial of the fourth round in a subfolder: `hb apply` listed only the release folder to save, and 433 files that the release needs stayed out of the commit. Fourth round |
| Each run has its own full copy in the home folder, `hb clean` shows which old copies can go | `docs/guide/getting-started.md:194`, `docs/guide/runs.md:217`, `docs/guide/runs.md:106`, `docs/guide/runs.md:111` |
| About 600 MB before the first run | The trial: 466 MB in the home folder (141 MB in hb's store, 325 MB for Archon's provider programs), and 124 MB for a clone of the public repository. 0.12.719 |
| The first setup, downloads included, took nine minutes | The trial: `hb apply` took 550 seconds, `hb init` one. 0.12.719 |
| Up to three tasks are built at once by default, up to two more can be refined beside them, both can be lowered | `docs/guide/parallel.md:43`, `docs/guide/parallel.md:56`, `docs/guide/parallel.md:145`. 0.12.719 |
| We have no figure for memory yet | Nothing found in the guide on 22 December 2026 |

## What you can count on

| Statement | Proof |
|---|---|
| **Work goes on without you.** Close the chat, and a build that has started carries on | `docs/guide/runs.md`, "Starting a run in the background, and waiting for it": a supervisor process holds the run, not the chat. Sixth round |
| Ask the coordinator to keep going, and `hb pump` starts the next tasks for hours | `docs/guide/parallel.md`, "Keeping the places full": 360 cycles, about one minute apart. `docs/guide/pump-detach.md`: with `--detach` it outlives the chat. Sixth round |
| Leave the computer on, and say stop when you have had enough | `docs/guide/pump-detach.md`, "Stop": closing the chat does not stop it. `docs/guide/runs.md`, "Recovery": a machine shutdown interrupts a run. Sixth round |
| **Your own checks decide.** hb merges nothing that fails them, so a rule you write as a check holds for every merge hb makes | `docs/guide/customising.md`, "Your checks", `docs/guide/tasks.md`, "A task from idea to done", step 6. It speaks of hb's own merges, because a plain `git push` gets past hb: `docs/capabilities.md`, "Tamper resistance". Sixth round |
| A second agent looks for what the checks miss | `docs/guide/tasks.md`, "A task from idea to done", step 5: the review follows the checks, by an agent that did not build the change. Sixth round |
| **A thorough process that saves tokens.** Building, reviewing and testing take more than one chat | `docs/guide/tasks.md`, "A task from idea to done". The page does not say that hb uses fewer tokens than an agent alone: the project's own comparisons show the opposite. Sixth round |
| A tool that shortens what commands print | RTK: `docs/guide/runs.md`, the paragraph on `hb-rtk` in "Running hb inside a workflow node". Sixth round |
| A small task is checked by one reviewer instead of two | `docs/guide/tasks.md`, "A task from idea to done", step 3: a small task gets one combined grill, a single reviewer that does both reviews. This is the check of the task before the build. Sixth round |
| A shorter route for small fixes that you can switch on | `docs/guide/overview.md`, "Fast lane for small changes": optional, a person or a delegate enables it. Sixth round |
| In more than 2,000 finished tasks on Hornbook itself, 95 of every 100 input tokens came from the cache | The part [How the 2,463 finished tasks were counted](#how-the-2463-finished-tasks-were-counted), below this table. Sixth round |
| Claude and Codex bill the cache at about a tenth of the price | `docs/guide/agent-pool-continue.md`, the table of providers: a tenth, and a twentieth for some of the newest models. `docs/guide/models.md`, "Cache reads count a tenth toward the run limit". Sixth round |
| **No clicking “allow” all day.** The agents work in a separate copy of the project for each run | `docs/guide/overview.md`, "Where things run": each run has its own Git worktree. Sixth round |
| They run commands with your rights and without asking you. The copy is not a sandbox: an agent can reach your other files too | `docs/guide/models.md`, "What guards a Codex step" and "What guards a Pi step", `docs/capabilities.md`, "Tamper resistance against an agent in a run": agents have full access. Records of real steps, read for the first round: Claude Code ran with `permissionMode: bypassPermissions`, Codex with `approval_policy: never` and `danger-full-access`. Sixth round |
| **Finished work arrives by itself.** Reviewed and tested changes reach `main` first; then you accept them or send them back | `docs/guide/tasks.md`, "A task from idea to done", steps 6 and 7: `main` by default, and the owner's acceptance follows. Sixth round |
| One you send back stays in until its repair is merged | `docs/guide/tasks.md`, the paragraph on `hb task reject`. The command writes a record and changes no branch of code (`components/backlog/commands/closing.mjs`). Sixth round |
| Let hb merge into another branch | `docs/guide/landing.md`, "Landing on a protected branch", the heading that the link points to. Sixth round |
| **You set the budget.** 10 dollars a run and 25 dollars a day for a new project. You can change both | `docs/guide/models.md`, "A new project starts small" and "Raising a limit". Sixth round |
| They count work on Claude or DeepSeek that is paid by the token | `docs/guide/models.md`, "Spend limits", first paragraph. It also counts Pi with prices, which the page leaves out. Sixth round |
| hb stops a run that reaches its limit, once the step under way has ended | `docs/guide/models.md`, "Known limits": a step without a cap of its own finishes before hb can stop the run. Sixth round |
| A Claude subscription and Codex count in tokens: set that limit | `docs/guide/models.md`, "Spend limits", the heading that the link points to: the money limits leave a subscription out, Codex reports tokens only, and `runTokens` and `dayTokens` are the limits for them. Sixth round |
| **Your tasks stay in your Git.** Tasks, decisions and reviews live in your repository and go to its remote, with the words you used | `docs/guide/overview.md`, "Where work goes: branches and releases". The words: `docs/guide/tasks.md`, "Everyday use", `--words`; a project can keep summaries instead. Sixth round |
| The agents commit under the name and e-mail address Git has for you | `docs/guide/landing-privacy.md`, "hb doctor". A reader's trial of the third round: the commits of code carried them. Sixth round |
| If others can read that remote, ask the agent before the setup for a second, private one | `docs/guide/getting-started.md`, "A private workflow remote", the heading that the link points to. `docs/readme-reference.md`, "Start here", step 4. Sixth round |
| Finished work then goes there too, and you choose what to publish | `docs/guide/getting-started.md`, "What may reach origin": hb never writes to `origin` there, only the owner publishes. Sixth round |

### How the 2,463 finished tasks were counted

Counted on 29 December 2026 in Hornbook's own backlog: `hb task list --all --json` lists every task, and 2,463 of them stood at DONE. The README names this number under "The small print, in large print".

The share of the cache comes from the same tasks, with the figures of `docs/costs.md`, "Per task", a file that is not in the public copy of this repository. 2,322 of the 2,463 have both figures, input tokens and cached input tokens: 25.3 billion input tokens together, 95.0 percent of them cached.

### What a task costs

The README, step 2 of "Start here" in `docs/readme-reference.md` and `docs/guide/getting-started.md` name a price for a task in Hornbook's own project: about 13 dollars when it is refined first, about 3 when it is built without refining.

Counted on 31 December 2026 in `docs/costs.md`, "Per run", a file that is not in the public copy of this repository. The count takes the tasks whose first run began on or after 20 December 2026 and that were built, and adds up all runs of a task. It leaves out a task when one of its runs has no price.

| Tasks | How many | Median of a task |
|---|---|---|
| Refined and built | 149 | 12.73 dollars |
| Built without refining | 287 | 3.08 dollars |

The prices are the list prices that the AI tools report, not a bill. The changes that go without refining are the small, clear ones, so the difference is not only the price of the refining. Another project pays other prices, because its tasks, checks and models differ.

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
