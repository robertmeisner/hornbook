import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildRelease, checkGateRules, expandRounds } from '../src/build.mjs';
import { install, rollback, uninstall, verify } from '../src/project.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { task } from './backlog-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

function builder(extra = {}, version = '1.0.0') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bb-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version, agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      ...extra,
    },
  });
  return dir;
}

function gitProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bp-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  git(p, 'push', '-q', 'origin', 'main');
  return p;
}

const snapshot = (dir) => Object.fromEntries(walk(dir, new Set(['.git'])).map((f) => [f, hashFile(path.join(dir, f))]));

test('the backlog component installs as owned .harness/bin and rules, and records its script hash', async () => {
  const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-rules-'));
  writeFile(path.join(rulesDir, 'label.mjs'), "export default { id: 'needs-label', check: () => [] };\n");
  const b = builder({ 'my-rules': { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } });
  const built = await buildRelease(b, { outDir: path.join(b, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.match(release.backlog.scriptHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(release.backlog.rules, ['my-rules']);
  const p = gitProject();
  install(p, built.dir);
  assert.ok(fs.existsSync(path.join(p, '.harness/bin/task.mjs')));
  assert.ok(fs.existsSync(path.join(p, '.harness/rules/my-rules/label.mjs')));
  const active = JSON.parse(fs.readFileSync(path.join(p, '.harness/active.json'), 'utf8'));
  assert.equal(active.history.at(-1).scriptHash, release.backlog.scriptHash);
  fs.appendFileSync(path.join(p, '.harness/bin/task.mjs'), '\n// edited\n');
  assert.ok(verify(p).some((x) => x === 'modified: .harness/bin/task.mjs'));
  const res = uninstall(p);
  assert.ok(res.kept.includes('.harness/bin/task.mjs'));
  assert.ok(fs.existsSync(path.join(p, '.harness/bin/task.mjs')), 'an edited owned file is kept');
  assert.ok(!fs.existsSync(path.join(p, '.harness/ledger.json')));
});

test('builds refuse duplicate grooming rule ids and a second component writing the same workflow', async () => {
  const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-rules-'));
  writeFile(path.join(rulesDir, 'stale.mjs'), "export default { id: 'stale', check: () => [] };\n");
  await assert.rejects(buildRelease(builder({ r: { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } }), { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'o-')) }), /grooming rule stale/);
  const wf = { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'harness-selftest'] };
  await assert.rejects(buildRelease(builder({ workflows: wf, again: wf }), { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'o-')) }), /already provided by another workflows component/);
});

test('a built release ships harness-adjudicate with its gates', async () => {
  const wf = { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'harness-adjudicate'] };
  const built = await buildRelease(builder({ workflows: wf }), { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'o-')) });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.deepEqual(release.gates['harness-adjudicate'], ['provenance', 'final-gate']);
  const yaml = fs.readFileSync(path.join(built.dir, 'archon/harness/harness-adjudicate/harness-adjudicate.yaml'), 'utf8');
  assert.match(yaml, /gate.mjs save-adjudication/);
  assert.doesNotMatch(yaml, /\{\{\w+\}\}/, 'every token is rendered');
  assert.ok(fs.existsSync(path.join(built.dir, 'bin/lib/adjudicate.mjs')), 'the task script ships its adjudication check');
});

test('install, a new release, rollback and uninstall leave the backlog checkout and ledger untouched', async () => {
  const b = builder();
  const v1 = await buildRelease(b, { outDir: path.join(b, 'out') });
  const p = gitProject();
  install(p, v1.dir);
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'harness');
  git(p, 'push', '-q', 'origin', 'main');
  task(p, ['init', '--prefix', 'T'], { as: 'claude:coord' });
  task(p, ['new', 'Keep me'], { as: 'claude:coord' });
  const tipBefore = git(p, 'rev-parse', 'origin/hb/backlog');
  const before = snapshot(path.join(p, 'backlog'));
  writeJson(path.join(b, 'harness.json'), { ...JSON.parse(fs.readFileSync(path.join(b, 'harness.json'), 'utf8')), version: '1.1.0' });
  const v2 = await buildRelease(b, { outDir: path.join(b, 'out') });
  install(p, v2.dir);
  rollback(p);
  uninstall(p);
  assert.deepEqual(snapshot(path.join(p, 'backlog')), before);
  assert.equal(git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0], tipBefore);
  assert.equal(fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8'), 'user agents\n');
});

test('hb_rounds unrolls into visible rounds with checks and a failing limit node', () => {
  const src = `name: w
nodes:
  - id: start # hb:gate
    bash: echo s
  - id: cycle
    depends_on: [start]
    hb_rounds:
      max: 2
      until_bash: test -f "$ARTIFACTS_DIR/ok"
      nodes:
        - id: review
          prompt: review it
        - id: fix
          depends_on: [review]
          when: "$review.output.verdict == 'changes'"
          prompt: "fix $review.output.findings"
  - id: final # hb:gate
    depends_on: [cycle]
    trigger_rule: all_done
    bash: echo done
`;
  const out = expandRounds(src, 'w.yaml');
  const ids = [...out.matchAll(/^  - id: ([\w-]+)/gm)].map((m) => m[1]);
  assert.deepEqual(ids, ['start', 'review-r1', 'fix-r1', 'cycle-check-r1', 'review-r2', 'fix-r2', 'cycle-check-r2', 'cycle', 'final']);
  assert.match(out, /- id: review-r1\n    depends_on: \[start\]/);
  assert.match(out, /- id: review-r2\n    depends_on: \[cycle-check-r1\]\n    when: "\$cycle-check-r1\.output == 'open'"/);
  assert.match(out, /when: "\$review-r2\.output\.verdict == 'changes'"/);
  assert.match(out, /prompt: "fix \$review-r2\.output\.findings"/);
  assert.match(out, /- id: cycle\n    depends_on: \[cycle-check-r2\]\n    trigger_rule: all_done/);
  assert.match(out, /reached its limit of 2 rounds without settling"; exit 1/);
  assert.doesNotMatch(out, /hb_rounds/);
  assert.deepEqual(checkGateRules('w.yaml', out), ['start', 'final']);
  assert.throws(() => expandRounds(src.replace('max: 2', 'max: 0'), 'w.yaml'), /needs max, until_bash and nodes/);
  assert.throws(() => expandRounds(src.replace('depends_on: [review]', 'depends_on:\n            - review'), 'w.yaml'), /inline/);
});

test('run recording: groom rounds become drafts, a Grill and rechecks; review files must match Archon nodes', async () => {
  const { buildBatch, reviewProblems } = await import('../src/archon.mjs');
  const art = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-art-'));
  const task = '---\nid: DH-9\ntitle: x\nstatus: REFINING\npo: human:robert\nowner: human:robert\n---\n';
  writeJson(path.join(art, 'task.json'), { id: 'DH-9', version: 'v0', meta: { po: 'human:robert' } });
  for (const n of [1, 2]) {
    writeJson(path.join(art, `rounds/${n}/round.json`), { n, version: `v${n}` });
    writeFile(path.join(art, `rounds/${n}/proposal.md`), task.replace('title: x', `title: round ${n}`));
    for (const g of ['grill-structure', 'grill-risk']) writeJson(path.join(art, `rounds/${n}/${g}.json`), { node: g, round: n, version: `v${n}`, findings: n === 1 ? [{ id: 'S1', severity: 'should', text: 't' }] : [] });
  }
  writeFile(path.join(art, 'proposal.md'), task.replace('title: x', 'title: round 2'));
  const record = { run: 'run1', workflow: 'harness-groom', status: 'completed', provenance: { task: 'DH-9', provider: 'codex', requestedModel: 'm' } };
  const { id, batch } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  assert.equal(id, 'DH-9');
  assert.deepEqual(batch.receipts.map((r) => `${r.type}:${r.node}:${r.taskVersion}`), [
    'draft:draft-r1:v1', 'grill:grill-structure-r1:v1', 'grill:grill-risk-r1:v1',
    'draft:draft-r2:v2', 'recheck:grill-structure-r2:v2', 'recheck:grill-risk-r2:v2']);
  assert.ok(batch.receipts.every((r) => r.actor.id === `archon:run1:${r.node}`));
  assert.ok(!batch.receipts.some((r) => r.type === 'po-decision'), 'a run never records a PO decision');
  assert.equal(batch.snapshots.length, 2);
  assert.equal(batch.proposal.expectVersion, 'v0');
  assert.equal(buildBatch({ ...record, status: 'failed' }, { actor: 'claude:coord', artifacts: art, status: {} }).batch.proposal, undefined, 'a run that did not settle keeps the evidence but changes no task');
  const nodes = [{ nodeId: 'review-r1', state: 'completed', outputPreview: '{"verdict":"changes","findings":[]}' }, { nodeId: 'review-r2', state: 'completed', outputPreview: '{"verdict":"approve","findings":[]}' }];
  assert.deepEqual(reviewProblems(nodes, [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approve' }]), []);
  assert.match(reviewProblems(nodes, [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approve' }, { n: 3, verdict: 'approve' }]).join(), /3 review file\(s\) for 2/);
  assert.match(reviewProblems(nodes, [{ n: 1, verdict: 'approve' }, { n: 2, verdict: 'approve' }]).join(), /did not output/);
});

test('hb upgrade: up to date, a failed validation activates nothing, a passing one activates and keeps rollback', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive, rollback } = await import('../src/project.mjs');
  const b = builder();
  const p = gitProject();
  // Upgrade works on the project's own manifest, so the project is also the builder fixture here.
  fs.copyFileSync(path.join(b, 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  assert.equal(readActive(p).release, first.release);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
  // A changed local component makes a candidate; failing validation leaves the active release alone.
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-up-'));
  writeFile(path.join(extra, 'x/SKILL.md'), '---\nname: x\ndescription: x\n---\nx\n');
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.components.extra = { kind: 'skills', source: { type: 'local', path: extra } };
  writeJson(path.join(p, 'harness.json'), m);
  const failed = await upgrade(p, { validate: () => ({ ok: false, results: [{ name: 'claude session', ok: false, detail: 'hook exited 1' }] }) });
  assert.equal(failed.activated, false);
  assert.equal(failed.failed.length, 1);
  assert.equal(readActive(p).release, first.release);
  const passed = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(passed.activated, true);
  assert.equal(passed.previous, first.release);
  assert.equal(rollback(p).id, first.release);
});

test('hb upgrade sees harness.json edits and restores the files after a failed validation', async () => {
  const { upgrade } = await import('../src/upgrade.mjs');
  const { readActive } = await import('../src/project.mjs');
  const p = gitProject();
  fs.copyFileSync(path.join(builder(), 'harness.json'), path.join(p, 'harness.json'));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  const m = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  m.policy = { append: ['Migrations need a rollback script.'] };
  writeJson(path.join(p, 'harness.json'), m);
  const manifestBefore = fs.readFileSync(path.join(p, 'harness.json'), 'utf8');
  const lockBefore = fs.readFileSync(path.join(p, 'harness.lock.json'), 'utf8');
  const failed = await upgrade(p, { validate: () => ({ ok: false, results: [{ name: 'x', ok: false, detail: 'y' }] }) });
  assert.equal(failed.activated, false, 'a policy edit is a change, not "nothing newer"');
  assert.equal(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'), manifestBefore, 'the version bump is undone');
  assert.equal(fs.readFileSync(path.join(p, 'harness.lock.json'), 'utf8'), lockBefore, 'the lock is restored');
  assert.equal(readActive(p).release, first.release);
  const passed = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(passed.activated, true);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
});
