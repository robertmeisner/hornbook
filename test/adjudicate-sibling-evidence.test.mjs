// hornbook-adjudicate evidence from a sibling checkout beside the project (DH-2195, issue 248): the in-run gate run in a
// run worktree and the coordinator's confirmation both look the reference up in the checkouts the task's paths name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const gateRun = (cwd, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: 'utf8', input, windowsHide: true });

// A project whose DH-1 names `taskPath`, a git checkout `sib` beside it holding tests/a.sql (2 lines), a linked run
// worktree away from both, and run artifacts loaded for one task blocker.
function setup(taskPath) {
  const { project: p } = fixtures.tasks(1);
  const sib = path.join(path.dirname(p), 'sib');
  fs.mkdirSync(path.join(sib, 'tests'), { recursive: true });
  git(sib, 'init', '-q', '-b', 'main');
  git(sib, 'config', 'maintenance.auto', 'false');
  fs.writeFileSync(path.join(sib, 'tests/a.sql'), 'select 1;\nselect 2;\n');
  git(sib, 'add', '-A');
  git(sib, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'sib');
  const sibHead = git(sib, 'rev-parse', 'HEAD');
  if (taskPath) refine(p, 'DH-1', 'claude:coord', { path: taskPath });
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'wrong' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-r' } });
  const wt = path.join(tmp(), 'run-wt');
  git(p, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
  fs.cpSync(path.join(p, '.harness/bin'), path.join(wt, '.harness/bin'), { recursive: true });
  const run = 'sib-run';
  const art = path.join(tmp(), 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run }));
  const load = gateRun(wt, ['load-findings', art, 'DH-1', 'task']);
  assert.equal(load.status, 0, load.stderr);
  const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  return { p, sibHead, wt, run, art, selection };
}

function save(fx, ref) {
  const [f] = fx.selection.findings;
  const res = gateRun(fx.wt, ['save-adjudication', fx.art], JSON.stringify({ findings: [{ receipt: f.receipt, finding: f.finding, disposition: 'rejected', reason: 'line 2 is right', evidence: [ref] }] }));
  const file = path.join(fx.art, 'proposal.json');
  return { res, file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
}

test('sibling beside the project: a task path under the sibling folder name lets save-adjudication resolve the sibling commit', () => {
  const fx = setup('sib/tests/a.sql');
  const r = save(fx, `${fx.sibHead}:tests/a.sql:2`);
  assert.equal(r.res.status, 0, r.res.stderr);
  assert.ok(r.bytes, 'proposal.json is written');
  assert.equal(gateRun(fx.wt, ['check-adjudication', fx.art]).status, 0, 'the final gate accepts it too');
});

test('path outside the project: a task path written as ../<sibling>/... resolves there', () => {
  const fx = setup('../sib/tests/a.sql');
  const r = save(fx, `${fx.sibHead}:tests/a.sql:2`);
  assert.equal(r.res.status, 0, r.res.stderr);
  assert.ok(r.bytes, 'proposal.json is written');
});

test('confirmation: task.mjs adjudicate records the adjudication with the sibling evidence', () => {
  const fx = setup('sib/tests/a.sql');
  const r = save(fx, `${fx.sibHead}:tests/a.sql:2`);
  assert.equal(r.res.status, 0, r.res.stderr);
  const out = task(fx.p, ['adjudicate', 'DH-1', '--run', fx.run, '--subject', 'task', '--proposal', r.file, '--digest', sha(r.bytes), '--artifacts', fx.art, '--json'], { as: 'claude:coord' });
  const recorded = JSON.parse(git(fx.p, 'cat-file', 'blob', `origin/hb/backlog:${out.receipt}`));
  assert.equal(recorded.type, 'adjudication');
  assert.deepEqual(recorded.dispositions.map((x) => x.evidence), [[`${fx.sibHead}:tests/a.sql:2`]]);
});

test('no sibling named: the refusal names the project, and a sibling line past the end is refused as such', () => {
  const unnamed = setup(null);
  const r = save(unnamed, `${unnamed.sibHead}:tests/a.sql:2`);
  assert.equal(r.bytes, null);
  assert.match(r.res.stderr, new RegExp(`evidence ${unnamed.sibHead}:tests/a\\.sql:2 does not resolve in the project(;|\\n|$)`));
  const named = setup('sib/tests/a.sql');
  const past = save(named, `${named.sibHead}:tests/a.sql:99`);
  assert.equal(past.bytes, null);
  assert.match(past.res.stderr, /tests\/a\.sql:99: line 99 is past the end of the file/);
  const nowhere = save(named, `${named.sibHead}:tests/none.sql`);
  assert.match(nowhere.res.stderr, /tests\/none\.sql does not resolve in the project or in sib/);
});

test('prompt: the propose prompt names the sibling commit form, the run-artifact form and the exact receipt and finding', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-adjudicate/hornbook-adjudicate.yaml'), 'utf8');
  assert.match(yaml, /sibling checkout[^\n]*`<commit>:<path>\[:<line>\]`[^\n]*path inside that checkout/);
  assert.match(yaml, /artifacts folder[^\n]*only as `evidence\/<file>`[^\n]*never under a commit/);
  assert.match(yaml, /`receipt` and `finding` exactly as selection\.json[^\n]*never the `evidence\/` copy[^\n]*finding's text/);
});
