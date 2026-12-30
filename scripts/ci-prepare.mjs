// Hosted-run preparation: node scripts/ci-prepare.mjs, run by ci.yml after setup-node and before npm test.
// A fresh runner lacks the tools this machine has installed, so the suite's real-Archon tests would fail. This stages,
// from this checkout's lock (DH-1153), the engine the suite validates with even while the active release still pins an
// older one: the pinned executable is downloaded and verified, and the matching-tag provider plugins are registered
// beside it (tools/archon/<version>/plugins), which is the credential-free fixture the tests copy from the source store.
// A candidate release named in engines.json uses the same provider setup, so workflows are validated on it before the pin moves.
// It also stages the retained 0.14.0 executable the historical-recovery and rollback cases need, verified against
// test/fixtures/archon/engines.json. A missing or mismatched byte fails here, never inside a test. Exits non-zero
// naming the step that failed.
import { prepareBrowser } from './ci-browser.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { retryRegistration } from '../src/provider-retry.mjs';
import { installTool } from '../src/tools.mjs';
import { readJson, run, storeDir } from '../src/util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = `${process.platform}-${process.arch}`;
const fail = (step, r) => {
  console.error(`ci-prepare: ${step} failed (${r.error.message})`);
  process.exit(1);
};
const asTool = (entry) => ({
  version: entry.version,
  tag: entry.tag,
  repo: entry.source.repo,
  assets: entry.assets,
  bin: { [platform]: entry.assets[platform]?.name },
});

// The providers the suite's real-engine validations load: the Claude-only releases and the mixed Claude/Codex release.
const PROVIDERS = ['claude', 'codex'];

async function stage(engine) {
  const bin = await installTool('archon', asTool(engine));
  const fixtureHome = path.join(storeDir(), 'tools/archon', engine.version);
  for (const provider of PROVIDERS) {
    try {
      const r = retryRegistration(() => run(bin, ['provider', 'add', provider], {
        cwd: root, env: { ...process.env, ARCHON_HOME: fixtureHome, DO_NOT_TRACK: '1' },
      }));
      process.stdout.write(r.stdout);
      process.stderr.write(r.stderr);
    } catch (error) { fail(`archon provider add ${provider}`, { error }); }
  }
  console.log(`ci-prepare: ok ${engine.version} ${bin} providers ${PROVIDERS.join(',')}`);
}

async function main() {
  await prepareBrowser(process.env);
  const locked = readJson(path.join(root, 'hornbook.lock.json')).components.archon;
  const { historical, candidate } = readJson(path.join(root, 'test/fixtures/archon/engines.json'));
  await stage(locked);
  if (candidate.version !== locked.version) await stage(candidate);
  // The retained engine for the historical cases; its fixture digest proves the downloaded bytes.
  const retained = await installTool('archon', asTool(historical));
  console.log(`ci-prepare: retained ${historical.version} ${retained}`);
}

main().catch((error) => fail('prepare', { error }));
