import assert from 'node:assert/strict';
import test from 'node:test';
import { scanGuides } from './changed-guides.mjs';

test('changed guide examples and hb ui summaries', (t) => {
  const errors = scanGuides(process.cwd());
  if (errors === null) return t.skip('Guide comparison with origin/main unavailable. Existing document checks still apply.');
  if (errors.length) assert.fail(errors.join('\n'));
});
