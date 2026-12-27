---
name: hb-engineering
description: Practical design and debugging guidance for scoped engineering work. Use whenever you design, change, debug or review code or tests.
---

# Engineering guidance

These rules apply to code and tests; the last paragraph applies to any work. Work toward the approved outcome with the smallest complete change. Before changing code, trace callers, tests, config and user-visible effects. Reuse project patterns. Preserve validation, error handling and data. Check ownership before editing new paths. Paths and plans guide. Scope and exclusions bind.

When design choices matter, model data and states first, validate inputs at boundaries and keep it readable. Debug from evidence, find the first cause and verify actual behavior. Test observable outcomes with focused checks.

Follow your role and recorded delegation. Keep dirty or user-owned data in its owner's custody. Keep review independent. Respect spending, access and publication authority. Report exact commands and results with failures and limits. Claim only checks run. What could not be read is unknown, never empty, zero or fine: say so and why, and never save such a value over the real one. A default is right only where a missing value is normal.
