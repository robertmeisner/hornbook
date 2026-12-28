---
name: hb-review
description: "Required: load this skill whenever you act as reviewer in a project that uses the Hornbook harness (hb), and read it again after every hb update. Review a change you did not build in a project that uses the Hornbook backlog. Covers what an independent reviewer is asked (defects only), the questions to ask for each kind of change, and how to record the review. Load it when you are asked to review, grill or recheck a task or its code, and before you record a review receipt."
---

# Reviewing a change you did not build

Use your own `--as` name. If a counted claim or run names you as claimant or implementer, `hb task record` saves your review and warns on stderr that it cannot count as independent.

## What you are asked

- **Defects only.** Something that is wrong, breaks, loses or leaks data, lets the wrong thing through or stops the right thing. A blocker is a defect that the task's acceptance criteria or a normal supported use reaches, one that weakens the tests guarding the change, or one that loses data, breaks security or breaks the build. Not style, not a design you would prefer, not work the task did not ask for.
- **Each finding** has an id, a severity and a text: `blocker` (must not land), `should` (a real defect the coordinator weighs) or `nit` (cosmetic; usually leave it out). A defect that only a rare case reaches — a platform or route the project does not test, a corrupted or partial repository, or an unusual input nobody reported — is a `should` finding with a proposed follow-up title, not a `blocker`; data loss, security loss and a broken build still block. The text names the file and line and the evidence: the input or the order of steps that shows the defect.
- **The task's own change only.** Read `git diff origin/<integration>...origin/hb/task/<id>` (on a private workflow route, the refs `hb task next-step <id>` names), and `git show --remerge-diff <merge>` for each merge the task branch made since the batch baseline that `hb task status <id>` prints. What the integration branch already had never blocks and is not searched for faults; a real fault met there is a `should` finding whose text begins `older than this change:`, unless the change worsens or newly reaches it.
- **What the project protects.** Where its instruction file lists that and what it never does, weigh each finding about security, privacy or protection against the lists: what they name as no worry is no blocker. Lost data, a leaked secret and a broken build still block, whatever the lists say.
- **Project shape.** Each unit of work sits in its own file, as the `hb-project-shape` skill says; a break is a `should` finding, a `blocker` only when it causes a defect.

## The questions, by kind of change

17 of 21 independent reviews of hb found a real defect. Ask all of each kind the change touches.

- **Every change**
  - [ ] Where does an agent meet each new rule or command of this change? A rule reachable only by reading a guide is a finding.
- **Code that pushes, writes or records evidence**
  - [ ] Is every path that writes checked for authority before it writes?
  - [ ] What does a second run of the same command do after a crash between two of its steps?
  - [ ] Can what was checked change between the check and its use?
- **Gates and stop conditions**
  - [ ] What else satisfies the condition by accident: any note, a retried step, a stale file?
  - [ ] What happens when the evidence cannot be read?
- **Rules that drop, expire or settle something**
  - [ ] In which order of events does it disappear by silence, with nobody deciding?
- **Limits and guards**
  - [ ] What is refused that must proceed?
  - [ ] What proceeds that must be refused?
- **Anything published** (a push, an issue, a message, a page)
  - [ ] Every place the private text can reach: files, history, commit messages, the ledger, logs.
- **A file people look at** (a picture, mockup, rendered page, PDF or other document, video)
  - [ ] Did you open the file itself and judge it against the task's criteria, not only its diff? Picture or PDF page: the host's file viewer (in Claude Code, Read shows a picture or a PDF page). Video: still frames from hb-frames, the read-guard plugin's command. Page: a browser at the widths and themes the task names. Moving page or animation: several pictures over the movement, compared for flicker, what stands still and what stays too long; a still one needs one picture only per width and theme.
- **Tests** (these questions apply to code and tests)
  - [ ] Does an existing test already catch what a new case or file catches? Name it in a `should` finding.
  - [ ] Were tests joined or replaced? Accept it when a commit message names, for each check that went, a fault and the test line that still catches it, and the line you doubt most holds when tried in a scratch copy. Otherwise it is a weakened test, a `blocker`; a missing line is a `should` finding if the named test plainly asserts the same.
  - [ ] Would this test fail if the rule it covers were removed? Use `hb-testing` to weigh each costly test’s distinct failure against added time and disk writes within project budgets. Separate measurements from estimates.

## Recording it

```sh
hb task record --example review --out review.json     # the file's shape
hb task record <id> review --file review.json --as <you>
```

`head` is the commit you read. Leave `base` out only if you read the task's whole change: hb fills in the batch baseline, which can differ from the start of your diff.

## Worked example

APP-3 adds a retry to `hb deliver`. Its status names the batch baseline `4f1c...`, the `base` below; the head of `origin/hb/task/APP-3` is `9a7e...`. The change pushes and then writes a journal line. The question about a crash between two steps finds the defect. `review.json`:

```json
{ "base": "4f1c...", "head": "9a7e...", "findings": [
  { "id": "F1", "severity": "blocker", "text": "src/deliver.mjs:212 pushes before the journal records the attempt; a crash between them makes a rerun push a second time. Record first, push second, and test a rerun after the push." } ] }
```

`hb task record APP-3 review --file review.json --as claude:reviewer-1` prints these lines before the next step.

```text
recorded review for APP-3
receipt: receipts/APP-3/20261228T095323249Z-review-c9a4a021.json
```

Pass the path after `receipt:` and the finding ID `F1` to the coordinator. With `--json`, read the path from `receipt`.

## Refusals and gates you will meet

- If `hb task status` says **`review by an implementer`**, ask an independent reviewer to read and record the same range under their own name.
- **`no review covering the batch from <baseline>`**: your `base` is not the batch baseline the status prints, or the head moved. Once you have read the whole change up to the current head, record it without `base`.
- **`invalid review receipt: ...`**: the file lacks `head` or `findings`, or `base` on an unclaimed task; see `hb task record --example review`.
- **A recheck** of a repaired task version or code head (or of a lane merge whose patch differs) is recorded by a reviewer who did not build it, with `hb run hornbook-recheck --task <id> --subject task|code [--head <sha>] --as <you>` or `hb task record <id> recheck --file recheck.json --as <you>` (`hb task record --example recheck` prints the file; a code recheck names `"subject": "code"` and the `head`). If you know the right words for a task's text, add `"replace": [{ "old": "...", "new": "..." }]` to the finding, each `old` standing once in its `section`: once put in, they need no second check.
