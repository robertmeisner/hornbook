import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { makeProject, setup, task } from './backlog-helpers.mjs';

test('doctor reads a real ledger without changing the last-seen tip', () => {
  const { project } = setup(1);
  const tipFile = path.join(project, '.git/hb/ledger-tip');
  const before = fs.existsSync(tipFile) ? fs.readFileSync(tipFile, 'utf8') : null;
  const previous = process.env.HB_PROJECT;
  process.env.HB_PROJECT = path.dirname(project);
  try {
    const report = doctor(project);
    process.env.HB_PROJECT = project;
    const list = task(project, ['list', '--json']);
    const who = task(project, ['who', '--json', '--no-fetch']);
    const verify = task(project, ['verify', '--ref', 'origin/hb/backlog', '--json'], { anyExit: true });
    assert.equal(report.backlog.state, 'ok');
    assert.equal(report.backlog.ledger, list.ledger);
    assert.deepEqual(report.backlog.stages, Object.fromEntries(list.tasks.map((t) => [t.stage, list.tasks.filter((x) => x.stage === t.stage).length])));
    assert.deepEqual(report.backlog.claims, who.claims.map((c) => ({ task: c.task, actor: c.actor.id, expires: c.expires, expired: c.expired })));
    assert.deepEqual(report.backlog.verify, verify);
    assert.equal(fs.existsSync(tipFile) ? fs.readFileSync(tipFile, 'utf8') : null, before);
  } finally { if (previous === undefined) delete process.env.HB_PROJECT; else process.env.HB_PROJECT = previous; }
});

test('doctor reports missing installation and missing ledger on early return', () => {
  const { project } = makeProject();
  assert.deepEqual(doctor(project).backlog, { state: 'no ledger' });
  fs.rmSync(path.join(project, '.harness/bin/task.mjs'));
  assert.deepEqual(doctor(project).backlog, { state: 'not installed' });
});

test('doctor validates responses and preserves verification problems', () => {
  const { project } = makeProject();
  const script = path.join(project, '.harness/bin/task.mjs');
  const list = { ledger: 'abcdef1234567890', tasks: [{ stage: 'ready' }, { stage: 'ready' }] };
  const who = { ledger: list.ledger, claims: [{ task: 'DH-1', actor: { id: 'agent:a' }, expires: null, expired: false }] };
  const verify = { ledger: list.ledger, ok: false, problems: ['bad'], warnings: [] };
  function mock(outputs, exit = 0) {
    fs.writeFileSync(script, `const outputs = ${JSON.stringify(outputs)}; const v = outputs[process.argv[2]]; if (typeof v === 'string') process.stdout.write(v); else console.log(JSON.stringify(v)); if (process.argv[2] === 'verify') process.exitCode = ${exit};`);
  }
  mock({ list, who, verify }, 1);
  const report = doctor(project);
  assert.deepEqual(report.backlog.stages, { ready: 2 });
  assert.deepEqual(report.backlog.claims, [{ task: 'DH-1', actor: 'agent:a', expires: null, expired: false }]);
  assert.ok(report.warnings.includes('backlog: bad'));
  const lines = []; const log = console.log; console.log = (s) => lines.push(s);
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.join('\n'), /backlog ledger.*\nclaim DH-1 agent:a/);
  for (const bad of ['{', {}, { ...list, tasks: [{}] }]) {
    mock({ list: bad, who, verify });
    assert.equal(doctor(project).backlog.state, 'unavailable');
  }
  mock({ list, who: { ...who, ledger: 'different' }, verify });
  assert.match(doctor(project).backlog.reason, /tips differ/);
  fs.writeFileSync(script, "console.error('first line\\nsecond line'); process.exitCode = 2;");
  assert.deepEqual(doctor(project).backlog, { state: 'unavailable', reason: 'first line' });
});
