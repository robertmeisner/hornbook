import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { registeredProject, workflowArgs } from '../src/archon-cli.mjs';
import { storeDir } from '../src/util.mjs';
import { pinnedEngine, thawWorkflowSources } from './archon-fixtures.mjs';

export const pin = pinnedEngine();
export const archon = process.env.HB_TEST_REAL_ARCHON ?? path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);

export function probe(t, cwd) {
  const home = fs.mkdtempSync(path.join(path.dirname(cwd), 'archon-'));
  t.after(() => thawWorkflowSources(home));
  const call = (args, env = {}) => spawnSync(archon, args, {
    cwd, encoding: 'utf8', timeout: 240000, windowsHide: true, env: { ...process.env, ...env, ARCHON_HOME: home },
  });
  function json(args) {
    const result = call(args);
    const diagnostic = result.error?.message ?? [result.status, result.stdout, result.stderr].join('\n');
    assert.equal(result.status, 0, diagnostic);
    try { return JSON.parse(result.stdout); } catch { assert.fail(diagnostic); }
  }
  const project = registeredProject(json, cwd);
  return (args, env) => {
    const result = call(workflowArgs(pin.version, ['workflow', 'run', 'probe',
      '--workflow-source', cwd, ...args, 'probe'], project), env);
    // The foreground CLI prints a run ID and leaves the launch error in the run record.
    if (result.status === 1) {
      const id = result.stdout.match(/Started workflow run ([a-f0-9-]+)/)?.[1];
      assert.ok(id, result.stdout + result.stderr);
      const detail = json(['workflow', 'get', id, '--json']);
      assert.equal(detail.status, 'failed');
      result.launchError = detail.metadata.error;
    }
    return result;
  };
}
