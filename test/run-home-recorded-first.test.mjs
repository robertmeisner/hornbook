// DH-2334: runHomeFor asks the home a run's launch recorded first, so a run in a project's own Archon home is found
// without waiting on every shared home; a run with no recorded home is still looked up in the known homes.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { engineHome, engineHomes, withArchonHome } from '../src/archon-home.mjs';
import { runHomeFor } from '../src/archon.mjs';
import { statePath } from '../src/names.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';

const bin = 'fixture-archon-recorded';
const OWN = path.join(TEST_TMP, 'diary-base', 'hornbook-engines', '0.19.0');
for (const home of [process.env.ARCHON_HOME, engineHome('0.18.0'), OWN]) fs.mkdirSync(home, { recursive: true });

// The test's home reader: a stand-in Archon that counts each home asked and holds a run only in `owners`.
const reader = (owners, calls) => {
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(program, args, options) {
    if (program !== bin) return original.call(this, program, args, options);
    assert.deepEqual(args.slice(0, 2), ['workflow', 'get']);
    calls.push(options.env.ARCHON_HOME);
    if (!owners.has(options.env.ARCHON_HOME)) return { status: 1 };
    fs.writeSync(options.stdio[1], JSON.stringify({ id: args[2], workflow_name: 'hornbook-task', status: 'running' }));
    return { status: 0 };
  };
  syncBuiltins();
  return () => { cp.spawnSync = original; syncBuiltins(); };
};
const journal = (rows) => {
  fs.mkdirSync(statePath(TEST_TMP), { recursive: true });
  fs.writeFileSync(statePath(TEST_TMP, 'runs.jsonl'), rows.map((r) => JSON.stringify(r) + '\n').join(''));
};

test('a run whose launch recorded a home outside the known homes is found there without asking the known homes', () => {
  journal([{ launch: 'start', run: 'own-1', archonHome: OWN }]);
  const calls = [];
  const restore = reader(new Set([OWN]), calls);
  try {
    const found = withArchonHome({ bin }, () => runHomeFor(TEST_TMP, 'own-1'));
    assert.equal(found.home, OWN);
    assert.equal(found.version, '0.19.0');
    assert.deepEqual(calls, [OWN]);
  } finally { restore(); }
});

test('a run with no recorded home is found in the known home that holds it', () => {
  journal([]);
  const known = engineHomes().map((h) => h.home);
  assert.ok(known.length > 1, 'more than one known home');
  const calls = [];
  const restore = reader(new Set([known.at(-1)]), calls);
  try {
    const found = withArchonHome({ bin }, () => runHomeFor(TEST_TMP, 'shared-1'));
    assert.equal(found.home, known.at(-1));
    assert.deepEqual(calls, known);
  } finally { restore(); }
});
