import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { engineHome, withArchonHome } from '../src/archon-home.mjs';
import { runHomeFor } from '../src/archon.mjs';
import { checkRun } from '../src/verdict-recording.mjs';
import { statePath } from '../src/names.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';

test('a known launch home answers alone, otherwise every home is checked for ambiguity', () => {
  const homes = [process.env.ARCHON_HOME, engineHome('0.17.1'), engineHome('0.18.0')];
  for (const home of homes) fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(statePath(TEST_TMP), { recursive: true });
  const journal = statePath(TEST_TMP, 'runs.jsonl');
  const detail = { id: 'run-1', workflow_name: 'hornbook-task', status: 'completed' };
  const bin = 'fixture-archon';
  const calls = [];
  const owners = new Set([homes[2]]);
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(program, args, options) {
    if (program !== bin) return original.call(this, program, args, options);
    const home = options.env.ARCHON_HOME;
    calls.push(home);
    assert.deepEqual(args, ['workflow', 'get', detail.id, '--verbose', '--json']);
    if (!owners.has(home)) return { status: 1 };
    fs.writeSync(options.stdio[1], JSON.stringify(detail));
    return { status: 0 };
  };
  syncBuiltins();
  try {
    withArchonHome({ bin }, () => {
      const lookup = () => {
        calls.length = 0;
        return runHomeFor(TEST_TMP, detail.id);
      };
      const record = archonHome => fs.writeFileSync(journal, JSON.stringify({ launch: 'start', run: detail.id, archonHome }));
      const expected = lookup();
      assert.deepEqual(expected, { home: homes[2], bin, version: '0.18.0', detail });
      assert.deepEqual(calls, homes);
      owners.add(homes[0]);
      assert.throws(lookup, /more than one Archon home/);
      assert.deepEqual(calls, homes);
      owners.delete(homes[0]);
      record(engineHome('0.16.0'));
      assert.deepEqual(lookup(), expected);
      assert.deepEqual(calls, homes);
      record(homes[2]);
      assert.deepEqual(lookup(), expected);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls, [homes[2]]);
      record(homes[1]);
      assert.deepEqual(lookup(), expected);
      assert.deepEqual(calls, [homes[1], homes[0], homes[2]]);
    });
  } finally {
    cp.spawnSync = original;
    syncBuiltins();
  }
});

// DH-2185: a run started under another Archon home is found in the home its launch line records, which is asked first (DH-2334).
const OUTSIDE = path.join(TEST_TMP, 'other-base', 'hornbook-engines', '0.19.0');
const stubArchon = (bin, owners, calls) => {
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(program, args, options) {
    if (program !== bin) return original.call(this, program, args, options);
    calls.push(options.env.ARCHON_HOME);
    if (!owners.has(options.env.ARCHON_HOME)) {
      fs.writeSync(options.stdio[2], `no run ${args[2]}\n`);
      return { status: 1 };
    }
    fs.writeSync(options.stdio[1], JSON.stringify({ id: args[2], workflow_name: 'hornbook-task', status: 'paused' }));
    return { status: 0 };
  };
  syncBuiltins();
  return () => { cp.spawnSync = original; syncBuiltins(); };
};
const recordLaunch = (run, archonHome) => {
  fs.mkdirSync(statePath(TEST_TMP), { recursive: true });
  fs.writeFileSync(statePath(TEST_TMP, 'runs.jsonl'), JSON.stringify({ launch: 'start', run, archonHome }) + '\n');
};

test('a run held only by the existing home its launch recorded, outside the current Archon home, is found there with its version', () => {
  fs.mkdirSync(OUTSIDE, { recursive: true });
  recordLaunch('run-2', OUTSIDE);
  const bin = 'fixture-archon-2';
  const calls = [];
  const restore = stubArchon(bin, new Set([OUTSIDE]), calls);
  try {
    const found = withArchonHome({ bin }, () => runHomeFor(TEST_TMP, 'run-2'));
    assert.deepEqual(found, { home: OUTSIDE, bin, version: '0.19.0', detail: { id: 'run-2', workflow_name: 'hornbook-task', status: 'paused' } });
    assert.deepEqual(calls, [OUTSIDE]);
  } finally { restore(); }
});

test('hb run --check on a run no home holds says it is in no Archon home in use and names the recorded home', async () => {
  fs.mkdirSync(OUTSIDE, { recursive: true });
  recordLaunch('run-3', OUTSIDE);
  const bin = 'fixture-archon-3';
  const restore = stubArchon(bin, new Set(), []);
  try {
    await assert.rejects(withArchonHome({ bin }, () => checkRun(TEST_TMP, 'run-3', 'claude:coord')), (err) => {
      assert.match(err.message, /^run run-3 is in no Archon home in use/);
      assert.ok(err.message.includes(OUTSIDE), err.message);
      return true;
    });
  } finally { restore(); }
});
