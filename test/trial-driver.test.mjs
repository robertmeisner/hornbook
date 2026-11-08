import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions } from '../src/trial.mjs';

const data = { scenarios: [{ id: 'refine' }, { id: 'deliver' }] };
const args = ['--candidate', 'release', '--source', 'source', '--scenarios', 'all', '--arms', 'claude,codex', '--output', 'out', '--max-usd', '1', '--max-turns', '2'];
test('validates trial selections and caps at the boundary', () => {
  assert.deepEqual(parseOptions(args, data).scenarios, ['refine', 'deliver']);
  for (const invalid of [args.slice(0, -2), [...args.slice(0, -1), '0'], [...args.slice(0, 5), 'unknown', ...args.slice(6)]]) {
    assert.throws(() => parseOptions(invalid, data));
  }
});
