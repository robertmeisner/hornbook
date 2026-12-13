import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { engineHome, withArchonHome } from '../src/archon-home.mjs';
import { defaultArchon } from '../src/brief.mjs';
import { daySpend } from '../src/limits.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';

test('brief reads full details once per home for runs without recorded totals', () => {
  const homes = [process.env.ARCHON_HOME, engineHome('0.18.0')];
  fs.mkdirSync(homes[1], { recursive: true });
  const now = '2026-12-10T12:00:00Z';
  const details = ['completed', 'running', 'failed'].map((status, i) => ({
    id: 'run-' + i, status, nodes: [{ nodeId: 'build', execution: {
      node: { kind: 'agent' }, spend: {
        costUsd: { source: 'provider', value: i + 1 },
        tokens: { source: 'provider', value: { input: 10, output: i } },
      },
    } }],
  }));
  const runs = details.map(({ id }) => ({ id, started_at: now }));
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(bin, args, options) {
    if (bin !== 'fixture-archon') return original.call(this, bin, args, options);
    const home = options.env.ARCHON_HOME;
    const [command, action, id, ...flags] = args;
    calls.push([home, command, action, id, ...flags.sort()].join(' '));
    const detail = details.find((row, i) => row.id === id && homes[i % 2] === home);
    if (!detail) return { status: 1 };
    fs.writeSync(options.stdio[1], JSON.stringify(detail));
    return { status: 0 };
  };
  syncBuiltins();
  try {
    withArchonHome({ bin: 'fixture-archon' }, () => {
      const client = defaultArchon(TEST_TMP);
      const spend = daySpend({ runs }, (id) => client.get(id), now);
      assert.deepEqual(spend, { usd: 6, chargedUsd: 6, estimateUsd: 0, tokens: 33, runs: 3 });
      assert.deepEqual(runs.map(({ id }) => client.get(id)), details);
      const expected = runs.flatMap(({ id }) => homes.map(home => `${home} workflow get ${id} --json --verbose`));
      assert.deepEqual(calls.sort(), expected.sort());
    });
  } finally {
    cp.spawnSync = original;
    syncBuiltins();
  }
});
