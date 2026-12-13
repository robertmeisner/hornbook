// DH-1324: the hb ui page's task-script reads go to one long-lived worker per project. A counting fork shows how many
// workers start; the fixture project is a real ledger with the backlog component installed at <state>/bin.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, getEventListeners, once } from 'node:events';
import test from 'node:test';
import { git, setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi, until } from './ui-page-helpers.mjs';
import { readProject } from '../src/ui-project.mjs';
import { adoptAside, aside, endReaders, pageReader, runScript, spawnScript } from '../src/ui-reads.mjs';

const fixture = () => snapshot('ui-reads', () => setup(2));

// A project pinned at its ledger tip, and a fork that counts the workers it starts and ends them after the test.
function open(t) {
  const dir = install(fixture(), { name: 'reads' });
  const project = { dir, ledger: readProject(dir).ledger };
  const children = [];
  const counting = (file, args, options) => { const child = fork(file, args, { ...options, windowsHide: true }); children.push(child); return child; };
  t.after(() => Promise.all(children.map((child) => {
    if (child.exitCode !== null || child.signalCode !== null) return null;
    const exited = once(child, 'exit');
    child.kill();
    return exited;
  })));
  const pin = (ref = project.ledger) => ['--ref', ref, '--no-fetch'];
  return { project, children, fork: counting, pin, read: (args) => runScript(project, args, { fork: counting }) };
}

const ids = (answer) => answer.tasks.map((row) => row.id);

test('DH-1324: list, list --all, two show and status at one revision start one worker, and repeating them starts none', async (t) => {
  const { children, pin, read } = open(t);
  const reads = [['list', ...pin()], ['list', '--all', ...pin()], ['show', 'DH-1', ...pin()], ['show', 'DH-2', ...pin()], ['status', 'DH-1', ...pin()]];
  const answers = [];
  for (const args of reads) answers.push(await read(args));
  assert.equal(children.length, 1, 'one worker answered every read');
  assert.deepEqual(ids(answers[0]), ['DH-1', 'DH-2']);
  assert.deepEqual(ids(answers[1]), ['DH-1', 'DH-2']);
  assert.equal(answers[2].id, 'DH-1');
  assert.equal(answers[3].id, 'DH-2');
  assert.equal(answers[4].id, 'DH-1');
  for (const args of reads) await read(args);
  assert.equal(children.length, 1, 'repeating the reads started no worker');
});

test('DH-1324: the worker reads an older ledger commit afresh, never from the model of another commit', async (t) => {
  const { project, children, pin, read } = open(t);
  // The newest ledger commit whose tree holds one task file: the one before DH-2 was created.
  const older = git(project.dir, 'rev-list', project.ledger).split('\n')
    .find((c) => git(project.dir, 'ls-tree', '--name-only', `${c}:tasks`).split('\n').filter((f) => f.endsWith('.md')).length === 1);
  assert.ok(older, 'the fixture ledger has a commit before DH-2');
  assert.deepEqual(ids(await read(['list', ...pin()])), ['DH-1', 'DH-2']);
  assert.deepEqual(ids(await read(['list', ...pin(older)])), ['DH-1'], 'the older commit lists its own tasks');
  assert.deepEqual(ids(await read(['list', ...pin()])), ['DH-1', 'DH-2']);
  assert.equal(children.length, 1);
});

test('DH-1324: two reads issued at the same moment both answer, and neither is refused as a call in progress', async (t) => {
  const { children, pin, read } = open(t);
  const [list, show] = await Promise.all([read(['list', ...pin()]), read(['show', 'DH-2', ...pin()])]);
  assert.deepEqual(ids(list), ['DH-1', 'DH-2']);
  assert.equal(show.id, 'DH-2');
  assert.equal(children.length, 1, 'both reads went to one worker');
});

test('DH-1324: an ended worker is replaced on the next read, and a failed read is read again on the next request', async (t) => {
  const { project, children, fork: counting, pin } = open(t);
  const asked = [];
  const read = pageReader((p, args, opts) => { asked.push(args.join(' ')); return runScript(p, args, { ...opts, fork: counting }); });
  assert.deepEqual(ids(await read(project, ['list', ...pin()])), ['DH-1', 'DH-2']);
  assert.equal(children.length, 1);
  const exited = once(children[0], 'exit');
  children[0].kill();
  await exited;
  assert.equal((await read(project, ['show', 'DH-1', ...pin()])).id, 'DH-1', 'the next read answers');
  assert.equal(children.length, 2, 'the next read started one new worker');
  const missing = ['show', 'DH-9', ...pin()];
  await assert.rejects(read(project, missing), /no task DH-9/);
  await assert.rejects(read(project, missing), /no task DH-9/);
  assert.equal(asked.filter((a) => a === missing.join(' ')).length, 2, 'the failed read was read again');
  assert.equal(children.length, 2, 'a failed read ends no worker');
});

test('DH-1324: the page sends the Backlog list read to its reader while the start report still runs, at the revision it pins', async (t) => {
  const dir = install(fixture(), { name: 'reads' });
  const out = output();
  const signals = new EventEmitter();
  // Each read with whether the start report had answered yet. DH-1578: the page pins the fetched tip before that report.
  const asked = [];
  let reported = false;
  const reportRead = (project, args, opts) => spawnScript(project, args, opts).then((report) => { reported = true; return report; });
  const taskRead = (project, args, opts) => { asked.push([args.join(' '), reported]); return runScript(project, args, opts); };
  startUi(t, [dir], optionsFor(boxFor('reads-warm'), out, { signals, extra: { taskRead, reportRead } }));
  const url = await pageUrl(out);
  const list = `list --ref ${readProject(dir).ledger} --no-fetch`;
  assert.deepEqual(asked[0], [list, false], 'the first read is the Backlog list at the pinned revision, sent before the start report answered');
  assert.match(await readAt(new URL('/p/reads/backlog', url).toString()), /DH-2/);
  await until(() => out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads', 30000);
  assert.equal(asked.filter(([args]) => args === list).length, 1, 'the Backlog answered from that one read');
});

async function handoffs(count, holdFirst = false) {
  const project = { dir: process.cwd() };
  const stop = new AbortController();
  const exits = [];
  const kills = [];
  const countingFork = () => {
    const index = kills.push(0) - 1;
    const child = new EventEmitter();
    child.send = ({ id, args }) => {
      assert.deepEqual(args, ['report']);
      child.emit('message', { id, stdout: '{}' });
    };
    child.kill = () => {
      if (++kills[index] > 1) return;
      const exit = () => {
        exits.push(index);
        child.emit('exit', null, 'SIGTERM');
      };
      if (holdFirst && index === 0) setImmediate(exit);
      else exit();
    };
    return child;
  };
  for (let i = 0; i < count; i++) {
    await runScript(aside(project), ['report'], { signal: stop.signal, fork: countingFork });
    adoptAside(project);
  }
  return { project, stop, exits, kills };
}

test('DH-2020: shutdown waits for the replaced reader to exit', async () => {
  const { project, exits } = await handoffs(2, true);
  await endReaders([project]);
  exits.push('shutdown');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(exits, [1, 0, 'shutdown']);
});

test('DH-2020: only the live reader listens and receives stop after 20 adoptions', async () => {
  const { stop, exits, kills } = await handoffs(20);
  assert.equal(exits.length, 19);
  const listeners = getEventListeners(stop.signal, 'abort').length;
  stop.abort();
  assert.deepEqual({ listeners, repeats: kills.filter((n) => n > 1).length, survivor: kills[19] },
    { listeners: 1, repeats: 0, survivor: 1 });
});
