import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { git, link, makeProject, setup, snapshot, task } from './backlog-helpers.mjs';

// Build the project fixture once per file and let the cases copy it: the build makes repositories and a ledger, and
// that time belongs to the fixture rather than to whichever case runs first (docs/testing.md, "The helpers").
snapshot('project', makeProject);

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

test('doctor counts leaf tasks only and reports the parents (DH-44)', () => {
  const { project, root } = makeProject();
  task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const file = path.join(root, 'legacy.md');
  fs.writeFileSync(file, '## DH-1: Parent\n\n## DH-2: Child one\n\n## DH-3: Child two\n');
  task(project, ['migrate', file, '--stage', 'DH-1=IDEA', '--stage', 'DH-2=DONE', '--stage', 'DH-3=READY', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  for (const id of ['DH-2', 'DH-3']) assert.equal(link(project, id, 'DH-1').status, 0);
  const report = doctor(project);
  assert.deepEqual(report.backlog.stages, { DONE: 1, READY: 1 });
  assert.equal(report.backlog.parents, 1);
  const lines = []; const log = console.log; console.log = (s) => lines.push(s);
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.join('\n'), /stages \{"DONE":1,"READY":1\} parents 1 claims 0/);
});

test('active backlog component and CLI exit decision survive backlog failures', () => {
  const { project } = snapshot('project', makeProject);
  const writeJson = (name, value) => {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  writeJson('.harness/active.json', { release: 'test' });
  writeJson('.harness/releases/test/release.json', {
    id: 'test', components: { backlog: { kind: 'backlog', version: '1', enabled: true } },
    plugins: [], skills: {}, tools: {},
  });
  const script = path.join(project, '.harness/bin/task.mjs');
  const tip = 'abcdef1234567890';
  const responses = {
    list: { ledger: tip, tasks: [] }, who: { ledger: tip, claims: [] },
    verify: { ledger: tip, ok: false, problems: ['broken ledger'], warnings: [] },
  };
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const runDoctor = () => {
    const result = spawnSync(process.execPath, [cli, 'doctor', '--project', project, '--json'], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.error, undefined);
    return { status: result.status, report: JSON.parse(result.stdout) };
  };
  const setLedger = (drift) => {
    const bin = path.join(project, '.harness/bin');
    const files = Object.fromEntries(walk(bin).map((f) => [`.harness/bin/${f}`, hashFile(path.join(bin, f))]));
    if (drift) files['missing-file'] = 'hash';
    writeJson('.harness/ledger.json', { files, preexisting: {}, reused: {} });
  };
  for (const drift of [false, true]) {
    fs.writeFileSync(script, `const data = ${JSON.stringify(responses)}; console.log(JSON.stringify(data[process.argv[2]])); if (process.argv[2] === 'verify') process.exitCode = 1;`);
    setLedger(drift);
    const problem = runDoctor();
    assert.equal(problem.status, drift ? 1 : 0);
    assert.equal(problem.report.components.find((c) => c.id === 'backlog').active, `ledger ${tip.slice(0, 12)}`);
    assert.ok(problem.report.warnings.includes('backlog: broken ledger'));
    fs.writeFileSync(script, "console.error('unavailable'); process.exitCode = 1;");
    setLedger(drift);
    const unavailable = runDoctor();
    assert.equal(unavailable.status, problem.status);
    assert.deepEqual(unavailable.report.backlog, { state: 'unavailable', reason: 'unavailable' });
    assert.equal(unavailable.report.components.find((c) => c.id === 'backlog').active, 'n/a');
    assert.deepEqual(unavailable.report.drift, problem.report.drift);
  }
});

test('doctor reports missing installation and missing ledger on early return', () => {
  const { project } = snapshot('project', makeProject);
  assert.deepEqual(doctor(project).backlog, { state: 'no ledger' });
  fs.rmSync(path.join(project, '.harness/bin/task.mjs'));
  assert.deepEqual(doctor(project).backlog, { state: 'not installed' });
});

test('doctor validates responses and preserves verification problems', () => {
  const { project } = snapshot('project', makeProject);
  const script = path.join(project, '.harness/bin/task.mjs');
  const list = { ledger: 'abcdef1234567890', tasks: [{ stage: 'ready' }, { stage: 'ready' }] };
  const who = { ledger: list.ledger, claims: [{ task: 'DH-1', actor: { id: 'agent:a' }, expires: null, expired: false }] };
  const verify = { ledger: list.ledger, ok: false, problems: ['bad'], warnings: [] };
  function mock(outputs, exit = 0) {
    fs.writeFileSync(script, `const outputs = ${JSON.stringify(outputs)}; const v = outputs[process.argv[2]]; if (typeof v === 'string') process.stdout.write(v); else console.log(JSON.stringify(v)); if (process.argv[2] === 'verify') process.exitCode = ${exit};`);
  }
  mock({ list, who, verify }, 1);
  const report = doctor(project);
  // Rows without `children`, as an older task script prints them, are leaves.
  assert.deepEqual(report.backlog.stages, { ready: 2 });
  assert.equal(report.backlog.parents, 0);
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

// DH-3080: a write between two reads is no fault. The script answers `who` with another tip in as many readings as named.
test('doctor reads a backlog that changed meanwhile once more, and still names one it cannot read', () => {
  for (const [moving, last, expected] of [
    [1, {}, { state: 'ok' }],
    [2, {}, { state: 'unavailable', reason: 'backlog ledger tips differ' }],
    [1, { list: '{' }, { state: 'unavailable', reason: 'invalid JSON from list' }],
  ]) {
    const { project } = snapshot('project', makeProject);
    const log = path.join(project, '.git/readings');
    const answers = (tip) => ({ list: { ledger: 'new', tasks: [] }, who: { ledger: tip, claims: [] }, verify: { ledger: 'new', ok: true, problems: [], warnings: [] } });
    fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const [command] = process.argv.slice(2), log = ${JSON.stringify(log)};
fs.appendFileSync(log, command + '\\n');
const reading = fs.readFileSync(log, 'utf8').split('\\n').filter((line) => line === command).length;
const answer = (reading > ${moving} ? ${JSON.stringify({ ...answers('new'), ...last })} : ${JSON.stringify(answers('old'))})[command];
console.log(typeof answer === 'string' ? answer : JSON.stringify(answer));`);
    const { state, reason } = doctor(project).backlog;
    assert.deepEqual({ state, ...(reason && { reason }) }, expected);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'list').length, 2, 'two readings, never more');
  }
});

test('doctor reports an unreadable task instead of healthy counts', () => {
  const { project } = setup(1);
  const wt = path.join(project, 'backlog');
  fs.writeFileSync(path.join(wt, 'tasks', 'broken.md'), '---\nid: DH-99\nbad line\n---\n');
  git(wt, 'add', 'tasks/broken.md');
  git(wt, 'commit', '-qm', 'broken task');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  git(project, 'fetch', '-q', 'origin', 'hb/backlog:refs/remotes/origin/hb/backlog');
  const report = doctor(project);
  assert.equal(report.backlog.state, 'unavailable');
  assert.match(report.backlog.reason, /tasks\/broken\.md:.*line 3: bad line/);
  const lines = []; const log = console.log; console.log = (s) => lines.push(s);
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.join('\n'), /tasks\/broken\.md:.*line 3: bad line/);
});

 test('doctor reports each branch mismatch in JSON and text', () => {
  const { project } = setup(1);
  task(project, ['set', 'integration', '"other"'], { as: 'human:robert' });
  const report = doctor(project);
  assert.deepEqual(report.backlog.mismatches.map(({ task, field, actual, configured }) => [task, field, actual, configured]),
    [['DH-1', 'baseline', 'main', 'other'], ['DH-1', 'integration', 'main', 'other']]);
  const lines = []; const log = console.log; console.log = (s) => lines.push(s);
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.join('\n'), /branch mismatch DH-1 baseline: main; configured other/);
});
