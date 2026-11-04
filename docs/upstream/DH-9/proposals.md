# DH-9 proposals

Four items are chosen for publication, all as issues. No pull request is proposed, so there are no patches, commit messages, branch names or forks (see "Why issues, not pull requests").

| Label | Kind | Target | Exact title | Body file |
|---|---|---|---|---|
| 3 | issue (feature request) | coleam00/Archon | `Workflow nodes: expose the commit the run started from as a variable` | texts/candidate-3.md |
| 5 | issue (feature request) | coleam00/Archon | `workflow get --json: node summaries hold only the first 200 characters of a node's output` | texts/candidate-5.md |
| 6 | issue (bug) | MrLesk/Backlog.md | `[Bug]: Saving the config removes keys and comments it does not know` | texts/candidate-6.md |
| 7 | issue (bug) | coleam00/Archon | `A running server reports a provider as not installed after archon provider add, until it restarts` | texts/candidate-7.md |

Publication command, for the coordinator after approval: `gh issue create --repo <target> --title '<exact title>' --body-file docs/upstream/DH-9/texts/candidate-<label>.md`. The issue templates' labels (`bug`, `enhancement`) are applied by the web form only; `gh issue create` without `--label` leaves labelling to the maintainers' triage.

Candidates not published: 1 (existing report, link only), 2, 4a, 4b, 8, 9 (not filed). Reasons are in evidence.md.

## Duplicate searches

All on 2026-11-04 with `gh search issues --repo <repo> --include-prs <query> --limit 10–15` (open and closed issues and pull requests; `--state` omitted so both states are searched). Hits and the related items are listed per candidate in evidence.md.

| Label | Repository | Queries |
|---|---|---|
| 1 | coleam00/Archon | `loop iterations graph`; `loop node iteration UI` |
| 2 | coleam00/Archon | `approval approver who approved`; `approved_by approval identity` |
| 3 | coleam00/Archon | `base commit variable bash node`; `starting commit variable workflow`; `run start commit variable`; `checkout_baseline variable` |
| 4a | coleam00/Archon | `paused exit code`; `paused run exit code 0` |
| 4b | coleam00/Archon | `status running after completed workflow get` |
| 5 | coleam00/Archon | `workflow get output preview`; `outputPreview full output`; `outputPreview 200`; `node output full json` |
| 6 | MrLesk/Backlog.md | `config unknown keys dropped`; `config.yml custom keys removed`; `config preserve unknown`; `config set removes key`; `config.yml comments removed`; `saveConfig` |
| 7 | coleam00/Archon | `provider "Workflow not found"`; `provider add restart server`; `provider installed server restart`; `registerHostProviders`; `provider plugin hot reload`; `unknown provider workflow invalid server`; `provider not installed serve`; `"is not installed. Add it with"` |
| 8 | coleam00/Archon | `codex hooks skills unsupported`; `codex capability hooks` |
| 9 | coleam00/Archon | `workflow definition base branch worktree`; `workflow source capture base branch`; `-- "--base" workflow source` |

Matches for 3, 5, 6 and 7: none. For 6 the project's own backlog was also searched (`grep -rliE` over `backlog/` at `main` 3a296c0): archived BACK-746 describes the behaviour but was superseded by BACK-747's preserve-all decision, and no open task covers the config file.

## Contribution rules followed

### coleam00/Archon (MIT)

- Read: `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/feature_request.md`, `.github/pull_request_template.md`, `.archon/direction.md`, `SECURITY.md` (no security content in these items).
- Issues use the templates' headings: bug reports (7) keep Problem, Why, Desired outcome, Acceptance, Evidence (Reproduction, Environment) and Constraints and related work; feature requests (3, 5) keep the feature headings and add the bug template's Evidence section, because the request rests on a reproduction. Unused template lines are deleted, as CONTRIBUTING.md asks for pull request templates. The template asks not to guess at causes; each body cites the code path only as "Solution steering: Hint", with links to `dev` at 755cfad79ac8.
- Pull requests: "Pull requests without a linked issue will be closed" and contributions must not conflict with `direction.md`. Candidate 2 and 4a were not filed partly for this reason (direction §user-owns-policy; documented exit-code contract).
- Contributor licence agreement or DCO: none. No CLA bot or sign-off check in `.github/workflows`, and CONTRIBUTING.md asks for neither.
- AI-assisted contributions: no rule forbids them. CONTRIBUTING.md forbids AI attribution, generated-by text, robot emoji and `Co-Authored-By` agent lines in commits; the bodies contain none.

### MrLesk/Backlog.md (MIT)

- Read: `CONTRIBUTING.md`, `AGENTS.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/feature_request.md`.
- Issue: "Search existing issues before creating a new one" (done, above). The bug template's sections are kept: Describe the bug, To Reproduce, Expected behavior, Environment, Additional context; its title prefix `[Bug]: ` is used. The template's "Node version" line is replaced by the Backlog.md version, as the binary bundles its runtime.
- Pull requests: the template says "Please discuss the change in an issue before opening a PR" and "All PRs must have an associated task in the backlog", and branches and commits are named after the task id. So a pull request is not opened before the issue is accepted.
- Contributor licence agreement or DCO: none (no CLA or sign-off check in `.github/workflows/` `architecture.yml`, `ci.yml`, `release.yml`).
- AI-assisted contributions: allowed; `AGENTS.md` sets rules "that apply to contributors and AI agents".

## Why issues, not pull requests

- Archon closes pull requests that have no linked issue, so each Archon item starts as an issue. Items 3 and 5 are features, which the task rules also send to an issue first.
- Backlog.md asks for an issue and an accepted backlog task before a pull request.
- A pull request after acceptance is follow-up for a later task.
