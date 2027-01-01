# Hornbook guide: checking new reports and corrected documents in a lane

A project can let a lane that only adds reports, or only corrects documents the project lists, use the full test pass of its exact starting commit. The lane still checks the new head and shows which work it reused.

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

### Switch on document edits

Add `edits` to let corrections of existing documents take the same short route:

```json
{
  "reportOnly": {
    "edits": ["CHANGELOG.md", "docs/release-log"],
    "checks": {
      "docs": "npm run test:changed"
    }
  }
}
```

`edits` is a nonempty list of paths under the same path rules as `directory`. Each names one document, or a folder whose direct `.md` files count. A listed path cannot hold a space or a letter outside a-z, but a file with such a name counts when its folder is listed. Set `directory`, `edits` or both. `checks` is always required.

Each command in `checks` gets the batch's starting commit in `HB_CHANGED_BASE`, so your command for changed files can be the short check. It gets no `HB_CHANGED_WHOLE_SUITE`.

**What you take on.** Only the quick checks and the named commands run before the landing. A test that reads a document and is not among them first fails at the next full check.

**What not to list.** Leave out prompts, templates, instructions for agents kept under other names, and any text the program reads, unless a named check covers it.

**When to set it.** Wait until every computer that works on the project has an hb that knows `edits`. An older hb refuses the setting.

## What qualifies

Every file in the complete Git difference from the current integration tip to the lane head must be one of these:

- **A new report:** a new regular file (mode `100644`) directly in `directory`.
- **An edited document,** only with `edits`: an existing regular file (mode `100644` before and after) that is listed or lies directly in a listed folder.

Each filename must have a stem and end in lowercase `.md`, with no backslash or control characters. An empty change, or one other file in the batch, takes the ordinary path. So do files in subfolders, renames, deletions, executable files and symlinks, a new document outside `directory`, and any edit when `edits` is not set.

With `edits` set, files with the usual names for agent instructions never qualify, neither as an edit nor as a new report, even when listed. These are `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md` and `SKILL.md`, and anything below a folder named `skills`, `agents`, `commands` or `policy`, in any letter case. Such a folder can also hold ordinary documents; they get the full checks too.

Exactly one locally retained landed lane on the same route and integration branch must have pushed that starting commit and passed the full checks there. The release, tier definitions, commands, setup, runtime, platform, architecture, time limit and [host environment omissions](checks.md#offline-landing-checks) must match. The same omission map applies to fresh quick checks and report readers by name. Hornbook checks the saved records and log digests. A quick or changed command can supply a full check only with its genuine whole-suite marker and an unchanged, nonempty list of passing results. A short pass cannot supply another base, so a second consecutive lane of reports or document edits needs the ordinary checks. So does the first lane after a release activation.

## Read the evidence

One line says whether a lane gets the short or the full checks, and the first reason:

```text
checks to run: full, because src/app.mjs is not a new report
```

Short means setup, the required individual tests, the quick checks and the commands named in `checks`. Full means the ordinary lane checks. The line only explains the choice. It changes no check.

The short checks pass only without a failed file. A file that a command [lists as failed](checks.md#accept-a-known-failure) stops the landing whatever exit code the command ends with, even when the file passes alone. On Linux a file that fails while the command still runs also runs alone meanwhile; `hb lane check` names each one with its result and output. That tells you whether the file is unsteady, and searches no task.

- **Before you wait.** `hb lane prep`, `hb lane refresh` and `hb lane split` print it just above the lane head. This is a forecast.
- **While the checks run and after the landing.** `hb lane check` decides again and saves that decision before its first command. This one counts. `hb lane status` shows it from then on, also for the last closed lane, and `--json` carries it as `selection` (`checks`, `reason`, `head`, `release`), or `last.selection` with no open lane. A lane head that already passed keeps its saved decision.
- **No check ran.** A lane of [one unchanged task](parallel.md#integrating-several-tasks-in-one-batch) can stand on the passed checks of its build only if no full check requires host omissions. The line then reads `no check ran: the passed checks of build <run> at <commit> are used, because the lane holds exactly its reviewed files`, and the saved decision has `checks: reused`. The lane ran no full checks itself, so it cannot serve as the full pass a later short lane starts from: that lane runs the full checks.
- **Not decided.** No decision was saved for this lane head, for example because an older hb recorded the landing.

A full line names the first of these causes that applies:

| The line says | What it means |
| --- | --- |
| the active release has no short route | The release sets no `reportOnly`, or its setup, time limit or full checks cannot support it. |
| the integration branch is no longer at the lane's start, or cannot be read | Another change landed first, or the remote did not answer. For a moved branch, `hb lane refresh` rebuilds the lane. |
| an earlier short pass no longer holds, or an earlier short check stopped | Saved evidence of this lane changed, its quick pass could not be proven, or its setup failed. |
| the lane changes no file, or a named file is not a new report | The named file is the first that does not qualify under [What qualifies](#what-qualifies). |
| a named file is neither a listed document nor a new report | `edits` is set, but neither the file nor its folder is listed. |
| a named file is in a subfolder of a listed folder | Only files directly in a listed folder count. List the subfolder too if its documents should. |
| a named file is new, deleted, not named like a document, or is or was executable or not a regular file | The path is listed, but only an edit of an existing, regular `.md` file counts. A renamed document reads as deleted and new. |
| a named file has a usual name for agent instructions, or is below a folder with such a name | The name or the folder is the reason, whatever the file holds. Listing it changes nothing. |
| the starting commit has no usable full pass | No landed lane pushed it (a release activation, for example), another release or check policy checked it, it landed on a short pass itself, it used its build's checks and ran none itself, or its saved evidence is incomplete or no longer matches. |
| deciding failed | An unexpected error, named in the line. The full checks run. |

Run `hb lane check` as usual. Setup, admission, required individual tests and quick checks still apply. The commands named in `checks` then replace the changed and full stages. Look for the base lane, commit and release followed by the fresh commands in the output or `hb lane status`. The lane result and each task's existing verify receipt store that reference in `reportBase`. The result's `records` and the receipt's `checks` contain the fresh checks with their setup. They claim no full run on the new head.

Missing or uncertain evidence sends the initial check through the ordinary tiers. A repeat check revalidates the range and both passes before reuse. Missing or incomplete coverage of a quick test plan stops the check before the readers run. Hornbook checks the saved plan and results against their original digests on reuse and before push. A failed reader stops the check. Landing requires valid evidence again before push, along with the usual permissions, review and [privacy checks](landing-privacy.md). If evidence changed, run `hb lane check` again. Standalone integration, release checks and hosted verification keep their usual requirements.
