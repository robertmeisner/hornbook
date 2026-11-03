# Backlog

This is the project's one authoritative task record.

## DH-1: Modular AI harness builder, self-hosted

- **State:** DONE. Accepted by Robert on 2026-11-03: builder 0.7.1 with active harness 0.10.1, as is.
- **Outcome:** `hb` builds versioned harnesses from remote and local components, installs them additively into any project, and develops itself under an installed release.
- **PO / acceptance owner:** Robert (requester; no other PO or delegation was appointed).
- **Implementation / integration:** Claude Code coordinating session, this repository.
- **Baseline:** empty directory, `requirements.md` of 0 bytes, no git history.
- **Scope:** sections 1 to 11 of the request, plus: never overwrite `AGENTS.md`; projects can extend the harness; own tools inspired by upstream are allowed where upstream cannot run.
- **Excluded:** pushing to GitHub, global agent settings, external paid services.
- **Acceptance:** section 10 criteria, evidence in `docs/evidence.md`.
- **Design:** `docs/decision-record.md`.

### Receipts

**R1. Grill, decision record v1, 2026-11-02.** Two actual subagents with fresh context: lifecycle and additive safety; scope and enforcement. Coordinator adjudicated:

| Finding | Disposition |
|---|---|
| Marketplace names are per user; scope contradiction | Accepted. Replaced by tracked skills-directory plugins (tested). |
| Drift hash fails with `core.autocrlf` | Accepted. Hashes normalize CRLF. |
| Activation does not reach unpushed worktrees; gate self-attesting | Accepted. Release id and digest in generated workflows; host post-run verdict; claim is tamper-evident only. |
| No transaction; crash wedges retry | Accepted. Preflight, `pending.json`, adoption, `active.json` last. |
| Existing Codex config means refusal; hooks trust; ignore rules; team clones; modified files | Accepted. Entry-level ownership, non-gating Codex hooks, `check-ignore` report, `hb sync`, `--force`. |
| Codex policy and hooks not delivered in Archon | Accepted. Per-node `systemPrompt`; hooks marked unavailable there. |
| Skipped nodes do not fail a run; `evidence_policy` is presence-only | Accepted. Gate rules enforced at build. |
| Run record and capability matrix missing | Accepted. Added. |
| Nested loops; unenumerated skills; Ponytail undecided | Accepted. Allowlist, workflow-safe subset, Ponytail is the lean-rule source. |
| APM rejected on wrong grounds | Accepted. Row corrected after a real spike. Decision unchanged, with stated reasons. |
| read-guard should be deferred | Rejected. The user asked for own inspired tools. Kept small, labelled unmeasured, disableable. |

**R2. Targeted recheck, v2, same reviewer.** Findings 1 to 8 and 10 resolved, 9 partly open (how a teammate obtains `hb`). New, accepted as doctor checks: same-named plugin shadows `hb-*` silently; tracked `.claude/skills` stops read-through of personal untracked skills in worktrees; desktop worktrees load the main checkout's copy. No blockers remain.

**READY, 2026-11-02.** Outcome, ownership, baseline, criteria and route are recorded above. Implementation is in the session's working directory; there is no other integration target.

**R3. Independent batch review, commit `52782ba`, 2026-11-03.** One actual subagent with fresh context; `npm test` rerun; repros in temp copies. Disposition, all accepted unless noted:

| Finding | Severity | Route |
|---|---|---|
| `hb sync` fails on a real clone | blocker | Harness batch A |
| Rebuild not idempotent | blocker | Harness batch A |
| Lock pin not enforced on source change or tampering | should | Harness batch A |
| Installed releases not verified | should | Harness batch A |
| Gateless workflow reported as passed | should | Harness batch B |
| Stray files under owned roots undetected | should | Harness batch B |
| Reused skills unpinned | should | Harness batch B |
| Rollback can no-op | should | Harness batch B |
| Uninstall deletes an identical pre-existing file | should | Harness batch B |
| No real preflight for hooks file; interrupted activation orphans | should | Harness batch B |
| Zero configured checks pass | should | Harness batch B |
| `agents: ["codex"]` crashes doctor and gate | should | Harness batch B |
| Block-style `depends_on` evades gate rules | nit | Rejected: only our own templates reach it, and the host check catches a skipped gate |
| Shared bare remote for same basename; exclude lines; doctor `exercised` wording | nit | Harness batch B |

Batch A's run `b730ddb3` was blocked: its final findings were all migrations from older formats, which do not apply because there are no external users. The coordinator kept the core commit, dropped the migration commit and regenerated this repository's lock. Batch B's run `d00361fb` passed.

**R4. Targeted recheck, commit `1fad325`, same reviewer.** 8 of 12 resolved, no regressions. Open items go to harness batch C, except: rollback in a clone and sync after an uncommitted or later manifest are accepted limits and documented, because a clone can only rebuild the release that matches its own commit. Open nits accepted as residual: tracked Codex config block is not reported on uninstall; `release.json` gates sit outside `content`; `init --local-remote` needs a branch.

Batch C's run `8b2d769c` was blocked on one narrow new issue, which the coordinator fixed with a test.

**R5. Final rechecks, same reviewer.** At `c016c18`: stray files and reused skills resolved; two new issues, uninstall on a wrong-shape hooks file and a false tamper error on a path change. At `13d5c47`: both resolved, 48 of 48 tests passing. Accepted limit: a tampered cache at a newly selected path has no pinned hash to compare with.

**Integration.** Commit `18ac42f` on `main`, pushed to the local bare remote only. Harness 0.10.1 active, built from builder 0.7.1 at `13d5c47`. Selftest under it: `4902382d` passed, `c0d3b914` and `29153ff8` blocked as intended.

**Acceptance, 2026-11-03.** Robert (acceptance owner) accepted builder 0.7.1 with active harness 0.10.1 as is, including the accepted limits in R4, R5 and `docs/evidence.md`. Open user-side steps, not part of DH-1: `claude auth login` for Archon's Claude provider, the Claude Code workspace trust dialog, Codex project trust and `/hooks` review.
