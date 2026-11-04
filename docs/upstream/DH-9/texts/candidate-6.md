**Describe the bug**

Any change saved to `backlog/config.yml` rewrites the whole file from the keys Backlog.md knows. A top-level key it does not know, and any comment, is removed. Task, draft, document and decision files keep unknown frontmatter keys since BACK-747 (#918) and BACK-748 (#1091); the config file does not.

**To Reproduce**

In an empty directory:

```bash
backlog init "Demo" --defaults --no-git --integration-mode none > /dev/null
printf '# Settings for our release tooling\nrelease_channel: "beta"\n' >> backlog/config.yml
cp backlog/config.yml config-before.yml
backlog config set maxColumnWidth 25
diff config-before.yml backlog/config.yml
```

Output:

```text
Set maxColumnWidth = 25
6c6
< max_column_width: 20
---
> max_column_width: 25
16,17d15
< # Settings for our release tooling
< release_channel: "beta"
```

**Expected behavior**

Only `max_column_width` changes. The `release_channel` key and the comment stay in the file as written.

**Environment**

- OS: Windows 11 x64, Git Bash
- Backlog.md: 1.55.3 release binary (`backlog-bun-windows-x64.exe`). The same output comes from `main` at 3a296c0 run from source with Bun 1.4.4.

**Additional context**

`saveConfig` in [`src/file-system/operations.ts`](https://github.com/MrLesk/Backlog.md/blob/3a296c0f6f949b31e458b849b9617702c56c1023/src/file-system/operations.ts#L2277-L2291) writes the output of `serializeConfig` ([L2438-L2480](https://github.com/MrLesk/Backlog.md/blob/3a296c0f6f949b31e458b849b9617702c56c1023/src/file-system/operations.ts#L2438-L2480)), which builds the file line by line from a fixed list of known `BacklogConfig` fields. Nothing from the existing file is carried over, so unknown keys and comments are lost. The same writer is used by `backlog config set`, the web settings page (`src/server/index.ts`), the TUI board's hide-empty-columns toggle, the Definition of Done MCP tools, the advanced settings wizard, config migration and prefix migration.

A fix in the spirit of the frontmatter preservation would keep the raw lines of top-level keys that `BacklogConfig` does not own, together with comments, and write them back after the known keys, or update only the changed key in place.
