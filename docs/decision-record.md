# Decision record: dev-harness architecture (v2)

Date: 2026-11-02. Status: v2, repaired after Grill (dispositions in `docs/backlog.md`). Evidence labels: **tested** (PoC ran here), **documented** (primary docs or source), **inferred**.

## Inspected environment

Windows 11, Node 24, Git 2.56, Git Bash, Docker 29, `gh` authenticated, Claude Code 2.1.312, Codex CLI 0.165.0, RTK 0.48.0 with a user-level `rtk hook claude`. `~/.agents/skills` holds the 28 `ds-*` skills from `aicodeking/deepseek-stack`, symlinked into `~/.claude/skills`. Not present: `archon`, `bun`, `jq`, Portal CLI.

Blocking fact: `claude auth status` reports `loggedIn: false`. This desktop session uses host auth, which headless `claude -p` and Archon's Claude provider cannot use. `codex exec` works through ChatGPT sign-in.

## Options compared

| Approach | Verdict | Why |
|---|---|---|
| Microsoft APM v0.35 (MIT, 4.2k stars) | Rejected as core; closest prior art | Native Windows binary. Spike (tested): a local package integrated into `.agents/skills` and `.claude/skills` and left `AGENTS.md` and `settings.json` intact; a remote git dependency failed here with a Git config probe error. Documented gaps: hooks merge into `.claude/settings.json`, no Archon surface, no release store or activation, no documented rollback, and `compile` is the route to Codex instructions and writes `AGENTS.md`. Our resolver is small, so APM saves little and adds a failure mode. |
| rulesync, Ruler | Rejected | Generate per-agent rule files from one source; no releases, and they write the instruction files we must not touch. |
| `vercel-labs/skills` | Rejected as a dependency | Installs skills only; mutable; no lock across hooks, plugins and workflows. Its lock format informed ours. |
| AGPM, skl, AGENTS.lock | Rejected | Too small or unmaintained for a foundation (1 to 21 stars). |
| Archon only (packs, `archon plugin add`) | Rejected as builder | Archon installs workflow packs but does not compose agent skills or hooks or version a harness. It owns the outer run. |
| Claude marketplace, project or local scope | Rejected after test and Grill | Marketplace names are per user, so two projects collide; `project` scope writes `.claude/settings.json`; `local` scope does not reach worktrees (tested). |
| Thin custom builder over native mechanisms | **Selected** | The remaining need is small: resolve, lock, snapshot, release, activate, roll back, diagnose. Everything else stays upstream. |

## Selected architecture

**Keep three things apart.** Builder: the `hb` CLI in this repository, zero-dependency Node ESM, version in `package.json`. Generated harness: an immutable release directory with its own semver. Active harness: the release a project has activated, recorded in `.harness/active.json`.

**A release is a set of native artifacts.** Nothing proprietary loads at runtime: `claude/` (skills-directory plugins), `codex/skills/`, `archon/` (workflow pack), `policy.md`, `release.json` and `harness.lock.json`.

**Activation is additive.** `hb` writes only paths it owns and records each with its hash in `.harness/ledger.json`:

| Surface | Mechanism | Evidence |
|---|---|---|
| Claude Code | Skills-directory plugins at `.claude/skills/hb-<name>/`, tracked in git. No marketplace, registry or settings edit. | tested: `<name>@skills-dir`, hook fired, namespaced skill present in main checkout and worktree once the workspace is trusted. `-p` alone does not load them (documented, tested). |
| Codex | Owned dirs under `.agents/skills/`; policy in a marked block at the top of `.codex/config.toml` | documented; `$skill` tested through Archon |
| Archon | `.archon/workflows/harness/**`, one pack directory | tested on Windows with the 0.13.2 binary |

**`AGENTS.md`, `CLAUDE.md`, `.claude/settings*.json`, root `.gitignore` and user skills are never written.** A path that exists and is not ledger-owned is a collision: `hb` refuses before writing anything. An owned file the user edited blocks activation and rollback until they decide (`--force` overrides). Uninstall leaves it in place and reports it.

**Shared config files use entry-level ownership.** `.codex/config.toml` gets a marked block; `.codex/hooks.json` gets one owned hook entry. Conflicting keys are reported and skipped. Both are machine-local (absolute tool paths, Codex hook trust), so neither is a gate.

**Activation is a transaction.** Preflight every target first. Write `.harness/pending.json`, then files, then the ledger, and `active.json` last. A retry adopts files whose hash already matches. Hashes normalize CRLF to LF, because `core.autocrlf` changes bytes on checkout (reproduced by the reviewer).

**Extension.** A project's `harness.json` may `extends` a base manifest, then add, replace, disable or configure components by id. Local sources are first-class. The user's own skills, rules, hooks and instruction files remain theirs. `hb apply` is the one-step path for a new project.

**Worktrees and teams.** Archon creates worktrees from `origin/<base>` but freezes workflow source from the launch checkout. So activation reaches runs only after it is committed and pushed. Generated workflows embed the release id and a surface digest; the gate compares them with the worktree and fails with "activation not pushed". `hb` does not commit; it reports paths that `git check-ignore` hides. `.harness/releases/` stays ignored through `.harness/.gitignore`. A teammate's clone already has the plugins and skills; `hb sync` adds the machine-local parts.

**Gates are tamper-evident, not tamper-proof.** Codex nodes run with full access (`provider.ts:743`), so an agent could rewrite tracked surfaces. In-run gates catch accidents and ordinary drift. `hb run` then re-verifies on the host against the launch checkout's ledger and checks the event log for every required gate. That post-run verdict is the authority.

**Blocking rules.** Only a failed node fails a run; skips do not. So `hb build` rejects `when:` on required gates and their ancestors, the final gate uses `trigger_rule: all_done`, and every bash body starts with `set -euo pipefail`. `evidence_policy` is not treated as evidence, because it checks file presence only.

**Run record.** A first node writes `provenance.json`: task, baseline commit, active release, lock fingerprint, builder version and fingerprint, workflow digest, provider, requested model. `hb run` assembles `run-record.json` afterwards with checks, outcomes, artifacts and token totals. Codex does not report the resolved model or cost (`capabilities.ts:20-24`), so the field is `requested_model` and cost stays unknown.

**Policy.** Archon nodes receive the effective policy through a generated per-node `systemPrompt`, because Codex through Archon has no skills or hooks capability (`capabilities.ts:8,12`). Interactive Claude gets it from a `SessionStart` hook in `hb-core`. Interactive Codex gets it from the `.codex/config.toml` block once the project is trusted.

**Pinned tools.** Archon and RTK are SHA-256-verified release downloads in `~/.dev-harness/tools/<name>/<version>/`, an explicit shared prerequisite that never touches `PATH`. `~/.archon` (database, provider plugins) is also shared and explicit.

## Component decisions

| Component | Decision | Basis |
|---|---|---|
| Archon v0.13.2 | Use. Outer workflow, retry limits, Web UI. Own pack and bash gates. | tested: failed bash node skips dependants, run status `failed` |
| RTK v1.1.0 `rtk-oss` (Apache-2.0) | Pin as tool. Claude keeps the existing user hook, because a second hook would race on `updatedInput`. Codex uses the pinned `rtk hook codex`, which 0.48.0 lacks. `rtk init --codex` is not used because it edits `AGENTS.md`. The global RTK is not upgraded. | tested: 1.1.0 rewrites `git status` for Codex |
| Ponytail v5.3.3 | Single source of the lean-code rules. Claude plugin with hooks; a manifest overlay removes the `band` mod, which writes to `~/.config`. Codex and workflows use the skill. | read `plugin.json`, hooks |
| Elephant-Goldfish v0.1.0 | Claude skills-dir plugin (upstream forbids skill-only install). Workflow review nodes apply its persona files in `context: fresh`, `mutates_checkout: false` nodes on any provider. | read persona files |
| deepseek-stack @`d4f1ebe` | Allowlist: `ds-principles`, `ds-blueprint`, `ds-blast-radius`, `ds-explain`, `ds-plan-loop`, `ds-verify-loop`, `ds-tdd`, `ds-unstick`, `ds-sharpen`, `ds-ledger`, `ds-lessons`, `ds-unslop`. Workflows may reference only the first four, which have no internal loops; `hb build` rejects others. Reuse the user copy when content is identical. `ds-ship`, `ds-ready`, `ds-watch-pr`, `ds-swarm`, `ds-best-of-n`, `ds-jury`, `ds-review-loop`, `ds-adopt`, `ds-context-reset` are excluded as orchestrators or session spawners. `ds-mode` is excluded because Ponytail plus the policy replaces it. | tested: identical to `~/.agents/skills`; read |
| Shunt @`aa252eb` | Locked, disabled, reported `blocked`. Requires Portal CLI plus an AiKA instance, and `jq`. | read `hooks/`, `README.md` |
| `read-guard` (ours, inspired by Shunt) | Separate local component requested by the user, not a Shunt install. Claude only. Hook denies unbounded reads above a threshold; a `bulk-reader` subagent on a cheap model does the reading. Saving is unmeasured; it is small and easy to disable. | Same two-layer idea, no Portal dependency |

**Own tools rule.** Build our own only when upstream cannot run here or the need is thin glue. Label it as inspired, never as the original. Where upstream works, use it.

## Proposed changes

| Problem | Change | Evidence and benefit | Trade-offs | Action |
|---|---|---|---|---|
| Shunt is unusable without Spotify Portal | `read-guard` local adapter; Shunt stays locked and disabled | Hook and subagent need no external service | Saves less than a cheap external model; Claude only | Implement now |
| Plugins cover Claude only; Codex plugins are global | Per-agent adapters from one manifest | `codex plugin` has no project scope | EGM on Codex limited to persona prompts in workflows | Implement now |
| Claude provider cannot authenticate headless | Default workflows to Codex; generate the Claude variant | `claude auth status` | Claude workflow path unverified until `claude auth login` | Implement; report blocked |
| Archon worktrees need a git remote | `hb init --local-remote` creates a bare repo under `~/.dev-harness/remotes` | tested | Not a backup; replace with a real remote | Implement now |
| Archon with Codex writes a trust entry in `~/.codex/config.toml` | Document as a shared side effect | observed; PoC entry removed | Upstream behavior, per project | Report |

## Standards applied

Claude Code plugin manifest (`claude plugin validate`); Claude Code and Codex hook JSON contracts; Agent Skills `SKILL.md` frontmatter; Archon 0.13.2 workflow schema (`archon validate workflows`); SemVer for builder and harness versions. No wider compliance is claimed.

## DH-147 decisions (2026-11-06)

- **Open Question 1, route for Claude steps: answer 2** (workflow steps get their own project-level hook and settings), as recorded on the ledger by `claude:dh-coordinator`. Not built, and the route is not resolved: the record does not show that the owner delegation covers a change to workflow-step permissions, so the owner must confirm the answer. Until then Outcome 1 and acceptance 11 of DH-147 are not met, and the task cannot close on this route. Status as of the probe below: blocked, with the answer still open for the owner.
  - *Schema probe, 2026-11-07, Archon 0.13.2 pinned, scratch `ARCHON_HOME` and a scratch git project under the test temporary folder, removed afterwards; no model call, no spend.* A node `hooks.PreToolUse` entry without `response` fails validation (`hooks.PreToolUse.0.response`: expected record). With a `response` record it validates; a `command` key next to it is not rejected, but validation then stops at `Provider 'claude' is not installed`, so the probe does not show whether Archon runs a shell command hook. `settingSources: [project]` on a node also reaches the same provider check and is not shown to be accepted. The provider cannot be installed here without a live login and provider setup.
  - *Why it stops here:* a live probe that the hook runs `rtk hook claude` and that the bypass-permissions mode still applies needs a provider install and a model call. Using `settingSources` to load project settings would also stop the user's settings loading, which carries `bypassPermissions`. That changes permissions, which the coordination rules reserve for the owner, and the task's Scope and paths do not yet cover it.
  - *Needed to continue:* the owner's decision between answer 1 (the owner points the user's own hook line at the pinned binary; the harness only reports it), answer 2 with a Scope and paths update and a probe that is authorised to spend, or answer 3 (keep 0.48.0 and accept raw piped output). No other answer is substituted.
  - Until an answer is built, Claude steps run the RTK on the user's hook, which is 0.48.0 on PATH here, and the RTK row reports that version.
- **Open Question 2, Codex steps: answer (a)**: Codex steps run without RTK, and `hb doctor` reports them as `not measured`. Recorded the same way.

## Non-goals

No GUI, no registry, no global agent settings changes, no identical model output across runs.
