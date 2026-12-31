# Hornbook guide: A declined task's next groom

When a product owner declines a groomed version of a task, the next groom's drafter is given the text of the decline as a binding instruction, and the groom's reviewers check the new draft against them.

A decline refuses one version of a task's text: the task stays open and is groomed again. Before this, the new draft never saw why the version was declined, so it could bring back exactly what the product owner refused. Now that text travels with the task into its next groom.

## Which declines count

`hb task show <id> --json` carries a `declines` list, newest first, when the task has declines that no later approval answered:

- every decline the PO or a recorded PO delegate gave after the task's last approval by the PO or a delegate (of any version), or every such decline when the task was never approved;
- each entry has the declined `version`, the time `at` and the `words`: for `hb task ready <id> --decline --channel "<words>"` the channel text, and for the chat form (`--person human:<name> --words "<their words>" --source "<where and when>"`) the person's words, with `person` and `source` beside them. Where the project keeps no quotations, the chat form takes `--summary` and the entry holds `summary` in place of `words`.

The key is absent when there is no such decline. The text output of `hb task show` is unchanged, and nothing new is written to the ledger: the list is read from the existing PO decisions.

## What the groom does with them

- The context pack (`context-pack.md`), which the drafter reads first, opens with a `## Product owner declines` section before its matching files. It says the new version must follow what is quoted there and must not bring back what a decline refused, and quotes each decline in full, newest first, with its version (first 12 characters), its date, and the person and source when given. A summary is marked as one: it binds the same way, but it is the recorder's account and not the person's words. Without a decline the pack is unchanged.
- The drafter treats that section as binding, like a product owner's answer to a finding, within the task's binding restrictions and existing authority: the text of a decline never grants a permission, spend or publication. A decline that conflicts with task text written after it becomes a `material:` question for the PO.
- Both reviewers (`grill-structure` and `grill-risk`) report as a blocker any part of the new draft that keeps what a decline refused, citing the decline's version and date.

## What it leaves alone

How `hb task ready --decline` records a decline and what it requires, the pump's automatic re-groom after a decline, and READY approval and its gates stay as they are. The text of a decline is not copied into the task's Implementation Notes. A groom that started on an earlier release keeps that release's pack and prompts.
