// DH-40 property test: random receipt sequences through the same derivation and regression guard the task script uses.
// Set HB_PROP_SEED to replay or explore other seeds; a failure names the seed, the sequence and its steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, clone, commitOnTaskBranch, fixtures, git, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { buildModel, countedReceipts, deriveTask, guardInput, stageGuard } from '../components/backlog/lib/state.mjs';

const SEED = Number(process.env.HB_PROP_SEED ?? 4040);
const SEQUENCES = 500;
const STEPS = 40;
const REOPEN = { reject: 'owner reject', scope: 'scope-change', edit: 'new task version', release: 'unfinished release' };

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const ACTORS = {
  'human:robert': { kind: 'human', host: 'human', session: 's-po' }, 'claude:coord': { kind: 'agent', host: 'claude', session: 's-coord' },
  'claude:reviewer': { kind: 'agent', host: 'claude', session: 's-rev' }, 'codex:w1': { kind: 'agent', host: 'codex', session: 's-w1' },
};

function taskText(id, { description, question }) {
  const meta = { id, title: id, status: 'REFINING', created_date: '2026-01-01', labels: [], dependencies: id === 'DH-2' ? ['DH-1'] : [], ordinal: Number(id.slice(3)),
    po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', paths: [`src/${id}`], permissions: 'none' };
  const item = (text) => [{ checked: false, text }];
  return renderTask(meta, { description, scope: 'The change.', excluded: 'Nothing else.', acceptance: item('It works'), dod: item('Tests pass'), plan: '1. Build it',
    questions: question ? '- [ ] material: is this right?' : '' });
}

// One sequence: the ledger as files plus an explicit order map, grown one write at a time.
function sequence(rand, label) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const files = new Map();
  const order = new Map();
  const content = { 'DH-1': { description: 'Do DH-1.', question: false }, 'DH-2': { description: 'Do DH-2.', question: false } };
  let n = 0;
  const steps = [];
  const stats = { done: false, finished: false, refused: false };
  const receipt = (taskId, type, actor, fields) => {
    const at = new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    const name = `receipts/${taskId}/${String(n).padStart(4, '0')}-${type}.json`;
    const data = { task: taskId, type, at, actor: { id: actor, model: 'm', ...ACTORS[actor] }, role: 'r', harness: { release: 't', scriptHash: 'x' }, ...fields };
    return [name, `${JSON.stringify(data)}\n`];
  };
  const model = (f = files) => buildModel(f, order);
  // A model is rebuilt for every try, so one memo per model makes its repeated reads of the same derivation free.
  const memos = new WeakMap();
  const derive = (m, id) => {
    let memo = memos.get(m);
    if (!memo) memos.set(m, (memo = new Map()));
    return deriveTask(m, id, { repo: null, memo });
  };
  const commit = (changes) => { for (const [f, c] of changes) { files.set(f, c); if (f.startsWith('receipts/')) order.set(f, { index: n++, commit: null }); } };

  for (const id of ['DH-1', 'DH-2']) {
    const text = taskText(id, content[id]);
    commit([[`tasks/${id}.md`, text], receipt(id, 'draft', 'claude:coord', { taskVersion: taskVersion(parseTask(text)) })]);
  }

  // The next receipt the task needs, read from its first failing gate, or a disruptive write.
  function plan(m, id) {
    const d = derive(m, id);
    const t = m.tasks.get(id);
    const valid = countedReceipts(m, id).valid;
    const failing = d.gates.find((g) => !g.ok);
    const why = failing?.reasons.join('; ') ?? '';
    const V = t.version;
    const lastVerify = valid.filter((r) => r.type === 'verify').at(-1);
    const needed = () => {
      if (!failing) return null;
      if (failing.into === 'READY') {
        if (/material question/.test(why)) return ['edit', { question: false }];
        if (/no grill/.test(why)) return ['grill', []];
        if (/no draft receipt for the current version/.test(why)) return ['draft'];
        if (/no recheck/.test(why)) return ['recheck'];
        if (/unadjudicated/.test(why)) return ['adjudicate', 'task', d.open.task];
        return ['approve'];
      }
      if (failing.into === 'IMPLEMENTING') {
        if (/dependency/.test(why)) return rand() < 0.3 ? ['override'] : null;
        if (/another version/.test(why)) return d.claim ? ['release'] : ['claim'];
        return d.claim ? null : ['claim'];
      }
      if (failing.into === 'REVIEW') return ['run'];
      if (failing.into === 'VERIFY') return /unadjudicated/.test(why) ? ['adjudicate', 'code', d.open.code] : ['review', []];
      if (failing.into === 'ACCEPTANCE') return ['verify'];
      return ['accept', 'human:robert'];
    };
    const disruptive = [['release'], ['release'], ['reject', pick(['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'])], ['scope'],
      ['accept', 'claude:coord'], ['verify'], ['review', [{ id: 'B1', severity: 'blocker', text: 'broken' }]], ['edit', { description: `Do ${id} v${n}.` }],
      ['edit', { question: true }], ['run'], ['grill', [{ id: 'G1', severity: 'should', text: 'tighten' }]], ['decline']];
    const action = (rand() < 0.7 && needed()) || pick(disruptive);
    const [kind, arg, extra] = action;
    const baseline = valid.find((r) => r.type === 'claim')?.baseline ?? `b${n}`;
    switch (kind) {
      case 'grill': return [kind, [receipt(id, 'grill', 'claude:reviewer', { taskVersion: V, findings: arg })]];
      case 'draft': return [kind, [receipt(id, 'draft', 'claude:coord', { taskVersion: V })]];
      case 'recheck': return [kind, [receipt(id, 'recheck', 'claude:reviewer', { subject: 'task', taskVersion: V, findings: [] })]];
      case 'adjudicate': return [kind, [receipt(id, 'adjudication', 'claude:coord', { subject: arg, dispositions: extra.map((e) => ({ receipt: e.receipt, finding: e.finding, disposition: pick(['accepted', 'rejected']) })) })]];
      case 'approve': return [kind, [receipt(id, 'po-decision', 'human:robert', { outcome: 'approve', taskVersion: V, channel: 'c' })]];
      case 'decline': return [kind, [receipt(id, 'po-decision', 'human:robert', { outcome: 'decline', taskVersion: V, channel: 'c' })]];
      case 'override': return [kind, [receipt(id, 'dependency-override', 'claude:coord', { dependency: 'DH-1', reason: 'r' })]];
      case 'claim': return [kind, [receipt(id, 'claim', 'codex:w1', { taskVersion: V, branch: `hb/task/${id}`, baseline: rand() < 0.3 ? `b${n}` : baseline, paths: [] })]];
      case 'run': return [kind, [receipt(id, 'run', 'codex:w1', { run: `r${n}`, head: `h${n}`, verdict: 'pass', claimant: 'codex:w1' })]];
      case 'review': return [kind, [receipt(id, 'review', 'claude:reviewer', { base: d.batchBaseline ?? 'b0', head: d.inputs.taskBranch ?? 'h0', findings: arg })]];
      case 'verify': return [kind, [receipt(id, 'verify', 'claude:coord', { integrated: 'i', integration: 'main', range: { base: 'b', head: 'i' }, reviewedHead: d.reviewedHead ?? 'h0', checks: [] })]];
      // The commands refuse these without a verify or a claim; the generator does too.
      case 'accept': return lastVerify ? [`accept:${arg}`, [receipt(id, 'owner-decision', arg, { outcome: 'accept', verify: lastVerify.file, channel: 'c' })]] : null;
      case 'release': return d.claim ? [kind, [receipt(id, 'release', 'claude:coord', { reason: 'r', released: d.claim.actor.id })]] : null;
      case 'reject': return [kind, [receipt(id, 'owner-decision', 'human:robert', { outcome: 'reject', returnTo: arg, channel: 'c' })]];
      case 'scope': return [kind, [receipt(id, 'scope-change', 'human:robert', { reason: 'r' })]];
      case 'edit': {
        content[id] = { ...content[id], ...arg };
        const text = taskText(id, content[id]);
        const version = taskVersion(parseTask(text));
        // save records a draft when the version changes.
        return [kind, [[`tasks/${id}.md`, text], ...(version !== V ? [receipt(id, 'draft', 'claude:coord', { taskVersion: version })] : [])]];
      }
      default: throw new Error(kind);
    }
  }

  const passed = (d) => d.gates.filter((g, i) => d.gates.slice(0, i + 1).every((x) => x.ok)).map((g) => g.into);
  // The model committed at the end of a step is the next step's model, so build each ledger once.
  let current = model();
  for (let s = 0; s < STEPS; s++) {
    const before = current;
    const id = rand() < 0.65 ? 'DH-1' : 'DH-2';
    const saved = structuredClone(content);
    const p = plan(before, id);
    if (!p) continue;
    const [kind, changes] = p;
    const next = new Map(files);
    for (const [f, c] of changes) next.set(f, c);
    for (const [f] of changes) if (f.startsWith('receipts/')) order.set(f, { index: n + changes.findIndex(([x]) => x === f), commit: null });
    const after = model(next);
    const input = guardInput(before, after, new Map(changes), derive);
    const guard = stageGuard(input);
    const step = { task: id, kind, files: changes.map(([f]) => f), stages: guard.changes, refused: guard.refused.length > 0 };
    steps.push(step);
    const fail = (msg) => { throw new Error(`${msg}\nseed ${SEED}, sequence ${label}, step ${s}\n${JSON.stringify(steps, null, 1)}`); };
    // Every task outside the compared set keeps its stage.
    for (const t of ['DH-1', 'DH-2']) if (!input.ids.has(t) && derive(before, t).stage !== derive(after, t).stage) fail(`${t} changed stage but was not compared`);
    if (guard.refused.length) {
      stats.refused = true;
      for (const f of changes.map(([x]) => x)) order.delete(f);
      Object.assign(content, saved);
      continue;
    }
    commit(changes);
    current = after;
    // DONE is left only by an explicit reopen made in this write (or a reopened dependency).
    for (const c of guard.changes) {
      if (c.from !== 'DONE') continue;
      const own = c.task === id && REOPEN[kind] === c.reason;
      if (!own && c.reason !== 'dependency reopened') fail(`${c.task} left DONE for ${c.to} with reason ${c.reason} on a ${kind}`);
      if (c.reason === 'dependency reopened' && !guard.changes.some((x) => x.task === 'DH-1' && x.reason && x.reason !== 'dependency reopened')) fail('dependency reopened without a reopened dependency');
    }
    // A finished release keeps the stage and every gate that passed.
    if (kind === 'release' && countedReceipts(after, id).finished.has(changes[0][0])) {
      stats.finished = true;
      const [x, y] = [derive(before, id), derive(after, id)];
      if (x.stage !== y.stage || JSON.stringify(passed(x)) !== JSON.stringify(passed(y))) fail(`finished release changed ${id}: ${x.stage} -> ${y.stage}`);
    }
    if (['DH-1', 'DH-2'].some((t) => derive(after, t).stage === 'DONE')) stats.done = true;
  }

  // The same ledger in any clone: file order, `at` values and refs do not change the result.
  const summary = (m) => ['DH-1', 'DH-2'].map((t) => ({ d: derive(m, t), finished: [...countedReceipts(m, t).finished].sort() }))
    .map(({ d, finished }) => JSON.stringify({ stage: d.stage, gates: d.gates, claim: d.claim, released: d.released, finished }));
  const classes = (m) => ['DH-1', 'DH-2'].map((t) => [...countedReceipts(m, t).finished].sort().join());
  const base = summary(model());
  const shuffled = new Map([...files].sort(() => rand() - 0.5));
  const retimed = new Map([...files].map(([f, c]) => [f, f.startsWith('receipts/') ? `${JSON.stringify({ ...JSON.parse(c), at: new Date(Date.UTC(2020, 0, 1) + Math.floor(rand() * 1e10)).toISOString() })}\n` : c]));
  const fail = (msg) => { throw new Error(`${msg}\nseed ${SEED}, sequence ${label}\n${JSON.stringify(steps, null, 1)}`); };
  if (JSON.stringify(summary(model(shuffled))) !== JSON.stringify(base)) fail('derivation depends on file order');
  // `at` values feed only claim summaries, not stages, gates or release classes.
  const strip = (rows) => rows.map((r) => { const o = JSON.parse(r); delete o.claim; delete o.released; return JSON.stringify(o); });
  if (JSON.stringify(strip(summary(model(retimed)))) !== JSON.stringify(strip(base))) fail('derivation depends on at fields');
  const withRefs = model();
  withRefs.refs = new Map(['refs/remotes/origin/hb/task/DH-1', 'refs/remotes/origin/hb/task/DH-2', 'refs/remotes/origin/main'].map((r) => [r, `x${Math.floor(rand() * 1e6)}`]));
  if (JSON.stringify(classes(withRefs)) !== JSON.stringify(classes(model()))) fail('release classification depends on refs');
  return stats;
}

test(`random receipt sequences keep progress (seed ${SEED})`, () => {
  const rand = mulberry32(SEED);
  const totals = { done: 0, finished: 0, refused: 0 };
  for (let i = 0; i < SEQUENCES; i++) {
    const stats = sequence(rand, i);
    for (const k of Object.keys(totals)) totals[k] += stats[k] ? 1 : 0;
  }
  if (process.env.HB_PROP_DEBUG) console.log(JSON.stringify(totals));
  assert.ok(totals.done >= SEQUENCES * 0.2, `only ${totals.done} sequences reached DONE (seed ${SEED})`);
  assert.ok(totals.finished >= SEQUENCES * 0.1, `only ${totals.finished} sequences had a finished release (seed ${SEED})`);
  assert.ok(totals.refused >= SEQUENCES * 0.1, `only ${totals.refused} sequences had a refused write (seed ${SEED})`);
});

test('a folded front-matter block may contain colons, as existing ledger tasks do', () => {
  // 0.12.62 dropped seven ledger tasks whose "environment: >-" block contained "machine: the worktree" (2026-11-08)
  const task = parseTask("---\nid: DH-9\ntitle: Example\nenvironment: >-\n  dev-harness on a Windows machine: the implementer's worktree with\n  Node 24 and git; stub runs under ~/.dev-harness/test-tmp\nstatus: DONE\n---\n");
  assert.equal(task.meta.environment, "dev-harness on a Windows machine: the implementer's worktree with Node 24 and git; stub runs under ~/.dev-harness/test-tmp");
  assert.equal(task.meta.status, 'DONE');
});

test('a rejected review with an accepted finding can be reviewed and accepted again', () => {
  const build = () => {
    const fixture = fixtures.claimed(), { project } = fixture, dir = tmp();
    const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    const head = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'review.json', { base, head, findings: [{ id: 'B1', severity: 'blocker', text: 'repair' }] })], { as: 'claude:reviewer' });
    const review = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'decision.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'B1', disposition: 'accepted' }] })], { as: 'claude:coord' });
    task(project, ['reject', 'DH-1', '--to', 'REVIEW', '--reason', 'review again', '--channel', 'test'], { as: 'human:robert' });
    return { ...fixture, base, review };
  };
  const recover = (project, base, review, head, cli) => {
    const dir = tmp();
    const attempted = [];
    for (const [type, data] of [['recheck', { subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'B1', result: 'resolved' }] }], ['review', { base, head, findings: [] }]]) {
      try { task(project, ['record', 'DH-1', type, '--file', writeJsonFile(dir, `${type}.json`, data)], { as: 'claude:reviewer', cli }); attempted.push({ type, result: 'ok' }); }
      catch (error) { attempted.push({ type, result: error.message }); }
    }
    const state = task(project, ['status', 'DH-1', '--json']);
    assert.equal(state.stage, 'VERIFY', JSON.stringify({ history: task(project, ['history', '--task', 'DH-1', '--json']).history, state, attempted }));
  };
  const broken = snapshot('rejected review recovery', build);
  const script = path.join(broken.project, '.harness/bin/commands/grooming.mjs');
  const source = fs.readFileSync(script, 'utf8');
  assert.ok(source.includes('const [id, type] = opts._;'));
  fs.writeFileSync(script, source.replace('const [id, type] = opts._;', "const [id, type] = opts._; if (type === 'review') throw new Error('review route removed by fixture');"));
  const brokenHead = commitOnTaskBranch(broken.project, 'DH-1');
  assert.throws(() => recover(broken.project, broken.base, broken.review, brokenHead, true), /history.*state.*attempted.*review route removed by fixture/s);
  const { project, base, review } = snapshot('rejected review recovery', build);
  const dir = tmp();
  const status = () => task(project, ['status', 'DH-1', '--json']);
  const head = commitOnTaskBranch(project, 'DH-1');
  recover(project, base, review, head, false);
  assert.equal(status().stage, 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
  git(project, 'commit', '-qm', 'integrate');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(dir, 'verify.json', { integrated, integration: 'main', range: { base, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
});

test('scope change discards coverage for an invalidated finding', () => {
  const { project } = fixtures.claimed();
  const dir = tmp();
  const status = () => task(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  const before = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'scope-review.json', { base, head: before, findings: [{ id: 'B1', severity: 'blocker', text: 'repair' }] })], { as: 'claude:reviewer' });
  const review = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'scope-decision.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'B1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(dir, 'scope-coverage.json', { subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'B1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.equal(status().stage, 'VERIFY');
  task(project, ['scope-change', 'DH-1', '--reason', 'changed', '--channel', 'test'], { as: 'human:robert' });
  task(project, ['ready', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const nextBase = status().batchBaseline;
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(dir, 'stale-coverage.json', { subject: 'code', head, findings: [], coverage: [{ receipt: review, finding: 'B1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'scope-new-review.json', { base: nextBase, head, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(status().stage, 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
  git(project, 'commit', '-qm', 'integrate scope');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(dir, 'scope-verify.json', { integrated, integration: 'main', range: { base: nextBase, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
});

test('blocked run and recheck without a range leave a route to DONE', () => {
  const original = fixtures.claimed();
  const dir = tmp();
  const remote = path.join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(original.project, 'push', '-q', remote, 'refs/remotes/origin/main:refs/heads/main', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
  const project = clone(dir, remote, 'project');
  const status = () => task(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  assert.equal(git(project, 'ls-remote', '--heads', 'origin', 'hb/task/DH-1'), '');
  assert.equal(git(project, 'branch', '-r', '--list', 'origin/hb/task/DH-1'), '');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(dir, 'blocked.json', { run: 'blocked', head: base, verdict: 'blocked', claimant: 'codex:w1' })], { as: 'codex:w1' });
  assert.equal(git(project, 'ls-remote', '--heads', 'origin', 'hb/task/DH-1'), '');
  assert.equal(git(project, 'branch', '-r', '--list', 'origin/hb/task/DH-1'), '');
  git(project, 'push', '-q', 'origin', `${base}:refs/heads/hb/task/DH-1`);
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'blocked-review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(dir, 'no-range.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(status().stage, 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
  git(project, 'commit', '-qm', 'integrate blocked run');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(dir, 'blocked-verify.json', { integrated, integration: 'main', range: { base, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
});


test('rejection to REFINING can be delivered again', () => {
  const { project } = fixtures.claimed();
  const dir = tmp();
  advance(project, 'DH-1', 'DONE');
  task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'start again', '--channel', 'test'], { as: 'human:robert' });
  task(project, ['record', 'DH-1', 'draft', '--file', writeJsonFile(dir, 'draft.json', {})], { as: 'claude:coord' });
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'grill.json', { findings: [] })], { as: 'claude:reviewer' });
  task(project, ['ready', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  commitOnTaskBranch(project, 'DH-1', 'src/reopened.txt');
  advance(project, 'DH-1', 'VERIFY');
  const before = task(project, ['status', 'DH-1', '--json']);
  const head = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  git(project, 'checkout', '-q', 'main');
  git(project, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
  git(project, 'commit', '-qm', 'integrate again');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(dir, 'v.json', { integrated, integration: 'main', range: { base: before.batchBaseline, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
  const after = task(project, ['status', 'DH-1', '--json']);
  assert.equal(after.stage, 'ACCEPTANCE', JSON.stringify(after.gates));
  task(project, ['accept', 'DH-1', '--channel', 'test'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'DONE');
});
