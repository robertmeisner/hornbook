import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';
import { sha256, storeDir, writeFile } from '../src/util.mjs';

const cli = path.resolve('bin/hb.mjs');
const shim = path.join(TEST_TMP, 'probe.cjs');
const at = '2026-10-01T10:00:00.000Z';
const root = path.join(TEST_TMP, 'projects');
const home = process.env.ARCHON_HOME;
writeFile(path.join(root, 'decoy', 'hornbook.json'), '{}');
writeFile(path.join(root, 'decoy', '.hornbook', 'runs.jsonl'), '{"run":"private","verdict":"passed"}');
process.env.HB_HOME = path.join(TEST_TMP, 'store');
const binary = process.platform === 'win32' ? 'archon.exe' : 'archon';
for (const version of ['0.14.0', '0.20.2']) {
  placeStandIn(path.join(storeDir(), 'tools', 'archon', version, binary));
}
const owner = path.join(home, 'hornbook-engines', '0.20.2');
fs.mkdirSync(owner, { recursive: true });
const database = path.join(owner, 'archon.db');
const sqlite = process.getBuiltinModule?.('node:sqlite');
const db = sqlite ? new sqlite.DatabaseSync(database) : null;
if (!db) fs.writeFileSync(database, '');
db?.exec('CREATE TABLE remote_agent_workflow_runs (id TEXT PRIMARY KEY, status TEXT, metadata TEXT)');
const add = db?.prepare('INSERT INTO remote_agent_workflow_runs VALUES (?, ?, ?)');
writeFile(shim, `
const { SYSTEM, TRACE } = process.env;
const fs = require('node:fs');
const path = require('node:path');
if (path.basename(process.argv[1]) === 'workflow') {
  fs.appendFileSync(TRACE, 'engine-started\\n');
  process.exit(1);
}
require('node:net').Server.prototype.listen = () => process.exit(88);
require('node:os').platform = () => SYSTEM === 'windows' ? 'win32' : 'linux';
require('node:os').release = () => '5.15-microsoft-standard-WSL2';
Date.now = () => Date.parse('${at}');
const checkout = process.cwd();
const projects = path.dirname(checkout) + path.sep;
for (const name of ['openSync', 'statSync', 'lstatSync', 'existsSync', 'readdirSync']) {
  const original = fs[name];
  fs[name] = function(file, ...args) {
    if (typeof file === 'string') {
      const absolute = path.resolve(file);
      if (name === 'openSync' && args[0] === 'w') fs.appendFileSync(TRACE, 'output-file\\n');
      if (absolute.startsWith(projects) && absolute !== checkout && !absolute.startsWith(checkout + path.sep))
        fs.appendFileSync(TRACE, 'unselected\\n');
    }
    return original(file, ...args);
  };
}
const read = fs.readFileSync;
fs.readFileSync = function(file, ...args) {
  if (typeof file === 'string' && path.resolve(file).startsWith(projects))
    fs.appendFileSync(TRACE, path.relative(checkout, file)+'\\n');
  return read(file, ...args);
};
require('node:module').syncBuiltinESMExports();
`);

const tree = () => fs.readdirSync(root, { recursive: true }).sort().map(name => {
  const file = path.join(root, name);
  return [name, fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8')];
});
function invoke(system, key, extra = {}, args = []) {
  const trace = path.join(TEST_TMP, 'trace');
  fs.writeFileSync(trace, '');
  const before = tree();
  const flags = process.execArgv.filter(arg => arg === '--no-experimental-sqlite' || arg === '--experimental-sqlite');
  const result = spawnSync(process.execPath, [...flags, cli, 'ui', ...args], {
    cwd: path.join(root, system), encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, NODE_OPTIONS: requireShim(shim), SYSTEM: system, TRACE: trace, HB_UI_SNAPSHOT_ID: key, ...extra },
  });
  assert.deepEqual(tree(), before);
  return { ...result, trace: fs.readFileSync(trace, 'utf8') };
}
for (const system of ['windows', 'wsl']) {
  writeFile(path.join(root, system, 'hornbook.json'), JSON.stringify({name: system, version: '1.0.0'}));
  writeFile(path.join(root, system, '.hornbook', 'active.json'), JSON.stringify({ release: 'rel-1' }));
  writeFile(path.join(root, system, '.hornbook', 'releases', 'rel-1', 'release.json'), JSON.stringify({ id: 'rel-1' }));
  const origin = fs.realpathSync(path.join(root, system));
  for (const id of ['live', 'other', 'answered', 'legacy', '']) {
    const source = id === 'other' ? origin + '-private' : origin;
    add?.run(system + id, 'running', JSON.stringify({ workflow_source: { origin: source }, message: 'private' }));
  }
  const row = (run, fields) => JSON.stringify({ run, at, command: 'private', log: 'private', ...fields });
  writeFile(path.join(root, system, '.hornbook', 'runs.jsonl'), [
    row(system, { launch: 'initial', task: 'DH-1', archonHome: 'private' }),
    row(system, { verdict: 'blocked' }), 'broken private', row(system, { verdict: 'passed', workflow: 'hornbook-task' }),
    row(system, { launch: 'private', recovery: 'resume', attempt: 1 }),
    row(system + 'live', { launch: 'private', archonHome: owner }),
    row(system + 'other', { launch: 'private', archonHome: owner }),
    row(system + 'legacy', { launch: 'private', archonHome: home }),
    row(system + 'answered', { launch: 'private', archonHome: owner }),
    row(system + 'answered', { verdict: 'paused' }),
    row('../private', { verdict: 'private', attempt: 'private' }),
    row('private', { verdict: 'private', task: '../private', workflow: 'private' }),
  ].join('\n'));
  test(system + ' exports only selected history and fresh owner activity', () => {
    const key = system + '-1';
    const { status, stdout, stderr, trace } = invoke(system, key);
    assert.equal(status, 0, stderr);
    assert.equal(stderr, '');
    assert.doesNotMatch(stdout, /private|broken/);
    const report = JSON.parse(stdout);
    assert.deepEqual({ ...report, runs: undefined }, {
      version: 1, system, project: key, observedAt: at, warnings: ['journal-damage'], runs: undefined,
    });
    const statuses = sqlite
      ? ['passed', 'unknown', 'running', 'unknown', 'unknown', 'running', 'unknown']
      : ['passed', 'unknown', 'unknown', 'unknown', 'unknown', 'paused', 'unknown'];
    assert.deepEqual(report.runs.map(r => [r.status, r.at]), statuses.map(s => [s, at]));
    for (const r of report.runs) {
      assert.match(r.run, /^[a-f0-9]{64}$/);
      assert.match(r.attempt, /^[a-f0-9]{64}$/);
    }
    assert.equal(report.runs[0].run, sha256(system));
    assert.equal(report.runs[0].task, 'DH-1');
    assert.equal(report.runs[0].workflow, 'hornbook-task');
    assert.equal(report.runs[0].run, report.runs[1].run);
    assert.notEqual(report.runs[0].attempt, report.runs[1].attempt);
    assert.deepEqual(trace.trim().split('\n').sort(), [path.join('.hornbook','runs.jsonl')]);
  });
}

const place = (name, rows) => {
  fs.cpSync(path.join(root, 'wsl'), path.join(root, name), { recursive: true });
  writeFile(path.join(root, name, '.hornbook', 'runs.jsonl'), rows.join('\n'));
};
const launch = (run) => JSON.stringify({ run, workflow: 'hornbook-task', launch: 'host', at, archonHome: owner });
// hb takes a result's time from the end of the run, which a paused run does not have.
const result = (run, time, verdict = 'paused') => JSON.stringify({ run, workflow: 'hornbook-task', verdict, at: time });
place('untimed', [launch('held'), result('held', null), launch('ended'), result('ended', null)]);
for (const [id, status] of [['held', 'paused'], ['ended', 'completed']]) {
  add?.run(id, status, JSON.stringify({ workflow_source: { origin: path.join(fs.realpathSync(root), 'untimed') } }));
}
test('a pause without a time is no damage and reads as paused only while its engine says so', () => {
  const { status, stdout, stderr } = invoke('untimed', 'one');
  assert.equal(status, 0, stderr);
  const report = JSON.parse(stdout);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.runs.map(r => [r.run, r.status, r.at]),
    [[sha256('held'), sqlite ? 'paused' : 'unknown', at], [sha256('ended'), 'unknown', at]]);
});

// DH-2932: hb run --cancel adds one line and no result to a paused run nobody watches.
const givenUp = (run) => JSON.stringify({ run, cancelLaunch: 'host', cancelledBy: 'human:private', at });
place('given-up', [launch('dropped'), result('dropped', null), givenUp('dropped'), launch('kept'), givenUp('kept'), result('kept', at, 'passed')]);
test('a paused run that was given up is exported as cancelled, and a result after the cancel stays', () => {
  const { status, stdout, stderr } = invoke('given-up', 'one');
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stdout, /private/);
  const { runs, warnings } = JSON.parse(stdout);
  assert.deepEqual([warnings, new Map(runs.map((r) => [r.run, r.status]))], [[], new Map([[sha256('dropped'), 'cancelled'], [sha256('kept'), 'passed']])]);
});

for (const [name, rows, statuses] of [
  ['undated', [result('lost', null)], []],
  ['unlaunched', [result('lost', at, 'blocked'), result('lost', null)], ['blocked']],
]) {
  place(name, rows);
  test(`${name}: a result without a time or a dated launch is still named as damage`, () => {
    const { status, stdout, stderr } = invoke(name, 'one');
    assert.equal(status, 0, stderr);
    const report = JSON.parse(stdout);
    assert.deepEqual(report.warnings, ['journal-damage']);
    assert.deepEqual(report.runs.map(r => r.status), statuses);
  });
}

// DH-2897: one rule says whether somebody cancelled a run (cancellation, src/ui-run-reason.mjs). Without a name it reads the
// run's record, so only an unsuccessful row opens one.
const recorded = { stopped: { status: 'cancelled', nodes: { implement: 'stopped' }, problems: ['run status is cancelled'] },
  faulty: { status: 'failed', nodes: { implement: 'failed' }, problems: ['private'] } };
const ended = (run, verdict, extra = {}) => JSON.stringify({ run, workflow: 'hornbook-task', verdict, at, artifacts: path.join('artifacts', run), ...extra });
place('cancels', [ended('named', 'blocked', { cancelledBy: 'human:private' }), ended('stopped', 'blocked'), ended('faulty', 'blocked'), ended('gone', 'failed'),
  ended('limit', 'blocked', { cancelledBy: 'human:private', stopped: 'private limit' }), ended('fine', 'passed'), ended('killed', 'interrupted')]);
for (const [run, record] of Object.entries(recorded)) writeFile(path.join(root, 'cancels', 'artifacts', run, 'run-record.json'), JSON.stringify({ run, verdict: 'blocked', ...record }));
test('a run somebody cancelled is exported as cancelled, with and without a name, and one that ended by itself keeps its word', () => {
  const { status, stdout, stderr, trace } = invoke('cancels', 'one');
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stdout, /private/);
  const report = JSON.parse(stdout);
  assert.equal(report.version, 1);
  const word = (run) => report.runs.find((r) => r.run === sha256(run)).status;
  assert.deepEqual(['named', 'stopped', 'faulty', 'gone', 'limit', 'fine', 'killed'].map(word), ['cancelled', 'cancelled', 'blocked', 'failed', 'blocked', 'passed', 'interrupted']);
  assert.ok(!trace.includes(path.join('artifacts', 'fine')), 'a passed run is not looked up');
});

db?.close();

test('failed fresh reads preserve history and never load cached activity', t => {
  writeFile(path.join(root, 'wsl', '.hornbook', 'engine-listings.json'), '{"private":true}');
  fs.renameSync(database, database + '.offline');
  t.after(() => fs.renameSync(database + '.offline', database));
  const { stdout, status, stderr, trace } = invoke('wsl', 'one', {}, ['--project', '.']);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  assert.doesNotMatch(stdout + trace, /private|engine-listings|engine-started|output-file/);
  assert.deepEqual(JSON.parse(stdout).runs.map(r => r.status), ['passed', 'unknown', 'unknown', 'unknown', 'unknown', 'paused', 'unknown']);
});

test('invalid selectors fail before project reads', () => {
  for (const result of [invoke('wsl', '../private'), invoke('wsl', 'one', { HB_UI_SOURCES: 'private' }),
    invoke('wsl', 'one', {}, ['--project', 'private', '--project', '.'])]) {
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'hb: cannot export run snapshot\n');
    assert.equal(result.stdout + result.trace, '');
  }
});
