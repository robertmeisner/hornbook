---
name: hb-delivery
description: Deliver and manage work in a project that uses the Hornbook backlog. Covers finding, creating, editing and splitting tasks; refining them to READY; implementing, independent review, verifying the integrated result and owner acceptance; keeping the backlog healthy; and viewing it on a scratch board. Recorded with hb task. Use whenever you start, create, edit, split, groom, claim, implement, review or close a backlog task here, or show the backlog to a person.
---

# Delivery router

One authoritative backlog, an appointed product owner and acceptance owner, actual independent review, exact integrated verification and the owner's explicit acceptance govern delivery. Current user scope, exclusions, restrictions and pauses win. This skill grants no spend, code-push, publication, deployment, database or provider authority; notes grant none either.

**Bounded assignments first.** A workflow node, bounded subagent or reviewer performs only its assignment once. It does not run coordinator startup, start workflows or claims, or start a nested delivery process or review panel. A workflow node only reads the backlog and never writes it. An outside-workflow native independent reviewer may record an explicitly assigned Grill/review receipt under its own actor, without other backlog writes or orchestration. It reports findings and friction to its coordinator. Session duties below address the coordinating or interactive session.

## Before acting

Load installed `hb-guide` first and again when a command refuses or a run blocks. Load the required skill for each role you actually hold: `hb-po`, `hb-owner`, `hb-coordinator`, `hb-implementer`, or `hb-review` for an independent reviewer. Use assigned actors and recorded delegations; never invent a role, a person's words or approval, or act as a person. Every write uses your own `--as <host>:<name>`; a subagent has its own identity. Existing acceptance delegation remains valid.

Read every matching reference **before** its governed action; load only applicable sections. Paths are relative to this installed skill.

| Situation | Required guidance |
| --- | --- |
| Setup, role/delegation change, actor write, missing authority or owner decision | [Authority and identity](coordinator-playbook.md#authority-and-identity) |
| Start coordinator session; installation, provider or release diagnosis | [Coordinator session](coordinator-playbook.md#coordinator-session): `hb brief` first, act on results; `hb doctor` for setup/change/diagnosis |
| Create, edit, split or groom; interpret fields, versions or stages | [Managing the backlog](backlog.md), [backlog records](coordinator-playbook.md#backlog-records), [refine/READY](coordinator-playbook.md#refine-and-ready) |
| Choose workflow; separate claimant; missing/broken/no fitting workflow or script; contemplated hand step | [Workflow routes and emergency fallbacks](coordinator-playbook.md#workflows-and-emergency-fallbacks) |
| Claim, next, heartbeat, refused claim or stale task branch | [Claims and stale branches](coordinator-playbook.md#claims-and-stale-branches), [recovery checklist](coordinator-playbook.md#recovery-refusal-checklist) |
| Eligible coordinator/PO foreground delivery, admission, continuation or acceptance packet | [Foreground delivery](coordinator-playbook.md#foreground-delivery) |
| Parallel work, resource limits, integration lane or merge conflict | [Parallel work and conflicts](coordinator-playbook.md#parallel-work-and-conflicts); load `hb-batch` |
| Implement, review/recheck, integrate or record exact checks | [Implementation, review and verification](coordinator-playbook.md#implementation-review-and-verification); load `hb-testing` for tests |
| Long/background, interrupted, blocked, failed, ownerless or spend-stopped run; cancel/resume/adopt | [Run control and stopped-run recovery](coordinator-playbook.md#run-control-and-stopped-run-recovery), [recovery checklist](coordinator-playbook.md#recovery-refusal-checklist) |
| Accept/reject, pause/resume, release, scope change, moved claim/version/evidence, backward-stage refusal or dirty ledger | [Acceptance and state recovery](coordinator-playbook.md#acceptance-and-state-recovery) |
| Configure/select/attest fast lane or fall back | [Fast lane](coordinator-playbook.md#fast-lane) |
| Process/run control, worktree/file cleanup, risky command or every delegated Grill/review/recheck/repair/test prompt | [Safety and process custody](coordinator-playbook.md#safety-and-process-custody) |
| Command/rule friction or repeated problem | [Friction and improvements](coordinator-playbook.md#friction-and-improvements) |
| Daily coordinator review or after acceptance batch | [Optimisation log](coordinator-playbook.md#optimisation-log) |
| Weekly update check, release or after harness update | [Update guidance](coordinator-playbook.md#after-a-harness-update), release route in `hb-guide` and current project release rules |
| Requested backlog browser, refresh, export/search or stop | [Viewing the backlog on a scratch board](board.md) |
| Expressly authorized manual receipt recovery | [Receipt examples](receipt-examples.md); never a replacement for workflows or approval |
| Audit preservation of former entry | [Coverage map](coverage-map.md) |

## Rules that do not bend

- One authoritative backlog: this one. Do not keep a second task list.
- The author of a batch never reviews it. Self-review, role-play and fabricated reviewers never count. Task Grill and repaired task/code rechecks also require actual independence.
- Bind evidence to exact commits. A check you did not run is not evidence; a failing check is reported with its output. READY, review and a delivery success packet are distinct from owner/delegate bound acceptance of the exact integrated result.
- Scope, Excluded, explicit restrictions, read-only roles, secrets and external authority bind. Paths/plans guide ownership, not an exhaustive file/method fence. Before editing new paths, batch `hb task path-ownership <task> <path...> --json`; stop on blocked or unknown/unavailable ownership. Clear/shared is a snapshot, not reservation or permission.
- Supply a refused gate; never work around it. Preserve dirty work, journals, partial results, pauses and live runs. Diagnose the cause; never relaunch an unchanged coordinator-blocked task or duplicate an identified attempt, target update or owner decision. Ambiguous identity stops with every candidate reported.
- Control only your verified owned run or start-recorded PID, never by name/pattern/parent. Only your own worktrees, never prune. Preserve caches/run records; inspect custody before discarding a file. No global settings/host installs. Read full safety rules before those operations or delegated prompts.
- For a person's decision, give about three plain sentences: work, why it needs them, each answer's effect; then one question with your recommendation.

For large reads or routine writing, `hb-delegate` takes only named files. Workflow policy names the installed Claude and Codex paths even with plugins off. A node may use stateless DeepSeek only with explicit configuration, a credential, a per-launch opt-in and a launcher-owned budget for the run. Use bounded reads or search when authorization is unavailable. Codex delegation requires a person at an interactive terminal on supported Linux.
