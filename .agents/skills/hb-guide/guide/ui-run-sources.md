# Hornbook guide: Find runs by machine

Open **All projects → Combined runs** to compare Windows and WSL activity
without opening the source projects. Use **All projects** to return to
your local Tasks and Workflows on the same dashboard.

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

## See them on the overview

The project table on **All projects** also says how many runs each connected project has in progress and links to them here ([details](ui-overview.md#projects-on-your-other-system)).

When a project is open on this dashboard and also reports from its other system, use its key from the dashboard address (`shop` in `/p/shop/overview`) as the report's project key, with a hyphen for any dot. Its runs then join that project's row. Upper and lower case do not matter. Under any other key it gets a row of its own.

## Compare runs

Choose **Machine** → **Studio** and press **Filter** for both systems.
**Clear filters**, then choose **System** → **windows** for both machines.
Add **Project** → **shop-win** and **Machine** → **Café Nord** for just
the second Windows machine. Identical run and attempt IDs stay separate.

Rows sort by event time, newest first. **Observed (UTC)** tells you when
the exporter checked status. The visible page refreshes every 15 seconds.
Only observations up to 60 seconds old can show current activity.
**Unknown** means activity could not be confirmed. A journal warning
means the exporter skipped damaged entries. Missing attempts show their
last seen status as stale.

If a report disappears, is invalid, comes from the future or goes backwards
in time, the source shows as unavailable. Its rows remain stale until a
newer valid observation includes them. History lasts only while this
dashboard process runs.
