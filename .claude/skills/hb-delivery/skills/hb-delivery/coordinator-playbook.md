# Coordinator playbook

The [delivery stages](SKILL.md) govern roles and gates; the installed `hb-guide` gives recovery entries. This reference adds coordinator decisions, not new authority.

## Deliver a reviewed task

For an eligible task, the claimant must also be its coordinator or PO, an allowed implementer, and have existing integration authority. In the task worktree, use the same actual actor for the claim and foreground driver:

```sh
hb task claim APP-1 --as codex:coordinator
hb deliver APP-1 --as codex:coordinator --admission "<applicable instruction and current capacity decision>"
```

Before any new source or integration launch, assess current capacity and the applicable instruction, and declare that basis with `--admission`. The driver displays and records the complete active-run inventory with the declaration; this is not a global reservation. Coordinate the required freeze across other launch routes. An identified existing run or acceptance packet resumes without a new declaration; a later new launch still needs one. Each call starts at most one workflow. After source reaches VERIFY, `admission-required` is normal progress: inspect the returned inventory, reassess the instruction and capacity, then continue yourself with a fresh `--admission` for integration. Ask the owner only if authority is missing. Serialize foreground deliveries. After a stop that followed a real launch, source run or target update, rerun `hb deliver` without `--admission`: it resumes the identified attempt from the existing journals and `.harness/runs.jsonl` instead of launching a duplicate. If a new launch is needed, reassess instruction and capacity and supply fresh admission. When the identity is ambiguous it prints every candidate and the exact `hb run --check` or `hb run --recover-launch` action; preserve the journals and follow it rather than picking one. `acceptance-required` returns a concrete packet naming the task and version, release, reviewed and integrated heads, the exact verify receipt and checks, the independent reviews and open findings, the acceptance criteria, the owner and any current delegation, and the limitations. It identifies a checked remote integration candidate, not acceptance or an updated local checkout. Inspect the exact candidate revision and integration evidence. Before local operator or release work, check the checkout branch and cleanliness, fetch the target and confirm it names that candidate. Fast-forward locally only if the checkout is clean, on the correct branch, and its HEAD is an ancestor of the candidate. Preserve dirty, diverged or differently checked-out work and resolve it under project authority. Run required operator checks against the exact revision and compare evidence.

The acting owner or existing authorized delegate then assesses the packet themselves and records their own bound decision, or rejects:

```sh
hb task accept APP-1 --expect-version <version> --expect-verify <receipt> --expect-integrated <commit> --channel "<decision>" --as <owner-or-delegate>
```

Inside the ledger compare-and-swap, on every retry, the bound accept rechecks that the task version, the last verify receipt, the integrated head and the current owner or delegate authority are the ones assessed. If any changed it refuses and writes nothing, and an identical retry writes nothing twice. An actor who is not the owner or a current owner delegate leaves the task at ACCEPTANCE for them. Silence and earlier approval are not acceptance.

## Separate actors and refusals

For a separate claimant or another case the driver cannot handle, use the advanced stages in [hb-delivery](SKILL.md). At VERIFY the actual coordinator or PO with target integration authority runs `hb run harness-integrate --task APP-1 --as codex:coordinator`. It checks the reviewed head, role, target, provenance and exact candidate before updating the target and recording verification. Inspect its run and evidence; follow the same checkout and owner decision checks above. Do not manually merge and push ahead of candidate checks. If the changed merge needs an independent recheck, obtain it and adjudicate findings. For a conflict, the claimant resolves it on the task branch after the run, reruns checks and obtains independent recheck as stage 6 describes. A failed check needs its cause fixed and a new launch; a refusal names the missing gate. Follow the actionable recovery in the guide and workflow documentation instead of bypassing it. Where an installed workflow is unavailable or manual recovery is expressly authorized, see [receipt examples](receipt-examples.md).

## Repair and recover

After VERIFY, an owner or recorded owner delegate can reject to the needed stage with `hb task reject APP-1 --to REVIEW --reason "<reason>" --channel "<decision>" --as <actor>`. Repair on the task branch through the supported task workflow, obtain independent review or code recheck covering the repair, adjudicate material findings, then integrate and verify the fresh result before a new owner decision. Consult the stages for findings that themselves reopen REVIEW; never invent a decision or bypass a refusal.

For a stopped or blocked run, inspect `hb run --check <run-id> --as <actor>`, task status and the run's provenance, artifacts, logs and claim. Preserve partial work, live runs and pauses. An interrupted launcher does not cancel a run. Diagnose and fix the cause before another run; never relaunch a coordinator-blocked task unchanged. Cancel only an identified run you own with `hb run --cancel <run-id>`, then check its outcome. If identity or outcome is uncertain, stop and report it. Follow the installed hb-guide's recovery entries for the particular refusal.

For an unsettled groom, the PO or recorded PO delegate may run `hb task scope-change APP-1 --reason "<reason>" --as <po-or-delegate>` (add `--regrill` when needed) and revise the normative scope; save the new version, run `hb run harness-groom --task APP-1 --as <actor>`, obtain an independent task recheck and a new PO decision when required. Alternatively use the supported split or pause route. A pause remains until an authorized human resumes it. Do not treat notes as authority to change criteria.

Separate a flaky failure from an environmental fault or a real defect using the actual logs, reproduction and baseline evidence. Repair the cause or report missing evidence; do not remove cases or weaken tests to obtain a pass.

## Onboarding once

Establish the project's coordinator, PO and acceptance owner, their actual actor IDs, recorded delegations, integration permissions, parallel limit and spend boundaries before delivery. Read task history and project rules rather than assuming a delegation. Only a person changes `parallel.max`; keep claims within that limit. Seek the owner only for decisions reserved to them or not already delegated, including unapproved spend. Follow project release and publication rules and current authorization for any external action.


## After a harness update

At least once a week, run the explicit read-only `hb outdated` check and check Hornbook builder and base updates through the ordinary source update procedure. Read release notes, create or use an applicable tracked normal task, run its checks, and activate after active runs drain. Agents read the relevant update delta and changelog; record the date and outcome in existing task Implementation Notes. Recorded spend limits and publication or new-recipient authority stay binding; never automatically change pins or install global host software.

Use `hb guide` for the active guide. If you know the prior release, compare installed release folders with `hb diff .harness/releases/<previous> .harness/releases/<current> --json`; guidance history compares stored copies across recorded intermediate activations and identifies missing evidence. The copies are unverified and may have been rebuilt; the comparison does not prove release-time changes. Read the current guide for context, and do not infer unchanged behavior from incomplete history. When discovery is unavailable, read the guide from `.agents/skills/hb-guide/SKILL.md` or `.claude/skills/hb-guide/SKILL.md`, and this playbook from `.agents/skills/hb-delivery/coordinator-playbook.md` or `.claude/skills/hb-delivery/skills/hb-delivery/coordinator-playbook.md`. Existing task roles and recorded owner or delegate authority continue to govern acceptance.
