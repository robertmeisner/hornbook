// DH-243: a workflow node whose shell cannot find hb on PATH invokes the launching CLI through HB_CLI. The actual
// launch environment of both hb run modes is recorded from a stand-in Archon, and the recorded entry point is then
// called with Node from an installation whose path contains spaces: reads work, and the read-only write guard holds.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeProject, refine, task } from './backlog-helpers.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ID = 'CF-1';
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const plat = `${process.platform}-${process.arch}`;
const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-cli-fallback-'));

// The launching installation, in a path with spaces: the same package, copied where an installer or checkout may put it.
const install = path.join(root, 'program files', 'hornbook');
for (const dir of ['bin', 'src', 'components/backlog']) fs.cpSync(path.join(ROOT, dir), path.join(install, dir), { recursive: true });
const cli = path.join(install, 'bin/hb.mjs');
const archon = await import(pathToFileURL(path.join(install, 'src/run-start.mjs')).href);
const detach = await import(pathToFileURL(path.join(install, 'src/detach.mjs')).href);

// A configured project: the backlog component, an active release whose Archon is a stand-in, and the ledger that
// records .harness/bin as preexisting so hb's own verify does not report it as unowned.
const fixture = makeProject();
const project = fixture.project;
const ACTOR = 'claude:coordinator';
task(project, ['init', '--prefix', 'CF'], { as: ACTOR });
task(project, ['new', 'Fallback task'], { as: ACTOR });
refine(project, ID, ACTOR);
const origin = git(project, 'remote', 'get-url', 'origin');
const home = path.join(root, 'hb home');
const archonBin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
fs.mkdirSync(path.dirname(archonBin), { recursive: true });
placeStandIn(archonBin);
fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', history: [] }));
fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({
  id: 'test', tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } },
}));
sealRelease(path.join(project, '.harness/releases/test'));
const owned = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: {}, preexisting: owned, reused: {} }));

// The stand-in Archon records the environment of a workflow run child; only the detached launch needs it to name a run.
const STATE = path.join(root, 'state');
fs.mkdirSync(STATE);
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n);
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub] = process.argv.slice(2);
  if (sub === 'runs' || sub === 'status') out({ runs: [] });
  else if (sub === 'get') out({ workflow_name: 'probe', status: 'completed' });
  else if (sub === 'run') {
    fs.appendFileSync(f('env.jsonl'), JSON.stringify({ HB_CLI: process.env.HB_CLI ?? null, HB_READONLY: process.env.HB_READONLY ?? null }) + '\\n');
    if (process.env.DH243_RUN === '1') fs.writeSync(1, 'run log logs/${UUID}.jsonl\\n');
  }
  process.exit(0);
}`);

const saved = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS', 'HB_CLI', 'DH243_RUN', 'PATH'].map((k) => [k, process.env[k]]));
after(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
process.env.HB_HOME = home;
process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
// An inherited value must never reach a node: the launch replaces it with this installation's entry point.
const elsewhere = path.join(root, 'elsewhere', 'hb.mjs');
process.env.HB_CLI = elsewhere;
const FAST = { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 100, readMs: 30000 };

const reset = () => { fs.rmSync(STATE, { recursive: true, force: true }); fs.mkdirSync(STATE); };
const recorded = () => fs.readFileSync(path.join(STATE, 'env.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// A node's PATH: everything the test's shell had, except every folder that carries an hb command. Git and the rest
// stay reachable, so this is a restricted PATH and not a broken one.
const hbNames = process.platform === 'win32' ? ['hb', 'hb.exe', 'hb.cmd', 'hb.bat'] : ['hb'];
const withoutHb = (value) => value.split(path.delimiter).filter((dir) => !hbNames.some((name) => fs.existsSync(path.join(dir, name)))).join(path.delimiter);
process.env.PATH = withoutHb(process.env.PATH ?? '');
assert.equal(spawnSync('hb', ['--version'], { encoding: 'utf8', windowsHide: true }).error?.code, 'ENOENT', 'hb must be absent from the restricted PATH');
assert.equal(spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).status, 0, 'the restricted PATH still runs git');

const samePath = (a, b) => fs.realpathSync(a) === fs.realpathSync(b);

// What a node in the run does with the recorded entry point, with no hb on PATH: two reads and the write guard.
function exercise(entry) {
  const env = { ...process.env, HB_CLI: entry.HB_CLI, HB_READONLY: entry.HB_READONLY, DEEPSEEK_API_KEY: '', HB_ACTOR: '', HB_SESSION: '' };
  const run = (...args) => spawnSync(process.execPath, [entry.HB_CLI, ...args, '--project', project], { cwd: project, encoding: 'utf8', env, windowsHide: true });
  assert.ok(path.isAbsolute(entry.HB_CLI) && entry.HB_CLI.includes(' '), `the entry point is absolute and its path has spaces: ${entry.HB_CLI}`);
  assert.ok(samePath(entry.HB_CLI, cli), `the entry point is the launching installation's CLI: ${entry.HB_CLI}`);
  assert.equal(entry.HB_READONLY, origin);
  const show = run('task', 'show', ID);
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, new RegExp(`id: ${ID}`));
  const report = run('report');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /### Numbers/);
  assert.match(report.stdout, /Releases/);
  const claim = run('task', 'claim', ID, '--as', 'claude:node');
  assert.notEqual(claim.status, 0, 'a node may not write the backlog');
  assert.match(claim.stderr, /may only read the backlog \(HB_READONLY is set, as in workflow runs\)/);
}

test('a foreground run gives its node the absolute CLI entry point, replacing an inherited value', async () => {
  reset();
  // No run is listed, so runWorkflow ends by refusing to name it: the Archon child has already run and recorded its environment.
  await assert.rejects(archon.runWorkflow(project, 'probe', 'x', { noWorktree: true, queryTimeout: 20000 }), /cannot tell which run this was/);
  const entries = recorded();
  assert.equal(entries.length, 1);
  assert.notEqual(entries[0].HB_CLI, elsewhere);
  exercise(entries[0]);
});

test('a detached run gives its node the same absolute CLI entry point', async (t) => {
  reset();
  process.env.DH243_RUN = '1';
  const result = await detach.launchDetached(project, 'probe', 'x', { noWorktree: true, timing: FAST });
  const alive = () => { try { process.kill(result.supervisorPid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
  const settled = async () => {
    const deadline = performance.now() + 60000;
    while (alive() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!alive(), 'the owned supervisor must exit before fixture teardown');
  };
  t.after(async () => {
    if (!alive()) return;
    if (result.started) await detach.cancelDetached(project, result.started.run).catch(() => {});
    await settled();
  });
  try {
    assert.ok(result.started, JSON.stringify(result));
    const entries = recorded();
    assert.equal(entries.length, 1);
    assert.notEqual(entries[0].HB_CLI, elsewhere);
    exercise(entries[0]);
  } finally {
    delete process.env.DH243_RUN;
    await settled();
  }
});

