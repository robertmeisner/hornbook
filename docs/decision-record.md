# Decision record: Hornbook architecture (v2)

Date: 2026-11-02. Status: v2, repaired after Grill (dispositions in `docs/backlog.md`). Evidence labels: **tested** (PoC ran here), **documented** (primary docs or source), **inferred**.

## Inspected environment

Windows 11, Node 24, Git 2.56, Git Bash, Docker 29, `gh` authenticated, Claude Code 2.1.312, Codex CLI 0.165.0, RTK 0.48.0 with a user-level `rtk hook claude`. From 2026-11-07 the PATH also holds RTK 1.1.0 (WinGet build), which the user's hook runs (see DH-147 below). `~/.agents/skills` holds the 28 `ds-*` skills from `aicodeking/deepseek-stack`, symlinked into `~/.claude/skills`. Not present: `archon`, `bun`, `jq`, Portal CLI.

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

**Activation is a transaction.** Preflight every target first. Write `.harness/pending.json`, then files, then the ledger, and `active.json` last. A retry adopts files whose bytes already match, and rewrites an owned copy that differs only in line endings with the release's bytes. Hashes normalize CRLF to LF, because `core.autocrlf` changes bytes on checkout (reproduced by the reviewer).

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
| Shunt @`aa252eb` | Pin removed; monitor as an inspiration below. Requires Portal CLI plus an AiKA instance, and `jq`. | read `hooks/`, `README.md` |
| `read-guard` (ours, inspired by Shunt) | Separate local component requested by the user, not a Shunt install. Claude only. Hook denies unbounded reads above a threshold; a `bulk-reader` subagent on a cheap model does the reading. Saving is unmeasured; it is small and easy to disable. | Same two-layer idea, no Portal dependency |
| `shell-guard` (ours) | A local Claude Code plugin shaped like `read-guard`: one `PreToolUse` Bash hook refuses the clearest unsafe commands and names the safer call. Off by default, enabled per project, so an ordinary release does not turn it on. | 2026-11-10 PO direction after guard-only probes found quoted-mention false positives |

**Own tools rule.** Build our own only when upstream cannot run here or the need is thin glue. Label it as inspired, never as the original. Where upstream works, use it.

## Interim inspiration monitoring (DH-249)

The retired Shunt pin was commit `aa252eb21df5bbf32b0beb45f84a2c03341ccad8` of `spotify/portal-ai-plugins`, path `plugins/shunt`, under Apache-2.0. Monitor the upstream project for developments in delegated reading and writing. Hornbook replaces the disabled pin with its own `hb-delegate` commands. The live comparison of delegated and direct token use remains deferred until both routes can be metered against the approved allowance.

## Proposed changes

| Problem | Change | Evidence and benefit | Trade-offs | Action |
|---|---|---|---|---|
| Shunt is unusable without Spotify Portal | Remove the pin and ship `hb-delegate` | Named inputs and offline checks | Live token savings pending | DH-249 |
| Plugins cover Claude only; Codex plugins are global | Per-agent adapters from one manifest | `codex plugin` has no project scope | EGM on Codex limited to persona prompts in workflows | Implement now |
| Claude provider cannot authenticate headless | Default workflows to Codex; generate the Claude variant | `claude auth status` | Claude workflow path unverified until `claude auth login` | Implement; report blocked |
| Archon worktrees need a git remote | `hb init --local-remote` creates a bare repo under `~/.dev-harness/remotes` | tested | Not a backup; replace with a real remote | Implement now |
| Archon with Codex writes a trust entry in `~/.codex/config.toml` | Document as a shared side effect | observed; PoC entry removed | Upstream behavior, per project | Report |

## Standards applied

Claude Code plugin manifest (`claude plugin validate`); Claude Code and Codex hook JSON contracts; Agent Skills `SKILL.md` frontmatter; Archon 0.13.2 workflow schema (`archon validate workflows`); SemVer for builder and harness versions. No wider compliance is claimed.

## DH-147 decisions (2026-11-06 and 2026-11-07)

- **Open Question 1, route for Claude steps: answer 1**, settled 2026-11-07 by the coordinator under the owner's delegation, after Robert installed RTK 1.1.0 on PATH. Claude steps keep the user-level `rtk hook claude` hook, and no workflow-step permission or settings change is made. The hook runs whichever `rtk` resolves on PATH; `rtk --version` prints `rtk 1.1.0`, and the RTK row reports that version. "Pinned" in this record means the pinned version 1.1.0, on this route the PATH build: the two binaries are different files, which the record names here and the RTK row does not check. The PATH build is the WinGet package (18,172,928 bytes, SHA-256 starts `10501153`), and the pinned download `~/.dev-harness/tools/rtk/1.1.0/rtk.exe` is 15,250,432 bytes (SHA-256 starts `431abf30`).
  - *Hook probe, 2026-11-07, no model call:* for each binary, the JSON `{"tool_name":"Bash","tool_input":{"command":...}}` was piped to `<binary> hook claude`, and `hookSpecificOutput.updatedInput.command` was read. Both binaries rewrite `git status --short | head` to `rtk git status --short | head`, `ls components | head -50` to `rtk ls components | head -50`, and `ps -W 2>/dev/null | grep -c node` to `ps -W 2>/dev/null | rtk grep -c node`. `cat package.json | head` and `npm test` stay as written in both. The probe set `APPDATA` and `LOCALAPPDATA` to a scratch folder, which stayed empty, so RTK did not use it. RTK's `history.db` under the user's `AppDataLocaltk` is outside the repository and may hold rows for the probe calls; it was not restored.
  - *Recount of run 51e898c4 with the repository's evidence code, 2026-11-07, counts only:* plan (fresh) 29 shell calls, 8 rewritten, 21 piped, 1 with a rewritten part (partly). implement (fresh) 99 shell calls, 29 rewritten, 80 piped, 1 with a rewritten part (partly), 79 raw. fix-r1 (resumed from implement) 43 shell calls, 13 rewritten, 37 piped, 1 with a rewritten part (partly), 36 raw. Under the plain row rule (drop only rows whose uuid the source has), fix-r1 reads 45 shell and 39 piped: 697 of its 1,415 records are copies of implement's, and two copied Bash calls sit inside fix's own rows with a new uuid. The record counts 43 and 37, because a call of the source is never counted as the node's own. This refines the plain row rule of the DH-147 plan (step 5a); the task notes ask the coordinator to confirm it.
  - *Route answer 2 is not built.* A node `hooks.PreToolUse` entry without `response` fails Archon 0.13.2 validation; with `response` it validates, and then the probe stops at `Provider 'claude' is not installed`, so it does not show that a command hook runs. Answer 2 would also need a permission change for workflow steps, which the task's Scope does not cover. It is not needed now that answer 1 is settled.
  - *Status:* the route is settled. The RTK row shows `1.1.0` after the next release is activated and a passed run is read; that run's output is recorded in the task notes.
- **Open Question 2, Codex steps: answer (a)**: Codex steps run without RTK, and `hb doctor` reports them as `not measured`. Recorded the same way.

## Protected code review

DH-793 applies a Linux namespace boundary before a fresh Codex code recheck starts. The host stages the Git range and ledger in a private view and owns launch and receipt confirmation. The reviewer gets the dedicated sign-in and selected inputs. The host's ordinary authentication and unrelated run state stay outside the review filesystem. This keeps the first enforced route independently checkable while broader per-step permissions remain parked under DH-42. [Protected code rechecks](guide/runs.md#protected-code-rechecks), [DH-264 evidence](upstream/DH-264/evidence.md)

## Non-goals

No GUI, no registry, no global agent settings changes, no identical model output across runs.
