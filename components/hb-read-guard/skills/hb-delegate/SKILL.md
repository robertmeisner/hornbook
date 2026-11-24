---
name: hb-delegate
description: Delegate named files for a question or code-writing task.
---

From the project root, run:

```sh
node <installed-skill>/delegate.mjs bulk-read --question "question" --file path
node <installed-skill>/delegate.mjs code-write --spec "specification" --reference path --output path
```

Replace `<installed-skill>` with `.claude/skills/hb-read-guard/skills/hb-delegate` for Claude Code or `.agents/skills/hb-delegate` for Codex. Repeat `--file` or `--reference` for each named input. Review answers and generated code.

Use `delegation.provider` and optional `delegation.model` in `hornbook.json`, or in legacy `harness.json` when it is the only manifest. Codex is the default. It uses OpenAI sign-in and low effort in a fresh Linux sandbox. Add `--codex` from an interactive terminal when a redirect-refusing transport is available. The current launcher refuses before dispatch when that transport is unavailable. DeepSeek requires explicit `"provider": "deepseek"`, an approved recipient, and `DEEPSEEK_API_KEY`. A person records a standing allowance with `delegate.mjs approve --spend-usd <N> --provider <codex|deepseek>` before interactive use.

Workflow nodes can use bounded reads and search. Stateless DeepSeek in a workflow requires launch approval and a cumulative run budget. An interactive allowance or an environment opt-in alone grants no workflow authority.
