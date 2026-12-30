# Hornbook guide: Open a project by its address

Use `hb ui --remote <URL>` to see a project whose work happens on another computer. You get the same menu and pages as for a project in a folder of yours. You need Git and read access to the repository, and you can show such projects beside your local ones.

The project comes without a copy of its code when the Git server offers partial downloads, as GitHub does. From another server the code comes along in the download.

## Open the page

Ask for the Git address of the repository that holds the `hb/backlog` branch (`refs/heads/hb/backlog`). If the team uses a [private workflow remote](getting-started.md#a-private-workflow-remote), use that store's address directly. hb cannot find it out from the address of the code.

Replace the example address with yours and run this in a terminal.

```sh
hb ui --remote https://git.example.org/team/work.git
```

Open the printed address on this computer. The page listens on `127.0.0.1`, normally on port 3090. Add `--port 0` to let the system choose a free port. Leave the terminal running.

hb downloads with your usual Git access. For HTTPS, sign in through your Git credential manager first. For SSH, make sure your key is available to your agent and the host is known. A reading in the background cannot ask you anything. Keep passwords, tokens, query strings and fragments out of addresses, as command lines can appear in shell history.

You can also use SSH, including scp syntax, or a file URL for a Git store on this computer. Use forward slashes and encode spaces as `%20` in file URLs. In the Windows example, replace `C:` with your drive and `...` with the folders leading to the store.

```sh
hb ui --remote ssh://git.example.org/team/work.git
hb ui --remote team-host:team/work.git
hb ui --port 0 --remote file:///srv/team%20work.git
hb ui --remote file:///C:/.../team%20work.git
```

## Several projects

Repeat either option to show more projects in the same window.

```sh
hb ui --remote team-host:west/shop.git --remote team-host:east/shop.git
hb ui --project ./shop --project ./lab --remote team-host:west/shop.git
```

- All of them stand in the one Project list, and All projects shows [Live](ui-fun-mode.md) of every one together.
- With only `--remote`, even an installed project in the current folder stays out. With neither option, `hb ui` shows the current project.
- A project that you name by its folder and by the address its backlog is read from stands in the list once, as the folder. The address must be the same: an SSH and an HTTPS address of one repository count as two.
- Keep the same address when you restart, so that links to its pages stay valid.

## What the pages show

The first start brings the newest state of the backlog and shows the tasks. The recorded runs and the documents follow and appear by themselves.

- **Tasks, Decisions and Improvements** come from the backlog: every layout of Tasks, each task with its history, and the stage of each task.
- **Workflows and Metrics** show the runs that the backlog recorded, on whichever computer they ran: start, end, result, tokens and cost. A value that was not recorded is named so. Runs that ended before 20 December 2026 hold no start. Metrics counts the recorded runs of the days you choose; figures that need the whole history of the backlog are named as not known.
- **Documents** shows the documents of the default branch. In a repository without code, it shows the copies that the backlog holds, and says so.
- **Live** shows the tasks, [what is being built](ui-fun-mode.md#what-another-computer-builds) with who took it and when, the recorded builds of the last day and its [3D worlds](ui-fun-mode.md). A world that the project brings itself is not offered, as nothing of such a project runs here.

Such a project is always in [remote mode](ui-fun-mode.md#what-it-shows). What only the computer that runs it knows is named as not known, in its place: the step of a run, logs, load, setup, the suggestions that runs left, and landings, also past ones. A landed task shows through its stage. A task shows as being built from the moment somebody takes it, also when that is on this computer, until the backlog records the end of the build or [nothing was heard for more than six hours](ui-fun-mode.md#what-another-computer-builds); the run itself then stands under Workflows, and a failed one also under **Look here first** in Live.

You cannot start or change anything from these pages. hb writes nothing to the backlog or the repository, checks out no file and runs no code of the project.

## How fresh a page is

Live, Workflows and Metrics say how old the reading is. While nothing is being built, the mark `runs not known` in the top bar says it on every page of the project when you point at it. From two minutes on the top bar shows the age, as `Backlog 12 min old`. hb reads again about once a minute while somebody looks, and a page updates itself. After five minutes without a look, the readings rest until you return.

When a reading fails, the same places name it and the pages keep the last state. When the first reading fails, the page says that the backlog cannot be read, and hb goes on trying each minute; other projects do not wait for it. If it keeps failing, check the address, the branch and your Git access. In another terminal, run `git ls-remote --exit-code <URL> refs/heads/hb/backlog` with the same address, and sign in there if Git asks. If you need a different address, restart with the corrected command.

## What stays on this computer

hb keeps what it fetched in a folder of its own, `.hornbook-remotes` in your home folder, with one folder for each address, named by a code. The address itself is not in it, nor on any page or in a message, and on Linux and macOS only your user can open the folder.

The folder stays after `hb ui` ends, so the next start shows the last state within seconds. A backlog of 3,000 tasks takes about 60 MB for what is fetched and up to about 450 MB together with what hb keeps to read it fast. You can delete it while no `hb ui` runs; the next start fetches again what it needs.

## Stop or start again

Choose **Turn off** in the footer and confirm, or press Ctrl+C in the terminal. Closing the tab alone leaves the page running.

To start again, rerun your command. If you use the command that the page shows, replace every `<URL>` with its address, as the page does not show addresses.
