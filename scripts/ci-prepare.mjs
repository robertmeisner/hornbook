// Hosted-run preparation: node scripts/ci-prepare.mjs, run by ci.yml after setup-node and before npm test.
// A fresh runner lacks the tools this machine has installed, so the suite's real-Archon tests would fail. This runs
// `hb tools` from this checkout, as a child of this script (so the agent-session gate sees no agent): it downloads the
// tools pinned in hornbook.lock.json into the home's tool store and runs `archon provider add` for each provider this
// project configures, which puts the provider plugins in the Archon home (~/.archon/plugins when ARCHON_HOME is unset).
// The suite also validates a release with Codex steps (test/workflow-plugins.test.mjs), so the pinned Archon adds the
// codex provider too. Exits non-zero naming the step that failed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fail = (step, r) => {
  console.error(`ci-prepare: ${step} failed (${r.error?.message ?? `exit ${r.status}`})`);
  process.exit(1);
};
const opts = { cwd: root, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true };
const tools = spawnSync(process.execPath, [path.join(root, 'bin', 'hb.mjs'), 'tools'], opts);
process.stdout.write(tools.stdout ?? '');
if (tools.error || tools.status !== 0) fail('hb tools', tools);
// hb tools prints the installed tools' paths as JSON.
const archon = JSON.parse(tools.stdout).archon;
const codex = spawnSync(archon, ['provider', 'add', 'codex'], { ...opts, env: { ...process.env, DO_NOT_TRACK: '1' } });
process.stdout.write(codex.stdout ?? '');
if (codex.error || codex.status !== 0) fail('archon provider add codex', codex);
console.log('ci-prepare: ok');
