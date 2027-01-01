// DH-3159: a landing whose run no engine home knows, or whose engine home gives no answer, and what an upgrade does with it.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { COORD, archon as archonBin, journal, journalDir } from './integrate-helpers.mjs';
import { bases, closing, cutOff, said } from './integrate-late-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { readyIntegrations } from '../src/integrate.mjs';

const FORGOTTEN = /no engine home knows run 00000000-0000-4000-8000-000000000001/;

test('a landing whose run no engine home knows is closed by the command hb names, and only by that', async (t) => {
  await t.test('before its update intent', async (t) => {
    const a = await cutOff(t);
    a.engine(null);
    const before = a.journalAt({});
    for (const how of ['--check', '--wait']) {
      const r = a.say(how, a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), FORGOTTEN);
      assert.ok(said(r).includes(closing(a.run)), said(r));
      a.unchanged(before, how);
    }
    const other = a.say('--check', a.run, '--close', '--as', 'claude:other');
    assert.match(said(other), /integrate refused \[wrong-actor\]/);
    a.unchanged(before, 'another actor');
    const closed = a.say('--check', a.run, '--close', '--as', COORD);
    assert.equal(closed.status, 0, said(closed));
    assert.equal(journal(a.p, a.run).refusal?.code, 'closed');
    await a.landsAnew();
  });

  await t.test('from its update intent on hb sends the coordinator to the target branch', async (t) => {
    const a = await cutOff(t);
    a.engine(null);
    const before = a.journalAt({ phase: 'intent', candidate: 'c'.repeat(40) });
    for (const how of ['--check', '--wait']) {
      const r = a.say(how, a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), FORGOTTEN);
      assert.match(said(r), /main may already hold the landing.*c{40}/);
      assert.doesNotMatch(said(r), /--close/);
    }
    assert.match(said(a.say('--check', a.run, '--close', '--as', COORD)), /integrate refused \[close-refused\]/);
    a.unchanged(before);
  });
});

test('an engine home that gives no answer keeps a landing no other home knows', async (t) => {
  const a = await cutOff(t);
  a.engine(null);
  const before = a.journalAt({});
  const base = process.env.ARCHON_HOME;
  const second = path.join(base, 'hornbook-engines/second'), elsewhere = path.join(a.archon.state, 'elsewhere');
  const engine = path.join(path.dirname(path.dirname(archonBin)), 'second');
  const log = path.join(a.p.project, '.harness/runs.jsonl'), lines = fs.readFileSync(log, 'utf8');
  const without = (home) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'archon.db'), ''); };
  const undo = () => { for (const dir of [second, engine]) removeFolder(dir); fs.rmSync(path.join(base, 'archon.db'), { force: true }); fs.writeFileSync(log, lines); a.silence(false); };
  t.after(undo);
  for (const [why, home, set] of [
    ['its engine is silent', second, () => {
      fs.mkdirSync(second, { recursive: true });
      fs.cpSync(path.dirname(archonBin), engine, { recursive: true });
      fs.writeFileSync(a.at('silent'), second);
    }],
    ['it holds a database and its engine is not installed', base, () => without(base)],
    ['the home the launch recorded holds a database and its engine is not installed', elsewhere, () => {
      without(elsewhere);
      fs.appendFileSync(log, `${JSON.stringify({ launch: 'later', run: a.run, archonHome: elsewhere })}\n`);
    }],
    // The line runWorkflow writes for a landing hb deliver starts names no launch.
    ['the home a foreground launch recorded holds a database and its engine is not installed', elsewhere, () => {
      without(elsewhere);
      fs.appendFileSync(log, `${JSON.stringify({ run: a.run, workflow: 'hornbook-integrate', task: 'DH-1', quotaDomain: null, archonHome: elsewhere })}\n`);
    }],
  ]) await t.test(why, () => {
    set();
    try {
      for (const args of [['--close'], []]) {
        const r = a.say('--check', a.run, ...args, '--as', COORD);
        assert.equal(r.status, 1, said(r));
        assert.doesNotMatch(said(r), FORGOTTEN);
        if (args.length) assert.ok(said(r).includes(home), said(r));
        a.unchanged(before, why);
      }
    } finally { undo(); }
  });
});

// DH-3170: the run may go on in the home it started in, so a copy of it elsewhere proves nothing while that home is silent.
test('a copy of the run in another engine home decides nothing while the home the landing started in gives no answer', async (t) => {
  const a = await cutOff(t);
  const home = path.join(process.env.ARCHON_HOME, 'hornbook-engines/second');
  const engine = path.join(path.dirname(path.dirname(archonBin)), 'second');
  t.after(() => { for (const dir of [home, engine]) removeFolder(dir); });
  fs.mkdirSync(home, { recursive: true });
  fs.appendFileSync(path.join(a.p.project, '.harness/runs.jsonl'), `${JSON.stringify({ run: a.run, workflow: 'hornbook-integrate', task: 'DH-1', archonHome: home })}\n`);
  // Silent first because its engine is not installed, then because its engine gives no answer.
  fs.writeFileSync(path.join(home, 'archon.db'), '');
  for (const [why, set] of [
    ['its engine is not installed', () => {}],
    ['its engine is silent', () => { fs.cpSync(path.dirname(archonBin), engine, { recursive: true }); fs.writeFileSync(a.at('silent'), home); }],
  ]) {
    set();
    a.engine('failed');
    for (const args of [['--check'], ['--wait'], ['--check', '--close']]) await t.test(`${args.join(' ')}: ${why}`, () => {
      const before = a.journalAt({});
      const r = a.say(args[0], a.run, ...args.slice(1), '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /gave no answer/);
      assert.ok(said(r).includes(home), said(r));
      a.unchanged(before, why);
    });
    await t.test(`hb upgrade: ${why}`, () => {
      a.journalAt({ phase: 'refused', refusal: { code: 'wrong-actor', kind: 'retry', from: 'running' } });
      const lines = readyIntegrations(a.p.project);
      assert.equal(journal(a.p, a.run).refusal.code, 'closed');
      assert.deepEqual(bases(a.p), [a.base], lines.join('\n'));
      assert.match(lines.join('\n'), new RegExp(`git branch -D ${a.base}`));
    });
  }
  // Once that home answers, its word settles the landing.
  a.silence(false);
  a.journalAt({});
  const closed = a.say('--check', a.run, '--close', '--as', COORD);
  assert.deepEqual([closed.status, journal(a.p, a.run).refusal?.code, bases(a.p)], [0, 'closed', []], said(closed));
});

test('an upgrade closes a refused landing with its base branch, unless its run may still go on', async (t) => {
  const a = await cutOff(t);
  const refused = { phase: 'refused', refusal: { code: 'wrong-actor', kind: 'retry', from: 'running' } };
  for (const [why, status, change, open, left] of [
    ['its run ended', 'failed', refused, false, false],
    ['no engine home knows its run', null, refused, false, false],
    ['its run goes on', 'running', refused, true, true],
    ['its run is paused', 'paused', refused, true, true],
    ['Archon gives no answer', 'silent', refused, false, true],
    ['it names no run', 'failed', { ...refused, run: undefined }, false, true],
  ]) await t.test(why, () => {
    a.silence(status === 'silent');
    a.engine(status === 'silent' ? 'failed' : status);
    a.journalAt(change);
    const lines = readyIntegrations(a.p.project);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.equal(journal(a.p, a.run).refusal.code, open ? 'wrong-actor' : 'closed');
    assert.deepEqual(bases(a.p), left ? [a.base] : []);
    assert.equal(lines[0].includes(`hb run --check ${a.run} --as ${COORD}`), open, lines[0]);
    assert.equal(lines[0].includes(`git branch -D ${a.base}`), left && !open, lines[0]);
    assert.equal(lines[0].includes(`hb run --cancel ${a.run} --as ${COORD}`), status === 'paused', lines[0]);
  });

  await t.test('a home that needs 15 seconds for its answer keeps the landing of a run that goes on', () => {
    a.engine('running');
    const before = a.journalAt(refused);
    const original = cp.spawnSync;
    // No time passes: a question with a shorter limit ends as that limit would end it.
    cp.spawnSync = function (command, args, options) {
      return args.includes('get') && options.timeout < 15000 ? { status: null, signal: 'SIGKILL', stdout: '', stderr: '', error: new Error('ETIMEDOUT') } : original.call(this, command, args, options);
    };
    syncBuiltinESMExports();
    try { readyIntegrations(a.p.project); } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
    a.unchanged(before);
  });

  // Two landings of one home that gives no answer: it is asked once.
  const second = { ...refused, run: '00000000-0000-4000-8000-000000000002', launch: 'second', base: 'hb/integrate-base/second' };
  const sweep = (options) => {
    a.engine('failed');
    const other = a.journalAt(second);
    fs.writeFileSync(path.join(journalDir(a.p), `${second.run}.json`), other);
    git(a.p.project, 'branch', '-f', second.base, 'main');
    a.journalAt(refused);
    const asked = () => a.archon.argv().filter(([sub]) => sub === 'get').length, before = asked();
    assert.equal(readyIntegrations(a.p.project, options).length, 2);
    assert.deepEqual(bases(a.p).sort(), [a.base, second.base].sort(), 'a home without an answer proves nothing');
    return asked() - before;
  };
  await t.test('a home that gives no answer is asked once in a sweep', () => {
    a.silence(true);
    try { assert.equal(sweep(), 1); } finally { a.silence(false); }
  });
  await t.test('a home that hangs is left after the limit of the sweep', () => {
    fs.writeFileSync(a.at('slow'), '');
    try { sweep({ timeout: 300 }); } finally { fs.rmSync(a.at('slow')); }
  });
});
