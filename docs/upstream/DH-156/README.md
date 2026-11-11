# DH-156: draft upstream bug report for Archon (worktree `safe.directory` on Windows)

This folder holds a draft issue for coleam00/Archon about the global Git config that Archon's worktree setup rewrites on Windows. The draft was written from the v0.13.2 source, with read-only upstream searches.

Status: drafted. Not filed, not pushed, not committed. The reproduction was replayed as written on 2026-11-07 (with its stated prerequisite); the publication gate is in `review.md`.

- Target: `coleam00/Archon` (issue, MIT). Release checked: v0.13.2, commit `b8d01782fac602231a95685dabf42cc0edb0f1c1`. `dev` not checked.
- Proposed title: `Windows: worktree setup rewrites the global Git config and can fail with "Permission denied"`
- Body: `texts/issue.md`, headings from the shipped bug report template. Title is not part of the body.

Files:

- `README.md`: this file.
- `evidence.md`: source permalinks at the release commit, related issues and PRs, the exact search commands with dates and hits, and open points.
- `review.md`: pre-publication checks with commands and results, and the verdict (not ready to file; blocking items listed).
- `texts/issue.md`: the issue body.
