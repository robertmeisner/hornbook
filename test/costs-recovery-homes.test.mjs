// DH-1820: `hb run --check` of a run that started on an earlier release (the verified recovery reader) rewrites
// docs/costs.md from every known Archon home, as an ordinary check does, never from the run's own home alone; when a
// home cannot be listed the page stays byte for byte as it was and stderr says `cost record not updated`.
//
// The run's own home is real Archon (the failed task run of historical-recovery-fixture.mjs). The second home is the
// legacy base home, read by a stand-in shell script that prints legacy-runs.json for `workflow runs` and an empty list
// for `project list`, and exits 1 otherwise (and for `workflow runs` too while that file is missing). An
// installed release pinned to the legacy engine in the active release's history keeps that home counted even while its list fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LEGACY_ENGINE } from '../src/archon-home.mjs';
import { treeHash, writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { CASE, failedTaskRun, historicalHost } from './historical-recovery-fixture.mjs';

const engine = CASE.at(-1);
const skip = process.platform === 'win32' ? 'the stand-in legacy engine is a shell script' : !engine && `no pinned Archon for ${process.platform}-${process.arch}`;

test('a recovery check builds the costs page from every Archon home, or leaves it as it is', { skip }, async () => {
  const shared = fs.mkdtempSync(path.join(TEST_TMP, 'costs-recovery-'));
  try {
    const root = path.join(shared, 'case');
    fs.mkdirSync(root);
    const { project, home, install, launch, restore } = await failedTaskRun(engine, historicalHost(shared), root);
    try {
      install('genuine-current');
      git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
      git(project, 'commit', '-qm', 'new release');
      const legacy = path.join(project, '.harness/releases/legacy-engine');
      fs.mkdirSync(legacy, { recursive: true });
      writeJson(path.join(legacy, 'release.json'), { id: 'legacy-engine', content: treeHash(legacy, []), gates: {}, tools: { archon: { version: LEGACY_ENGINE } } });
      const activeFile = path.join(project, '.harness/active.json');
      writeJson(activeFile, { ...JSON.parse(fs.readFileSync(activeFile, 'utf8')), history: [{ release: 'legacy-engine' }] });
      const runsFile = path.join(root, 'legacy-runs.json');
      const standIn = path.join(home, '.dev-harness/tools/archon', LEGACY_ENGINE, 'archon-stand-in');
      fs.mkdirSync(path.dirname(standIn), { recursive: true });
      fs.writeFileSync(standIn, `#!/bin/sh\n[ "$1" = workflow ] && [ "$2" = runs ] && [ -f '${runsFile}' ] && exec cat '${runsFile}'\n[ "$1" = project ] && exec echo '{"projects":[]}'\nexit 1\n`, { mode: 0o755 });
      const check = () => spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'run', '--check', launch.run, '--as', 'codex:w1', '--project', project, '--json'], { encoding: 'utf8', env: process.env, windowsHide: true });
      const costs = path.join(project, 'docs/costs.md');

      // The legacy home's list fails: the page is left byte for byte as it was, and the check says so.
      const before = fs.readFileSync(costs);
      const failed = check();
      assert.equal(JSON.parse(failed.stdout).recorded.task, 'DH-1', failed.stderr);
      assert.ok(fs.readFileSync(costs).equals(before), `the page changed although a home could not be listed:\n${fs.readFileSync(costs, 'utf8')}`);
      assert.match(failed.stderr, /cost record not updated: /);

      // Both homes list: the page holds the runs of both.
      const row = { id: '1e9ac400-0000-4000-8000-000000000000', workflow_name: 'harness-task', status: 'completed', started_at: '2026-11-07T00:00:00Z', completed_at: '2026-11-07T00:01:00Z', user_message: 'DH-1', metadata: { workflow_source: { origin: project } } };
      fs.writeFileSync(runsFile, JSON.stringify({ runs: [row], total: 1 }));
      const listed = check();
      assert.equal(JSON.parse(listed.stdout).recorded.task, 'DH-1', listed.stderr);
      const page = fs.readFileSync(costs, 'utf8');
      assert.match(page, new RegExp(`\\| ${launch.run.slice(0, 8)} \\|`), 'the run\'s own home is on the page');
      assert.match(page, /\| 1e9ac400 \|/, `the other home's run is on the page:\n${page}`);
      assert.match(listed.stderr, /cost record updated: 2 runs/);
    } finally {
      restore();
    }
  } finally {
    removeFolder(shared);
  }
});
