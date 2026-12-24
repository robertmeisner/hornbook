# Hornbook guide: Share a local run snapshot

Export recent runs from one Windows or WSL project as JSON without starting the dashboard. Refresh the file locally while keeping logs, paths and credentials on the owning system.

Run `hb ui` in the project root on its owning system, with
`HB_UI_SNAPSHOT_ID` set for that invocation only. Alternatively, pass one
`--project` directory. Use a different public key for each project on this
PC. Start with an ASCII letter or digit and use up to 64 letters, digits,
underscores or hyphens. Keep the key stable and free of private information.
Leave `HB_UI_SOURCES` unset. Without the snapshot variable, normal UI startup
applies.

Use a trusted local installation and a native checkout on Windows or WSL.
Keep each system's tools, settings, Archon homes and credentials there.
Share only the resulting JSON, in a private local folder outside all checkouts.
Do not run scripts across systems or point the command at a network share,
a WSL share from Windows or a mounted Windows checkout from WSL.

## Refresh safely

For example, from a WSL project, with a private destination already created
on this PC, run this single refresh every 30 seconds while monitoring.
Use one writer per key. A report counts as current for three
minutes, so a missed refresh or two does no harm; the
[dashboard](ui-run-sources.md#when-a-report-is-old-or-missing) names an older one.

```sh
(
  set -eu
  umask 077
  dir=/mnt/c/local-snapshots
  tmp=$(mktemp "$dir/.shop-wsl.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  HB_UI_SNAPSHOT_ID=shop-wsl hb ui >"$tmp"
  mv -f -- "$tmp" "$dir/shop-wsl.json"
)
```

On Windows use PowerShell 7.4 or newer for byte-preserving native redirection.
Run this block from the Windows project with the same refresh interval.

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $dest = Join-Path $env:SystemDrive 'local-snapshots\shop-win.json'
  $tmp = "$dest.$([guid]::NewGuid()).tmp"
  $old = $env:HB_UI_SNAPSHOT_ID
  try {
    $env:HB_UI_SNAPSHOT_ID = 'shop-win'
    hb ui > $tmp
    if ($LASTEXITCODE -ne 0) { throw 'Snapshot failed' }
    [IO.File]::Move($tmp, $dest, $true)
  } finally {
    $env:HB_UI_SNAPSHOT_ID = $old
    [IO.File]::Delete($tmp)
  }
}
```

Both examples replace the previous file by renaming a completed file in
the same directory. Use a filesystem that supports atomic replacement.
A failed export leaves the previous observation in place. Check its time
before relying on it. No listener or dashboard is needed.

## JSON version 1

Success writes one UTF-8 JSON object and a newline to stdout, then exits
with code zero. Invalid selection or an inaccessible journal produces a
generic error on stderr and a nonzero exit. Never merge stderr into the file.

| Field | Meaning |
| --- | --- |
| `version` | Number 1 |
| `system` | Detected `windows` or `wsl` |
| `project` | Operator-assigned key |
| `observedAt` | UTC ISO timestamp with milliseconds |
| `warnings` | Empty array or `["journal-damage"]` when damaged entries were skipped |
| `runs` | Up to 100 attempts, newest event first |

Each entry has opaque `run` and `attempt` identifiers (64 lowercase hex
digits each), a UTC event timestamp `at` in the same format as `observedAt`,
and `status`. Identify an attempt by system, project, run and attempt together.
A validated task ID such as `DH-1` and a recognized Hornbook workflow name
may appear as `task` and `workflow`. No titles, commands or logs are included.

The last verdict recorded with a time wins for each attempt. An attempt somebody
cancelled is reported as `cancelled` whatever its verdict, as the journal or its
run record tells it. Recognized
verdicts are `passed`, `blocked`, `failed`, `cancelled`, `continued`,
`interrupted`, `launch-failed` and `paused`. For the latest launch without
such a verdict, only a fresh owner database record matching the run and
checkout can report `running`, `pending`, `queued` or `paused`. Its event time
remains the launch time.

Hornbook records a pause without a time, because the run has not ended. When
the same attempt has an earlier launch with a time, a verdict without one is
skipped without a warning and the attempt keeps the status described above. It
reads `paused` only while the owner database says so. A pause recorded with a
time stays `paused` unless that database shows running, pending or queued work.

The `journal-damage` warning means that an entry could not be read or was
malformed, such as a verdict with neither a time nor an earlier launch with
one. The export never changes the journal.

The exporter reads status and workflow origin from the owning engine's
local SQLite database in read-only mode. It never starts Archon. A launch
without a verdict stays `unknown` if its home is unconfirmed, SQLite is
unavailable or the database cannot be read. Unrecognized verdicts also
give `unknown`. A new observation does not imply progress.
