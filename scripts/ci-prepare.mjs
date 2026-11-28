// Hosted-run preparation: node scripts/ci-prepare.mjs, run by ci.yml after setup-node and before npm test.
// A fresh runner lacks the tools this machine has installed, so the suite's real-Archon tests would fail. This runs
// `hb tools` from this checkout, as a child of this script (so the agent-session gate sees no agent): it downloads the
// tools pinned in hornbook.lock.json into the home's tool store and runs `archon provider add` for each configured
// provider, which puts the provider plugins in the Archon home (~/.archon/plugins when ARCHON_HOME is unset).
// Exits with hb tools' status.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const r = spawnSync(process.execPath, [path.join(root, 'bin', 'hb.mjs'), 'tools'], { cwd: root, stdio: 'inherit', windowsHide: true });
if (r.error || r.status !== 0) console.error(`ci-prepare: hb tools failed (${r.error?.message ?? `exit ${r.status}`})`);
process.exit(r.error || r.status === null ? 1 : r.status);
