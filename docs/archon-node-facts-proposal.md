# DH-193 evidence: Archon issue #5408 — node model, duration, tokens and cost in the run view

Evidence for the upstream proposal filed from DH-193. It records the published issue and the approval and
scope adjustment in the task ledger, then verifies what the Archon console already displays and what the
issue asks to add. All checks were read-only: no comment, edit, label or refile on any upstream item, and
no Archon code was run.

## Published issue and approval

- Issue: [coleam00/Archon#5408 — "Console run view: show each node's model, provider and effort, and
  per-model totals"](https://github.com/coleam00/Archon/issues/5408)
- State at check time (2026-11-10): `OPEN`, opened 2026-11-07T18:28:19Z by the owner's account, no comments,
  no labels.
- Approval: DH-193 Implementation Notes (backlog ledger `hb/backlog`, task DH-193) record that the owner
  approved filing the draft in chat with "Yes, file it" on 2026-11-07, after being told the draft would be
  trimmed to what is missing if the current UI already showed some of it. The chat transcript is not in
  this repository; the task ledger is the approval record.
- Agreed scope adjustment: the filed issue's Problem section names the facts the console already shows
  (per-node duration, turns, cost and input/output tokens via `NodeDivider`; the run's duration and cost
  via `RunLifecycle`) and asks only for what is missing. The Proposal asks for the model (requested, and
  resolved when known), provider and effort, fresh or continued session, cache read/write tokens, stop
  reason in the node's details, attempt number, loop iteration, "not reported" for unavailable values,
  and per-model run totals. It links #5343 and #2801 and does not mention this project.

## What the console already shows

Inspected source: `coleam00/Archon` at commit `8def159a6b2c23e832a5283b4131cfffd9af9344`. On 2026-11-10
this commit was both `refs/heads/main` and tag `v0.14.0`; the harness pins Archon 0.14.0. Permalinks use
that commit.

| Displayed fact | Where | What it renders |
|---|---|---|
| Per-node duration | [NodeDivider.tsx#L153-L156](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L153-L156), rendered at [L200-L212](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L200-L212) | ` · formatElapsed(durationMs / 1000)` next to the node status |
| Per-node turns | [L158-L159](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L158-L159) | ` · Nt` |
| Per-node cost | [formatNodeCost L111-L123](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L111-L123), applied at L157 | `$x.xx` (4 decimals under $0.01), prefixed `total` or `at least` when the scope is a restatement or the cost is partial |
| Per-node input/output tokens | [L205-L211](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L205-L211) | ` · tokens N in / N out`, compact notation |
| Per-node stop reason | [L161-L167 and L214-L219](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/NodeDivider.tsx#L161-L167); passed from [RunStream.tsx#L324](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/RunStream.tsx#L324) | `stop <reason>` in the node's detail line, only while the run view's `System` checkbox is on ([StreamToolbar.tsx#L183](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/StreamToolbar.tsx#L183)) |
| Run duration and cost | [RunLifecycle.tsx#L42-L44](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/RunLifecycle.tsx#L42-L44), rendered at L55-L56 | `in <duration> · Reported cost <cost> (may be partial)` |

The console run view is the main Web UI; `/` redirects to `/console`
([App.tsx#L66](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/App.tsx#L66)).

## What issue #5408 asks to add, and its status at v0.14.0

| Requested detail | Present at v0.14.0? | Evidence |
|---|---|---|
| Model requested / resolved | No | `NodeDivider` props have no model field; no console component renders `binding.model` (grep, below) |
| Provider | No | same |
| Effort | No | same |
| Fresh or continued session | No | no console component renders `sessionOrigin` |
| Cache read/write tokens | No | the web token type keeps only `input` and `output`: [event.ts#L118-L121](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/primitives/event.ts#L118-L121), and `readTokens` reads only those two (L127-L132) |
| Stop reason in the node's details | Already present, behind the `System` toggle | row above; the same display code is present at tag `v0.13.2` (`b8d0178`), so this was already true before the issue was filed — see Discrepancies |
| Attempt number | No | no console component renders `attempt` |
| Loop iteration (`invocation.loopPath`) | No | no console component renders `loopPath` |
| "not reported" for unavailable values | No | missing values are silently omitted: `formatNodeCost` returns `''` for a missing cost (L116), and turns/tokens are not rendered when null |
| Per-model run totals and run total tokens | No | `Run` carries `costUsd` only ([run.ts#L27](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/primitives/run.ts#L27)); `RunFinishedLine` shows duration and reported cost only |
| Graph node box: model next to duration | No | v0.14.0 draws a run graph ([RunDetailPage.tsx#L321](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/routes/RunDetailPage.tsx#L321)); its boxes show a kind glyph, node id and status ([RunGraphPanel.tsx#L282-L305](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/web/src/experiments/console/components/RunGraphPanel.tsx#L282-L305)), not duration or model |

The issue's claim that the CLI exposes what the console does not is accurate for v0.14.0:
`archon workflow get <run-id> --verbose --json` emits a `nodes` array
([workflow-query.ts#L617](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/cli/src/commands/workflow-query.ts#L617))
whose `NodeSummary.execution` is the full `NodeExecutionMetadata`
([workflow-node-summaries.ts#L28-L39](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/cli/src/commands/workflow-node-summaries.ts#L28-L39)).
That metadata carries `invocation.loopPath`, `attempt`, `binding` (`provider`, `model.requested`/`resolved`,
`effort`, `sessionOrigin`), `timing`, and `spend` (`tokens`, `costUsd`, `stopReason`, `numTurns`, each with
a `source`) — [schemas/node-execution.ts#L87-L114](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/workflows/src/schemas/node-execution.ts#L87-L114)
inside [L223-L242](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/workflows/src/schemas/node-execution.ts#L223-L242).
Token usage includes optional `cacheRead` and `cacheWrite`
([result.ts#L5-L12](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/provider-contract/src/result.ts#L5-L12)).

## Related issues

- [#5343 — "Web UI: show a run's live node state in the graph"](https://github.com/coleam00/Archon/issues/5343)
  is `OPEN` (checked 2026-11-10). It asks for a live run graph that opens `loop_group` bodies, includes and
  earlier iterations. The published issue's item 4 applies "wherever a run is drawn as a graph (#5343)":
  each node box should show its model next to its duration. v0.14.0 already ships a run graph panel, but
  its boxes show a kind glyph, node id and status only, so the model-next-to-duration display item 4
  describes does not exist yet.
- [#2801 — "feat(workflows): per-model tokens-per-second — surface real model throughput from persisted run
  history"](https://github.com/coleam00/Archon/issues/2801) is `CLOSED` (checked 2026-11-10). It is the
  per-model throughput metric; the published issue says #2801 "could use the same per-model breakdown",
  so one per-model aggregation can serve both.

## Unavailable values

Issue #5408 item 2 asks that a value whose `source` is `unavailable` reads "not reported" instead of being
left out, "so a provider that reports no cost (Codex today) is not mistaken for a node that cost nothing."
The source supports this distinction: measurements are either `{source: 'provider', value}` or
`{source: 'unavailable', reason}`, with reasons `unsupported`, `not_reported`, `unknown`, `not_applicable`,
`invalid` or `incomplete`
([schemas/node-execution.ts#L24-L66](https://github.com/coleam00/Archon/blob/8def159a6b2c23e832a5283b4131cfffd9af9344/packages/workflows/src/schemas/node-execution.ts#L24-L66)).
The console currently drops missing values rather than labelling them (see the table above), which is the
behaviour the issue proposes to change.

## Verification

- Issue existence, state and text: `gh issue view 5408 --repo coleam00/Archon --json number,title,state,url,body,labels,author,createdAt,updatedAt` printed the title, `OPEN`, the owner's account as author and creation time above; the body matches the Problem, Proposal, Acceptance and Related sections quoted here.
- No project references: `gh issue view 5408 --repo coleam00/Archon --json title,body,comments --jq '[.title, .body, (.comments[].body)] | join("\n")' | grep -inE 'hornbook|\bhb\b|dev-harness|harness'` found no match (grep exit 1); the issue has 0 comments. No discrepancy, nothing edited.
- Related issues: `gh issue view 5343 --repo coleam00/Archon --json number,title,state,url,body,author,createdAt` returned `OPEN`; `gh issue view 2801` with the same fields returned `CLOSED`. Their bodies are quoted above.
- Inspected version: `git ls-remote https://github.com/coleam00/Archon refs/heads/main refs/tags/v0.14.0`
  on 2026-11-10 returned `8def159a6b2c23e832a5283b4131cfffd9af9344` for both, so `main` and `v0.14.0` were
  the same commit. The UI observations above were read from that commit: a shallow clone
  (`git clone --depth 1 --branch v0.14.0`) plus `grep -rn` for `binding`, `sessionOrigin`, `cacheRead`,
  `cacheWrite`, `loopPath`, `effort`, `attempt`, `numTurns` and `stopReason` under
  `packages/web/src/experiments/console`, and `grep -n` on the cited files for line numbers. The clone is
  scratch, outside this repository, and was removed after the check.
- Stop reason at the filing-time release: `curl` of `NodeDivider.tsx`, `RunStream.tsx` and
  `StreamToolbar.tsx` at tag `v0.13.2` (commit `b8d0178`) shows the same `stopReason` /
  `showDetail: showSystem` / `System` checkbox code at the same lines as v0.14.0.

## Discrepancies for the coordinator

1. Stop reason is already in the node's details, but only while the run view's `System` checkbox is on.
   The same display is present at tag `v0.13.2` (commit `b8d01782fac602231a95685dabf42cc0edb0f1c1`), the
   release named in the pre-filing check, so it was already there when issue #5408 was filed. DH-193's
   note lists stop reason among the missing details. This is a difference between the note and the
   inspected source, not a defect in the issue: the issue asks for the stop reason in the node's details,
   which the UI can be read as already providing. The issue was not edited or refiled.
2. No other discrepancy: the issue's title, body, links, state and absence of project references all match
   the task's record, and the existing per-node and run facts named in the task notes are present at
   v0.14.0.
