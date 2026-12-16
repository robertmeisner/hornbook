# Hornbook guide: reading what a launch printed

A program that starts runs with `hb run <workflow>` passes `--json` and reads `status` to tell a started run from a launch that started nothing, without matching hb's sentences.

People read the plain output; a host monitor, a wrapper script or another tool that starts runs should read the JSON form, which keeps its shape when hb adds a new reason to start nothing.

## The three outcomes

With `--json`, a launch ends in one of three ways:

1. **A run started.** Exit 0, and standard output holds one JSON object with a `run` key (the run id), with `workflow`, `status`, `log` and the `wait` command beside it. The same object is printed without `--json`.

   ```
   { "run": "<run-id>", "workflow": "hornbook-task", "status": "running", "wait": "hb run --wait <run-id> --as claude:coordinator", ...more keys }
   ```

2. **Nothing launched, because there is no work.** Exit 0, no Archon run, nothing recorded, and standard output holds one JSON object with exactly these keys:

   ```json
   { "status": "no-work", "verdict": "no-work", "problems": [], "recorded": null, "message": "DH-1 no longer waits for a groom: it is READY; nothing launched" }
   ```

   Without `--json`, standard output holds only the `message` sentence on one line. Today this answer comes from a groom the pump starts on a task that no longer waits for one ([the late check](pump-groom-late-check.md)), an adjudication with no open material findings, and a recheck with nothing to recheck ([workflows](../workflows.md)).

3. **Refused or deferred.** A non-zero exit and the reason on standard error. A deferred launch says `hb: launch deferred: <reason>` and can be retried later.

## What a program matches

- Match `status === "no-work"` and the presence of `run`; nothing else.
- The `message` sentence is written for people. Its wording may change, and new reasons to start nothing may be added, so a program never matches it; it may show or log it.
- A non-zero exit means no run was confirmed, not that none started: when the reason on standard error says `the run may have started`, the launch spawned Archon but could not confirm the run. Check it with the `hb run --wait <run-id>` command that line names (or `hb run --check <run-id>`) before starting the same task again.

## What stays as it is

- Without `--json`, a no-work launch prints only its sentence, as existing scripts read it; hb's own pump passes `--json` and reads `status`, and hands programs built on it [three start results](pump-start-result.md).
- `hb run --preflight`, `hb deliver` and the refusal texts keep their own output.
