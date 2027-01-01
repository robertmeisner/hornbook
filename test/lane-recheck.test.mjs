// hb lane recheck (DH-1304): one lane of three tasks whose merged patches all differ from the reviewed ones, one of them
// already rechecked. The starter of each recheck run is a fake the test settles, so only the lane's decisions are under
// test: which merges it starts, that it starts them together, and that it needs neither the lane lock nor a write.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { lanePrep, laneRecheck, startRecheck } from '../src/lane.mjs';
import { lockDir } from '../src/integrate.mjs';
import { runAsync } from '../src/util.mjs';
import { COORD, fixture } from './lane-fixture.mjs';

let p, steps;
const stateFile = () => path.join(p.project, '.harness/integration/lane/current.json');

before(() => {
  p = fixture({ file: 'guide.md', third: 'edits' });
  // Origin moves the same paragraph first, so even the first task's merge differs from its reviewed patch.
  const guide = path.join(p.project, 'guide.md');
  fs.writeFileSync(guide, fs.readFileSync(guide, 'utf8').replace('This paragraph', 'That paragraph'));
  git(p.project, 'commit', '-qam', 'origin changes the paragraph');
  git(p.project, 'push', '-q', 'origin', 'main');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  steps = prep.steps;
  assert.deepEqual(steps.map((s) => [s.task, s.samePatch]), [['DH-1', false], ['DH-2', false], ['DH-3', false]]);
  // A reviewer already recorded the recheck of DH-1's merge.
  task(p.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: steps[0].merge, findings: [] })], { as: 'claude:reviewer' });
});

const merges = () => Object.fromEntries(steps.map((s) => [s.task, s.merge]));

test('only merges without a recheck are started, all before any finishes', async () => {
  const calls = [], settle = [];
  const start = (s) => { calls.push(s); return new Promise((resolve) => settle.push(resolve)); };
  const done = laneRecheck(p.project, { actor: COORD, start });
  await new Promise(setImmediate);
  const m = merges();
  // Nothing has settled yet: the test settles the starts by hand, only after both were called.
  assert.deepEqual(calls, [{ task: 'DH-2', merge: m['DH-2'], actor: COORD }, { task: 'DH-3', merge: m['DH-3'], actor: COORD }]);
  settle.forEach((resolve, i) => resolve({ run: `run-${i}` }));
  const r = await done;
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual(r.skipped, ['DH-1']);
  assert.deepEqual(r.results.map((x) => [x.task, x.merge, x.result]), [['DH-2', m['DH-2'], 'done'], ['DH-3', m['DH-3'], 'done']]);
});

test('one failed recheck does not stop the others', async () => {
  const start = ({ task: id }) => (id === 'DH-2' ? Promise.reject(new Error('the provider refused the run')) : Promise.resolve({ run: 'run-3' }));
  const r = await laneRecheck(p.project, { actor: COORD, start });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed, [{ task: 'DH-2', reason: 'the provider refused the run' }]);
  assert.ok(r.lines.some((l) => l.startsWith('DH-2: ') && l.includes('the provider refused the run')), r.lines.join('\n'));
  assert.equal(r.results.find((x) => x.task === 'DH-3').result, 'done');
});

test('a recheck runs while another process holds the lane lock', { timeout: 60000 }, async () => {
  const lock = path.join(lockDir(p.project), 'lane.lock');
  const integrate = pathToFileURL(path.resolve('src/integrate.mjs')).href;
  // As laneCheck does: the lock is held for as long as the work inside withLock runs, here until the test ends it.
  const holder = spawn(process.execPath, ['--input-type=module', '-e',
    `import { withLock } from ${JSON.stringify(integrate)}; withLock(${JSON.stringify(lock)}, () => { process.stdout.write('held\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); });`],
  { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    await once(holder.stdout, 'data');
    assert.equal(fs.existsSync(lock), true);
    const state = fs.readFileSync(stateFile());
    const r = await laneRecheck(p.project, { actor: COORD, start: () => Promise.resolve({ run: 'run-x' }) });
    assert.equal(r.ok, true, r.lines.join('\n'));
    assert.deepEqual(r.results.map((x) => x.task), ['DH-2', 'DH-3']);
    assert.deepEqual(fs.readFileSync(stateFile()), state);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) {
      const exited = once(holder, 'exit');
      holder.kill();
      await exited;
    }
  }
});

test('runAsync, the start the recheck runs use, reports output and exit status without throwing', async () => {
  const r = await runAsync(process.execPath, ['-e', "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"]);
  assert.deepEqual([r.ok, r.status, r.stdout, r.stderr], [false, 3, 'out', 'err']);
  assert.equal((await runAsync(process.execPath, ['-e', ''])).ok, true);
  const missing = await runAsync('hb-no-such-program-dh-1304', []);
  assert.equal(missing.ok, false);
  assert.equal(missing.error?.code, 'ENOENT');
});

// DH-1700: hb lane recheck --profile <id> starts each recheck run on that profile; without it the runs start as before.
test('--profile reaches every recheck start and its hb run; without it nothing changes', async () => {
  const seen = [];
  const r = await laneRecheck(p.project, { actor: COORD, profile: 'claude-subscription', start: (s) => { seen.push(s); return Promise.resolve({ run: 'run-p' }); } });
  assert.equal(r.ok, true, r.lines.join('\n'));
  const m = merges();
  assert.deepEqual(seen, [{ task: 'DH-2', merge: m['DH-2'], actor: COORD, profile: 'claude-subscription' }, { task: 'DH-3', merge: m['DH-3'], actor: COORD, profile: 'claude-subscription' }]);
  // The real start, with a fake process runner: hb run hornbook-recheck carries --profile only when one is given.
  const argvs = async (profile) => {
    const runs = [];
    const run = async (_cmd, argv) => {
      runs.push(argv.slice(1));
      return { ok: true, stdout: JSON.stringify(argv.includes('--wait') ? { verdict: 'passed' } : { run: 'run-1' }), stderr: '' };
    };
    assert.deepEqual(await startRecheck(p.project, { task: 'DH-2', merge: 'abc', actor: COORD, ...(profile && { profile }) }, run), { run: 'run-1', digest: null });
    return runs;
  };
  const [withProfile, without] = [await argvs('claude-subscription'), await argvs()];
  assert.deepEqual(withProfile[0], ['run', 'hornbook-recheck', '--task', 'DH-2', '--subject', 'code', '--head', 'abc', '--as', COORD, '--profile', 'claude-subscription', '--json', '--project', p.project]);
  assert.deepEqual(without[0], ['run', 'hornbook-recheck', '--task', 'DH-2', '--subject', 'code', '--head', 'abc', '--as', COORD, '--json', '--project', p.project]);
  // The wait takes no profile: it follows the run it names.
  assert.deepEqual(withProfile[1], without[1]);
});

test('the CLI takes --profile for hb lane recheck only; every other hb lane command refuses it as before', () => {
  const hb = (...args) => spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'lane', ...args, '--profile', 'claude-subscription', '--project', p.project], { encoding: 'utf8', windowsHide: true });
  for (const sub of ['prep', 'check', 'land', 'status', 'drop', 'split', 'refresh']) {
    const r = hb(sub);
    assert.equal(r.status, 1, `${sub}: ${r.stderr}`);
    assert.match(r.stderr, /^hb: --profile applies only to hb run, hb deliver and hb pump$/m, sub);
  }
  // The same check refuses the others before anything else, so hb lane recheck passing it shows the option is taken;
  // this fixture's release is in no commit, so what stops it afterwards is that.
  const recheck = hb('recheck', '--as', COORD);
  assert.doesNotMatch(recheck.stderr, /--profile applies only/);
  assert.match(recheck.stderr, /the Hornbook setup is not committed yet/);
});
