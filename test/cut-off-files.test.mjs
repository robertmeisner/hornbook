// DH-2995: before hb names or runs `workflow abandon` on a cut-off run it names the run's folder and every file that would
// go with it, for every workflow and with the files Git ignores, and it gives such a run up only when nothing is lost.
// DH-2997: the same for the files in submodules, and in the recovery text of an operator stop. The
// pump's release has its cases in stale-run-release.test.mjs, a spend stop in spend-limits.test.mjs.
import { before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UUID, RUNS_FILE, bin, interruptedLines, p, publish, reset, root, sh, status, subs, taskRun, worktree, write } from './cut-off-project.mjs';
import { abandonAdvice, cancelRun, clearOldPausedRun, retireSettledRun } from '../src/run-cancel.mjs';
import { operatorStopResult } from '../src/run-stops.mjs';
import { validate } from '../src/manifest.mjs';
import { runArtifactsOf } from '../src/run-verify.mjs';
import { engineCommand } from '../src/engine-command.mjs';

const EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const GROOM = { workflow_name: 'hornbook-groom' };
const advise = (wt, extra = GROOM, options = {}) => {
  publish(taskRun(wt, extra));
  const { safe, text } = abandonAdvice(bin, p, UUID, process.env, 30000, options);
  return { safe, text };
};
const settings = (dir, rebuildable) => write(dir, 'hornbook.json', JSON.stringify({ name: 'p', version: '1.0.0', components: {}, run: { rebuildable } }));

beforeEach(() => { reset(); fs.rmSync(path.join(p, 'hornbook.json'), { force: true }); });

describe('what the message names', () => {
  test('a groom: the folder and the uncommitted file; a clean or a missing worktree is safe', () => {
    const { wt } = worktree();
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    assert.deepEqual(advise(path.join(root, 'no-such-folder')), { safe: true, text: EFFECT });
    write(wt, 'notes.txt', 'only here\n');
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes(`Uncommitted in the run's worktree ${wt} (1 file): notes.txt.`), text);
    assert.ok(text.endsWith(EFFECT), text);
  });

  for (const workflow_name of ['hornbook-task', 'hornbook-groom']) {
    test(`${workflow_name}: the files Git ignores, the largest first, with size and count`, () => {
      const { wt } = worktree({ 'small.log': 12, 'renders/a.mp4': 2e6, 'renders/takes/b.mp4': 1e6 });
      const { safe, text } = advise(wt, { workflow_name });
      assert.equal(safe, false);
      assert.ok(text.includes(wt) && text.includes('renders/ (2 files, 3.0 MB), small.log (12 B)'), text);
    });
  }

  test('of 12 ignored files the 10 largest are named and 2 counted', () => {
    const { wt } = worktree(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`n${i}.log`, 100 + i])));
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes('n11.log (111 B), n10.log (110 B)') && text.includes('n2.log (102 B), and 2 more'), text);
    assert.ok(!/\bn[01]\.log/.test(text), text);
  });

  test('very long names keep the message within 4000 characters, with the folder, both kinds and what abandon does', () => {
    const long = (i, end) => `${String(i).padStart(2, '0')}-${'n'.repeat(200)}${end}`;
    const { wt } = worktree(Object.fromEntries(Array.from({ length: 24 }, (_, i) => [long(i, i % 2 ? '.txt' : '.log'), 'x'])));
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.length <= 4000, String(text.length));
    assert.ok(text.includes(wt) && text.includes('.txt') && text.includes('.log') && text.endsWith(EFFECT), text);
  });
});

describe('what can be made again', () => {
  test('packages, a Python environment, hb\'s own folder and declared paths do not hold a run', () => {
    settings(p, ['dist', 'packages/app/coverage']);
    const { wt } = worktree({
      'node_modules/a/index.js': 'x', '.venv/pyvenv.cfg': 'x', '.venv/lib/a.log': 'x', '.hornbook/active.json': '{}',
      'dist/out.js': 'x', 'packages/web/dist/out.js': 'x', 'packages/app/coverage/index.html': 'x',
    });
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    // A path with a slash starts at the top folder, so another coverage folder still counts.
    write(wt, 'other/packages/app/coverage/index.html', 'x');
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes('other/packages/app/coverage/ (1 file, 1 B)') && !text.includes('dist'), text);
  });

  test('inside an ignored folder the same parts are left out of its count', () => {
    settings(p, ['cache']);
    const { wt } = worktree({ 'renders/node_modules/a.js': 'x', 'renders/cache/b.bin': 5000 });
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    write(wt, 'renders/clip.mp4', 'xyz');
    assert.match(advise(wt).text, /renders\/ \(1 file, 3 B\)/);
  });

  test('an uncommitted, not ignored file inside a declared path still holds the run', () => {
    settings(p, ['drafts']);
    const { wt } = worktree({ 'drafts/chapter.md': 'x' });
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes('drafts/chapter.md'), text);
  });

  test('the run\'s own changed hornbook.json declares nothing', () => {
    const { wt } = worktree({ 'dist/out.js': 'x' });
    settings(wt, ['dist']);
    sh(wt, 'add', 'hornbook.json');
    sh(wt, 'commit', '-qm', 'declare dist in the run');
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes('dist/ (1 file, 1 B)'), text);
  });

  test('a groom in the project\'s own folder stays safe, active or paused, whatever that folder holds', () => {
    write(p, 'renders/clip.mp4', 'x');
    write(p, 'notes.txt', 'x');
    assert.deepEqual(advise(p), { safe: true, text: EFFECT });
    assert.deepEqual(advise(p, { ...GROOM, status: 'paused' }), { safe: true, text: EFFECT });
    // A build there keeps its answer: the uncommitted file is named, the ignored one is not.
    const { safe, text } = advise(p, {});
    assert.equal(safe, false);
    assert.ok(text.includes('notes.txt') && !text.includes('renders'), text);
  });

  test('run.rebuildable takes names and paths, and a wrong entry is refused by the setting\'s name', () => {
    const m = (rebuildable) => validate({ name: 'p', version: '1.0.0', components: {}, run: { rebuildable } });
    assert.doesNotThrow(() => m(['dist', 'packages/app/coverage']));
    for (const wrong of ['dist', null, {}, [''], [' '], [3], ['/dist'], ['C:/dist'], ['./dist'], ['a/../b'], ['..'], ['a\\b'], ['*.log'], ['dist/'], ['a//b']]) {
      assert.throws(() => m(wrong), /run\.rebuildable (?!is not a setting)/, JSON.stringify(wrong));
    }
  });

  test('a wrong entry in the project\'s file declares nothing, so the files still hold the run', () => {
    settings(p, ['dist', '*']);
    assert.equal(advise(worktree({ 'dist/out.js': 'x' }).wt).safe, false);
  });
});

describe('many files, links and folders that cannot be read', () => {
  test('a folder above the entry limit is reported with "at least" and holds the run', () => {
    const { wt } = worktree(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`renders/f${i}.bin`, 10])));
    const { safe, text } = advise(wt, GROOM, { entryLimit: 10 });
    assert.equal(safe, false);
    assert.match(text, /renders\/ \(at least 9 files, at least 90 B\)/);
  });

  const many = (folder, n, data = 10) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}f${i}.log`, data]));
  test('a large render behind a folder of very many small files is counted and named first', () => {
    const { wt } = worktree({ ...many('dist/', 60), 'renders/film.mp4': 3e6 });
    const { safe, text } = advise(wt, GROOM, { entryLimit: 40 });
    assert.equal(safe, false);
    assert.match(text, /: renders\/ \(1 file, 3\.0 MB\), dist\/ \(at least 37 files, at least 370 B\)\. /);
  });

  test('entries that fit the limit together are counted in full, however uneven they are', () => {
    const { wt } = worktree({ ...many('renders/', 30), 'z.log': 1 });
    assert.match(advise(wt, GROOM, { entryLimit: 40 }).text, /: renders\/ \(30 files, 300 B\), z\.log \(1 B\)\. /);
  });

  test('folders of links that fit the limit together stay safe, however uneven they are', () => {
    const { wt } = worktree();
    for (const [folder, n] of [['dist', 30], ['renders', 2]]) {
      fs.mkdirSync(path.join(wt, folder));
      for (let i = 0; i < n; i += 1) fs.symlinkSync(root, path.join(wt, folder, `l${i}`), 'junction');
    }
    assert.deepEqual(advise(wt, GROOM, { entryLimit: 40 }), { safe: true, text: EFFECT });
  });

  test('the unnamed rest says how many of its entries were not fully counted', () => {
    const { wt } = worktree(many('', 30));
    assert.match(advise(wt, GROOM, { entryLimit: 20 }).text, /, and 20 more \(10 of them not fully counted\)\. /);
    assert.match(advise(wt).text, /, and 20 more\. /);
  });

  test('a groom whose git status fails holds the run and says so', () => {
    const { wt } = worktree();
    fs.writeFileSync(path.resolve(wt, sh(wt, 'rev-parse', '--git-path', 'index')), 'not an index');
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes(`could not read the git status of the run's worktree ${wt}`), text);
  });

  test('an ignored link out of the folder is neither entered nor counted', () => {
    const outside = path.join(root, 'outside');
    write(outside, 'theirs.mp4', 'x');
    const { wt } = worktree({ 'renders/empty.log': 'x' });
    fs.rmSync(path.join(wt, 'renders/empty.log'));
    fs.symlinkSync(outside, path.join(wt, 'outside-link'), 'junction');
    fs.symlinkSync(outside, path.join(wt, 'renders/link'), 'junction');
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    assert.ok(fs.existsSync(path.join(outside, 'theirs.mp4')));
  });

  test('a folder below an ignored one that cannot be opened holds the run and is named', (t) => {
    const { wt } = worktree({ 'renders/locked/clip.mp4': 'x' });
    const open = fs.opendirSync;
    t.mock.method(fs, 'opendirSync', (dir, ...rest) => {
      if (path.basename(String(dir)) === 'locked') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return open(dir, ...rest);
    });
    const { safe, text } = advise(wt);
    assert.equal(safe, false);
    assert.ok(text.includes('renders/locked (EACCES)') && text.includes(wt), text);
  });

  // Git ends with exit code 0 and only this warning, so the answer itself is injected: permissions do not work everywhere.
  test('a warning of a successful git status counts as something that could not be read', async () => {
    const { statusRows } = await import('../src/unsaved-files.mjs');
    assert.deepEqual(statusRows({ ok: true, stdout: '', stderr: 'warning: could not open directory \'locked/\': Permission denied\n' }),
      { readable: true, files: [], ignored: [], unread: ['could not open directory \'locked/\': Permission denied'] });
  });

  const locks = process.platform !== 'win32' && process.getuid?.() !== 0;
  test('an uncommitted folder that cannot be opened holds the run and is named', { skip: !locks && 'permissions do not hold this user' }, () => {
    const { wt } = worktree({ 'locked/notes.txt': 'x' });
    fs.chmodSync(path.join(wt, 'locked'), 0);
    try {
      const { safe, text } = advise(wt);
      assert.equal(safe, false);
      assert.ok(text.includes('locked/') && text.includes(wt), text);
    } finally { fs.chmodSync(path.join(wt, 'locked'), 0o700); }
  });
});

describe('submodules', () => {
  const local = ['-c', 'protocol.file.allow=always', 'submodule', '--quiet'];
  const addModule = (dir, source) => {
    sh(dir, ...local, 'add', source.replaceAll('\\', '/'), 'module');
    sh(dir, ...local, 'update', '--init', '--recursive');
  };
  const source = (name, inner) => {
    const dir = path.join(root, name);
    sh(root, 'init', '-q', '-b', 'main', dir);
    sh(dir, 'config', 'user.name', 'Test');
    sh(dir, 'config', 'user.email', 'test@example.invalid');
    write(dir, '.gitignore', '*.mp4\nnode_modules/\n');
    sh(dir, 'add', '.gitignore');
    if (inner) addModule(dir, inner);
    sh(dir, 'commit', '-qm', 'init');
    return dir;
  };
  let plain, nested;
  before(() => { plain = source('plain'); nested = source('nested', plain); });
  const withModule = (from, ignore) => {
    const { wt } = worktree();
    addModule(wt, from);
    if (ignore) sh(wt, 'config', '-f', '.gitmodules', 'submodule.module.ignore', ignore);
    sh(wt, 'add', '.gitmodules');
    sh(wt, 'commit', '-qm', 'module');
    return wt;
  };
  const holds = (wt, ...named) => {
    const { safe, text } = advise(wt);
    assert.equal(safe, false, text);
    for (const name of named) assert.ok(text.includes(name), text);
  };

  test('an ignored file is named with its size, also in a submodule of a submodule', () => {
    const wt = withModule(nested);
    write(wt, 'module/node_modules/a.js', 'x');
    write(wt, 'module/module/node_modules/a.js', 'x');
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    write(wt, 'module/module/clip.mp4', 'xyz');
    holds(wt, ': module/module/clip.mp4 (3 B).');
    write(wt, 'module/clip.mp4', 'xyzxyz');
    holds(wt, ': module/clip.mp4 (6 B), module/module/clip.mp4 (3 B).');
  });

  test('one that is not checked out is safe, and a file left in its folder is named', () => {
    const wt = withModule(plain);
    sh(wt, 'submodule', '--quiet', 'deinit', '-f', 'module');
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    write(wt, 'module/notes.txt', 'xyz');
    holds(wt, 'module/ (1 file, 3 B)');
  });

  test('an uncommitted file holds the run although the project hides the submodule\'s changes', () => {
    const wt = withModule(plain, 'all');
    assert.deepEqual(advise(wt), { safe: true, text: EFFECT });
    write(wt, 'module/notes.txt', 'x');
    holds(wt, `Uncommitted in the run's worktree ${wt} (1 file): module/notes.txt.`);
  });

  test('one that cannot be read holds the run although the project hides its changes', () => {
    const wt = withModule(plain, 'all');
    const module = path.join(wt, 'module');
    fs.writeFileSync(path.resolve(module, sh(module, 'rev-parse', '--git-path', 'index')), 'not an index');
    holds(wt, 'module/ (its git status cannot be read)');
  });
});

describe('the recovery text of an operator stop', () => {
  const next = (workingPath, extra = {}) => operatorStopResult(p, { run: UUID, workflow: 'hornbook-groom', release: 'test', status: 'failed', artifacts: root, workingPath,
    operatorStop: { reason: 'outcome_unknown', steps: ['draft'], cause: null }, ...extra }, 'claude:me').nextAction;

  test('names the uncommitted and the ignored files of the checkout, in one line', () => {
    const { wt } = worktree({ 'notes.txt': 'only here\n', 'renders/film.mp4': 3e6 });
    const text = next(wt);
    assert.ok(text.includes('1 uncommitted file (notes.txt)') && text.includes('renders/ (1 file, 3.0 MB)'), text);
    assert.ok(!text.includes('\n') && text.includes(`hb run --check ${UUID}`), text);
  });

  test('says so when the checkout cannot be read, and never throws', (t) => {
    const { wt } = worktree();
    fs.writeFileSync(path.resolve(wt, sh(wt, 'rev-parse', '--git-path', 'index')), 'not an index');
    assert.match(next(wt), /git status that cannot be read/);
    t.mock.method(fs, 'realpathSync', () => { throw new Error('gone\nmeanwhile'); });
    assert.match(next(wt), /could not read what the checkout holds \(gone meanwhile\)/);
  });

  test('names no files for a clean, a missing, the caller\'s own and an adopted checkout', () => {
    const plain = (text, where) => assert.ok(text.startsWith(`Inspect the step's effects for run ${UUID} in ${where}. Confirm the run's status`), text);
    const { wt } = worktree();
    plain(next(wt), wt);
    const gone = path.join(root, 'no-such-folder');
    plain(next(gone), gone);
    write(p, 'loose.txt', 'x');
    plain(next(p, { noWorktree: true }), 'the caller checkout');
    write(wt, 'notes.txt', 'x');
    const adopter = UUID.replace('fedcba01', 'fedcba02');
    fs.writeFileSync(RUNS_FILE, `${JSON.stringify({ run: UUID, recovery: 'adopt', state: 'started', continuedBy: adopter })}\n`);
    assert.ok(next(wt).startsWith(`Inspect the step's effects for run ${UUID} in ${wt}. Run ${adopter} adopted the checkout.`), next(wt));
  });
});

// DH-3159: a copied command must reach the engine home that holds the run.
test('the engine commands of an operator stop name the run\'s home, unless it is the usual one', () => {
  const baseline = 'b'.repeat(40), other = path.join(root, 'other-home');
  const detail = { id: UUID, workflow_name: 'hornbook-groom', status: 'failed', checkout_baseline: { commit: baseline }, working_path: p, transcript_path: path.join(root, 'logs', `${UUID}.jsonl`) };
  const hold = { run: UUID, workflow: 'hornbook-groom', release: 'test', status: 'failed', codebase: null, baseline, artifacts: runArtifactsOf(detail, UUID), workingPath: p, noWorktree: true, operatorStop: { reason: 'outcome_unknown', steps: ['draft'], cause: null } };
  for (const home of [undefined, other]) {
    if (home) write(p, '.harness/runs.jsonl', `${JSON.stringify({ launch: 'l1', run: UUID, archonHome: home })}\n`);
    for (const platform of ['linux', 'win32']) {
      const text = operatorStopResult(p, hold, 'claude:me', detail, platform).nextAction;
      for (const sub of ['resume', 'abandon']) assert.ok(text.includes(` ${engineCommand(bin, home, platform)} workflow ${sub} ${UUID}`), text);
      assert.equal(text.includes('ARCHON_HOME'), !!home, text);
    }
  }
});

describe('every place where hb gives a run up by itself', () => {
  const kept = (text, wt, file) => {
    assert.ok(!subs().includes('abandon'), subs().join(', '));
    assert.ok(text.includes(wt) && text.includes(file), text);
    assert.ok(fs.existsSync(path.join(wt, file)));
    assert.deepEqual(interruptedLines(), []);
  };

  test('a cancel of a still active groom with an uncommitted file; a clean one is given up', () => {
    const { wt } = worktree({ 'notes.txt': 'only here\n' });
    publish(taskRun(wt, GROOM));
    fs.writeFileSync(path.join(root, 'state/cancel.keep'), '');
    const answer = cancelRun(bin, p, UUID, process.env, 30000);
    kept(answer.text, wt, 'notes.txt');
    assert.equal(answer.status, 'running');
    fs.rmSync(path.join(wt, 'notes.txt'));
    assert.equal(cancelRun(bin, p, UUID, process.env, 30000).status, 'cancelled');
  });

  test('the retirement of a run that never started', () => {
    const { wt } = worktree({ 'clip.log': 'x' });
    const run = taskRun(wt, { ...GROOM, status: 'pending', started_at: '2000-01-01T00:00:00.000Z', metadata: {} });
    publish(run);
    let refused = '';
    try { retireSettledRun(p, { runId: UUID, actor: 'claude:me', reason: 'it never started', runs: [run] }); } catch (e) { refused = e.message; }
    kept(refused, wt, 'clip.log');
    assert.match(refused, /nothing abandoned, nothing recorded$/);
    assert.equal(status(), 'pending');
  });

  test('the clearing of a paused build of an older task version', () => {
    const { wt, branch } = worktree({ 'clip.log': 'x' });
    publish(taskRun(wt, { status: 'paused' }));
    fs.writeFileSync(RUNS_FILE, `${JSON.stringify({ run: UUID, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-7', branch, version: 'v-old' } })}\n`);
    kept(clearOldPausedRun(p, UUID, { task: 'DH-7', actor: 'claude:me' }).refused ?? '', wt, 'clip.log');
    assert.equal(status(), 'paused');
  });
});
