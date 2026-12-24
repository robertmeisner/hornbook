// DH-1448: hb bench-replay run gives each replay task's text to a harness arm (a throwaway task through hb run) and a
// direct arm (one Claude Code session), each starting from the task's baseline commit, grades both with DH-1447 and
// writes one card per arm. Stand-in claude and hb programs on PATH record what they receive; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, task, tmp } from './backlog-helpers.mjs';
import { replayEnv } from './bench-replay-standins.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import runtimeFakes from './runtime-fakes.cjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TIERS = { checkTiers: { full: { test: 'node run-all.mjs' }, singleTest: ['node', '{test}'] } };
const RUN_ALL = `import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const bad = readdirSync('test').filter((f) => f.endsWith('.test.mjs')).filter((f) => spawnSync(process.execPath, ['test/' + f], { windowsHide: true }).status !== 0);
process.exit(bad.length ? 1 : 0);
`;
const check = (expr) => `import assert from 'node:assert';\n${expr}\n`;
const ADD_FIX = 'export const add = (a, b) => a + b;\n';
const MUL_TEST = check("import { mul } from '../src/mul.mjs';\nassert.equal(mul(2, 3), 6);");
// The held-back files: one the accepted change adds, one it changes.
const HELD = ['test/add.test.mjs', 'test/mul.test.mjs'];

function commit(project, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text);
  }
  git(project, 'add', '--', ...Object.keys(files));
  git(project, 'commit', '-qm', Object.keys(files).join(' '));
  return git(project, 'rev-parse', 'HEAD');
}

// A ledger with DH-1..DH-3 and, on main, a baseline where add is wrong and an accepted commit that fixes it, adds
// test/add.test.mjs and changes test/mul.test.mjs. Every task replays the same change.
let shared;
const fixture = () => shared ??= (() => {
  const { project } = fixtures.tasks(3);
  const baseline = commit(project, {
    'hornbook.json': JSON.stringify(TIERS), 'run-all.mjs': RUN_ALL, 'src/add.mjs': 'export const add = (a, b) => a - b;\n',
    'src/mul.mjs': 'export const mul = (a, b) => a * b;\n', 'test/mul.test.mjs': MUL_TEST,
  });
  const accepted = commit(project, {
    'src/add.mjs': ADD_FIX, 'test/add.test.mjs': check("import { add } from '../src/add.mjs';\nassert.equal(add(2, 3), 5);"),
    'test/mul.test.mjs': `${MUL_TEST}assert.equal(mul(0, 3), 0);\n`,
  });
  const setOf = (ids) => {
    const file = path.join(tmp(), 'set.json');
    fs.writeFileSync(file, JSON.stringify({ tasks: ids.map((id) => ({ id, title: `Task "${id}" & %PATH%`, baseline, accepted, tests: HELD, size: 'M', kind: 'code' })) }));
    return file;
  };
  return { project, baseline, two: setOf(['DH-1', 'DH-2']), three: setOf(['DH-1', 'DH-2', 'DH-3']) };
})();

function hb(args, { out = tmp(), env = replayEnv(), fix = { harness: { 'src/add.mjs': ADD_FIX } } } = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'run', '--project', fixture().project, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: {
      ...env,
      HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_FIX: JSON.stringify(fix), HB_REPLAY_FIXTURE_HELD: JSON.stringify(HELD),
    },
  });
  const calls = fs.existsSync(path.join(out, 'calls.jsonl')) ? fs.readFileSync(path.join(out, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...res, out, calls };
}
const workDir = () => path.join(tmp(), 'work with spaces');
const card = (work, id, arm) => JSON.parse(fs.readFileSync(path.join(work, 'cards', `${id}-${arm}.json`), 'utf8'));

// One --batch 1 run over a two-task set: the harness stand-in applies the accepted fix, the claude stand-in changes nothing.
let first;
const firstRun = () => first ??= (() => {
  const work = workDir();
  const res = hb(['--set', fixture().two, '--work', work, '--model', 'claude/replay-model', '--effort', 'high', '--batch', '1']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return { ...res, work };
})();

test('start state: each arm starts at the baseline without the held-back changes, and both get one text built from the task', async () => {
  const { out, calls } = firstRun();
  const { project, baseline } = fixture();
  const atBaseline = Object.fromEntries(HELD.map((f) => {
    const shown = spawnSync('git', ['show', `${baseline}:${f}`], { cwd: project, encoding: 'utf8', windowsHide: true });
    return [f, shown.status === 0 ? shown.stdout : null];
  }));
  for (const prog of ['claude', 'hb']) {
    const start = JSON.parse(fs.readFileSync(path.join(out, `${prog}-start.json`), 'utf8'));
    assert.deepEqual(start, { head: baseline, files: atBaseline }, prog);
  }
  assert.equal(atBaseline['test/add.test.mjs'], null);
  assert.equal(atBaseline['test/mul.test.mjs'], MUL_TEST);
  const prompt = fs.readFileSync(path.join(out, 'claude-prompt.txt'), 'utf8');
  const description = /<!-- SECTION:DESCRIPTION:BEGIN -->\n([\s\S]*?)\n<!-- SECTION:DESCRIPTION:END -->/.exec(fs.readFileSync(path.join(out, 'hb-task.md'), 'utf8'))[1];
  assert.equal(description, prompt);
  const created = calls.find(c => c.prog === 'hb' && c.argv[0] === 'task' && c.argv[1] === 'new');
  assert.equal(created.argv[2], 'DH-1: Task "DH-1" & %PATH%');
  assert.equal(calls.find(c => c.prog === 'claude').argv.at(-1), prompt);
  const shown = task(project, ['show', 'DH-1', '--json']);
  const { replayText } = await import('../src/bench-replay-run.mjs');
  assert.equal(prompt, replayText(shown));
  assert.match(prompt, /Do DH-1\.[\s\S]*The change\.[\s\S]*It works/);
  // --batch 1: only DH-1 ran.
  assert.ok(calls.every((c) => c.cwd.includes(`${path.sep}DH-1${path.sep}`)), JSON.stringify(calls.map((c) => c.cwd)));
});

const FIELDS = ['task', 'arm', 'sizeClass', 'kind', 'model', 'effort', 'setup', 'solved', 'regressed', 'wallSeconds', 'costUsd', 'reviewRounds', 'grader', 'score'];
test('cards: one card per arm with exactly the card fields, graded, with each arm\'s cost and review rounds', () => {
  const { work } = firstRun();
  assert.deepEqual(fs.readdirSync(path.join(work, 'cards')).sort(), ['DH-1-direct.json', 'DH-1-harness.json']);
  const harness = card(work, 'DH-1', 'harness');
  const direct = card(work, 'DH-1', 'direct');
  for (const c of [harness, direct]) {
    assert.deepEqual(Object.keys(c).sort(), [...FIELDS].sort());
    assert.ok(typeof c.wallSeconds === 'number' && c.wallSeconds >= 0);
  }
  const { wallSeconds: _h, ...h } = harness;
  const { wallSeconds: _d, ...d } = direct;
  // The harness stand-in applied the accepted fix; the claude stand-in changed nothing.
  assert.deepEqual(h, { task: 'DH-1', arm: 'harness', sizeClass: 'M', kind: 'code', model: 'claude/replay-model', effort: 'high', setup: null, solved: true, regressed: false, costUsd: 2, reviewRounds: 2, grader: 'tests', score: null });
  assert.deepEqual(d, { task: 'DH-1', arm: 'direct', sizeClass: 'M', kind: 'code', model: 'claude/replay-model', effort: 'high', setup: null, solved: false, regressed: false, costUsd: 0.25, reviewRounds: 0, grader: 'tests', score: null });
});

test('wall time: a clock set back during an attempt does not change the time either arm records', () => {
  // Every look at the time of day in the benchmark's own process finds it one minute further back; the stand-ins keep theirs.
  const preload = path.join(tmp(), 'clock-back.cjs');
  fs.writeFileSync(preload, `if (process.argv[2] === 'bench-replay') {
  const now = Date.now;
  let looks = 0;
  Date.now = () => now() - 60000 * ++looks;
}
`);
  const env = replayEnv();
  const work = workDir();
  const started = performance.now();
  const res = hb(['--set', fixture().two, '--work', work, '--model', 'claude/replay-model', '--batch', '1'], { env: { ...env, ...runtimeFakes.preloadEnv(preload, env) } });
  const whole = (performance.now() - started) / 1000;
  assert.equal(res.status, 0, res.stderr + res.stdout);
  for (const arm of ['harness', 'direct']) {
    const { wallSeconds } = card(work, 'DH-1', arm);
    assert.ok(wallSeconds > 0 && wallSeconds < whole, `${arm}: wallSeconds ${wallSeconds} of a command that took ${whole} s`);
  }
});

test('same cohort: both arms run one model and effort; another provider or no resolvable model is refused before any stand-in', () => {
  const { work, calls } = firstRun();
  const claude = calls.find((c) => c.prog === 'claude').argv;
  assert.equal(claude[claude.indexOf('--model') + 1], 'replay-model');
  assert.equal(claude[claude.indexOf('--effort') + 1], 'high');
  const manifest = JSON.parse(fs.readFileSync(path.join(work, 'DH-1', 'harness', 'hornbook.json'), 'utf8'));
  assert.deepEqual(manifest.archon, { provider: 'claude', model: 'replay-model', effort: 'high' });
  // The throwaway clone keeps the project's own checks.
  assert.deepEqual(manifest.checkTiers, TIERS.checkTiers);
  for (const [args, message] of [
    [['--model', 'codex/gpt'], /Claude Code only, so provider codex/],
    [[], /names none; pass --model claude\/<model>/],
  ]) {
    const res = hb(['--set', fixture().two, '--work', workDir(), ...args]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, message);
    assert.deepEqual(res.calls, []);
  }
});

test('resume and approval: a finished instance is not started again; more than 2 instances need --approved, which is saved', () => {
  const work = workDir();
  const refused = hb(['--set', fixture().three, '--work', work, '--model', 'claude/replay-model']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /3 instances; a run of more than 2 needs --approved/);
  assert.deepEqual(refused.calls, []);
  assert.equal(fs.existsSync(work), false);

  const approved = hb(['--set', fixture().three, '--work', work, '--model', 'claude/replay-model', '--batch', '1', '--approved', 'owner approved 3 tasks in chat']);
  assert.equal(approved.status, 0, approved.stderr + approved.stdout);
  assert.equal(fs.readFileSync(path.join(work, 'approved.txt'), 'utf8'), 'owner approved 3 tasks in chat\n');
  assert.ok(approved.calls.some((c) => c.cwd.includes(`${path.sep}DH-1${path.sep}`)));

  const resumed = hb(['--set', fixture().three, '--work', work, '--resume', '--batch', '1']);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  assert.ok(resumed.calls.length > 0);
  assert.ok(resumed.calls.every((c) => c.cwd.includes(`${path.sep}DH-2${path.sep}`)), JSON.stringify(resumed.calls.map((c) => c.cwd)));
  assert.deepEqual(fs.readdirSync(path.join(work, 'cards')).sort(), ['DH-1-direct.json', 'DH-1-harness.json', 'DH-2-direct.json', 'DH-2-harness.json']);
});

test('missing private claude leaves the direct arm unresolved without reaching a parent decoy', () => {
  const decoy = tmp();
  const log = path.join(decoy, 'called');
  if (process.platform === 'win32') placeStandIn(path.join(decoy, 'claude.exe'));
  else fs.symlinkSync(runtimeFakes.nodeProgram(), path.join(decoy, 'claude'));
  const parent = { ...process.env, PATH: decoy, Path: decoy };
  const probe = (env, cwd, file) => spawnSync('claude', ['-e', "require('node:fs').writeFileSync(process.argv[1], 'called')", file],
    { env, cwd, encoding: 'utf8', windowsHide: true });
  const proof = path.join(decoy, 'proof');
  const found = probe({ PATH: decoy, SystemRoot: parent.SystemRoot }, tmp(), proof);
  assert.equal(found.status, 0, found.error?.message ?? found.stderr);
  assert.equal(fs.readFileSync(proof, 'utf8'), 'called');

  const work = workDir();
  const env = replayEnv(parent, false);
  assert.deepEqual(Object.keys(env).filter(key => key.toLowerCase() === 'path'), ['PATH']);
  // Observe the actual direct launch too. A Node decoy can reject Claude flags before evaluating any script.
  const observer = path.join(tmp(), 'observe.mjs');
  const launch = path.join(decoy, 'launch.json');
  fs.writeFileSync(observer, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const child = process.getBuiltinModule('node:child_process');
    const spawn = child.spawnSync;
    child.spawnSync = (file, args, options) => {
      const result = spawn(file, args, options);
      if (file === 'claude') fs.writeFileSync(${JSON.stringify(launch)}, JSON.stringify({
        cwd: options.cwd, code: result.error?.code, path: options.env.PATH
      }));
      return result;
    };
    syncBuiltinESMExports();
  `);
  Object.assign(env, runtimeFakes.preloadEnv(observer, env));
  const out = tmp();
  const res = hb(['--set', fixture().two, '--work', work, '--model', 'claude/replay-model', '--batch', '1'], { env, out });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const cwd = path.join(work, 'DH-1', 'direct');
  assert.ok(fs.statSync(cwd).isDirectory());
  assert.deepEqual(JSON.parse(fs.readFileSync(launch, 'utf8')), { cwd, code: 'ENOENT', path: env.PATH });
  const missing = probe({ ...env, HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_HELD: '[]' }, cwd, log);
  assert.equal(missing.error?.code, 'ENOENT', missing.stderr);
  assert.match(res.stdout + res.stderr, /DH-1: direct arm unresolved/);
  assert.equal(card(work, 'DH-1', 'direct').solved, false);
  assert.equal(fs.existsSync(log), false);
});
