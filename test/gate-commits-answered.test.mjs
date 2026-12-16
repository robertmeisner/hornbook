// DH-1711: a merge of the integration branch that hb run --answer recorded in answered-merges.json passes the commits
// gate; an unlisted merge, a listed merge of another branch and a branch with no commit of its own still fail.
// Offline: the integration ref is made with update-ref, never a remote.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// HB_GATE points the same cases at another gate file, such as a copy of the baseline, to show the change.
const GATE = process.env.HB_GATE ?? path.join(root, 'components/workflows/.shared/gate.mjs');
const INTEGRATION = 'main';
const REF = `origin/${INTEGRATION}`;

function gitIn(dir, ...a) {
  const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// start -> origin/main one commit ahead; a side branch off start that is not on origin/main. Built once; each case copies it.
function build() {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'hb-answered-build-'));
  const commit = (file) => { fs.writeFileSync(path.join(repo, file), `${file}\n`); gitIn(repo, 'add', '-A'); gitIn(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', file); return gitIn(repo, 'rev-parse', 'HEAD'); };
  gitIn(repo, 'init', '-q', '-b', 'task');
  const start = commit('start.txt');
  const integration = commit('integration.txt');
  gitIn(repo, 'update-ref', `refs/remotes/${REF}`, integration);
  gitIn(repo, 'checkout', '-q', '-b', 'side', start);
  const side = commit('side.txt');
  gitIn(repo, 'checkout', '-q', '-B', 'task', start);
  return { repo, start, integration, side };
}
const template = build();

const mkRepo = () => {
  const repo = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-answered-')), 'repo');
  fs.cpSync(template.repo, repo, { recursive: true });
  const git = (...a) => gitIn(repo, ...a);
  const commit = (file) => { fs.writeFileSync(path.join(repo, file), `${file}\n`); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', file); return git('rev-parse', 'HEAD'); };
  const merge = (what) => { git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', `merge ${what}`, what); return git('rev-parse', 'HEAD'); };
  // The run folder: provenance.json names the start commit; `listed` goes into answered-merges.json when given.
  const gate = (listed) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-answered-run-'));
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ workflow: 'hornbook-task', baseline: template.start }));
    if (listed) fs.writeFileSync(path.join(dir, 'answered-merges.json'), JSON.stringify({ merges: listed }));
    const env = { ...process.env, HB_INTEGRATION_BRANCH: INTEGRATION };
    delete env.HB_WORKFLOW_REFS;
    return spawnSync(process.execPath, [GATE, 'commits', dir], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  };
  return { git, commit, merge, gate };
};
const short = (sha) => sha.slice(0, 7);

test('a recorded integration merge passes', () => {
  const r = mkRepo();
  r.commit('before.txt');
  const merge = r.merge(REF);
  r.commit('after.txt');
  const res = r.gate([{ merge, theirs: template.integration }]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^2 commit\(s\) of the run's own since the run started at /m);
});

test('an unlisted merge or a listed merge of another branch is refused', () => {
  const unlisted = mkRepo();
  unlisted.commit('before.txt');
  const listed = unlisted.merge(REF);
  unlisted.commit('after.txt');
  const extra = unlisted.merge('side');
  const a = unlisted.gate([{ merge: listed, theirs: template.integration }]);
  assert.equal(a.status, 1, a.stdout);
  assert.match(a.stderr, new RegExp(`merge commit ${short(extra)}`));

  const other = mkRepo();
  other.commit('before.txt');
  const sideMerge = other.merge('side');
  other.commit('after.txt');
  const b = other.gate([{ merge: sideMerge, theirs: template.side }]);
  assert.equal(b.status, 1, b.stdout);
  assert.match(b.stderr, new RegExp(`merge commit ${short(sideMerge)}`));
});

test('a listed merge with no run commit of its own is refused', () => {
  const r = mkRepo();
  const merge = r.merge(REF);
  const res = r.gate([{ merge, theirs: template.integration }]);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, new RegExp(`holds no commit of its own since the start commit ${short(template.start)}`));
});

test('an answered-merges.json without the merges list is refused, naming the file', () => {
  const r = mkRepo();
  r.commit('before.txt');
  const merge = r.merge(REF);
  const res = r.gate({ merge });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /answered-merges\.json/);
});

// DH-2263: a run answered with hb run --answer that later runs without HB_INTEGRATION_BRANCH was continued by another
// process (an Archon console); the gate says so and names the route. The artifacts folder is named by the run id.
const RUN_ID = '0f3c1d2e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const unsetGate = (answerRun) => {
  const r = mkRepo();
  r.commit('work.txt');
  const dir = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-answered-run-')), RUN_ID);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ workflow: 'hornbook-task', baseline: template.start }));
  fs.writeFileSync(path.join(dir, 'run-input.json'), JSON.stringify([`Coordinator answer for run ${answerRun}: coordinator: pick one -> criterion 2: take the first`]));
  const env = { ...process.env };
  delete env.HB_INTEGRATION_BRANCH;
  delete env.HB_WORKFLOW_REFS;
  return spawnSync(process.execPath, [GATE, 'commits', dir], { cwd: r.git('rev-parse', '--show-toplevel'), encoding: 'utf8', env, windowsHide: true });
};

test('an answered run without HB_INTEGRATION_BRANCH names the console takeover', () => {
  const res = unsetGate(RUN_ID);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /hb run --answer/);
  assert.match(res.stderr, /Archon console/);
  assert.match(res.stderr, /fresh run/);
  assert.doesNotMatch(res.stderr, /0\.12\./);
});

test("another run's answer line keeps the unset message", () => {
  const res = unsetGate('11111111-2222-4333-8444-555555555555');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /HB_INTEGRATION_BRANCH is not set: start the run through hb run hornbook-task --task <ID> --as <actor>, or set it to the task's integration branch/);
  assert.doesNotMatch(res.stderr, /Archon console/);
});
