import test from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../src/manifest.mjs';

const manifest = { name: 'example', version: '1.0.0', components: {} };
test('implementMaxTries accepts only positive integers when supplied', () => {
  validate(manifest);
  validate({ ...manifest, implementMaxTries: 1 });
  for (const value of [null, 0, -1, 1.5, '5', true]) {
    assert.throws(() => validate({ ...manifest, implementMaxTries: value }), /implementMaxTries must be a positive integer/);
  }
});
