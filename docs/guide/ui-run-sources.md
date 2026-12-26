# Hornbook guide: Find runs by machine

Choose **All projects**, then **Workflows** in the menu, to open **Runs on
all systems**: what runs now in every project on Windows and WSL, then what
ran earlier. The page exists once you connect the reports of those projects.

## Set up the reports

Follow [Share a local run snapshot](ui-run-snapshot.md) on each owning
system. Refresh each file locally every 30 seconds. Keep the two exporters
separate from the dashboard and leave `HB_UI_SOURCES` unset for exports.
The dashboard reads only local files. It does not move reports between
machines or access network shares.

Save this JSON as `sources.json` in the private folder containing the
reports. The first two entries use the export guide's filenames. The third
assumes a separate Windows report is already available locally.

```json
[
  {"machine":"Studio","system":"windows","project":"shop-win","file":"shop-win.json"},
  {"machine":"Studio","system":"wsl","project":"shop-wsl","file":"shop-wsl.json"},
  {"machine":"Café Nord","system":"windows","project":"shop-win","file":"cafe-win.json"}
]
```

Choose a public nickname, such as Laptop A, with up to 64 characters.
Start with a letter or digit and use letters, accents, digits, single
internal spaces, hyphens or underscores. No computer name is detected.
Match each system and project key exactly to its report. Use each file and
each combination of machine, system and project only once. Relative files
resolve from the manifest folder. Use up to 32 sources and regular local
files of at most 128 KiB each, including the manifest.

From your usual local project in WSL, with `HB_UI_SNAPSHOT_ID` unset, run

```sh
HB_UI_SOURCES=/mnt/c/local-snapshots/sources.json hb ui
```

On Windows, start from your local project in PowerShell instead.

```powershell
$env:HB_UI_SOURCES = Join-Path $env:SystemDrive 'local-snapshots\sources.json'
try { hb ui } finally { Remove-Item Env:HB_UI_SOURCES }
```

Use the usual `--project` options for local projects only. Restart the
dashboard after changing the manifest. Leave both variables unset for
ordinary local use.

<a id="see-them-on-the-overview"></a>

## See them in Live

**Projects** on [Live](ui-fun-mode.md#compare-your-projects) with all projects also says how many runs each connected project has in progress and links to them here.

- **In the row of a project shown here** stand the runs of its other system and the age of the report, such as `1 on Windows 12 s ago`. When two machines report the same system, their nicknames tell them apart, as in `1 on Windows (Studio)`. A report of the system the dashboard itself runs on adds nothing there.
- **A connected project that is not shown here** has a row of its own, with only its report, since a report holds nothing but runs.
- **With one project shown**, the same words stand under **Agents at work**.
- **Which runs count:** running, pending and queued ones. Paused runs stand only on the page described below.
- **An old or missing report** never gives a number: it reads `Windows report outdated` after three minutes, or `Windows report missing`. If the list of sources itself cannot be used, one line says so.

When a project is open on this dashboard and also reports from its other system, use its key from the dashboard address (`shop` in `/p/shop/live`) as the report's project key, with a hyphen for any dot. Its runs then join that project's row. Upper and lower case do not matter. Under any other key it gets a row of its own.

## Read the page

**Running now** comes first. It holds only runs that a current report says are running, pending, queued or paused. The counter in the top bar shows the same runs, with paused ones counted apart, and leads to this list.

**Earlier runs** holds all the others, newest first, 25 on a page with **Previous** and **Next**.

Each row gives the task, project, workflow, state, time and system. A column that would say the same in every row is left out, and the machine's nickname appears only when several machines report. `No result` means the run started but no result was recorded. `Not started` means its start failed. `Cancelled` means that somebody stopped the run, by the same rule as on Workflows; a system on an older release still reports such a run by its verdict. The title of the task stands with its number when the project is open on this dashboard and its task list has been read; the page never waits for it.

- Select the workflow to open the run. This works when the run was made in a project this dashboard shows, whatever key its report uses.
- Select the task to open it. This also works for a project shown here under the same name as in the report.
- A row in plain text belongs to a project this dashboard does not show. Open it on its own system.

## Find a run

Open **Find a task or filter the runs**. Type a task number, such as `DH-12` or just `12`, and press **Filter**. Or choose a state, project, system or machine. Only choices that occur in the reports are offered. **Failed** covers blocked and failed runs and failed starts, and a cancelled run is under **Other**. **Clear filters** shows everything again.

## When a report is old or missing

A report counts as current for three minutes. After that, a line above the lists names the project, its system and the age of the report. A missing or unreadable report is named the same way. Its unfinished runs then read `Last seen running` under Earlier runs and are not counted.

1. On the system named in the line, check that the job that writes the report still runs.
2. Check that the file is where `sources.json` says it is.
3. Wait for the next report. The page updates every 15 seconds and the line goes away by itself.

A report whose time lies in the future or before the last one is treated as unusable too. Earlier runs that have left the newest 100 of a report stay on the page only while this dashboard runs.

Two quiet lines can stand below the lists. One says that damaged entries were skipped in a project's run history. Open that project's **Workflows**: without a note there, nothing needs doing. The other names a project of this dashboard whose runs no connected report holds. Add its report to `sources.json` to see them here.
