---
name: hb-delegate
description: Delegate named files for a question or code-writing task.
---

Run `node <installed-skill>/delegate.mjs bulk-read --question "question" --file path` or `node <installed-skill>/delegate.mjs code-write --spec "specification" --reference path --output path` from the project root. Repeat `--file` or `--reference` for each named input. The invoking project's `harness.json` selects `delegation.provider` and optionally `delegation.model`. DeepSeek sends the question or specification and named file contents to DeepSeek using `DEEPSEEK_API_KEY`; use only when that recipient is approved. Codex currently fails closed because its filesystem isolation is not implemented. Review delegated answers and code before use.
