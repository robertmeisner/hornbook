// A backlog command refuses an option or a word it does not read, before anything is written (DH-2700).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { readsOnly } from '../src/session.mjs';
import { taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { commands, runSync } from '../components/backlog/task.mjs';
import { ledgerTip, run, setup, stageOf, task, taskPath } from './backlog-helpers.mjs';

const CO = 'claude:coord';
const PO = 'human:robert';
const SUBCOMMANDS = {
  optimise: ['add', 'confirm', 'archive', 'list'],
  decision: ['record', 'list', 'show'],
  goals: ['show', 'review'],
};

// Runs a call that must be refused: exit 1, `named` in the message, and the ledger where it was.
function refused(p, args, named, call = () => run(p.project, args, { as: CO })) {
  const before = ledgerTip(p.remote);
  const r = call();
  const said = `${args.join(' ')}: ${r.stdout}${r.stderr}`;
  assert.equal(r.status, 1, said);
  for (const word of named) assert.ok(r.stderr.includes(word), `${word} is not named by ${said}`);
  assert.equal(ledgerTip(p.remote), before, said);
}

test('an option a command does not know is refused before anything is written', () => {
  const p = setup(2);
  refused(p, ['new', 'Faster export', '--priorty', 'high'], ['--priorty', '--priority']);
  refused(p, ['lesson', '--json prints no totals', '--task', 'DH-1'], ['--json prints no totals']);
  // A misspelt switch at the end has no value: the name is the mistake, not the value.
  refused(p, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Old.', '--dryrun'], ['--dryrun', '--dry-run']);
  const calls = Object.keys(commands).flatMap((name) => [[name], ...(SUBCOMMANDS[name] ?? []).map((sub) => [name, sub])]);
  assert.ok(calls.length > 60, `only ${calls.length} commands listed`);
  // runSync for all of them: the helper would start a process for groom.
  const env = { ...process.env, HB_ACTOR: CO, HB_SESSION: '' };
  for (const c of [...calls, ['reads']]) {
    const args = [...c, '--no-such-option', 'x', ...(c[0] === 'reads' ? ['--', 'list'] : [])];
    refused(p, args, ['--no-such-option'], () => runSync(args, { project: p.project, cwd: p.project, env }));
  }
});

test('a second task is refused before anything is written', () => {
  const p = setup(2);
  const why = ['--reason', 'Waits.'];
  const two = (name, ...rest) => refused(p, [name, 'DH-1', 'DH-2', ...rest], ['DH-2']);
  two('pause', ...why);
  two('save');
  two('start-hold', ...why);
  two('groom-hold', ...why);
  two('ready', '--channel', 'chat: approved');
  two('claim');
  two('show');
  task(p.project, ['close', 'DH-1', 'DH-2', '--kind', 'obsolete', ...why], { as: PO });
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => stageOf(p.project, id)), ['CLOSED', 'CLOSED']);
});

test('a word too many is refused with the way that works', () => {
  const p = setup(2);
  refused(p, ['list', 'REFINING'], ['does not read REFINING', 'hb task list --status REFINING']);
  refused(p, ['list', 'DH-1'], ['hb task list --status <stage>']);
  refused(p, ['show', 'DH-1', 'DH-2'], ['does not read DH-2', 'run hb task show once for each task']);
});

test('an equals sign gives an option its value and a double dash ends the options', () => {
  const p = setup(1);
  const lesson = run(p.project, ['lesson', '--task=DH-1', `--as=${CO}`, '--', '--json prints no totals']);
  assert.equal(lesson.status, 0, lesson.stderr);
  assert.match(fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8'), /: --json prints no totals$/m);
  const ready = ['ready', 'DH-1', '--channel=chat: a=b', '--expect-version=0000', '--json'];
  refused(p, ready, ['not the expected 0000;'], () => run(p.project, ready, { as: PO }));
  const close = ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Old.', '--dry-run=true'];
  refused(p, close, ['--dry-run'], () => run(p.project, close, { as: PO }));
  assert.notEqual(stageOf(p.project, 'DH-1'), 'CLOSED');
  // hb also starts older task scripts, which read neither form and would write here: both calls stay guarded as writes.
  assert.equal(taskWritesWorkflowRefs(close), true);
  const retarget = ['retarget', 'DH-1', '--expect-ledger=REV'];
  assert.equal(taskWritesWorkflowRefs(retarget), false);
  assert.equal(taskWritesWorkflowRefs([...retarget, '--confirm=digest']), true);
  assert.equal(taskWritesWorkflowRefs([...retarget, '--confirm', 'digest', '--dry-run']), false);
  assert.equal(taskWritesWorkflowRefs(['lesson', 'Slow.', '--task=DH-1', '--dry-run']), true);
  assert.equal(taskWritesWorkflowRefs(['direct', '--preflight', 'DH-1', 'DH-2']), false);
  assert.deepEqual([['direct', '--preflight', 'DH-1'], ['direct', 'DH-1', '--checks', 'c.json']].map((args) => readsOnly('task', args)), [true, false]);
  assert.equal(taskWritesWorkflowRefs(['direct', '--preflight', 'DH-1', '--checks', 'c.json']), true, 'an older script could record it');
});
