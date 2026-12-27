import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { finishIntegrate } from '../src/integrate.mjs';
import { withProgress } from '../src/progress.mjs';
import { check, COORD, fixture, hb, journal, refusal, ROOT, useArchon } from './integrate-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';

// No case here exercises heavy-slot admission, so the checks take no slot and print no line of it (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

function launch(p) {
  useArchon(p);
  const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).run;
}

test('run --check announces setup and both checks before execution, keeping project data private', t => {
  const mark = n => `require('fs').appendFileSync(process.env.FAKE_CHECK_COUNTER,'ran ${n}\\n');console.error('private/path\\nTOKEN=sample\\x1b')`;
  const p = fixture({ checkSetup: ['node', '-e', mark(0)], hostCheck: {
    test: `node -e "${mark(1)}"`, 'private\nname\x1b': `node -e "${mark(2)}"`,
  } });
  const run = launch(p);
  const file = process.env.FAKE_CHECK_COUNTER;
  const fd = fs.openSync(file, 'a');
  t.after(() => fs.closeSync(fd));
  const args = ['run', '--check', run, '--as', COORD];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p.project],
    { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', fd], env: { ...process.env, HB_STILL_WORKING_MS: '999999' } });
  const lines = fs.readFileSync(file, 'utf8');
  assert.equal(r.status, 0, lines + r.stdout);
  assert.equal(JSON.parse(r.stdout).verdict, 'passed');
  // A check the host ran itself never reads as one taken over from the build (DH-3007).
  assert.deepEqual(journal(p, run).hostChecks.map((c) => [c.name, c.reused, c.sourceSetup]), [['test', undefined, undefined], ['private\nname\x1b', undefined, undefined]]);
  const retry = hb(p, args, { HB_STILL_WORKING_MS: '999999' });
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(lines.split(/^node\s+state/m)[0].replace(/\d+ ms/g, 'N ms').trim().split(/\r?\n/), ['setup', 'check 1', 'check 2'].flatMap((step, i) =>
    [`hb: integration ${step} started`, `ran ${i}`, `hb: integration ${step} passed (N ms)`]));
  assert.equal(retry.stderr.split(/^node\s+state/m)[0].trim(), 'hb: integration reused retained host checks');
  const stderr = t.mock.method(console, 'error', () => {});
  finishIntegrate(p.project, run, COORD);
  assert.equal(stderr.mock.callCount(), 0);
});

test('a slow failure belongs to the check, leaving history fast', async () => {
  const p = fixture({ checkSetup: ['node', '-e', "require('fs').appendFileSync(process.env.FAKE_CHECK_COUNTER,'s')"] });
  const run = launch(p);
  const file = process.env.FAKE_CHECK_COUNTER;
  fs.writeFileSync(file, '');
  process.env.FAKE_CHECK_FAIL = '1';
  const lines = [];
  let steps;
  const code = await withProgress(() => refusal(check(p, run)), {
    now: () => [0, 5, 70005][fs.statSync(file).size], say: line => lines.push(line), onSteps: value => { steps = value; },
  });
  assert.equal(code, 'check-failed');
  assert.deepEqual(lines, ['hb: integration setup started', 'hb: integration setup passed (5 ms)',
    'hb: integration check 1 started', 'hb: integration check 1 failed (70000 ms)']);
  assert.ok(steps.some(s => s.step.includes('history') && s.ms === 0));
  assert.ok(steps.some(s => s.step === 'integration check 1' && s.ms === 70000));
});

test('reviewed source evidence is reported without fresh timings', async () => {
  const { p, result, archon, before } = ordinaryReuse();
  assert.equal(result.outcome, 'acceptance-required');
  const lines = [];
  await withProgress(() => check(p, result.integration.run), { say: line => lines.push(line), now: () => 0 });
  assert.equal(archon.checksRun(), before);
  assert.deepEqual(lines, ['hb: integration reused source checks']);
});
