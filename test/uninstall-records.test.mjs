// DH-885: hb uninstall keeps the project's run records unless --remove-records asks for their removal.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { install, readLedger, uninstall } from '../src/project.mjs';
import { statePath } from '../src/names.mjs';
import { walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

// A run of the workflow-run suite has it set; only the refusal case sets it, on purpose.
delete process.env.HB_READONLY;

const repoRoot = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const RECORDS = ['last-run-1.log', 'releases', 'runs.jsonl'];
// The first line names last-run-1.log: a launch Archon has named holds no activation, so the later install is not refused.
const RUN_LOG = '{"run":"a","release":"other-1","log":".harness/last-run-1.log"}\n{"run":"b","release":"other-1"}\n{"run":"c","release":"other-1"}\n';
let release;

// One release is built for the file and installed into each project: only the project differs between cases.
before(async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'builder-'));
  const c = (kind, name = kind) => ({ kind, source: { type: 'local', path: path.join(repoRoot, 'components', name) } });
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: { core: c('plugin', 'core'), policy: c('policy'), backlog: c('backlog') },
  });
  release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
});

// A git project with no ignore rule of its own, a run log of three lines, a last-run log and an installed release.
// The run log is written first, so the state folder takes the name `folder`.
function project(folder = '.harness') {
  const p = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  git(p, 'init', '-q');
  writeFile(path.join(p, folder, 'runs.jsonl'), RUN_LOG);
  writeFile(path.join(p, folder, 'last-run-1.log'), 'the last run\n');
  install(p, release.dir);
  return p;
}

const read = (root, files) => Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(root, f), 'latin1')]));
const records = (dir) => read(dir, walk(dir, new Set()).filter((f) => RECORDS.includes(f.split('/')[0])));
const everything = (p) => read(p, walk(p, new Set(['.git'])));

for (const folder of ['.harness', '.hornbook']) {
  test(`a default uninstall removes the owned files and the state files and keeps the records of ${folder} byte for byte`, () => {
    const p = project(folder);
    const dir = statePath(p);
    assert.equal(path.basename(dir), folder);
    const owned = Object.keys(readLedger(p).files);
    assert.ok(owned.length > 0);
    const before = records(dir);
    assert.ok(Object.keys(before).some((f) => f.startsWith('releases/')), 'the installed release is a record');

    const res = uninstall(p);

    for (const rel of owned) assert.equal(fs.existsSync(path.join(p, rel)), false, `${rel} is removed`);
    for (const f of ['ledger.json', 'active.json', 'pending.json', 'local.json']) assert.equal(fs.existsSync(path.join(dir, f)), false, `${f} is removed`);
    assert.deepEqual(records(dir), before);
    assert.deepEqual(res.records, { kept: RECORDS, removed: [] });
    assert.deepEqual(res.kept, []);
  });
}

test('after a default uninstall git lists nothing under the state folder, and installing the release again keeps the run log', () => {
  const p = project();
  const dir = statePath(p);
  uninstall(p);
  assert.equal(git(p, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l.includes('.harness')).join('\n'), '');
  assert.equal(fs.existsSync(path.join(p, '.git/info/exclude')) && /runs\.jsonl|releases|last-run|\.harness\//.test(fs.readFileSync(path.join(p, '.git/info/exclude'), 'utf8')), false, 'the shared exclude file names none of the records');

  assert.equal(install(p, release.dir).activated, true);
  assert.equal(fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8'), RUN_LOG);
  assert.equal(fs.readFileSync(path.join(dir, 'last-run-1.log'), 'utf8'), 'the last run\n');
});

test('--remove-records removes the records, names them and removes the state folder when nothing is left', () => {
  const p = project();
  const dir = statePath(p);
  const res = uninstall(p, { removeRecords: true });
  assert.deepEqual(res.records, { kept: [], removed: RECORDS });
  assert.equal(fs.existsSync(dir), false);
});

test('--remove-records refuses inside a workflow run before it removes anything', () => {
  const p = project();
  const before = everything(p);
  process.env.HB_READONLY = '1';
  try {
    assert.throws(() => uninstall(p, { removeRecords: true }), /HB_READONLY/);
  } finally {
    delete process.env.HB_READONLY;
  }
  assert.deepEqual(everything(p), before);
});

test('an edited owned file under the state folder stays and is not repeated in records, with or without --remove-records', () => {
  for (const removeRecords of [false, true]) {
    const p = project();
    const dir = statePath(p);
    const edited = path.join(dir, 'bin/task.mjs');
    fs.appendFileSync(edited, '\n// mine\n');
    const res = uninstall(p, { removeRecords });
    assert.deepEqual(res.kept, [`${path.basename(dir)}/bin/task.mjs`]);
    assert.ok(fs.existsSync(edited), 'the edit stays');
    assert.deepEqual(res.records, removeRecords ? { kept: [], removed: RECORDS } : { kept: RECORDS, removed: [] });
  }
});

test('the command names the option, keeps the records and refuses --remove-records inside a workflow run', () => {
  const hb = (p, args, env = {}) => spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), ...args, '--project', p], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  const p = project();
  const refused = hb(p, ['uninstall', '--remove-records'], { HB_READONLY: '1' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /HB_READONLY/);
  assert.equal(fs.existsSync(path.join(statePath(p), 'runs.jsonl')), true);

  const kept = hb(p, ['uninstall']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(JSON.parse(kept.stdout).records, { kept: RECORDS, removed: [] });
  assert.match(kept.stderr, /Kept in \.harness: .*runs\.jsonl.*--remove-records/);

  const gone = hb(p, ['uninstall', '--remove-records']);
  assert.equal(gone.status, 0, gone.stderr);
  assert.deepEqual(JSON.parse(gone.stdout).records, { kept: [], removed: RECORDS });
  assert.equal(fs.existsSync(statePath(p)), false);
});

test('uninstall documentation distinguishes kept records, record removal and workspace removal', () => {
  const help = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'uninstall', '--help'], { encoding: 'utf8', windowsHide: true }).stdout;
  const guide = fs.readFileSync(path.join(repoRoot, 'docs/guide.md'), 'utf8');
  const reference = fs.readFileSync(path.join(repoRoot, 'docs/readme-reference.md'), 'utf8');
  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  const removing = guide.slice(guide.indexOf('### Removing it'), guide.indexOf('## Making it yours'));
  const uninstall = reference.slice(reference.indexOf('`hb uninstall` removes'), reference.indexOf('`hb doctor` also reports'));
  assert.ok(removing.length > 100 && uninstall.length > 100);
  for (const [name, text] of [['usage', help], ['guide', removing], ['reference', uninstall]]) {
    for (const part of [/--remove-records/, /\.hornbook\//, /\.harness\//, /runs\.jsonl/, /last-run\*\.log/, /releases\//, /build\//, /replaced\//, /no run\s+used/, /hb apply/, /hb clean/, /workspace outside (?:that|the) state folder/, /artifacts, logs/]) assert.match(text, part, `${name} says ${part}`);
    assert.doesNotMatch(text, /hb itself deletes no run log or Archon artifact/);
  }
  for (const [name, text] of [['guide', removing], ['reference', uninstall]]) {
    assert.match(text, /under (?:its |the )`worktrees\/`/i, `${name} describes the scan boundary`);
    assert.match(text, /(?:sibling |outside `worktrees\/`)[^\n]*artifacts[^\n]*logs[^\n]*(?:do not|does not) (?:keep|protect)/i, `${name} does not count sibling records as worktrees`);
    assert.match(text, /`worktrees\/` scan protects only against the separate workspace-removal step/i, `${name} limits the scan's protection`);
    assert.match(text, /records sweep can still delete a workspace nested inside `\.hornbook\/` or legacy `\.harness\/`[^\n]*kept worktree/i, `${name} warns about nested workspaces`);
  }
  assert.match(help, /records sweep can\s+still delete a workspace nested inside the state folder[^\n]*kept worktree/i);
  assert.match(removing, /shared remote[^\n]*not[^\n]*workspace/i);
  assert.doesNotMatch(removing, /removes only the project's own files and records/);
  for (const part of [/hb clean/, /--remove-records/, /\.hornbook\//, /\.harness\//, /workspace outside (?:that|the) state folder/, /--all --yes/, /project-local run records[^\n]*workspace is kept/, /workspace[^\n]*artifacts and logs/, /records sweep[^\n]*workspace nested inside the state folder[^\n]*kept worktree/i]) assert.match(readme, part);
});
