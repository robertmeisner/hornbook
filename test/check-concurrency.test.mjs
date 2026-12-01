// DH-155: the gate records the test cap that a check's own record line names, and null when the line is absent or wrong.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const RECORD = '# hb-test-concurrency ';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const line = (obj) => `${RECORD}${JSON.stringify(obj)}`;
const good = { value: 10, runningSuites: 2, cores: 20 };

// A temp git repo with no backlog. Its one check prints the text it is given, and exits with the status it is given.
function mkRepo() {
  const repo = tmp('hb-conc-repo-');
  const side = tmp('hb-conc-out-');
  const artifacts = path.join(side, 'artifacts');
  fs.mkdirSync(artifacts);
  const printer = path.join(side, 'print.mjs');
  fs.writeFileSync(printer, "process.stdout.write(process.env.CHECK_OUT ?? '');\nprocess.exitCode = Number(process.env.CHECK_EXIT ?? 0);\n");
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const config = { test: `node "${printer.split(path.sep).join('/')}"` };
  const write = (rel, data) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data)); };
  const setConfig = (c) => write(`${SHARED}/checks.json`, c);
  setConfig(config);
  write(`${SHARED}/identity.json`, { release: 'r1' });
  write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/checks.json`, config);
  // The gate runs its check with CHECK_OUT and CHECK_EXIT from this call.
  const gate = ({ text = '', exit = 0 } = {}, ...a) => spawnSync(process.execPath, [GATE, 'checks', artifacts, ...a], { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', CHECK_OUT: text, CHECK_EXIT: String(exit) }, windowsHide: true });
  const entries = () => JSON.parse(fs.readFileSync(path.join(artifacts, 'checks.json'), 'utf8'));
  return { repo, setConfig, gate, entries, git };
}

test('checks: the record line a check prints is the test cap the gate records for that check', () => {
  const r = mkRepo();
  const res = r.gate({ text: line(good) }, 'implement');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(r.entries()[0].testConcurrency, good);
});

test('checks: with no record line the record is null, and the exit code stands', () => {
  const r = mkRepo();
  const res = r.gate({ text: 'plain output\n', exit: 0 }, 'implement');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].testConcurrency, null);
  assert.equal(r.entries()[0].exitCode, 0);
});

test('checks: a malformed record line records null and keeps a failing exit code', () => {
  const r = mkRepo();
  const res = r.gate({ text: `${RECORD}{"value":10,`, exit: 1 }, 'implement');
  assert.equal(res.status, 1);
  assert.equal(r.entries()[0].testConcurrency, null);
  assert.equal(r.entries()[0].exitCode, 1);
});

test('checks: a record line with a missing key, an extra key, a wrong type or a wrong value records null', () => {
  const r = mkRepo();
  const wrong = [
    { value: 10, runningSuites: 2 },
    { value: 10, runningSuites: 2, cores: 20, extra: 1 },
    { value: '10', runningSuites: 2, cores: 20 },
    { value: 1, runningSuites: 2, cores: 20 },
    { value: 1, runningSuites: 1, cores: 20 },
    { value: 2.5, runningSuites: 1, cores: 20 },
    { value: true, runningSuites: 1, cores: 20 },
    { value: 10, runningSuites: 0, cores: 20 },
    { value: 10, runningSuites: 2, cores: 0 },
    [1, 2, 3],
    null,
  ];
  for (const obj of wrong) {
    const res = r.gate({ text: line(obj) }, 'implement');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(r.entries()[0].testConcurrency, null, JSON.stringify(obj));
  }
});

test('checks: a null value or an integer of 2 or more is recorded whatever the count of runs is (DH-1241)', () => {
  const r = mkRepo();
  for (const obj of [{ value: null, runningSuites: 1, cores: 20 }, { value: null, runningSuites: 2, cores: 20 }, { value: 2, runningSuites: 1, cores: 20 }, { value: 10, runningSuites: 1, cores: 20 }]) {
    const res = r.gate({ text: line(obj) }, 'implement');
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(r.entries()[0].testConcurrency, obj, JSON.stringify(obj));
  }
});

test('checks: the last record line decides, and a Windows line ending is accepted', () => {
  const r = mkRepo();
  assert.equal(r.gate({ text: `${line(good)}\n${RECORD}{"value":`, exit: 0 }, 'implement').status, 0);
  assert.equal(r.entries()[0].testConcurrency, null);
  assert.equal(r.gate({ text: `${RECORD}{"value":`, exit: 0 }, 'implement').status, 0);
  assert.equal(r.gate({ text: `${RECORD}{"value":`, exit: 0 }, 'implement').status, 0);
  assert.equal(r.gate({ text: `${line({ value: null, runningSuites: 1, cores: 20 })}\r\n` }, 'implement').status, 0);
  assert.deepEqual(r.entries()[0].testConcurrency, { value: null, runningSuites: 1, cores: 20 });
});

test('checks: a reused result keeps its record and runs no check, whatever the output is now', () => {
  const r = mkRepo();
  assert.equal(r.gate({ text: line(good) }, 'implement').status, 0);
  const res = r.gate({ text: line({ value: 2, runningSuites: 2, cores: 4 }) }, 'verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reused from implement/);
  assert.deepEqual(r.entries()[0].testConcurrency, good);
});

test('checks: an empty checks list still asks for the list', () => {
  const r = mkRepo();
  r.setConfig({});
  const res = r.gate({}, 'implement');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: set checks in hornbook.json/);
});
