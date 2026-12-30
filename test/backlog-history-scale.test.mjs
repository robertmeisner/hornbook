// DH-811: who owned a task, or what its text was, when an old decision was recorded is asked of git for that one commit
// (two files), never by rebuilding the whole ledger as it was; the cost of a command does not grow with the history.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { pointReader, readLedger, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { asker, buildModel, countedReceipts, deriveTask, versionAt } from '../components/backlog/lib/state.mjs';
import { decisionOf } from '../components/backlog/lib/acceptance.mjs';
import { bulkLedger, git, importCommits, makeProject, makeReady, receiptFile, run, setup, snapshot, task, taskFile, tmp } from './backlog-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COUNTER = ['--import', pathToFileURL(path.join(HERE, 'count-git.mjs')).href];
const APPOINTEE = 'claude:appointee';

// The task script as a process with the git counter and a heap limit; returns what it printed and its git calls.
function counted(project, args, { heap, as } = {}) {
  const log = path.join(tmp(), 'git.log');
  const res = run(project, args, { as, nodeArgs: [...(heap ? [`--max-old-space-size=${heap}`] : []), ...COUNTER], env: { HB_TEST_GIT_LOG: log } });
  assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr.slice(-2000)}`);
  const gits = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { out: res.stdout, gits };
}
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
const tipOf = (p) => git(p, 'rev-parse', 'origin/hb/backlog');
const READS = ['ls-tree', 'cat-file', 'log', 'rev-list'];

// A ledger with a READY DH-1 and an owner-backed wildcard appointment of the appointee, then a synthetic history on top.
const base = () => snapshot('history-base', () => {
  const p = setup(1);
  makeReady(p.project, 'DH-1');
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', APPOINTEE, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', '*', '--delegate', APPOINTEE, '--channel', 'chat: appointed'], { as: APPOINTEE });
  return p;
});
// L1: 300 tasks, 3,000 receipts of about 2 KB on 3,000 commits, 20 of them by the appointee. L2: the same tree size
// on twice the commits, 200 appointee receipts.
const ledger = (name, shape) => snapshot(name, () => { const p = base(); bulkLedger(p.project, { tasks: 300, receipts: 3000, ...shape }); return p; });
const L1 = () => ledger('L1', { commits: 3000, appointed: 20 });
const L2 = () => ledger('L2', { commits: 6000, appointed: 200 });

describe('the cost of a command does not grow with the history', () => {
  test('claim and list on L2 run in a 256 MB heap, and L2 costs at most 2 git processes more than L1 when cold; warm starts none', () => {
    const first = L1().project, second = L2().project;
    const cold = (p) => { fs.rmSync(cacheRoot(p), { recursive: true, force: true }); return counted(p, ['claim', 'DH-1', '--dry-run', '--no-fetch'], { heap: 256, as: 'codex:w1' }); };
    const [a, b] = [cold(first), cold(second)];
    assert.match(b.out, /DH-1/);
    assert.ok(b.gits.length <= a.gits.length + 2, `L1 ${a.gits.length} git processes, L2 ${b.gits.length}`);
    const warm = counted(second, ['claim', 'DH-1', '--dry-run', '--no-fetch'], { heap: 256, as: 'codex:w1' });
    assert.deepEqual(warm.gits.filter((g) => READS.includes(g.args[0])), []);
    assert.equal(JSON.parse(counted(second, ['list', '--json', '--no-fetch'], { heap: 256 }).out).tasks.length, 300);
  });

  test('claim, list, next and brief build no snapshot of a past commit and ask for none', () => {
    const project = L1().project;
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    const tip = tipOf(project);
    const past = new Set(git(project, 'rev-list', '--first-parent', tip).split('\n').filter((c) => c !== tip));
    const gits = [['claim', 'DH-1', '--dry-run'], ['list', '--json'], ['next', '--dry-run'], ['brief']]
      .flatMap((args) => counted(project, [...args, '--no-fetch'], { as: 'codex:w1' }).gits);
    const asked = gits.filter((g) => ['ls-tree', 'log', 'rev-list'].includes(g.args[0]) && g.args.some((a) => past.has(a)));
    assert.deepEqual(asked, []);
    const dir = path.join(cacheRoot(project), fs.readdirSync(cacheRoot(project))[0]);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('files-')), [`files-${tip}.bin`]);
    // The answers the lookups gave are kept, under their own kinds.
    const answers = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8')));
    assert.ok(answers.filter((k) => k.startsWith('o:')).length >= 20, answers.length);
  });
});

// The equivalence fixture: every shape the owner at an old commit can take, built from scratch with fast-import.
const OWNER = 'human:robert', D1 = 'claude:d1', D2 = 'claude:d2';
const fixture = () => makeProject().project;
const named = (list, label, files) => list.push({ label, files: Object.fromEntries(files) });
function timeline() {
  let n = 0;
  const list = [];
  const files = {};
  const receipt = (label, id, type, actor, fields = {}, role = 'coordinator') => {
    const [file, text] = receiptFile(id, type, actor, n++, fields, role);
    files[label] = file;
    named(list, label, [[file, text]]);
  };
  const adjudicate = (label, id, actor) => receipt(label, id, 'adjudication', actor, { subject: 'task', dispositions: [] });
  const put = (label, ...entries) => named(list, label, entries);
  const [t1, t2, t3, t4, t5, t6, t7] = [1, 2, 3, 4, 5, 6, 7].map((i) => `DH-${i}`);
  put('tasks', taskFile(t1), taskFile(t2), taskFile(t3, { owner: '' }), taskFile(t4, { title: 'Old title' }), taskFile(t6), taskFile(t7));
  // A wildcard appointment by a person, and one by an agent with a proof delegation.
  receipt('delegation', '*', 'delegation', OWNER, { role: 'owner', delegate: D2, scope: '*', channel: 'chat: delegated' }, 'owner');
  receipt('appoint-person', '*', 'appointment', OWNER, { delegate: D1, scope: '*', owner: OWNER, channel: 'chat: appointed' }, 'owner');
  receipt('appoint-proof', '*', 'appointment', D2, { delegate: D2, scope: '*', owner: OWNER, channel: 'chat: appointed', proof: files.delegation }, 'owner');
  adjudicate('t1-by-person-appointee', t1, D1);
  adjudicate('t1-by-proof-appointee', t1, D2);
  // The owner changes after a coordinator receipt: the first counts, the second is judged by the new owner.
  adjudicate('t2-before-owner-change', t2, D1);
  put('t2-owner-changes', taskFile(t2, { owner: 'human:ann' }));
  adjudicate('t2-after-owner-change', t2, D1);
  // The owner comes from config.yml's role_defaults: absent, set, changed, invalid, set again.
  adjudicate('t3-no-config', t3, D1);
  put('config-robert', ['config.yml', 'role_defaults:\n  owner: human:robert\n']);
  adjudicate('t3-default-robert', t3, D1);
  put('config-ann', ['config.yml', 'role_defaults:\n  owner: human:ann\n']);
  adjudicate('t3-default-ann', t3, D1);
  put('config-invalid', ['config.yml', 'role_defaults:\n  bogus: x\n']);
  adjudicate('t3-invalid-config', t3, D1);
  put('config-robert-again', ['config.yml', 'role_defaults:\n  owner: human:robert\n']);
  adjudicate('t3-default-robert-again', t3, D1);
  // The task file has another name now than at the receipt.
  adjudicate('t4-old-name', t4, D1);
  put('t4-renamed', [taskFile(t4, { title: 'Old title' })[0], null], taskFile(t4, { title: 'New title' }));
  adjudicate('t4-new-name', t4, D1);
  // A receipt older than its task file.
  adjudicate('t5-before-file', t5, D1);
  put('t5-file', taskFile(t5));
  adjudicate('t5-after-file', t5, D1);
  // Acceptances that name no version, before and after a change of the task's text.
  const accept = (id, label, verify) => receipt(label, id, 'owner-decision', OWNER, { outcome: 'accept', channel: 'chat: accepted', verify: files[verify] }, 'owner');
  const verify = (id, label) => receipt(label, id, 'verify', 'claude:coord', { integrated: 'b'.repeat(40), integration: 'main', range: { base: 'a'.repeat(40), head: 'b'.repeat(40) }, reviewedHead: 'c'.repeat(40), checks: [] });
  verify(t6, 'v6');
  accept(t6, 'accept-before-change', 'v6');
  put('t6-text-changes', taskFile(t6, { description: 'Do DH-6 differently.' }));
  put('t7-text-changes', taskFile(t7, { description: 'Do DH-7 differently.' }));
  verify(t7, 'v7');
  accept(t7, 'accept-after-change', 'v7');
  return { list, files };
}

// What the gates take from a model: the counted and ignored receipts of every task, its stage and its acceptance decision.
function judged(project, tip, wire) {
  const snap = readLedger(project, tip);
  const model = buildModel(new Map(snap.files.map(([p, , c]) => [p, c])), new Map(snap.order.map(([p, index, commit]) => [p, { index, commit }])));
  model.refs = new Map();
  model.commit = tip;
  model.ask = asker(project);
  wire(model);
  const memo = new Map();
  const out = {};
  for (const id of [...model.tasks.keys()].sort()) {
    const { valid, ignored } = countedReceipts(model, id);
    const real = model.derived;
    model.derived = () => ({ stage: 'DONE' });
    const decision = decisionOf(model, id)?.file ?? null;
    model.derived = real;
    out[id] = { valid: valid.map((r) => r.file), ignored, stage: deriveTask(model, id, { repo: project, memo }).stage, decision };
  }
  return out;
}

describe('the point lookup gives what the retained snapshot lookup gives', () => {
  test('on wildcard appointments, owner and default changes, a rename, an older receipt and versionless acceptances', () => {
    const project = fixture();
    const { list, files } = timeline();
    const ids = importCommits(project, 'refs/hb-test/ledger', list.map(({ label, files: f }) => ({ message: label, files: f })));
    const tip = ids.at(-1);
    const point = judged(project, tip, (m) => { m.point = pointReader(project); });
    const history = judged(project, tip, (m) => { m.history = (at) => readLedger(project, at, null); });
    assert.deepEqual(point, history);
    // The fixture exercises what it names.
    const ignored = Object.values(point).flatMap((t) => t.ignored.map((i) => i.receipt));
    const expected = ['t2-after-owner-change', 't3-no-config', 't3-default-ann', 't3-invalid-config', 't5-before-file'].map((l) => files[l]);
    assert.deepEqual(ignored.sort(), expected.sort());
    for (const l of ['t1-by-person-appointee', 't1-by-proof-appointee', 't2-before-owner-change', 't3-default-robert', 't3-default-robert-again', 't4-old-name', 't4-new-name', 't5-after-file']) {
      assert.ok(Object.values(point).some((t) => t.valid.includes(files[l])), l);
    }
    assert.equal(point['DH-6'].decision, null);
    assert.equal(point['DH-7'].decision, files['accept-after-change']);
  });

  test('a decision names the same version at its commit through both lookups, and the answers are remembered', () => {
    const project = fixture();
    const { list } = timeline();
    const ids = importCommits(project, 'refs/hb-test/ledger-2', list.map(({ label, files: f }) => ({ message: label, files: f })));
    const tip = ids.at(-1);
    const snap = readLedger(project, tip);
    const model = buildModel(new Map(snap.files.map(([p, , c]) => [p, c])), new Map(snap.order.map(([p, index, commit]) => [p, { index, commit }])));
    model.ask = asker(project);
    model.point = pointReader(project);
    const at = (label) => ids[list.findIndex((c) => c.label === label)];
    const before = versionAt(model, at('v6'), 'DH-6');
    assert.notEqual(before, model.tasks.get('DH-6').version);
    assert.equal(versionAt(model, at('t7-text-changes'), 'DH-7'), model.tasks.get('DH-7').version);
    assert.equal(versionAt(model, at('tasks'), 'DH-5'), null);
    const history = { ...model, point: undefined, history: (c) => readLedger(project, c, null) };
    assert.equal(versionAt(history, at('v6'), 'DH-6'), before);
  });

  // DH-3124: old commits share most of their texts, so each text is asked of git once.
  test('more than 200 lookups over commits that share one config.yml ask git for its text once', (t) => {
    const project = fixture();
    t.after(() => setGitSpawn());
    const all = Array.from({ length: 41 }, (_, i) => `DH-${i + 1}`);
    const commits = importCommits(project, 'refs/hb-test/ledger-shared', [
      { files: { ...Object.fromEntries(all.map((id) => taskFile(id))), 'config.yml': 'role_defaults:\n  owner: human:robert\n' } },
      ...[1, 2, 3, 4].map((n) => ({ files: Object.fromEntries([taskFile('DH-1', { description: `Text ${n}.` })]) })),
    ]);
    const requests = commits.flatMap((commit) => all.map((id) => ({ commit, id, file: taskFile(id)[0] })));
    assert.ok(requests.length > 200);
    const config = git(project, 'rev-parse', `${commits[0]}:config.yml`);
    let texts = 0;
    setGitSpawn({ spawn: (command, args, options) => {
      if (args[0] === 'cat-file' && args[1] === '--batch') texts += String(options.input).split('\n').filter((name) => name === config || name.endsWith(':config.yml')).length;
      return spawnSync(command, args, { ...options, windowsHide: true });
    } });
    const point = pointReader(project).read(requests).map((r) => ({ config: r.config, meta: r.task.meta, body: r.task.body }));
    setGitSpawn();
    assert.equal(texts, 1);
    const history = commits.flatMap((commit) => {
      const files = new Map(readLedger(project, commit, null).files.map(([p, , c]) => [p, c]));
      const { tasks } = buildModel(files, new Map());
      return all.map((id) => ({ config: files.get('config.yml'), meta: tasks.get(id).meta, body: tasks.get(id).body }));
    });
    assert.deepEqual(point, history);
  });
});

describe('a commit or file git cannot give is never replaced by today\'s answer', () => {
  const lookup = (project, commit, file = 'tasks/dh-1 - Task-1.md', options) => pointReader(project).read([{ commit, id: 'DH-1', file }], options);

  test('an unreadable commit throws and names it, or is skipped when the caller asked for leniency', () => {
    const project = fixture();
    const [first] = importCommits(project, 'refs/hb-test/ledger-3', [{ files: Object.fromEntries([taskFile('DH-1')]) }]);
    const missing = 'd'.repeat(40);
    assert.throws(() => lookup(project, missing), new RegExp(`cannot read ledger commit ${missing}`));
    assert.deepEqual(lookup(project, missing, undefined, { lenient: true }), [null]);
    assert.equal(lookup(project, first)[0].task.meta.id, 'DH-1');
    // A model whose receipt names a commit that is not there: the gate that needs its owner fails, naming the commit.
    const snap = readLedger(project, first);
    const model = buildModel(new Map(snap.files.map(([p, , c]) => [p, c])), new Map());
    model.ask = asker(project);
    model.point = pointReader(project);
    const adjudication = (n, actor) => ({ ...JSON.parse(receiptFile('DH-1', 'adjudication', actor, n, { subject: 'task', dispositions: [] })[1]), file: `r${n}.json`, order: n, commit: missing });
    const appointment = { ...JSON.parse(receiptFile('*', 'appointment', 'human:robert', 0, { delegate: D1, scope: '*', owner: 'human:robert', channel: 'chat: appointed' }, 'owner')[1]), file: 'a.json', order: 0, commit: first };
    model.receipts = new Map([['*', [appointment]], ['DH-1', [adjudication(1, D1)]]]);
    delete model.pointState;
    assert.throws(() => countedReceipts(model, 'DH-1'), new RegExp(`cannot read ledger commit ${missing}`));
    // The prefetch reads every receipt of an appointed actor, so an unreadable commit of one no gate asks about, a
    // grill, fails nothing.
    const grill = { ...JSON.parse(receiptFile('DH-1', 'grill', D1, 2, { taskVersion: 'a'.repeat(64), findings: [] }, 'reviewer')[1]), file: 'r2.json', order: 2, commit: missing };
    const asked = { ...adjudication(3, D1), commit: first };
    model.receipts = new Map([['*', [appointment]], ['DH-1', [grill, asked]]]);
    delete model.pointState;
    assert.deepEqual(countedReceipts(model, 'DH-1').valid.map((r) => r.file), ['r2.json', 'r3.json']);
  });

  test('a task file or config.yml absent at a readable commit gives no owner, so the appointment does not count', () => {
    const project = fixture();
    const [empty, withFile] = importCommits(project, 'refs/hb-test/ledger-4', [{ files: { 'notes.txt': 'x\n' } }, { files: Object.fromEntries([taskFile('DH-1', { owner: '' })]) }]);
    assert.deepEqual(lookup(project, empty), [{ config: null, task: null, broken: false }]);
    const found = lookup(project, withFile)[0];
    assert.equal(found.config, null);
    assert.ok(!found.task.meta.owner);
    // The decisions of the appointee are ignored at both commits although today's owner is the appointment's owner.
    const [ledgerTip] = importCommits(project, 'refs/hb-test/ledger-5', [{ files: { ...Object.fromEntries([taskFile('DH-1')]), 'config.yml': 'role_defaults:\n  owner: human:robert\n' } }]);
    for (const commit of [empty, withFile]) {
      const snap = readLedger(project, ledgerTip);
      const model = buildModel(new Map(snap.files.map(([p, , c]) => [p, c])), new Map());
      model.ask = asker(project);
      model.point = pointReader(project);
      const make = (type, n, actor, fields, role) => ({ ...JSON.parse(receiptFile(type === 'appointment' ? '*' : 'DH-1', type, actor, n, fields, role)[1]), file: `r${n}.json`, order: n, commit });
      model.receipts = new Map([['*', [make('appointment', 0, 'human:robert', { delegate: D1, scope: '*', owner: 'human:robert', channel: 'chat: appointed' }, 'owner')]],
        ['DH-1', [make('adjudication', 1, D1, { subject: 'task', dispositions: [] })]]]);
      const { valid, ignored } = countedReceipts(model, 'DH-1');
      assert.deepEqual(valid, []);
      assert.match(ignored[0].reason, /is not the coordinator/);
    }
  });
});

describe('git failing part-way, or an object it cannot read, is an error and never an absent file', () => {
  afterEach(() => setGitSpawn());
  const lookup = (project, commit, options) => pointReader(project).read([{ commit, id: 'DH-1', file: 'tasks/dh-1 - Task-1.md' }], options);
  const plumb = (project, args, input) => execFileSync('git', args, { cwd: project, input, encoding: 'utf8', windowsHide: true }).trim();
  // A commit holding config.yml (when given) and tasks/dh-1 - Task-1.md, written as loose objects; the blob ids by name.
  const plumbing = (project, config, taskText) => {
    const blobs = { task: plumb(project, ['hash-object', '-w', '--stdin'], taskText), ...(config === undefined ? {} : { config: plumb(project, ['hash-object', '-w', '--stdin'], config) }) };
    const tasks = plumb(project, ['mktree'], `100644 blob ${blobs.task}\ttasks/dh-1 - Task-1.md\n`.replace('\ttasks/', '\t'));
    const root = plumb(project, ['mktree'], `${blobs.config ? `100644 blob ${blobs.config}\tconfig.yml\n` : ''}040000 tree ${tasks}\ttasks\n`);
    return { commit: plumb(project, ['commit-tree', root, '-m', 'plumbing']), blobs };
  };
  const dropLoose = (project, blob) => fs.rmSync(path.resolve(project, git(project, 'rev-parse', '--git-path', `objects/${blob.slice(0, 2)}/${blob.slice(2)}`)), { force: true });

  test('a blob the tree lists but git cannot read throws, naming the commit, instead of reading as absent', () => {
    const project = fixture();
    const { commit, blobs } = plumbing(project, 'role_defaults:\n  owner: human:robert\n', taskFile('DH-1')[1]);
    assert.equal(lookup(project, commit)[0].config, 'role_defaults:\n  owner: human:robert\n');
    dropLoose(project, blobs.config);
    assert.throws(() => lookup(project, commit), new RegExp(`cannot read config.yml at ledger commit ${commit}`));
    assert.deepEqual(lookup(project, commit, { lenient: true }), [null]);
    // The task file's blob likewise.
    const other = plumbing(project, undefined, `${taskFile('DH-1')[1]}\nmore\n`);
    dropLoose(project, other.blobs.task);
    assert.throws(() => lookup(project, other.commit), new RegExp(`cannot read tasks/dh-1 - Task-1.md at ledger commit ${other.commit}`));
  });

  test('a git process killed part-way, ending with an error or printing to stderr, or a batch that answers less than asked, throws', () => {
    const project = fixture();
    const [first] = importCommits(project, 'refs/hb-test/ledger-6', [{ files: Object.fromEntries([taskFile('DH-1')]) }]);
    assert.equal(lookup(project, first)[0].task.meta.id, 'DH-1');
    const damage = {
      killed: (res) => ({ ...res, stdout: res.stdout.subarray(0, res.stdout.length >> 1), status: null, signal: 'SIGKILL' }),
      'exit status': (res) => ({ ...res, status: 128 }),
      stderr: (res) => ({ ...res, stderr: Buffer.from('error: unable to read\n') }),
      'cut short': (res) => ({ ...res, stdout: res.stdout.subarray(0, res.stdout.length - 3) }),
      'one answer short': (res) => ({ ...res, stdout: res.stdout.subarray(0, res.stdout.indexOf(10, res.stdout.indexOf(10) + 1) + 1) }),
      'extra output': (res) => ({ ...res, stdout: Buffer.concat([res.stdout, Buffer.from('x missing\n')]) }),
    };
    // Both the listing of the objects' names (DH-3124) and the reading of their texts.
    for (const mode of ['--batch-check', '--batch']) for (const [name, hurt] of Object.entries(damage)) {
      let hurts = 0;
      setGitSpawn({ spawn: (command, args, options) => {
        const res = spawnSync(command, args, { ...options, windowsHide: true });
        if (args[0] !== 'cat-file' || args[1] !== mode) return res;
        hurts++;
        return hurt(res);
      } });
      assert.throws(() => lookup(project, first), Error, `${mode}, ${name}`);
      assert.throws(() => lookup(project, first, { lenient: true }), Error, `${mode}, ${name}, lenient`);
      assert.equal(hurts, 2, `${mode}, ${name}`);
    }
    setGitSpawn();
    assert.equal(lookup(project, first)[0].task.meta.id, 'DH-1');
  });

  test('a task file that does not parse at an old commit gives no version and no owner: a strict owner lookup throws, as before', () => {
    const project = fixture();
    const [commit] = importCommits(project, 'refs/hb-test/ledger-7', [{ files: { 'tasks/dh-1 - Task-1.md': 'not a task\n' } }]);
    const [res] = lookup(project, commit);
    assert.deepEqual([res.task, res.broken], [null, true]);
    const model = buildModel(new Map(readLedger(project, commit).files.map(([p, , c]) => [p, c])), new Map());
    model.ask = asker(project);
    model.point = pointReader(project);
    model.tasks.set('DH-1', { id: 'DH-1', file: 'tasks/dh-1 - Task-1.md', meta: { id: 'DH-1' } });
    assert.equal(versionAt(model, commit, 'DH-1'), null);
    const make = (type, n, actor, fields, role) => ({ ...JSON.parse(receiptFile(type === 'appointment' ? '*' : 'DH-1', type, actor, n, fields, role)[1]), file: `r${n}.json`, order: n, commit });
    model.receipts = new Map([['*', [make('appointment', 0, 'human:robert', { delegate: D1, scope: '*', owner: 'human:robert', channel: 'chat: appointed' }, 'owner')]],
      ['DH-1', [make('adjudication', 1, D1, { subject: 'task', dispositions: [] })]]]);
    delete model.pointState;
    assert.throws(() => countedReceipts(model, 'DH-1'), new RegExp(`cannot parse the task file of DH-1 at ledger commit ${commit}`));
  });
});
