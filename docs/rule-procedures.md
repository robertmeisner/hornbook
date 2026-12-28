# Rule procedures

The steps of rare jobs, and the rules for two kinds of special work. [AGENTS.md](../AGENTS.md) and [the coordinator rules](coordinator-rules.md) say when a section applies and what is never allowed; before that job, read its section in full. It binds like those two files. Who set a rule and why: [rule history](rule-history.md).

## Deleting or renaming a topic page

A change people can see never touches the topic list in `docs/guide.md`. The one exception: a change that deletes or renames a topic page regenerates that list in the same change with the release build's own generator, never by hand, as docs/guide/maintainers.md says; a conflict in that list is resolved by running the same command again on the merged pages, never by merging the generated lines by hand.

## Skill descriptions

Every skill delivered to Claude Code or Codex says when to use it in its description. This includes the guide, standalone skills, nested plugin skills and selected Codex copies. Put a condition after “use” or “load” in the same sentence, for example “Load this skill whenever you act as coordinator.” For manual skills, require explicit invocation.

`test/skill-condition.test.mjs` checks the default inventory. The build warns once per component and skill when the condition is missing and continues without rewriting custom skills.

## Views of hb ui

The views of `hb ui` are for people, and people should enjoy working with them. Every view meets this bar:

1. It leads with what a person came for.
2. It shows facts at a glance.
3. It folds long text.
4. It keeps an empty state to one line.
5. It cuts nothing off.
6. It explains itself in Help rather than in paragraphs on the page.
7. It reads as well on a phone as on a wide window.
8. It is elegant: it uses the shared type scale, spacing and parts, and shows each fact once, with every number written in one form. Explanation is left to Help.

Acceptance of a task that changes a view includes the coordinator's look at the view in a browser at 1440 and 390 pixels wide, in dark and in light mode. A look that finds the view tiring to use is a reason to send the task back.

## Split tasks

1. **Create the children.** After `hb run --check` records a groom run whose last round has no mismatch and holds drafts in `rounds/<last>/split/`, the coordinator, outside any workflow node, creates the children with `hb task split <parent> --run <run> --as <coordinator>`. The guide says what it writes, and that a parent is no work and its stage follows its children ([tasks](guide/tasks.md)). Only the ledger's assigned IDs and parent links say what exists: a `DH-34.1`-style label is a placeholder, not a task. The drafts of a fixed task are never turned into children; that verdict, `SPLIT-FIXED`, is in the run's `split-state.json`.
2. **Reconcile the parent.** The coordinator matches every parent acceptance criterion with the child that delivers it (`groom` reports `parent-coverage`) and moves each parent dependency to the children that need it.
3. **Groom only what changed.** The grills the command carries into a child count as its own, so a child is groomed again only when its text changed after the split or a carried grill left a blocker open. Each child still passes its own READY approval, gates and dependencies.
4. **Wait where needed.** A repair that needs placeholder children or their outcomes waits until they exist and are delivered.

An existing parent claim or a missing child reference is resolved through the ledger gates, not by assigning the parent: release a claim recorded before the task became a parent (`hb task release <parent> --reason ...`), fix or remove a link to a task that does not exist, and change approved parent text through the PO's `hb task scope-change <parent> --reason ... [--regrill]`.

## Component pins

The outside components are Archon, RTK, Ponytail, egm and ds, pinned in `profiles/default/hornbook.json`. The task that changes a pin records the old and new version or commit, the release notes read, and the check and run results. The upgrade order is in the guide's "Keeping the harness up to date" section.

The weekly update check ([updating](guide/updating.md)) files one such task per newer pinned component, with the release-notes link, unless an applicable one is open.

## Activation

- **Where.** Keep the activation in staging, whose `main` uses a filesystem remote, for local checks. Here the pump and `hb release` release nothing and no tag hook runs ([updating](guide/updating.md)). GitHub `main` follows [the reservation on publication](coordinator-rules.md#current-owner-reservation-on-publication).
- **Runs in flight.** The activation does not wait for them: each finishes on, and is checked against, the release it started on, named in its `provenance.json`, and a build works only from its claim baseline.
- **When a command refuses.** `hb apply`, `upgrade`, `install`, `activate` and `rollback` refuse only while a run, running or paused, works in this checkout itself (`--no-worktree`), while a landing integration run is running or paused, while a launch is not yet named, or when the runs in progress cannot be read; so only the first two are waited for.
- **An older task branch.** A task branch cut before a release is brought up to date before its next run. One with no commits outside `origin/<integration>` is restarted from it by releasing the task, having the PO approve it again and claiming it. One with commits of its own is updated by its claimant with the merge `hb run` prints when origin's branch holds an older harness release.

## Closing a fixed issue

1. Check that every task that fixes the issue is DONE.
2. Write a short comment naming the fixing task id(s) and the release that shipped the fix.
3. Review the comment for secrets and private material.
4. Close the issue with that comment.
5. Record the issue link and the approval of the comment on each fixing task.

## Changing visibility

After the owner's own explicit decision: first verify a private backup, obtain independent review of the exact sanitized copy and clear every residual sensitive reference, pull requests and their refs included. Stop if any exposure remains.

## Weekly dependency review

Keep a dated entry in an access-restricted project record and sensitive details out of public issues, shared logs and publishable history.

1. For copied plugins and downloaded tools reconcile `profiles/default/hornbook.json`, `hornbook.json` and `hornbook.lock.json` with `THIRD-PARTY-NOTICES.md`. Check `package.json`, `.github/workflows/ci.yml` and `.github/workflows/pages.yml` for build inputs. Record each action’s full commit from `uses` and trace downloads through `scripts/ci-prepare.mjs`, including provider plugins and the retained engine in `test/fixtures/archon/engines.json`.
2. Use authorized read-only sources to compare each package’s identity and resolved version or commit with affected ranges or revisions in published GitHub advisories and upstream security notices. Record sources, matches, exposure and gaps per component. Mark anything unverifiable, such as missing binary or transitive dependency details, as unknown. Neither `hb outdated` nor an empty npm audit establishes coverage.
3. Escalate urgent findings privately to the owner at once and mitigate within existing authority without waiting for a fix. Seek fixes privately with maintainers, but contact them or share data only with prior authorization. Obtain owner approval for missing authority, new recipients or publishing. Pin changes take the normal tracked update process.
4. Infrequent releases alone are no reason to remove a supported project. If maintainers explicitly discontinue it or offer no viable response to a serious problem, document the evidence and removal decision, mitigate the risk meanwhile, remove the dependency and replace what is needed with code we maintain and test ourselves.
5. For each finding and coverage gap record actions, next steps and a follow-up date; follow up until it is resolved and record how that was verified.

## Removing finished worktrees

1. Read the listing of `hb clean`, then run `hb clean --yes`.
2. Read `hb clean --archive`, then run `hb clean --archive --yes`, which first saves uncommitted changes and own commits under `.hornbook/archive/<date>/`.

The [guide](guide/runs.md) says what each form removes and what stays. Here this rule is the owner's grant for the removals that page leaves to the person in other projects.

Both `--yes` forms keep a [claimed coordinator stop](guide/runs.md#cleanup-after-a-coordinator-stop) while recovery is outstanding, even after an answer. Other clean worktrees with recorded blocked verdicts can still go. If either listing shows any failed run the coordinator still means to resume or adopt, the coordinator runs neither form until that run is resumed, adopted or given up. Look into a removal hb reports as failed instead of forcing it.

## Legacy integration retirement

The legacy branch `hb/task/DH-2` is frozen once `legacyRetiredHead` is recorded, and its history stays on origin as retained history. The repository-local helper `node scripts/sync-legacy-integration.mjs [--apply] [--unless-retired] [--as <actor>]` (not shipped in the package, writes no ledger state, grants no permission) is retained as drain-history tooling: with `--unless-retired` it notes a recorded retirement and exits 0 before any comparison or push, while a plain `--apply` run still refuses while `legacyRetiredHead` is set (DH-890); a settings read from an older release that lacks the key stops it as unreadable too.
