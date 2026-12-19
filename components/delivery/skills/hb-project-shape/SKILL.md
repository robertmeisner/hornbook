---
name: hb-project-shape
description: How to shape a project's files and checks so several agents can work on it at once without colliding. Use when you plan, groom, build or review work that adds, splits or reorganises files or checks.
---

# Project shape

These rules apply to any work kept in git, code or not. A unit of work is a feature, module, chapter, section, topic or data set. The rules keep parallel tasks in different files, so their changes merge without conflicts.

- One file per unit of work. A central file (a README, index, table of contents, glossary, bibliography or registry) holds only a one-line link or entry per unit, and a file that keeps drawing conflicts is split by unit: most merge conflicts land in the few central files every task appends to. A check or script that lists or counts the units is a central file and finds them itself.
- Shared keyed data (a dictionary, glossary, registry or reference list) is split per area, or declared additive so two tasks' new entries merge: in one long keyed file every task that adds a key collides with every other.
- A file past about 1,500 lines that several tasks touch is split by unit: a long shared file draws conflicts and is slow to read and review.
- A task's documentation and notes go to its unit's own page, not to a shared page: then the text of two tasks never lands in the same place.
- Where a project has automated checks, no check depends on the wall clock, the time of day, machine load, the order checks run in or the exact count of output lines: such checks fail at random when many agents run them at once on a busy machine.
- A shared limit that changes raise (a size cap, a count) keeps headroom and no per-change history line, so two changes never edit the same line; the change that uses the headroom up raises it by a full reserve.
- Where a project has automated checks, each unit's checks sit in a file of their own that runs alone within the project's `testBudget.fileSeconds`, or 60 seconds, with a configured way to rerun a single check: an agent then checks its own change quickly and retries a failure without the whole suite.
- Test scratch goes in a temporary folder held in memory where the machine has one and is removed after the check: scratch many checks write to disk at once slows every agent.

A reviewer reports a break of these rules as a should finding, and as a blocker only when the break causes a defect.
