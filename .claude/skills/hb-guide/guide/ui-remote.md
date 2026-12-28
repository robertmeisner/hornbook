# Hornbook guide: Watch remote backlogs

Use `hb ui --remote <URL>` to follow one or more backlogs from any folder. You need Git and read access to each backlog. You can include local projects in the same window.

## Open the page

Ask for the Git address of the repository that holds the `hb/backlog` branch (`refs/heads/hb/backlog`). If the team uses a [private workflow remote](getting-started.md#a-private-workflow-remote), use that store's address directly. The dashboard cannot discover it from the project repository.

Replace the example address with yours and run this in a terminal.

```sh
hb ui --remote https://git.example.org/team/work.git
```

Open the printed address on this computer. The dashboard listens on `127.0.0.1`, normally on port 3090. Add `--port 0` to let the system choose a free port. Leave the terminal running.

The dashboard downloads the backlog using your usual Git access rules. For HTTPS, sign in through your Git credential manager first. For SSH, make sure your key is available to your agent and the host is known. The background reader cannot answer prompts. Keep passwords, tokens, query strings and fragments out of addresses. Command lines can appear in shell history.

On Windows and Unix, the dashboard reads the downloaded revision locally with an empty global Git configuration. It ignores system Git settings and Git options from your environment. You don't need to change your settings. The List and task details come from the same revision.

You can also use SSH, including scp syntax, or a file URL for a local Git store. Use forward slashes and encode spaces as `%20` in file URLs. In the Windows example, replace `C:` with your drive and `...` with the folders leading to the store.

```sh
hb ui --remote ssh://git.example.org/team/work.git
hb ui --remote team-host:team/work.git
hb ui --port 0 --remote file:///srv/team%20work.git
hb ui --remote file:///C:/.../team%20work.git
```

## Switch between backlogs

Repeat either option to include more sources in the same window.

```sh
hb ui --remote team-host:west/shop.git --remote team-host:east/shop.git
hb ui --project ./shop --project ./lab --remote team-host:west/shop.git --remote team-host:east/shop.git
```

With only `--remote`, even an installed project in the current folder stays out. With neither option, `hb ui` uses the current project. Each `--project` names an installed local project and keeps its usual checks and workflow route.

- **One remote** opens the Tasks List. Choose a row to read the card, criteria and notes. The History pane is available only in a local project. From a checkout, you can [look up the original receipt](findings.md#weighing-findings). Use **Stable link** to return to the task on this dashboard. Keep the same repository address when restarting so the link keeps its key.
- **Several sources** open **All projects**. Under **Backlogs**, follow a name or use the **Project** menu. Each entry says Local or Remote and shows its read status. Short suffixes distinguish matching remote names.
- **One local project** opens [Live](ui-fun-mode.md). Its [Tasks](ui-tasks.md) view starts on Links. Live activity, counters, run details, artifacts and Metrics cover local projects only. A remote offers the List, task details and Help.

## Follow changes and recover

Leave the List visible. Each watched store is fetched at startup and checked every minute. The visible page checks for updates every 15 seconds, so a push appears after the next successful fetch and page update. All projects keeps all the backlogs in view. After five minutes without a look, a watch rests until you return.

- **Current** shows the last successful revision. History or branch warnings mean some evidence is missing. Records from a newer release may be left out of counts.
- **Unavailable** means the first read failed. **Stale** keeps the last successful revision on screen after a later failure. The dashboard retries while you look.
- If the warning persists, check the address, the branch and your Git access. In another terminal, run `git ls-remote --exit-code <URL> refs/heads/hb/backlog` with the same address. Resolve any sign-in there. If you need a different address, restart with the corrected command.

## Stop or start again

Choose **Turn off** in the footer and confirm, or press Ctrl+C in the terminal. Closing the tab alone leaves the server running. Each remote uses a temporary Git store that hb removes on normal shutdown. The viewer registers no remote as a local project, checks out no files, runs no code from the store and writes nothing back.

To start again, rerun your command. If you use the command shown by the dashboard, replace every `<URL>` with its original address. The page hides the addresses, including in a mixed dashboard's restart instructions.
