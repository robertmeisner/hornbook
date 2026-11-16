import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/^\s*#.*$/gm, '');
const smoke = fs.readFileSync(new URL('../scripts/ci-smoke.mjs', import.meta.url), 'utf8');
// A top-level key's block: everything up to the next key at column 0.
const block = (key) => yml.match(new RegExp(`^${key}:\\n((?: .*\\n|\\n)*)`, 'm'))?.[1] ?? assert.fail(`no ${key}: block`);

test('runs only by hand or on v* tags, never on branch pushes or pull requests', () => {
  const on = block('on');
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ['workflow_dispatch', 'push']);
  assert.match(on, /^ {2}push:\n {4}tags: \['v\*'\]\n?$/m);
  assert.doesNotMatch(on, /branches|pull_request/);
});

test('runs on three runners with Node 22, npm test and the smoke script; only off Linux may continue on error', () => {
  const jobs = block('jobs');
  assert.match(jobs, /os: \[ubuntu-latest, windows-latest, macos-latest\]/);
  assert.match(jobs, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(jobs, /node-version: 22$/m);
  assert.match(jobs, /run: npm test$/m);
  assert.match(jobs, /run: node scripts\/ci-smoke\.mjs$/m);
  assert.deepEqual([...jobs.matchAll(/continue-on-error: (.*)$/gm)].map((m) => m[1]), ["${{ matrix.os != 'ubuntu-latest' }}"]);
});

test('the smoke script runs init, apply, doctor and run harness-selftest in order and names the failing step', () => {
  const lists = ["'init', '--local-remote'", "'apply'", "'doctor'", "'run', 'harness-selftest'"];
  const at = lists.map((l) => smoke.indexOf(`hb(${l}`));
  assert.ok(at.every((i) => i >= 0), `a list is missing: ${at}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.match(smoke, /ci-smoke: failed at step: \$\{failed\}[\s\S]*process\.exit\(1\)/);
});
