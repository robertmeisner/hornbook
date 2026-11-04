## Problem

A running `archon serve` keeps the provider list it loaded when it started. After `archon provider add <id>`, the CLI accepts workflows that use the new provider, but the server still rejects them with `Provider '<id>' is not installed` and leaves them out of `GET /api/workflows`. The console looks workflows up in that list, so it reports `Workflow not found: <name>` for each of them. Restarting the server fixes it.

## Why

`archon provider add` is the documented way to add a provider, and its output gives no hint that a running server has to be restarted. The message the server returns tells the user to run the command they have just run, and the console's "Workflow not found" points away from the cause.

## Desired outcome

A server that is already running accepts a workflow that uses a provider installed after it started, or says clearly that it must be restarted to load the provider.

## Acceptance

- [ ] After `archon provider add codex` while `archon serve` is running, `GET /api/workflows?cwd=<project>` lists a workflow that uses `provider: codex`, without a restart, or its error names the restart as the fix.
- [ ] The console shows that workflow instead of `Workflow not found`.

## Evidence

### Reproduction

Start from an Archon home where the Codex provider is not installed. In an empty directory, with Git Bash on Windows, create a project and register it by running a bash-only workflow once:

```bash
mkdir archon-demo && cd archon-demo
git init -q -b main
mkdir -p .archon/workflows
cat > .archon/workflows/hello.yaml <<'EOF'
name: hello
description: One bash step
nodes:
  - id: hi
    bash: echo hi
EOF
cat > .archon/workflows/codex-demo.yaml <<'EOF'
name: codex-demo
description: A workflow whose only node uses the Codex provider
provider: codex
nodes:
  - id: ask
    prompt: Say hello.
EOF
git add -A && git commit -qm "add workflows"
archon workflow run hello --no-worktree > run.log 2>&1
```

In a second terminal, in the same directory, start the server:

```sh
archon serve --port 3191
```

Back in the first terminal, install the provider and ask the CLI and the server about the workflow:

```bash
archon provider add codex > provider-add.log 2>&1
archon workflow list | grep -A2 codex-demo
curl -s "http://localhost:3191/api/workflows?cwd=$(pwd -W)" | grep -o '"errors":\[[^]]*\]'
```

Stop the server and start it again with the same command, then ask once more:

```bash
curl -s "http://localhost:3191/api/workflows?cwd=$(pwd -W)" | grep -o '"name":"codex-demo"'
```

### Observed

Before the restart, the CLI lists the workflow while the server rejects it:

```text
  codex-demo
    A workflow whose only node uses the Codex provider
    Provider: codex
"errors":[{"filename":"codex-demo.yaml","error":"Provider 'codex' is not installed. Add it with: archon provider add codex","errorType":"validation_error"}]
```

After the restart, the server lists it:

```text
"name":"codex-demo"
```

### Expected

The first `curl` already lists `codex-demo`, as the CLI does.

### Environment

- Archon version or commit: CLI v0.13.2 release binary (`archon-windows-x64.exe`, commit b8d01782) with its downloaded server and web UI. The code path below is unchanged on `dev` at 755cfad79ac8.
- Platform or adapter: Web (console and REST API)
- Database: SQLite
- OS: Windows 11 x64, Git Bash

## Constraints and related work

- Related issues or PRs: none found.
- Solution steering: Hint. The server calls `registerHostProviders()` once, when [`packages/server/src/index.ts`](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/server/src/index.ts#L40) loads. That function ([`packages/core/src/providers/register-host-providers.ts`](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/core/src/providers/register-host-providers.ts#L14-L34)) reads the plugins directory with `loadProviderPlugins(getPluginsPath(), …)` and fills the in-process registry. Nothing reads the directory again, so workflow parsing on the server keeps failing `unknownProviderError` ([`packages/workflows/src/loader.ts` L263](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/workflows/src/loader.ts#L263)) for a provider installed later. `getWorkflowGraph` ([`packages/web/src/experiments/console/skills/workflows.ts`](https://github.com/coleam00/Archon/blob/755cfad79ac8c66b03768479fcf7acdcab8691a3/packages/web/src/experiments/console/skills/workflows.ts#L81-L87)) then cannot find the workflow in the list and throws `Workflow not found`. Reloading provider plugins when the plugins directory changes, or before discovery when a workflow names a provider the registry does not have, would cover this. A shorter step would be for `archon provider add` to say that a running server must be restarted.
