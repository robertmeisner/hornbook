// The build and review flow of hornbook-task: the stop check keeps the last implement report for the next try (DH-279),
// a result of a check given as an argument array is reused (DH-357), the findings ledger follows findings across review
// rounds (DH-298), the task's notes are read again from the ledger while the run goes (DH-125), a classified failure
// says whose it is (DH-148), the uncommitted work of a stopped run becomes a marked checkpoint (DH-656), and a run
// resumed after a coordinator stop judges the stop again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { CHECKPOINT, checkpointWork, declares } from '../src/verdict-recording.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

// A git repository with the gate's shared files, and a run artifacts folder outside it.
function mkRepo(name, runGate = (exe, args, options) => spawnSync(exe, args, { ...options, windowsHide: true })) {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, `${name}-repo-`));
  const out = fs.mkdtempSync(path.join(TEST_TMP, `${name}-out-`));
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (rel, data) => {
    const f = path.join(repo, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data));
  };
  // These checks are tiny stand-ins. Killing a gate can strand a slot on hosts without /proc.
  const gateEnv = (env) => ({ ...process.env, HB_HEAVY_CHECKS: '0', ...env });
  const gate = (args, { env = {}, input } = {}) => {
    const timeout = 60000;
    const result = runGate(process.execPath, [GATE, ...args], {
      cwd: repo, encoding: 'utf8', input, env: gateEnv(env), timeout, killSignal: 'SIGKILL',
    });
    if (result.error?.code === 'ETIMEDOUT') assert.fail(`${name}: gate ${args[0]} timed out after ${timeout} ms: ${result.stderr ?? ''}`);
    if (result.error) throw result.error;
    return result;
  };
  git('init', '-q', '-b', 'main');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git(...ID, 'commit', '-q', '--allow-empty', '-m', 'init');
  write(`${SHARED}/identity.json`, { release: 'r1' });
  return { repo, out, git, write, gate, gateEnv, json: (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')) };
}

test('a silent gate stops at its deadline and names the operation', () => {
  let now = 0;
  const r = mkRepo('silent', (exe, args, options) => {
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, [GATE, 'implement-complete', r.out]);
    // Advance to the native spawn deadline, or the outer runner limit if unbounded.
    now += options.timeout ?? 1800000;
    return { status: null, error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  });
  assert.throws(() => r.gate(['implement-complete', r.out]), /gate implement-complete.*60000 ms/);
  assert.equal(now, 60000);
});

// Gives the repository an origin with a ledger branch and a stand-in for the task script's
// `show DH-1 --ref origin/hb/backlog --json`. Returns a function that sets what the ledger holds for DH-1.
function withLedger(r) {
  const origin = fs.mkdtempSync(path.join(TEST_TMP, 'origin-'));
  assert.equal(spawnSync('git', ['init', '-q', '--bare', origin], { windowsHide: true }).status, 0);
  r.git('remote', 'add', 'origin', origin);
  r.git('push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  fs.mkdirSync(path.join(r.repo, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(root, 'components/backlog/lib/ref-lock.mjs'), path.join(r.repo, '.harness/bin/lib/ref-lock.mjs'));
  const answer = path.join(r.out, 'ledger-task.json');
  r.write('.harness/bin/task.mjs', `import fs from 'node:fs';\nif (process.argv.slice(2).join(' ') !== 'show DH-1 --ref origin/hb/backlog --json') process.exit(2);\nprocess.stdout.write(fs.readFileSync(${JSON.stringify(answer)}, 'utf8'));\n`);
  return (notes, { version = 'abcdef012345ffff', interpretations = [] } = {}) => fs.writeFileSync(answer, JSON.stringify({ ledger: 'c0ffee', version, interpretations, sections: { notes, questions: '- [x] Which store? Answer: the file store.' } }));
}
const PINNED = { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] };

test('the stop check keeps the consumed implement report as the previous one, for the next try only', () => {
  const r = mkRepo('status');
  const status = path.join(r.out, 'implement-status.json');
  const previous = path.join(r.out, 'implement-status.previous.json');
  const report = { complete: false, remaining: ['run: finish the parser'] };
  fs.writeFileSync(status, JSON.stringify(report));
  assert.equal(r.gate(['implement-complete', r.out]).status, 1);
  assert.equal(fs.existsSync(status), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(previous, 'utf8')), report);
  // A try that writes no report fails as missing, and no older report is left to read as its own.
  const next = r.gate(['implement-complete', r.out]);
  assert.equal(next.status, 1);
  assert.match(next.stderr, /missing or invalid implement-status\.json/);
  assert.equal(fs.existsSync(previous), false);
});

test('a passing result of a check given as an argument array is reused', () => {
  const r = mkRepo('argv');
  const marker = path.join(r.out, 'marker');
  r.write(`${SHARED}/checks.json`, { test: [process.execPath, '-e', "require('fs').appendFileSync(process.argv[1],'x')", marker] });
  const first = r.gate(['checks', r.out, 'verify']);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const again = r.gate(['checks', r.out, 'final-gate', '--reuse']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /reused from verify/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
});

test('the findings ledger follows each finding across rounds and names one that comes back', () => {
  const r = mkRepo('ledger');
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  fs.mkdirSync(path.join(r.out, 'review-heads'));
  const save = (n, blockers) => {
    fs.writeFileSync(path.join(r.out, 'review-heads', `0${n}.json`), JSON.stringify({ n, head, tree }));
    const res = r.gate(['save-review', r.out, String(n), 'defects-only-v1'], {
      env: { WORKFLOW_ID: 'run-1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run-1', path: `save-review-r${n}` }) },
      input: JSON.stringify({ policy: 'defects-only-v1', blockers: blockers.map((id) => ({ id, text: `${id} is wrong` })), advice: [], coverage: [] }),
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  const ledger = () => Object.fromEntries(r.json('findings-ledger.json').findings.map((f) => [f.id, f]));
  save(1, ['A', 'B']);
  assert.deepEqual(Object.values(ledger()).map((f) => [f.id, f.status, f.rounds]), [['A', 'open', [1]], ['B', 'open', [1]]]);
  // The fix of round 1 declined B with a reason; round 2 raises neither A nor B, and a new C.
  fs.mkdirSync(path.join(r.out, 'declined'));
  fs.writeFileSync(path.join(r.out, 'declined/01.json'), JSON.stringify([{ id: 'B', reason: 'outside the task' }]));
  assert.doesNotMatch(save(2, ['C']), /open again/);
  let now = ledger();
  assert.deepEqual([now.A.status, now.A.closed, now.B.status, now.B.reason, now.C.status], ['resolved', 2, 'declined', 'outside the task', 'open']);
  assert.match(save(3, ['A']), /finding A is open again in round 3: round 2 closed it as resolved/);
  now = ledger();
  assert.deepEqual([now.A.status, now.A.reopened, now.A.rounds, now.C.status, now.C.closed], ['open', 3, [1, 3], 'resolved', 3]);
});

test('a refused implement try and a fix get the notes the ledger holds now', () => {
  const r = mkRepo('notes');
  const onLedger = withLedger(r);
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ criteriaSnapshot: PINNED }));
  const notes = () => fs.readFileSync(path.join(r.out, 'task-notes.md'), 'utf8');

  onLedger('Decision: keep the old parser.');
  fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify({ complete: false, remaining: ['run: finish'] }));
  assert.equal(r.gate(['implement-complete', r.out]).status, 1);
  assert.match(notes(), /Decision: keep the old parser\./);
  assert.match(notes(), /Answer: the file store\./);
  assert.doesNotMatch(notes(), /changed on the ledger/);

  // A note added while the run goes reaches the fix; a changed task text is named, and the pinned task stays binding.
  onLedger('Decision: keep the old parser.\nDiagnosis: the fixture needs a clean cache.', { version: '999999999999aaaa' });
  fs.mkdirSync(path.join(r.out, 'reviews'));
  fs.writeFileSync(path.join(r.out, 'reviews/01.json'), JSON.stringify({ n: 1, head: r.git('rev-parse', 'HEAD'), verdict: 'changes', findings: [] }));
  const route = r.gate(['fix-route', r.out, '1']);
  assert.equal(route.stdout.trim(), 'fix', route.stderr);
  assert.match(notes(), /the fixture needs a clean cache/);
  assert.match(notes(), /version 999999999999 now; this run is pinned to abcdef012345/);

  // A ledger that cannot be read never fails the step, and the older notes do not stay as if they were current.
  r.git('remote', 'remove', 'origin');
  assert.equal(r.gate(['fix-route', r.out, '1']).stdout.trim(), 'fix');
  assert.match(notes(), /could not be read/);
  assert.doesNotMatch(notes(), /clean cache/);
});

test('a classified failure is printed with whose it is', () => {
  const r = mkRepo('labels');
  r.write('state', 'baseline');
  r.write('suite.cjs', "const fs=require('fs'); const ok=fs.readFileSync('state','utf8')==='baseline'; fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:'parses input',status:ok?'passed':'failed'}])); process.exit(ok?0:1);");
  // A single run passes and writes its entry at the claim baseline and fails on the change, whose rerun writes nothing.
  r.write('one.cjs', "const fs=require('fs'); const ok=fs.readFileSync('state','utf8')==='baseline'; if(ok)fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:process.argv[2],status:'passed'}])); process.exit(ok?0:1);");
  r.git('add', 'state', 'suite.cjs', 'one.cjs');
  r.git(...ID, 'commit', '-qm', 'claim baseline');
  const claim = r.git('rev-parse', 'HEAD');
  r.write('state', 'changed');
  r.git('add', 'state');
  r.git(...ID, 'commit', '-qm', 'work');
  r.write(`${SHARED}/checks.json`, {});
  r.write(`${SHARED}/check-tiers.json`, { quick: { quick: [process.execPath, '-e', ''] }, full: { full: [process.execPath, 'suite.cjs'] }, singleTest: [process.execPath, 'one.cjs', '{test}'] });
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ claimBaseline: claim }));
  const res = r.gate(['checks', r.out, 'verify']);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  // The test passed at the claim baseline and fails alone on the change: the change caused it.
  assert.match(res.stdout, /^1 regression \(caused by this change\): parses input$/m);
  assert.match(r.json('classification/results.json').evidence[0].guidance, /caused by this change/);
});

test('a checkpoint holds the changes inside the task\'s paths, on the run branch only', () => {
  const r = mkRepo('checkpoint');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.write('src.txt', 'one');
  r.write('backlog/tasks/x.md', 'task');
  r.git('add', '.');
  r.git('commit', '-qm', 'work');
  r.write('src.txt', 'two');
  const paths = ['lib/', 'src.txt'];
  // Not a managed run branch: nothing is touched.
  assert.equal(checkpointWork(r.repo, 'run-1', 'main', { paths }), null);
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-7');
  r.write('lib/new.txt', 'added');
  r.write('scratch/secret.txt', 'nobody chose to publish this');
  r.write('backlog/tasks/x.md', 'edited by the run');
  // A run that changed a harness surface is not committed; the summary names the folder that still holds the work.
  const left = checkpointWork(r.repo, 'run-1', 'hb/hornbook-task-7', { paths, problems: ['surface changed in run: AGENTS.md'] });
  assert.equal(left.path, r.repo);
  assert.match(left.reason, /harness surface/);
  assert.equal(r.git('log', '-1', '--format=%s'), 'work');
  const made = checkpointWork(r.repo, 'run-1', 'hb/hornbook-task-7', { paths });
  assert.equal(made.commit, r.git('rev-parse', 'HEAD'));
  assert.equal(r.git('log', '-1', '--format=%s'), `${CHECKPOINT} uncommitted work of run run-1`);
  assert.deepEqual(r.git('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['lib/new.txt', 'src.txt']);
  // A change outside the task's paths is not published: it stays, and the commit message and summary name it. The
  // backlog is never the run's to change, so it stays out of the checkpoint too.
  assert.deepEqual([made.left, made.path], [['backlog/tasks/x.md', 'scratch/secret.txt'], r.repo]);
  assert.match(r.git('log', '-1', '--format=%b'), /Left out of this commit[^\n]*\n- backlog\/tasks\/x\.md\n- scratch\/secret\.txt/);
  assert.equal(r.git('status', '--porcelain'), 'M backlog/tasks/x.md\n?? scratch/');
  const again = checkpointWork(r.repo, 'run-1', 'hb/hornbook-task-7', { paths });
  assert.match(again.reason, /only changes outside the task's paths/);
  assert.equal(r.git('rev-parse', 'HEAD'), made.commit);
});

test('a checkpoint takes a paths entry exactly as written: a pattern never widens to its folder', () => {
  const cases = [['*.md', 'README.md', true], ['*.md', 'scratch/secret.txt', false], ['*.md', 'docs/a.md', false],
    ['test/*.test.mjs', 'test/a.test.mjs', true], ['test/*.test.mjs', 'test/helper.mjs', false], ['test/*.test.mjs', 'test/sub/a.test.mjs', false],
    ['docs/', 'docs/user guide.md', true], ['docs/', 'docs-private/notes.md', false], ['src', 'src/a.js', true], ['README.md', 'README.md', true],
    ['README.md', 'README.md.bak', false], ['.', 'any/file.txt', true], ['./lib/', 'lib/x.js', true]];
  for (const [entry, file, want] of cases) assert.equal(declares(entry, file), want, `${entry} against ${file}`);
  // Through the checkpoint: an untracked file outside a root pattern stays out of the commit.
  const r = mkRepo('checkpoint-pattern');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-11');
  r.write('README.md', 'mine');
  r.write('scratch/secret.txt', 'not mine');
  const made = checkpointWork(r.repo, 'run-5', 'hb/hornbook-task-11', { paths: ['*.md'] });
  assert.deepEqual([r.git('show', '--name-only', '--format=', 'HEAD'), made.left], ['README.md', ['scratch/secret.txt']]);
});

// A stopped run in its own linked worktree, with one edit inside the task's paths and one outside, after its checkpoint.
function checkpointedWorktree(name, branch) {
  const r = mkRepo(name);
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  const wt = fs.mkdtempSync(path.join(TEST_TMP, `${name}-wt-`));
  r.git('worktree', 'add', '-q', '-b', branch, wt);
  fs.writeFileSync(path.join(wt, 'README.md'), 'mine');
  fs.writeFileSync(path.join(wt, 'left-out.txt'), 'not mine');
  const made = checkpointWork(wt, 'run-6', branch, { paths: ['README.md'] });
  assert.deepEqual([made?.path, made?.left], [wt, ['left-out.txt']], JSON.stringify(made));
  return { ...r, wt, message: r.git('log', '-1', '--format=%B', branch) };
}

test('a checkpoint message names the run and the files it left out, and no folder of this computer', () => {
  const { wt, message } = checkpointedWorktree('checkpoint-message', 'hb/hornbook-task-12');
  assert.ok(!message.includes(path.basename(wt)), `the worktree's folder is in: ${message}`);
  assert.doesNotMatch(message, /(^|[\s`'"(])(\/|~|[A-Za-z]:[\\/])/, 'an absolute path');
  assert.match(message, /^hb checkpoint: uncommitted work of run run-6$/m);
  assert.match(message, /^- left-out\.txt$/m);
});

test('the branch a checkpoint message names leads to the files it left out', () => {
  const { git, message } = checkpointedWorktree('checkpoint-branch', 'hb/hornbook-task-13');
  const branch = message.match(/on branch (\S+)/)?.[1];
  assert.ok(branch, `no branch in: ${message}`);
  assert.match(message, /`git worktree list`/);
  const row = git('worktree', 'list').split('\n').find((l) => l.endsWith(` [${branch}]`));
  assert.ok(row, `no worktree on ${branch}`);
  const folder = row.replace(/\s+[0-9a-f]+ \[[^\]]+\]$/, '');
  assert.equal(fs.readFileSync(path.join(folder, 'left-out.txt'), 'utf8'), 'not mine');
});

test('a checkpoint reads names with spaces whole, and a folder named like a declared one is not inside it', () => {
  const r = mkRepo('checkpoint-names');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.write('old name.txt', 'one');
  r.git('add', '.');
  r.git('commit', '-qm', 'work');
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-8');
  r.git('mv', 'old name.txt', 'new name.txt');
  r.write('docs/user guide.md', 'mine');
  r.write('docs-private/notes.md', 'not mine');
  const made = checkpointWork(r.repo, 'run-2', 'hb/hornbook-task-8', { paths: ['docs/', 'new name.txt', 'old name.txt'] });
  assert.ok(made?.commit, JSON.stringify(made));
  assert.deepEqual(r.git('show', '--no-renames', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['docs/user guide.md', 'new name.txt', 'old name.txt']);
  assert.deepEqual(made.left, ['docs-private/notes.md']);
  assert.equal(r.git('status', '--porcelain'), '?? docs-private/');
});

test('a checkpoint never commits the far side of a move: a deletion outside the task\'s paths stays uncommitted', () => {
  const r = mkRepo('checkpoint-moves');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.write('backlog/tasks/x.md', 'task');
  r.write('outside.txt', 'not the task\'s');
  r.git('add', '.');
  r.git('commit', '-qm', 'work');
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-10');
  // Both moves are staged by git mv, and each lands inside the task's paths.
  r.git('mv', 'backlog/tasks/x.md', 'notes.md');
  fs.mkdirSync(path.join(r.repo, 'lib'));
  r.git('mv', 'outside.txt', 'lib/moved.txt');
  const made = checkpointWork(r.repo, 'run-4', 'hb/hornbook-task-10', { paths: ['notes.md', 'lib/'] });
  assert.ok(made?.commit, JSON.stringify(made));
  assert.deepEqual(r.git('show', '--no-renames', '--name-status', '--format=', 'HEAD').split('\n').sort(), ['A\tlib/moved.txt', 'A\tnotes.md']);
  assert.deepEqual(made.left, ['backlog/tasks/x.md', 'outside.txt']);
  assert.match(r.git('log', '-1', '--format=%b'), /Left out of this commit[^\n]*\n- backlog\/tasks\/x\.md\n- outside\.txt/);
  assert.equal(r.git('status', '--porcelain'), 'D backlog/tasks/x.md\n D outside.txt');
});

test('a checkpoint is made although the run left thousands of other files, and names twenty of them', () => {
  const r = mkRepo('checkpoint-many');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.write('src.txt', 'one');
  r.git('add', '.');
  r.git('commit', '-qm', 'work');
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-11');
  r.write('src.txt', 'two');
  // Packages a project does not ignore: their names alone pass the 131,072 bytes Linux takes in one argument.
  const other = Array.from({ length: 2500 }, (_, i) => `node_modules/an-installed-package-with-a-long-name/file-${String(i).padStart(4, '0')}.js`);
  assert.ok(other.join('\n').length > 131072);
  r.write(other[0], '');
  for (const file of other.slice(1)) fs.writeFileSync(path.join(r.repo, file), '');
  const made = checkpointWork(r.repo, 'run-5', 'hb/hornbook-task-11', { paths: ['src.txt'] });
  assert.ok(made?.commit, made?.reason);
  assert.equal(r.git('show', '--name-only', '--format=', 'HEAD'), 'src.txt');
  const body = r.git('log', '-1', '--format=%b');
  assert.deepEqual(body.split('\n').filter((l) => l.startsWith('- ')), other.slice(0, 20).map((f) => `- ${f}`));
  assert.match(body, /2480 more/);
});

// A git that fails `git reset -q -- <paths>` and passes everything else to the real one (a POSIX shell script).
test('a checkpoint whose staged harness files cannot be unstaged commits nothing and keeps every file', { skip: process.platform === 'win32' }, () => {
  const r = mkRepo('checkpoint-unstage');
  r.git('config', 'user.name', 't');
  r.git('config', 'user.email', 't@t');
  r.write('src.txt', 'one');
  r.write('backlog/tasks/x.md', 'task');
  r.git('add', '.');
  r.git('commit', '-qm', 'work');
  r.git('checkout', '-q', '-b', 'hb/hornbook-task-9');
  r.write('src.txt', 'two');
  r.write('backlog/tasks/x.md', 'edited by the run');
  // The run staged its backlog edit itself.
  r.git('add', 'backlog/tasks/x.md');
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  const bin = fs.mkdtempSync(path.join(TEST_TMP, 'fake-git-'));
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = reset ] && [ "$3" = "--" ]; then echo "index.lock exists" >&2; exit 128; fi\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  let left;
  try { left = checkpointWork(r.repo, 'run-3', 'hb/hornbook-task-9', { paths: ['src.txt'] }); } finally { process.env.PATH = saved; }
  assert.match(left.reason, /uncommitted work was not committed: index\.lock exists/);
  assert.equal(r.git('log', '-1', '--format=%s'), 'work');
  assert.equal(r.git('diff', '--cached', '--name-only'), '');
  assert.equal(r.git('status', '--porcelain'), 'M backlog/tasks/x.md\n M src.txt');
});

test('the commits gate does not count a checkpoint as a commit of the run', () => {
  const r = mkRepo('commits-run');
  const base = r.git('rev-parse', 'HEAD');
  r.git('update-ref', 'refs/remotes/origin/main', base);
  // A resumed run: it started at base, and the only commit since is the host's checkpoint.
  r.write('a.txt', 'a');
  r.git('add', 'a.txt');
  r.git(...ID, 'commit', '-qm', `${CHECKPOINT} uncommitted work of run run-1`);
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ baseline: base }));
  const env = { HB_INTEGRATION_BRANCH: 'main' };
  const refused = r.gate(['commits', r.out], { env });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no commits on this branch since the run started/);
  r.write('b.txt', 'b');
  r.git('add', 'b.txt');
  r.git(...ID, 'commit', '-qm', 'finish the work');
  const passed = r.gate(['commits', r.out], { env });
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^1 commit\(s\) since the run started/);
});

test('the commits gate does not count a checkpoint as the finished work of a branch', () => {
  const r = mkRepo('commits');
  const base = r.git('rev-parse', 'HEAD');
  r.git('update-ref', 'refs/remotes/origin/main', base);
  r.write('a.txt', 'a');
  r.git('add', 'a.txt');
  r.git(...ID, 'commit', '-qm', `${CHECKPOINT} uncommitted work of run run-1`);
  // A rerun that adds no commit and reports the work complete: provenance starts at HEAD and names the batch baseline.
  const start = () => fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ baseline: r.git('rev-parse', 'HEAD'), task: `Batch baseline: ${base}` }));
  fs.writeFileSync(path.join(r.out, 'implement-diagnostic.json'), JSON.stringify({ ok: true }));
  start();
  const env = { HB_INTEGRATION_BRANCH: 'main' };
  const refused = r.gate(['commits', r.out], { env });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /none of its own since the batch baseline/);
  r.write('b.txt', 'b');
  r.git('add', 'b.txt');
  r.git(...ID, 'commit', '-qm', 'finish the work');
  start();
  const passed = r.gate(['commits', r.out], { env });
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /holds 1 commit\(s\) of its own/);
});

// A run of DH-1 with one commit of work (none with `work: false`), stopped by its implement step on the given
// coordinator items. The check records each run in `ran` and passes only while the file `needed` exists; while `hang`
// exists it says so in `hang.started` and does not end for a minute.
function stoppedRun(name, items, { work = true } = {}) {
  const r = mkRepo(name);
  const onLedger = withLedger(r);
  const base = r.git('rev-parse', 'HEAD');
  r.git('update-ref', 'refs/remotes/origin/main', base);
  if (work) {
    r.write('src.txt', 'work');
    r.git('add', 'src.txt');
    r.git(...ID, 'commit', '-qm', 'work');
  }
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ run: 'run-1', baseline: base, criteriaSnapshot: PINNED }));
  const ran = path.join(r.out, 'checks-ran');
  const needed = path.join(r.out, 'needed');
  const hang = path.join(r.out, 'hang');
  r.write(`${SHARED}/checks.json`, { test: [process.execPath, '-e', "const fs=require('fs'); const [ran,needed,hang]=process.argv.slice(1); if (fs.existsSync(hang)) { fs.writeFileSync(hang+'.started',''); setTimeout(()=>process.exit(1),60000); } else { fs.appendFileSync(ran,'x'); process.exit(fs.existsSync(needed)?0:1); }", ran, needed, hang] });
  // A result node's environment and call; `attempt` is the attempt number hb run --resume hands a resumed run, none in
  // the first run.
  const env = (attempt) => ({ HB_INTEGRATION_BRANCH: 'main', WORKFLOW_ID: 'run-1', HB_RESUME_ATTEMPT: attempt ? String(attempt) : '' });
  const result = (attempt) => r.gate(['implement-complete', r.out, 'final', '5'], { env: env(attempt) });
  // The stopped attempt: the report ends the loop, both result nodes report the stop, and no check runs.
  onLedger('Split decision: one task.');
  fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify({ complete: false, remaining: [...items, 'verify: the Windows suite'] }));
  assert.equal(r.gate(['implement-complete', r.out], { env: { HB_INTEGRATION_BRANCH: 'main', HB_RESUME_ATTEMPT: '' } }).status, 0);
  for (let call = 0; call < 2; call += 1) {
    const stopped = result();
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /GATE FAILED: coordinator-owned work stops retries;.*coordinator: /);
  }
  assert.equal(fs.existsSync(ran), false);
  const runs = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').length : 0);
  const answer = (question, run = 'run-1') => ({ run, question, criterion: 1, answer: 'yes, as recommended' });
  return { r, onLedger, env, result, answer, runs, needed, hang, verdict: () => r.json('implement-diagnostic.json') };
}

test('a node retried inside the stopped run reads the stop as it is and never judges it again', () => {
  const item = 'coordinator: install pgTAP in the container';
  const { r, onLedger, result, answer, runs, needed, verdict } = stoppedRun('retried', [item]);
  // Everything a resume would need is there, but no resume happened: Archon only runs the node again.
  fs.writeFileSync(needed, '');
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const retried = result();
  assert.equal(retried.status, 1);
  assert.match(retried.stderr, /coordinator-owned work stops retries;.*coordinator: install pgTAP/);
  assert.deepEqual([verdict().blocked, runs(), fs.existsSync(path.join(r.out, 'implement-resume-judged.json'))], [true, 0, false]);
});

test('resume after a coordinator stop: a new line in the notes does not answer; the PO\'s answer and a resolved block let the checks run', () => {
  const item = 'coordinator: install pgTAP in the container';
  const { onLedger, result, answer, runs, needed, verdict } = stoppedRun('resume', [item]);

  // Resumed after an unrelated note reached the ledger (a lesson, another agent's note): the item is still open, the
  // run stops again and no check runs. A later node of the same attempt reads that verdict without judging again.
  onLedger('Split decision: one task.\n- Lesson: unrelated to this stop.\n- coordinator: pgTAP is installed.');
  const unanswered = result(1);
  assert.equal(unanswered.status, 1);
  assert.match(unanswered.stderr, /no answer to this item of run run-1 is recorded/);
  assert.deepEqual([verdict().blocked, verdict().coordinatorItems, runs()], [true, [item], 0]);
  assert.equal(result(1).status, 1);

  // The PO answers the item for this run, but the cause is not resolved yet: the checks run once and fail, and the run
  // stops again and names the open item; the same attempt's next node does not run them again.
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const open = result(2);
  assert.equal(open.status, 1);
  assert.match(open.stderr, /the resumed run did not pass, so the stop is still open: run: checks gate/);
  assert.doesNotMatch(open.stderr, /hb run --adopt/);
  assert.deepEqual([verdict().blocked, verdict().coordinatorItems, runs()], [true, [item], 1]);
  assert.equal(result(2).status, 1);
  assert.equal(runs(), 1);

  // Resumed after the block was resolved: the checks run again and pass, and the run goes on.
  fs.writeFileSync(needed, '');
  const resumed = result(3);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual([verdict().ok, verdict().blocked, verdict().checks, runs()], [true, false, 'passed', 2]);
  assert.equal(result(3).status, 0);
});

test('resume after a coordinator stop: a stop with no commits whose items are all answered names a fresh run, never --resume or --adopt', () => {
  const item = 'coordinator: wait for a quiet queue';
  const { onLedger, result, answer, runs, verdict } = stoppedRun('no-commits', [item], { work: false });
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const left = result(1);
  assert.equal(left.status, 1);
  assert.match(left.stderr, /the resumed run did not pass, so the stop is still open: run: commits gate/);
  assert.match(left.stderr, /hb run hornbook-task --task DH-1 --as <claimant>/);
  assert.doesNotMatch(left.stderr, /hb run --adopt/);
  assert.deepEqual([verdict().implementLeft, verdict().blocked, runs()], [true, true, 0]);
});

test('resume after a coordinator stop: the PO\'s recorded answer counts for its own item of this run only', () => {
  const [first, second] = ['coordinator: keep the old route table', 'coordinator: approve the new locale file'];
  const { r, onLedger, result, answer, runs, needed, verdict } = stoppedRun('answers', [first, second]);
  fs.writeFileSync(needed, '');
  // One item is answered for this run; the other only for another run, which a step wrote into provenance.json: the
  // run id is Archon's own.
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ ...r.json('provenance.json'), run: 'run-0' }));
  onLedger('Split decision: one task.', { interpretations: [answer(first), answer(second, 'run-0')] });
  const open = result(1);
  assert.equal(open.status, 1);
  assert.deepEqual([verdict().coordinatorItems, runs()], [[second], 0]);
  onLedger('Split decision: one task.', { interpretations: [answer(first), answer(second)] });
  const resumed = result(2);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual([verdict().ok, runs()], [true, 1]);
});

test('done answers apply only to the exact item and run', () => {
  const item = 'coordinator: install in the main checkout';
  const { onLedger, result, runs, needed, verdict } = stoppedRun('done-answer', [item]);
  fs.writeFileSync(needed, '');
  const missing = result(1);
  assert.match(missing.stderr, /--done/);
  for (const [attempt, question, run] of [[2, item, 'run-2'], [3, 'coordinator: other', 'run-1']]) {
    onLedger('Split decision: one task.', { interpretations: [{ question, run, done: 'installed' }] });
    assert.equal(result(attempt).status, 1);
    assert.equal(runs(), 0);
  }
  onLedger('Split decision: one task.', { interpretations: [{ question: item, run: 'run-1', done: 'installed' }] });
  assert.equal(result(4).status, 0);
  assert.equal(verdict().checks, 'passed');
  assert.equal(runs(), 1);
});

test('resume after a coordinator stop: a status file written since never answers the stop or clears it', () => {
  const item = 'coordinator: approve the new locale file';
  const { r, onLedger, result, answer, runs, needed, verdict } = stoppedRun('status-file', [item]);
  fs.writeFileSync(needed, '');
  const status = path.join(r.out, 'implement-status.json');
  const stopFile = path.join(r.out, 'implement-stop.json');
  // A complete report without the item, an empty file and `{}`: none answers, and the stop stays pending.
  for (const [attempt, text] of [[1, JSON.stringify({ complete: true, remaining: ['verify: the Windows suite'] })], [2, ''], [3, '{}']]) {
    fs.writeFileSync(status, text);
    const again = result(attempt);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /no answer to this item of run run-1 is recorded/);
    assert.deepEqual([verdict().blocked, verdict().coordinatorItems, runs(), fs.existsSync(stopFile)], [true, [item], 0, true]);
  }
  // Only the PO's answer does; the judgement that passes clears the stop.
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const resumed = result(4);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual([verdict().ok, runs(), fs.existsSync(stopFile)], [true, 1, false]);
});

test('a new run\'s implement try replaces a pending stop', () => {
  const item = 'coordinator: approve the new locale file';
  const { r, env, result } = stoppedRun('new-run', [item]);
  fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify({ complete: false, remaining: ['run: finish the parser'] }));
  r.gate(['implement-complete', r.out], { env: env() });
  assert.equal(fs.existsSync(path.join(r.out, 'implement-stop.json')), false);
  const final = result();
  assert.equal(final.status, 1);
  assert.match(final.stderr, /implement incomplete after 5 tries: run: finish the parser/);
});

// DH-2801: a build cut off by a restart is resumed in its implement step, so the attempt has a builder as a first run has.
test('an implement try inside a resumed run replaces a stop from before the cut and records its own question', () => {
  const item = 'coordinator: approve the new locale file';
  const { r, onLedger, env, result, answer, runs, needed, verdict } = stoppedRun('resumed-try', [item]);
  const stopFile = path.join(r.out, 'implement-stop.json');
  const attempt = (n, report) => {
    fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify(report));
    return r.gate(['implement-complete', r.out], { env: env(n) });
  };
  fs.writeFileSync(needed, '');
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const finished = attempt(1, { complete: true, remaining: [] });
  assert.equal(finished.status, 0, finished.stdout + finished.stderr);
  assert.equal(fs.existsSync(stopFile), false, 'the answered stop is gone');
  assert.equal(result(1).status, 0);
  assert.deepEqual([verdict().ok, runs()], [true, 1], 'the result reads the new try and runs no check again');

  const asked = 'coordinator: which shape?';
  assert.equal(attempt(2, { complete: false, remaining: [asked] }).status, 0, 'a question ends the tries');
  assert.deepEqual(JSON.parse(fs.readFileSync(stopFile, 'utf8')).coordinatorItems, [asked]);
  const stopped = result(2);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /GATE FAILED: coordinator-owned work stops retries;.*coordinator: which shape\?/);
  assert.doesNotMatch(stopped.stderr, /no answer to this item/, 'a new question is not judged as an old stop');
  assert.equal(runs(), 1);
});

test('a check cut off after the answered question judges the continued build\'s own report on the next resume', { skip: process.platform === 'win32' }, async () => {
  const { r, onLedger, env, result, answer, runs, needed, hang, verdict } = stoppedRun('cut-continue', ['coordinator: which shape?', 'run: apply the shape']);
  const stop = path.join(r.out, 'implement-stop.json');
  const check = (attempt) => r.gate(['implement-complete', r.out], { env: env(attempt) });
  onLedger('Split decision: one task.', { interpretations: [answer('coordinator: which shape?')] });
  // hb run --answer continued the run; the builder applied the answer and reported, and the restart hit its check.
  fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify({ complete: true, remaining: [] }));
  await cutOff(r, [], env(), hang);
  assert.deepEqual([fs.existsSync(path.join(r.out, 'implement-status.json')), fs.existsSync(stop)], [false, true]);
  // The first resume is cut off in the same check; the second runs that check again, without a builder.
  await cutOff(r, [], env(1), hang);
  fs.writeFileSync(needed, '');
  const checked = check(2);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.equal(result(2).status, 0);
  assert.deepEqual([verdict().ok, verdict().checks, runs(), fs.existsSync(stop)], [true, 'passed', 1, false]);
});

test('a resumed check without a report or with a failed check keeps the answered stop for the next resume', () => {
  const item = 'coordinator: which shape?';
  const { r, onLedger, env, result, answer, runs, needed, verdict } = stoppedRun('kept-stop', [item]);
  const stop = path.join(r.out, 'implement-stop.json');
  const check = (attempt) => r.gate(['implement-complete', r.out], { env: env(attempt) });
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  assert.match(check(1).stderr, /missing or invalid implement-status\.json/);
  assert.equal(fs.existsSync(stop), true, 'no report leaves the stop');
  fs.writeFileSync(path.join(r.out, 'implement-status.json'), JSON.stringify({ complete: true, remaining: [] }));
  assert.equal(check(1).status, 1, 'the check fails');
  const failed = result(1);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /run: checks gate:/, 'the result names the failed check, not the answered question');
  assert.deepEqual([fs.existsSync(stop), runs()], [true, 1], 'a failed check leaves the stop and is not run twice');
  fs.writeFileSync(needed, '');
  assert.equal(check(2).status, 0);
  assert.equal(result(2).status, 0);
  assert.deepEqual([verdict().ok, fs.existsSync(stop), runs()], [true, false, 2]);
});

test('a resumed check that finds no report lets the result judge the answered stop', () => {
  const item = 'coordinator: which shape?';
  const { r, onLedger, env, result, answer, runs, needed, verdict } = stoppedRun('no-report', [item]);
  fs.writeFileSync(needed, '');
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  fs.rmSync(path.join(r.out, 'implement-status.previous.json'), { force: true });
  assert.equal(r.gate(['implement-complete', r.out], { env: env(1) }).status, 1);
  const resumed = result(1);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual([verdict().ok, runs(), fs.existsSync(path.join(r.out, 'implement-stop.json'))], [true, 1, false]);
});

test('resume after a coordinator stop: a missing pinned task, a malformed answer list and a missing run id are named as such', () => {
  const item = 'coordinator: approve the new locale file';
  const { r, onLedger, env, result, answer } = stoppedRun('unknowns', [item]);
  const provenance = r.json('provenance.json');
  onLedger('Split decision: one task.', { interpretations: { [item]: 'yes' } });
  assert.match(result(1).stderr, /the ledger's interpretations of this task are not a list/);
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  const { run: _run, ...unnamed } = provenance;
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify(unnamed));
  const anonymous = r.gate(['implement-complete', r.out, 'final', '5'], { env: { ...env(2), WORKFLOW_ID: '' } });
  assert.match(anonymous.stderr, /the run identity could not be read/);
  assert.doesNotMatch(anonymous.stderr, /--run <run-id>|no answer to/);
  const { criteriaSnapshot: _pinned, ...unpinned } = provenance;
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify(unpinned));
  const nothing = result(3);
  assert.match(nothing.stderr, /the run has no pinned task in provenance\.json/);
  assert.doesNotMatch(nothing.stderr, /ledger could not be read|no answer to/);
});

test('resume after a coordinator stop: a ledger that cannot be read is named as the cause, never as a missing answer', () => {
  const item = 'coordinator: approve the new locale file';
  const { r, onLedger, result, answer, runs, needed, verdict } = stoppedRun('unreadable', [item]);
  fs.writeFileSync(needed, '');
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  r.git('remote', 'remove', 'origin');
  const stopped = result(1);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /the ledger could not be read, so the answers to this item are not known: cannot fetch the ledger: [\s\S]*; the run stops again and can be resumed once the ledger can be read/);
  assert.doesNotMatch(stopped.stderr, /no answer/);
  assert.deepEqual([verdict().blocked, verdict().coordinatorItems, runs()], [true, [item], 0]);
});

// Starts implement-complete and ends it while its hanging check runs, as a restart does.
async function cutOff(r, args, env, hang) {
  fs.writeFileSync(hang, '');
  const child = spawn(process.execPath, [GATE, 'implement-complete', r.out, ...args], { cwd: r.repo, env: r.gateEnv({ ...env, HB_TEST_CHECK_GRACE_MS: '0' }), detached: true, stdio: 'ignore', windowsHide: true });
  try {
    for (const end = Date.now() + 60000; !fs.existsSync(`${hang}.started`);) {
      assert.ok(Date.now() < end, 'implement-complete did not start the hanging check within 60 seconds');
      assert.equal(child.exitCode ?? child.signalCode, null, 'implement-complete exited before the hanging check started');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      // Interrupt the evaluation and let its nested checks gate stop the detached check.
      process.kill(-child.pid, 'SIGTERM');
      const [, signal] = await once(child, 'exit', { signal: AbortSignal.timeout(60000) })
        .catch((error) => {
          process.kill(-child.pid, 'SIGKILL');
          assert.fail(`waiting for implement-complete to exit: ${error.message}`);
        });
      assert.equal(signal, 'SIGTERM', 'implement-complete must be interrupted mid-check');
    }
  }
  fs.rmSync(hang);
  fs.rmSync(`${hang}.started`);
}

// A resumed evaluation killed while its checks run (cancel, reboot, node timeout) has overwritten the verdict with an
// interim one; the pending stop survives in its own file, and the next resume judges it again.
test('resume after a coordinator stop: an evaluation killed midway is judged again by the next resume', { skip: process.platform === 'win32' }, async () => {
  const item = 'coordinator: install pgTAP in the container';
  const { r, onLedger, env, result, answer, runs, needed, hang, verdict } = stoppedRun('killed', [item]);
  onLedger('Split decision: one task.', { interpretations: [answer(item)] });
  await cutOff(r, ['final', '5'], env(1), hang);
  assert.deepEqual([verdict().blocked, verdict().message], [undefined, 'completion gates are still running']);
  // A result node read outside a resume names the pending stop, not the interim verdict.
  const retried = result();
  assert.equal(retried.status, 1);
  assert.match(retried.stderr, /coordinator-owned work stops retries;.*coordinator: install pgTAP in the container/);
  // The next resume judges the stop again: the answer is there, the checks run and pass.
  fs.writeFileSync(needed, '');
  const resumed = result(2);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual([verdict().ok, verdict().checks, runs(), fs.existsSync(path.join(r.out, 'implement-stop.json'))], [true, 'passed', 1, false]);
});
