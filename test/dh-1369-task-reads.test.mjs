// DH-1369: hb brief, hb doctor and hb report --flow ask the task script for their backlog reads in one `reads` process,
// and fall back to separate processes for a script that does not answer it. The project's script is wrapped by a stub
// that logs every start, so a case counts the task-script processes a command makes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief } from '../src/brief.mjs';
import { doctor } from '../src/doctor.mjs';
import { flowOf } from '../src/report.mjs';
import { readsOnly } from '../src/session.mjs';
import { makeReady, run, setup, snapshot, task } from './backlog-helpers.mjs';

const HB = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const NOW = '2000-01-01T00:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };

// One ready task claimed by codex:w1, so list and who have rows; built once, copied per case.
const fixture = () => snapshot('dh-1369 claimed', () => {
  const p = setup(1);
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  return p;
});

// Wraps the project's task script: each start appends its arguments to the log; `reads` answers as `mode` says
// ('old': the usage an older script prints, 'invalid': not a batch, a JSON text: that text), else the real script runs.
function counted(project, root) {
  const bin = path.join(project, '.harness/bin');
  // The real script runs from a copy of bin, since its command modules import the task.mjs beside them (DH-2298).
  fs.cpSync(bin, path.join(project, '.harness/bin-real'), { recursive: true });
  const log = path.join(root, 'starts.log'), mode = path.join(root, 'mode');
  fs.writeFileSync(path.join(bin, 'task.mjs'), `import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const mode = fs.existsSync(${JSON.stringify(mode)}) ? fs.readFileSync(${JSON.stringify(mode)}, 'utf8') : '';
if (process.argv[2] === 'reads' && mode === 'old') { process.stdout.write('usage: task.mjs <command> [args]\\n'); process.exitCode = 1; }
else if (process.argv[2] === 'reads' && mode === 'invalid') process.stdout.write('{"results": "none"}\\n');
else if (process.argv[2] === 'reads' && mode) process.stdout.write(mode);
else { process.argv[1] = fileURLToPath(new URL('../bin-real/task.mjs', import.meta.url)); await import('../bin-real/task.mjs'); }
`);
  return {
    setMode: (m) => fs.writeFileSync(mode, m),
    // The starts since the last call, each as its argument list.
    starts: () => {
      const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      fs.rmSync(log, { force: true });
      return lines;
    },
  };
}

test('reads', () => {
  const { project } = fixture();
  const reads = [['list', '--json'], ['who', '--json', '--now', NOW], ['verify', '--ref', 'origin/hb/backlog', '--json']];
  const res = run(project, ['reads', '--json', '--no-fetch', ...reads.flatMap((r) => ['--', ...r])]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const { results } = JSON.parse(res.stdout);
  assert.equal(results.length, 3);
  for (const [i, r] of reads.entries()) {
    const alone = run(project, [...r, '--no-fetch']);
    assert.deepEqual(results[i], { args: r, status: alone.status, stdout: alone.stdout, stderr: alone.stderr }, r[0]);
  }
  assert.equal(JSON.parse(results[1].stdout).claims[0].task, 'DH-1');
  // A write is refused before any read runs, so the claim is still held.
  const refused = run(project, ['reads', '--json', '--', 'list', '--json', '--', 'release', 'DH-1', '--reason', 'r', '--as', 'codex:w1']);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^task: reads runs only list, who, verify, brief, start, goals show, optimise list, history, show, status, report; refused: release DH-1/);
  assert.match(run(project, ['reads', '--', 'claim', 'DH-1', '--as', 'codex:w2']).stderr, /refused: claim DH-1/);
  assert.equal(task(project, ['who', '--json', '--no-fetch']).claims[0].actor.id, 'codex:w1');
  // An agent session not yet oriented may run it, as every other read.
  assert.equal(readsOnly('task', ['reads', '--', 'list']), true);
  assert.match(run(project, ['help', 'reads']).stdout, /^ {2}reads \[--json\] \[--no-fetch\] -- <read> \[-- <read>\]\.\.\.$/m);
});

test('brief', () => {
  const { project, root } = fixture();
  const log = counted(project, root);
  const plain = brief(project, { fetch: false, now: NOW, archon });
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads']);
  assert.equal(plain.backlog.claims[0].task, 'DH-1');
  const named = brief(project, { fetch: false, now: NOW, archon, as: 'codex:w1' });
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads']);
  assert.equal(named.you.actor, 'codex:w1');
});

test('doctor', () => {
  const { project, root } = fixture();
  const log = counted(project, root);
  const cli = spawnSync(process.execPath, [HB, 'doctor', '--project', project, '--json'], { encoding: 'utf8', windowsHide: true });
  const batched = JSON.parse(cli.stdout).backlog;
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads']);
  assert.equal(batched.state, 'ok', JSON.stringify(batched));
  assert.deepEqual(batched.claims.map((c) => c.task), ['DH-1']);
  // The same ledger read through three separate processes gives the same backlog object.
  log.setMode('old');
  assert.deepEqual(doctor(project).backlog, batched);
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads', 'list', 'who', 'verify']);
  // A batch whose verify read names another ledger tip is still refused.
  const answer = (args, data) => ({ args, status: 0, stdout: `${JSON.stringify(data)}\n`, stderr: '' });
  log.setMode(JSON.stringify({ results: [
    answer(['list', '--json', '--no-fetch'], { ledger: 'a1', tasks: [] }),
    answer(['who', '--json', '--no-fetch'], { ledger: 'a1', claims: [] }),
    answer(['verify', '--ref', 'refs/remotes/origin/hb/backlog', '--json'], { ledger: 'b2', ok: true, problems: [], warnings: [] }),
  ] }));
  assert.deepEqual(doctor(project).backlog, { state: 'unavailable', reason: 'backlog ledger tips differ' });
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads', 'reads'], 'read once more, since a write meanwhile looks the same');
});

test('fallback', () => {
  const { project, root } = fixture();
  const log = counted(project, root);
  const since = '1999-12-31T00:00:00.000Z';
  const answers = () => ({ brief: brief(project, { fetch: false, now: NOW, archon, as: 'codex:w1' }), doctor: doctor(project).backlog, flow: flowOf(project, { since }) });
  // The first brief saves the snapshot the later ones compare with, so it is left out.
  answers();
  log.starts();
  const batched = answers();
  assert.deepEqual(log.starts().map((a) => a[0]), ['reads', 'reads', 'reads']);
  for (const mode of ['old', 'invalid']) {
    log.setMode(mode);
    assert.deepEqual(answers(), batched, mode);
    assert.deepEqual(log.starts().map((a) => a.slice(0, 2).join(' ')), [
      'reads --json', 'brief --json', 'list --all', 'list --json', 'start --json', 'optimise list', 'history --json',
      'reads --json', 'list --json', 'who --json', 'verify --ref',
      'reads --json', 'list --all', 'history --json', 'brief --json',
    ], mode);
  }
});
