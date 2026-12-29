// scripts/try-public-copy.mjs tries a public copy in two invented projects; a small stand-in for hb records each call (DH-2919).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const script = fileURLToPath(new URL('../scripts/try-public-copy.mjs', import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, 'try-copy-')));
test.after(() => removeFolder(root));

const LOG = path.join(root, 'calls.jsonl');
const PLAN = path.join(root, 'faults.json');
// It records what it was given, breaks where the test planted a fault, and keeps the records the real hb keeps of a release.
const standIn = (version) => `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2), cwd = process.cwd(), env = process.env, version = '${version}';
const command = args.join(' ').replace(/ --as \\S+/, '');
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ version, command, cwd, hb: import.meta.dirname, env }) + '\\n');
const plan = JSON.parse(fs.readFileSync(${JSON.stringify(PLAN)}, 'utf8'));
const fault = plan.find((f) => f.version === version && f.command === command && f.times > 0);
if (fault) {
  fault.times--;
  fs.writeFileSync(${JSON.stringify(PLAN)}, JSON.stringify(plan));
  console.error(fault.text);
  if (!fault.exit0) process.exit(1);
}
const SAID = { init: 'one two\\n three', apply: 'one two', start: 'one two three four', doctor: 'one', new: 'created TASK-7\\nnext: go on', 'goal-fit': 'one two three' };
const said = SAID[args[0] === 'task' ? args[1] : args[0]];
if (said) console.log(said);
if (args[0] === 'apply') console.error('and three more');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const active = '.hornbook/active.json';
const release = () => {
  const before = fs.existsSync(active) ? read(active).release : null;
  const id = version + '-' + fs.readdirSync('.hornbook', { withFileTypes: true }).length + '-' + (fs.existsSync('.hornbook/releases') ? fs.readdirSync('.hornbook/releases').length : 0);
  write('.hornbook/releases/' + id + '/release.json', { id, components: { 'fun-worlds': { enabled: read('hornbook.json').worlds === true } } });
  write(active, { release: id, previous: before });
};
if (args[0] === 'init') {
  const bare = path.join(env.HB_HOME, 'remotes', path.basename(cwd) + '.git');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  execFileSync('git', ['remote', 'add', 'origin', bare], { windowsHide: true });
  write('hornbook.json', {});
  fs.mkdirSync('.hornbook');
}
if (args[0] === 'apply') release();
if (command === 'component enable fun-worlds') write('hornbook.json', { worlds: !fault });
if (args[0] === 'upgrade') release();
if (args[0] === 'rollback' && !fault) write(active, { release: read(active).previous, previous: read(active).release });
`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const copy = path.join(root, 'copy');
fs.mkdirSync(path.join(copy, 'bin'), { recursive: true });
git(copy, 'init', '-q', '-b', 'main');
const publish = (version) => {
  fs.writeFileSync(path.join(copy, 'bin/hb.mjs'), standIn(version));
  git(copy, 'add', '-A');
  git(copy, 'commit', '-q', '-m', version);
  return git(copy, 'rev-parse', 'HEAD');
};
const published = publish('old');
publish('new');

let count = 0;
const trial = (faults = [], args = [copy, published]) => {
  const temp = path.join(root, `temp-${count++}`);
  fs.mkdirSync(temp);
  fs.writeFileSync(LOG, '');
  fs.writeFileSync(PLAN, JSON.stringify(faults));
  // Only the wait between tries is shortened; everything else is the script as a person starts it.
  const start = `import(${JSON.stringify(new URL('../scripts/try-public-copy.mjs', import.meta.url).href)}).then(async (m) => { process.exitCode = await m.main(${JSON.stringify(args)}, { wait: 1 }); })`;
  const r = spawnSync(process.execPath, ['-e', start], { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, HB_PROJECT: 'mine', CLAUDE_CONFIG_DIR: 'mine', CODEX_HOME: 'mine', XDG_CONFIG_HOME: 'mine', GIT_DIR: 'mine' } });
  return { ...r, temp, left: fs.readdirSync(temp), calls: fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
};
const FIRST = ['new init --local-remote', 'new apply', 'new start', 'new doctor', 'new task new Say hello',
  'new task goal-fit TASK-7 yes It is the first thing the project is for', 'new component enable fun-worlds', 'new upgrade'];
const SECOND = ['old init --local-remote', 'old apply', 'old start', 'old doctor', 'new upgrade', 'new rollback'];
const called = (r) => r.calls.map((c) => `${c.version} ${c.command}`);

test('it sets up one project, updates another and goes back, all inside one folder that is gone afterwards', () => {
  const r = trial();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(called(r), [...FIRST, ...SECOND]);
  const inside = (p) => p.startsWith(r.temp + path.sep);
  for (const { cwd, hb, env, command } of r.calls) {
    for (const place of [cwd, hb, env.HOME, env.USERPROFILE, env.HB_HOME, env.ARCHON_HOME]) assert.ok(inside(place), `${command}: ${place}`);
    assert.deepEqual(Object.entries(env).filter(([, v]) => v === 'mine'), [], command);
  }
  assert.equal(new Set(r.calls.map((c) => c.cwd)).size, 2, 'two projects');
  assert.match(r.stdout, /new project: hb doctor: ok/);
  assert.match(r.stdout, /update: hb rollback: ok/);
  assert.deepEqual(r.left, []);
});

test('one line says how many words hb printed from hb init to a first task, a failed try left out', () => {
  // The published version prints the same words and is not counted; neither are the words of the try that failed.
  const r = trial([{ version: 'new', command: 'apply', text: 'many more words: fetch failed', times: 1 }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter((l) => /\bwords\b/.test(l)),
    ['words hb printed up to a first task: 21 (init 3, apply 5, start 4, doctor 1, task new 5, task goal-fit 3); start ran without an agent session, so it printed the role rules in place of the list of files to read']);
});

test('the first failure exits 1 and names its step and the folder, which stays', () => {
  const cases = [
    [{ version: 'new', command: 'doctor' }, 'new project: hb doctor', 4],
    [{ version: 'new', command: 'component enable fun-worlds', exit0: true }, 'new project: 3D worlds are on', 8],
    [{ version: 'new', command: 'rollback', exit0: true }, 'update: the version before is active again', 14],
  ];
  for (const [fault, step, calls] of cases) {
    const r = trial([{ ...fault, text: 'planted fault', times: 1 }]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`${step}: failed`), r.stdout);
    assert.equal(r.calls.length, calls, `nothing runs after ${step}`);
    assert.equal(r.left.length, 1);
    const folder = path.join(r.temp, r.left[0]);
    assert.ok(r.stderr.includes(step) && r.stderr.includes(folder), r.stderr);
    if (!fault.exit0) assert.match(r.stderr, /planted fault/);
  }
});

test('a step that failed only because the network was gone is tried again, up to three times', () => {
  const lost = { version: 'new', command: 'apply', text: 'download failed: getaddrinfo ENOTFOUND registry.example.org' };
  const back = trial([{ ...lost, times: 3 }]);
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.equal(called(back).filter((c) => c === 'new apply').length, 4);
  assert.match(back.stdout, /new project: hb apply: no network or a broken download, trying again, 3 of 3/);
  const gone = trial([{ ...lost, times: 9 }]);
  assert.equal(gone.status, 1);
  assert.equal(called(gone).filter((c) => c === 'new apply').length, 4);
  assert.match(gone.stderr, /new project: hb apply.*network/s);
});

test('it refuses a published commit that the copy does not hold and starts nothing', () => {
  const r = trial([], [copy, '0'.repeat(40)]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /published commit/);
  assert.deepEqual([r.calls, r.left], [[], []]);
  assert.match(spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true }).stderr, /usage: try-public-copy/);
});
