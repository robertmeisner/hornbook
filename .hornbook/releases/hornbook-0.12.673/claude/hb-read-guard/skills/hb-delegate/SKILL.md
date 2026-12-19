---
name: hb-delegate
description: Send named project files to DeepSeek for an interactive bulk read or code write. Use when, in an interactive session of a project with delegation configured, you want DeepSeek to read many named files or write code from them.
---

# Delegate named files

Use in an interactive Claude Code project from its root on Linux or macOS. Set `"delegation": { "provider": "deepseek" }` in `hornbook.json` or the project's sole legacy manifest. The optional `delegation.model` defaults to `deepseek-flash`. Keep `DEEPSEEK_API_KEY` in the authorized operator's interactive environment and use only the owner's existing approved recipient and spend limits.

An authorized person sets `approved_usd` to the approved per-request amount in US dollars and runs the approval command in an interactive terminal.

```sh
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs approve --spend-usd "$approved_usd" --provider deepseek
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs bulk-read --question "How does this work?" --file src/main.mjs
node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs code-write --spec "Write a unit test" --reference src/main.mjs --output test/main.test.mjs
```

Repeat `--file` or `--reference` to select regular files. The request includes the question or specification and only those files, labeled by project-relative path. All paths and symlink targets must stay within the real project root. Use paths without `..` and keep directories and symlinks stable during the invocation. Bulk read prints the answer. Code write replaces the specified output atomically after a complete answer and preserves its ordinary permission bits. Review generated code before using it.

The allowance records the operator's identity and per-request spend cap in `HB_HOME/delegation-allowance.json` with mode `0600`. With `HB_HOME` unset it uses the home directory. A trusted operator and account are required. The file and workflow markers provide no isolation between processes under that account.

The command refuses ambiguous or invalid configuration, unsupported models or hosts, a missing key and allowances that are missing, invalid, unverifiable or below the worst-case request cost. Redirects, refusals and malformed or incomplete replies fail and preserve existing output.

Either Archon workflow marker closes approval and transport, including partial or invalid context. In a workflow read a range with offset and limit or search.
