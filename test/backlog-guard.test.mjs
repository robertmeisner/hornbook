// DH-40: writes never silently move a task back, --dry-run previews every write, and backlog/ follows the ledger.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncCheckout } from '../components/backlog/lib/ledger.mjs';
import { advance, clone, git, ledgerTip, makeProject, makeReady, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const taskFile = (p, id) => path.join(p, 'backlog/tasks', fs.readdirSync(path.join(p, 'backlog/tasks')).find((f) => f.startsWith(`${id.toLowerCase()} - `)));
const branches = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/task/*');
const checkoutHead = (p) => git(path.join(p, 'backlog'), 'rev-parse', 'HEAD');
const verifyFields = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;

// The state a dry run must leave as it found it.
const snapshot = (p, remote) => ({ tip: ledgerTip(remote), branches: branches(p), head: checkoutHead(p),
  files: fs.readdirSync(path.join(p, 'backlog/tasks')).map((f) => fs.readFileSync(path.join(p, 'backlog/tasks', f), 'utf8')) });

function expectRefused(p, remote, args, as, pattern) {
  const tip = ledgerTip(remote);
  const res = run(p, args, { as });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, pattern);
  assert.match(res.stderr, /reopen it with reject or scope-change, or change the task/);
  assert.equal(ledgerTip(remote), tip);
  // A dry run of the same write is refused with the same message and prints nothing.
  const dry = run(p, [...args, '--dry-run', '--json'], { as });
  assert.equal(dry.status, 1);
  assert.equal(dry.stdout, '');
  assert.equal(dry.stderr, res.stderr);
  return res.stderr;
}

describe('regression guard', () => {
  test('writes that would move a task back without an explicit reopen are refused', () => {
    const { root, remote, project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    advance(project, 'DH-1', 'VERIFY');
    const t = tmp();
    const { batchBaseline: base, reviewedHead: head } = status(project);
    expectRefused(project, remote, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [{ id: 'B1', severity: 'blocker', text: 'broken' }] })],
      'claude:reviewer', /refused: this write would move DH-1 from VERIFY to REVIEW \(review\)/);
    advance(project, 'DH-1', 'DONE');
    const verify = verifyFields(project);
    const v = JSON.parse(git(project, 'show', `origin/hb/backlog:${verify}`));
    const fields = Object.fromEntries(['integrated', 'integration', 'range', 'reviewedHead', 'checks'].map((k) => [k, v[k]]));
    expectRefused(project, remote, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', fields)], 'claude:coord', /would move DH-1 from DONE to ACCEPTANCE \(verify\)/);
    expectRefused(project, remote, ['accept', 'DH-1', '--channel', 'chat'], 'claude:coord', /would move DH-1 from DONE to ACCEPTANCE \(owner-decision\)/);
    // A material open question added to a finished task is refused too, after a finished release as before it.
    run(project, ['release', 'DH-1', '--reason', 'x'], { as: 'claude:coord' });
    const file = taskFile(project, 'DH-1');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${text}\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] material: is this right?\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
    expectRefused(project, remote, ['save', 'DH-1'], 'claude:coord', /would move DH-1 from DONE to REFINING/);
    fs.writeFileSync(file, text);
    assert.equal(stageOf(project, 'DH-1'), 'DONE');
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });

  test('explicit reopens are written, with a note on stderr and unchanged --json output', () => {
    const { project } = setup(3);
    for (const id of ['DH-1', 'DH-2', 'DH-3']) {
      makeReady(project, id);
      task(project, ['claim', id], { as: 'codex:w1' });
      advance(project, id, 'DONE');
    }
    const check = (res, note) => { assert.equal(res.status, 0, res.stderr); JSON.parse(res.stdout); assert.match(res.stderr, note); };
    check(run(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'c', '--json'], { as: 'human:robert' }), /note: DH-1 moved from DONE to READY \(owner reject\)/);
    check(run(project, ['scope-change', 'DH-2', '--reason', 'wider', '--channel', 'c', '--json'], { as: 'human:robert' }), /note: DH-2 moved from DONE to REFINING \(scope-change\)/);
    const file = taskFile(project, 'DH-3');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-3.', 'Do DH-3 and more.'));
    check(run(project, ['save', 'DH-3', '--json'], { as: 'claude:coord' }), /note: DH-3 moved from DONE to REFINING \(new task version\)/);
    // DH-1 again: claimed after the reject, it is at REVIEW, so its release is unfinished.
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
    const res = run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' });
    check(res, /note: DH-1 moved from REVIEW to REFINING \(unfinished release\)/);
    assert.deepEqual(JSON.parse(res.stdout).finished, false);
  });
});

describe('dry run', () => {
  test('release, record, save and claim report what they would write and change nothing', () => {
    const { remote, project } = setup(2);
    makeReady(project, 'DH-1');
    makeReady(project, 'DH-2');
    task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
    const before = snapshot(project, remote);
    const keys = (o) => Object.keys(o).sort();
    const dry = (args, as) => {
      const text = run(project, [...args, '--dry-run'], { as });
      assert.equal(text.status, 0, text.stderr);
      const json = run(project, [...args, '--dry-run', '--json'], { as });
      assert.equal(json.status, 0, json.stderr);
      const data = JSON.parse(json.stdout);
      assert.deepEqual(keys(data), ['command', 'dryRun', 'files', 'ledger', 'receipts', 'refs', 'stages', 'unchanged']);
      assert.equal(data.dryRun, true);
      assert.equal(data.command, args[0]);
      assert.equal(data.ledger, before.tip);
      for (const f of data.files) assert.deepEqual(keys(f), ['action', 'path']);
      for (const r of data.receipts) assert.deepEqual(keys(r), ['path', 'receipt']);
      for (const s of data.stages) assert.deepEqual(keys(s), ['from', 'reason', 'task', 'to']);
      assert.match(text.stdout, new RegExp(`^dry run: would write ${data.files.length} file\\(s\\) on ledger ${before.tip.slice(0, 12)}; nothing was written\\n`));
      // The two runs stamp their receipt files at different times.
      const stamp = (x) => x.replace(/receipts\/([^/]+)\/\S+\.json/g, 'receipts/$1/R');
      for (const f of data.files) assert.ok(stamp(text.stdout).includes(stamp(`  ${f.action} ${f.path}\n`)), text.stdout);
      for (const r of data.receipts) assert.ok(stamp(text.stdout).includes(stamp(`  receipt ${r.receipt.type} ${r.receipt.task} ${r.path}\n`)), text.stdout);
      return { data, text: text.stdout, stderr: json.stderr };
    };

    const claim = dry(['claim', 'DH-1'], 'codex:w1');
    const baseline = git(project, 'rev-parse', 'origin/main');
    assert.deepEqual(claim.data.refs, [`${baseline}:refs/heads/hb/task/DH-1`]);
    assert.ok(claim.text.includes(`  ref ${baseline}:refs/heads/hb/task/DH-1\n`));
    assert.deepEqual(claim.data.stages, [{ task: 'DH-1', from: 'READY', to: 'IMPLEMENTING', reason: null }]);
    assert.ok(claim.text.includes('  stage DH-1 READY -> IMPLEMENTING\n'));
    assert.deepEqual(claim.data.receipts.map((r) => r.receipt.type), ['claim']);

    const release = dry(['release', 'DH-2', '--reason', 'x'], 'claude:coord');
    assert.deepEqual(release.data.stages, [{ task: 'DH-2', from: 'IMPLEMENTING', to: 'REFINING', reason: 'unfinished release' }]);
    assert.ok(release.text.includes('  stage DH-2 IMPLEMENTING -> REFINING (unfinished release)\n'));
    assert.match(release.stderr, /note: DH-2 moved from IMPLEMENTING to REFINING \(unfinished release\)/);
    assert.ok(release.data.files.some((f) => f.action === 'change' && f.path.startsWith('tasks/dh-2')), 'the status copy is part of the write');

    const record = dry(['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], 'claude:reviewer');
    assert.equal(record.data.receipts[0].receipt.type, 'grill');
    assert.deepEqual(record.data.refs, []);

    const file = taskFile(project, 'DH-1');
    const original = fs.readFileSync(file, 'utf8');
    const edited = original.replace('Do DH-1.', 'Do DH-1 better.');
    fs.writeFileSync(file, edited);
    const save = dry(['save', 'DH-1'], 'claude:coord');
    assert.deepEqual(save.data.receipts.map((r) => r.receipt.type), ['draft']);
    assert.ok(save.data.files.some((f) => f.action === 'add' && f.path.startsWith('versions/')), 'the version snapshot is part of the write');
    assert.deepEqual(save.data.stages, [{ task: 'DH-1', from: 'READY', to: 'REFINING', reason: 'new task version' }]);
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
    fs.writeFileSync(file, original);

    assert.deepEqual(snapshot(project, remote), before);
    // An unchanged write and a refused one.
    assert.equal(run(project, ['save', 'DH-1', '--dry-run'], { as: 'claude:coord' }).stdout, 'dry run: nothing to write (unchanged)\n');
    const real = run(project, ['claim', 'DH-2'], { as: 'codex:w1' });
    const refused = run(project, ['claim', 'DH-2', '--dry-run', '--json'], { as: 'codex:w1' });
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.equal(refused.stderr, real.stderr);
  });

  test('every write command accepts --dry-run', () => {
    const fresh = makeProject();
    const freshDry = run(fresh.project, ['init', '--prefix', 'DH', '--dry-run'], { as: 'claude:coord' });
    assert.equal(freshDry.status, 0, freshDry.stderr);
    assert.match(freshDry.stdout, /^dry run: would write 3 file\(s\) on ledger none; nothing was written/);
    assert.equal(git(fresh.remote, 'branch', '--list', 'hb/backlog'), '');
    assert.ok(!fs.existsSync(path.join(fresh.project, 'backlog')));
    task(fresh.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const md = path.join(tmp(), 'b.md');
    fs.writeFileSync(md, '# B\n\n## DH-1: Old\n\n- **Outcome:** x.\n');
    const migrate = run(fresh.project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--dry-run'], { as: 'claude:coord' });
    assert.equal(migrate.status, 0, migrate.stderr);
    assert.match(migrate.stdout, /^dry run: would write/);

    const { remote, project } = setup(3);
    for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
    task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
    task(project, ['pause', 'DH-3', '--reason', 'hold'], { as: 'claude:coord' });
    // accept needs a verify receipt; on a READY task it changes no stage.
    task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated: 'a', integration: 'main', range: { base: 'a', head: 'a' }, reviewedHead: 'a', checks: [] })], { as: 'claude:coord' });
    const batch = writeJsonFile(tmp(), 'batch.json', { receipts: [{ task: 'DH-1', type: 'grill', run: 'r1', node: 'n1', actor: { kind: 'workflow-node', id: 'archon:r1:n1', host: 'codex', session: 's', model: 'm' }, role: 'reviewer', taskVersion: status(project).version, findings: [] }] });
    const file = taskFile(project, 'DH-3');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-3.', 'Do DH-3 now.'));
    const before = snapshot(project, remote);
    const cases = [
      [['init'], 'claude:coord', 'dry run: nothing to write (unchanged)'],
      [['new', 'Another'], 'claude:coord'],
      [['save', 'DH-3'], 'claude:coord'],
      [['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], 'claude:reviewer'],
      [['record-batch', '--file', batch], 'claude:coord'],
      [['ready', 'DH-1', '--channel', 'c'], 'human:robert'],
      [['claim', 'DH-1'], 'codex:w1'],
      [['next'], 'codex:w1'],
      [['heartbeat', 'DH-2'], 'codex:w2'],
      [['release', 'DH-2', '--reason', 'x'], 'claude:coord'],
      [['pause', 'DH-1', '--reason', 'hold'], 'claude:coord'],
      [['resume', 'DH-3', '--channel', 'c'], 'human:robert'],
      [['accept', 'DH-1', '--channel', 'c'], 'human:robert'],
      [['reject', 'DH-1', '--to', 'REFINING', '--reason', 'r', '--channel', 'c'], 'human:robert'],
      [['scope-change', 'DH-1', '--reason', 'r', '--channel', 'c'], 'human:robert'],
      [['delegate', '*', '--role', 'po', '--delegate', 'claude:x', '--channel', 'c'], 'human:robert'],
      [['override', 'DH-1', '--dependency', 'DH-2', '--reason', 'r', '--channel', 'c'], 'claude:coord'],
    ];
    for (const [args, as, out = 'dry run: would write'] of cases) {
      const res = run(project, [...args, '--dry-run'], { as });
      assert.equal(res.status, 0, `${args[0]}: ${res.stderr}`);
      assert.ok(res.stdout.startsWith(out), `${args[0]}: ${res.stdout}`);
    }
    assert.deepEqual(snapshot(project, remote), before);
    // A batch already recorded is unchanged on a second dry run.
    task(project, ['record-batch', '--file', batch], { as: 'claude:coord' });
    assert.equal(JSON.parse(run(project, ['record-batch', '--file', batch, '--dry-run', '--json'], { as: 'claude:coord' }).stdout).unchanged, true);
    const recorded = snapshot(project, remote);
    // init --adopt on an existing ledger is unchanged, not "no ledger".
    const adopt = run(project, ['init', '--adopt', '--dry-run'], { as: 'claude:coord' });
    assert.equal(adopt.status, 0, adopt.stderr);
    assert.ok(adopt.stdout.startsWith('dry run: nothing to write (unchanged)'), adopt.stdout);
    // A dry run is refused where the real write is, as in workflow runs.
    for (const args of [['new', 'Probe'], ['new', 'Probe', '--dry-run'], ['new', 'Probe', '--dry-run', '--json']]) {
      const res = run(project, args, { as: 'claude:coord', env: { HB_READONLY: '1' } });
      assert.equal(res.status, 1, args.join(' '));
      assert.equal(res.stdout, '');
      assert.match(res.stderr, /this process may only read the backlog/);
    }
    assert.deepEqual(snapshot(project, remote), recorded);
  });
});

describe('checkout sync', () => {
  test('saving edited files one by one keeps the checkout at the tip and the other edits intact', () => {
    const { root, remote, project } = setup(3);
    const files = ['DH-1', 'DH-2', 'DH-3'].map((id) => taskFile(project, id));
    const typed = files.map((f, i) => fs.readFileSync(f, 'utf8').replace(`Do DH-${i + 1}.`, `Do DH-${i + 1} with care.\r\n`));
    files.forEach((f, i) => fs.writeFileSync(f, typed[i]));
    for (let i = 0; i < 3; i++) {
      task(project, ['save', `DH-${i + 1}`], { as: 'claude:coord' });
      assert.equal(checkoutHead(project), ledgerTip(remote));
      for (let j = i + 1; j < 3; j++) assert.equal(fs.readFileSync(files[j], 'utf8'), typed[j]);
    }
    fs.writeFileSync(files[0], fs.readFileSync(files[0], 'utf8').replace('with care', 'with more care'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(checkoutHead(project), ledgerTip(remote));
    assert.equal(git(path.join(project, 'backlog'), 'status', '--porcelain'), '');
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });

  test('an unsaved edit of a file changed on the ledger keeps the checkout behind, with recovery steps', () => {
    const { root, remote, project } = setup(2);
    const other = clone(root, remote, 'other');
    task(other, ['init'], { as: 'claude:coord' });
    const theirs = taskFile(other, 'DH-2');
    fs.writeFileSync(theirs, fs.readFileSync(theirs, 'utf8').replace('Do DH-2.', 'Do DH-2 their way.'));
    task(other, ['save', 'DH-2'], { as: 'claude:other' });
    const [one, two] = ['DH-1', 'DH-2'].map((id) => taskFile(project, id));
    const mine = fs.readFileSync(two, 'utf8').replace('Do DH-2.', 'Do DH-2 my way.');
    fs.writeFileSync(two, mine);
    fs.writeFileSync(one, fs.readFileSync(one, 'utf8').replace('Do DH-1.', 'Do DH-1 too.'));
    const head = checkoutHead(project);
    const res = run(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(res.status, 0, res.stderr);
    const rel = `tasks/${path.basename(two)}`;
    assert.ok(res.stderr.includes(`because unsaved edits also changed on the ledger: ${rel}`), res.stderr);
    assert.ok(res.stderr.includes(`git -C backlog checkout -- ${rel}`));
    assert.ok(res.stderr.includes('git -C backlog merge --ff-only refs/remotes/origin/hb/backlog'));
    assert.equal(checkoutHead(project), head);
    assert.equal(fs.readFileSync(two, 'utf8'), mine);
    // Saving the conflicting task is refused with the same steps.
    assert.ok(task(project, ['save', 'DH-2'], { as: 'claude:coord', fail: true }).includes(`git -C backlog checkout -- ${rel}`));
  });

  test('a saved file edited again before the checkout moves counts as a conflict', () => {
    const { project } = setup();
    const file = taskFile(project, 'DH-1');
    const rel = `tasks/${path.basename(file)}`;
    const committed = fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Do DH-1 again.');
    fs.writeFileSync(file, committed);
    // Commit the edit on the ledger without moving the checkout, as a write does before it syncs.
    const other = clone(path.dirname(project), path.join(path.dirname(project), 'remote.git'), 'o2');
    task(other, ['init'], { as: 'claude:coord' });
    fs.writeFileSync(taskFile(other, 'DH-1'), committed);
    task(other, ['save', 'DH-1'], { as: 'claude:coord' });
    git(project, 'fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
    fs.writeFileSync(file, `${committed}typed later\n`);
    assert.deepEqual(syncCheckout(project, new Map([[rel, committed]])), { state: 'behind', conflicts: [rel] });
    assert.equal(fs.readFileSync(file, 'utf8'), `${committed}typed later\n`);
    fs.writeFileSync(file, committed);
    assert.deepEqual(syncCheckout(project, new Map([[rel, committed]])), { state: 'current', conflicts: [] });
    assert.equal(checkoutHead(project), git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog'));
  });
});
