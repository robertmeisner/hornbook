// DH-1974: hornbook-judge's evidence step hands the judge only the criteria that name no test file, with the change its
// owner accepted (DH-2001); its final gate refuses an answer that leaves out a criterion, uses another word or gives no
// evidence; and the test-file rule hb deliver uses is one shared function. Local fixture project, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advance, git, makeProject, makeReady, refine, sharedSnapshot, task, taskPath, tmp } from './backlog-helpers.mjs';
import { criterionTests } from '../components/workflows/.shared/criterion-tests.mjs';
import { check } from '../components/workflows/.shared/judge-evidence.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { landedRange, readCandidates } from '../src/judge.mjs';
import { parseNodes } from '../src/models.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'components/workflows/.shared/judge-evidence.mjs');
const COORD = 'claude:coord';
const CRITERIA = [
  'The page shows the total at the top.',
  'The tests pass. Check: test/sum.test.mjs passes.',
  'The guide explains the total in one line.',
];

// DH-1 is DONE and landed, with one criterion naming a test file and two naming none; DH-2 is DONE without a landing.
const built = () => sharedSnapshot('judge-workflow', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  for (const id of ['DH-1', 'DH-2']) {
    task(p.project, ['new', `Task ${id}`], { as: COORD });
    refine(p.project, id, COORD, { path: `docs/${id.toLowerCase()}` });
    const file = taskPath(p.project, id);
    const ac = CRITERIA.map((c, i) => `- [ ] #${i + 1} ${c}`).join('\n');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(<!-- AC:BEGIN -->\n)[\s\S]*?(\n<!-- AC:END -->)/, `$1${ac}$2`));
    task(p.project, ['save', id, '--json'], { as: COORD });
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  git(p.project, 'checkout', '-q', 'main');
  git(p.project, 'pull', '-q', 'origin', 'main');
  task(p.project, ['landed', 'DH-1', '--on', 'main', '--commit', git(p.project, 'rev-parse', 'HEAD'), '--channel', 'chat: "merged to main"'], { as: COORD });
  return p;
}, [fileURLToPath(import.meta.url)]);
let shared;
const fixture = () => (shared ??= built());

const gather = (project, id) => {
  const out = tmp();
  const res = spawnSync(process.execPath, [SCRIPT, 'gather', out, `${id}\nProvider profile: claude-personal x`], { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_ACTOR: '' } });
  const file = path.join(out, 'evidence.json');
  return { res, evidence: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
};

// The range of the verify receipt a task's acceptance names: the change its owner accepted.
const acceptedRange = (project, id) => {
  const shown = task(project, ['show', id, '--json']);
  return JSON.parse(git(project, 'show', `${shown.ledger}:${shown.accepted}`)).range;
};

test('gather hands the judge only the criteria without a test file, with the change its owner accepted', () => {
  const p = fixture();
  const { res, evidence } = gather(p.project, 'DH-1');
  assert.equal(res.status, 0, res.stderr);
  const range = acceptedRange(p.project, 'DH-1');
  assert.deepEqual(evidence.criteria, [{ n: 1, text: CRITERIA[0] }, { n: 3, text: CRITERIA[2] }]);
  assert.equal(evidence.baseline, range.base);
  assert.equal(evidence.integrated, range.head);
  assert.ok(evidence.files.includes('docs/dh-1/DH-1.txt'), evidence.files.join(', '));
  assert.ok(!evidence.files.some((f) => f.startsWith('docs/dh-2/')), evidence.files.join(', '));
});

test('gather reads the accepted change of a task with no landing record', () => {
  const p = fixture();
  const { res, evidence } = gather(p.project, 'DH-2');
  assert.equal(res.status, 0, res.stderr);
  const range = acceptedRange(p.project, 'DH-2');
  assert.equal(evidence.baseline, range.base);
  assert.equal(evidence.integrated, range.head);
  assert.ok(evidence.files.includes('docs/dh-2/DH-2.txt'), evidence.files.join(', '));
  assert.ok(!evidence.files.some((f) => f.startsWith('docs/dh-1/')), evidence.files.join(', '));
});

test('the trial reads each accepted change, and leaves out a task without one with its reason', () => {
  const p = fixture();
  const candidates = readCandidates(p.project, { ledger: { tipModel: readLedgerHistory(p.project).tipModel } });
  const range = acceptedRange(p.project, 'DH-2');
  assert.deepEqual(landedRange(p.project, candidates.find((c) => c.id === 'DH-2')), { baseline: range.base, integrated: range.head });
  // readCandidates gives DONE tasks only, so the case without an accepted change is built by hand.
  assert.deepEqual(landedRange(p.project, { id: 'DH-9', acceptedChange: null }), { reason: 'it has no recorded acceptance that names its change' });
});

test('the final gate passes a complete answer and refuses a missing criterion, another word or empty evidence', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify({ criteria: [{ n: 1, text: 'a' }, { n: 3, text: 'b' }] }));
  const answer = (answers) => { fs.writeFileSync(path.join(dir, 'answer.json'), JSON.stringify({ answers })); return () => check(dir); };
  const good = [{ criterion: 1, verdict: 'met', evidence: 'docs/a.md:3 shows the total' }, { criterion: 3, verdict: 'partly met', evidence: 'the guide line names no unit' }];
  answer(good)();
  assert.throws(answer([good[0]]), /criterion #3 has no answer/);
  assert.throws(answer([good[0], { ...good[1], verdict: 'mostly' }]), /criterion #3: verdict "mostly" is not one of/);
  assert.throws(answer([good[0], { ...good[1], evidence: '  ' }]), /criterion #3 gives no evidence/);
  const cli = spawnSync(process.execPath, [SCRIPT, 'check', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(cli.status, 1, cli.stdout);
});

test('the shared rule names the test files of one criterion and none for a criterion without one', () => {
  assert.deepEqual(criterionTests('Check: `test/a.test.mjs` and test/b.test.mjs pass, as test/a.test.mjs did.'), ['test/a.test.mjs', 'test/b.test.mjs']);
  assert.deepEqual(criterionTests('The guide page explains it in docs/guide/x.md.'), []);
  // hb deliver imports the copy in hb's host files; both copies stay one rule.
  const bytes = (f) => fs.readFileSync(path.join(ROOT, 'components', f, 'criterion-tests.mjs'));
  assert.ok(bytes('workflows/.shared').equals(bytes('backlog/lib')), 'the two criterion-tests.mjs copies are byte-identical');
});

test('hb run refuses hornbook-judge without --task; its judge step is fresh and read-only', () => {
  assert.throws(() => prepareRun(fixture().project, 'hornbook-judge', '', {}), /hornbook-judge needs --task/);
  const { lines, nodes } = parseNodes(fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-judge/hornbook-judge.yaml'), 'utf8'));
  const ai = nodes.filter((n) => n.ai);
  assert.deepEqual(ai.map((n) => n.id), ['judge']);
  const value = (key) => lines[ai[0].keys.find((k) => k.name === key)?.line]?.split(':').slice(1).join(':').trim();
  assert.equal(value('context'), 'fresh');
  assert.equal(value('mutates_checkout'), 'false');
});
