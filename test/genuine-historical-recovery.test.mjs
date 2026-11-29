import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runWorkflow } from '../src/archon.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { importHost } from '../src/host.mjs';
import { storeDir, treeHash, walk } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const platform = `${process.platform}-${process.arch}`;
const asset = {
  'linux-x64': ['archon-linux-x64', '996d9989933bd7214645840723c48a803e781256435a0f0d22eb4fe645985bab'],
  'darwin-arm64': ['archon-darwin-arm64', '784cc0fc070edb046f410d1d5de6b30a925fb40ecf1f70a2de23731048c6d3a4'],
  'win32-x64': ['archon-windows-x64.exe', 'aebc48ee8422ce9fbe426af730e17261f058923cd27293b46254d1cf9555744c'],
}[platform];
// The two record contracts the verified reader supports: the legacy engine and the current pin (DH-1153).
const CASE = [
  { version: '0.14.0', asset },
  { version: '0.17.1', asset: {
    'linux-x64': ['archon-linux-x64', '5e5b3c7f5ce602381b477d2258e97b6541a529c9539d042c6b4f2f6da547720f'],
    'darwin-arm64': ['archon-darwin-arm64', '941dbdf70912a7285ad41354bce7ababa9b6e00e79ff4279fc4e34365060cd10'],
    'win32-x64': ['archon-windows-x64.exe', '34d5121004aeebdb6cb15655c395138166b8c4fdf47b5f99a2b5eb90cb8efff3'],
  }[platform] },
].filter((c) => c.asset);
const installedEngine = (store, version, file) => store && path.join(store, 'tools/archon', version, file);

test('installed Archon follows a custom HB_HOME', () => {
  const custom = path.join(TEST_TMP, 'custom-home');
  const env = isolatedEnv({ HB_HOME: custom }, path.join(TEST_TMP, 'outer'));
  const nested = isolatedEnv(env, path.join(TEST_TMP, 'inner'));
  assert.equal(nested.HB_TEST_SOURCE_STORE, storeDir({ HB_HOME: custom }));
  for (const { version, asset: files } of CASE) {
    assert.equal(installedEngine(nested.HB_TEST_SOURCE_STORE, version, files[0]), path.join(custom, `.hornbook/tools/archon/${version}`, files[0]));
  }
});

for (const { version, asset: files } of CASE) {
  test(`real Archon ${version} failed task is recorded after a newer activation`, async () => {
    const installed = installedEngine(process.env.HB_TEST_SOURCE_STORE, version, files[0]);
    assert.ok(installed && fs.existsSync(installed), `pinned Archon ${version} executable is required at ${installed ?? `an unsupported platform (${platform})`}`);
    assert.equal(createHash('sha256').update(fs.readFileSync(installed)).digest('hex'), files[1]);
    const root = fs.mkdtempSync(path.join(TEST_TMP, 'genuine-recovery-'));
    const { project } = setup(1);
    const home = path.join(root, 'home');
    const target = path.join(home, '.dev-harness/tools/archon', version, files[0]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(installed, target);
    fs.chmodSync(target, 0o755);
    const base = path.join(root, 'archon-home');
    const oldEnv = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME };
    process.env.HB_HOME = home;
    process.env.ARCHON_HOME = base;
    try {
      const revision = git(process.cwd(), 'rev-parse', 'cd9b31de06c87ee1fa6d298940bd2ea3bf4fe6d1');
      const historical = path.join(root, 'historical');
      fs.mkdirSync(historical);
      const archive = spawnSync('git', ['archive', revision, 'bin', 'src', 'components/backlog/lib', 'package.json', '.harness/releases/hornbook-0.12.127/archon/harness/.shared'], { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      assert.equal(archive.status, 0, String(archive.stderr));
      const unpack = spawnSync('tar', ['-xf', '-', '-C', historical], { input: archive.stdout, windowsHide: true });
      assert.equal(unpack.status, 0, String(unpack.stderr));
      const builder = { revision, fingerprint: treeHash(historical, walk(historical).filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) };
      importHost(process.cwd(), builder, { HB_HOME: home });
      const tools = { archon: { version, bin: { [platform]: files[0] }, assets: { [platform]: { name: files[0], sha256: files[1] } } } };
      const originalWorkflow = git(process.cwd(), 'show', `${revision}:.harness/releases/hornbook-0.12.127/archon/harness/harness-task/harness-task.yaml`);
      const reviewSchema = originalWorkflow.match(/^  - id: review-r1\n[\s\S]*?^(    output_format:\n[\s\S]*?)(?=^    prompt:)/m)?.[1];
      assert.ok(reviewSchema);
      const workflow = `name: harness-task\ndescription: model-free failed task fixture\nnodes:\n  - id: provenance # hb:gate\n    bash: |\n      node .archon/workflows/harness/.shared/gate.mjs provenance "$ARTIFACTS_DIR" "$WORKFLOW_ID" harness-task "$ARGUMENTS"\n      node .archon/workflows/harness/.shared/gate.mjs run-message "$ARTIFACTS_DIR" "$ARGUMENTS"\n  - id: implement\n    depends_on: [provenance]\n    bash: |\n      mkdir -p "$ARTIFACTS_DIR/suggestions"\n      echo '[{"kind":"harness","change":"Improve fixture guidance","evidence":"fixture"}]' > "$ARTIFACTS_DIR/suggestions/implement.json"\n      exit 1\n  - id: review-r1\n    depends_on: [implement]\n${reviewSchema}    bash: echo unused\n`;
      const install = (id) => {
        const dir = path.join(project, '.harness/releases', id);
        fs.mkdirSync(path.join(dir, 'archon/harness'), { recursive: true });
        fs.cpSync(path.join(historical, '.harness/releases/hornbook-0.12.127/archon/harness/.shared'), path.join(dir, 'archon/harness/.shared'), { recursive: true });
        const lockFingerprint = writeLock(dir, tools);
        fs.writeFileSync(path.join(dir, 'archon/harness/.shared/identity.json'), JSON.stringify({ release: id, lockFingerprint, provider: 'fixture', model: 'none', effort: 'none' }));
        const facts = writeWorkflows(dir, { 'harness-task': ['provenance'] }, { 'harness-task': workflow });
        const content = releaseContent(dir);
        fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, content, lockFingerprint, builder, skills: {}, ...facts, archon: {}, tools }));
        installWorkflows(project, dir);
        const active = { release: id, content, lockFingerprint, builder };
        fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(active));
        fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: id, files: ledgerFiles(dir), preexisting: {}, reused: {} }));
        return active;
      };
      const old = install('genuine-old');
      fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(project, 'docs/costs.md'), '<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n');
      git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
      git(project, 'commit', '-qm', 'old release');
      git(project, 'push', '-q', 'origin', 'main');
      makeReady(project, 'DH-1');
      task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
      const interrupt = { on() {}, off() { throw new Error('fixture interrupted before recording'); } };
      await assert.rejects(runWorkflow(project, 'harness-task', '', { task: 'DH-1', actor: 'codex:w1', signals: interrupt }), /fixture interrupted before recording/);
      const lines = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      const launch = lines.find((line) => line.run && line.deliveryLaunch);
      assert.ok(launch, `the real host wrote launch proof: ${fs.readdirSync(path.join(project, '.harness')).filter((f) => f.startsWith('last-run-')).map((f) => fs.readFileSync(path.join(project, '.harness', f), 'utf8')).join('\n')}`);
      const runHome = engineHome(version, { ARCHON_HOME: base });
      const query = spawnSync(target, ['workflow', 'get', launch.run, '--verbose', '--json'], { cwd: project, encoding: 'utf8', env: { ...process.env, ARCHON_HOME: runHome }, windowsHide: true });
      assert.equal(query.status, 0, query.stderr);
      const detail = JSON.parse(query.stdout);
      assert.equal(detail.status, 'failed');
      const art = path.join(path.dirname(path.dirname(detail.transcript_path)), 'artifacts/runs', launch.run);
      const provenance = JSON.parse(fs.readFileSync(path.join(art, 'provenance.json')));
      assert.equal(provenance.release, old.release);
      assert.equal(provenance.baseline, detail.checkout_baseline.commit);
      assert.equal(fs.existsSync(path.join(art, 'run-record.json')), false);
      const current = install('genuine-current');
      git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
      git(project, 'commit', '-qm', 'new release');
      for (const active of [current, null]) {
        const expected = active ?? install('genuine-uncommitted');
        const result = spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'run', '--check', launch.run, '--as', 'codex:w1', '--project', project, '--json'], { encoding: 'utf8', env: process.env, windowsHide: true });
        assert.equal(result.status, 1, result.stderr);
        const output = JSON.parse(result.stdout);
        assert.equal(output.status, 'failed', `${result.stdout}\n${result.stderr}`);
        assert.equal(output.verdict, 'blocked');
        assert.equal(output.recorded.task, 'DH-1');
        assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'))).release, expected.release);
      }
      const record = JSON.parse(fs.readFileSync(path.join(art, 'run-record.json')));
      assert.equal(record.provenance.release, old.release);
      assert.equal(record.baseline, detail.checkout_baseline.commit);
      const history = task(project, ['history', '--task', 'DH-1', '--json']);
      const entry = history.history.find((item) => item.type === 'run');
      assert.ok(entry);
      const receipt = JSON.parse(git(project, 'show', `${history.ledger}:${entry.receipt}`));
      assert.equal(receipt.run, launch.run);
      assert.equal(receipt.verdict, 'blocked');
      assert.equal(receipt.release, old.release);
      assert.equal(receipt.checkout_baseline, detail.checkout_baseline.commit);
      assert.ok(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').includes(launch.run));
      assert.ok(fs.readFileSync(path.join(project, '.harness/steps.jsonl'), 'utf8').includes(launch.run));
      assert.equal(JSON.parse(fs.readFileSync(path.join(art, 'suggestions.json')))['harness|Improve fixture guidance'].status, 'kept');
      assert.doesNotMatch(fs.readFileSync(path.join(project, 'docs/costs.md'), 'utf8'), /\nold\n/);
    } finally {
      for (const [key, value] of Object.entries(oldEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
