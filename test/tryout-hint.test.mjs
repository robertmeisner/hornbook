// DH-3070: after a passed build, one line tells the coordinator of a large or sensitive change that a tryout can pay.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task, tmp } from './backlog-helpers.mjs';
import { deliverProject, GATES, writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { hbHere } from './hb-here.mjs';
import { deliver } from '../src/deliver.mjs';
import { hostPath } from '../src/host.mjs';
import { loadManifest } from '../src/manifest.mjs';

const AT = 'claude:coord';
const HINT = /hb run hornbook-tryout --task DH-1 --as claude:coord/;
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const sensitive = (project, paths) => writeJson(path.join(project, 'hornbook.json'), { tryout: { paths } });
// The journal line and the list a passed tryout of `head` leaves.
function triedOut(project, journal, head) {
  const artifacts = path.join(project, '..', `tried-${head.slice(0, 7)}`);
  writeJson(path.join(artifacts, 'proposal.json'), { task: 'DH-1', head });
  const row = { run: 'tryout-1', workflow: 'hornbook-tryout', verdict: 'passed', artifacts };
  if (journal) fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  return row;
}

// Every case once: what is different about it, and whether the line is shown.
const CASES = [
  ['a small ordinary change', { size: 'S' }, false],
  ['a large task', { size: 'L' }, true],
  ['a very large task', { size: 'XL' }, true],
  ['a small change to a path the project names', { size: 'S', paths: ['docs/', 'src/dh-1'] }, true],
  ['a small change that moves a file out of a path the project names', { size: 'S', paths: ['pay/'] }, true],
  ['a small change beside a path the project names', { size: 'S', paths: ['src/dh'] }, false],
  ['a large task whose head was tried out', { size: 'L', tried: 'head' }, false],
  ['a large task that was tried out at an older head', { size: 'L', tried: 'base' }, true],
];

test('hb deliver names the tryout before the landing for a large or sensitive change, and its answer stays the same', async () => {
  const project = tmp();
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'tester');
  git(project, 'config', 'user.email', 'tester@example.com');
  fs.mkdirSync(path.join(project, 'pay'));
  fs.writeFileSync(path.join(project, 'pay/a.txt'), 'a\n');
  git(project, 'add', 'pay');
  git(project, 'commit', '-qm', 'start');
  const base = git(project, 'rev-parse', 'HEAD');
  git(project, 'update-ref', 'refs/remotes/origin/main', base);
  // The change only moves the file, so Git reports a rename.
  fs.mkdirSync(path.join(project, 'src/dh-1'), { recursive: true });
  git(project, 'mv', 'pay/a.txt', 'src/dh-1/a.txt');
  git(project, 'commit', '-qm', 'the change');
  const head = git(project, 'rev-parse', 'HEAD');

  const call = async ({ size, paths = [], tried }) => {
    sensitive(project, paths);
    const said = [];
    const built = { stage: 'IMPLEMENTING' };
    const result = await deliver(project, 'DH-1', AT, {
      admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {},
      task: (_project, args) => (args[0] === 'show'
        ? { ledger: 'l', version: 'v', meta: { coordinator: AT, po: 'human:po', owner: 'human:owner' }, size: { class: size }, sections: { description: '', scope: '', excluded: '', acceptance: '- [ ] #1 a' } }
        : args[0] === 'history' ? { ledger: 'l', history: [] }
          : { ledger: 'l', version: 'v', stage: built.stage, claim: { actor: { id: AT } }, open: { task: [], code: [] }, children: [], gates: [], batchBaseline: base, reviewedHead: head }),
      runs: () => ({ runs: [], total: 0 }), readJournals: () => [], continuation: () => null, refreshRefs: () => ({ ok: true }),
      journal: () => (tried ? [triedOut(project, null, tried === 'head' ? head : base)] : []), saySource: (line) => said.push(line),
      launch: async () => { built.stage = 'VERIFY'; return { run: 'build-1', status: 'completed', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } }; },
    });
    return { said: said.filter((l) => /tryout/.test(l)), result };
  };
  let plain;
  for (const [name, given, shown] of CASES) {
    const { said, result } = await call(given);
    plain ??= result;
    assert.equal(result.outcome, 'admission-required', `${name}: ${JSON.stringify(result)}`);
    assert.deepEqual(result, plain, name);
    assert.equal(said.length, shown ? 1 : 0, `${name}: ${said}`);
    if (shown) assert.match(said[0], HINT, name);
  }
});

test('a recorded hb run says the same line, with the same exit code and the same --json answer', async () => {
  const { project: p, root, home, lockFingerprint, builder } = deliverProject();
  const run = '30700000-0000-4000-8000-000000000002';
  const from = git(p, 'rev-parse', 'origin/hb/task/DH-1');
  const wt = path.join(root, 'wt');
  const branch = 'hb/hornbook-task-1';
  git(p, 'worktree', 'add', '-q', '--detach', wt, from);
  fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/dh-1/a.txt'), 'a\n');
  git(wt, 'add', 'src');
  git(wt, 'commit', '-qm', 'the change');
  const head = git(wt, 'rev-parse', 'HEAD');
  git(p, 'branch', branch, head);
  const journal = path.join(p, '.harness/runs.jsonl');
  fs.appendFileSync(journal, `${JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch } })}\n`);
  const art = path.join(root, 'arch/artifacts/runs', run);
  writeJson(path.join(art, 'provenance.json'), { branch, task: 'Backlog task DH-1 (version x): Task', release: 'test', lockFingerprint, builder, baseline: from });
  writeJson(path.join(art, 'reviews/1.json'), { n: 1, head, tree: git(wt, 'rev-parse', 'HEAD^{tree}'), verdict: 'approve', findings: [] });
  const detail = path.join(root, 'detail.json');
  const attempt = { id: 'attempt-1' };
  const event = (event_type, data = {}) => ({ workflow_run_id: run, event_type, step_name: 'review-r1', data: { attempt, ...data } });
  writeJson(detail, { workflow_name: 'hornbook-task', status: 'completed', user_message: 'Backlog task DH-1 (version x): Task', working_path: wt, checkout_baseline: { commit: from },
    transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [], events: [event('node_started'), event('node_completed', { node_output: '{"verdict":"approve"}' })],
    nodes: [...GATES.map((nodeId) => ({ nodeId, state: 'completed' })), { nodeId: 'review-r1', state: 'completed', outputPreview: '{"verdict":"approve"}', execution: { attempt, binding: { sessionOrigin: 'fresh' } } }] });
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, detail);
  const env = { HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const check = (opts = {}) => hbHere(hostPath(builder, { HB_HOME: home }), { project: p, cwd: process.cwd(), env, opts: { check: run, as: AT, ...opts } });
  const hints = (r) => r.stderr.split('\n').filter((l) => HINT.test(l));

  const recorded = await check();
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'VERIFY');
  assert.deepEqual(hints(recorded), [], 'a small ordinary change shows none');
  const ordinary = { text: await check(), json: await check({ json: true }) };
  const same = async (name, count) => {
    const text = await check(), json = await check({ json: true });
    assert.equal(hints(text).length, count, `${name}: ${text.stderr}`);
    assert.deepEqual([text.status, text.stdout, json.status, json.stdout], [ordinary.text.status, ordinary.text.stdout, ordinary.json.status, ordinary.json.stdout], name);
  };
  sensitive(p, ['src/dh-1/']);
  await same('a sensitive path', 1);
  sensitive(p, []);
  task(p, ['paths', 'DH-1', ...Array.from({ length: 9 }, (_, i) => `src/dh-1/${i}.txt`)], { as: AT });
  await same('a large task', 1);
  triedOut(p, journal, head);
  await same('a head already tried out', 0);
});

test('tryout.paths is a list of paths, and any other form is refused by name', () => {
  const dir = tmp();
  const load = (tryout) => { writeJson(path.join(dir, 'hornbook.json'), { name: 'shop', version: '1.0.0', components: {}, tryout }); return loadManifest(dir); };
  assert.deepEqual(load({ paths: ['src/pay/'] }).tryout, { paths: ['src/pay/'] });
  for (const bad of [null, ['src/'], { paths: 'src/' }, { paths: [''] }, { path: ['src/'] }, { paths: [], when: 'always' }]) assert.throws(() => load(bad), /tryout must be/, JSON.stringify(bad));
});
