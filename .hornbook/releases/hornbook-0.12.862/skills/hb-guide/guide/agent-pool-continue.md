# Hornbook guide: Continuing an idle Codex conversation

With `agentPool.continue`, a pooled Codex agent can pick up another run's recent, short conversation of the same workflow step. A fork copies history and does not guarantee a cache hit.

The setting is off until a project names a provider in it, and Codex is the only provider it takes. See [the agent pool](agent-pool.md) for how places are taken.

## The setting

Add `continue` to the project's `agentPool` in `hornbook.json`:

```json
"agentPool": { "total": 5, "continue": { "codex": { "idleSeconds": 240, "contextTokens": 20000 } } }
```

- `idleSeconds` is a whole number from 1 to 3600: the longest time, from the earlier agent's exit to the moment the new agent takes its place, that a conversation may sit idle and still be continued.
- `contextTokens` is a whole number from 1000 to 1000000: the largest context size, as the earlier agent last reported it, that may be continued.
- Both are required. Neither has a default, because continuing only pays off for short conversations, so a project sets both limits on purpose.
- `claude` is refused, because it costs more than a fresh start: in another run's worktree a Claude Code conversation loads its instructions again, and each of its requests reads the whole earlier history again, even though that history comes from the cache. Any other provider key, or a number out of range, is refused too. Each message names `agentPool.continue`, and nothing is launched.

## How a conversation is carried

- When a Codex agent exits with status 0, the pool wrapper keeps an idle record of its session in `<git common dir>/hb/agent-pool/idle/`. The record holds the session id, the workflow and step (without a round suffix such as `-r2`), the model, the reasoning effort, the account folder (`CODEX_HOME`, else `~/.codex`), the run, the end time and the last context size the agent reported. No record is kept for an agent that failed, was stopped or timed out.
- Outside economy mode, a later Codex agent continues the newest idle session only when all of these hold: it is in another run, it has the same workflow and step, it uses the same model, effort and account folder, and it asked Archon for a new session rather than resuming one of its own. The idle time must also be within `idleSeconds` and the context within `contextTokens`. Otherwise the agent starts fresh. Only the newest matching session is considered.
- The later agent continues a fork of the idle session: a new conversation holding a copy of the earlier history. The earlier run's own conversation is never written by another run, so when that run resumes it later (a next implement try, a fix or a second review round), it reads only its own turns.
- Taking an idle record is a rename within that folder, so each idle record is carried by at most one agent. When Archon resumes a session itself, any idle record of that session is dropped, and a new one is kept when that agent exits cleanly.
- With [economy mode](pump-economy.md), the wrapper also records and matches the pool role. A build and a fast-lane small fix cannot share history. Nor can two builds at different thinking levels, so a small task's build that [starts one level lower](pump-economy.md#what-it-saves) continues only a conversation of that lower level. Missing identity, including model, effort or role, rules a record out. A resume supplies no inferred model or effort. Reviews, rechecks, grooming grills, adjudications and judges always start fresh across runs.
- When a pump in economy mode starts, one of its lines says whether carried conversations are in force for its builds, and if not, why: the builds run on another provider, this setting is missing, or the pool is not offered on this platform.
- Economy starts try matching records newest first within one snapshot of the project pool. If a conversation is too large, lacks a known size or another agent takes it first, the wrapper tries the next eligible one. Both configured limits still apply.
- Records past the largest `idleSeconds` (3600 s) are removed when the next agent looks.

## What the wrapper changes

Archon 0.19 starts Codex as `codex app-server [-c key=value ...]` and talks to it in JSON-RPC lines on standard input and output (the Codex provider Archon bundles; `codex app-server generate-json-schema` lists the requests). A fresh session is the request `thread/start` with `cwd`, `sandbox`, `approvalPolicy`, `model` and `config` (which holds `model_reasoning_effort`). Archon's own continuation inside a run is the request `thread/resume` with `threadId`, `cwd` and `excludeTurns: true`.

To carry a session, the wrapper replaces the agent's first `thread/start` with a `thread/fork` of the idle session. It keeps the same request id and the agent's own `cwd`, `sandbox`, `approvalPolicy`, `model` and `config`, so the forked session works in the new agent's own folder with its own settings. The command line stays unchanged; what else the wrapper asks Codex for, so that a workflow session stays out of your conversations, is in [workflow steps and the Codex chat list](codex-chat-list.md). After a successful economy fork, the wrapper adds a short notice before the unchanged assignment in the first turn for the new thread. It tells the agent to disregard earlier instructions, approvals and pending work and follow only the current assignment and permissions. This costs input tokens, adds no turn and cannot erase copied history. Same-run resumes pass through unchanged. A `thread/start` that sets a parameter `thread/fork` does not take (`personality`, for one) starts fresh. The wrapper reads the session id (for a carried agent, the fork's new id) from the reply to the session request, and the context size from the last `thread/tokenUsage/updated` notification (`tokenUsage.last.totalTokens`). The earlier turns still name the earlier run's folder, while the new turn names the new folder. A Codex agent started with `codex exec` is never carried.

## The record of each place

Each line of `agent-pool.jsonl` (see [the agent pool](agent-pool.md#the-record-of-each-place)), for Claude Code and Codex alike, gains `start`:

- `resumed` means the agent resumed a session of its own: Archon's `thread/resume` or `thread/fork`, `codex exec resume`, or Claude Code's `--resume` or `--continue`. The session is never swapped for another one; a `thread/fork` is only [attached to its source](codex-chat-list.md#how-it-works).
- `carried` means the pool continued another run's session, and `from` names that session.
- `fresh` means anything else. While `agentPool.continue.codex` is set, `freshBecause` says why, for example `the newest idle session was idle 300 s, over idleSeconds 240` or `agentPool.continue covers Codex only`.

Without `continue`, no session is carried and no idle record is kept. The command line stays unchanged, and only the requests that [keep a session out of the chat list](codex-chat-list.md#how-it-works) differ.

## Providers in this project's profiles

The figures below were read on 2026-12-16 from the pages named in each row.

| Provider | Can the pool continue a session? | How long the cache lives after its last use | What a cached read costs | Source |
|---|---|---|---|---|
| Codex (`codex-builds`, `codex`: a ChatGPT plan login) | Yes, with `agentPool.continue.codex` | At least 30 minutes for GPT-5.6 and later, refreshed by each read; earlier models typically 5 to 10 minutes, up to an hour | On a ChatGPT plan, GPT-6.3 Astra's cached input costs 10 credits per million tokens against 200 for uncached input, with no separate charge for cache writes; with an API key, 0.05× the input rate for GPT-6.3 Astra and 0.1× for most other models | OpenAI's prompt caching guide (developers.openai.com/api/docs/guides/prompt-caching) and Codex pricing (learn.chatgpt.com/docs/pricing) |
| Claude Code (`claude-personal`, `claude-subscription`, `claude-api`, the Claude steps of `codex-builds`) | No: it loads its instructions again and carries its whole history along, which costs more than a fresh start | 5 minutes, refreshed free on each use; 1 hour at extra cost | 0.1× the base input price; 0.05× for Claude Opus 5.5 and Sonnet 5.5 | Anthropic's prompt caching page (platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| Pi with Anthropic models (`pi`) | No: the pool does not wrap Pi steps | Anthropic's rules apply to the requests Pi sends: 5 minutes, refreshed on each use. Pi's own retention setting could not be confirmed, because its documentation site did not load | As for Claude: 0.1× the base input price, 0.05× for Opus 5.5 and Sonnet 5.5 | Anthropic's prompt caching page, as above |

The provider's cache matches the text a request begins with, so a fork read inside the cache lifetime can have its earlier text billed at the cached rate; a real run's `cached_input_tokens` shows whether it was. `idleSeconds` therefore stays below the shortest lifetime the model's provider states.

## Seeing whether carrying pays

`hb metrics` counts a step whose line reads `carried` as its own start, `carried`, never as fresh and never as Archon's `resumed`, and leaves it out of the first-request cache figures of fresh sessions (DH-2266). For each model cohort, and never across cohorts, it shows:

- for each workflow step, the carried and the fresh starts side by side: their count, and the cached and uncached input tokens of the whole step (`pool.start.count`, `pool.start.cached_input`, `pool.start.uncached_input`);
- the cohort's completed tasks with at least one carried step beside those without, with spend per completed task, median review rounds and first-pass builds (`carriedTasks` in `hb metrics --json`, the `Tasks with a carried step` and `Tasks without a carried step` lines in the text report).

To repeat the comparison, use an authorized existing `hb metrics --json` export and matching run summaries. Within each workflow, provider, model and effort cohort, group completed tasks by whether any step carried. Include all attempts for each task. Report each group's size and first-pass fraction, then divide total input, cached input, uncached input (total minus cached), output and retries by completed tasks. Count notice tokens in input once. Mark missing measures unknown. Step counts alone cannot show savings, and more retries can offset a cheaper start.

A run's page labels such a step `carried from another run`. See [the agent pool](agent-pool.md#seeing-the-waits-and-what-fresh-starts-cost) for every pool measure.
