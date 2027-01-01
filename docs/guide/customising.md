# Hornbook guide: customising

This page covers your own workflows and skills, guards, Archon projects and domain harnesses.

## Making it yours

If hb says that `hornbook.json` starts with a byte-order mark, the file holds an invisible mark that Windows PowerShell 5.1 puts at the start of a file it saves as UTF-8. An editor shows nothing wrong, but hb stops until the mark is gone. Take it off with this command in the project folder, which changes nothing else in the file and works in PowerShell, Git Bash and other shells; in a project whose settings file still has its older name, put that name in the command. If the file was committed with the mark, commit the repaired one, because a landing reads the committed settings. To keep the mark away, save the file as UTF-8 without a byte-order mark, in PowerShell 5.1 from an editor rather than with `Set-Content -Encoding UTF8` or `Out-File -Encoding UTF8`.

```sh
node -e "const f='hornbook.json',fs=require('fs');fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))"
```

A consumer customises `hornbook.json` fields, adds its own components and project rules as described below and in [Building a domain harness](#building-a-domain-harness). Installed core and shipped workflows are managed by the harness: report a core defect upstream rather than patching it in the project. If a finding needs a source repair after VERIFY, fix it and obtain an independent recheck on a newer descendant head; follow the route in [Weighing findings](findings.md#weighing-findings).

- **What comes next after a change:** `hb component add`, `remove`, `enable`, `disable` and `set` change only `hornbook.json`. Each then prints lines that start with `next:`: the command that puts the change into use, how to check it, where you see it in `hb ui` and the page of `hb guide` for that kind of component.
- **Your own skills, plugins or workflows:** add them as components, for example `hb component add my-skills skills --local ./harness/my-skills`, then run `hb upgrade`. Agents choose skills from the `description:` line. For standalone skills and skills inside plugins, put a condition after “use” or “load” in the same sentence. For example, “Use when the user asks for a change review.” For a manual skill, say “Use only when the user explicitly invokes /my-skill.” If the condition is missing, the build names the skill and component in one warning even when both Claude Code and Codex receive it. The build continues and leaves your content unchanged. For workflow authoring, the `hb-archon` skill is for people who create or change harness workflows and comes from the optional `authoring` component: `hb component enable authoring` only edits `hornbook.json`, so run `hb upgrade` to build and install it, then follow it and its examples; use the installed `hb-guide` for the release and recovery route. For a worked bash-only example of a project workflow that runs a procedure you repeat, such as a staging release, see [Operational workflows](operational-workflows.md). Propose changes to shipped workflows upstream.
- **How a step receives the policy:** every AI step of a workflow gets the policy rules that bind it in the text it starts with, once, so no step has to open a file for them. That text, the node core, holds every rule of the policy, your `policy.append` lines and a closing paragraph, except twelve rules that are only for a session with a person or a coordinator: Guide, Use hb, Backlog, Session start, Coordinator, Reporting, Workflow routing, Friction, Checks between steps, Parallel work, Optimisation log and Project rules. If your project has a policy of its own, do not give one of these twelve names to a rule your steps need: the build recognises a rule for sessions by its name at the start of the line (`- Backlog:`) and leaves it out of every step, with the indented lines under it. A rule with any other name reaches every step, and so does every `policy.append` line, whatever its name. The closing paragraph says what a step still needs of the twelve: it starts no workflow, only reads the backlog, reports friction in its output and opens the guide only when a command refuses or its prompt does not name a command it needs. It also names the file `policy.md` in the `.shared` folder of `.archon/workflows/hornbook`, which keeps the whole built policy, as the place of the rules for sessions. The implement step and every fix step of `hornbook-task` get the node core as prompt text, because Archon ignores `systemPrompt` on a loop node, and a `systemPrompt` on the resumed fix step would replace Claude's preset and break the cache of its session. Every other AI step gets it as `systemPrompt`, and so do the steps of your own workflows that have the line `systemPrompt: {{policy}}`. A policy without the `## Further rules` line reaches every step whole, with no closing paragraph. The build does not warn when a policy, such as one from an older pinned base, has no Unsafe commands or Yielded commands rule: its steps then work without that rule, so move the pin to a release that has it. The Claude session hook prints the rules above the `## Further rules` line, your appended lines and a closing line of its own, which names its Claude-only copy of the policy; when they are over the session budget, the hook leaves out whole appended lines and one line names `.claude/skills/hb-core/policy.md` and how many it left out, and `hb doctor` warns with the same count.
- **Project rules:** short rules every agent and workflow step must receive go in the policy in `hornbook.json`, for example `"policy": { "append": ["Database migrations need a rollback script."] }`. The project's own working instructions go in a committed `AGENTS.md`, with a `CLAUDE.md` that imports it (`@AGENTS.md`), which hb never writes. Appended rules count against the 10,000 characters the Claude session hook can deliver: the shipped rules and your own lines share 8,500 bytes, and the rest is kept for the backlog summary. The shipped part grows with releases, so rules that fit today may not fit after an upgrade. A longer set does not stop the build unless [`policy.overflow` is `stop`](#room-for-a-projects-rules): the hook delivers the core whole, then as many whole appended lines as fit in policy order, one line names `.claude/skills/hb-core/policy.md` with the number of appended lines left out, and `hb doctor` warns with the same count and two remedies: shorten `policy.append`, or move rules into the project's `AGENTS.md`, which `CLAUDE.md` loads. The build prints the same remedies in one warning as soon as rules do not fit, with the size needed, the limit and how many of the added rules are left out, always the last ones; the count can include lines hb adds itself, followed by the file and line of each one; the warning never shows a rule's text. Because `hb apply` and `hb upgrade` build and activate in one command, run `hb build --dry-run` first to see the warning before anything is activated. The dry run reads the saved pins, so in a project that builds on another harness (`extends` with a `git:` reference) run `hb update` before it, which takes the newer version of that harness into `hornbook.lock.json` and activates nothing. A build for Codex alone and a recovery rebuild print no such warning. A policy without the `## Further rules` line gets a warning of its own instead. A line of `policy.append` (or of the shipped policy) that holds a dollar sign or a double brace (`{{` or `}}`) also stops the build, with an error that names the policy source and the line, because Archon reads `$name` as a variable and a double brace as a template token in a prompt; reword the line without them, for example write `HOME` for `$HOME`. The shipped documentation duty is project-neutral; the Hornbook builder repository's own rule to update `docs/guide.md` and the README is in its `AGENTS.md`.
- **Rules for whoever coordinates only:** a workflow step on Claude loads everything `CLAUDE.md` imports, so rules that bind only the person or agent in a chat cost tokens in every step. Keep them in a file of their own, for example `docs/coordinator-rules.md`, and leave its import out of `CLAUDE.md`. Import it from a `CLAUDE.local.md` in the project's top folder instead, with the line `@docs/coordinator-rules.md`, and commit that file, so linked worktrees have it too. A Claude Code chat loads `CLAUDE.local.md`; a workflow step does not, because Archon starts it with the `project` and `user` settings only. Say in the file that it is committed on purpose and that private notes belong in the user-level `CLAUDE.md`. Other tools do not read it, so add a sentence near the top of `AGENTS.md` that tells whoever coordinates to read the rules file first. In a worktree inside the project folder, for example under `.claude/worktrees/`, Claude Code also finds the main checkout's `CLAUDE.local.md` and may ask whether to allow its outside import: answer No. The chat already has the rules from its own worktree, and Yes loads them twice.
- **Design references:** `"designReferences": ["docs/mockups", "/srv/design/ui"]` in `hornbook.json` names the project's read-only design reference folders, such as mockups and screen recordings. Each entry is a folder path inside or outside the repository (`~` is not expanded) with no `$`, `{{` or `}}`; a project's list replaces the profile's. `hb build` then adds one policy line starting `Design references:`, so every workflow step, Claude, Codex and Pi alike, is told where the folders are: it reads an image there with Read, and a video with `node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs <video>` and then the frames it prints; the video command is left out when the release ships no read-guard plugin. A step may not be allowed to read a folder outside its worktree, so keep a copy of an outside folder inside the repository if a step cannot read it. An absent or empty list adds nothing.
- **Places where a fault costs most:** `"tryout": { "paths": ["src/payments/", "bin/shop.mjs"] }` in `hornbook.json` names files and folders, from the top of the project, whose changes deserve a [tryout](tryout.md). After a build that passed and touched one of them, hb prints one line with the command. It is only advice: nothing waits for it, and without the setting only a large task gets the line. hb reads the setting from the project's own `hornbook.json`, so it works from the next command on, without a build of the harness.
- **A shared harness for your field:** `"extends": "git:owner/repo@1.2"` builds on a harness kept in a git repository (or `git:<URL>@1.2`, or `git:<absolute path>@1.2` for a local repository). The version is a prefix, as in git components: `@1.2` takes the newest stable 1.2.x tag and ignores pre-release tags; no version takes the newest stable tag, or HEAD when there is none; a range such as `^1.2` is refused. With an optional `//<folder>` after the version, as in `git:owner/repo@0.12//profiles/default`, hb looks for the base manifest in that folder. It selects `hornbook.json` when present and can still read a legacy manifest at an older revision. The pin is recorded under `bases` in `hornbook.lock.json` with its `version`, `tag` and `commit`, and the base is fetched into the builder cache at that commit, so every machine builds the same harness. From a URL or `owner/repo`, hb downloads only the harness settings file, the folders of the harness's own local components and the `.gitattributes` files that apply to them, not the samples or videos stored beside them. The cached copy is kept only when its files match the commit: a fetch that leaves a file missing or changed is refused with an error naming the commit and those files, and is fetched again on the next build; on Windows the fetch runs with Git's long paths allowed (`core.longpaths=true` for that fetch only).
  Two validations can fetch the same commit at once. Both use the first verified copy saved in the cache. Other commits can download independently. If a download stops, retry with the repository available. Offline builds can reuse a finished copy, also a smaller one that holds only the files its harness needs, and refuse a copy whose download did not finish.

  The whole repository still comes when the needed files alone cannot be had: the server offers no partial downloads or refuses single files, a needed folder is a symbolic link, or a file is missing or changed after the download. hb then prints one line with the reason, and the build goes on with the whole copy. It also comes, without a line, when a component is the repository's root folder and for a `git:<absolute path>` base. A whole copy that is already in the cache is used first. A component with a git source of its own is always downloaded whole. If you host the Git server yourself, run `git config uploadpack.allowFilter true` in the repository there to allow the smaller download.

  Rules: a local path must be absolute, since a relative path is refused; a URL with user information (a token or password), a query string or a fragment is refused, so sign in through git's own credential helper or SSH key; a base may extend only `hb:<name>` or another `git:` reference; a cycle or an unreachable base fails and leaves the lock unchanged.
- **Grooming rules:** add your own as a `backlog-rules` component. A rule id must be written as a literal in its file, because the build reads ids from the source text and never runs rule code; a computed id, or a file with no literal id, fails the build naming the file.
- **3D worlds on Live:** the quickest way to a world of your own is a text for your agent: open **3D worlds** on Live and press **Copy** beside one of the two texts under **Add a world**. By hand, `hb component enable fun-worlds`, then `hb upgrade`, lets the Live view of `hb ui` draw the work of its projects as one of the 3D worlds that come with hb; one project that switches them on is enough. It is off by default, needs a browser that can draw 3D, copies nothing into your project and changes nothing an agent does. A world only shows facts; see [what it can and cannot do](ui-fun-mode.md#watch-it-as-a-3d-world). `hb component add <id> worlds --local <folder>` or `--git <owner/repo or address>`, then `hb upgrade`, adds a world of your own or of somebody else, also while `fun-worlds` is off; see [write your own world](ui-fun-worlds.md).
- **Your checks:** set them in `hornbook.json` under `checks`.
- **Time budgets for checks and test files:** set `testBudget: { "suiteSeconds": <n>, "fileSeconds": <n>, "fileWriteMB": <n> }` in `hornbook.json`. The default profile sets 240 s for each check and leaves the per-file report off (`null`); this repository sets `"fileSeconds": 180`. `null` switches a report off. The verify output then prints `slow check <name>: <s> s, budget <b> s` and `slow test file <path>: <s> s, budget <b> s`, and `checks.json` records `durationMs`, `fileMs`, `slowCheck` and `slowFiles`. The report never fails a check. The same setting also holds `fileWriteMB`, the disk one test file may write, in decimal megabytes (512 MB from the default profile; `null` switches it off): on Linux, for Node's built-in test runner with one process per test file, the verify output prints `heavy test file <path>: <n> MB, budget <b> MB` for each file over it, and `checks.json` records `writeBytes`, `fileWriteBytes`, `slowWriteFiles` and `writesUnmeasured`. A test file's figure includes the processes it started and waited for; the whole-run figure is the check-supervisor's and omits processes nobody waited for. Where it cannot count the report says `test writes unmeasured (no per-process write counter on <platform>)` (not Linux) or `(no test file process reported)` (another runner), never zero, and `hb doctor --all` prints `check writes: budget <b> MB per test file; measured on <platform>`. `checkLimitSeconds` does: it, not `testBudget`, fails a check on time. Each check is ended when it reaches its limit, which is 60 minutes by default, or 15 times `suiteSeconds` when that is larger, and is recorded as failed; the processes it started are ended with it. The same limit holds for the checks before a landing, in `hb lane check` and in a single-task integration, so a project whose whole suite takes longer sets `checkLimitSeconds`. `checkQuietSeconds` ends a check that prints nothing for that long; see [checks that fall silent](checks.md#checks-that-fall-silent). The per-file report works for Node's built-in test runner only, and adds its own `--test-reporter` options: a project whose check sets its own `--test-reporter`, or uses another runner, keeps `fileSeconds` at `null`.
- **Spend limits:** see [Spend limits](models.md#spend-limits).
- **The model for each step:** see [Choosing the model for each step](models.md#choosing-the-model-for-each-step).
- **Jev for the two reading checks and the build's advice:** see [Jev mode](models.md#jev-mode) and [Jev advice in builds and reviews](jev-advice.md).
- **Planned in Hornbook itself:** adding other coding tools, such as Gemini CLI, through one adapter per tool.

On WSL, hb speeds up Git credential lookups by leaving Windows drive folders such as `/mnt/c/Windows` out of `PATH` only for its own `git fetch`, `git push` and `git ls-remote` commands, unless Git’s settings or environment name an `.exe` program for SSH or credentials.

### Your own version of a workflow skill

Workflows need the skills named in `archon.workflowSkills`, such as `ponytail`: their prompts inline the skill's rules, so a build fails when the skill is missing. A component that supplies one cannot be switched off. `hb component disable <id>` and `hb component set <id> enabled false` refuse before writing anything and name the component and each workflow skill; a disable is refused when a release record maps the skill to the component, either the active release or the candidate left by a failed `hb apply`. `component enable`, `component remove` and `component set` for other keys behave as before.

Suppose your project already keeps `.agents/skills/ponytail/SKILL.md` and the plugin component `ponytail` supplies the workflow skill `ponytail`. Installing a build that copies the skill there refuses with a `collision:` line. To keep the file you already have, make its folder the component's source and include only that skill:

```bash
hb component set ponytail kind '"skills"'
hb component set ponytail source '{"type":"local","path":".agents/skills"}'
hb component set ponytail include '["ponytail"]'
hb build --bump patch
hb apply
```

`include` selects only `ponytail`, so another skill in that folder is not installed. Run `hb build --bump patch` then `hb apply` because the refused install left a build of the current version: the content changed, so the next build needs a new version. `hb upgrade` does the same in one step. Installation adopts `.agents/skills/ponytail/SKILL.md` in place and writes the other surface, `.claude/skills/ponytail/SKILL.md`, from it, so one hand-maintained copy remains. A second hand-made copy at the other surface must be deleted first, or it collides; afterwards edit only the kept copy, and `hb upgrade` picks the edit up while `hb apply` refuses it with `modified: .agents/skills/ponytail/SKILL.md was edited after activation`.

`ponytail` is a plugin, so changing its kind replaces its Claude plugin `hb-ponytail`, and the plugin's hooks and agents stop loading unless you add it back. The message says so: Component ponytail is a plugin, so this replaces its Claude plugin hb-ponytail; if its hooks or agents are used, add the original plugin as a separate component with codexSkills '[]'.

A skill that is not in `archon.workflowSkills`, and a path inside a plugin folder such as `.claude/skills/hb-ponytail/`, keep the collision message without this route.

### Delegating named files

In an interactive Claude Code project with the read guard installed, set `"delegation": { "provider": "deepseek" }` in `hornbook.json` or the project's sole legacy manifest. The optional `delegation.model` defaults to `deepseek-flash`. Keep `DEEPSEEK_API_KEY` in the authorized operator's interactive environment. Use only the owner's existing approved recipient and spend limits.

From the project root on Linux or macOS, an authorized person sets `approved_usd` to the approved per-request amount in US dollars and records it in an interactive terminal.

```sh
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs approve --spend-usd "$approved_usd" --provider deepseek
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs bulk-read --question "How does this work?" --file src/main.mjs
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs code-write --spec "Write a unit test" --reference src/main.mjs --output test/main.test.mjs
```

Repeat `--file` or `--reference` for each input. The command sends the question or specification and only those regular files, labeled by project-relative path, to DeepSeek. Paths and symlink targets must stay inside the real project root. Use paths without `..` and keep directories and symlinks stable throughout the invocation. Bulk reads print the answer. Code writes replace the selected output atomically after a complete answer and preserve its ordinary permission bits.

The allowance records the operator identity in `HB_HOME/delegation-allowance.json` with mode `0600`, using the home directory when `HB_HOME` is unset. The trusted operator and user account control this local setting. It applies to each request individually. The allowance and workflow markers provide no isolation between processes under the same user account.

The command refuses ambiguous or invalid configuration, an unsupported model, a missing key, unverifiable POSIX ownership or mode, and an absent, invalid or insufficient allowance. It checks the configured model's worst-case cost before sending one request. Redirects, provider refusals, malformed replies and incomplete answers fail with a short diagnostic and preserve existing output.

Either Archon workflow marker closes approval and transport, even if its value is empty or invalid. In a workflow use a bounded read or search. See [Guards in workflow steps](#guards-in-workflow-steps) for where the Claude hook runs.

### Guards in workflow steps

The read guard refuses a Read without `offset` or `limit` of a text file above 2000 lines, the limit of Claude Code's own Read; `READ_GUARD_MIN_LINES` in the environment sets another limit. PDFs, notebooks and `.bmp` files always pass, because Read shows them as media, not text.

Images (`.png`, `.jpg`, `.jpeg`, `.gif` and `.webp`) are judged by size, not lines, and any number of them may be read in one step. An image over 3.5 MB, or over 2000 px on its longer side, is read as a JPEG copy of at most 1568 px on each side: the guard writes the copy with ffmpeg to `hb-read-guard/<content hash>.jpg` in the system temporary folder and points the Read at it. The guard takes the pixel size from `ffmpeg -i`; without ffmpeg on PATH it judges only bytes and refuses an image over 3.5 MB, naming the ffmpeg command that makes the copy. A Read of a `.gif` shows its first frame.

A Read of a video (`.mp4`, `.webm` or `.mov`) is refused with the `hb-frames` command, which the plugin ships and which needs ffmpeg: `node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs <video> [--every <seconds>] [--max <n>]` prints the paths of up to 12 JPEG frames of at most 1000 px, spread over the video, for the agent to Read. It accepts an animated GIF too. Other video types (`.mkv`, `.avi`, `.m4v`) are treated as text files as before, and audio is ignored. Steps without the guard (see below) get none of this.

The read guard also refuses a search of the whole disk. A `find` that starts at `/` searches every mounted drive, under WSL the whole Windows disk at `/mnt/c`, and can keep a step open long after the agent has answered. The guard refuses such a Bash call before it starts, whether it stands alone, follows other commands in a chain, runs behind `rtk` or sits inside `$(...)`, and its reason says what to do instead: name the folder you mean, such as the project folder or a system folder (`find /usr -name x`). Adding `-xdev` or `-mount` does not help, because a `find` from `/` still reads the whole home folder. It refuses in the same way a `find` that starts at the home folder (`~`, `$HOME` or its absolute path) or at a folder above it such as `/home`, with or without `-xdev`, because it reads every project, build folder and run record on the machine and keeps the disk busy for minutes; that reason names the project folder as the place to search. A `find` inside the home folder, such as one in the project, runs as before. Every other command runs as before, and so does a `find /` that only appears in quoted text. Claude Code starts this check only for a Bash command holding `find `. The plugin brings this refusal to a person's own sessions that load it and to the Claude steps that name it (grooms, a build's reviews and fixes, the report and judge steps); the build's `implement` step and `hornbook-recheck`'s `review` step do not load the plugin. A project can switch the same refusal on without the plugin, in its own Claude settings: [the same refusal without the plugin](checks.md#the-same-refusal-without-the-plugin).

Claude Code loads a project's plugins for a person working in it only when it has been told to trust the folder; otherwise it leaves them out and loads the project's skills alone. A workflow step is a separate Claude session that Archon starts, and Archon switches off every installed plugin the step does not name. A step that names none therefore runs with all of them off, `hb-read-guard` included. `archon.workflowPlugins` in `hornbook.json` lists the plugin components whose plugins the Claude steps name:

```json
{ "archon": { "workflowPlugins": ["read-guard"] } }
```

The read-only Setup view of `hb ui` at `/p/<project>/setup` lists each plugin the release records, such as `read-guard`, with its pinned version and the state `hb doctor --all` reports for it.

- **Default and opt-out.** The default profile lists `"workflowPlugins": ["read-guard"]`. The `archon` block merges key by key, so a project’s `workflowPlugins` replaces the profile’s. Set `[]` to opt out; releases with an absent or empty list make no plugin preflight check. `core` is not listed because every AI step already receives its policy in the text it starts with.
- **Before a run.** `hb run` and `hb run --preflight` take the set of active release plugins whose exact `<plugin name>@skills-dir` IDs appear in the `plugins:` lists of Claude prompt steps of the selected workflow. For fresh runs, both commands read the compiled variant and use the Claude account of the explicit or default provider profile. Without a variant they read the installed Hornbook workflow. Script, loop and non-Claude steps add no requirements. When the set is empty, as in `hornbook-recheck`, the plugin check is skipped. Otherwise they find `claude` on the run’s step PATH and run `claude plugin list --json` once in the parent of the repository's common Git directory (falling back to the project folder if Git cannot resolve it), under the run’s Claude config folder (resolved by `claudeConfig` and `claudeEnv`), with the environment the run gets: the check adds no `CLAUDE_CONFIG_DIR` for the default folder. This parent is the main checkout in an ordinary clone, but need not be the checkout for a separate Git directory or a submodule. Each required `<plugin name>@skills-dir` must be listed as enabled without errors, and the separate `git ls-tree` check must find files under its `.claude/skills/<dir>/` on `origin/<the run’s base branch>`. This uses local origin-tracking refs: fetch the base branch after a push made elsewhere. The list call ends after 30 seconds, and a Claude CLI that does not answer in time counts as an unreadable list (the refusal says it timed out after 30 s); when that timeout is the refusal's only problem, the refusal gives no verdict per plugin and no trust or commit suggestion, and says instead that the plugin list only timed out and that the same command, or the pump's next cycle, checks again ([details](pump-plugin-refusal.md)). An unreadable list, missing ref or missing folder refuses before workflow execution or a model call with code `workflow-plugins`; `--preflight` prints `unmet:` and exits non-zero. The refusal names the failing plugins and config folder and suggests starting `claude` in the listing folder (which it calls the main checkout) and accepting its workspace trust dialog, with `CLAUDE_CONFIG_DIR=<that folder> claude` only when the run uses a named config folder (from the profile, `HB_CLAUDE_CONFIG_DIR` or `CLAUDE_CONFIG_DIR`), not the default `~/.claude`; committing and pushing each named plugin folder to the run’s base branch; or setting `archon.workflowPlugins: []`. These suggestions are not a proven trust fix for the special layouts. The check changes no trust, installation or enablement. With `--no-worktree`, the enabled-list check still runs and only the origin-folder check is skipped. `--preflight` derives the step PATH without writing shims and reports a setup error if it cannot determine that PATH. If shim creation fails during a launch, the plugin probe uses the same fallback PATH that the steps will receive. In the tested special-layout fixtures the listing folder lacked the plugin, so its list failed regardless of the seeded entry; absence can explain that result independently of trust ([evidence](../evidence.md#dh-948-offline-claude-plugin-list-locations)). When the plugin probe runs on Windows with the npm-installed Claude Code, one 2026-11-20 probe (Windows 11, Node 26.13.0, Claude Code 2.1.329) found this list cannot start the npm `claude.cmd` shim: the timed shell-free `run('claude', ...)` returned `spawnSync claude ENOENT`, so the preflight reported `claude plugin list --json is unreadable`, although the same shim exited 0 with `[]` through the Windows command processor; a `claude.exe` earlier on PATH is what that launch starts. Other Windows configurations are untested, and the repair needs a separate task ([DH-951 evidence](../evidence.md#dh-951-windows-npm-installed-claudecmd-in-the-plugin-preflight)).
- **Claude steps only.** `hb build` puts `plugins: ["hb-read-guard@skills-dir"]` on every AI step of `hornbook-groom`, `hornbook-task` and `hornbook-adjudicate` that is bound to Claude (rounds included), using the id Claude Code reports for each plugin, `<plugin.json name>@skills-dir`, in the order listed. The optional `shell-guard` component uses `hb-shell-guard@skills-dir` when selected. If your own workflow names a guard directly, see [Upgrading the Claude guards](updating.md#upgrading-the-claude-guards). A step mapped to Codex in `workflow-models.yaml`, a script step and a gate get no such line, because Archon's validator would not catch a `plugins:` line on a Codex step. The `implement` step is a loop step, where Archon 0.14.0 ignores `plugins` and warns (`'plugins' is not supported on this node type (loop) — it is ignored at run time`), so it gets none: the plugin is not loaded there.
- **Turn it off.** Set `"workflowPlugins": []`, or disable the component with `hb component disable read-guard`: a disabled plugin component is left out of every step and out of the `archon.workflowPlugins` that `release.json` records, and the others stay. An id in a project's own list that is not a component of kind `plugin` fails the build and names the id. A list a project inherits from a base such as `hb:default` drops only the ids the project removes (`hb component remove read-guard`, or `"read-guard": null`), so that project builds with `[]` recorded; any other inherited id that is not a plugin component, such as a mistyped one, fails the build and names the id.
- **Commit and push the folder.** Archon makes each run's worktree from `origin/<base>` (on a private workflow route, in a release that supports it, from the base's exact tip on the private remote, `refs/hb/workflow/<key>/<base>`, which the plugin check reads), and Claude Code lists the plugins of a worktree from that worktree's own `.claude/skills`. A plugin folder such as `.claude/skills/hb-read-guard` therefore reaches a workflow step only when it is committed and pushed to the run's workflow remote. For a release with a Claude step, `hb doctor` checks the [default task's cached base](release-target.md) and names each missing folder and plugin. An override can give a specific run a different base.
- **What a step does when the plugin is missing.** It fails; it does not run unguarded. The worktree's own `.claude/skills` decides what Claude Code lists, so a folder absent from the base branch gives `Claude plugin not installed: <id>`, and the step ends as misconfigured. The probe of a missing folder was not run (see `docs/evidence.md`); this follows from the rule above and from the probe run that named a plugin Claude Code did not list. The same failure follows a missing trust.
- **Trust.** In an earlier ordinary-checkout probe, a person's accepted workspace trust allowed the worktree plugin list; without trust, the named plugin was suppressed. In an offline Claude Code 2.1.325 experiment with disposable seeded entries, the ordinary clone's main-checkout entry was sufficient for both lists, while in separate-git-dir and submodule fixtures only the common Git directory entry was sufficient for the linked-worktree list among the candidates tested. Neither special preflight-folder list passed; the plugin was absent there. These are listing observations, not a live provider test or proof of what a person's dialog writes; they prescribe no trust fix for those layouts. See [DH-948 evidence](../evidence.md#dh-948-offline-claude-plugin-list-locations). The Claude config folder is the one in force for a run: the profile’s Claude folder when specified, else `HB_CLAUDE_CONFIG_DIR`, else your ambient `CLAUDE_CONFIG_DIR`, else `~/.claude` (`src/claude-config.mjs`; see [Claude config folder](models.md#choosing-the-model-for-each-step)). A failing preflight list is refused before workflow execution or a model call. hb does not accept trust for your projects: a person accepts the prompt for a project made by `hb init` or `hb apply`. Trust is given once per Claude folder, so `hb doctor --all` lists the plugins under the folder of every allowed profile with Claude steps, says beside each profile when the project is not trusted there or when that is unknown, and gives one next step with the command for each folder still open. The one exception is `hb bench`, which trusts only its own disposable project folder for the length of its harness arm and removes that entry afterwards (see [Benchmark comparison](benchmark.md#what-it-runs)). When `HB_CLAUDE_CONFIG_DIR` names the default `~/.claude`, a run sets no `CLAUDE_CONFIG_DIR`, so Claude reads the trust you gave in `~/.claude.json`; any other folder is set, and Claude then reads trust from `<folder>/.claude.json`.
- **Ponytail.** A project may list `ponytail`, but hb has not checked its hooks inside workflow steps, and those hooks write Ponytail's mode flag to your own Claude config folder, which interactive sessions share.

A component in `hornbook.json` may carry three optional one-sentence texts, `description` (what it is), `rationale` (why the harness uses it) and `effect` (what turning it off changes); `hb build` copies them into `release.json`, the Setup view shows them in the component's row under "What it is", "Why the harness uses it" and "What it changes", and a release without them shows "no description in this release". The default profile fills them for every component it ships, `hb component set <id> description '"..."'` sets one for a project's own component, and a value that is not a nonblank string fails the build and names the component and the field.

A harness that needs something from outside, such as a program on the computer or an account with a service, says so in the `description` or `effect` of the component that needs it, for example "Needs ffmpeg installed on this computer". Everyone who builds on the harness then reads it in Setup. hb does not check that the program or the account is there, and an account is named by what it is for, never by a key or an address.

### Archon projects and probes

Archon lists every folder it has registered as a project in its Web UI, and each Archon home keeps its own list. A project on 0.21.2 uses `<base>/hornbook-engines/0.21.2` beside the legacy base, so switching engines does not share a project registry or provider list; the same probe rules apply in each home. A probe, scratch or test run that starts Archon with your own home leaves its folder there, where it has to be removed by hand. So the harness works in three places:

- Every probe, scratch or test run sets `ARCHON_HOME` to a folder of its own. The `hb-testing` skill says how, and the test suite does it for its own processes.
- `hb run` and `hb run --check` do not read the shared project list when they decide a run's verdict. A project another job registers while a run goes cannot be shown to be that run's, so it never blocks the run and is not attributed to it. [Archon projects left by runs](../workflows.md#archon-projects-left-by-runs) describes this.
- `hb doctor` flags missing or temporary project folders. Check for a [moved checkout](#a-checkout-that-replaces-a-registered-clone) before removing anything. Give the probe or scratch run that left a disposable registration its own `ARCHON_HOME`. When the list cannot be read, doctor prints `archon projects unavailable: <reason>`. These warnings describe the folder and never change a run's verdict.

For a confirmed leftover, Archon 0.20 or newer removes the registration with `archon project remove --project <id>`, run with the `ARCHON_HOME` of the engine that lists it; `archon project list` shows the ids. It takes the project off the list, with the worktrees Archon made for it, and refuses while work holds them; your own folder stays. An older Archon has no such command, so there you remove the project in the Archon Web UI. hb never removes or changes one itself; `hb uninstall --all --yes` prints the command for its own project. Removing a project is cleanup of the list alone: it is not a recovery step for a run, whose verdict never depends on another project being there.

#### A checkout that replaces a registered clone

Run `hb doctor` from the new **main checkout**. An old address can still open that same folder through a Windows junction or a symbolic link. Archon 0.20 or newer lists the registered path even when it supplies no repository URL. Doctor checks where the paths lead. For one verified alias with an ID, it names both folders and prints a move command. Only you decide whether to run it.

An exact registration takes precedence. Doctor offers no move from a linked worktree, for an unverified path or on a name match alone. If several aliases match, compare the registrations and their run histories before choosing one. Keep the existing registration and its runs. Removing it in the Web UI or registering a fresh project can lose that history.

1. Use the binary and `ARCHON_HOME` from the warning. For 0.21.2 the home is `<base>/hornbook-engines/0.21.2`, where the base is your configured `ARCHON_HOME` or the default `~/.archon`. Run `project list --json` with that binary and home. Record the project's `id` and old `path`, and verify that the destination is the intended checkout.
2. Check `hb brief` and let running or paused work finish. Archon refuses a move while the checkout is held or if it would require moving storage.
3. If this checkout replaces the old address, run the line doctor printed. It uses `project move --project <id> --path <absolute new checkout>` without a model or provider. For example, these POSIX commands show the list and move in the same engine.

   ```sh
   ARCHON_HOME='/data/hornbook-engines/0.21.2' '/tools/archon/0.21.2/archon' project list --json
   ARCHON_HOME='/data/hornbook-engines/0.21.2' '/tools/archon/0.21.2/archon' project move --project 'p1' --path '/work/new demo'
   ```

   On Windows doctor prints PowerShell syntax. To list projects, keep the line through `& '<binary>'` and replace the rest with `project list --json`.
4. Repeat the list command in the same engine. Confirm that the same `id` now has the new `path`. Run `hb doctor` again and check that the relocation warning has cleared.

If both independent clones stay, give the second one its own `ARCHON_HOME` or use `git worktree add` from the registered clone. A change to the registration leaves engine storage in place. For a cross-volume rename at launch, see [Workflow storage across drives](run-records.md#workflow-storage-across-drives).

**Older engines.** When the listing includes a repository URL, doctor compares it with `origin`, ignoring scheme, user, case, trailing slashes and a final `.git`. A single match elsewhere and none here gives the old folder's status and a provider-backed `/update-project` chat command, or the reason the command is unavailable. Use it only for a replacement checkout. Several matches get one warning without a command. Compare `id` and `default_cwd` in that engine's listing before and after the change.

### Archon worktree entries in your Git settings

Archon registers each new worktree as a `safe.directory` entry. Without the harness it writes that entry into your own global Git config. On Windows those rewrites can make unrelated Git commands fail with a permission error, and the file fills with entries for folders that no longer exist. So a run that hb starts gives Archon a harness file instead:

- The harness is `archon-<id>.gitconfig` in `<store>/git`. It starts with a `[user]` section that holds only a comment, and then has one `[include]` section per personal file: the XDG `git/config` first, then `~/.gitconfig`, or the file `GIT_CONFIG_GLOBAL` names if you set one. Identity, credentials and settings therefore still come from your files. Archon's new entries go into the harness. Only these sections and the `safe.directory` entries stay there: anything else a run writes to it, such as a name set with `git config --global`, is gone when the next run starts. A name or address set there has no effect when your own files name one; any other setting, such as a hooks folder, reaches the runs already going until then. An agent that wants other Git settings for a trial sets `GIT_CONFIG_GLOBAL` to a file of its own for that trial; another home folder alone is not enough, because `GIT_CONFIG_GLOBAL` wins over it. Each personal configuration (the file set in GIT_CONFIG_GLOBAL, or XDG and ~/.gitconfig) has a harness of its own, so runs with other settings never change each other's. A personal file that appears or goes keeps the same harness and its entries; a missing one gets no section.
- hb never writes or removes a line in your files. The one exception is Archon's own: during a run that hb starts, if a duplicate line appears in one of your files, Archon may remove one of the two. A run refuses to start, before Archon does, when a folder is listed twice across your files and the files they include (also when two of your files list it), or when a `safe.directory` line is empty. The message names the file and the value, and you remove that line yourself.
- Writes to the harness take `<harness>.lock` and wait up to 10 seconds for another process to finish. A run that still finds the lock refuses and names it. hb deletes only a lock it created itself; when no run is going and a lock stays behind, delete it by hand.
- The harness stops growing: when a run starts and the harness has not been written for a minute, hb removes the `safe.directory` lines of Archon worktree entries (a path under `workspaces/<owner>/<repo>/worktrees/`) whose folder is not found, in one rewrite under the lock. It never removes an entry whose folder exists, whose lookup fails for another reason (such as a permission error), or whose value is not such an entry. A lookup that reports not found, including a drive that is not available at that moment, counts as gone, like any missing folder. It never edits your own Git files: their stale entries stay, and `hb doctor` reports them. The known limit: a worktree whose folder is still missing 60 seconds after its entry was written can lose that entry; a folder created later works with Git and no entry.
- The home folder is `HOME` when it is set, else `HOMEDRIVE` and `HOMEPATH`, else `USERPROFILE`, the order Git uses. A `/c/...` form of `HOME` (Git Bash) is read as `C:/...`.
- Git 2.35.2 or later is needed for these Git settings. Git's documentation has `safe.directory` from 2.35.2 (its `config/safe.txt` is absent at v2.35.1 and present at v2.35.2), and hb relies on `GIT_CONFIG_GLOBAL`, documented from 2.32.0. That requirement says nothing about the backlog test helpers' fixture snapshots, which copy Git worktrees and repair them with `git worktree repair`. A historical Linux run observed Git 2.43, the Ubuntu 24.04 default, leaving a copied backlog worktree pointing at the original, so backlog test files that use fixture snapshots failed there; Git 2.56 was observed to pass the same run. No other release was measured and no minimum is claimed: when a snapshot copy cannot be made self-contained, the helper fails with the Git version and both folders instead of returning it, and `hb doctor` warns on Git 2.43, only in Hornbook's own source checkout and its linked worktrees, since no other project runs those tests.
- `git config --global --get` does not follow `[include]` sections, so a script that reads your identity or settings that way can miss values that come from an included file. `git config --global --includes --get` (or `--list`) follows them.
- `hb doctor` prints one `warn` line for each personal file that lists Archon worktree entries whose folder is gone: the count, each project the entries belong to (`<owner>/<repo>` as written in the entry) with its own count, sorted by name, the hint that hb never edits the file, and after `run: ` one command to copy for your shell. The command copies the file to a backup beside it named `<file>.hb-backup-<date and time>` and, only when that copy succeeded, removes each stale value once with `git config --file <file> --fixed-value --unset-all safe.directory <value>`, so live entries and other settings stay. On Windows it is a PowerShell command, elsewhere a POSIX shell command; hb only prints it and never runs it. An included file gets its own line and command. It prints nothing when every count is zero. `hb doctor --all` also prints one line for the harness file: its path, how many entries it holds and how many of them are stale, `0` and `0` when it does not exist yet, or `unavailable` and the reason when it cannot be read. `hb doctor` removes nothing.
- The harness does not cover processes hb does not start: `hb ui` (which starts `archon serve`), runs started from its pages, and runs started by hand still write to your files, as before. A duplicate line such a run leaves in your file makes the next run hb starts refuse, and names it.

### Building a domain harness

A domain harness is a repository of your own that builds on this builder for another field, such as 2D games, video or promotional material. Its `hornbook.json` extends the builder at a version, and it adds that field's skills, plugins, checks and policy text. It receives the builder's updates by moving its pin, and keeps no copy of the builder. Readers need read access to the builder repository; this guide grants none.

**What a domain harness can change.** Through its `hornbook.json` it can add a component, or change one by id; remove one by id with `null`; add `checks`, `checkSetup`, `limits`, `testBudget` values, `checkLimitSeconds`, `checkQuietSeconds`, `release` (`checks`, `include` and `after`, which `hb release` reads in a source checkout), `archon` settings (provider, model, effort) and `policy.append` lines.

**What it cannot change.** The build does not stop a project from removing, disabling or replacing the shipped `workflows` component, but a project that does so has no delivery workflows: the shipped policy asks agents to add domain-specific workflows of their own and to propose changes to the shipped ones upstream instead. Task types with their own checks and review mode are a separate planned change and are not covered here; [Storing media](media-storage.md) says how to store large media and keep each attempt citable today. Spend for image or video generation services is the owner's decision, not a setting of a domain harness. The program that builds, validates and activates a release is the hb installed on the reader's machine; each release records that version and revision as `builder` in `release.json`. A base tag supplies only its profile, components, workflows, checks and policy text.

**Merge rules.** How each setting of a layer combines with the layer it extends, and where hb reads it, is in [Where each setting comes from](#where-each-setting-comes-from).

**Layout.** The example below is a `2d-game` repository. Its files are:

```text
2d-game/
  hornbook.json                                   name, version, extends, checks, components, policy
  skills/sprite-naming/SKILL.md                  one folder per skill, with a SKILL.md
  skills/sprite-naming/check-sprite-names.mjs    the check's script
  plugin/.claude-plugin/plugin.json              {"name": "sprite-plugin"}
```

Its `hornbook.json` extends the builder by a git reference, which [Making it yours](#making-it-yours) describes. The form is `git:<repository>@<version>//<folder>`; `@0.12` takes the newest stable 0.12.x tag, and `git:owner/repo@0.12//profiles/default` reads the builder's profile. From 0.12.245 on, the builder repository tags each release with its plain version, such as `0.12.246` with no `v` prefix, which a version reference takes like a `v` tag; `v*` tags are kept for soaked publication releases. So a domain harness can extend the builder by git reference at a version:

```json
{
  "name": "2d-game",
  "version": "0.1.0",
  "extends": "git:owner/repo@0.12//profiles/default"
}
```

**Update hb before you move the base.** The base brings the policy, skills, workflows and task script of its Hornbook version, and the hb on your computer builds and runs them. Update hb first, then raise the version in `extends` or take a newer tag with `hb update`. An hb older than its base may not know a setting or a step the base uses. When the two versions differ, `hb upgrade` and `hb doctor --all` [say so in one line](updating.md#keeping-the-harness-up-to-date) and name the step that helps.

**Steps.** Each step below was run in the checked example.

1. **Lay out the repository.** Create the folder, run `git init`, and write `hornbook.json` by hand as above, with `name`, `version` and `extends` set to the builder reference.

2. **Add a skill, a plugin and a check.** Run these in the repository folder:

   ```bash
   hb component add sprites skills --local ./skills
   hb component add sprite-plugin plugin --local ./plugin
   ```

   A skills folder holds one folder per skill, each with a `SKILL.md`; the skill is installed as `.claude/skills/<folder name>/`. A plugin is a folder with `.claude-plugin/plugin.json` that holds a `name`; `hb validate` checks it. Add the check by hand in `hornbook.json`, as a command that runs from the project root:

   ```json
   "checks": { "sprite-names": "node .claude/skills/sprite-naming/check-sprite-names.mjs" }
   ```

   The example's files, which you can copy as they are. `skills/sprite-naming/SKILL.md`:

   ````markdown
   ---
   name: sprite-naming
   description: Use when adding or renaming sprite image files under assets/sprites in a 2D game project.
   ---

   # Sprite naming

   Sprite files under `assets/sprites` use lowercase kebab-case names with a `.png`, `.webp` or `.jpg` extension, such as `hero-idle-01.png`.

   Run the check from the project root before committing sprite changes:

   ```bash
   node .claude/skills/sprite-naming/check-sprite-names.mjs
   ```

   It exits 0 when every name follows the rule, and 1 when it lists the names that do not. A missing `assets/sprites` folder passes.
   ````

   `skills/sprite-naming/check-sprite-names.mjs`:

   ```js
   import fs from 'node:fs';
   import path from 'node:path';

   // Reads the folder relative to the working directory, which is the project root when the check runs.
   const dir = 'assets/sprites';
   const RULE = /^[a-z0-9]+(-[a-z0-9]+)*\.(png|webp|jpg)$/;
   if (!fs.existsSync(dir)) process.exit(0);
   const bad = fs.readdirSync(dir).filter((name) => !RULE.test(name));
   for (const name of bad) console.error(`not kebab-case: ${path.join(dir, name)}`);
   process.exit(bad.length ? 1 : 0);
   ```

   The check exits 0 when the folder is missing or every name matches, and exits 1 and prints one `not kebab-case: <path>` line per bad name. The plugin is `plugin/.claude-plugin/plugin.json`, with this content:

   ```json
   {
     "name": "sprite-plugin"
   }
   ```

3. **Override and remove base components by id.** Run:

   ```bash
   hb component disable egm
   hb component remove shell-guard
   ```

   `disable` writes only `"enabled": false` for `egm`; `remove` writes `null` for `shell-guard`. Disable a component that a workflow copies from, such as `egm`, rather than remove it: in the example, removing `egm` stopped `hb build`. The workflows keep the reviewer texts they copy from `egm` while it is disabled. A project that `hb init` made already has this switch in its own `hornbook.json`; `hb component enable egm`, then `hb upgrade`, brings the commands and skills of the plugin back there. These commands edit `hornbook.json` only; nothing is built in this repository. Add the policy line by hand, for example `"policy": { "append": ["Sprite files use lowercase kebab-case names, such as hero-idle-01.png."] }`.

4. **Check the folder before tagging.** Commit your files, then run, from the repository folder:

   ```bash
   hb validate --domain .
   ```

   It runs the tracked `*.test.mjs` files of the folder and of the local components its `hornbook.json` ships, builds a release in a scratch project that extends the folder, and checks that release, as [Checking a domain harness before tagging](#checking-a-domain-harness-before-tagging) describes. Go on to step 5 only when it exits 0 and prints `"ok": true`.

   The check needs Archon on this computer. When it says that Archon is not installed, run `hb tools --validation-only` in a clone of Hornbook, not in this folder, which has no active release to read the tools from. Or run `hb apply` in any project on this computer. Then run the check again. The [prerequisite](#checking-a-domain-harness-before-tagging) below says more.

5. **Commit, tag and push.** Create an empty repository on your git host, such as `owner/2d-game`, and add it as `origin`; the example used a local bare repository (`git init --bare`) for the same steps. The tag is `v` plus the `version` in `hornbook.json`, and it names the commit that consumers pin:

   ```bash
   git add -A && git commit -m "2d-game 0.1.0"
   git remote add origin <URL of the empty repository>
   git tag -a v0.1.0 -m "2d-game 0.1.0"
   git push origin HEAD
   git push origin v0.1.0
   git ls-remote --tags origin
   ```

6. **Install it by its git reference.** In a project folder, set `extends` to the repository's reference, such as `"git:owner/2d-game@0.1"`, and run:

   ```bash
   hb apply --as <host>:<name>
   hb sync
   hb doctor
   hb validate .hornbook/releases/<release id>
   ```

   `@0.1` takes the newest stable 0.1.x tag. `hb apply` activates the release `<project name>-<version>`; the project name comes from the project's own `hornbook.json`, which `hb init` takes from its folder, so the domain's `name` does not become the release id. When the harness you install has no `egm`, the build refuses the switch that `hb init` wrote for it, `components.egm`, and names the way out: `hb component remove egm`. `hb apply` installs the pinned tools and adds the machine-local entries it can, such as the RTK hook once RTK is installed; running `hb apply` again after `hb tools` adds a hook an earlier activation skipped. `hb sync` does the same for a fresh clone. `hb doctor --all` lists your skill and plugin rows and ends the comparison with `drift none`. `hb validate` starts one `claude -p` session when the release has plugins, and reports `"ok": true` when every check passes. For a release built with provider profiles it also validates each variant under `<profile>/<workflow>` and runs its Claude probe without ambient credentials or routing overrides. Validation checks the combined provider list from the profiles and conventional render and seeds its disposable engine home offline from available matching receipts. Keep ordinary `hb sync` here so the installed project can run workflows. For an isolated release check alone, see the [validation prerequisite](#checking-a-domain-harness-before-tagging). `hornbook.lock.json` records both bases under `bases`, each with its `version`, `tag` and `commit`: the domain's tag and commit, and the builder's tag and commit. The example's lock pins `v0.1.0` and `v0.12.38`. Once the release validates, commit the project's `hornbook.json` and `hornbook.lock.json`: step 8 restores from that commit, so it must be made before `hb update`.

7. **Take base updates on purpose.** Run:

   ```bash
   hb update
   hb upgrade --locked
   ```

   `hb update` re-resolves every base, including the builder that the domain extends, every range pin and every unpinned git component (what `hb component add <id> <kind> --git <repo>` writes), and writes the new pins into `hornbook.lock.json`, so it is the preview. It prints JSON whose `changes` array holds one line per added (`+`), removed (`-`) or moved (`~`) pin; a moved base shows as `~ git:<repository>@0.12//profiles/default 0.12.38 -> 0.12.39`. Review that diff before the next step. `hb upgrade --locked` takes exactly the reviewed pins in the lock, and refuses with nothing changed when the lock is missing or stale; a plain `hb upgrade` resolves bases, range pins and unpinned git components again, so it may take a tag published after the preview. `hb upgrade --locked` builds the next minor release, validates it and activates it, and it bumps the project's own `version` in `hornbook.json` (0.1.0 to 0.2.0 in the example). Commit `hornbook.json` and `hornbook.lock.json` together. [Deliver the reviewed setup](getting-started.md#commit-and-push) too. For a [consumer release task](updating.md#a-release-task-in-a-consumer-project), land the pin and lock before activation. A refusal that names a base, such as `hornbook.json: git:owner/repo@0.12//profiles/default (resolved 0.12.39 at <commit>): testBudget.<key> is not a setting`, means that base's resolved release has a setting this hb does not know, not a fault in your own `hornbook.json`: keep the verified locked version with `hb upgrade --locked`, or update hb.

8. **Undo with `hb rollback`.** The previous installed release becomes active. Review settings and pins separately and inspect the working tree before deciding what to keep. To restore the layout after a name change, first reverse the recorded moves. See [Move an existing project to the Hornbook names](updating.md#move-an-existing-project-to-the-hornbook-names).

**The worked example.** The `2d-game` example was built outside this repository, in scratch folders with their own Archon homes, and checked with the builder tag `v0.12.38`, which is the manifest version at the tested commit, and the domain release `2d-game-demo-0.1.0`. It ran a local check, then an install by git reference from a local bare repository, then an update to a second builder tag and a rollback. The Hornbook repository keeps its skill, check script and policy line, without the plugin, in `fixtures/domain-2d-game/`, with `skills/sprite-naming/check-sprite-names.test.mjs`, a test of the check script; copy it as a starting point and try `hb validate --domain` on the copy, as in [Checking a domain harness before tagging](#checking-a-domain-harness-before-tagging).

### Checking a domain harness before tagging

`hb validate --domain <folder>` checks a domain harness folder before you tag it, with no project that uses it. A relative `<folder>` is read from the working directory. It runs four steps in order:

1. **Domain tests.** Every `*.test.mjs` file Git tracks in the folder, and in the folder of each enabled local component the folder's own `hornbook.json` names under `components` (its `source.path` read from the folder, as a build reads it), each file once, in one `node --test` call from the folder, limited by the folder's `checkLimitSeconds`, or hb's default check limit when it sets none. A folder with no such file passes this step and says so. Untracked files do not run, so commit a new test first. Components the folder inherits through `extends` are not tested here. A local component folder outside the folder's Git work tree is not run: the step's detail names its `source.path` as not run, and that alone does not fail the step; a component folder that does not exist is left to the build step.
2. **Build.** A release built in a new scratch project under the system temporary folder, whose `hornbook.json` holds only `extends` set to the folder's absolute path, so the release id is the domain's `<name>-<version>`. A `git:` base resolves to the newest tag its range takes, as it does for a new project; it is looked up once, and the build uses exactly the commit the result names under `bases`. Any build error, such as a manifest refusal or a component folder that does not exist, fails this step. After a build that worked, the result `startup rules` says [how much room is left for a project's own rules](#room-for-a-projects-rules); it fails when that is less than the harness's own `policy.reserveBytes`.
3. **Release check.** `hb validate` of the built release, the same check as `hb validate <release-dir>`, except that a missing AI provider does not fail it ([what that leaves unchecked](#checking-without-the-ai-providers)): a disposable project and Archon home, `archon validate` of the workflows and one `claude -p` session when the release has plugins. It is skipped, and reported as not run, when the build failed.
4. **Version tag.** The `version` in the folder's `hornbook.json` against the repository's stable tags of the form `v<major>.<minor>.<patch>`; prerelease tags and tags without the `v` are ignored. It passes, naming the tag to make (`tag v<version>`), when there is no such tag yet or `version` is above the newest one, and it passes when `v<version>` already tags the checked commit. It fails, naming the tag and asking you to raise `version` in `hornbook.json`, when `v<version>` tags another commit or `version` is below the newest tag. It creates no tag and changes no file.

It prints one JSON object, `{ "domain", "release", "bases", "builder", "ok", "results" }`, where `release` is the built release id (`null` when the build failed), `bases` and `builder` say what was tested (below) and `results` holds one `{ "name", "ok", "detail", "seconds" }` per step, where `seconds` is how long the step took (0 when it was not run): `domain tests` (on a failure, the test output; it also has `tests`, [the record of the tests](#which-tests-a-check-covered)), `build` (the release id or the build error), `startup rules` (only after a build whose release has a start text for Claude sessions; not ok when the harness breaks its own reserve), `release check` (the release check's own result) and `version tag` (the tag to make, or the tag that stops it). It exits 0 when every step is ok and 1 otherwise. It refuses with exit 1 and one line on stderr, with nothing built, only when the folder has no readable `hornbook.json` or is not inside a Git work tree; `hb validate --domain` with no folder exits 2 and prints its usage.

**Which Hornbook version was tested.** `bases` holds each `git:` base by its reference, with its `version`, `tag` and `commit`, as in `hornbook.lock.json`: for a range such as `@0.12` it names the version the check took. `builder` holds the `version` and `revision` of the hb that ran the check; `revision` is `null` when that hb is a checkout with changes of its own. Both are there after a failed check too, so you can see which version broke the build. A base that could not be resolved is missing from `bases`, and the `build` step then says why. A harness on `hb:default` has no `git:` base: it builds on the hb that ran the check, so there `builder` is the answer.

<a id="which-tests-a-check-covered"></a>**Which tests a check covered.** The entry `domain tests` has a record, `tests`, also when a test failed, the time limit ended the run or there was no test file. It holds no absolute path.

| Field | What it says |
| --- | --- |
| `folder` | The folder the tests ran in, from the top of the repository; `.` is the top itself. |
| `command` | The program and its options, `["node", "--test"]`, without the files; `null` when nothing was started. |
| `files` | The test files, sorted, as seen from `folder`, with `/` between folders on every system. |
| `commit` | The commit that was checked out; `null` when Git names none, as before the first commit. |
| `changed` | `true` when a tracked file anywhere in the repository differed from `commit` as the tests started, `false` when none did, `null` when Git cannot tell. |
| `node` | The Node version, such as `v24.1.0`. |
| `exitCode` | The exit code of the tests; `null` when there is none, and then `reason` names the cause: the time limit, a start that failed, a signal, output too long to read, or no test file. |
| `notRun` | The components left out because they lie outside the repository, by their names in `hornbook.json`. |

**Which run counts.** hb runs every test in every check and never skips one because another check ran it. A project that checks its main folder and several profiles can use the records to choose one run as the one that counts, in place of a second run of the same tests. One run stands for another only when all of this holds:

- `commit` is the same and not `null`, and `changed` is `false` both times;
- `folder`, `command`, `files` and `node` are the same;
- the run that counts passed: its `exitCode` is 0.

Equal file names or an equal number of files prove nothing, because a test can depend on the folder it runs in. Say a repository has two tests at the top and a third in `harness/skills`, which the profile `profiles/demo` ships. The check of the top records three files in the folder `.`, and that of the profile records one file, `../../harness/skills/demo-skill/check.test.mjs`, in the folder `profiles/demo`. Both ran that third test, yet neither check replaces the other: the folders and the file lists differ, and the test may pass from the top and fail from the profile's folder.

So a profile, a repository with changed files, another environment (such as another operating system or other environment variables) and a failed run each need a check of their own. The record does not see untracked files: a test that reads one can give another result on the same commit with `changed` `false`. The record covers the tests only; the other steps of each check, such as the build, stand for their own folder.

<a id="room-for-a-projects-rules"></a>**Room for a project's rules.** The rules a Claude session gets at its start share 8,500 bytes, and those of the harness come first, so a harness that nearly fills them pushes the rules of a project out. `startup rules` says how much the harness uses and how much is left, for example `8,047 of 8,500 bytes used; 453 left for the rules of a project that uses this harness; base 6,900, harness 1,147, project 0; 1,500 bytes kept for the backlog summary`, or that none is left and how many bytes are too many. Each rule a project adds takes its own bytes plus two, and a line hb adds for a setting of the project, such as `designReferences`, counts too. The result only informs, unless the harness sets a reserve (below), and it shows no text of a rule. A harness for Codex alone has no such start text and gets no such result.

Three optional settings under `policy` in `hornbook.json` decide who gets the room. Each layer inherits them and can set its own; another value, or another key beside `append`, stops the build with the name of the setting and the layer.

- **`reserveBytes`** keeps room free for the projects that use a harness: a whole number from 0 (the default) to 8,500. With `"policy": { "reserveBytes": 800 }`, `hb validate --domain` fails when the harness leaves fewer than 800 bytes and says how many bytes are too many. A reserve the base alone already breaks fails too, and the check says so. No other command looks at it.
- **`overflow`** says what a build does with rules that do not fit: `warn` (the default) builds, leaves the last ones out and warns. With `"policy": { "overflow": "stop" }` the build is refused before a release is written, so nothing is activated, and the error names the layer that set it. A project whose harness sets `stop` may set `warn` itself.
- **`summary`** says how much of the start message is kept for the backlog summary: 1,500 bytes with `full` (the default). With `"policy": { "summary": "short" }` it is 500, so the rules get 9,500 bytes. The summary still fills whatever the rules leave free.

**Who uses the room.** `hb build` (also with `--dry-run`) as `startupRules`, `hb validate --domain` and `hb doctor --all` show the same numbers: the room, the bytes used by the base, the harness and the project, what is left or too much, and the bytes kept for the summary. The base is the policy text with its closing line, the rules of a shipped profile and the lines hb adds for a setting; every other harness layer counts as the harness. A share also counts the rules that fall out. Each left-out rule is named by its place, such as `hornbook.json line 12` for the project or `hornbook.json of shop 1.2.0 line 8` for a harness, and a line hb adds by its setting; a harness without a name is called `the shared harness`. A release built before hb recorded these numbers shows none in `hb doctor --all`.

A recovery rebuild and a build for Codex alone never stop on `overflow` or the reserve; a recovery does refuse a key hb does not know under `policy`, and such a release is restored from the project's Git history. A build that changes no content keeps the release it finds, so its result shows the new numbers and `hb doctor --all` the stored ones, and `hb upgrade` finds nothing newer when only `overflow` changed.

**Prerequisite.** The release check needs the base's pinned Archon binary in hb's store. It installs nothing. If the binary is missing, the check says so with the Archon version it needs and names the two ways to install it: `hb tools --validation-only` in a clone of Hornbook, or `hb apply` in any project on this computer, each on that same Archon version. Then run the same check again. An agent session may run `hb tools --validation-only` before `hb start`, because it installs only into hb's own store; plain `hb tools` stays refused until then. For an isolated check, start in a disposable clone with an active release that enables Archon and pins the same version as the domain base. Use a clean user environment without account credentials or sessions. In this Bash example, set `domain` to the absolute path of the domain checkout and use the same temporary store for both commands.

```bash
(
  scratch=$(mktemp -d) || exit 1
  export HOME="$scratch" HB_HOME="$scratch/store" ARCHON_HOME="$scratch/archon"
  hb tools --validation-only && hb validate --domain "$domain"
)
```

You supply the isolation. Discard the workspace and scratch directory afterwards. The first command installs enabled active-release pins with the usual checksum checks. It cannot take `--ref`. Its JSON reports `mode` as `validation-only`, `providers` as `skipped` and `tools` as installed paths. Validation still checks workflow variants in a disposable engine home. It can reuse verified providers offline when available. A clean home has none to seed, and the check passes without them, as described next. Releases with Claude plugins still require the Claude CLI for the plugin probe. Before running agents, use [ordinary setup](models.md) with plain `hb tools` or `hb sync`.

<a id="checking-without-the-ai-providers"></a>**Checking without the AI providers.** The check passes on a computer without the Claude, Codex or Pi provider when nothing else is wrong. The result of each workflow that needs a missing one names it and says that what depends on it was not checked: a setting that a provider cannot honour, such as `maxBudgetUsd` on a Codex step, is found only with that provider installed. For the full check, run plain `hb tools`, which installs the providers too, before `hb validate --domain`. Any other error or warning still fails the workflow. `hb upgrade` and `hb validate <release-dir>` go on refusing a missing provider, so nothing unchecked becomes active.

**What it leaves behind.** Nothing in the domain folder or in your Archon home: the scratch project and its build are removed in every case, and the release check uses its own disposable Archon home. A `git:` base the build reads is fetched into hb's store, as any build does.

**A check that calls a script the domain ships.** A check or `checkSetup` can run a script that a skills component of the domain ships. The fixture's check is:

```json
"checks": { "sprite-names": "node .claude/skills/sprite-naming/check-sprite-names.mjs" }
```

A skills component installs each skill folder as `.claude/skills/<folder>/` for Claude and `.agents/skills/<folder>/` for Codex, with every file in the folder, so the script sits at `.claude/skills/sprite-naming/check-sprite-names.mjs` in a project that builds for Claude; a project whose `agents` leaves out `claude` has only the `.agents/skills/` copy, so name that path there. A check and `checkSetup` run from the root of the run's worktree, so the path is relative to the project root, and so is any path the script reads, such as `assets/sprites`. The same holds for `checkSetup`, for example `"checkSetup": ["node", ".claude/skills/sprite-naming/setup.mjs"]`. A project that disables the component (`"enabled": false`), removes it (`null`) or replaces its `source` with one that lacks the script installs no such file, so the command fails: the check fails, and a failed `checkSetup` stops the later checks. Such a project sets the same `checks` key to a command of its own, or its own `checkSetup`.

#### Codex hooks from a plugin

Claude Code loads a plugin's own `hooks/hooks.json`. For Codex, a `plugin` component names its hooks file with `codexHooks`, a path inside the component, so a guard such as a `PreToolUse` hook that blocks writes to retained media runs on both hosts from one release:

```json
"media-guard": { "kind": "plugin", "source": { "type": "local", "path": "plugins/media-guard" }, "codexHooks": "hooks/codex.json" }
```

The file has the Codex `hooks.json` shape, and every handler is a `command`:

```json
{ "hooks": { "PreToolUse": [{ "matcher": "apply_patch", "hooks": [{ "type": "command", "command": "node \"${HB_HOOK_ROOT}/protect.mjs\"" }] }] } }
```

- **Build.** When the release's `agents` include codex, `hb build` checks the file (it must exist in the component and parse, each event holds a list of groups with an optional string `matcher` and a `hooks` list, and each handler is `{"type": "command", "command": "<text>"}`, with no `prompt`, `agent`, `mcp_tool` or `commandWindows`), copies the files of its folder into the release as `codex-hooks/<component id>/` and records the file name under `codexHooks` in `release.json`. A failed check stops the build with an error naming the component.
- **Install.** `hb apply` and `hb sync` install that folder as `.hornbook/codex-hooks/<component id>/` and merge each handler into `.codex/hooks.json` under its event, beside the RTK hook and your own entries. `${HB_HOOK_ROOT}` in a command becomes the absolute forward-slash path of the installed folder, so a hook works from any subfolder. Each handler is recorded in `.hornbook/local.json`, and the file stays out of git through `.git/info/exclude`.
- **Removal.** A handler goes from `.codex/hooks.json` when a release no longer carries it, for example after the component is disabled, and on `hb uninstall`; your own entries stay.
- **Skips.** hb leaves a tracked `.codex/hooks.json` alone and reports `.codex/hooks.json is tracked; component Codex hooks not added` while the file is tracked; add the handlers to it yourself, or untrack it and run `hb sync`. A file that is not valid JSON, or whose event lists hb writes to have the wrong shape, is left alone too, as for the RTK hook.

### Where each setting comes from

A `hornbook.json` that extends another file is a layer over it: a project over a domain harness, a domain harness over the builder's profile. For each setting, the table says how a layer's value combines with the layer below, whether hb reads the merged result or only the project's own file, and which `hb diff` output shows a change. `src/manifest.mjs` (`loadManifest`) does the merge; a setting read from the project's own file only has no effect when a domain layer sets it.

| Key | How a layer's value combines with the one below | Read from | `hb diff` shows it as |
| --- | --- | --- | --- |
| `components` | Merged by id, one level deep: a field the layer sets replaces that field, so a `source` replaces the whole source; `null` removes the component | merged layers | `Components:` lines, `<id>: switched on` or `switched off` included; security line `component: <id>` for a component added, removed, moved to another pin, or enabled or disabled |
| `checks` | Merged key by key; `"none"` replaces an inherited map, and a map, an empty one included, replaces an inherited `"none"` | merged layers | `Checks:` lines (of `checkTiers.full` instead when that is set); security lines `check: <name>` for a check removed or emptied, and `check: checks: none` |
| `checkSetup` | Replaced whole | merged layers | not shown |
| `checkTiers` | Replaced whole; with a merged `checks: "none"` it is refused | merged layers | `Checks:` lines, which compare its `full` tier |
| `limits` | Merged key by key | merged layers | `Limits:` lines with the old and new value; security line `limit: <name>` when `runUsd`, `runTokens`, `stepUsd`, `dayUsd` or `dayTokens` is raised or removed |
| `testBudget` | Merged key by key | merged layers | not shown |
| `archon` (with `workflowPlugins`) | Merged key by key, so a nested value such as `workflowPlugins` is replaced whole; an inherited `workflowPlugins`, when the layer sets none, drops the ids the layer removes with `null` | merged layers | `Archon:` lines for `provider`, `model` and `effort`; security line `provider: <id>` for a provider added (`workflowPlugins` not shown) |
| `providers` | Merged by provider, then key by key under its `keys` | merged layers | not shown |
| `providerProfiles` | Replaced whole | merged layers | not shown |
| `policy` | `append` lines appended: the lower layer's lines first, then this layer's; [`reserveBytes`, `overflow` and `summary`](#room-for-a-projects-rules): this layer's value, otherwise the lower layer's | merged layers | `Policy: changed` or `Policy: unchanged`; security line `policy: <line>` for a line removed |
| `modelSet` | Replaced whole | merged layers; a project's own `workflow-models.yaml` wins over it | security line `provider: <id>` when the set brings in a provider |
| `modelClasses` | Replaced whole | merged layers for the build and its check; `hb metrics` reads the project's own file only (src/model-classes.mjs) | not shown |
| `jev` | Replaced whole | merged layers | not shown |
| `lfs` | Replaced whole; checks read `needs` from the project settings of the commit they check, else from its release | merged layers | not shown |
| `taskRunLimit` | Replaced whole | merged layers | not shown |
| `version` | Replaced whole | merged layers for the release id; a bump (`hb build --bump`, `hb upgrade`) reads and writes the project's own file only (`bumpVersion` in src/build.mjs) | not shown |
| `pump` | Replaced whole | the project's own file only: `hb pump` reads `pump.release`, `pump.lane` and `pump.landAfterYes` there (src/pump.mjs); `pump.lane`, a whole number from 1 to 30 (default 5), is the most tasks one landing batch takes, and `hb pump --land --lane <n>` overrides it for one pump; `pump.landAfterYes`, `true` or `false` (default `false`), lets the pump land a task only after its coordinator said yes with `hb task land-yes`, and check it before that yes while nothing else can land ([landing tasks together](landing-together.md#the-coordinators-yes)) | not shown |
| `deliveryRetro` | Replaced whole | the project's own file only (src/retro-due.mjs, src/ui-retro.mjs); a lower layer's value is only checked | not shown |
| `tryout` | Replaced whole | the project's own file only (`tryoutHint` in src/tryout.mjs); a lower layer's value is only checked | not shown |
| `integration` | Replaced whole | the project's own file only, as committed (src/integrate.mjs) | not shown |
| `workflowRemote` | Replaced whole | the project's own file only; a linked worktree reads its primary checkout's file (components/backlog/lib/remotes.mjs) | not shown |
| `release` | Replaced whole | merged layers (`hb release` in src/release.mjs, and the build) | not shown |
| `optimisation`, `improvement` | Merged key by key | merged layers | not shown |
| Any other top-level key, such as `name`, `agents`, `implementMaxTries` or `checkLimitSeconds` | Replaced whole: the most derived layer that sets it wins | merged layers | not shown |

**A three-layer example.** A small local base, a domain that extends it and a project that extends the domain. A real domain harness extends the shipped profile (`hb:default`, or the builder by git reference) instead of a small local base like this one. The three files sit in sibling folders.

`base/hornbook.json`:

```json
{
  "name": "base",
  "version": "1.0.0",
  "components": {
    "notes": { "kind": "skills", "source": { "type": "git", "url": "https://example.com/notes.git", "commit": "1111111111111111111111111111111111111111" } },
    "lint-guard": { "kind": "plugin", "source": { "type": "git", "url": "https://example.com/lint-guard.git", "commit": "2222222222222222222222222222222222222222" } }
  },
  "checks": { "test": "npm test" },
  "checkTiers": {
    "quick": { "test": "npm run test:quick" },
    "full": { "test": "npm test" },
    "singleTest": ["npm", "test", "--", "{test}"]
  },
  "limits": { "runUsd": 20, "stepUsd": 5 },
  "policy": { "append": ["- Keep changes small."] }
}
```

`domain/hornbook.json`, which disables `notes`, removes `lint-guard` and adds `sprites`:

```json
{
  "name": "2d-game",
  "version": "0.1.0",
  "extends": "../base",
  "components": {
    "notes": { "enabled": false },
    "lint-guard": null,
    "sprites": { "kind": "skills", "source": { "type": "git", "url": "https://example.com/sprites.git", "commit": "3333333333333333333333333333333333333333" } }
  },
  "checks": { "sprite-names": "node check-sprite-names.mjs" },
  "checkTiers": {
    "quick": { "sprite-names": "node check-sprite-names.mjs" },
    "full": { "test": "npm test", "sprite-names": "node check-sprite-names.mjs" },
    "afterFix": { "sprite-names": "node check-sprite-names.mjs" },
    "singleTest": ["node", "--test", "{test}"]
  },
  "limits": { "runUsd": 40 },
  "policy": { "append": ["- Sprite files use lowercase kebab-case names."] }
}
```

`project/hornbook.json`, which moves `sprites` to another commit and sets its own check command, step limit and check tiers:

```json
{
  "name": "my-game",
  "version": "0.3.0",
  "extends": "../domain",
  "components": {
    "sprites": { "source": { "type": "git", "url": "https://example.com/sprites.git", "commit": "4444444444444444444444444444444444444444" } }
  },
  "checks": { "test": "npm run test:all" },
  "checkTiers": {
    "quick": { "test": "npm run test:quick" },
    "full": { "test": "npm run test:all" },
    "singleTest": ["npm", "test", "--", "{test}"]
  },
  "limits": { "stepUsd": 8 },
  "policy": { "append": ["- Levels live under levels/."] }
}
```

The merged result for the project, as `loadManifest` returns it, leaving out `extends` (the project's own), the empty `bases` record and the `layers` record hb adds, and the empty `archon`, `testBudget` and `optimisation` maps the merge always returns. `notes` keeps its base fields and is disabled, `lint-guard` is gone, `sprites` has the project's source, `checks` and `limits` merged key by key, the policy lines run base first, and `checkTiers` is the project's own, without the domain's `afterFix`:

```json
{
  "name": "my-game",
  "version": "0.3.0",
  "components": {
    "notes": { "kind": "skills", "source": { "type": "git", "url": "https://example.com/notes.git", "commit": "1111111111111111111111111111111111111111" }, "enabled": false },
    "sprites": { "kind": "skills", "source": { "type": "git", "url": "https://example.com/sprites.git", "commit": "4444444444444444444444444444444444444444" } }
  },
  "checks": { "test": "npm run test:all", "sprite-names": "node check-sprite-names.mjs" },
  "checkTiers": {
    "quick": { "test": "npm run test:quick" },
    "full": { "test": "npm run test:all" },
    "singleTest": ["npm", "test", "--", "{test}"]
  },
  "limits": { "runUsd": 40, "stepUsd": 8 },
  "policy": { "append": ["- Keep changes small.", "- Sprite files use lowercase kebab-case names.", "- Levels live under levels/."] }
}
```

**Notes on single settings.**

- **A disabled component.** `{ "enabled": false }` keeps everything else and disables the component. A disabled tool component, such as `"rtk": { "enabled": false }`, stays listed in the release but is not downloaded by `hb apply` or `hb tools`, gets no hook from hb (`hb apply` removes the Codex project hook entry it wrote earlier), and `hb doctor --all` shows its row as disabled without checking or suggesting its hooks. A command that needs a disabled Archon that is not installed stops with `Archon is not installed: the archon component is disabled, so hb tools does not install it`.
- **`hb component add` with a base id.** With an id the base already has, it writes that id into the extending file, so its fields merge over the inherited component by id.
- **`checks: "none"`.** The single string `"none"` declares that no internal check runs. A file's own `"none"` replaces an inherited map, and a file's own map, an empty one included, replaces an inherited `"none"`.
- **`workflowPlugins`.** An inherited `archon.workflowPlugins` list, when the file sets none of its own, drops the ids the file removes with `null`.
- **`providerProfiles`.** It is inherited whole, or replaced whole by the file's own policy: it never merges key by key, so a project that supplies one must repeat every profile it keeps. Its `accounts` are references only, and each profile's own mapping is checked where it is built. A release built from the policy selects one allowed profile per fresh run with `--profile <id>` (or the first allowed when omitted), and an explicit profile is refused on a release built without the run-time selection capability. See [provider profiles](models.md#provider-profiles).
- **`modelClasses`.** The manifest check takes the value the extending file sets, and the base's otherwise; `hb metrics` reads it from the project's own manifest file only, because it runs offline and never fetches a base. See [model classes](models.md#model-classes).

### Moving a project's own harness into a domain harness

A project that already uses the harness often adds its own skills, plugins, checks and policy lines to `hornbook.json`. To reuse them in other projects, move them into a domain harness folder of their own, which this project and the others then extend. `hb extract <folder>` prints that route as numbered shell steps, run from the project root; it reads only, and hb itself writes, copies and commits nothing. A relative `<folder>` is read from the working directory.

Run the printed steps in a POSIX shell or Git Bash on Windows. Paste each complete step, including the closing `HB_EXTRACT_EOF` on its own line. If you automate the steps from Node on Windows, send the script to `sh -e` on standard input. Passing it as a `sh -c` argument can strip backslashes from JSON and Windows paths. File commands use forward slashes.

**What moves and what stays.** The folder takes the project's own `components`, `checks`, `checkSetup`, `limits`, `testBudget`, `archon` and `policy`, and the files each local component's folder holds; a component narrowed by `include` gives only the files it selects, and the others stay in the project. `checks: "none"` stays in the project, as the release names the file that declares it. The folder's `hornbook.json` holds its `name` (the folder's name in lower case, as `hb init` makes it), `version` 0.1.0, the `extends` the project has today (`hb:<name>` or its `git:` reference) and the moved keys. Every other key stays in the project, such as `name`, `version`, `integration`, `modelSet`, `jev`, `agents`, `release` and `checkTiers`, and so does anything outside `hornbook.json`, such as `workflow-models.yaml` or a script a check runs. After the move `hb brief` counts no `policy.append` lines of the project's own, as they now sit in the folder.

**Refusals.** It exits 1 with one line per cause, and prints no steps, when the folder exists (a dangling link included) or is inside the project; when `extends` is absent or a local path; when a local component's folder is outside the project, is the project root or holds a manifest or state folder; when the project still uses the old settings or pin file name (move to the new names first, see [Move an existing project to the Hornbook names](updating.md#move-an-existing-project-to-the-hornbook-names)); or when `hornbook.json`, `hornbook.lock.json` or a file it would move is uncommitted or changed.

**The route.**

1. Pause admissions and settle every run and launch. The release's step caps follow the project's passed runs, so a run that ends between the builds of steps 2 and 5 changes the release and breaks the proof.
2. `hb build --bump patch` builds the baseline release with a fresh id.
3. Create the folder, copy the component files and write its `hornbook.json`.
4. Rewrite the project's `hornbook.json` without the moved keys and with `extends` set to the folder's absolute path; the version step 2 wrote stays.
5. `hb build` must print step 2's release with `"unchanged": true`.
6. `hb validate` and `hb install` of that build, then `hb doctor`.
7. `git rm` of the copied component files, then commit `hornbook.json`, `hornbook.lock.json`, the removed files and the files `hb install` names.
8. `git init` in the folder, one commit and the tag `v0.1.0`. It stays local: hb prints no remote and no push.
9. Set `extends` to `git:<folder>@0.1`, run `hb build --bump patch` (it keeps every other pin) and `hb diff` of the step 5 and step 9 builds, and go on only if it shows no component, policy, check or archon change; then `hb validate` and `hb install` of that build, `hb doctor` and the commit as in step 7.

**The two proofs.** Step 5 proves the move by path: the release has the same content digest as the one built just before the switch, so nothing was lost or added. Step 9 proves the move to the tag with `hb diff` before anything is installed; the digest itself changes there, because the release then records the folder's pin as a base (`hornbook.lock.json` pins `v0.1.0` under `bases`).

**Undo before step 7.** If step 5 refuses, or you stop before step 7, restore the two files with `git checkout HEAD -- hornbook.json hornbook.lock.json` and remove the folder. Step 2's build stays under `.hornbook/build/`, so the next release takes a version past its id: edit `version` past it, or bump again. After step 9 the same `git checkout` undoes the switch to the tag.

**A path on this machine.** The committed `extends` names the folder's path on this machine, first as a path and then as a `git:` reference to it, so other clones of the project cannot build until you publish the domain repository and change the reference to its URL. Publishing it is your own step.

**Feeding changes back.** A later improvement goes into the domain repository, not into each project. While a project extends the folder by its path, make the change there and test it with that project's `hb build`; then raise `version` in the domain's `hornbook.json`, such as from `0.1.0` to `0.1.1`, commit it in the domain repository, run `hb validate --domain` (its `version tag` result names the tag to make) and tag that new version, such as `v0.1.1`. Every project that extends it by its `git:` reference takes the change with `hb update` and `hb upgrade`, as in [Building a domain harness](#building-a-domain-harness), step 7.
To move more of a project's own pieces into the domain later, such as a skill that turned out to suit every project in it, use `hb extract --into`, described in [Moving more components into an existing domain harness](#moving-more-components-into-an-existing-domain-harness).

### Moving more components into an existing domain harness

A project that extends a domain harness keeps adding skills, checks and policy lines of its own, and some of them later suit every project in the domain. `hb extract --into <folder> [--component <id>]... [--key <name>]... [--policy]` prints the route that moves only the pieces you name into the domain folder the project already extends, as numbered shell steps run from the project root. Like `hb extract <folder>` it reads only: hb writes, copies, commits and pushes nothing, reads no network, and it creates no new layer.

Use a POSIX shell or Git Bash on Windows. Paste each step in full or feed it to `sh -e` on standard input to preserve backslashes in the domain manifest and the `node -e` commands. Step 9 restores the original Git path or URL and range, including the spelling used for the lock key.

**Two forms.** When the project names its domain by a folder (`extends: git:<folder>@<range>`), `<folder>` is that folder. When it names a published domain by URL (`extends: git:<url>@<range>`: https, ssh, `git@host:path`, `file://` or `owner/repo`, with no `//` subpath), `<folder>` is your local clone of it: one of the clone's remotes must have that URL, compared after dropping one trailing `/` and one trailing `.git` on both sides (`owner/repo` means `https://github.com/owner/repo`; an SSH remote does not match an https reference), and the clone must be on a branch. Every other check applies to the clone as to a domain folder.

**What moves.** Each `--component <id>` moves one of the project's own local components and the files its folder gives the release (a component narrowed by `include` gives only the files it selects). Each `--key <name>` moves one whole key: `checks`, `checkSetup`, `limits`, `testBudget` or `archon`. `--policy` moves the project's `policy.append` lines, which go last in the domain's `policy.append`. The domain's `hornbook.json` gains the selected entries and its next patch version; the project's loses them, an emptied `policy` object is dropped and other policy keys stay. Everything not named stays in the project, and unselected components are not checked.

**Refusals.** It exits 1 with one line per cause, and prints no steps, when nothing is selected; when the folder is not the one the project's `extends` names as `git:<folder>@<range>`; in the URL form, when no remote of the clone has the reference's URL (the line names that URL and the clone's remote URLs) or the clone's HEAD is detached (check out a branch at the pinned commit); when the folder or clone has uncommitted changes, or is not at the commit `hornbook.lock.json` pins for that reference; when a selected component is not one of the project's own local components or its id is already in the domain; when a selected key is not one of the five above, is not set in the project, is `checks: "none"`, or is already declared by the domain; when `--policy` finds no lines; when a file to copy already exists in the folder; and, as for `hb extract <folder>`, when `hornbook.json`, `hornbook.lock.json` or a selected component's file is uncommitted, the project still uses the old file names, or a selected component's folder is outside the project.

**The route.**

1. Pause admissions and settle every run and launch, so no run ends between the two proof builds.
2. Set `extends` to the folder's absolute path while the folder still holds the pinned commit.
3. `hb build --bump patch` builds the by-path baseline release.
4. Copy the selected files into the folder, write the domain's `hornbook.json` with the selected entries and the next patch version, and drop them from the project's `hornbook.json`.
5. `hb build` must print step 3's release with `"unchanged": true`.
6. `hb validate` and `hb install` of that build, then `hb doctor`.
7. `git rm` of the moved files, then commit `hornbook.json`, `hornbook.lock.json`, the removed files and the files `hb install` names.
8. Commit the domain's changed files and tag the commit `v<new version>`. In the folder form it stays local: hb prints no push. In the URL form the step ends with `git -C <clone> push --atomic <remote> <branch> v<new version>`, which publishes the domain: the branch and the tag land together, so step 9's build finds the tag. Git refuses the push, which never forces, if the remote moved past the pinned commit or already holds the tag.
9. Set `extends` back to the same `git:` reference and run `hb build --bump patch`: it takes the newest matching tag, the new one, and every other pin stays. Go on only if `hb diff` of the step 5 and step 9 builds shows no component, policy, check or archon change; then `hb validate`, `hb install`, `hb doctor` and the commit as in step 7.

**The two proofs.** Step 5 proves the move by path: both builds load the domain from its folder, so they record the same bases, and an unchanged digest means nothing was lost or added. Step 9 proves the move to the tag with `hb diff` before anything is installed. The by-path build drops the domain's pin from `hornbook.lock.json`, so step 9 resolves the new tag, while the domain's own base keeps its pin.

**Undo.** Each step prints its undo. Before step 7, `git checkout HEAD -- hornbook.json hornbook.lock.json` restores the project, and `git -C <folder> checkout HEAD -- hornbook.json` with the removal of the copied files restores the folder; step 3's build stays under `.hornbook/build/`, so bump past its id at the next build. Step 8 is undone with `git -C <folder> tag -d v<new version>` and `git -C <folder> reset --keep HEAD~1`; in the URL form only before its push, since after the push the undo is a new domain commit and tag, never a deleted tag. Step 9 is undone with the same `git checkout` as before step 7.

A domain named by a local folder (`git:<folder>@<range>`) or by a published URL with a local clone (`git:<url>@<range>`) is handled, and its range must admit the next patch version: an exact version, a `//` subpath, or a folder or remote that already holds tags newer than the pinned one are not.

### Licences in a release

Every built release carries `LICENSES.md`: Hornbook's own LICENSE text first, then the id, pin, licence id and upstream licence text of each component it copies from a git source. The texts also sit under `licenses/<component>/` in the release (the build looks in the component's root, then in its repository root), and activation copies the manifest to `.hornbook/LICENSES.md`, which `hb verify` reports like any owned file. Neither is part of the release content hash. A copied component with no licence file, or whose licence is not MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause or ISC, stops the build and names the component; to accept it anyway, put `licenseDecision` with your reason on its entry in `hornbook.json`, and the reason is written into `LICENSES.md`. A component that declares no `license` takes the one the builder detects (MIT or Apache-2.0 only), so declare any other id in the profile. `node src/licences.mjs` regenerates THIRD-PARTY-NOTICES.md in the Hornbook source.

For a short introduction and quickstart, see the [README](../../README.md).
