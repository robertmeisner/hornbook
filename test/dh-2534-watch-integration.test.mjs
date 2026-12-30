import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { recordLockHolder } from '../src/verdict-recording.mjs';
import { readInFlight, watchAll } from '../src/waiting.mjs';
import { git, tmp } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';

const id = 'landing-1', ref = 'refs/hb/record/' + id;
const terminal = { id, workflow_name: 'hornbook-integrate', user_message: 'DH-1', status: 'completed' };
const orphan = { ...terminal, status: 'running', metadata: { execution_owner: { host: os.hostname(), pid: 2147483647 } } };

function fixture(t) {
  const project = tmp();
  t.after(() => removeFolder(project));
  git(project, 'init', '-q');
  git(project, 'config', 'maintenance.auto', 'false');
  git(project, 'config', 'gc.auto', '0');
  const dir = path.join(project, '.hornbook', 'integration');
  fs.mkdirSync(dir, { recursive: true });
  const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: project, windowsHide: true, encoding: 'utf8', input: JSON.stringify({ host: os.hostname(), pid: process.pid }),
  }).trim();
  const hold = () => git(project, 'update-ref', ref, sha);
  const release = () => git(project, 'update-ref', '-d', ref);
  const journal = (phase, run = id, extra = {}) => fs.writeFileSync(path.join(dir, run + '.json'),
    JSON.stringify({ v: 1, task: 'DH-1', run, phase, ...extra }));
  const snapshot = () => [git(project, 'for-each-ref'), ...fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8'))];
  return { project, hold, release, journal, snapshot, dir };
}

async function observe(t, events) {
  const fixtureData = fixture(t);
  const { project, snapshot } = fixtureData;
  const lines = [], rows = [];
  let tick = 0;
  await watchAll(project, {
    maxMinutes: events.length - 1, everySeconds: 60, now: () => new Date(tick * 60000).toISOString(),
    sleep: async () => { tick++; }, say: line => lines.push(line), waiting: () => ({}),
    read(p, options) {
      const row = events[tick](fixtureData);
      const before = snapshot();
      const result = readInFlight(p, { ...options, client: { runs: () => row ? [row] : [] } });
      assert.deepEqual(snapshot(), before);
      rows.push(result.runs[0]);
      return result;
    },
  });
  t.diagnostic(JSON.stringify({ rows, lines }));
  assert.equal(lines.filter(l => l.startsWith('RESULT:')).length, 1);
  return { rows, lines, result: lines.at(-1) };
}

const gap = ({ journal }) => { journal('running'); return terminal; };
const verify = ({ journal, hold }) => { journal('prepared'); hold(); return terminal; };
const lost = ({ release }) => { release(); return terminal; };

test('handoff and direct attach stay active without claiming a verifier', async t => {
  const { lines, result, rows } = await observe(t, [gap, () => terminal]);
  assert.equal(result, 'RESULT: active ' + id);
  assert.match(rows[0].state, /pending.*unconfirmed/);
  assert.match(lines.join('\n'), /hb brief/);
  assert.doesNotMatch(lines.join('\n'), /--wait|stale|verifying/);
  const mismatch = await observe(t, [f => {
    f.hold();
    f.journal('prepared', id, { run: 'other' });
    return terminal;
  }]);
  assert.equal(mismatch.result, 'RESULT: active ' + id);
  assert.match(mismatch.rows[0].state, /unconfirmed/);
});

test('recording survives process exit and delayed verification until done', async t => {
  const { rows, lines, result } = await observe(t, [
    ({ journal }) => { journal('running'); return { ...terminal, status: 'running' }; },
    gap, ({ hold }) => { hold(); return orphan; }, verify, () => terminal,
    f => { f.journal('done'); return lost(f); },
  ]);
  assert.deepEqual(rows.slice(2).map(r => r.state), ['recording', 'verifying', 'verifying', 'done']);
  assert.doesNotMatch(lines.join('\n'), /--wait|stale/);
  assert.equal(result, 'RESULT: settled');
  const dropped = await observe(t, [verify, f => { f.release(); f.journal('done'); }]);
  assert.equal(dropped.rows.at(-1).state, 'done');
  assert.equal(dropped.result, 'RESULT: settled');
});

test('refusal survives release and identifies the recovery command', async t => {
  const { result, lines } = await observe(t, [verify, f => {
    f.journal('refused', id, { refusal: { code: 'check-failed', kind: 'retry' } });
    return lost(f);
  }]);
  assert.equal(result, 'RESULT: needs-coordinator ' + id);
  assert.match(lines.join('\n'), /check-failed.*hb run --check landing-1/);
});

test('a lost waiter and an orphan both need action', async t => {
  const stale = await observe(t, [f => { gap(f); return orphan; }]);
  assert.equal(stale.result, 'RESULT: needs-coordinator ' + id);
  assert.match(stale.lines.join('\n'), /hb run --wait landing-1/);
  const interrupted = await observe(t, [verify, lost]);
  assert.equal(interrupted.result, 'RESULT: needs-coordinator ' + id);
  assert.match(interrupted.lines.join('\n'), /hb run --check landing-1/);
});

test('one lane scan and constant extra reads as terminal history grows', t => {
  const f = fixture(t);
  verify(f);
  const history = [terminal];
  const read = fs.readFileSync;
  let journals = 0, locks = 0;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (path.dirname(String(file)) === f.dir) journals++;
    return read(file, ...args);
  });
  for (const size of [1, 101]) {
    while (history.length < size) {
      const run = 'old-' + history.length;
      f.journal('done', run);
      history.push({ ...terminal, id: run });
    }
    const before = f.snapshot();
    journals = locks = 0;
    const { runs } = readInFlight(f.project, { client: { runs: () => history },
      recording: run => { locks++; return recordLockHolder(f.project, run); } });
    t.diagnostic(JSON.stringify({ size, journals, locks, row: runs[0] }));
    assert.equal(journals, size);
    assert.ok(locks <= 1);
    assert.deepEqual(f.snapshot(), before);
  }
  assert.equal(locks, 1);
});

test('final refusals require a fresh launch at VERIFY', async t => {
  const { result, rows, lines } = await observe(t, [f => {
    f.journal('refused', id, { refusal: { code: 'target-moved', kind: 'final' } });
    return terminal;
  }]);
  assert.equal(result, 'RESULT: needs-coordinator ' + id);
  assert.match(rows[0].next, /VERIFY.*hb run hornbook-integrate --task DH-1/);
  assert.doesNotMatch(lines.join('\n'), /--check/);
});

for (const outcome of ['replacement', 'closed', 'missing']) {
  test('final waiting read reconciles a previous refusal with ' + outcome, async t => {
    const { project, journal, dir } = fixture(t);
    journal('refused', id, { refusal: { code: 'check-failed', kind: 'retry' } });
    const lines = [];
    let tick = 0;
    await watchAll(project, {
      maxMinutes: 1, everySeconds: 60, now: () => new Date(tick * 60000).toISOString(),
      sleep: async () => { tick++; }, say: line => lines.push(line),
      read(p, options) {
        const other = { id: 'other', workflow_name: 'hornbook-task', status: tick ? 'completed' : 'running' };
        return readInFlight(p, { ...options, client: { runs: () => [terminal, other] } });
      },
      waiting(p, options) {
        if (!tick) return {};
        if (outcome === 'replacement') journal('done', 'new-run');
        if (outcome === 'closed') journal('refused', id, { refusal: { code: 'closed', kind: 'final' } });
        if (outcome === 'missing') fs.rmSync(path.join(dir, id + '.json'), { force: true });
        return { integrations: readInFlight(p, { ...options, client: { runs: () => [] } }).runs };
      },
    });
    assert.match(lines[0], /refused.*check-failed/);
    assert.deepEqual(lines.filter(line => line.startsWith('RESULT:')),
      [outcome === 'missing' ? 'RESULT: active ' + id : 'RESULT: settled']);
  });
}
