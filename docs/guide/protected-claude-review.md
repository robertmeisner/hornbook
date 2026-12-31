# Hornbook guide: protected Claude review

This page shows how to run a protected code recheck (`--require-step-boundary`) when the review step is Claude, with a dedicated Anthropic key the reviewer cannot read.

The Codex route and the confinement are in [Protected code rechecks](runs.md#protected-code-rechecks); this page adds only what differs for Claude.

## What you need

- Everything [Protected code rechecks](runs.md#protected-code-rechecks) asks of the host: Linux x64, system Python 3, Landlock ABI 6 or later, seccomp, user, mount, PID and IPC namespaces, a clean trusted checkout with the active release committed, and the installed Archon 0.21.2 executable.
- The installed Archon 0.21.2 Claude provider (`coleam00/Archon/plugins/provider-claude`, protocol 8). Hornbook compares its executable and receipt with the pinned hashes before it stages anything and again while staging.
- An installed release whose `hornbook-recheck.review` step is bound to Claude and has no environment key.
- A **dedicated** Anthropic API key, used for protected reviews only.
- A trusted Claude executable with an absolute path that only its owner can modify, of Claude Code 2.1.327 or newer. Archon 0.21.2 starts no Claude step on an older one.

## Setup

```sh
export HB_STEP_BOUNDARY_ANTHROPIC_API_KEY=<the dedicated key>
export HB_STEP_BOUNDARY_CLAUDE_BIN=/absolute/path/to/claude
hb doctor --all
hb run hornbook-recheck --task APP-7 --subject code --require-step-boundary --preflight
hb run hornbook-recheck --task APP-7 --subject code --require-step-boundary --as human:maintainer
```

`hb doctor --all`, `--preflight` and the launch give one reason for the same setup. Each of these is refused, and the reason names the variables, never a value:

- a missing, blank or malformed key (a key is `sk-ant-` followed by letters, digits, `-` or `_`);
- a key equal to an ordinary credential variable (`ANTHROPIC_API_KEY`, `CLAUDE_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`) or to the key variable of one of the release's provider profiles (a Claude account's, or a Pi account's Anthropic variable), so a key you use elsewhere is never lent to a review;
- a relative, missing, unreadable or group- or world-writable Claude executable;
- a Claude executable older than 2.1.327: the reason names its version and the one needed. To read the version, hb runs the program with `--version`, without the key. When it gives none, nothing is refused, and `hb doctor`, the preflight and the start of the review say that the version is unknown;
- an explicit `--profile`: a protected recheck keeps its dedicated account, and there is no fallback to another provider or sign-in.

## The trust boundary

The key never enters the confinement. The launching process hands it to the supervisor, which holds it in memory and serves a loopback helper outside the reviewer's file and process reach. The reviewer's Claude client gets only a per-run random token and the helper's address as its API address. The helper checks the token, forwards requests for the Anthropic API paths (`/v1/...`) over TLS, and adds the real key to each forwarded request. The key is not in the launch record, the arguments, the environment or any file of the run, so the reviewer cannot read it from its environment, `/proc`, `/home`, `/tmp`, the input folders or a project hook. A project hook or settings file in the reviewed checkout runs with the token, never the key.

What the reviewer can do is use Claude through the helper for the length of the run: the token lets it call the Anthropic API with your key, as the review itself does. Use a key with its own spend limit that you are willing to make available to the review. As with the Codex route, provider traffic is allowed and there is no network-destination filter.

The checkout, the installed workflow, task scripts, tools and the plugin stay read-only, and everything else about the confinement, the launch record, the proposal digest and the receipt checks is the same as for Codex. Hornbook refuses a launch record or evidence that names another provider, model, receipt or digest than the one the host staged. The Claude route stages no Codex file.

## When the key fails

If Anthropic answers the helper with 401 or 403, the helper gives the client a fixed error with no upstream text, the supervisor ends the run as failed and records that the dedicated key was rejected. Nothing is retried, no other key or provider is tried, and the key text appears nowhere. When the run ends, successfully or not, the helper stops and the key leaves the supervisor's memory with it; `hb run --check` reads the result as for any protected run.

## Limits

- Linux x64 only, Archon 0.21.2 only, one review step bound to Claude or to Codex. Pi and other hosts are refused.
- The offline tests use synthetic keys and a stand-in client. One pin-gated test (`HB_STEP_BOUNDARY_TEST_PIN_DIR`) runs the real pinned Archon and Claude provider plugin in the staged boundary against the stand-in client and a loopback API: the provider takes its client from `CLAUDE_BIN_PATH`, passes its environment through, and the client reaches the helper with the run token. The review's environment sets `IS_SANDBOX=1` for this route only, because the provider refuses a root user otherwise and the boundary's user namespace maps root inside the sandbox.
- A release that cannot be verified, a dotenv file committed in the trusted checkout, or a failed boundary check refuses before any step starts.

## Recovery

Fix the reason shown by `hb doctor --all`, preflight or the launch, then start a fresh protected run; resume and adoption are not available. If a key may have been exposed, revoke it at Anthropic and set a new dedicated key. Cancel a held review with `hb run --cancel <run-id>`. After a release that changed this route, confirm one protected Claude review before the coordinator rolls the release back or forward.
