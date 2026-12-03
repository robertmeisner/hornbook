// DH-1448: hb bench-replay run gives each replay task's text to a harness arm (a throwaway task through hb run) and a
// direct arm (one Claude Code session), each starting from the task's baseline commit, grades both with DH-1447 and
// writes one card per arm. Stand-in claude and hb programs on PATH record what they receive; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, task, tmp } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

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

// The stand-ins log every start and write what they see into HB_REPLAY_FIXTURE_OUT. HB_REPLAY_FIXTURE_FIX names, per arm,
// the files the attempt writes: the accepted fix, or nothing.
const PRELUDE = `const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const OUT = process.env.HB_REPLAY_FIXTURE_OUT;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify({ prog: PROG, cwd: process.cwd(), argv }) + '\\n');
const git = (...args) => execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true }).trim();
const fix = () => JSON.parse(process.env.HB_REPLAY_FIXTURE_FIX ?? '{}')[PROG === 'claude' ? 'direct' : 'harness'] ?? {};
const start = () => fs.writeFileSync(path.join(OUT, PROG + '-start.json'), JSON.stringify({ head: git('rev-parse', 'HEAD'),
  files: Object.fromEntries(JSON.parse(process.env.HB_REPLAY_FIXTURE_HELD).map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null])) }));
const write = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } };
`;
const CLAUDE = `
start();
fs.writeFileSync(path.join(OUT, 'claude-prompt.txt'), argv.at(-1));
write(fix());
const session = '11111111-1111-4111-8111-111111111111';
process.stdout.write([{ type: 'system', session_id: session }, { type: 'result', session_id: session, total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 } }].map((e) => JSON.stringify(e)).join('\\n') + '\\n');
`;
const HB = `
const cwd = process.cwd();
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const stateFile = path.join(cwd, '.fixture-hb.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { runs: 0 };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const [cmd, sub] = argv;
if (cmd === 'init') {
  start();
  const bare = cwd + '-origin.git';
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { windowsHide: true });
  git('remote', 'add', 'origin', bare);
  git('push', '-q', '-u', 'origin', 'main');
  fs.writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '.fixture-hb.json\\nbacklog/\\nruns/\\n');
  out({ manifest: 'kept' });
} else if (cmd === 'apply') out({ setup: { ignored: [], release: null } });
else if (cmd === 'task' && sub === 'new') {
  fs.mkdirSync(path.join(cwd, 'backlog', 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'backlog', 'tasks', 'bx-1.md'), '## Description\\n\\n<!-- SECTION:DESCRIPTION:BEGIN -->\\n<!-- SECTION:DESCRIPTION:END -->\\n');
  out({ id: 'BX-1' });
} else if (cmd === 'task' && sub === 'show') out({ id: argv[2], file: 'tasks/bx-1.md' });
else if (cmd === 'task') out({ ok: true });
else if (cmd === 'run' && sub === '--wait') out({ run: argv[2], verdict: 'passed' });
else if (cmd === 'run') {
  const run = 'run-' + ++state.runs;
  save();
  const record = { run, workflow: sub, costUsd: 0.5, tokens: { nodes: [] } };
  if (sub === 'hornbook-groom') fs.copyFileSync(path.join(cwd, 'backlog', 'tasks', 'bx-1.md'), path.join(OUT, 'hb-task.md'));
  if (sub === 'hornbook-task') {
    git('checkout', '-q', '-B', 'hb/task/BX-1', 'main');
    const files = fix();
    write(files);
    if (Object.keys(files).length) { git('add', '--', ...Object.keys(files)); git('commit', '-qm', 'fixture build'); }
    Object.assign(record, { costUsd: 1.25, tokens: { nodes: [
      { node: 'implement', use: 'reported' }, { node: 'review-r1', use: 'reported' }, { node: 'fix-r2', use: 'reported' },
      { node: 'review-r2', use: 'unknown' }, { node: 'review-r1.child', includedIn: 'review-r1', use: 'reported' },
    ] } });
  }
  if (sub === 'hornbook-integrate') {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'fixture integrate', 'hb/task/BX-1');
    git('push', '-q', 'origin', 'main');
    record.costUsd = 0.25;
  }
  const dir = path.join(cwd, 'runs', run);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify(record));
  // The project's own state folder: the fixture project keeps the old name.
  const stateDir = path.join(cwd, fs.existsSync(path.join(cwd, '.harness')) ? '.harness' : '.hornbook');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.appendFileSync(path.join(stateDir, 'runs.jsonl'), JSON.stringify({ run, artifacts: dir }) + '\\n');
  out({ run });
} else { process.stderr.write('fixture hb: unknown ' + argv.join(' ') + '\\n'); process.exit(1); }
`;
const BIN = (() => {
  const dir = path.join(tmp(), 'bin');
  fs.mkdirSync(dir);
  for (const [name, body] of Object.entries({ claude: CLAUDE, hb: HB })) {
    fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env node\n'use strict';\nconst PROG = ${JSON.stringify(name)};\n${PRELUDE}${body}`);
    fs.chmodSync(path.join(dir, name), 0o755);
  }
  return dir;
})();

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
    fs.writeFileSync(file, JSON.stringify({ tasks: ids.map((id) => ({ id, title: `Task ${id}`, baseline, accepted, tests: HELD, size: 'M', kind: 'code' })) }));
    return file;
  };
  return { project, baseline, two: setOf(['DH-1', 'DH-2']), three: setOf(['DH-1', 'DH-2', 'DH-3']) };
})();

const PATH = [BIN, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
function hb(args, { out = tmp(), fix = { harness: { 'src/add.mjs': ADD_FIX } } } = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'run', '--project', fixture().project, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env, PATH, HOME: tmp(), HB_CLAUDE_CONFIG_DIR: tmp(), HB_FETCH_WINDOW: '0',
      HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_FIX: JSON.stringify(fix), HB_REPLAY_FIXTURE_HELD: JSON.stringify(HELD),
    },
  });
  const calls = fs.existsSync(path.join(out, 'calls.jsonl')) ? fs.readFileSync(path.join(out, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...res, out, calls };
}
const workDir = () => path.join(tmp(), 'work');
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
  const shown = task(project, ['show', 'DH-1', '--json']);
  const { replayText } = await import('../src/bench-replay-run.mjs');
  assert.equal(prompt, replayText(shown));
  assert.match(prompt, /Do DH-1\.[\s\S]*The change\.[\s\S]*It works/);
  // --batch 1: only DH-1 ran.
  assert.ok(calls.every((c) => c.cwd.includes(`${path.sep}DH-1${path.sep}`)), JSON.stringify(calls.map((c) => c.cwd)));
});

const FIELDS = ['task', 'arm', 'sizeClass', 'kind', 'model', 'effort', 'solved', 'regressed', 'wallSeconds', 'costUsd', 'reviewRounds'];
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
  assert.deepEqual(h, { task: 'DH-1', arm: 'harness', sizeClass: 'M', kind: 'code', model: 'claude/replay-model', effort: 'high', solved: true, regressed: false, costUsd: 2, reviewRounds: 2 });
  assert.deepEqual(d, { task: 'DH-1', arm: 'direct', sizeClass: 'M', kind: 'code', model: 'claude/replay-model', effort: 'high', solved: false, regressed: false, costUsd: 0.25, reviewRounds: 0 });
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
