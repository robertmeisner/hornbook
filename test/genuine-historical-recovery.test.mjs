import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { engineHome } from '../src/archon-home.mjs';
import { storeDir } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { git, task } from './backlog-helpers.mjs';
import { enginePath, recoveryRoot, thawWorkflowSources } from './archon-fixtures.mjs';
import { CASE, failedTaskRun, historicalHost } from './historical-recovery-fixture.mjs';

const SHARED = fs.mkdtempSync(path.join(TEST_TMP, 'genuine-shared-'));
test.after(() => removeFolder(SHARED));
const HOST = historicalHost(SHARED);

test('installed Archon follows a custom HB_HOME', () => {
  const custom = path.join(TEST_TMP, 'custom-home');
  const env = isolatedEnv({ HB_HOME: custom }, path.join(TEST_TMP, 'outer'));
  const nested = isolatedEnv(env, path.join(TEST_TMP, 'inner'));
  assert.equal(nested.HB_TEST_SOURCE_STORE, storeDir({ HB_HOME: custom }));
  for (const { version, files } of CASE) {
    assert.equal(enginePath(version, nested.HB_TEST_SOURCE_STORE), path.join(custom, `.hornbook/tools/archon/${version}`, files[0]));
  }
});

test('overlapping recovery workspaces clean up independently', (t) => {
  const other = recoveryRoot(t);
  let cleanup;
  const root = recoveryRoot({ after(fn) { cleanup = fn; } });
  const base = path.join(root, 'archon-home');
  try {
    assert.notEqual(root, other);
    fs.mkdirSync(base);
    thawWorkflowSources(base);
  } finally {
    cleanup();
  }
  assert.equal(fs.existsSync(root), false);
  assert.ok(fs.existsSync(other));
  assert.throws(() => thawWorkflowSources(base), /Expected a disposable Archon fixture/);
});

for (const engine of CASE) {
  const { version } = engine;
  test(`real Archon ${version} failed task is recorded after a newer activation`, async (t) => {
    const { HB_HOME, ARCHON_HOME } = process.env;
    const root = recoveryRoot(t);
    t.after(() => {
      assert.equal(fs.existsSync(root), false);
      assert.equal(process.env.HB_HOME, HB_HOME);
      assert.equal(process.env.ARCHON_HOME, ARCHON_HOME);
    });
    const { project, base, target, install, old, launch, restore } = await failedTaskRun(engine, HOST, root);
    try {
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
      // A 67-character Windows scratch root leaves 21 characters to reach the proven 88-character base.
      assert.ok(base.length - process.env.HB_TEST_TMP.length <= 21, `engine base adds ${base.length - process.env.HB_TEST_TMP.length} characters`);
      assert.equal(path.dirname(root), process.env.HB_TEST_TMP);
      assert.doesNotMatch(fs.readFileSync(path.join(project, 'docs/costs.md'), 'utf8'), /\nold\n/);
    } finally {
      restore();
    }
  });
}
