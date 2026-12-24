# Hornbook guide: checking new reports in a lane

A project can let a lane that only adds reports use the full test pass of its exact starting commit. The lane still checks the new head and shows which work it reused.

## Enable the exception

The default is off. Add this member to the project's existing [check tiers](checks.md#check-tiers), then build and activate the release. The lane reads the active release's policy. A candidate cannot opt itself in.

```json
{
  "reportOnly": {
    "directory": "docs/investigations",
    "checks": {
      "guide": "npm test -- test/guide-links.test.mjs",
      "bun": "npm test -- test/bun-files.test.mjs"
    }
  }
}
```

Choose one literal repository-relative directory and a nonempty map of named commands. Use slash-separated directory names starting with a letter, digit, underscore or hyphen and containing only those characters and dots. No patterns apply. The example is Hornbook's policy. Its commands protect guide links and the existing Bun report. They do not validate the contents of every new report.

## What qualifies

The complete Git difference from the current integration tip to the lane head must consist entirely of one or more new regular files (mode `100644`) directly in that directory. Each filename must have a stem and end in lowercase `.md`, with no backslash or control characters. Empty changes, subdirectories, edits, renames, deletions, executable files, symlinks and mixed changes take the ordinary path.

Exactly one locally retained landed lane on the same route and integration branch must have pushed that starting commit and passed the full checks there. The release, tier definitions, commands, setup, runtime, platform, architecture and time limit must match. Hornbook checks the saved records and log digests. A quick or changed command can supply a full check only with its genuine whole-suite marker and an unchanged, nonempty list of passing results. A focused report pass cannot supply another base. A second consecutive report lane therefore needs ordinary checks.

## Read the evidence

One line says whether a lane gets the short or the full checks, and the first reason:

```text
checks to run: full, because src/app.mjs is not a new report
```

Short means setup, the required individual tests, the quick checks and the report commands. Full means the ordinary lane checks. The line only explains the choice. It changes no check.

- **Before you wait.** `hb lane prep`, `hb lane refresh` and `hb lane split` print it just above the lane head. This is a forecast.
- **While the checks run and after the landing.** `hb lane check` decides again and saves that decision before its first command. This one counts. `hb lane status` shows it from then on, also for the last closed lane, and `--json` carries it as `selection` (`checks`, `reason`, `head`, `release`), or `last.selection` with no open lane. A lane head that already passed keeps its saved decision.
- **No check ran.** A lane of [one unchanged task](parallel.md#integrating-several-tasks-in-one-batch) can stand on the passed checks of its build. The line then reads `no check ran: the passed checks of build <run> at <commit> are used, because the lane holds exactly its reviewed files`, and the saved decision has `checks: reused`. The lane ran no full checks itself, so it cannot serve as the full pass a later report-only lane starts from: that lane runs the full checks.
- **Not decided.** No decision was saved for this lane head, for example because an older hb recorded the landing.

A full line names the first of these causes that applies:

| The line says | What it means |
| --- | --- |
| the active release has no short route | The release sets no `reportOnly`, or its setup, time limit or full checks cannot support it. |
| the integration branch is no longer at the lane's start, or cannot be read | Another change landed first, or the remote did not answer. For a moved branch, `hb lane refresh` rebuilds the lane. |
| an earlier short pass no longer holds, or an earlier short check stopped | Saved evidence of this lane changed, its quick pass could not be proven, or its setup failed. |
| the lane changes no file, or a named file is not a new report | The named file is the first that does not qualify under [What qualifies](#what-qualifies). |
| the starting commit has no usable full pass | No landed lane pushed it (a release activation, for example), another release or check policy checked it, it landed on a short pass itself, it used its build's checks and ran none itself, or its saved evidence is incomplete or no longer matches. |
| deciding failed | An unexpected error, named in the line. The full checks run. |

Run `hb lane check` as usual. Setup, admission, required individual tests and quick checks still apply. The report commands then replace the changed and full stages. Look for the base lane, commit and release followed by the fresh commands in the output or `hb lane status`. The lane result and each task's existing verify receipt store that reference in `reportBase`. The result's `records` and the receipt's `checks` contain the fresh checks with their setup. They claim no full run on the new head.

Missing or uncertain evidence sends the initial check through the ordinary tiers. A repeat check revalidates the range and both passes before reuse. Missing or incomplete coverage of a quick test plan stops the check before the readers run. Hornbook checks the saved plan and results against their original digests on reuse and before push. A failed reader stops the check. Landing requires valid evidence again before push, along with the usual permissions, review and [privacy checks](landing-privacy.md). If evidence changed, run `hb lane check` again. Standalone integration, release checks and hosted verification keep their usual requirements.
