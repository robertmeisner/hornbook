import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { hashFile, readJson } from '../src/util.mjs';
import { ROOT, engineAsset, preparedProviderHome, requirePrepared } from './archon-fixtures.mjs';
import { workflowFixture } from './workflow-validation-fixture.mjs';

test('Archon 0.20.2 loads every shipped workflow', async () => {
  const { candidate } = readJson(path.join(ROOT, 'test/fixtures/archon/engines.json'));
  assert.equal(candidate?.version, '0.20.2', 'stage Archon 0.20.2 for workflow validation');
  const asset = engineAsset(candidate.version, candidate);
  const bin = requirePrepared(path.join(preparedProviderHome(candidate.version), asset.name), 'Archon 0.20.2');
  assert.equal(hashFile(bin), asset.sha256);
  const { dir } = await workflowFixture(candidate.version);
  const result = spawnSync(bin, ['validate', 'workflows', '--cwd', dir], {
    encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true,
  });
  assert.equal(result.status, 0, `${result.stdout} ${result.stderr} ${result.error ?? ''}`);
});
