# Archon provider receipt for offline tests

`receipt.json` is the install receipt of the Claude provider plugin, `coleam00/Archon/plugins/provider-claude`, at tag v0.13.2
(commit b8d01782fac602231a95685dabf42cc0edb0f1c1), copied unchanged from an install of that tag. It holds the plugin's manifest and
descriptor only; no credentials and no machine paths.

`archon validate` needs the provider to be installed, and reads that from the receipt alone. Tests copy this file into the
Archon home they use (`plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json`), so a validation runs with no
network and no provider download. Replace the file only when the pinned Archon version changes.
