# Changelog

All notable changes to Hornbook are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow the `version` in `package.json`.

Entries are written when a version is published, not by each change.

## Unreleased

## [0.12.910] - 2027-01-02

### Let two renders share a machine with one build

Give each tool its own limit in `hornbook.json`. With `"slots": { "engine": 2, "build": 1 }` and three places available for long commands (for example, four machine places with one reserved for short checks), two renders can run alongside one build. A third render waits and tells you which processes hold the places and for how long.

Use `hb slot --pool engine -- node render.mjs` at the project root or in a project check. Use the same names and limits in every checkout sharing the hb store. The [machine limit](docs/guide/checks.md) still applies. Existing commands need no changes.

### See who acts next

An owner who only accepts work can see the pump’s status in `hb brief` without instructions to run it. A coordinator sees the next step for a new idea or a task in refinement without an empty list of next steps below it. `hb start` recognizes numbered project goals even without an introductory paragraph.

An otherwise quiet `hb report` now shows the first task in refinement and its coordinator. It counts recent blocks separately from decisions waiting on you. The report can reuse task history already checked by `hb brief`. In Live, expand repeated failures to reach each run. A single card in Links has more room for its title and next step.

### Find the right fix before starting a run

When Claude Code or Codex reports a login but hb cannot confirm the account, check the profile folder on the machine that runs the job. Setup, `hb brief` and `hb doctor --all` now distinguish that case from being signed out. When a login is missing, preflight groups repeated requirements and shows the fix before the affected steps.

Run `hb guide` before setup for the first steps. At a terminal, `hb start --as human:alex` leads with Alex’s role and next action. `hb init` explains which costs your limits cover, and `hb apply` shows the Git total including release files and removals.

## [0.12.908] - 2027-01-02

### The landing privacy check reads saved releases again

Git usually hides the text of generated release files in a diff. That could hide a private address or home path added directly to a saved release. Projects with the [landing privacy check](docs/guide/landing-privacy.md) enabled now check those lines too.

Activation keeps your other rules in `.hornbook/.gitattributes`. A build alone leaves the file unchanged. Uninstall removes only the release rule and deletes the file if nothing remains.

### Recover a waiting run after an update

If an update removed a run's release folder, run `hb run --check <run-id>` in the main checkout. With a configured integration branch in the task ledger, hb looks there even when you have a task branch checked out. If a partial clone lacks files needed to decide whether the run can be retired, hb blocks retirement until you fetch them.

For a damaged active release, run `hb doctor`. If Git has no usable copy and a rebuild fails, keep the remaining files while you recover the original sources or find another copy. [Repairing a damaged release](docs/guide/short-answers.md#a-damaged-release).

### A withdrawn approval stays visible

When a coordinator takes back approval to land a task, `hb brief` and `hb task next-step` show the reason and how to approve the reviewed commit again. The pump can still land other tasks. [Taking a yes back](docs/guide/landing-together.md#taking-a-yes-back).

## [0.12.906] - 2027-01-02

### A missing file can no longer loosen your project's rules

If files are missing from the active release, hb tries to restore them from your project's Git history first. If that copy is unavailable, it tries to rebuild the release. When hb still cannot read a required limit or check, it stops before starting work. A partially copied release could previously leave a check out or apply a default limit.

If someone changed a file in that folder, hb leaves it alone. Run `hb doctor` to see the next step. [Recovering a damaged release](docs/guide/short-answers.md#a-damaged-release).

### Which tests ran, and where

`hb validate --domain <folder>` now reports how long each step took. The [test record](docs/guide/customising.md#which-tests-a-check-covered) lists the selected files, working folder, command, Git revision, Node version and outcome. It also says whether tracked files had changed. Use it to compare a check at the top of a repository with one in a profile. The same test can pass in one folder and fail in the other. hb still runs both checks.

### When the pump stops

The report, brief and Tasks page check old requests against the current task list. If one task is done and another still needs you, only the second counts towards the wait. If hb cannot read the list, it keeps the request and says what it could not verify.

`hb monitor status` shows running work even when only some Archon homes answer. A handover more than ten awake minutes past its deadline now reads as stalled.

### A moving view of the 3D worlds

Leave any of the [six worlds](docs/guide/ui-fun-mode.md#watch-it-as-a-3d-world) alone for a few seconds and the camera starts to move. Drag to take over, or follow an agent. Reduced motion keeps the automatic tour off. On the glowing reef, a successful landing sends the whale above the waves before it splashes back down.

### Other fixes

- On Windows, when a new program gets the process number of an old one, hb can tell them apart and free the old program's place for a heavy check.
- When the owner sends a task back for refinement, the pump gives them ten minutes to edit it before starting the next round of refinement.
- hb recognises more ways of writing credentials in decision text and shows you the text it saved when it made a change.
- The Live page keeps task numbers together and the top bar leaves room for two-digit counts.
- During an update, the pump checks that both the hb program and the files used to build the release are stable before handing work over. If it cannot verify a private workflow remote, it waits up to an hour for the connection to return.
- `hb store sources` reports a broken link as missing and recognises more ways of spelling the same Unicode file name after a move between computers.
- The descriptions of lead time, cycle time and throughput now use the same stage names as the task board.

### Updating

Follow the [update guide](docs/guide/updating.md). On the main computer, update hb to `v0.12.906`, settle stopped builds and run `hb upgrade --bump patch` in the project. Include the new `.hornbook/.gitattributes` file when you save the setup. It marks the release copy as generated so that it takes less space in a code review.

On a second computer, settle stopped builds with the old hb first. Then update hb, pull the project and run `hb sync`.

## [0.12.900] - 2027-01-01

### Before you update

If you come from a version before 0.12.891, first read "Before you update" in each older entry below, down to your own version.

Do steps 1 to 3 on one computer; your other computers come after that, in another order (step 4).

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.900`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.900` in the project instead, and write `npx hb` wherever these notes say `hb`. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Settle stopped builds.** A build that is still running needs nothing, and one that waits for your answer can be answered after the update. One that waits at a usage limit or was cut off cannot go on after step 3; `hb brief` names those. Either continue it with `hb run --resume <run-id> --as <who claimed the task>` and let it end first, or give it up:
   - If it waits, run `hb run --cancel <run-id> --as <you>`.
   - If it was cut off, run `hb run --wait <run-id> --as <you>`, copy out any file it says would be lost, and then run the command it prints.
3. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder. Commit and push what it changes, together with `package.json` and its lock file when hb is in there. This time the change also takes more than 200 files out for good: the copies of the guide's pages ([see below](#fewer-files-in-your-project)).
4. **On each of your other computers** do step 2 first, with the hb you still have there, then step 1, then `git pull` and `hb sync`. Keep this order: the newer hb may ask for the pull before it names the stopped builds. When hb is in the project's `package.json`, leave step 1 out there: after step 2 run `git pull`, `npm install` and `npx hb sync`. [Updating](docs/guide/updating.md).
5. **Start `hb ui` again** on every computer where you use it.
6. **Look whether your pump still runs,** if you use one (it builds tasks in the background and can bring the finished ones into your project): `hb monitor status` says so. This one time the old pump still hands over in the old way, which can end it, above all on Windows; start it again if it is gone. If an agent's chat started it with `--continuous`, let that chat run `hb start` within an hour of step 1, and then look once more.

### Fewer files in your project

- A new project now gets about half as many files in its Git: 432 in our count, where it was 928. The guide's pages are no longer copied into every project. `hb guide <page>` prints a page, for you and for your agents, and `hb guide guide` prints the list of all pages.
- Your existing project loses only those copies, at the next upgrade. No command, check or setting goes away. If a file of your own points into `hb-guide/guide/`, write `hb guide <page>` there.
- The optional reviewer plugin Elephant-Goldfish (`egm`) is switched off in new projects; hb's own reviews work as before. `hb component enable egm`, then `hb upgrade`, switches it on. An existing project keeps what it has.

[What setup adds](docs/guide/getting-started.md#see-what-setup-adds-first).

### Nothing waits without a reason

- **The pump goes on after an update, on Windows too.** The pump is hb's background program: it builds tasks and brings the finished ones into your project, which hb calls landing. After an update of hb it starts a new pump and ends itself. On Windows the new pump ended together with the old one. A pump started for a fixed number of rounds could end at an update on any computer. Nobody was told. From the next update on the old pump waits up to an hour until the new one can start, and `hb monitor status` says what it waits for. It checks that the new one took over, and otherwise writes the reason into its log, with the command that starts it again. If an agent's chat started it with `--continuous`, let that chat run `hb start` within that hour; with [a private remote](docs/guide/pump-private-route.md), commit the update within it. [Hand-over](docs/guide/pump-continuous.md#hand-over).
- **A yes you took back no longer holds up other work.** You can give your yes to landing a finished task, and take it back. The pump then leaves out only that task and lands the others by itself. It does the same when you send the task back or when it was reviewed again at a new commit. `hb brief` no longer sends you to land such a task by hand. [Taking a yes back](docs/guide/landing-together.md#taking-a-yes-back).
- **You can answer a waiting build after `git pull`.** When the pull removed the copy of hb in your project that the build started with, hb brings that copy back from your project's history, takes your answer, and the build goes on. Before, it refused.

### Your projects can leave each other notes

- When you work with several projects on one computer, the agent that coordinates one of them can leave a question or a decision for the one that coordinates the other, also from Claude Code to Codex: `hb note send <project> "<question>" --as <you>`. Whoever coordinates there finds it at the next start and answers it. You no longer carry messages from chat to chat. Both projects need this version of hb.
- The first time, the other side agrees. Until then it sees only who wants to write, not the text.
- A note is only a report: it starts no work, gives no right and counts as no approval. It stays on this computer and wakes no closed chat.
- If the other project was deleted or cloned anew, the sender learns that the note may have to be sent again.

[Notes to another project](docs/guide/coordinator-note.md#notes-to-another-project).

### One set of names in the app

- In `hb ui` the stages of a task have the same plain names on every page: Idea, Refinement, Ready, Build, Review, Waiting to land, To accept, Done. The stations on its page Live show Build and Review as one place. Before, Live said "Waiting to land" where the Tasks board said "VERIFY". Point at a name to see the one the commands use; those do not change. [Tasks](docs/guide/ui-tasks.md).

### Questions about the backlog are answered faster

- `hb task status`, `show`, `list` and `next --parallel <n>` read only the files they need and ask Git each thing once. On our Windows computer the same question about one task took 1.4 seconds in place of 2.2, the middle of six tries each. The first question in a new copy of a large project still takes long, 84 seconds in place of 89, because hb then reads the whole backlog once.
- One command keeps the same text file, such as a test result, as proof with several tasks at once: `hb task evidence <task> <task> --file <path> --as <you>`. [Evidence behind a decision](docs/guide/decision-evidence.md).

### The 3D worlds say what waits for you

The page Live in `hb ui` can show your project as a 3D world. One of these worlds, First Light, shows your open tasks as cut gems that travel from station to station. [Fun mode](docs/guide/ui-fun-mode.md).

- When one thing waits for you, its amber label in the world now says what to do and which task it is about, for example "1 for you · Accept: Opening hours on the start page". Several say how many they are. Choose the label for a card that lists each of them and leads to its task.
- In First Light everything else gets dark for about four seconds around what waits for you: when the world opens and when something new waits, and at most once a minute while the page stays open. It never does so when your computer is set to reduce motion, when the page has light colours, or while an agent is stopped or a run or landing has just failed.
- A task you choose there becomes the largest gem of its pile and is easy to follow from station to station.
- The label of another project says why it needs a look, such as "1 agent stopped, 1 for you".

### Folder names and secrets stay out of the reasons you give

- hb already took full folder paths, such as that of your home folder, and the secrets it recognises out of lessons and decision records. Now it does the same with every other text you type into a backlog command, such as the reason for a pause, a closed task or one you send back. In their place stands `<path>` or `<secret>`. A text with somebody's private e-mail address is refused, as before, until you take the address out.
- A person's exact words that are kept as proof stay as they are, and so does everything an older version saved. Look there yourself if others can read your backlog.

[What hb cleans, and what it leaves](docs/guide/tasks.md#what-hb-cleans-out-of-a-text-you-type).

### Can you still change a finished film?

- A finished film, render or document still opens when a script or a model it was made from got lost in a move, and you notice only when you want to change it. For a result you keep in hb's store, keep a short list of those files in Git, and `hb store sources <list> --folder <name>=<path>` tells after a move which of them are unchanged, changed, missing or unknown. It only reads: hb does not look for such files itself and copies nothing.

[Checking that you can still change it](docs/guide/results-outside-git.md#checking-that-you-can-still-change-it).

### Smaller things

- The weekly retrospective counts every repeated run, also where runs have no price, as on a subscription. Its evidence and its guide page also say why the list of results you sent back can be longer than the number beside it: a task sent back twice counts once and is listed twice.
- The record of a build that you started again names the real reason why it began anew.
- When a script step in a workflow of your own starts an AI agent, the line `# hb:agent` under it makes `hb ui` say so instead of `automatic check`. [Your own workflows](docs/guide/operational-workflows.md).
- On Linux `hb clean` also lists the small browser folders that a command stopped with Ctrl-C left in `/tmp`, once they are a day old, and `hb clean --yes` removes them.
- If your project uses the local remote that `hb init --local-remote` made, `hb upgrade` can push to it by itself once you have committed the changes of an update. In two more cases in which your Git settings could send that push elsewhere, it now leaves the push to you.
- The [first look](docs/guide/first-look.md), in which an agent opens a finished page before you do, no longer gives up after 30 seconds when a busy computer makes the browser slow; it waits up to two minutes.

## [0.12.891] - 2027-01-01

### Before you update

If you come from a version before 0.12.879, first read "Before you update" of the versions in between below. Version 0.12.890 stood on the `main` branch without a release, and this entry replaces its notes. If you use it, you already have the new Archon.

Four things can stop work that went through before. Most projects have none of them:

- **You chose a model or its thinking level (`effort`) yourself.** hb now runs on Archon 0.21.2, the new release of the engine behind every workflow. It does not start a run with a level that the chosen model does not offer, also in the workflows hb brings. The refusal names the levels on offer and the places where yours can be set. Choose another one there. On a task card it counts at once; anywhere else it counts after the next `hb upgrade --bump patch`. [How](docs/guide/updating.md#moving-to-archon-021).
- **You wrote workflows of your own.** The new Archon treats a few things differently in them, such as a script step whose package is not installed. [What to change](docs/guide/updating.md#moving-to-archon-021).
- **You let a landing pass with a failing test.** If your tests write the results list that hb reads (`HB_TEST_RESULTS`), a file that failed there now stops the landing also when the command itself reports success, as `npm test | tee log` does. Tell your test tool that the failure is known: [three ways with Node](docs/guide/checks.md#accept-a-known-failure).
- **You set `WEB_UI_ORIGIN` for the Archon console.** Write the whole address, with `https://` or `http://` in front. An address without one of these no longer starts the console.

Then update. Do steps 1 to 4 on one computer; your other computers come after that, in another order (step 5).

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.891`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.891` in the project instead, and write `npx hb` wherever these notes say `hb`. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Update Claude Code, if your workflows use it.** Run `claude update`. The new Archon starts no Claude step on a Claude Code older than 2.1.327, and `hb doctor` asks for 2.1.334 or newer.
3. **Settle stopped builds.** A build that is still running needs nothing: it finishes on the release it started on. One that waits for your answer can still be answered after the update on the computer where you run step 4; on your other computers answer it before `git pull` (step 5). One that waits at a usage limit or was cut off cannot go on after step 4; `hb brief` names those. Continue it with `hb run --resume <run-id> --as <who claimed the task>` and let it end before step 4. To give it up instead, run `hb run --cancel <run-id> --as <you>` for one that waits. For one that was cut off, run `hb run --wait <run-id> --as <you>`, copy out any file it says would be lost, and then run the command that it prints. If you miss one, hb refuses to continue it and names the release it started on; activate that release again, and the build can go on.
4. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder. It downloads the new Archon first, which can take several minutes. Commit and push what it changes, together with `package.json` and its lock file when hb is in there. If it stops and lists tasks, nothing was activated: read the list, then accept it with the command it prints, or settle a task first and run the upgrade again. [What to do](docs/guide/updating.md#when-the-new-release-reads-a-task-at-another-stage).
5. **On each of your other computers** do steps 2 and 3 first, with the hb you still have there, then step 1, then `git pull` and `hb sync`, which also downloads the new Archon. Before `git pull`, also answer each build there that waits for your answer, and let it end: `hb run --wait <run-id> --as <you>` shows when. The pull removes the release it started on, and hb then takes neither your answer nor the check of that build. Keep this order: once the newer hb and the pushed update are there, `hb brief` first asks you to bring the project up to date and does not list the stopped builds. When hb is in the project's `package.json`, leave step 1 out: after step 3 run `git pull`, `npm install` and `npx hb sync`. [Updating](docs/guide/updating.md).
6. **Start `hb ui` again** on every computer where you use it. The pump, which builds and lands tasks in the background, moves to the new release by itself if you started it with `--continuous`. If an agent's chat started the pump, let that chat, or a new chat of the same coordinator, run `hb start` after the update. The pump waits an hour for it, sometimes counted from step 1; after that it ends, and you start it again.

### Your key moves along to the new Archon

- Each Archon version has a folder of its own and reads only that one. When hb first sets up the folder of a newer version, it now copies your `.env` and your `config.yaml` into it from the folder of the last version your project used on this computer, and says so in one line that shows no key. Before, both stayed behind, and a step that signs in with that key could not start after the update.
- This also works when this computer skipped a version: hb passes over the folder of a version that was never really set up here, even if Archon made that folder just to look something up.
- After the update, change a key in the new folder, `~/.archon/hornbook-engines/0.21.2` (or the same place under your `ARCHON_HOME`). hb copies only once and does not keep the two folders in step.
- **You learn when another key counts.** When an upgrade or a rollback moves your project to another Archon version and the two folders hold different keys or settings, hb says so in one line for each file. After a mere `git pull`, compare them yourself. Open the new file before the next run, because its key decides which account pays. hb changes neither file. [What moves along](docs/guide/short-answers.md#sign-in-first).
- If an earlier update left your files behind, [copy them by hand](docs/guide/short-answers.md#sign-in-first).

### A failed landing check names every broken test file

- Before finished work lands, hb runs all your tests. When some fail, the result now names each file that needs a repair, with the place of its output. Before, it named only the first, and you learned of the next one after another repair and another full check. It needs a project that tells hb how to run one test file alone (`singleTest`) and whose tests write the results list.
- hb still stops a hopeless check early: when a test file fails that the work itself added or changed, and on Linux also once five files have failed again on their own. So one result names five files at most. On macOS and Windows only the first of these two stops it, and with `hb deliver`, which lands one task by itself, neither does. In these cases the result names no file when more than 20 have failed.
- When the cause lay outside your work, such as a full disk or a fault in somebody else's change, the same commit can be checked once more without a change to it: give your yes to the landing after the failure. If you had already given it, take it back first. The message of the pump, which lands finished work in the background, names both commands.
- On Linux, a landing no longer waits for test programs that an interrupted check left behind. It ends them after about 15 seconds and starts.

[What a failed check says](docs/guide/landing.md#what-a-failed-check-says).

### Take back your yes to a landing

- This is mainly for you if `"pump": { "landAfterYes": true }` stands in your `hornbook.json`, so that nothing lands before you have read it. When a doubt comes up after your yes, take it back: `hb task land-yes <task> --take-back --reason "<why>" --as <you>`. Give it again when the doubt is settled. Before, you had to pause the task or send it back. Without that setting, give the yes again at once. Otherwise the pump still prepares the task, its landing is refused, and no other task lands until you give the yes and run `hb lane land --as <you>` on the computer whose pump lands.
- If the pump had already prepared a landing with this task, that landing stays open until you decide, and the pump starts no other one meanwhile. On the computer whose pump lands, the answer to the command names both ways on.
- An older hb still counts a yes that was taken back. First update every computer where you give or take back a yes, and the one whose pump lands.

[Taking a yes back](docs/guide/landing-together.md#taking-a-yes-back).

### What hb says about a run is true, and leads on

- A run stays watched when the computer is short of memory for a moment. Before, the process that watches it could end by itself. The run then went on without its limits, and the later steps of a build failed because the file with their assignment was gone.
- hb no longer records a run as ended while it still goes on, so nobody starts the same work twice. When a landing or a run was interrupted, the command hb names finishes it, or ends it so that you can start again, or hb says what to look at first. Before, that command could refuse, wait without end or ask the wrong place.
- When hb has settled a conflict between a task and work that landed before it, and the result still fails a check, the task now waits for a repair build, also when you started the merge by hand. A running pump starts that build when the task is claimed under the pump's own name; otherwise the task names the command. Before, this was easy to miss.
- For finished work, the next step in `hb brief` and `hb start` says that a running pump lands it, but only when the pump can. When the pump waits for you, it says so.
- When a run has ended but a program it started still goes on, such as a development server, the new Archon keeps the folder of that run closed to other runs. hb names the run and the command that opens the folder again; stop the program first. [A folder an ended run still holds](docs/guide/runs.md#a-folder-an-ended-run-still-holds).

### The console and the task board open when you click

- The two links in `hb ui` start their program again after it has ended or its start broke off, and the page says what happened and what to do. Before, a link could stay dead or start a program twice.
- The Archon console can listen at another address of your computer. [End a console that still runs](docs/guide/runs.md#when-a-running-console-lacks-the-protection), then start the page with the address in `HOST`, on Linux and macOS for example `HOST=192.168.1.20 hb ui`, and the link leads there. Before, it waited without end. Do that only in a network you trust, because anybody in it can then use the console and so run commands on your computer.

### Folder names with a space

- Commands that hb prints for you to copy now work when the project lies in a folder whose name has a space.
- **A user name of two words no longer stays half visible.** hb takes the path of your home folder out of the lessons and decisions it saves with a task. The second word, often a family name, could stay there. Now both go. The reason you give when you pause, close or send back a task is saved as you write it, so leave such a path out there. What an older version saved stays as it is; look there yourself if others can read your backlog. In a folder hb does not know, such as the home folder of another computer, it still removes only the part before the space.

### Smaller things

- The [README](README.md) was written anew for people who see Hornbook for the first time. It tells how one small task really went, with the two mistakes that were found, what a task costs in our own project, and what to look out for before you try it.
- When hb offers the fast lane, the short way for a small fix, it now reminds you before the build that this is the wrong way for a change to safety, sign-in, data formats or agreed interfaces. The choice stays yours: `hb task fast-lane <task> --full --as <you>` takes the full way.
- If you limit how many agents work at once (`agentPool`), a Claude step may now wait for a free place as long as it has to. Its program already runs while it waits and takes about 120 MB of memory ([how places are taken](docs/guide/agent-pool.md#where-places-live)). A Codex step still ends after 30 minutes of waiting.
- If a script of yours reads the result of an `hb run` that waits for its run: when the run still goes on, the verdict is now `running` and nothing is recorded yet. `hb run --check <run-id> --as <you>` records it once it has ended.
- The warning that a program for your checks is missing no longer names one that is there, or one that your project installs anew for each landing.
- Coming from a version before 0.12.879, the upgrade can stop at finished tasks, because a task they were built on was sent back. It now prints the command that accepts them.
- A [first look](docs/guide/first-look.md) shows an application down to its end, also when a notice such as a cookie question lies in front of it.
- `hb task rejoin`, which brings back work from a separate copy of the backlog, also works when that work completed a larger task. [Bringing work back](docs/guide/rejoin.md).
- `hb clean` also lists the small folders that ended runs left in the temporary folder, and `hb clean --yes` removes them. [Which ones](docs/guide/run-records.md#message-folders-that-runs-left-behind).
- When exactly one thing waits for you, `hb ui` and `hb report` now say `1 needs you`. On Live, the row of boxes that shows how many tasks stand at each place is now headed "From idea to done".
- On Linux, `hb ui inspect` and the first look at a page during a build now also work with an ordinary Chrome when the path of your temporary folder is longer than 53 characters. Before, the browser ended at once.
- The demo project in the 3D worlds of Fun mode has invented names only.

## [0.12.879] - 2026-12-30

### Before you update

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.879`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.879` in the project instead, and write `npx hb` wherever these notes say `hb`. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Settle stopped builds.** They cannot go on after step 3. `hb brief` names those that wait at a usage limit or were cut off. Continue one with `hb run --resume <run-id> --as <who claimed the task>` and let it end before step 3. To give one up instead, run `hb run --cancel <run-id> --as <you>` for one that waits, or `hb run --wait <run-id> --as <you>`, with the command it prints, for one that was cut off.
3. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder, and commit and push what it changes, together with `package.json` and its lock file when hb is in there. On each of your other computers, do step 2 first, with the hb you still have there: `hb brief` names only the stopped builds of the computer it runs on, and after the pull they cannot go on. Then do step 1, pull and run `hb sync`. When hb is in the project's `package.json`, leave step 1 out there: after step 2 pull, then run `npm install` and `npx hb sync`. [Updating](docs/guide/updating.md).
4. **Start `hb ui` again** on every computer where you use it, and read what it prints in the terminal: it ends an Archon console that an older hb left running, or says why it did not and gives the command that ends it (see below).

If `hb upgrade` stops and says that a finished task "would finish or open again", a task it depends on was probably sent back or closed after it had landed. `hb task status <finished task>` names that task. Either land it again first, or let the coordinator or product owner run `hb task override <finished task> --dependency <the task it waits for> --reason "it had already landed" --as <you>` for each finished task that depends on it directly. Then run `hb upgrade --bump patch` again. If it still lists tasks, it prints the command that accepts them.

If you come from a version before 0.12.864, read "Before you update" of 0.12.864 below too: since then some commands print less unless you ask for all of it. If you come from a version before 0.12.722, restart the computer before step 4: `hb ui` does not notice a console that old.

### Show a finished result to somebody who does not know the project

- Whoever builds or reviews a page, a video or a program knows what it is meant to say, and no longer sees where it fails to say it. Put one line of its own into the Scope of a task, and an agent that knows nothing about your project looks at the finished result while the review runs, says how it understands it, and the review reports where that differs from the task: `First look: open: site/tickets.html | who: a visitor on a phone | goal: buy two tickets`.
- It works for pages, pictures, videos, texts and what a program prints. A page needs Chrome or Chromium on the computer that builds, a video needs `ffmpeg`. It costs one short call of a model and mostly runs beside the review. When a task is refined, hb proposes the line if its main result is something people look at or use, and you approve it with the task. Without the line nobody looks and no model starts.
- The look shows a long form to its end, also inside a dialog, and names what did not fit in its pictures. When the end of a video file is missing but the rest can still be played, it says so, and a page it opens cannot store a download on your computer. A command you name in the line does not get the environment variables that hb knows as keys or logins of your agents; it can still read a key kept in a file.

[A first look at a finished result](docs/guide/first-look.md).

### `hb ui` no longer uses an old Archon console without protection

- Since 0.12.873 the console refuses what other websites send it, but one that was left running over the update did not. `hb ui` now notices such a console and no longer links to it. It ends it when it can prove that hb started it and no workflow run is in progress in it. Otherwise it says in its terminal why it left it running and how to end it. Do that as soon as its runs are done: until you end it, other websites may still reach it. The Archon console link then opens a protected one.
- If you set `HOST` to an unusual name of your own computer, such as `127.0.0.2`, update: only this version protects the console fully there.

### Finished work lands without somebody starting each step

- `hb pump` works in the background: it builds what is ready, checks finished tasks together and lands them. It also refines open tasks, and approves them where you are the product owner; `--grooms 0` leaves refining to you. When it is not running, `hb brief` and `hb start` now give the coordinator the whole command that starts it: `hb pump --as <you> --land --continuous --detach`. When a landing is due, the best next moves of `hb brief` name it first. Before, both named only the landing by hand for finished work, which waited until somebody came back. The line `next, for <task>` in both still shows the commands for landing by hand: use them for a task that has to land now, and always when your tasks are on a private remote. [Landing tasks together](docs/guide/landing-together.md).

### Accept a film or another file that stays outside Git

- A new page shows how to review, accept and hand over exactly the file that was finished, when it must not go into Git: a small text file names it by its content, and `hb store get` hands out those bytes. [Results that stay outside Git](docs/guide/results-outside-git.md).
- `hb store put` now replaces a stored copy that is damaged. Before, it kept the damaged one and said nothing.

### The same state on every computer

- A task accepted on one computer reads as done on every other one: hb now fetches the branches your tasks land on, usually `main`, together with the backlog. Before, it stayed at Verify there until somebody ran `git fetch`.
- The Live page of `hb ui` names a build with its title from the start, and says that a slow task list is still being read; before, it said that the backlog cannot be read.
- With two copies of a project open, the dashboard now counts each task once also while one of them cannot be read, and a project it could not read at its start appears once that is repaired.
- A task that has landed keeps its place in every list when the task it was built on goes back for repair. Before, it fell back to an early stage although nothing about it had changed.

### Numbers and lists you can use sooner

- `hb runs report` and `hb metrics` leave out the hours in which the computer slept, so a run over night no longer looks ten hours long. hb can measure this only on Linux and WSL; for every other run, and for runs from before this version, the report says for how many it does not know.
- The first list of the tasks of a large project in a new copy appears sooner: with 3,100 tasks after 74 seconds instead of 135 on our computer. Later lists are as fast as before.

### Smaller things

- The first click on the task board or the Archon console says that it is downloading, how much, and that this happens once per version, and the page waits for it. Before, it only said that the program was starting, and the task board gave up after two minutes even while it was still downloading.
- [The README](README.md) links a five-minute film that shows how Hornbook works.
- In its list of ideas that nobody has yet weighed against the project's goals, `hb brief` puts those with five or more notes first, shows how many notes each has, and names what you can do: keep collecting, refine one outcome, or split the idea.
- In a [tryout](docs/guide/tryout.md), agents use a reviewed change and list its faults. Once the coordinator has confirmed them, hb now names one next step that works for each person; before, some of the steps it named were refused.
- The check before a landing also works when other programs have used up the computer's file watchers.

## [0.12.873] - 2026-12-30

### Before you update

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.873`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.873` in the project instead. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Settle stopped builds.** They cannot go on after the upgrade. `hb brief` names those that wait at a usage limit or were cut off, and `hb runs recent --json` lists the runs that ended, the failed ones among them. Continue one with `hb run --resume <run-id> --as <who claimed the task>`. To start it over instead, first give it up: `hb run --cancel <run-id> --as <you>` for one that waits, and `hb run --wait <run-id> --as <you>`, with the command it prints, for one that was cut off. Both keep the commits on the task's branch, and until then hb starts no new build of that task. After a failed build you need no such step.
3. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder (`npx hb upgrade --bump patch` when hb is in its `package.json`), and commit and push what it changes, together with `package.json` and its lock file when hb is in there. On your other computers, update hb too, pull and run `hb sync`. [Updating](docs/guide/updating.md).
4. **End an open Archon console, then start `hb ui` again,** on every computer where you use it. A console opened before the update does not have the protection described next, and a new `hb ui` goes on using it without a warning. Press Ctrl+C in the terminal where `hb ui` runs: that ends the page and the console it started. The buttons Restart dashboard and Turn off leave the console running, and closing the terminal can too. If you did one of these since you opened the console, restart the computer, or end the console by the number that `hb upgrade` prints in its line `ui: current (pid ...)`: `kill <number>` on Linux and macOS (not `kill -9`, which leaves its server running), `taskkill /T /F /PID <number>` on Windows. On a computer where you ran only `hb sync`, no number is printed: restart that computer.

If you come from a version before 0.12.864, read "Before you update" of 0.12.864 below too: since then some commands print less unless you ask for all of it.

### Your Archon console answers only its own page

- **This is a security repair. Update if you open the Archon console from `hb ui`.** That console is a small server on your computer which can start workflows, and workflows run commands. It now refuses what any other website open in your browser sends it, before Archon sees the request; a link to the console still opens it in a tab. Every earlier version lacks this. Steps 1 and 4 above are enough to get it, even before you upgrade a project.
- If you open the console at another address than `127.0.0.1` or `localhost`, for example through a proxy or a tunnel, set `WEB_UI_ORIGIN` to that address, such as `https://console.example.com`, in the terminal where you start `hb ui`. Take a `WEB_UI_ORIGIN` line out of the project's `.env` file (and out of `.env.local`, `.env.development` and `.env.production`): it does not work there, and it also cancels the setting in the terminal. End a running console first, as in step 4, because it keeps its old setting. The refusal names this setting too.
- The console listens on your own computer only. To open it to the network on purpose, set `HOST` in the terminal where you start `hb ui`, for example `HOST=0.0.0.0`. Do that only in a network you trust: anybody in it can then use the console, and so run commands on your computer, and only a part of this protection works there.
- This covers the console that hb opens, not one you start yourself with `archon serve`.

[How hb starts the console](docs/guide/runs.md#seeing-what-is-going-on).

### See in Live what is built on another computer

- Live, the page of `hb ui` that shows the work as it happens, now has a card for each task that is being built on another computer, with who took it and how long ago. It works for projects in a folder of yours, where the card comes about five minutes after somebody took the task, and for those you open by their address, where it comes with the next reading of the backlog, a minute or two later. Steps and logs of such a build stay unknown, because the shared backlog does not record them.
- When whoever took such a task has recorded nothing in the shared backlog for more than six hours, it no longer counts as work in progress. It moves to one line below the cards; open the line to see who took it and how long nothing was heard. This does not mean that the work has ended.
- An open `hb ui` now reads the shared backlog of a project in a folder of yours again every minute while you look at it, so what somebody records on another computer shows within about two minutes, on the other pages too; only the card of a build comes later, as said above. Before, it asked the remote only until it had answered once.
- The list of failed runs under Workflows says when a task is being built again on another computer.

[What another computer builds](docs/guide/ui-fun-mode.md#what-another-computer-builds).

### Trust the numbers in Live

- When a backlog cannot be read, Live says that its numbers are not known. Before, it showed zeros and said that nobody was at work. In the replay of the last day the stations and the arrows show a dash too.
- When you open two folders of the same project together, each task counts once, as long as both name the remote by the same address. Before, the arrows between the stations, the last ten minutes and the 3D worlds counted it twice.
- In the arrows between the stations and in the replay of the last day, a task that was given back now goes to Refinement, where it waits for a new approval. Before, it stayed at Ready there after a failed or cancelled build, although its station already showed it at Refinement.
- With several projects, the first sentence stays short: it no longer names the projects that are in remote mode or whose runs cannot be read, and only says how many are not fully known. The list right below it names those and the reason; a project in remote mode is marked in its row under Projects.

### Pass the faults of a tryout on with one command

- [`hb run hornbook-tryout`](docs/guide/tryout.md) lets a few agents use a reviewed change and lists the faults that held up. When the tryout passed, the list now ends with one command for the task's coordinator. It records the faults on the task, sends the task back to repair and hands the tried repairs to the next build. Before, you copied each fault by hand. Leave out a fault with `--set-aside "<number of the fault>: <reason>"`. Give the command before the task is accepted; after that, hb asks you to put the faults into a new task.
- After a build that passed, hb says in one line when a tryout is worth it: for a large task (size L or XL), or for a change to a file or folder you name in `hornbook.json`, as in `"tryout": { "paths": ["src/payments/"] }`. Nothing waits for it.

### Get an answer that leads on

- The help and the guide now say that [`hb slot`](docs/guide/checks.md#hb-slot) is for any heavy command, such as a compiler, a render or an export, and not only for test runs. They also say that `--short` is for short work only, because all projects on the computer share its few places, and why to switch off the helper program that some tools leave running.
- When Git refuses to read a project's folder, for example because it belongs to another user, hb shows Git's own words with the cause.
- When hb cannot fetch the backlog while you accept an upgrade, it now says just that. Before, it always said that the remote could not be reached, also when Git had failed for another reason.
- `hb task override --dependency` with a task that yours does not depend on names the tasks it does depend on, and no longer offers a ready command for one of them, because an override lifts a gate.
- `hb task lesson --task` with a task ID in small letters writes nothing and prints the whole command with the right ID, ready to run. With an empty ID it also writes nothing and says so; before, it filed a new idea.
- `hb run hornbook-task` with neither a task nor an instruction now offers only the form with `--task`. Before, it also offered a build from an instruction alone, which always stops at its first check.

[Short answers and the next step](docs/guide/short-answers.md) lists the corrected commands.

### Smaller things

- When a step of a build tries out another name with `git config --global`, the commits still carry the name and address from your own Git settings. Before, that other name could sign the commits of every build that was running.
- The task board in the browser runs on Backlog.md 2.1.1. The Pi command-line tool, which hb installs only if you turn it on, is now 1.12.0.

## [0.12.868] - 2026-12-30

### Before you update

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.868`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.868` in the project instead. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Settle stopped builds.** They cannot go on after the upgrade. `hb brief` names those that wait at a usage limit or were cut off, and `hb runs recent --json` lists the runs that ended, the failed ones among them. Continue one with `hb run --resume <run-id> --as <who claimed the task>`. To start it over instead, first give it up: `hb run --cancel <run-id> --as <you>` for one that waits, and `hb run --wait <run-id> --as <you>`, with the command it prints, for one that was cut off. Both keep the commits on the task's branch, and until then hb starts no new build of that task. After a failed build you need no such step.
3. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder (`npx hb upgrade --bump patch` when hb is in its `package.json`), and commit and push what it changes, together with `package.json` and its lock file when hb is in there. If `hb ui` is open, start it again. On your other computers, update hb too, pull and run `hb sync`. [Updating](docs/guide/updating.md).

If you come from a version before 0.12.864, read "Before you update" of 0.12.864 below too: since then some commands print less unless you ask for all of it.

### Wait less

- `hb upgrade --preview` no longer looks through ignored folders, such as downloaded packages, on Windows. When both versions read tasks with the same code, it works out each task once instead of twice. Every ten seconds it says what it is doing and for how long.
- A first setup that was cut off, for example by a closed terminal or by the time limit an agent gives its commands, goes on when you run the same command again. Before, when it was cut off while it registered the AI providers, which takes minutes the first time, the next try waited 15 minutes and then asked you to remove a folder. hb goes on by itself only where it can prove that the earlier setup has ended; otherwise it waits as before.
- When the computer stops just as hb begins or ends the recording of a finished run, Git can leave a lock file behind. The next check of that run now removes it once it is a minute old, and records the run. Before, when only that file was left, every check refused until somebody deleted it by hand.
- A small task whose change holds a picture, sound, video, font or PDF stays on the short way without a refinement. hb names each such file, asks the coordinator to open it, and then takes the confirmation. Other files whose change Git cannot show as text, such as programs, Word documents and archives, are still refused.

### Get the command that works

- A corrected command now keeps every option you typed, and hb changes only the task ID in it. A task ID in small letters is corrected in more places: for a refinement, for a landing, for `hb task override --dependency` and for `hb task claim --on`. Before, `hb task claim --on` refused such an ID without naming the right one.
- `hb task override --dependency` now refuses a task that yours does not depend on, records nothing and names the tasks it does depend on. Before, it reported success although it lifted nothing that the task waits for, so a script that calls it can now stop there.
- `hb task note`, `comment`, `log` and `remark` are answered with the command that adds a line to a task.
- `hb run hornbook-task` with neither a task nor a message starts nothing and names the command that builds a task. Before, it started a run without a task, which stopped at its first check.
- `hb task --help` works in a subfolder too.
- After a failed refinement, the next step is now a command that leads on. Where a project uses the fast lane, a small task that waits for another one is offered that short way instead of a refinement it does not need. When a conflict kept every task off a landing lane, `hb lane check`, `land` and `refresh` name the command that repairs it.
- When an early start on a reviewed task is refused because hb was updated in between, the refusal names the commands that lead on.

[Short answers and the next step](docs/guide/short-answers.md) lists the corrected commands; [early start](docs/guide/early-start.md) covers the refusal after an update.

### Read what is really missing

- When a refined task still waits for something else, such as an answer or an empty field, `hb task next-step` says what is missing. Before, it proposed another paid refinement, which would not have settled it.
- In a project without hb, `hb brief` names the two setup commands straight away. Before, it had the agent ask you once more whether the project shares the hb on your computer or keeps its own.
- After `hb init` and before the first `hb apply`, `hb doctor` says when a Git repository, a remote or a check is missing. Without any one of them, `hb apply` refuses.
- A copy of the project that has not fetched the integration branch yet is asked to fetch it. Before, hb said that the setup was not pushed.
- When `hb upgrade --preview` cannot trust the active version because a file was changed or its activation is not committed or pushed, it names the file and the step that helps.
- When the remote cannot be reached while you accept an upgrade, hb says that nothing was activated and that you can run the same command again.
- A change of scope or a rejected result takes the reviews of a task back. When a known defect that waits for repair is lost that way, hb now names it, so that you can pass it on.
- A built task that was given back and only needs an independent check that a known defect is repaired is now offered to the next agent by `hb start` and `hb task next`. `hb pump` still leaves it alone.

## [0.12.864] - 2026-12-29

### Before you update

1. **Update hb itself.** In the folder where you cloned it, run `git fetch --tags`, then `git checkout v0.12.864`, then `npm install -g .`. Leave the last command out if you start hb by its path. If your project keeps hb in its `package.json`, run `npm install --save-dev git+https://github.com/robertmeisner/hornbook.git#v0.12.864` in the project instead. (`hb update` is something else: it renews the pinned parts of a project.)
2. **Settle stopped builds.** They cannot go on after the upgrade. `hb brief` names those that wait at a usage limit or were cut off, and `hb runs recent --json` lists the runs that ended, the failed ones among them. Continue one with `hb run --resume <run-id> --as <who claimed the task>`. To start it over instead, first give it up: `hb run --cancel <run-id> --as <you>` for one that waits, and `hb run --wait <run-id> --as <you>`, with the command it prints, for one that was cut off. Both keep the commits on the task's branch, and until then hb starts no new build of that task. After a failed build you need no such step.
3. **Upgrade each project.** Run `hb upgrade --bump patch` once in its main folder (`npx hb upgrade --bump patch` when hb is in its `package.json`), and commit and push what it changes, together with `package.json` and its lock file when hb is in there. If `hb ui` is open, start it again. On your other computers, update hb too, pull and run `hb sync`. [Updating](docs/guide/updating.md).

In a project that nobody has upgraded yet, `hb doctor` and `hb init` already answer the new way, `hb deliver`, `hb run` and `hb task` work mostly as before, and `hb run hornbook-tryout` is refused.

**If a script reads the output of hb, look at three commands.** Version 0.12.855 already accepts these options, so you can add them before you update:

| Your script reads | Add |
| --- | --- |
| the output of `hb init` | `--json` |
| a row of `hb doctor`, such as `drift none` | `--all` |
| `status` or `taskDetails` from the output of `hb deliver` | `--json` |

### Start with three answers

- When an agent sets hb up for you, it starts with three questions: what the project is for, what should get better first, and under what name you accept the work. In the same message it says how it will do the rest, and it installs or pushes nothing before your yes. Later it asks only when it finds something you must decide, and always before the first AI run. The [README](README.md#quickstart) has the prompt.
- `hb deliver` is the one command to remember: it has a task refined, built, reviewed and merged, and stops when somebody must decide. The hints of `hb task new`, `hb task goal-fit` and `hb task next-step` now name it to the task's coordinator instead of several separate commands. Projects that want a decision before each start (`admission` set to `declared`) still get the separate ones.
- `hb start` no longer prints the rules of a role when it also lists their file to read. After an update it lists only the files that changed.

### Get a short answer and the one next step

- `hb doctor` starts with a verdict, every warning and the next steps. `hb init` says what it wrote and what comes next, and `hb` alone names the few commands you need most. `hb doctor --all`, `hb init --json` and `hb help` print the rest.
- `hb deliver` ends each stop with two plain lines on the error output (stderr): what happened, and what to do next. The normal output is still one JSON document, without its two largest parts.
- While Claude Code or Codex says that it is signed out, `hb run` and `hb deliver` start no new run that needs it, continue no stopped build and claim no task; they name the sign-in command instead. Sign in and run the same command again. `hb pump` starts nothing either and goes on by itself after the sign-in. A run that uses a provider profile is not checked this way. If you sign in another way and hb stops you by mistake, set the environment variable `HB_SIGN_IN_CHECK` to `off` where you start hb.
- Until your first push, hb names the one step that is missing: the commit or the push. After a later upgrade or repair, `hb doctor` names what is still to be saved or pushed.
- `hb doctor` now notices when files in the folder of the active release were changed, added or lost, and names the commands that restore it. They delete added files, so it first tells you which ones to move out.
- A mistyped command, or `hb deliver` or `hb task` without the task ID it needs, gets an answer in one or two lines, with the right command where hb can tell which one you meant. A task ID in small letters is answered with the right one. In a subfolder of the project hb names the folder to run the command from.

[Short answers and the next step](docs/guide/short-answers.md) shows each form.

### Accept what an upgrade changes, with a reason

A new version can read the same backlog differently, for example count a review finding only as advice from then on. An upgrade that would move tasks to another stage stops, lists them and now also prints the command that accepts exactly these changes. The same command accepts recent runs that the new version judges differently, for example as blocked instead of passed. Copy it as printed and fill in only the reason and your name as the backlog knows it, such as `human:anna` for a person or `claude:coordinator` for an agent.

To accept moved tasks you need to be the coordinator or product owner of each of them, or their delegate. The history of each task then says who accepted the change, when and why. If the listed changes are different by then, the upgrade stops again and shows the new list. A task that would finish, close or open again cannot be accepted: settle it first or stay on the version you have. [How it works](docs/guide/updating.md#when-the-new-release-reads-a-task-at-another-stage).

`hb upgrade --preview` shows the changes to your tasks beforehand, but not those to your recent runs. It now also works in a project that keeps large files in Git LFS, and on Windows when Git wrote some files of hb with Windows line endings.

### Let somebody use a change before you accept it

`hb run hornbook-tryout --task <id> --as <you>` sends two or three agents to use a reviewed change the way its users will. Another agent repeats every fault they report, and you get a list of those that held up, each with its steps, its severity and, where one was found, a tried repair. It works for texts and pictures too. The list is advice: nothing waits for it and nothing is applied.

It takes about as long as a large build. The first one here took 65 minutes, cost about 10 dollars at list price, and found nine smaller faults after the tests and the review had passed. If you pay for Claude by API key, raise the limit first: a new project stops a run at 10 dollars, and a run stopped there cannot go on. Set `limits.runUsd` in your `hornbook.json` to 20, for example, look at `stepUsd` and `dayUsd` beside it, run `hb upgrade --bump patch` and commit what it changes, because the new limit counts only after that. [When it is worth it](docs/guide/tryout.md).

### See a project that is worked on from another computer

`hb ui --remote <URL>` shows a project that you do not have in a folder here. Give it the Git address of the repository that holds the backlog, the branch `hb/backlog`; if the team keeps its tasks on a private remote, that is not the address of the code. You now get the same menu and pages as for a local project: Live with its 3D worlds, the task board and every task's history, decisions, documents, and the finished builds with their costs as far as the backlog recorded them. Before, you saw only a list of the tasks and the text of each. You can look but not change anything. Builds under way, landings and logs are known only on the computer that runs the project, and the pages say so.

hb reads the backlog again about once a minute while you look. It keeps what it fetched in the folder `.hornbook-remotes` in your home folder, so the next start is quick, and you can delete that folder while no `hb ui` runs. From GitHub and other servers that offer partial downloads it fetches the backlog and the documents but no code. A plain Git server sends the newest state of all files. [How it works](docs/guide/ui-remote.md).

For a project in a folder of yours, Live, the first page of `hb ui`, now says when it is in remote mode and how old its reading of the backlog is. It is in this mode when the newest record of its backlog came from another computer and is more than a day newer than the last run or backlog change on yours. Tasks, stages and finished work show as for any project. What hb cannot watch from here, the runs and landings, is marked as switched off. The mode ends by itself when you start a run, open a landing or change a task here. [What it shows](docs/guide/ui-fun-mode.md#what-it-shows).

### Trust what hb says is still open

- A defect that a code review found and that was accepted for repair stays open when a task passes to another worker, until an independent review confirms the repair or the finding is rejected. Before, giving the task back could make it disappear; what was lost that way does not come back. It can still disappear although the fault is there, above all when you change the scope of the task, reject its result or rebase its branch. Before that, read `hb task findings <id> --subject code` and write down what still matters. [What is kept and what ends it](docs/guide/findings.md#a-defect-accepted-before-a-change-of-hands).
- `hb run --wait` shows how a run ended also when saving its result takes long, as it can on Windows. Before, it could give up after the first minute although the run had passed.
- `hb task direct --preflight`, which says who may record work done without hb's workflows, judges open findings and dependencies by the same rules as the record itself.
- `hb clean` works again in a project with a long history. Before, it stopped once the records of the backlog were larger than 256 MB, and the folders of finished runs stayed on the disk.
- An idea that hb files about a slow step says in its title what grew and by how much.

### Keep your own Codex conversations apart

New Codex sessions that hb's workflow steps open stay out of the chat list of the Codex app. They are still saved, so a run can resume them and you can read their logs. If Codex refuses to hide one, or hb cannot prepare this on your computer, the run goes on and hb says that the session will show in the list. Sessions from before the update stay in the list. [What is hidden and how to go on](docs/guide/codex-chat-list.md).

## [0.12.855] - 2026-12-29

### See what an upgrade would do to your tasks before you start it

- Run `hb upgrade --preview` to compare how the active and the new release read your backlog. It lists each unfinished task that the new release would treat differently: its stage would change, a review finding would start or stop blocking it, or a hold that keeps it from starting would appear or disappear. It also warns when a task would move to the next stage while somebody still works on it. Nothing is built, installed or changed, and `--json` gives the same answer for scripts. When the evidence is incomplete, for example in a clone with cut-off history, the preview says so instead of reporting agreement. It does not fetch, so update your clone first: with an outdated copy of the backlog it can report agreement too. The [updating guide](docs/guide/updating.md#preview-task-changes-before-upgrading) explains each answer.
- An upgrade that would move tasks to another stage still activates nothing. The refusal now [lists every such task](docs/guide/updating.md#when-the-new-release-reads-a-task-at-another-stage) with its claimant, its pause and the findings that would no longer block, not only the first task. With `--json` you get that list as data.

### Find out who may record a delivery before the work starts

Sometimes work is finished without hb's workflows, for example an urgent repair, and is recorded in the backlog afterwards. Before you start such work, run `hb task direct --preflight <task>... --as <host>:<name>`. For each task it says whether that person or agent may record it and what is still open. If only the role is missing, it names the product owner and the owner to ask. A task that nobody can record, such as a closed one or one with subtasks, gets that reason. `--json` gives both names for every task that has them. It writes nothing and [gives no permission](docs/guide/landing.md#delivered-outside-the-workflows).

### Know what to do with an empty landing lane or a blocked start

- A landing lane is the place where hb joins finished tasks and checks them together before they reach your branch. When `hb lane prep` starts a new one and leaves out every task, for example because none is ready to land, the last line now says that the lane is empty and still open, and names the commands to [inspect or remove it](docs/guide/parallel.md#integrating-several-tasks-in-one-batch). After a merge conflict, the line about the conflicting task names the next steps, as before.
- Only one hb process at a time may start a task's run, and it holds a lock while it does. On Windows, if that process ended without removing its lock just as another hb checked it, the other start was refused although the process was gone. hb now checks the process a second time and takes the lock over only when the process is confirmed gone.

## [0.12.854] - 2026-12-28

### Pass the right review to the coordinator

After a successful write, `hb task record` prints the path of the receipt it saved in the backlog. With `--json`, read the new `receipt` field alongside `ledger`. Each reviewer gets their own path even when two reviews arrive together. Give the coordinator that path and the finding ID to [act on the finding](docs/guide/findings.md#weighing-findings).

### Keep nested coverage checks reliable

Hornbook’s own integration checks could fail after all the inner tests passed because Node tried to copy a temporary directory as a file. The two coverage runs now keep separate working directories. Both can finish their reports, and a failing test still stops the check.

## [0.12.853] - 2026-12-28

### Watch a backlog without setting up the project

Run `hb ui --remote <URL>` with the Git address of the repository that holds `hb/backlog`. Repeat `--remote` for more repositories and add `--project <folder>` for local projects. One remote opens its task list. Several sources open **All projects**.

The [remote view](docs/guide/ui-remote.md) checks each watched repository every minute and pauses after five minutes without a viewer. You can read task cards, acceptance criteria and implementation notes. If a refresh fails, the page identifies the affected source and keeps its last successful view. On Windows and Unix, the dashboard uses your Git access to download the backlog, then reads the downloaded revision without your global Git settings. Live activity and run details stay local.

### Know where an update will take effect

- `hb brief`, `hb start` and `hb doctor` distinguish the checkout from [the branch a new task will use](docs/guide/release-target.md). A task's preflight shows its own source when available. Setup and upgrade guidance explains what remains when you saved the update on another branch. The dashboard can check for updates with Git for Windows.
- Setting the integration branch reports whether its rules list the default coordinator or product owner for landing. To [move existing tasks](docs/guide/task-retarget.md), preview a selection with `hb task retarget` and confirm the eligible moves together. Active work stays on its branch.
- `hb task new` shows the saved baseline and integration branch for each task, including a batch. It warns when a follow-up inherits a target that differs from the project default. The [creation guide](docs/guide/tasks.md#where-a-new-task-will-land) shows how to refer to earlier work while using today's defaults.
- An appointed agent can [preview a handover](docs/guide/handover-summary.md) of open tasks, including paused ones. Grooming and approval use the current role holders even when older cards still show an earlier assignment.

### Get clearer advice during delivery

- Preflight reports who holds the task roles alongside the provider for each step. For Codex, local sign-in and storage access have separate results. If a session refresh is rejected during delivery, the claimant gets sign-in guidance.
- Reviewers get a warning when their own implementation makes a review ineligible. `hb task save` and `hb task groom` show the folder a wildcard reserves. The next task suggested after completion takes the named implementer into account.
- Cleanup protects a stopped build's working files while recovery is pending. A coordinator's answer alone does not release them. A Linux landing check that finds only exited children waiting for PID 1 explains how to check the container setup.
- Before claiming a task, use `hb task path-ownership <id> <paths...> --prospective` to check for overlapping claims without reserving files. Manual grill and code review findings need a nonblank `text` field. Older findings with a missing explanation point to the source record.
- A task recheck that includes code-only `coverage` now explains how to retry and [link the corrected requirement to the original finding](docs/guide/findings.md#link-a-corrected-requirement-to-its-grill).
- If a landing check starts before approval and fails, the pump holds the tasks and explains how to release them.
- Projects can use `hostCheckOmitEnv` to leave named shell variables out of [selected landing checks](docs/guide/checks.md#offline-landing-checks), including retries and comparisons with older commits. The policy records names only.
- A moved workspace gets more specific guidance on Archon registration and cross-volume staging. Slow-step reports show available cache, attempt and model details. Filing a proposal again can find its existing task even after a rename.

### Before you update

Use the [update guide](docs/guide/updating.md). Check the integration branch recorded in your backlog and who can land there. On a private workflow remote, keep setup and task branches on the private route.

## [0.12.841] - 2026-12-27

What you will notice compared with 0.12.835:

- **If a run was cut off in a project that still uses release 0.12.825 or older, hb now tells you which files you would lose.** Such a project keeps its old release until you run `hb upgrade` there, and that release did not name every file, for example none that Git ignores. Now it is enough to update hb itself: the new hb looks into the run's folder too.
  - `hb run --wait` and `hb run --check` name the folder and the files after the old release has answered.
  - `hb deliver` and a new `hb run` name them before they hand the work to the old release.

  The message begins with `files at risk:`. Copy out what you still need before you give the run up: hb does not do this for you. [A run of an older release](docs/guide/cut-off-files.md#a-run-of-an-older-release).
- **hb reminds you of proposals in a delivery report that nobody has decided on.** `hb brief` and `hb start` name each report of the last seven days in which a proposal still waits, and `hb pump` asks once for each report. `hb retro <run-id>` lists the proposals and shows what was decided.
  - As before, `--file <n>` turns a proposal for a task or a bug into a task.
  - New is `--decide <n>`. With it you record that a task already covers the proposal (`--covered-by <id>`) or that you do not want it (`--not-wanted`), each with a `--reason`. A proposal for the optimisation log you enter there yourself, and then name that entry with `--covered-by`.
  - Proposals that you filed with an older hb show as waiting at first. For each one, name the task that you already have: `hb retro <run-id> --decide <n> --covered-by <id> --reason "filed earlier" --as <you>`. Do not use `--file` again: if the task has a new title since then, hb would create a second one.
  - The decisions stay on the computer that holds the report.

  [Which reports still wait](docs/guide/retro.md#which-reports-still-wait).
- **`hb metrics` and the delivery report count interrupted runs better:**
  - A run that failed because the provider or the Git host could not be reached now has a cause of its own, `unreachable`. hb recognises the messages of Claude and of Git; the cause of other failures of this kind may still be `unclassified`.
  - Runs that paused are counted, at the time they began to wait. Until now their number was always zero or unknown.
  - These figures no longer turn to unknown for good after `hb pump` had to stop starting work for a while and then went on.
  - The delivery report says how many runs its cost and its number of repeated runs (a second or later run for the same task) are based on, and marks each count that covers only a part of the period.

  [What the figures mean](docs/guide/measuring.md).
- **When hb cannot measure whether an optimisation helped, it now says `not measured`, and why.** This is about the optimisation log, the list of things you tried to make deliveries faster or cheaper. Until now such an entry looked freshly checked. Those old reviews no longer count, so entries may be due for a review again after the update. Nothing in the log is deleted. [Reviewing the optimisation log](docs/guide/optimise-review.md).
- **Agents are told to prove a change with less waiting.** Where a count shows the result, they count and do not measure time. In work that has automated tests, they also try faults that do not depend on each other side by side, and give each such trial a time limit, so that a test that hangs ends soon. While a task is refined, they run a test only to settle a fact the text depends on, and leave the measuring to the build. The build's own checks, the review and the check before landing stay as they are. [Proving a change in less time](docs/guide/change-proofs.md).
- In Claude Code, hb's read guard refuses a slow `find` over the whole disk or your whole home folder. Not every session loads it. For example, it is missing in a folder that you have not told Claude Code to trust, because no plugins load there. The guide now shows a setting that you can add to your project, so that such a search is refused there too. The setting needs the read guard to be installed. [The same refusal without the plugin](docs/guide/checks.md#the-same-refusal-without-the-plugin).

### Before you update

- If you come from 0.12.831, first read "Before you update" of 0.12.835 below. If you come from an older version, read that section of every version below that is newer than yours, the oldest first: their warnings and settings still apply to you. Wherever they name a version to check out, take 0.12.841.
- Stop `hb pump` on every computer where it runs, before you update hb there. Do it when `hb lane status` shows no running check. Start the pump again after `hb upgrade`, on your other computers after `hb sync`.
- Then look at `hb lane status` once more on each of these computers, because each shows only its own landing. If a landing (putting finished work on the main branch) is still open, finish or remove it, because the stopped pump no longer does:
  - If it waits for your yes, or its check stopped without a result, remove it with `hb lane drop`. Nothing is lost: the tasks stay reviewed and can land after the update.
  - Otherwise run the command that `hb lane status` names, until no landing is open.
- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.841`.
- Before you run `hb upgrade`, deal with each build that waits at a usage limit, has failed or was cut off, because it cannot go on afterwards. Continue it or give it up, with the commands in the notes of 0.12.818. Before you give one up, copy out the files that hb names. Other builds may go on; they keep the old behaviour until they end.
- Then run `hb upgrade --bump patch` once in the main folder of each project, on one computer, and commit and push what it changes (to your private remote, if you have one). On your other computers, pull and run `hb sync`. If `hb ui` is open, start it again.
- To go back:
  1. On every computer where `hb pump` runs, stop it, look at `hb lane status` there, and finish or remove an open landing as above. This matters most if you came from a version older than 0.12.835: that release would land it without asking for your yes.
  2. Run `hb rollback` once, on the computer where you ran `hb upgrade`, then the Git commands it prints, then commit and push. On your other computers, pull and run `hb sync` again. Then you can start the pump again.
  3. hb itself can stay at 0.12.841 or go back to 0.12.835 as well: no setting has to change first. An older hb ignores the decisions you recorded for proposals; they are there again when you return.

## [0.12.835] - 2026-12-27

What you will notice compared with 0.12.831, once you have run `hb upgrade` in your project:

- **Finished work lands sooner after your yes.** This is for projects where `hb pump --land` waits for the coordinator's yes (`"pump": { "landAfterYes": true }`). While nothing else can land, the pump now prepares reviewed tasks and runs their checks before you have read them. If the checks have passed when you give your last yes, the tasks land at once, without a second check.
  - The pump still lands no task without a yes to exactly its reviewed commit. As before, a landing that you prepare by hand does not ask for one.
  - The checks run again by themselves when the main branch moved, when another hb release became active, or when the group of tasks changed, for example because you said yes to only some of them. So your computer may run more checks than before. There is no separate setting for this.
  - A task that you have read waits only a short time for one that you have not: at most as long as the last landing check took.
  - Some tasks are still checked only after your yes, for example one that conflicts with another task.
  - While the checks run and after they have passed, the pump's log, `hb brief` and `hb lane status` say that only your yes is missing, and give the command.
  - While such a landing is open, `hb release`, `hb lane prep` and `hb deliver --batch` are refused. To make room, wait until a running check has ended, then run `hb lane drop`.

  More: [Checked before your yes](docs/guide/landing-together.md#checked-before-your-yes).
- **`hb pump` no longer approves a task when parts of its text were not read by an independent reviewer.** This happens when the product owner changed the text after its last review. The pump now leaves that task to you and goes on with the others. It names the unread parts and gives the commands for both choices: approve the text as it is, or have it read first. [Keeping the places full](docs/guide/parallel.md#keeping-the-places-full).
- **On Windows, you can more often continue a build whose check setup failed after the review.** Check setup is the command `checkSetup` that prepares the checks. Until now, an unrelated program that ran for a moment while it failed could block the retry. hb now looks again, for about 10 seconds, until such a program is gone. If it still refuses, it names the programs that stood in the way, or says that it could not find out. Closing them afterwards does not lift the refusal: then a person decides how to go on. [Interrupted post-fix checks](docs/guide/findings.md#interrupted-post-fix-checks).

### Before you update

- If you come from 0.12.825, first read "Before you update" of 0.12.831 below. If you come from an older version, read that section of every version below that is newer than yours, the oldest first: their warnings and settings still apply to you. Wherever they name a version to check out, take 0.12.835.
- If you use `landAfterYes`, wait until `hb lane status` shows no open landing, then stop `hb pump` before you update hb. Start it again after `hb upgrade`. Otherwise the pump may say that `hb lane prep` was refused because of the unknown option `--before-yes`. Nothing is lost then, and it ends with `hb upgrade`.
- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.835`.
- Before you run `hb upgrade`, let a landing (putting finished work on the main branch) finish. Other builds may go on; they keep the old behaviour until they end. As before, only a build that waits at a usage limit, has failed or was cut off cannot go on after `hb upgrade`: until then you can still continue it or give it up, with the commands in the notes of 0.12.818.
- Then run `hb upgrade --bump patch` once in the main folder of each project, on one computer, and commit and push what it changes (to your private remote, if you have one). On your other computers, pull and run `hb sync`. If `hb ui` is open, start it again.
- To go back:
  1. On every computer where `hb pump --land` runs, stop the pump and run `hb lane status`. If it shows an open landing that the pump prepared, wait until a running check has ended and remove the landing with `hb lane drop`. The older release does not know that it waits for your yes: `hb lane land` would land it without asking.
  2. Run `hb rollback` on the computer where you ran `hb upgrade`, then the Git commands it prints, then commit and push. On your other computers, pull and run `hb sync` again. Then you can start the pump again.
  3. hb itself can stay at 0.12.835 or go back to 0.12.831 as well: no setting has to change first. If it stays and you use `landAfterYes`, the pump may name the unknown option `--before-yes`. You can ignore that: tasks still land after your yes.

## [0.12.831] - 2026-12-26

What you will notice compared with 0.12.825:

- **Before hb gives up a run that was cut off**, for example by a restart, **it tells you which files you would lose.** It now looks into the run's folder for every workflow, and also finds files that Git ignores, such as a finished video, and files inside Git submodules. A long list is shortened: hb names the first 20 uncommitted files and the ten largest ignored files or folders, and counts the rest. While there is such a file, hb does not give the run up by itself: copy out what you need, then use the command it prints. It does not look for commits made only inside a submodule. [The files of a cut-off run](docs/guide/cut-off-files.md).
- Installed packages (`node_modules`, Python environments) hold no run back. Other files that Git ignores do, also build output such as `dist` or `__pycache__`. If your project makes such files, name them in `hornbook.json` with `"run": { "rebuildable": ["dist"] }`. Otherwise a cut-off run that holds them waits for you, and `hb pump` does not start its work again by itself.
- **`hb ui` now opens on Live, and the Overview page is gone.** Everything it told stands in Live, Workflows, Metrics or Setup. Your bookmarks still work: each old address leads to the page that tells it now. [Where you find each part](docs/guide/ui-overview.md).
- `hb doctor` and the maintenance report say when Git has stopped packing its small files, which makes tests and landings slower, and give the commands that repair it. hb itself removes and packs nothing. [When Git stops packing](docs/guide/maintain.md#when-git-stops-packing).
- **Agents extend an existing test before they write a new one.** Tests that prove the same may be joined. The commit message must then show, for each check that goes, which remaining test still finds the fault, and the reviewer checks this. The script that lists removed tests and the final gate have not changed.

### Before you update

- If you come from 0.12.818, first read "Before you update" of 0.12.825 below. If you come from an older version, read that section of every version below that is newer than yours, the oldest first: their warnings and settings still apply to you. Wherever they name a version to check out, take 0.12.831.
- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.831`.
- Before you run `hb upgrade`, let a landing (putting finished work on the main branch) finish. Other builds may go on. As before, only a build that waits at a usage limit, has failed or was cut off cannot go on after `hb upgrade`: until then you can still continue it or give it up, with the commands in the notes of 0.12.818.
- Then run `hb upgrade --bump patch` once in the main folder of each project, on one computer, and commit and push what it changes (to your private remote, if you have one). On your other computers, pull and run `hb sync`. If `hb ui` is open, start it again.
- If Git ignores your build output, name it in `run.rebuildable` afterwards, once every computer has the new hb: 0.12.825 refuses the setting. A script that reads the page `/overview` of `hb ui` is now sent on to Live.
- To go back, run `hb rollback` on the computer where you ran `hb upgrade`, then the Git commands it prints, then commit and push; on your other computers, pull and run `hb sync` again. hb itself can stay at 0.12.831; then the new first page of `hb ui`, the look for files of a cut-off run and the warnings of `hb doctor` stay as well. If you want hb 0.12.825 back too, first take the setting `rebuildable` out of `hornbook.json`.

## [0.12.825] - 2026-12-26

What you will notice compared with 0.12.818:

- **A server that does not answer no longer keeps an hb command or a step of a run waiting without end when it reads your branches.** After about a minute of silence, a command or step that needs the newest state ends with one clear sentence. Start a run that stopped this way again once the server answers. Sending (a push) has no such limit, a few setups are exempt, and so is a conflict run on a task branch from before the update. [What the limit covers and how to change it](docs/guide/silent-remote.md).
- `hb ui` opens at once on the backlog it fetched last, if it has fetched one before, says how old it is while the server is silent, and shows the newest one by itself once the server answers. If your server asks for a password or a key passphrase, the panel can no longer ask you for it: its terminal names a command to run in a second terminal, and after that the page shows the newest backlog.
- **You see what a delivered task really waits for.** When a check after the landing is still open, the panel and `hb report` name it. When that check has to wait for a time, they say until when, and until then the task is not counted as waiting for you. Once that time has passed, the task asks for your acceptance and names the first check that is still open.
- Such a check is now also recognised when `after-landing:` stands right after `Check:` in a criterion, not only at the start of the line. hb looks for a waiting time, such as "after 24 hours", only in the text after `after-landing:`. So write the waiting time there, and put what merely describes the product before the marker, as in `The link ends after 24 hours. Check: after-landing: open the page`. `hb report` cuts a long check to one short line; `hb report --json` has all of it.
- The list of what `hb pump` asks for says what is to be done now, and while the pump runs, a request about a run that stopped now also goes away when that run goes on or is ended. A pump started again does not ask about a failed repair of a merge conflict when a decision about that task has been recorded since.
- A project that keeps no quotations (`keepQuotes` is `false`) is asked for a summary in more places, also where no owner is named yet. An acceptance recorded before you changed that setting is recognised when you send the same full command again, as hb printed it (with `--expect-version` and `--expect-verify`).

### Before you update

- If you come from 0.12.773, follow the notes of 0.12.818 below instead, with `git checkout 0.12.825`. If you come from an older version, first read "Before you update" of every version below that is newer than yours, the oldest first: their warnings and settings still apply to you. Wherever they name a version to check out, take 0.12.825.
- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.825`.
- Before you run `hb upgrade`, let a landing (putting finished work on the main branch) finish. Other builds may go on. As before, only a build that waits at a usage limit, has failed or was cut off cannot go on after `hb upgrade`: until then you can still continue it or give it up, with the commands in the notes of 0.12.818.
- Then run `hb upgrade --bump patch` once in the main folder of each project, on one computer, and commit and push what it changes (to your private remote, if you have one). On your other computers, pull and run `hb sync`. If `hb ui` is open, start it again.
- To go back, run `hb rollback` on the computer where you ran `hb upgrade`, then the Git commands it prints, then commit and push; on your other computers, pull and run `hb sync` again. hb itself can stay at 0.12.825 or go back to 0.12.818 as well: no setting has to change first.

## [0.12.818] - 2026-12-26

What you will notice compared with 0.12.773:

- **Projects that keep their tasks on a private remote can refine and build again.** With 0.12.773 such a run stops at its first step with `must be distinct from origin`. If you use a private remote, update now.
- Fun mode is now called **Live** and stands in the menu of `hb ui`, right under Overview. With several projects it also shows them side by side.
- If you switch it on, Live can show the same facts as a moving 3D world. Six come with hb, and you can add your own.
- In Workflows, a click on a run opens its steps right under it. A new list says why the runs of the last 24 hours failed and which are still open.
- `hb pump --economy` builds small tasks with less thinking and says at its start which savings are in force.
- When your Claude plan reaches its limit, hb reads from its message until when, and starts nothing on that account before then.
- `hb brief` and `hb start` tell you when approved work has waited two hours or longer and nothing builds it.
- `hb pump --land` lets tasks that finish close together share one full check, and can wait for your coordinator's yes before it lands anything.
- `hb outdated` tells you whether a newer Hornbook has been published.
- No clean-up deletes the only copy of a video, sound or picture of a kind your project keeps in Git LFS. The folders of finished runs now go by themselves; with a private remote, only those of landings.
- Your project can say in a few lines what it protects and what it never does, and reviewers weigh their findings by that.
- The board that `hb ui` opens uses Backlog.md 2 and shows every task. If you open that board by hand, read the note below first.

### Before you update

- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.818`. A computer that still has 0.12.773 cannot work in a project that is already updated: hb stops there, writes nothing and names the update.
- Let a landing (putting finished work on the main branch) finish first. Other builds may go on: they finish on the version they started with, and a build that waits for your answer can be answered afterwards. Only a build that waits at a usage limit, has failed or was cut off by a restart of the computer cannot go on after the update. Before `hb upgrade`, continue it with `hb run --resume <run-id> --as <claimant>` (whoever claimed the task). Or give it up and build the task again afterwards: end a paused one with `hb run --cancel <run-id> --as <you>`, a cut-off one with `hb run --wait <run-id> --as <you>` and the command it prints; both save its work. A failed one needs no command.
- **Before `hb upgrade`, look into the folders of finished runs: what goes from there cannot be brought back.** After the update, whenever hb records the result of a run, it also removes the folders that other finished runs left behind; with a private remote, only those of landings. Files that Git ignores there go with them: build output, installed packages, a local database, and also pictures, sound and video, unless they are of a kind your project keeps in Git LFS. `hb clean` lists these folders without removing any; copy out what you still need. A folder stays if it has uncommitted changes, commits of its own, or the only copy of a picture, sound or video of such a kind. [What goes and what stays](docs/guide/runs.md#finished-folders).
- Then update each project once, on one computer: run `hb upgrade --bump patch` in its main folder, look at the files hb puts into the next commit, then commit and push (to your private remote, if you have one) before new work. Archon, which runs the workflows, stays at 0.20.2. On your other computers, pull and run `hb sync`.
- If `hb ui` is open, start it again; after the update its pages offer **Restart dashboard** or name the command.
- Check your scripts. `hb start --as <host>:<name>` now ends with exit code 1 when an agent runs it cut off from its chat, for example in a detached background script, because hb then cannot record that the agent has read the rules. The last line of `hb watch --all` can now also begin with `RESULT: waiting`, when approved tasks wait and nothing builds them; the next command follows.
- **If you open the Backlog.md board by hand, open only a copy of your tasks.** Version 2 changes the backlog it opens without asking, even when you only list tasks. [How to make the copy and start the board](docs/guide/tasks.md#viewing-the-backlog-on-a-scratch-board). Never edit tasks on the board; use `hb task save`.
- To go back, run `hb rollback` on the computer where you updated, then the Git commands it prints under "Setup files to save", then commit and push; on your other computers, pull and run `hb sync` again. hb itself can stay at the new version. If you want the older hb back too, first take out what it refuses: the setting `lessThinking` in `hornbook.json`, and the 3D worlds with `hb component remove fun-worlds` and `hb component remove <id>` for each world you added.

### Added

**Setting up**

- Write two short lists, "What we protect" and "What we never do", into your `AGENTS.md` or `CLAUDE.md`. Your product owner agent asks you for them once. What you name there as no worry blocks no work, but lost data, a leaked secret and a broken build always do. [Two examples to copy](docs/guide/getting-started.md#what-your-project-protects-and-never-does).

**Writing and refining tasks**

- `hb brief` lists each paused or held task whose reason nobody has checked for a week. `hb task still-waits` records that the reason still holds. [Checking why a task still waits](docs/guide/waiting-reasons.md).

**Building and reviewing**

- Economy mode starts the build of a small task (size S) one thinking level lower, with Claude, Codex and Pi; reviews keep their level. A task keeps its level if its card names one, or if it touches a sensitive area. Set `"lessThinking"` under `agentPool` in `hornbook.json` to `"M"` to include middle-sized tasks, or to `"off"`; first update hb on every computer, because an older one refuses the setting. [What it saves](docs/guide/pump-economy.md#what-it-saves).
- When `hb pump --economy` starts, it also names up to three groups of small open tasks that change the same file and could be one task. You decide; it joins nothing by itself.
- What `hb pump` asks of the coordinator about a task now also stands in `hb brief`, `hb report` and the panel until it is settled, not only in the pump's log. [Where an open request stays in view](docs/guide/pump-handled.md#where-an-open-request-stays-in-view).

**Landing**

- `hb pump --land` waits a short while for a task that is almost ready, so tasks that finish close together share one full check. It waits at most as long as your last landing check took, and lands at once when waiting gains nothing. [Landing tasks together](docs/guide/landing-together.md).
- If you want every change looked at before it lands, set `"pump": { "landAfterYes": true }` in `hornbook.json` once hb and the project are updated. The pump then lands a task only after its coordinator said so with `hb task land-yes`. With a private remote you land by hand, and the setting changes nothing there. [The coordinator's yes](docs/guide/landing-together.md#the-coordinators-yes).
- `hb brief` says when landing starts to cost each task more, and why. Metrics shows week by week how many tasks share a landing and how long the checks run for each landed task.

**The panel `hb ui`**

- **3D worlds.** Live can show your work as a moving picture: a winter planet, a city at night, a marble run, a glowing reef, a galaxy of light or a pop-up book. [How to watch one](docs/guide/ui-fun-mode.md#watch-it-as-a-3d-world).
  - They are off until you run `hb component enable fun-worlds` and then `hb upgrade`. One project that does so is enough for all projects in the panel. Then choose a world under **3D worlds**, beside the headline of Live. `hb component disable fun-worlds` and `hb upgrade` take them away again.
  - A world shows the facts of Live and nothing else, for one project or, in the worlds that come with hb, for all of them in one picture. It cannot change work or reach your files or the internet. You need a browser that can draw 3D; if it cannot, Live comes back as the plain page.
  - Under **Everything here**, **What the signs mean** names the graphics card that draws the world, if the browser tells it, and says how to choose a stronger one on Windows when the picture gets coarse.
  - Sound is off until you press the sound button. You then hear a quiet background, and a short sound when a person is needed, a test failed, a new version is out, a landing begins or has landed, or a task is finished. [What you hear](docs/guide/ui-fun-mode.md#hear-a-world).
  - A project can add a world of its own or one that somebody shared. Under **Add a world**, **Copy** gives you a text for your agent. By hand, `hb world new <folder>` makes a small world to change, `hb world look <folder>` shows it and `hb world check <folder>` says what to correct; do not run the check on a world you do not trust. [Write your own world](docs/guide/ui-fun-worlds.md).
- **Projects**, on Live with all projects, shows for each one what waits for you, what runs, what was finished in the last 24 hours, and where work piles up. [Compare your projects](docs/guide/ui-fun-mode.md#compare-your-projects).
- **Failed or cancelled**, under Last 24 hours in Workflows, gives the reason for each run in one sentence and says what became of its task. **Still open** leaves only those that nothing has settled. [What failed in the last 24 hours](docs/guide/ui-workflows.md#what-failed-in-the-last-24-hours).
- **All projects side by side**, at the end of Metrics, compares how many builds pass at first, what a task costs, and the trend of six weeks. [How to read it](docs/guide/ui-metrics.md#all-projects-side-by-side).
- [Setup](docs/guide/ui-setup.md) shows how much space the folders of runs take, from the last estimate you saved with `hb clean --completed-worktrees-only --save-preview`. **Copy for an agent**, beside a repair an agent can do, gives you the text to paste.

**Measuring**

- `hb metrics --view provider` and the other views also show the tokens and the working minutes a build costs for each finished task, failed and repeated builds included. `--size S`, `M`, `L` or `XL` looks at tasks of one size only. [Comparing models and levels](docs/guide/measuring.md#model-cohorts-and-cross-cohort-views).
- If you compare setups with `hb bench-replay run`, an attempt stopped by a usage limit, missing credits, a sign-in or workflow plugins that are not ready no longer counts as unsolved. hb names the cause and the command that goes on, with `--resume`. [Cards and resume](docs/guide/bench-replay.md).

### Changed

**Setting up**

- After `hb component add`, `remove`, `enable`, `disable` or `set`, hb prints what comes next: how to put the change into use, how to check it and where you see it.
- A new time limit for checks (`checkLimitSeconds`) takes effect only after `hb build --bump patch` and `hb apply`; the guide and hb's own advice now say so.
- `hb outdated` also compares your Hornbook with the newest published version and links to its notes. [What to do when it says newer](docs/guide/updating.md).

**Writing and refining tasks**

- Agents that coordinate or build get short advice on working fast and with little use of your plan. The guide says [what hb does by itself and what the coordinating agent decides](docs/guide/roles.md#the-coordinators-duties).
- When a change makes an old statement wrong, agents are told to correct it everywhere, and to call a value they could not read unknown instead of zero. They look at anything that moves in several pictures, not in one.
- With `keepQuotes` set to `false`, hb takes a summary in place of a person's exact words for every decision given in a chat: an approval, a refusal, an acceptance, an answer, a delegation or the end of a pause. It then refuses `--words` and asks for `--summary`. Update hb on every computer first: an older one does not count such a decision. [Recording decisions without storing the chat](docs/guide/handover-summary.md).

**Building and reviewing**

- `hb brief` and `hb start` name the approved task that has waited longest, once it is two hours or more, with the command that starts the building, or say which limit holds it and until when. [Work that waits too long](docs/guide/flow.md#best-next-moves).
- hb recognises the messages of a reached session, weekly, model or plan limit of Claude, and shows the time it waits for in UTC and in your own time. After a reached spend limit it waits until you raise the limit and clear the hold with the command it names. [When a plan reaches its limit](docs/guide/models.md#spend-limits).
- The log of `hb pump` says for each build at which thinking level it started, and why.
- `hb watch` counts ended runs of finished or closed tasks in one line, as `hb brief` does, instead of listing each.

**The panel `hb ui`**

- Live keeps the menu beside it; only a 3D world fills the window. Old addresses of Fun mode still lead there. It now also says how many tasks are ready when nothing runs, by how much an agent is over its usual time, and what to do with work that waits for you. A finished task shows when its first build began, how long it took, and a sign if it left pictures, sound or video. [What Live shows](docs/guide/ui-fun-mode.md#what-it-shows).
- On Live only work moves: the background answers your scrolling and nothing else, and a figure that changes in the top bar no longer pushes the words beside it.
- In Workflows, a second click closes the steps again. Runs in progress show a strip of their steps in the list, the details stay in sight on a wide window, and the title of a task has the most room.
- If a check stood still, the page of its run or landing opens the picture of what it was waiting for. **More below** shows that a long message goes on.
- The guide has a table of [where else you find each part of the Overview](docs/guide/ui-overview.md#where-else-you-find-each-part).
- The Backlog.md link in the menu opens version 2.0.6 of the board (before: 1.55.3) on a fresh copy, so your tasks stay as they are.

**Measuring**

- `hb brief` says in one line when the regular report on your deliveries is overdue, and [how to write it](docs/guide/retro.md#running-it).

**Computers and systems**

- `hb doctor` shows the space of all run records also from a linked working folder, and names [folders that lie beside them](docs/guide/run-records.md#folders-beside-the-runs).

### Fixed

**Setting up**

- When hb cannot read `hornbook.json`, it names the file and, where it can, the line. If Windows PowerShell put an invisible mark at its start, hb says so and how to save the file without it; [one command](docs/guide/customising.md#making-it-yours) removes the mark.
- A short outage of GitHub while hb registers the AI providers no longer stops `hb upgrade` at once: hb tries up to three times. If a download breaks off, run the same command again.
- On Linux, WSL included, hb now also refuses a command under a person's name that an agent left running in the background. It cannot recognise such a command on Windows or a Mac, or in a container. [What hb recognises](docs/guide/updating.md).

**Writing and refining tasks**

- `hb task save` stores the head of a task so that other programs can read it too, also when a title holds a colon or a quotation mark.

**Building and reviewing**

- When hb ends a check that runs too long or falls silent, [the programs it started](docs/guide/checks.md#check-tiers) end too, such as a test server or a browser.
- A finished second review that read the whole change still counts when another task lands meanwhile.
- With a private remote, the steps of a run no longer take hb's own short redirect of `origin` for a wrong setup. Two remotes that really are the same place are still refused. [Runs on a private workflow remote](docs/guide/runs.md).

**Landing**

- hb keeps a finished run's folder if it holds the only copy of a picture, sound or video of a kind your project keeps in Git LFS, and names the file. Keep the file with `hb store put <file>` and note the printed code in the task, or let `hb clean --archive --yes` save it and remove the folder. [Files Git ignores](docs/guide/runs.md#ignored-media).
- When a landing's check fails, its page and `hb lane status` show the failed case and what it said, or the last lines of the check where hb cannot read the case. [What a failed check says](docs/guide/landing.md#what-a-failed-check-says).

**The panel `hb ui`**

- A run that somebody gave up while it was paused or waited at a usage limit reads as cancelled, not as failed.
- **Play the last day** goes on when the clock of your computer is corrected, and shows a build that another one took over only until it was cut off.

**Measuring**

- The report on your deliveries counts a cancelled run by who asked for it, and calls numbers it could not read unknown instead of zero.
- `hb ablate report`, which compares your setup with and without single rules, gives no advice when no attempt passed.

**Computers and systems**

- On a Mac, the builds hb starts give way to hb's own checks also when the system loses the first request for it.

## [0.12.773] - 2026-12-25

What you will notice compared with 0.12.722:

- A build stopped by a usage limit or a restart of the computer can go on instead of starting over, with `hb run --resume`.
- Good work lands with less waiting: hb can try a failed test alone before it stops a build, and can skip checks that have just passed.
- A task can start as soon as the one it builds on is reviewed.
- Tasks can be `small` or `large`. If a strong model builds for you, hb now takes `large` unless you say otherwise.
- Mistakes in a task's text can show before you pay for the build, because hb can try a small change first.
- One command accepts several finished tasks.
- The pages of `hb ui` say in one line why a run stopped and what a task waits for, and the new Fun mode shows live what the agents are doing.
- `hb brief` and `hb start`, which an agent in a chat reads first, are much shorter in a project with a long history.

### Before you update

- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.773`. **Until then, do not run `hb build`, `hb apply` or `hb upgrade` on that computer in a project that is already updated**: the hb of 0.12.722 takes it back to the older version without a warning.
- Let a landing (putting finished work on the main branch) finish first. Other builds may go on: they finish on the version they started with, and a build that waits for your answer can be answered afterwards. Only a build that waits at a usage limit, has failed or was cut off by a restart of the computer cannot go on after the update. Once hb itself is updated, but before `hb upgrade`, continue it with `hb run --resume <run-id> --as <claimant>` (whoever claimed the task). Or give it up and build the task again afterwards: end a paused one with `hb run --cancel <run-id> --as <you>`, a cut-off one with `hb run --wait <run-id> --as <you>` and the command it prints; both save its work. A failed one needs no command.
- `hb lane check` and the merge of a single task now stop a check after an hour, or after 15 times your `testBudget.suiteSeconds` if that is longer. If your whole test suite takes longer than that, first set `checkLimitSeconds` in `hornbook.json` (7200 is two hours).
- Then update each project once, on one computer: run `hb upgrade --bump patch` in its main folder, look at the files hb puts into the next commit, then commit and push (to your private remote, if you have one) before new work. Archon, which runs the workflows, stays at 0.20.2. On your other computers, pull and run `hb sync`. To go back, run `hb rollback` on the computer where you updated, then the Git commands it prints under "Setup files to save", then commit and push; on your other computers, pull and run `hb sync` again.
- **The size of your tasks can change.** hb now takes `large` when a model of the strongest class builds (`frontier`, such as `opus` or `gpt-6.2-sol`), otherwise `small`, which keeps [the limits you have now](docs/guide/task-size.md). To keep small tasks, run `hb task set taskSize small --as human:<name>` right after `hb upgrade`; the older version does not know this setting.
- **If your project keeps its tasks on a private remote, a push to `origin` by name is now off**, unless you set a push address. Push your work and this update with `git push -u hb-private <branch>`, using your remote's name. To publish, the owner runs `git push "$(git remote get-url origin)" <commit>:refs/heads/<branch>` in Bash or PowerShell, then `git fetch origin`. [What hb sets, and how to undo it](docs/guide/origin-push.md).
- Check your scripts. `hb task` commands now refuse unknown options and extra words: `hb task list READY` used to list every task; write `hb task list --status READY`. `hb task record` takes only `blocker`, `should` or `nit` as the severity of a finding. In the builds table of `hb runs report`, Question, Checks, Findings, Unfinished and Limit replace the column Task, and Not recorded comes last; `--json` keeps its old fields, adds new ones, and now counts builds of other computers too.
- hb now refuses a key it does not know under `policy` in `hornbook.json`; it used to ignore it. If hb stops there, correct or remove the key it names, in your own `hornbook.json` or in that of the shared harness it names.
- If you allowed your agents to run every `hb` command without asking, that now covers any command they put behind the new `hb slot`, which runs a command of your choice. To be asked before `hb slot` only, add `"Bash(hb slot *)"` under `permissions.ask` in the Claude Code settings file that holds `"Bash(hb *)"` or `"Bash(hb:*)"`; in Codex add `prefix_rule(pattern=["hb", "slot"], decision="prompt")` to your rules file and restart it.
- The update hides `.hornbook/archive/`, where `hb clean --archive --yes` saves unfinished work, from Git. If you have committed such files, run `git rm -r --cached .hornbook/archive` and commit; commits already pushed still hold them.

### Added

**Setting up**

- `hb build --dry-run` lists what setup would add, change and remove, how large it is and what goes into Git, before it writes to your project.
- `hb guide <page>` or `hb guide <page>#<section>` prints a part of the guide, for example `hb guide models#subscription-reset`.
- New in the guide: [cloud sessions and containers without an AI account](docs/guide/cloud-session.md), [clones with a short history](docs/guide/shallow-clone.md), [how many agents may work at once](docs/guide/agent-pool.md#choosing-the-numbers) and [rules only for the coordinating agent](docs/guide/customising.md#making-it-yours).
- A project of texts can copy [a ready check](docs/guide/checks.md#a-link-check-for-texts) for links in Markdown pages that lead to a missing file. Run it once yourself first: until the broken links are repaired, no work can land.
- If your project keeps video, sound or pictures in Git LFS, name the files your checks read in `hornbook.json`, for example `"lfs": { "needs": ["clips/checks/*.mp4"] }`, then run `hb upgrade --bump patch`: runs [copy only these](docs/guide/checks.md#restoring-only-the-lfs-files-checks-need) instead of all, and an empty list copies none. A new project that already has such files starts with the empty list, so add the files your checks read; otherwise a check finds only a small placeholder. An older hb refuses the setting, so update every computer first.
- If you build on a shared harness (a ready-made setup from a Git address or a folder), [Setup](docs/guide/ui-setup.md) in `hb ui` shows what each layer brings and changes. If you maintain one, `hb validate --domain` names the Hornbook version it was tested with and how much room it leaves for a project's own rules.
- hb can give Claude only a limited amount of rules at the start of a chat, so rules that you or a shared harness add under `policy.append` may not all fit. `hb build` and `hb doctor` now show how much of [that room](docs/guide/customising.md#room-for-a-projects-rules) Hornbook, the harness and your project use, and name the file and line of each rule left out. With `"policy": { "overflow": "stop" }` in `hornbook.json`, hb refuses a build that would leave one out.
- Two more settings make room for rules. `"summary": "short"` under `policy` shortens the overview of tasks that Claude gets at the start; run `hb upgrade --bump patch` after setting it. If you maintain a shared harness, set `"policy": { "reserveBytes": 800 }` in its `hornbook.json`, and `hb validate --domain` fails when it leaves less than 800 bytes for a project's rules.

**Writing and refining tasks**

- Set the [size](docs/guide/task-size.md) with `hb task set taskSize large --as human:<name>`, or for one task with the line `taskSize: large` at the top of its card. The text of a large task may be twice as long as before. In the fast lane, the short route for small changes, it may change 20 source files (900 lines) and 40 test and guide files (1,800 lines), unless your own `fastLane` limits are stricter.
- To change single limits, run for example `hb task set taskLimits '{"large":{"supportFiles":60}}' --as human:<name>` (60 test and guide files). It replaces earlier ones, so name all you want to keep. `hb brief` and Setup show the numbers in force.
- The agent that refines a task may [try a small change](docs/guide/groom-trial.md) in a throwaway copy, within its usual number of steps; you cannot turn this off. A line that begins with `Trial:` in the task's notes says what came out, or why there was no trial.
- A reviewer can write the [exact replacement](docs/guide/tasks.md#put-a-reviewers-exact-words-into-a-card) for a task's text, and `hb task findings <id> --subject task` prints the command that puts it in. If nothing else changed, no second check is needed; the product owner still approves.
- `hb task edit <id> --file <changes.json>` changes only the parts of a card that the file names. Cards filed with `hb task new --batch` can depend on earlier ones in the file and share their roles.
- `hb task claim <id> --on <first task> --as <claimant>` [starts a task early](docs/guide/early-start.md), on the reviewed work of the one task it still waits for. hb never lands it before that one.
- Tasks that each add a [numbered file](docs/guide/numbered-files.md), such as a database migration or a chapter, can land in any order: hb gives a number that is too low the next free one, and an independent reviewer reads the change. Run `hb task set parallel.sequences '["migrations/"]' --as human:<name>` once, and in each task name only the folder, not the number.

**Building and reviewing**

- A build paused at a usage limit goes on with `hb run --resume <run-id> --as <claimant>` as soon as the account is free again, or ends with `hb run --cancel <run-id> --as <you>`. The same `--resume` command goes on with a build that a restart of the computer cut off; run it before `hb pump`, which would start that build anew. Do either before the next update of hb.
- The reviewer [answers each criterion](docs/guide/acceptance-checks.md) that names no test file: met, not met or cannot tell from here. `hb acceptance <id>` shows the open answers first; an open answer does not stop a build.
- `hb slot -- <command>` lets [a test run you start by hand](docs/guide/checks.md#hb-slot) wait its turn beside hb's checks; `hb slot --short -- <command>` is for a few named test files and does not wait for long checks.
- Your own test command can list the tests it plans, so that a missing one is noticed, and leave slow tests far from the change to the landing. [Both are optional](docs/guide/checks.md#check-tiers).
- With `"checkQuietSeconds": 600` in `hornbook.json`, hb ends [a check that has printed nothing](docs/guide/checks.md#checks-that-fall-silent) for ten minutes, in a build and before a landing, and saves what was running and the last output. The check counts as failed. It is off until you set it and run `hb upgrade --bump patch`. Choose a time well above the longest silence of a healthy check: some test tools print only when they end.
- A model of the strongest class can build from [a shorter text of the rules](docs/guide/models.md#lean-prompts-for-the-strongest-class): add `"leanPrompts": ["hornbook-task.implement"]` to `hornbook.json`, then run `hb upgrade --bump patch`. It is off until you do, and not meant for a project with its own `hb-testing` or `ponytail` skill. On a run's page the Steps table says under Instruction whether an AI step got the `short` or the `full` text.

**Landing**

- `hb task accept --batch <file>` accepts several finished tasks, each with its own statement; if hb refuses one, it records none. [How to write the file](docs/guide/accept-batch.md).
- While a landing is checked, `hb lane status` shows the running command, the results so far and how long the check took last time. An interrupted `hb lane land` goes on when you run it again.
- A landing that only [corrects documents](docs/guide/lane-reports.md) can run a few short checks instead of the whole test suite: name the documents and the checks in `checkTiers.reportOnly`. It works with `hb lane`, never twice in a row, and never for files with instructions for agents. It is off until you set it; an older hb refuses the setting, so update every computer first.
- `hb cut`, which prepares a release of your project, takes the notes from your `CHANGELOG.md`, or lists the delivered tasks if the version has no entry, now also with a private remote.

**The panel `hb ui`**

- [**Fun mode**](docs/guide/ui-fun-mode.md), at the foot of the menu, fills the window and shows live which step each run on this computer is at, what has just failed, what waits for a person and how far a landing is. It shows how tasks flow from idea to done and which were finished on each day. **Play the last day** replays the last 24 hours in about 75 seconds, and **Find a task** finds a task by its number or a word of its title.

**Measuring**

- `hb runs recent` says [why a build stopped](docs/guide/runs.md#why-builds-stopped), for example `blocked (findings)`, and `hb runs report` counts these reasons for each version. Run `hb brief` first to fetch builds of other computers.

**Computers and systems**

- Where the tasks are on a private remote, somebody who has only the public repository can also run `hb start --as <host>:<name>`, and hb says [how to work as a guest](docs/guide/getting-started.md#working-as-a-guest-without-the-private-remote); `hb task` and the workflows do not run there.
- Behind a company proxy, hb downloads its tools through `HTTPS_PROXY`.

### Changed

**Setting up**

- The plan of `hb upgrade` and `hb apply` names only what really changes, with old and new limits. If your shared harness was built on another Hornbook version than your hb, `hb upgrade` and `hb doctor` say which of the two to update.
- In a project with `"checks": "none"`, hb says early that finished work cannot land, and how to add a check.
- `hb doctor` says how large your Git LFS files are, and warns when Git is older than 2.38, because `hb deliver` cannot land a task with it.
- If you copied the guide's script that fetches only some Git LFS files, move its names into the new list `lfs.needs`, take the script out of `checkSetup` and run `hb upgrade --bump patch`. The old script still runs, but says nothing when a name matches no file; the list stops the checks and names it.

**Writing and refining tasks**

- `hb brief` names only the delegations that still matter and unfinished tasks delivered outside the workflows, and counts the rest; Setup shows every delegation.
- `hb start` prints a coordinator's duties in full again, but in fewer words: in Hornbook's own project the first start of a new chat is about half as long. With the default setup it also names the planned AI models.
- `/hb-handover` (in Codex `$hb-handover`) looks for unsaved files and unpushed commits in every working folder of the project.
- The coordinating agent's [note for the next chat](docs/guide/coordinator-note.md#mark-as-read-look-back-and-remove) can be marked as read with `hb note read --as <coordinator>`; `hb start` and `hb brief` then show one line instead of its text, until a new note is saved. hb now keeps the last 20 notes on this computer: `hb note list` shows them, and `hb note clear --all --as <coordinator>` deletes them all.
- Agents put small repairs that belong together into one task, and the coordinating agent tells you which gaps in your request it filled. An approval names the parts of a changed task that no independent reviewer has read; it still counts.

**Building and reviewing**

- When Claude's safety check flags a request, the step stops and says so; before, Claude Code could go on with an older model.
- A lower thinking level on a task card makes only the build and its fixes cheaper; the review keeps the planned level.
- A failed test that passes alone on the new code no longer stops a good build, unless the change added it; this needs checks that list the failed tests and a command for a single test. A check that was killed never counts as passed.
- In a project with automated checks, a build that touches test code must show that a new test failed before the repair, or say why that does not apply, before a review is paid for.
- A fault older than the change no longer holds it up, unless the change makes it worse.
- `hb run --wait` and `hb brief` say since when a build waits for its turn to run checks, and which run of which project it waits for.

**Landing**

- A finished task that lands alone and unchanged does not repeat the full checks its build has just passed, if the main branch has not changed. In a project that sets `afterFix` checks, the build leaves the full checks to the landing, so they still run there.
- hb now also joins different changes to one line of a JavaScript or JSON file, and imports added at the same place, and has the result rechecked. When hb merged a task that was already reviewed, the second review reads only the merge.
- A landing leaves out a task whose branch would bring in reviewed code of another open task, and says which to land first.
- `hb deliver` lands finished work also while the highest allowed number of builds is running, unless your project set `admission` to `declared`.
- With `integration.commitEmails` set, a landing also stops when a commit message holds [a private address, a home folder or the computer's name](docs/guide/landing-privacy.md).

**The panel `hb ui`**

- Combined runs is now [Runs on all systems](docs/guide/ui-run-sources.md#read-the-page): choose All projects, then Workflows. It finds a task by its number and names each report that is missing or older than three minutes. It exists only when `HB_UI_SOURCES` names your reports.
- The Overview lists finished tasks newest first, with the time each was finished, and counts runs that somebody cancelled with `hb run --cancel` apart from failures. With all projects, running work stands right below the table of projects.
- Pages no longer wait for a new list of runs while the last one is at most two minutes old, and a page you leave open needs far less of the computer: it reads the list again only when something may have changed. On a phone every page but Fun mode names its project under the top row; tap the name for the list of projects.
- Metrics keeps its last numbers when you restart `hb ui`, and says how old they are and how many of all runs they cover. A new line lists the builds that did not pass at first, by reason, each with a link to its run.
- The page of a run that stopped says why in one plain sentence and links to a newer run of its task, if there is one; that of a finished build says what the reviewer decided and which files changed. Cancelled runs have a filter of their own under Workflows.
- Every open task says in one line what comes next and, where hb knows it, who does it; the page of a finished one says when it landed and was accepted.
- A task's page starts with its description; the files and pictures its runs made stand further down, and Blocks names the open tasks that wait for it. In a run's graph a finished step shows only its name, time and result; its model and effort stand under Steps.
- Setup says in its first line whether anything needs repair; a list below names each thing, the step that repairs it, and whether a person or an agent does it.
- A search in Documents lists pages first whose title holds your words, and Decisions stand newest first. Improvements are now grouped and filtered by result instead of by how far their tasks are.

**Measuring**

- `hb runs report` counts a build cancelled before anything failed as interrupted, not as failed.

**Computers and systems**

- Many commands do less work, which you notice most in a project with thousands of finished tasks.

### Fixed

**Setting up**

- `hb upgrade` also works when a new version needs a newer Archon, and first checks your own workflows with it.
- After `hb rollback`, hb names the Git commands that save the setup; before, an ordinary commit left out a folder, and nobody else could set up the project. If that happened to you, `hb sync` now takes the folder back from the project's history.
- A new project gets its own main branch in its settings, also when that is not called `main`. When checks or a tool are missing, or a setup broke off, hb says what to do.
- Two projects set up at the same moment on one computer no longer get in each other's way while they download hb's programs. If hb was never set up on that computer before, the second setup waits for the first and says so. A setup cut off while it saves or unpacks a download, for example because the disk is full, no longer leaves half a program behind that counts as installed.

**Writing and refining tasks**

- `hb task save` joins your edit with what others changed meanwhile, and refuses only when both changed the same part. Agents that write tasks at the same time on one computer take turns.
- If a small task was approved without refinement, you can correct its files or roles and keep the approval.

**Building and reviewing**

- When the last checks of a finished build failed for a reason outside the work, such as an outage, `hb run --resume` or the next `hb deliver` goes on without building again.
- `hb run --cancel` also works in containers and in the first moments of a run, where it can take half a minute. It ends a paused build whose background process is gone, saving its work first.
- A Git setting that one run changes with `git config --global` no longer reaches runs that start later.

**Landing**

- When a check runs into its time limit, hb says so and names the setting `checkLimitSeconds`; before, it told you to split the batch or named no cause.
- After a failed check, hb shows what failed and which steps help. Once a fault in the main branch is repaired there, `hb deliver` starts the landing afresh, or hb names the commands that do.
- When a failed test in a landing has also passed on the same code, hb calls it unsteady and blames no task.
- A merge that Git breaks off never empties a document.
- `hb clean` and `hb uninstall --all` keep a run's working copy if another Git repository or a submodule inside it holds commits or a stash found nowhere else. With a private remote, hb removes the folders of finished landings by itself.

**The panel `hb ui`**

- A landing's page names the test file that failed, if your checks tell hb which one it was, and a merge hb refused reads as blocked. A run you cancelled with `hb run --cancel` while it was working reads as cancelled in every list of runs, on its own page, in the history of its task, on the Overview and in Metrics. The Overview says in one plain sentence why an attempt failed, with the full message on a click, and on a phone a run's steps need no sideways scrolling.
- Lists of runs show the title of each task. In Links a second click or touch anywhere on a task's card opens the task; until now only its number did. When tests run with `node --test` stopped a build, its page names the failing test, its file and the error. Metrics no longer says that nothing ran when it knows of runs whose records it cannot read on this computer; it says so and links to Workflows. On a phone the words beside the number of today's runs in Workflows no longer break in the middle.

**Measuring**

- `hb runs recent` shows a refused landing as refused, with the reason, and a finished build stays passed after its work folder was removed.

**Computers and systems**

- On Windows, a landing no longer fails when another program has one of hb's files open for a moment, and the place of a killed check in the queue becomes free after half an hour.
- hb's checking scripts also check when they are started through a symbolic link or a Windows junction, for example because your project's `.archon` folder is one; some of them did nothing there and still reported success.
- Runs start in a container that does not name its user, and on Linux `hb uninstall --all --yes` finishes also after a workflow has run.
- hb also recognises an agent that starts its commands through `flock` or `setsid`: it needs no second `hb start`, and the rules for agents apply to it.

## [0.12.722] - 2026-12-23

What you will notice compared with 0.12.687, the last tagged version before this one. Changes between 0.12.471 and 0.12.687 are not listed.

### Before you update

- Update hb first, on every computer that works on the project: in your hb folder run `git fetch --tags` and then `git checkout 0.12.722`. **Do not run `hb build`, `hb apply` or `hb upgrade` in an updated project with an older hb.** It takes the project back to the older version without a warning.
- Then update each project once, on one computer: run `hb build --bump patch` and then `hb apply` in the project's main folder. The new version needs version 0.20.2 of Archon, the program that runs the workflows. hb downloads it for you, with its parts for Claude, Codex and Pi. That is up to 480 MB, which also stay on your disk, and it can take several minutes. Do not use `hb upgrade` for this one step, although hb suggests it: on a computer without the new Archon it stops with "Archon is not installed", and the project stays on its old version.
- Save the update in Git before you start new work, because hb starts no run before that: run the `git` commands that hb prints, if any, then commit and push. Then run `hb run hornbook-selftest --as <your name in hb>`: it tries out the new setup without using an AI model, and after it hb lists your earlier runs again. On your other computers pull the change and run `hb sync`. To go back, run `hb rollback`, then commit and push. Runs that started on an older Archon finish on it and stay readable.
- The folder `.hornbook/archive/`, where `hb clean --archive --yes` saves unfinished work, is not hidden from Git yet. Do not commit it: `git add -A` would include it. To be safe, add the line `.hornbook/archive/` to your project's `.gitignore`.
- If you wrote workflows of your own, some may need a change. Archon 0.20 refuses a workflow with certain older fields, such as `until:`, `approval:` or `interactive:`, or with an option that its AI tool does not support, such as a spending limit on Codex. [Its upgrade guide](https://archon.diy/upgrading/0-20/) names the replacements. `hb apply` does not check your workflows. After it, run `hb validate` with the folder that `hb build` printed: it names the ones that Archon refuses.
- For Codex, hb now sets an option in the project's `.codex/config.toml` so that agents see when to use each skill. It costs about 80 tokens per skill in every session. If Git tracks that file, or if it already has a `[features]` table or `developer_instructions` of your own, hb leaves the option out and `hb doctor` warns you. If you add a `[features]` table later, Codex does not start until you run `hb sync`. [What to do then, and how to turn the option off](docs/guide/getting-started.md#projects-with-files-of-their-own).
- If you use the optional Jev service, hb now accepts only answers from `jev-1.16.0`. Check that your launcher offers that version; otherwise hb goes on without Jev and says so.

### Added

- An agent can pick out pictures, sound and video that a run made. `hb ui` shows and plays them on the pages of the task and the run. Small icons in its lists mark recent tasks and runs that have such files.
- `hb ui` can list the recent runs of your Windows and WSL projects in one place, also from several computers, under names you choose. It reads small report files that you refresh and bring together yourself.
- `hb pump`, which starts and watches work, now also runs in a project that keeps its tasks and branches in a separate private repository. There it stops after a set number of rounds, and landing (putting finished work on the main branch) stays a step you do by hand.
- `hb lane check --detach` keeps the checks before a landing running when the chat or terminal that started them closes. `hb lane status` shows whether they are being prepared, waiting or running.
- `hb events wake` waits up to 30 minutes, or as long as you set, until work needs attention, such as a decision or a run that ended, and then says so. It needs a running `hb monitor` and cannot write into a chat by itself.
- You see the models before work starts. In a project that has chosen its models, `hb start` names the ones planned to build, review and prepare tasks, and agents are told to name these and their own in their first message. With Codex, `hb init` names the ones that build and review, and recommends a newer one if your Codex offers it.
- The Setup page of `hb ui` shows each ready-made harness from a Git address that a project builds on, with its version, and which skills each part brings.
- `/hb-handover` (in Codex `$hb-handover`) saves a short note and writes the prompt that passes the coordination to a new chat. hb also warns when a handover leaves nobody who may land work.
- With the backlog setting `keepQuotes` off, hb records a handover to another agent as a short summary instead of the owner's words. Update hb on every computer that works on the project before you [turn it off](docs/guide/handover-summary.md#turning-quotations-off).
- A website: <https://robertmeisner.github.io/hornbook/>.

### Changed

- The start screen (`hb start`) and upgrades take less time, also in projects with many finished tasks.
- In `hb ui`, the page of all your projects no longer waits for the slowest one, and its lists name the project of each run and each finished task. The page of a run shows each step's provider, model and effort once, or twice where plan and report differ.
- Before a landing, the test files that the finished tasks added or changed run side by side, up to four at once, if the project names a command for a single test.
- hb removes the temporary copy of the project that a background run worked in as soon as the run has succeeded and nothing in it is still needed.
- Every skill that comes with hb says when to use it, and the guide that every agent reads first is a little shorter. `hb build` now warns when your project's own startup rules do not all fit into the message that Claude Code gets.
- When the best solution is uncertain and a wrong choice is costly to undo, the coordinating agent is told to compare independent proposals first.
- Reviewers are asked to compare a finished change with the outcome its task promised, not only with the criteria. They are also asked to open what people will look at, such as a page or a picture, or to say why they could not.

### Fixed

- On Windows: setup when Git writes the path of your project in another way (such as `c:` for `C:`), long paths to the copies of itself that hb keeps, merge conflicts on branches that still hold an older hb, upgrades while a run is starting, and commands of `hb release` that kept running after their time limit.
- On Windows, `hb pump --detach` no longer stops the pump it has just started when that pump is slow to answer.
- On Macs with Apple silicon: starting and landing builds, time limits of checks, and long temporary paths. macOS stays supported but unverified.
- When the review of a finished build cannot run, `hb deliver` names the command that goes on with the same run, so the work is not built again.
- When you record a review by hand and leave out the commit it starts from, hb fills it in. If a review started from another commit, hb now says that it does not count.
- After a start that failed before its first step, `hb run` and `hb deliver` can start the task again. Before, they could go on waiting for that start.
- Tasks that are being refined no longer keep `hb deliver` from building or landing other work. `hb pump` no longer mistakes a build that has just finished for a dead one and starts it again.
- In a project that keeps its task branches on a private remote, work can also start from a Git worktree, not only from the project's main folder.
- Runs that a subscription pays for no longer use up the daily money limit when they were started in another Git worktree of the project.
- Answers and notes that somebody gives while a task is being refined stay on the task when the refinement ends.
- After a handover, `hb task show` and the start screen name who decides now.
- When hb refuses to save an edited task because the task has changed in the meantime, the commands it prints work as they are copied, also with spaces in the file name. It now says to make the change again in the new file, not to copy the old file over it.
- When `hb init` warns that the project's Git address could be public, it also says how to keep your tasks private: in a second, private repository.
- If a project can use several Claude accounts, `hb doctor` names each one in which Claude Code does not trust the project yet, and says what to do.
- `hb clean --archive --yes` saves changed media files that the project keeps in Git LFS as whole files, not only as short references. A working copy now stays if it holds another Git repository in a new folder of its own. Move any other repository out first: if Git ignores its folder, or the folder also holds files of the project, it is still deleted with the working copy.
- On a computer where Git LFS is set to skip large files, runs and checks now get the real files instead of short references, and may download them for that. [How to keep the references](docs/guide/checks.md#git-lfs-content-in-run-worktrees).
- When Git refuses to merge finished work before a landing, hb now shows the reason that Git gave.
- If the version of the `node` on your PATH changes after the checks before a landing, hb asks for the checks again.
- On a busy Linux computer a finished check gives its place in the queue back sooner, so the next checks wait less.
- When a test fails like an earlier chance failure, hb now runs it alone first, so a new fault no longer passes as chance.
- When you move a project folder and leave a link at the old place, hb still lists the runs that an older Archon made before the move. When hb cannot read all runs, it says so.
- When Git cannot fetch the project's tasks, hb says why, or how Git ended if Git gave no reason.
- `hb report` counts each run once and under the provider it really used. It asks DeepSeek for your balance only in a project that uses DeepSeek.

### Security

- When hb saves the work of a stopped build, the commit message no longer names the folder on your computer. Older commits stay as they are.

## [0.12.471] - 2026-12-13

The first version listed here. It describes what Hornbook offers at this point rather than every change before it.

### Added

- A backlog of small tasks with acceptance criteria, kept on its own branch of the project's Git repository, with every approval, review and acceptance recorded beside the task.
- Workflows that refine a task, build it with an AI coding agent, have a separate agent review it, run the project's own checks and leave the result for a person to accept.
- Builds run in parallel in separate worktrees. Finished tasks usually land together on the integration branch after one run of all the checks. A single task can also land on its own.
- A local web view of the backlog, the runs and the project's documents.
- Run reports of time, tokens and cost per run and per release.
- A check that finds home folder paths, e-mail addresses and listed private words in files before they are shared.
