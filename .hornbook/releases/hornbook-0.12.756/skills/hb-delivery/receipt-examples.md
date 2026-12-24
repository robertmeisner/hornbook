# Receipt examples: reference only

Use supported workflows first. These examples are only for unavailable workflows or expressly authorized manual recovery, never the normal delivery route. Replace placeholders with actual evidence and actors; each reviewer must be independent. `--file` reads a JSON file; do not invent findings or decisions. `hb task record --example <type>` prints a starting payload for each type `record` writes (draft, grill, run, review, verify, adjudication, recheck, scope-change, checkpoint, resume, delegation, dependency-override), without a ledger, actor or file; `--out <file>` writes it to a file. The payload still needs the real evidence. Grill and task recheck bind the current task version automatically when `taskVersion` is omitted; confirm the version before recording. See [delivery stages](coordinator-playbook.md#refine-and-ready) for gates and [coordinator recovery](coordinator-playbook.md#recovery-refusal-checklist) for recovery.

## Grill

`grill.json`: `{ "findings": [{ "id": "G1", "severity": "blocker", "text": "<evidence and defect>" }] }`

A Grill of a repaired version names the earlier findings it checked and found resolved: `{ "findings": [], "rechecked": ["<receipt file>#<id>"] }`, each reference as `hb task findings <id> --subject task` prints it. A hand Grill or recheck by an independent reviewer clears only the should findings it names; blockers still need an adjudication, a PO answer, a groom round's reviewer or the reviewer's own words put in.

A reviewer of a task's text who knows the right wording gives it with the finding: `{ "id": "S1", "severity": "blocker", "section": "scope", "text": "<what is wrong>", "replace": [{ "old": "<words that stand there once>", "new": "<the right words>" }] }`. `hb task findings <id> --subject task` then prints the `hb task edit <id> --apply` command that puts them in, and that version needs no second check.

`hb task record APP-1 grill --file grill.json --as <independent-reviewer>`

## Review

`review.json`: `{ "base": "<batch-baseline>", "head": "<reviewed-head>", "findings": [] }`

On a claimed task, a reviewer who has read the task's whole change may leave `base` out: `hb task record` then fills in the batch baseline and names it in its answer.

`hb task record APP-1 review --file review.json --as <independent-reviewer>`

## Code recheck

`code.json`: `{ "subject": "code", "head": "<repaired-head>", "findings": [], "coverage": [{ "receipt": "<source-receipt>", "finding": "<finding-id>", "sourceHead": "<source-head>", "head": "<repaired-head>", "result": "resolved" }] }`

`sourceHead` is the head the source review or recheck attested, and each coverage entry's `head` is this recheck's head; an entry whose `head` differs from the receipt's is malformed. `hb task record` fills both from the actual receipts when an entry omits them.

`hb task record APP-1 recheck --file code.json --as <independent-reviewer>`

## Task recheck

`task.json`: `{ "subject": "task", "findings": [] }`

`hb task record APP-1 recheck --file task.json --as <independent-reviewer>`

## Verify

`verify.json`: `{ "integrated": "<integrated-commit>", "integration": "<target-branch>", "range": { "base": "<base>", "head": "<integrated-commit>" }, "reviewedHead": "<reviewed-head>", "checks": [{ "name": "<actual-check>", "exitCode": 0 }] }`

`hb task record APP-1 verify --file verify.json --as <coordinator>`

## Adjudication confirmation

The supported adjudication workflow produces the proposal; inspect its actual dispositions, reasons and evidence before confirming its displayed digest:

```sh
hb run hornbook-adjudicate --task APP-1 --as <coordinator>
hb run --check <run-id> --as <coordinator>
hb run --check <run-id> --as <coordinator> --digest <displayed-sha256>
```

If manual adjudication is expressly authorized, `decision.json` contains `{ "subject": "code", "dispositions": [{ "receipt": "<source-receipt>", "finding": "<finding-id>", "disposition": "accepted" }] }`; record the coordinator's actual judgment with `hb task record APP-1 adjudication --file decision.json --as <coordinator>`. A stale proposal needs a new workflow; never confirm an uninspected digest.
