import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import manifest from '../hornbook.json' with { type: 'json' };

test('landing cannot trigger a release or publish a tag', () => {
  assert.equal(manifest.pump.release, false);
  assert.equal(manifest.release.after, undefined);
});

test('even trusted release commands refuse before the commit and push', () => {
  const checks = manifest.release.checks;
  assert.equal(Object.keys(checks)[0], 'private-promotion');
  assert.ok(checks['release-sensitive']);
  const result = spawnSync(checks['private-promotion'], { shell: true, windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /verify-release\.mjs/);
});
