# Archon provider receipt for offline tests

`receipt.json` is the install receipt of the Claude provider plugin, `coleam00/Archon/plugins/provider-claude`, at tag v0.13.2
(commit b8d01782fac602231a95685dabf42cc0edb0f1c1), copied unchanged from an install of that tag. It holds the plugin's manifest and
descriptor only; no credentials and no machine paths.

It is a **protocol 3** receipt, the contract of Archon 0.14.0. The harness pin is now Archon 0.18.0, whose engine refuses a
protocol-3 provider (`uses protocol 3, but this Archon requires protocol 4`), so this file is no longer the input for the
pinned engine. The tests that load a workflow on the pinned engine copy the matching-tag v0.18.0 receipt that
`node scripts/ci-prepare.mjs` registers beside the engine in the source store (`tools/archon/0.18.0/plugins`, through
`test/archon-fixtures.mjs`). This file stays as the historical protocol-3 input from which the retained 0.14.0 receipt is
derived for `test/archon-provider-move.test.mjs` and the heavy benchmark; both rewrite its tag and descriptor version.

Tests copy the receipt into the Archon home they use (`plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json`),
so a validation runs with no network and no provider download, and the person's home is not read. Replace the file only when
the retained 0.14.0 offline fixture changes.
