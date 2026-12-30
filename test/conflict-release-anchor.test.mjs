// DH-1701: a hornbook-conflict run on a task branch one release behind starts on the release origin/<integration> holds, and
// its provenance names that integration head. The host binds the run's release to that head instead of the run's baseline,
// the old task head, only when the head is a commit of the integration ref and, for a run that delivered a merge, that
// merge's second parent. Every other case, and every other workflow, keeps the baseline binding and its refusal.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import * as archonCalls from '../src/archon.mjs';
import * as verdictRecording from '../src/verdict-recording.mjs';
import { hostRelease } from '../src/host.mjs';
import { treeHash } from '../src/util.mjs';

const archon = { ...archonCalls, ...verdictRecording };

const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-anchor-'));
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }); fs.writeFileSync(path.join(project, f), text); };

// Two installed releases, each with its activation record; `activate` commits one as the checkout's release.
const actives = {};
for (const id of ['rel-A', 'rel-B']) {
  const dir = path.join(project, '.harness/releases', id);
  fs.mkdirSync(dir, { recursive: true });
  const content = treeHash(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, content, lockFingerprint: `lock-${id}`, skills: {}, gates: {} }));
  actives[id] = { release: id, content, lockFingerprint: `lock-${id}`, builder: { hostFingerprint: (id === 'rel-A' ? 'a' : 'b').repeat(64) } };
}
const activate = (id, message) => {
  write('.harness/active.json', JSON.stringify(actives[id]));
  write('.harness/ledger.json', JSON.stringify({ release: id, files: {}, preexisting: {}, reused: {} }));
  git('add', '-f', '.harness/active.json', '.harness/ledger.json');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
};
const work = (file, message) => { write(file, `${message}\n`); git('add', file); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };

// main: base (rel-A) -> integration head (rel-B) -> later. The task branch is cut at base and stays on rel-A; `side` holds a
// rel-B commit main never got. Each delivered head merges one of them into the task head.
git('init', '-q', '-b', 'main');
activate('rel-A', 'base');
git('checkout', '-q', '-b', 'side');
const offMain = activate('rel-B', 'rel-B off main');
git('checkout', '-q', 'main');
const integrationHead = activate('rel-B', 'activate rel-B');
const later = work('later.txt', 'main moves on');
git('update-ref', 'refs/remotes/origin/main', later);
git('checkout', '-q', '-b', 'task', `${integrationHead}~1`);
const baseline = work('task.txt', 'task work');
const merge = (other) => { git('checkout', '-q', '--detach', baseline); git('merge', '-q', '--no-ff', '--no-edit', other); return git('rev-parse', 'HEAD'); };
const merged = merge(integrationHead);
const mergedLater = merge(later);
const mergedOff = merge(offMain);
const integrationRef = 'refs/remotes/origin/main';
const provenance = (at, workflow = 'hornbook-conflict') => ({ workflow, baseline, release: 'rel-B', lockFingerprint: actives['rel-B'].lockFingerprint, builder: actives['rel-B'].builder, integrationHead: at });

test('a hornbook-conflict run is bound to the integration head it merged when that head is on origin/main and the merge\'s second parent', () => {
  const bound = hostRelease(project, { baseline, provenance: provenance(integrationHead), integrationRef, head: merged });
  assert.equal(bound.release.id, 'rel-B');
  assert.deepEqual(bound.builder, actives['rel-B'].builder);
  const started = archon.runRelease(project, provenance(integrationHead), baseline, { integrationRef, head: merged });
  assert.deepEqual(started.problems, []);
  assert.equal(started.id, 'rel-B');
  assert.equal(started.ledger.release, 'rel-B');
});

const refused = [
  ['a head origin/main does not hold', provenance(offMain), mergedOff],
  ['a delivered merge of another commit', provenance(integrationHead), mergedLater],
  ['a hornbook-task run', provenance(integrationHead, 'hornbook-task'), merged],
];

test('hostRelease keeps the baseline refusal for a head off origin/main, a merge of another commit, or a hornbook-task run', () => {
  for (const [name, record, head] of refused) {
    assert.throws(() => hostRelease(project, { baseline, provenance: record, integrationRef, head }), /run provenance differs from its baseline activation/, name);
  }
});

// runRelease is exported by this change; before it, these cases had no direct caller to test.
test('runRelease keeps the baseline refusal for the same cases', () => {
  for (const [name, record, head] of refused) {
    const started = archon.runRelease(project, record, baseline, { integrationRef, head });
    assert.equal(started.release, null, name);
    assert.match(started.problems.join('\n'), /provenance\.json names release rel-B but the run's baseline [0-9a-f]{12} holds rel-A/, name);
  }
});

// hb's own launch proof names the integration branch; the run branch tip is the delivered head, and a branch still at the
// baseline delivered nothing, so no head is passed then. Any other workflow gets no anchor facts.
test('conflictAnchor reads the integration ref from the launch proof and the head from the run branch', () => {
  const run = '11111111-2222-4333-8444-555555555555';
  const branch = 'hb/hornbook-conflict-1';
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run, workflow: 'hornbook-conflict', deliveryLaunch: { task: 'DH-6', branch, integration: 'main' } })}\n`);
  const detail = { workflow_name: 'hornbook-conflict', checkout_baseline: { commit: baseline } };
  git('update-ref', `refs/heads/${branch}`, merged);
  assert.deepEqual(archon.conflictAnchor(project, run, detail), { integrationRef, head: merged });
  git('update-ref', `refs/heads/${branch}`, baseline);
  assert.deepEqual(archon.conflictAnchor(project, run, detail), { integrationRef });
  assert.deepEqual(archon.conflictAnchor(project, run, { ...detail, workflow_name: 'hornbook-task' }), {});
});
