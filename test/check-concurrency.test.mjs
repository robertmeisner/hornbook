// DH-143: the gate hands each check the active-build count and records the test cap it computed for the run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));

// A temp git repo with no backlog. Its one check writes the HB_ACTIVE_BUILDS it was given to a marker file.
function mkRepo() {
  const repo = tmp('hb-conc-repo-');
  const side = tmp('hb-conc-out-');
  const out = path.join(side, 'artifacts');
  fs.mkdirSync(out);
  const marker = path.join(side, 'marker').replace(/\\/g, '/');
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const config = { test: `node -e "require('fs').writeFileSync(process.argv[1],process.env.HB_ACTIVE_BUILDS)" "${marker}"` };
  const write = (rel, data) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data)); };
  const setConfig = (c) => write(`${SHARED}/checks.json`, c);
  setConfig(config);
  write(`${SHARED}/identity.json`, { release: 'r1' });
  write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/checks.json`, config);
  // Without an override in the caller's environment, the gate reads the count from this checkout.
  const env = { ...process.env };
  delete env.HB_ACTIVE_BUILDS;
  const gate = (override, ...a) => spawnSync(process.execPath, [GATE, 'checks', out, ...a], { cwd: repo, encoding: 'utf8', env: { ...env, ...(override !== undefined && { HB_ACTIVE_BUILDS: override }) }, windowsHide: true });
  const marked = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null);
  const entries = () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
  return { repo, out, setConfig, gate, marked, entries };
}

test('checks: with no override the count is 1 and no cap applies; the record names the cap, the count and the cores', () => {
  const r = mkRepo();
  const res = r.gate(undefined, 'implement');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marked(), '1');
  assert.deepEqual(r.entries()[0].testConcurrency, { value: null, activeBuilds: 1, cores: os.availableParallelism() });
});

test('checks: each check gets the override as HB_ACTIVE_BUILDS, and the record holds the cap for it', () => {
  const r = mkRepo();
  const res = r.gate('4', 'implement');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marked(), '4');
  const { testConcurrency: c } = r.entries()[0];
  assert.deepEqual(c, { value: Math.max(2, Math.floor(c.cores / 4)), activeBuilds: 4, cores: os.availableParallelism() });
});

test('checks: a reused result keeps its record and runs no check, whatever the count now is', () => {
  const r = mkRepo();
  assert.equal(r.gate('4', 'implement').status, 0);
  const recorded = r.entries()[0].testConcurrency;
  const res = r.gate('2', 'verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reused from implement/);
  assert.equal(r.marked(), '4');
  assert.deepEqual(r.entries()[0].testConcurrency, recorded);
});

test('checks: an invalid override stops the gate before any check runs', () => {
  const r = mkRepo();
  const res = r.gate('four', 'implement');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: HB_ACTIVE_BUILDS must be a positive whole number, not "four"/);
  assert.equal(r.marked(), null);
});

test('checks: an empty checks list does not read the override; it still asks for the list', () => {
  const r = mkRepo();
  r.setConfig({});
  const res = r.gate('four', 'implement');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: set checks in harness.json/);
  assert.doesNotMatch(res.stderr, /HB_ACTIVE_BUILDS/);
});
