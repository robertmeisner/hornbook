import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fastLaneSettings } from '../components/backlog/lib/fast-lane.mjs';

test('fast lane requires explicit valid settings and defaults to conservative limits', () => {
  assert.equal(fastLaneSettings({}).enabled, false);
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true } }), { enabled: true, maxFiles: 2, maxLines: 200 });
  assert.deepEqual(fastLaneSettings({ fastLane: { enabled: true, maxFiles: 1, maxLines: 25 } }), { enabled: true, maxFiles: 1, maxLines: 25 });
  for (const fastLane of [null, true, {}, { enabled: 'true' }, { enabled: true, maxFiles: 3 }, { enabled: true, maxLines: 201 }, { enabled: true, maxFiles: 0 }, { enabled: true, extra: 1 }]) {
    const result = fastLaneSettings({ fastLane });
    assert.equal(result.enabled, false);
    assert.ok(result.reason);
  }
});

import { fixtures, task } from './backlog-helpers.mjs';

test('a person can configure the lane and invalid limits are refused', () => {
  const { project } = fixtures.tasks(1);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'claude:coord', fail: true }), /only a person/);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":3}'], { as: 'human:robert', fail: true }), /invalid fast lane limits/);
  assert.equal(task(project, ['set', 'fastLane', '{"enabled":true}', '--json'], { as: 'human:robert' }).unchanged, true);
});
