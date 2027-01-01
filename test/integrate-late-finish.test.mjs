// A landing hb was stopped in is finished once its run has ended (DH-2711); one whose run is paused names the way out (DH-3159).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { COORD, archon as archonBin, integrate, journal } from './integrate-helpers.mjs';
import { adrift, bases, cutOff, said } from './integrate-late-helpers.mjs';

const kept = (p, run, owner) => ({ phase: 'running', bases: [journal(p, run).base], owners: process.platform === 'linux' ? [owner] : [] });

test('an interrupted landing whose run goes on can be finished once that run has ended', async (t) => {
  for (const status of ['running', null]) await t.test(status ?? 'Archon gives no status', async (t) => {
    const a = adrift(t);
    const signals = new EventEmitter();
    const stopped = await integrate(a.p, COORD, { signals, onNamed: () => { a.silence(status === null); setImmediate(() => signals.emit('SIGTERM')); } });
    assert.deepEqual([stopped.status, stopped.verdict], [status, 'interrupted']);
    // Without an answer hb cannot name the run's process, so the folder keeps hb's own mark.
    assert.deepEqual(a.seen(stopped.run), kept(a.p, stopped.run, status ? process.ppid : process.pid));
    a.silence(false);
    // The run ends without the process hb started: the stand-in takes the same start up again and completes it.
    a.archon.mode('late');
    fs.writeFileSync(a.at('late.go'), '');
    const started = a.archon.argv().findLast(([sub]) => sub === 'run');
    const ended = spawnSync(archonBin, ['workflow', ...started], { cwd: a.p.project, encoding: 'utf8', windowsHide: true });
    assert.equal(ended.status, 0, ended.stderr);
    a.lands(stopped.run);
  });
});

test('a landing whose run gives no status at its normal end can be finished once Archon answers', async (t) => {
  const a = adrift(t);
  let run;
  await assert.rejects(integrate(a.p, COORD, { onNamed: (id) => { run = id; a.silence(true); fs.writeFileSync(a.at('late.go'), ''); } }));
  a.silence(false);
  assert.deepEqual(a.seen(run), kept(a.p, run, process.pid));
  a.lands(run);
});

test('a refused landing whose run is paused names the command that ends the run', async (t) => {
  const a = await cutOff(t);
  a.engine('paused');
  const ends = `hb run --cancel ${a.run} --as ${COORD}`;
  for (const record of [false, true]) for (const args of [['--check'], ['--wait'], ['--check', '--close']]) await t.test(`${args.join(' ')}, ${record ? 'with' : 'without'} its own record`, () => {
    if (record) a.record();
    a.journalAt({ phase: 'refused', refusal: { code: 'wrong-actor', kind: 'retry', from: 'running' } });
    const r = a.say(args[0], a.run, ...args.slice(1), '--as', COORD);
    assert.equal(r.status, 1, said(r));
    assert.ok(said(r).includes(ends), said(r));
    assert.deepEqual(bases(a.p), [a.base]);
  });
  // That command does not send the person back to the check: it names Archon's own way to give the run up.
  const cancel = a.say('--cancel', a.run, '--as', COORD);
  assert.match(said(cancel), new RegExp(`workflow abandon .*${a.run}`));
  assert.ok(!said(cancel).includes(`hb run --check ${a.run} --as`), said(cancel));
});
