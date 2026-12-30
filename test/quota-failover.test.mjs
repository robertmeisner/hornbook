import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { selectSuccessor, bindingOf, handoffQuota, handoffsOf, launchesOf, verifyStart } from '../src/quota-failover.mjs';
import { takeActivationLock, takeTaskLaunchLock } from '../src/task-launch.mjs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { TEST_TMP } from './temp-root.mjs';
import { quotaProject } from './quota-failover-fixture.mjs';
import { handoffIo } from '../src/quota-handoff.mjs';
import { runInputLine } from '../src/run-preflight.mjs';

// A roster of four profiles in allowed order. `b` shares a's Claude pool under another reference, `c` is another class,
// `d` is the first that is genuinely free. Accounts are the non-secret routes resolveAccounts returns.
const profile = (id, extra = {}) => ({
  id, modelClass: 'frontier', efforts: { 'hornbook-task': { implement: 'high' } },
  models: { 'hornbook-task': { implement: { provider: 'claude', model: 'm', effort: 'high' } } },
  variants: { 'hornbook-task': 'h' }, ...extra,
});
const ROUTES = {
  a: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/a', accountId: 'pool-1' }],
  b: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/other-name', accountId: 'pool-1' }],
  c: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/c', accountId: 'pool-3' }],
  d: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/d', accountId: 'pool-4' }],
};
const roster = (extra = {}) => ({ failover: true, profiles: [profile('a'), profile('b'), profile('c', { modelClass: 'cheap' }), profile('d')], ...extra });
const entry = { complete: true, steps: [{ step: 'implement', provider: 'claude', route: ROUTES.a[0] }] };
const resolve = (id) => { if (!ROUTES[id]) throw new Error('no folder'); return ROUTES[id]; };
const pick = (over = {}) => selectSuccessor({ roster: roster(), workflow: 'hornbook-task', source: 'a', entry, resolve, realpath: (p) => p, ...over });

test('quota successor: the first ready later profile of the same class and effort that uses no exhausted pool', () => {
  const got = pick();
  assert.equal(got.profile, 'd');
  assert.match(got.skipped.join('\n'), /b: uses an exhausted claude quota pool/);
  assert.match(got.skipped.join('\n'), /c: another model class/);
  assert.deepEqual(got.tried, ['a']);
  assert.ok(got.exhausted.includes('claude:pool-1'));
});

test('quota successor: a later quota stop skips the tried profiles and the pools carried from earlier stops', () => {
  const next = pick({ source: 'd', tried: ['a'], exhausted: ['claude:pool-1'], roster: roster({ profiles: [...roster().profiles, profile('e')] }),
    entry: { complete: true, steps: [{ step: 'implement', provider: 'claude', route: ROUTES.d[0] }] },
    resolve: (id) => (id === 'e' ? ROUTES.a : resolve(id)) });
  assert.match(next.held, /no later allowed profile/);
  assert.match(next.held, /e: uses an exhausted claude quota pool/);
});

test('quota successor: another effort, no variant or a profile that is not ready is skipped', () => {
  const profiles = [profile('a'), profile('x', { efforts: { 'hornbook-task': { implement: 'low' } } }), profile('y', { variants: {} }), profile('z'), profile('d')];
  const got = pick({ roster: roster({ profiles }) });
  assert.equal(got.profile, 'd');
  assert.match(got.skipped.join('\n'), /x: another per-step effort/);
  assert.match(got.skipped.join('\n'), /y: no hornbook-task variant/);
  assert.match(got.skipped.join('\n'), /z: not ready/);
});

test('quota successor: two references to one login folder are one pool even with different account ids', () => {
  const folder = (p) => (p === '/acct/link' ? '/acct/a' : p);
  const routes = { ...ROUTES, d: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/link', accountId: 'pool-9' }] };
  const got = pick({ realpath: folder, resolve: (id) => routes[id], roster: roster({ profiles: [profile('a'), profile('d')] }) });
  assert.match(got.held, /d: uses an exhausted claude quota pool/);
});

test('quota successor: holds, never guesses, when failover, class, record or pool identity is unproved', () => {
  assert.match(pick({ roster: roster({ failover: false }) }).held, /does not opt in/);
  assert.match(pick({ roster: roster({ failover: undefined }) }).held, /does not opt in/);
  assert.match(pick({ source: 'nope' }).held, /not in the verified roster/);
  assert.match(pick({ entry: { ...entry, complete: false } }).held, /not a complete typed record/);
  assert.match(pick({ roster: roster({ profiles: [profile('a', { modelClass: null }), profile('d')] }) }).held, /no modelClass/);
  const noId = { complete: true, steps: [{ step: 'implement', provider: 'claude', route: { mode: 'config-dir', reference: '/acct/a', accountId: null } }] };
  assert.match(pick({ entry: noId }).held, /no account id/);
  const noAccount = (id) => (id === 'd' ? [] : resolve(id));
  assert.match(pick({ resolve: noAccount }).held, /d has no single provable claude account/);
  assert.match(pick({ source: 'd' }).held, /none is listed after the source|no later allowed profile/);
});

// --- source custody (the pinned-engine case) ------------------------------------------------------------------------------
// The engine here is the Archon 0.17.1 stand-in (test/archon-stand-in.mjs, the same executable stand-in the other suites
// place), not the real binary: it answers a failed run's typed events and its checkout is a real git worktree of a real
// project with a bare origin, so the settlement it is held back from is hb's real one.

test('quota custody hold: through real settlement the checkout, index, run-branch tip and remote task-branch tip stay unchanged, even after a racing wake edit', () => {
  // Before the change (a team that did not opt in): the ordinary settlement of the same failed run delivers it to the
  // remote task branch. That is the write the hold has to keep from happening.
  const open = quotaProject({ failover: false });
  const plain = open.failedBuild();
  const before = open.snapshot(plain);
  const settled = open.hb('run', '--check', plain.run, '--as', 'claude:coord', '--json');
  const after = open.snapshot(plain);
  assert.equal(settled.out.recorded.delivery.outcome, 'pushed');
  assert.notEqual(after.origin, before.origin, 'without the opt-in the ordinary settlement moves the remote task branch');
  assert.equal(after.origin, plain.head);

  // After the change, with the opt-in: the observation claims custody and every settlement is held.
  const t = quotaProject({ failover: true });
  const run = t.failedBuild();
  const start = t.snapshot(run);
  const first = t.hb('run', '--check', run.run, '--as', 'claude:coord', '--json');
  assert.match(first.out.recorded.held, /held in hb custody after its quota stop \(failed:ev-q2\)/);
  assert.equal(first.out.recorded.delivery.outcome, 'pending');
  assert.deepEqual(t.snapshot(run), start, 'a held settlement leaves all four untouched');
  assert.equal(t.journal().filter((r) => r.run === run.run && r.verdict).length, 0, 'the verdict row waits too');
  assert.deepEqual(t.journal().find((r) => r.quotaCustody).quotaCustody, { occurrence: 'failed:ev-q2', state: 'held' });

  // A native wake that races the hold writes into the checkout: hb never commits, resets or stages over it.
  fs.writeFileSync(path.join(run.wt, 'src/dh-1/unsaved.txt'), 'edited again by a woken session\n');
  fs.writeFileSync(path.join(run.wt, 'src/dh-1/woken.txt'), 'new file from the wake\n');
  const raced = t.snapshot(run);
  assert.notDeepEqual(raced.files, start.files);
  for (let i = 0; i < 2; i += 1) t.hb('run', '--check', run.run, '--as', 'claude:coord', '--json');
  assert.deepEqual(t.snapshot(run), raced, 'repeated checks keep the racing edits exactly as they are');

  // Every other hb entry point refuses the source too, and none of them touches the snapshot.
  for (const args of [['--resume', run.run], ['--adopt', run.run], ['--answer', run.run]]) {
    const refused = t.hb('run', ...args, '--as', 'claude:coord');
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.match(refused.stderr, /custody/, args.join(' '));
  }
  assert.deepEqual(t.snapshot(run), raced);
});

// --- the handoff over a fake io (no engine): binding, holds and the durable chain ------------------------------------------

const WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck'];
const workflowProfile = (id, workflow, extra = {}) => profile(id, {
  efforts: { [workflow]: { implement: 'high' } }, models: { [workflow]: { implement: { provider: 'claude', model: 'm', effort: 'high' } } },
  variants: { [workflow]: 'h' }, ...extra,
});
const rosterFor = (workflow, ids = ['a', 'b', 'c', 'd'], failover = true) => ({ failover, profiles: ids.map((id) => workflowProfile(id, workflow, id === 'c' ? { modelClass: 'cheap' } : {})) });
const ROUTE_OF = { ...ROUTES, e: ROUTES.a, f: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/f', accountId: 'pool-6' }] };
const stopOf = (run, id, profileId) => ({ run, quotaStop: { schema: 1, run, occurrence: `failed:${id}`, state: 'failed', complete: true, profile: { id: profileId }, pause: null, steps: [{ step: 'implement', provider: 'claude', route: ROUTE_OF[profileId][0], eventId: id }] } });

// What the source recorded, per workflow, and what a faithful successor's start reads back as.
const SOURCE = {
  'hornbook-task': { task: 'DH-1', proof: { claimBaseline: 'claim-base', claimReceipt: 'claim-receipt', baseline: 'cut-1', taskBranch: 'hb/task/DH-1' } },
  'hornbook-groom': { task: 'DH-1', message: 'DH-1 groom notes: keep the cache out of scope' },
  'hornbook-adjudicate': { task: 'DH-1', subject: 'code', message: 'DH-1 code findings F1 F3' },
  'hornbook-recheck': { task: 'DH-1', subject: 'code', target: 'abc123', message: 'DH-1 code abc123' },
};
const bindingFor = (workflow, over = {}) => bindingOf({ workflow, ...SOURCE[workflow], ...over });

// One project's journal and inventory, shared by every observer and kept across a "restart". `crash` makes the next launch
// register its row and then die before the caller can bind it.
const store = () => ({ rows: [], inventory: [], events: [], locks: 0, n: 0, crash: false, source: 'src-0' });

function world(s, { workflow = 'hornbook-task', roster = rosterFor(workflow), profileId = 'a', run = 's.source', facts = {}, admit = () => null, revalidate = () => ({ problems: [] }), reserve, settle, mutate = (b) => b, noStart = async () => false, contains = () => true } = {}) {
  let tail = Promise.resolve();
  return {
    rows: () => s.rows.map((r) => ({ ...r })),
    append: (row) => { s.rows.push(row); s.events.push(row.quotaHandoff ? `row:${row.quotaHandoff.state}` : row.quotaCustody ? `custody:${row.quotaCustody.state}` : 'row'); },
    // The record lock serializes competing observers in one process.
    locked: (fn) => { const next = tail.then(fn, fn); tail = next.catch(() => {}); return next; },
    facts: () => ({ status: 'failed', pause: null, resumable: false, other: [], workflow, task: 'DH-1', profile: profileId, roster, release: 'r1', binding: bindingFor(workflow), ...facts }),
    resolve: (id) => { if (!ROUTE_OF[id]) throw new Error('no folder'); return ROUTE_OF[id]; }, realpath: (p) => p,
    admit: async () => { s.events.push('admit'); return admit(); },
    reserve: reserve ?? (() => { s.locks += 1; s.events.push('reserve'); return () => { s.locks -= 1; s.events.push('release'); }; }),
    revalidate: (f, choice) => { s.events.push('revalidate'); return revalidate(f, choice); },
    settle: settle ?? (async () => { s.events.push('settle'); return { preserved: true, head: 'preserved-head' }; }),
    contains, noStart,
    async launch({ profile: next, source }) {
      s.events.push('launch');
      s.n += 1;
      const id = `succ-${s.n}`;
      s.rows.push({ run: id, workflow, quotaSource: source, profile: next });
      s.inventory.push({ run: id, source, profile: next });
      if (s.crash) { s.crash = false; throw new Error('the supervisor died after spawning'); }
      return { run: id };
    },
    started: (id) => mutate({ ...bindingFor(workflow), ...(workflow === 'hornbook-task' && { baseline: 'cut-2' }) }, id),
  };
}
const seed = (s, ...rows) => s.rows.push(...rows);

test('quota custody hold: a run the handoff could not continue is not held; integration or a run with no launch profile keeps ordinary settlement', () => {
  const t = quotaProject({ failover: true });
  for (const variant of [{ profile: false }, { workflow: 'hornbook-integrate' }]) {
    const run = t.failedBuild(variant);
    const done = t.hb('run', '--check', run.run, '--as', 'claude:coord', '--json');
    assert.ok(!t.journal().some((r) => r.run === run.run && r.quotaCustody), `${JSON.stringify(variant)}: no custody claim is written`);
    assert.ok(!done.out?.recorded?.custody, `${JSON.stringify(variant)}: settlement is not deferred`);
  }
  // The unprofiled build settles as it always did: its verdict is recorded and its work delivered.
  const plain = t.failedBuild({ profile: false });
  const settled = t.hb('run', '--check', plain.run, '--as', 'claude:coord', '--json');
  assert.equal(settled.out.recorded.delivery.outcome, 'pushed');
  assert.ok(t.journal().some((r) => r.run === plain.run && r.verdict));
});

// The production launch of a groom: the source's own notes go to the successor, whichever route recorded the message.
for (const route of ['command-line', 'file']) {
  test(`quota handoff: a groom successor is launched with the source's notes (${route} route)`, async () => {
    const t = quotaProject({ failover: true });
    const run = t.failedBuild({ workflow: 'hornbook-groom' });
    const message = `DH-1\n${runInputLine(['focus on the public API'])}`;
    const detail = JSON.parse(fs.readFileSync(t.fixture, 'utf8'));
    if (route === 'file') {
      const sha = createHash('sha256').update(message).digest('hex');
      fs.writeFileSync(path.join(t.root, 'arch/artifacts/runs', run.run, 'message.md'), message);
      detail.user_message = `DH-1\nRun message: sha256 ${sha} at ${path.join(t.root, 'gone/hb-run-message-x/message.md')}`;
    } else detail.user_message = message;
    fs.writeFileSync(t.fixture, JSON.stringify(detail));
    const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
    Object.assign(process.env, { HB_HOME: t.env.HB_HOME, NODE_OPTIONS: t.env.NODE_OPTIONS });
    try {
      const calls = [];
      const io = handoffIo(t.p, run.run, { actor: 'claude:coord', launch: async (...args) => { calls.push(args); return { started: { run: 'x' } }; } });
      const facts = io.facts();
      assert.equal(facts.binding.kind, 'groom');
      await io.launch({ profile: 'second', source: { run: run.run } });
      assert.equal(calls[0][1], 'hornbook-groom');
      assert.equal(calls[0][2], 'focus on the public API', 'the successor gets the source notes, not an empty message');
      assert.equal(calls[0][3].task, 'DH-1');
      // The message hb builds for that launch is the source's own input line, so the binding digest agrees.
      assert.equal(`DH-1\n${runInputLine([calls[0][2]])}`, message);
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
}

test('quota handoff: each managed workflow starts one successor whose start matches the verified source binding', async () => {
  for (const workflow of WORKFLOWS) {
    const s = store();
    seed(s, stopOf('s.source', 'ev-1', 'a'));
    const done = await handoffQuota('s.source', world(s, { workflow }));
    assert.equal(done.state, 'started', `${workflow}: ${done.reason}`);
    assert.equal(done.profile, 'd', workflow);
    assert.equal(done.problems, undefined, workflow);
    assert.equal(s.inventory.length, 1, `${workflow}: one start`);
    assert.deepEqual(s.inventory[0].source, { run: 's.source', occurrence: 'failed:ev-1', intent: s.inventory[0].source.intent, tried: ['a'], exhausted: ['claude:pool-1', 'claude:path:/acct/a'] }, workflow);
    // Order: custody before everything, the proof and settlement before the intent, the intent before the launch.
    assert.deepEqual(s.events, ['custody:held', 'admit', 'reserve', 'revalidate', 'custody:proved', 'settle', 'row:intent', 'launch', 'row:started', 'release'], workflow);
    assert.equal(s.locks, 0, `${workflow}: the reservation is released`);
    const [one] = handoffsOf(s.rows, 's.source', 'failed:ev-1');
    assert.equal(one.state, 'started');
    assert.equal(one.successor, done.successor);
    assert.equal(launchesOf(s.rows, one.intent)[0].run, done.successor, 'the successor launch row carries the same intent');
    // The same call again finds the binding and starts nothing.
    const again = await handoffQuota('s.source', world(s, { workflow }));
    assert.equal(again.state, 'started');
    assert.equal(again.successor, done.successor);
    assert.equal(s.inventory.length, 1);
  }
});

test('quota handoff: the start is checked against the source binding, field by field, for each workflow', async () => {
  const wrong = {
    'hornbook-task': [{ claimReceipt: 'someone-elses' }, { claimBaseline: 'moved' }, { taskBranch: 'hb/task/DH-9' }, { task: 'DH-2' }],
    'hornbook-groom': [{ input: 'other notes' }, { task: 'DH-2' }],
    'hornbook-adjudicate': [{ subject: 'plan' }, { input: 'other findings' }],
    'hornbook-recheck': [{ subject: 'plan' }, { target: 'def456' }],
  };
  for (const workflow of WORKFLOWS) for (const change of wrong[workflow]) {
    const s = store();
    seed(s, stopOf('s.source', 'ev-1', 'a'));
    const done = await handoffQuota('s.source', world(s, { workflow, mutate: (b) => ({ ...b, ...change }) }));
    assert.equal(done.state, 'started', 'the successor exists and stays bound to the occurrence');
    assert.ok(done.problems?.length, `${workflow} ${JSON.stringify(change)}`);
    assert.match(done.reason, /does not match the source binding/);
  }
  // A build whose cut does not contain the preserved checkpoint is reported, with the head named.
  const s = store();
  seed(s, stopOf('s.source', 'ev-1', 'a'));
  const done = await handoffQuota('s.source', world(s, { contains: () => false }));
  assert.match(done.problems[0], /does not contain the preserved work preserved-head/);
  assert.deepEqual(verifyStart(bindingFor('hornbook-recheck'), bindingFor('hornbook-recheck')), []);
  assert.deepEqual(verifyStart(bindingFor('hornbook-recheck'), bindingFor('hornbook-groom')), ['workflow kind differs (recheck against groom)']);
});

test('quota handoff: a protected or unbound run is never continued automatically', async () => {
  const s = store();
  seed(s, stopOf('s.source', 'ev-1', 'a'));
  const done = await handoffQuota('s.source', world(s, { facts: { binding: null } }));
  assert.equal(done.state, 'held');
  assert.match(done.reason, /not continued automatically/);
  assert.equal(s.inventory.length, 0);
  assert.ok(!s.rows.some((r) => r.quotaCustody), 'a run that cannot be continued is not taken into custody either');
});

test('quota launch hold: zero successor starts when activation, the caller or the proof of eligibility does not allow one', async () => {
  const cases = {
    'the caller has no free slot or its typed admission was already consumed': { admit: () => 'the pump has no free hornbook-task slot' },
    'activation passed its run scan and holds the reservation': { reserve: () => { throw new Error('activation holds the project launch reservation'); } },
    'the active release switched while the successor was being proved': { revalidate: () => ({ problems: ['the active release changed from r1 to r2 (a pending or finished activation)'] }) },
    'the settlement did not preserve the work': { settle: async () => ({ held: 'the task branch delivery is refused (diverged)' }) },
    'failover is not opted in': { roster: rosterFor('hornbook-task', ['a', 'b', 'c', 'd'], false) },
    'the roster is unreadable': { roster: null },
    'the quota record is incomplete': { entryComplete: false },
    'another unresolved failure also blocks the run': { facts: { other: ['step review failed and the quota occurrence does not name it'] } },
    'the run is at a live pause': { facts: { status: 'paused', pause: { kind: 'quota' } } },
    'the failure is resumable': { facts: { resumable: true } },
    'the run is not failed': { facts: { status: 'cancelled' } },
  };
  for (const [name, { entryComplete = true, ...options }] of Object.entries(cases)) {
    const s = store();
    seed(s, stopOf('s.source', 'ev-1', 'a'));
    if (!entryComplete) s.rows[0].quotaStop.complete = false;
    const done = await handoffQuota('s.source', world(s, options));
    assert.equal(done.state, 'held', name);
    assert.equal(s.inventory.length, 0, `${name}: no successor starts`);
    assert.ok(!s.rows.some((r) => r.quotaHandoff?.state === 'intent'), `${name}: no launch intent is written`);
    assert.equal(s.locks, 0, `${name}: the reservation is released`);
  }
  // A held attempt is reported with its reason and can be retried once the cause is gone.
  const s = store();
  seed(s, stopOf('s.source', 'ev-1', 'a'));
  assert.equal((await handoffQuota('s.source', world(s, { admit: () => 'no slot' }))).state, 'held');
  assert.equal((await handoffQuota('s.source', world(s))).state, 'started');
});

test('quota launch hold: activation and a successor exclude each other on the project launch reservation', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'quota-lock-'));
  spawnSync('git', ['init', '-q', '-b', 'main', root], { windowsHide: true });
  const activating = takeActivationLock(root, 'host:activate');
  assert.throws(() => takeTaskLaunchLock(root, 'DH-1', 'claude:successor'), /launch|held|reserv|lock/i, 'a successor cannot reserve once activation holds the lock');
  activating();
  const successor = takeTaskLaunchLock(root, 'DH-1', 'claude:successor');
  assert.throws(() => takeActivationLock(root, 'host:activate'), /activation refused, nothing written/);
  successor();
  takeActivationLock(root, 'host:activate')();
});

test('quota reconciliation: two occurrences, competing observers and a restart between spawn and binding agree on one successor each', async () => {
  const s = store();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const options = (extra = {}) => ({ roster: rosterFor('hornbook-task', ids), ...extra });
  seed(s, stopOf('s.source', 'ev-1', 'a'));

  // The first spawn registers its row and the process dies before it can bind it: the occurrence is held, not retried.
  s.crash = true;
  const crashed = await handoffQuota('s.source', world(s, options()));
  assert.equal(crashed.state, 'held');
  assert.match(crashed.reason, /indeterminate/);
  assert.deepEqual(handoffsOf(s.rows, 's.source', 'failed:ev-1').map((h) => h.state), ['intent']);
  assert.equal(s.inventory.length, 1);

  // After a restart two observers race. Both see one launch row and bind the same successor; nothing starts a second.
  const [x, y] = await Promise.all([handoffQuota('s.source', world(s, options())), handoffQuota('s.source', world(s, options()))]);
  assert.equal(x.state, 'started');
  assert.equal(y.state, 'started');
  assert.equal(x.successor, 'succ-1');
  assert.equal(y.successor, 'succ-1');
  assert.equal(s.inventory.length, 1, 'the inventory holds one successor for the first occurrence');
  assert.deepEqual(handoffsOf(s.rows, 's.source', 'failed:ev-1').map((h) => [h.state, h.successor]), [['started', 'succ-1']]);

  // The successor stops on its own quota limit, on profile d. A new process reads the chain from the journal alone: the
  // tried profile a and the exhausted pool are carried, so profile e (which names pool-1 again) is skipped.
  seed(s, stopOf('succ-1', 'ev-2', 'd'));
  const next = await handoffQuota('succ-1', world(s, options({ profileId: 'd', run: 'succ-1' })));
  assert.equal(next.state, 'started', next.reason);
  assert.equal(next.profile, 'f');
  assert.equal(next.successor, 'succ-2');
  const second = s.inventory[1];
  assert.deepEqual(second.source.tried, ['a', 'd']);
  assert.deepEqual([...second.source.exhausted].sort(), ['claude:path:/acct/a', 'claude:path:/acct/d', 'claude:pool-1', 'claude:pool-4']);
  // The journal and the inventory agree: one started binding per occurrence, each naming the run the inventory holds.
  const bound = s.rows.filter((r) => r.quotaHandoff?.state === 'started').map((r) => [r.run, r.quotaHandoff.occurrence, r.quotaHandoff.successor]);
  assert.deepEqual(bound, [['s.source', 'failed:ev-1', 'succ-1'], ['succ-1', 'failed:ev-2', 'succ-2']]);
  assert.deepEqual(s.inventory.map((r) => r.run), bound.map(([, , successor]) => successor));

  // A third stop on f has nothing left: held with the reason, no start.
  seed(s, stopOf('succ-2', 'ev-3', 'f'));
  const last = await handoffQuota('succ-2', world(s, options({ profileId: 'f', run: 'succ-2' })));
  assert.equal(last.state, 'held');
  assert.match(last.reason, /no later allowed profile/);
  assert.equal(s.inventory.length, 2);
});

test('quota reconciliation: an intent whose launch is proved never to have started is retried once; an unproved one is never retried', async () => {
  const s = store();
  seed(s, stopOf('s.source', 'ev-1', 'a'));
  // The launch fails before any spawn: the attempt is a noStart hold and the next observer may try again.
  const refused = world(s);
  refused.launch = async () => { throw Object.assign(new Error('the launch was refused before it started'), { noStart: true }); };
  const first = await handoffQuota('s.source', refused);
  assert.equal(first.state, 'held');
  assert.equal(first.noStart, true);
  assert.equal(s.inventory.length, 0);
  assert.equal((await handoffQuota('s.source', world(s))).state, 'started');
  assert.equal(s.inventory.length, 1);

  // An indeterminate failure with no launch row: only a proved no-start releases the occurrence.
  const t = store();
  seed(t, stopOf('s.source', 'ev-1', 'a'));
  const unknown = world(t);
  unknown.launch = async () => { throw new Error('connection lost'); };
  assert.match((await handoffQuota('s.source', unknown)).reason, /indeterminate/);
  const waiting = await handoffQuota('s.source', world(t));
  assert.equal(waiting.state, 'held');
  assert.match(waiting.reason, /no automatic retry/);
  assert.equal(t.inventory.length, 0);
  const proven = await handoffQuota('s.source', world(t, { noStart: async () => true }));
  assert.equal(proven.state, 'started', proven.reason);
  assert.equal(t.inventory.length, 1);
});
