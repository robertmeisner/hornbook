// A failed task run of real Archon is recorded by a later release (`hb run --check`, the verified recovery reader).
//
// DH-1820: that check rewrites docs/costs.md from every known Archon home, as an ordinary check does, never from the run's
// own home alone; when a home cannot be listed the page stays byte for byte as it was and stderr says `cost record not
// updated`. The case of the pinned Archon covers it in its two checks (DH-3007): the run's own home is real Archon, and the
// second home is the legacy base home, read by a stand-in shell script that prints legacy-runs.json for `workflow runs` and
// an empty list for `project list`, and exits 1 otherwise (and for `workflow runs` too while that file is missing). An
// installed release pinned to the legacy engine in the active release's history keeps that home counted even while its list fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { engineHome, LEGACY_ENGINE } from '../src/archon-home.mjs';
import { storeDir, treeHash, writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv } from './run-suite.mjs';
import { git, task } from './backlog-helpers.mjs';
import { enginePath, pinnedEngine, recoveryRoot, thawWorkflowSources } from './archon-fixtures.mjs';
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

// The legacy home beside the run's own. `known` names it in the active release's history, which an installed release rewrites;
// `listable` lets its stand-in engine list one run.
function legacyHome({ project, home, root }) {
  const legacy = path.join(project, '.harness/releases/legacy-engine'), activeFile = path.join(project, '.harness/active.json');
  fs.mkdirSync(legacy, { recursive: true });
  writeJson(path.join(legacy, 'release.json'), { id: 'legacy-engine', content: treeHash(legacy, []), gates: {}, tools: { archon: { version: LEGACY_ENGINE } } });
  const runsFile = path.join(root, 'legacy-runs.json');
  const standIn = path.join(home, '.dev-harness/tools/archon', LEGACY_ENGINE, 'archon-stand-in');
  fs.mkdirSync(path.dirname(standIn), { recursive: true });
  fs.writeFileSync(standIn, `#!/bin/sh\n[ "$1" = workflow ] && [ "$2" = runs ] && [ -f '${runsFile}' ] && exec cat '${runsFile}'\n[ "$1" = project ] && exec echo '{"projects":[]}'\nexit 1\n`, { mode: 0o755 });
  const row = { id: '1e9ac400-0000-4000-8000-000000000000', workflow_name: 'harness-task', status: 'completed', started_at: '2026-11-07T00:00:00Z', completed_at: '2026-11-07T00:01:00Z', user_message: 'DH-1', metadata: { workflow_source: { origin: project } } };
  return {
    known: () => writeJson(activeFile, { ...JSON.parse(fs.readFileSync(activeFile, 'utf8')), history: [{ release: 'legacy-engine' }] }),
    listable: () => fs.writeFileSync(runsFile, JSON.stringify({ runs: [row], total: 1 })),
  };
}

for (const engine of CASE) {
  const { version } = engine;
  test(`real Archon ${version} failed task is recorded after a newer activation`, async (t) => {
    const { HB_HOME, ARCHON_HOME } = process.env;
    const root = recoveryRoot(t);
    t.after(() => {
      assert.equal(fs.existsSync(root), false, 'clean-up: the fixture is still there');
      assert.equal(process.env.HB_HOME, HB_HOME, 'clean-up: HB_HOME');
      assert.equal(process.env.ARCHON_HOME, ARCHON_HOME, 'clean-up: ARCHON_HOME');
    });
    const { project, home, base, target, install, old, launch, restore } = await failedTaskRun(engine, HOST, root);
    try {
      const runHome = engineHome(version, { ARCHON_HOME: base });
      const query = spawnSync(target, ['workflow', 'get', launch.run, '--verbose', '--json'], { cwd: project, encoding: 'utf8', env: { ...process.env, ARCHON_HOME: runHome }, windowsHide: true });
      assert.equal(query.status, 0, `the old run: Archon cannot read it: ${query.stderr}`);
      const detail = JSON.parse(query.stdout);
      assert.equal(detail.status, 'failed', 'the old run: it did not fail');
      const art = path.join(path.dirname(path.dirname(detail.transcript_path)), 'artifacts/runs', launch.run);
      const provenance = JSON.parse(fs.readFileSync(path.join(art, 'provenance.json')));
      assert.equal(provenance.release, old.release, 'the old run: its release');
      assert.equal(provenance.baseline, detail.checkout_baseline.commit, 'the old run: its baseline');
      assert.equal(fs.existsSync(path.join(art, 'run-record.json')), false, 'the old run: it already has a record');
      const current = install('genuine-current');
      git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
      git(project, 'commit', '-qm', 'new release');
      // The stand-in legacy engine is a shell script, so Windows checks the recovery alone.
      const legacy = version === pinnedEngine().version && process.platform !== 'win32' ? legacyHome({ project, home, root }) : null;
      const costs = path.join(project, 'docs/costs.md'), untouched = fs.readFileSync(costs);
      for (const active of [current, null]) {
        const expected = active ?? install('genuine-uncommitted');
        legacy?.known();
        if (!active) legacy?.listable();
        const result = spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'run', '--check', launch.run, '--as', 'codex:w1', '--project', project, '--json'], { encoding: 'utf8', env: process.env, windowsHide: true });
        assert.equal(result.status, 1, `recovery: the exit status: ${result.stderr}`);
        const output = JSON.parse(result.stdout);
        assert.equal(output.status, 'failed', `recovery: the run's status: ${result.stdout}\n${result.stderr}`);
        assert.equal(output.verdict, 'blocked', 'recovery: the verdict');
        assert.equal(output.recorded.task, 'DH-1', 'recovery: the recorded task');
        assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'))).release, expected.release, 'recovery: the active release changed');
        if (!legacy) continue;
        const page = fs.readFileSync(costs);
        if (active) {
          assert.ok(page.equals(untouched), `costs, one home not listed: the page changed:\n${page}`);
          assert.match(result.stderr, /cost record not updated: /, 'costs, one home not listed: the check does not say so');
        } else {
          assert.match(String(page), new RegExp(`\\| ${launch.run.slice(0, 8)} \\|`), "costs, both homes listed: the run of its own home is not on the page");
          assert.match(String(page), /\| 1e9ac400 \|/, `costs, both homes listed: the other home's run is not on the page:\n${page}`);
          assert.match(result.stderr, /cost record updated: 2 runs/, 'costs, both homes listed: the check does not count both runs');
        }
      }
      const record = JSON.parse(fs.readFileSync(path.join(art, 'run-record.json')));
      assert.equal(record.provenance.release, old.release, 'run record: its release');
      assert.equal(record.baseline, detail.checkout_baseline.commit, 'run record: its baseline');
      const history = task(project, ['history', '--task', 'DH-1', '--json']);
      const entry = history.history.find((item) => item.type === 'run');
      assert.ok(entry, 'run receipt: the task history holds none');
      const receipt = JSON.parse(git(project, 'show', `${history.ledger}:${entry.receipt}`));
      assert.equal(receipt.run, launch.run, 'run receipt: its run');
      assert.equal(receipt.verdict, 'blocked', 'run receipt: its verdict');
      assert.equal(receipt.release, old.release, 'run receipt: its release');
      assert.equal(receipt.checkout_baseline, detail.checkout_baseline.commit, 'run receipt: its baseline');
      assert.ok(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').includes(launch.run), 'the run journal lacks the run');
      assert.ok(fs.readFileSync(path.join(project, '.harness/steps.jsonl'), 'utf8').includes(launch.run), 'the step journal lacks the run');
      assert.equal(JSON.parse(fs.readFileSync(path.join(art, 'suggestions.json')))['harness|Improve fixture guidance'].status, 'kept', "the run's suggestion was not kept");
      // A 67-character Windows scratch root leaves 21 characters to reach the proven 88-character base.
      // Elsewhere the root's name also tells its process (recoveryRoot), so the root counts here with its name on Windows.
      const added = path.join(process.env.HB_TEST_TMP, 'r-XXXXXX', path.relative(root, base)).length - process.env.HB_TEST_TMP.length;
      assert.ok(added <= 21, `engine base adds ${added} characters`);
      assert.equal(path.dirname(root), process.env.HB_TEST_TMP, 'the fixture is not directly under the test root');
      assert.doesNotMatch(fs.readFileSync(costs, 'utf8'), /\nold\n/, 'costs: the old text is still on the page');
    } finally {
      restore();
    }
  });
}
