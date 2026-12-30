// DH-98: the Jev launcher module, the propose-jev gate step, hb task jev-check and the route line.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, git, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { MAX_REQUEST_CHARS, absenceArtifact, absentAt, acceptanceRequest, adjudicationAnswers, adjudicationRequest, callJev, codePassages, launcher, namedPaths, needsReview, requestSize, resolveCommit, timeoutFrom, toProposalOutput } from '../components/backlog/lib/jev.mjs';
import { inspectProposal, proposalRouteLine } from '../src/run-proposal.mjs';
import { GATE, callsLogged, gateRepo, gateRepoWith, gateRun, standIn } from './jev-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
const IMAGE = path.join(import.meta.dirname, 'fixtures/jev/image.png');
const MARKER = '.archon/workflows/hornbook/.shared/jev.json';

// A finding as the adjudication builder takes it: its position in the run and its cites, the task first.
const taskFinding = (head = null, index = 0) => ({
  index,
  receipt: 'receipts/DH-1/g.json',
  finding: 'F1',
  severity: 'should',
  text: 'tighten the rule',
  cites: [
    { ref: 'abc1234:tasks/DH-1.md', kind: 'task', text: 'task text' },
    { ref: 'abc1234:receipts/DH-1/g.json', kind: 'receipt', description: "the finding's source receipt", text: 'receipt text' },
    ...(head ? [{ ref: `${head}:src/a.txt`, kind: 'file', description: `the file src/a.txt at commit ${head}`, text: 'code text', startLine: 1 }] : []),
  ],
});

function answerFile(fields) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'jev-answer-'));
  const file = path.join(dir, 'answer.json');
  fs.writeFileSync(file, JSON.stringify({ model: 'jev-1.16.0', ...fields }));
  return file;
}

test('the first answer must identify the requested model without leaking invalid input', () => {
  const { request } = adjudicationRequest({ task: { ref: 'a:t', text: 't' }, findings: [taskFinding()] });
  const file = answerFile({ ...request, model: 'jev-1.16.0' });
  for (const [model, label] of [['jev-1.14.0', 'jev-1.14.0'], ['jev-latest', 'jev-latest'], [undefined, 'missing'], ['unexpected\ntext', 'invalid']]) {
    const reply = answerFile({ model, decisions: { d0: { value: 'accepted', status: 'selected' } } });
    const result = callJev('decide', file, { HB_JEV_LAUNCHER: STUB, HB_JEV_STUB_ANSWER: reply });
    assert.equal(result.ok, false);
    assert.equal(result.cause, `Jev model mismatch: expected jev-1.16.0, reported ${label}`);
  }
});

test('the adjudication request asks one disposition and one yes/no citation per candidate', () => {
  const { request } = adjudicationRequest({
    task: { ref: 'abc1234:tasks/DH-1.md', text: 'the task' },
    findings: [taskFinding('deadbee')],
  });
  assert.equal(request.model, 'jev-1.16.0');
  assert.equal(request.state.goal, 'Propose one disposition (accepted, rejected or deferred) for every open finding, citing the evidence that settles it.');
  assert.equal(request.state.task.text, 'the task');
  assert.deepEqual(request.state.evidence, [
    { ref: 'abc1234:receipts/DH-1/g.json', kind: 'receipt', description: "the finding's source receipt", text: 'receipt text' },
    { ref: 'deadbee:src/a.txt', kind: 'file', description: 'the file src/a.txt at commit deadbee', text: 'code text', startLine: 1 },
  ]);
  assert.deepEqual(request.state.findings, [{
    receipt: 'receipts/DH-1/g.json', finding: 'F1', severity: 'should', text: 'tighten the rule',
    cites: ['abc1234:tasks/DH-1.md', 'abc1234:receipts/DH-1/g.json', 'deadbee:src/a.txt'],
  }]);
  assert.deepEqual(Object.keys(request.questions), ['d0', 'c0_0', 'c0_1', 'c0_2']);
  assert.equal(request.questions.d0.type, 'choice');
  assert.deepEqual(Object.keys(request.questions.d0.criteria), ['accepted', 'rejected', 'deferred']);
  assert.match(request.questions.d0.instructions, /receipts\/DH-1\/g\.json#F1/);
  assert.deepEqual(['c0_0', 'c0_1', 'c0_2'].map((id) => request.questions[id].type), ['noul', 'noul', 'noul']);
  assert.match(request.questions.c0_0.instructions, /^Does the task file \(abc1234:tasks\/DH-1\.md\) settle finding receipts\/DH-1\/g\.json#F1,/);
  assert.match(request.questions.c0_1.instructions, /the finding's source receipt \(abc1234:receipts\/DH-1\/g\.json\)/);
  assert.match(request.questions.c0_2.instructions, /the file src\/a\.txt at commit deadbee \(deadbee:src\/a\.txt\)/);
  assert.equal(request.assets, undefined);
});

test('a request holds the task, each receipt and each code file once, however many findings cite them', () => {
  const shared = (index) => ({
    ...taskFinding('deadbee', index),
    finding: `F${index + 1}`,
    text: `finding ${index} about the rule`,
    cites: taskFinding('deadbee', index).cites.map((c) => ({ ...c, text: { task: 'TASK-MARKER', receipt: 'RECEIPT-MARKER', file: 'CODE-MARKER' }[c.kind] })),
  });
  const { request } = adjudicationRequest({ task: { ref: 'abc1234:tasks/DH-1.md', text: 'TASK-MARKER' }, findings: [shared(0), shared(1), shared(2)] });
  const sent = JSON.stringify(request);
  for (const marker of ['TASK-MARKER', 'RECEIPT-MARKER', 'CODE-MARKER']) assert.equal(sent.split(marker).length - 1, 1, marker);
  assert.equal(request.state.evidence.length, 2);
  assert.deepEqual(Object.keys(request.questions).filter((id) => id.startsWith('c')), [0, 1, 2].flatMap((i) => [0, 1, 2].map((k) => `c${i}_${k}`)));
  assert.deepEqual(request.state.findings.map((f) => f.cites.length), [3, 3, 3]);
});

test('a finding keeps its position in the run for its question ids', () => {
  const { request } = adjudicationRequest({ task: { ref: 'abc1234:tasks/DH-1.md', text: 'task' }, findings: [taskFinding(null, 4)] });
  assert.deepEqual(Object.keys(request.questions), ['d4', 'c4_0', 'c4_1']);
  assert.match(request.questions.d4.instructions, /receipts\/DH-1\/g\.json#F1/);
});

test('the acceptance request asks met or not met per criterion, and adds images as assets', () => {
  const verify = { ref: 'abc1234:receipts/DH-1/v.json' };
  const sources = { checks: [{ ref: `${verify.ref}#check-0`, kind: 'check', description: 'check unit in the verify receipt', text: 'passed: ran', match: 'unit ran' }] };
  const plain = acceptanceRequest({ goal: 'check', task: { ref: 'abc1234:tasks/DH-1.md', text: 'task' }, summary: 'done', criteria: [{ text: 'The unit works' }], verify, sources });
  assert.equal(plain.route, 'decide');
  assert.equal(plain.request.assets, undefined);
  assert.equal(plain.request.state.summary, 'done');
  assert.deepEqual(plain.request.state.criteria, [{ text: 'The unit works', refs: [`${verify.ref}#check-0`] }]);
  assert.equal(plain.request.state.receipts, undefined);
  assert.equal(plain.request.state.evidence[0].description, 'check unit in the verify receipt');
  assert.equal(plain.request.questions.m0.type, 'noul');
  assert.match(plain.request.questions.m0.instructions, /by the task, the summary and the evidence listed for it in state/);
  assert.deepEqual(Object.keys(plain.request.questions.c0.criteria), ['abc1234:tasks/DH-1.md', verify.ref, `${verify.ref}#check-0`]);

  const data = fs.readFileSync(IMAGE).toString('base64');
  const pictured = acceptanceRequest({ goal: 'check', task: { ref: 'abc1234:tasks/DH-1.md', text: 'task' }, criteria: [{ text: 'It works' }], verify, sources, images: [{ ref: IMAGE, format: 'png', data_base64: data }] });
  assert.equal(pictured.route, 'decide-images');
  assert.deepEqual(pictured.request.assets['image-1'], { type: 'image', format: 'png', data_base64: data });
  assert.deepEqual(pictured.request.state.images, [{ ref: IMAGE, asset: 'image-1' }]);
  assert.deepEqual(Object.keys(pictured.request.questions.c0.criteria), ['abc1234:tasks/DH-1.md', verify.ref, IMAGE]);
  assert.equal(requestSize(pictured.request), JSON.stringify({ ...pictured.request, assets: { 'image-1': {} } }).length);
});

test('Jev answers become the agent proposal shape and the jev-check rows', () => {
  const f = taskFinding('deadbee');
  const [task, receipt, file] = f.cites.map((c) => c.ref);
  const answers = (...values) => ({ d0: { status: 'selected', value: 'rejected', probability: 0.83, margin: 0.21 }, ...Object.fromEntries(values.map((v, k) => [`c0_${k}`, { status: 'selected', value: v }])) });
  const output = (decisions) => toProposalOutput([f], decisions, { model: 'jev-1.14.0' }).findings[0];
  assert.deepEqual(output(answers(false, true, true)), {
    receipt: 'receipts/DH-1/g.json',
    finding: 'F1',
    disposition: 'rejected',
    reason: 'Jev jev-1.14.0 answered rejected over the handed evidence (p=0.83, margin=0.21)',
    evidence: [receipt, file],
  });
  assert.deepEqual(adjudicationAnswers([f], answers(true, false, true))[0].references, [task, file]);
  // none confirmed: the finding's own receipt
  assert.deepEqual(output(answers(false, false, false)).evidence, [receipt]);
  const none = adjudicationAnswers([f], answers(false, false, false))[0];
  assert.deepEqual(none.references, [receipt]);
  assert.equal(none.reference, undefined);
  // mixed: a selected disposition with a citation left for review is still a Jev answer
  const mixed = { d0: { status: 'selected', value: 'accepted', probability: 0.9 }, c0_0: { status: 'needs_review', value: true }, c0_1: { status: 'needs_review' } };
  assert.deepEqual(needsReview(mixed, [0]), []);
  assert.deepEqual(output(mixed).evidence, [task]);
  assert.deepEqual(needsReview({ ...mixed, d0: { status: 'needs_review' } }, [0]), ['d0']);
  assert.deepEqual(needsReview({ d1: { status: 'selected' } }, [0, 1]), ['d0']);
});

test('the launcher is HB_JEV_LAUNCHER, else the shared install under LOCALAPPDATA', () => {
  assert.equal(launcher({ HB_JEV_LAUNCHER: '/tmp/stub.mjs' }), '/tmp/stub.mjs');
  assert.equal(launcher({ LOCALAPPDATA: 'C:/Local' }), path.join('C:/Local', 'Jev', 'bin', 'jev.mjs'));
  // DH-202: unset and empty settings name no launcher, never a path relative to the working directory.
  assert.equal(launcher({ HB_JEV_LAUNCHER: '', LOCALAPPDATA: 'C:/Local' }), path.join('C:/Local', 'Jev', 'bin', 'jev.mjs'));
  for (const env of [{}, { HB_JEV_LAUNCHER: '', LOCALAPPDATA: '' }]) {
    assert.equal(launcher(env), null);
    const unset = callJev('decide', path.join(TEST_TMP, 'no-request.json'), env);
    assert.deepEqual([unset.ok, unset.started], [false, false]);
    assert.match(unset.cause, /^Jev launcher is not configured: set HB_JEV_LAUNCHER/);
  }
  assert.equal(timeoutFrom({}), 120_000);
  assert.equal(timeoutFrom({ HB_JEV_TIMEOUT_MS: '250' }), 250);
  assert.throws(() => timeoutFrom({ HB_JEV_TIMEOUT_MS: '0' }), /HB_JEV_TIMEOUT_MS must be a positive whole number/);
  const missing = callJev('decide', path.join(TEST_TMP, 'no-request.json'), { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'no-such-launcher.mjs') });
  assert.equal(missing.ok, false);
  assert.equal(missing.started, false);
  assert.match(missing.cause, /^Jev launcher not found at /);
});

test('a code finding reads only the whole paths it names, at its head, as bounded passages', () => {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'jev-code-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'src/ab.mjs'), 'export const ab = 1;\n');
  fs.writeFileSync(path.join(repo, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
  fs.writeFileSync(path.join(repo, 'long.txt'), `${'x'.repeat(25_000)}\n`);
  fs.writeFileSync(path.join(repo, 'lines.txt'), Array.from({ length: 2000 }, (_, i) => `line ${i + 1}`).join('\n'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'files');
  const head = git(repo, 'rev-parse', 'HEAD');
  const at = (...texts) => codePassages(repo, texts.map((text) => ({ head, text })));
  assert.deepEqual(at('src/a.mjs:12 is wrong')[0].map((p) => p.ref), [`${head}:src/a.mjs`]);
  assert.deepEqual(at('src/a.mjs')[0].map((p) => [p.startLine, p.text]), [[1, 'export const a = 1;\n']]);
  assert.equal(at('long.txt')[0][0].text.length, 6000);
  assert.equal(at('long.txt')[0][0].startLine, 1);
  assert.deepEqual(at('nothing here', 'blob.bin'), [[], []]);
  assert.deepEqual(codePassages(repo, [{ head: 'not-a-commit', text: 'src/a.mjs' }]), [[]]);
  // the first line any finding names, as <path>:<n> or "lines <n>-<m>", starts the passage; findings share one passage
  const [one, two] = at('lines.txt:900 is wrong', 'see lines 700-710 of lines.txt');
  assert.equal(one[0], two[0]);
  assert.equal(one[0].startLine, 700);
  assert.ok(one[0].text.startsWith('line 700\nline 701'));
  assert.equal(one[0].text.length, 6000);
  assert.equal(one[0].description, `the file lines.txt at commit ${head}`);
});

// The evidence path for a verified absent commit/path pair, computed the way the scope specifies.
const absenceRef = (commit, p) => `evidence/absence/${createHash('sha256').update(`${commit}\0${p}`, 'utf8').digest('hex')}.json`;

test('only whole paths in code spans and Markdown labels are named for absence', () => {
  const dh30 = 'Running `node src/trial.mjs --candidate /tmp/candidate --scenarios all --arms claude,codex` exits 1 with `MODULE_NOT_FOUND`.';
  assert.deepEqual(namedPaths(dh30), ['src/trial.mjs']);
  assert.deepEqual(namedPaths('`src/a.mjs:12` and `src/a.mjs` and `src/b.mjs:7`'), ['src/a.mjs', 'src/b.mjs']);
  assert.deepEqual(namedPaths('[src/trial.mjs:27](/home/someone/src/trial.mjs:27) still exits'), ['src/trial.mjs']);
  assert.deepEqual(namedPaths('[the driver](/home/someone/src/ghost.mjs) is missing'), []);
  assert.deepEqual(namedPaths('src/trial.mjs is missing'), []);
  assert.deepEqual(namedPaths('`.github/workflows/x.yml` is missing'), ['.github/workflows/x.yml']);
  const unsafe = ['/etc/passwd.mjs', '../src/x.mjs', 'src/./x.mjs', 'src//x.mjs', 'src\\x.mjs', 'src/*.mjs', 'https://example.com/src/x.mjs', 'www.example.com/src/x.mjs', 'src/dir/', 'src/Makefile', 'src/x.', 'C:/src/x.mjs', 'README.md'];
  assert.deepEqual(namedPaths(unsafe.map((t) => `\`${t}\``).join(' ')), []);
});

test('a verified absence artifact is deterministic and names the commit, path and absent result', () => {
  const head = 'a'.repeat(40);
  const artifact = absenceArtifact(head, 'src/x.mjs');
  assert.equal(artifact.ref, absenceRef(head, 'src/x.mjs'));
  assert.deepEqual(JSON.parse(artifact.text), { commit: head, path: 'src/x.mjs', absent: true });
  assert.deepEqual(absenceArtifact(head, 'src/x.mjs'), artifact, 'an identical pair shares one artifact');
  assert.notEqual(absenceArtifact(head, 'src/y.mjs').ref, artifact.ref);
  assert.notEqual(absenceArtifact('b'.repeat(40), 'src/x.mjs').ref, artifact.ref);
});

test('absence is checked at the exact commit, and a Git failure is never absence', () => {
  const { root, head } = gateRepo('code', 'x');
  assert.equal(resolveCommit(root, head).commit, head);
  assert.equal(resolveCommit(root, head.slice(0, 7)).commit, head, 'a short commit resolves to its full object ID');
  assert.equal(resolveCommit(root, '0'.repeat(40)).ok, false);
  assert.equal(resolveCommit(root, 'not-a-commit').ok, false);
  assert.deepEqual(absentAt(root, head, 'src/a.txt'), { ok: true, absent: false });
  assert.deepEqual(absentAt(root, head, 'src/blob.bin'), { ok: true, absent: false }, 'a binary file is present, not absent');
  assert.deepEqual(absentAt(root, head, 'src/missing.mjs'), { ok: true, absent: true });
  assert.equal(absentAt(root, 'not-a-commit', 'src/a.txt').ok, false, 'a Git failure is a cause, never absence');
});

// --- the gate step -------------------------------------------------------------------------------

test('the gate turns a clean Jev answer into a proposal the agent checks accept', () => {
  const { root, dir } = gateRepo();
  const keep = path.join(root, 'kept.json');
  const res = gateRun(root, dir, { HB_JEV_STUB_KEEP: keep });
  assert.equal(res.stdout, 'jev\n');
  assert.deepEqual(res.route, { route: 'jev', model: 'jev-1.16.0', requests: 1 });
  const argv = JSON.parse(fs.readFileSync(`${keep}.argv.json`, 'utf8'));
  assert.equal(argv.route, 'decide');
  assert.deepEqual(argv.args.slice(1), [path.resolve(dir, 'jev/request.json'), '--live']);
  assert.deepEqual(JSON.parse(fs.readFileSync(keep, 'utf8')), JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8')));
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8'));
  assert.equal(request.model, 'jev-1.16.0');
  assert.equal(request.state.task.text, 'Task DH-1\n');
  assert.equal(request.state.evidence.find((e) => e.ref === 'evidence/receipts/DH-1/g.json').text.includes('"F1"'), true);
  const proposal = JSON.parse(fs.readFileSync(path.join(dir, 'jev/output.json'), 'utf8'));
  assert.equal(proposal.run, 'run-1');
  assert.equal(proposal.task, 'DH-1');
  assert.equal(proposal.subject, 'task');
  assert.deepEqual(proposal.findings.map((f) => [f.finding, f.disposition, f.evidence]), [['F1', 'accepted', ['evidence/task.txt', 'evidence/receipts/DH-1/g.json']]]);
  assert.match(proposal.findings[0].reason, /^Jev jev-1\.16\.0 answered accepted over the handed evidence \(p=0\.9, margin=0\.5\)$/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'jev/response.json'), 'utf8'))), ['mode', 'transport', 'model', 'jev_called', 'decisions']);
});

test('a code finding hands the gate the files it names at its head', () => {
  const { root, head, dir } = gateRepo('code', 'src/a.txt is wrong');
  const keep = path.join(root, 'kept.json');
  gateRun(root, dir, { HB_JEV_STUB_KEEP: keep });
  const request = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.deepEqual(request.state.findings[0].cites, ['evidence/task.txt', 'evidence/receipts/DH-1/g.json', `${head}:src/a.txt`]);
  assert.deepEqual(Object.keys(request.questions), ['d0', 'c0_0', 'c0_1', 'c0_2']);
  assert.match(request.questions.c0_2.instructions, new RegExp(`the file src/a\\.txt at commit ${head}`));
  assert.ok(request.state.evidence.some((e) => e.ref === `${head}:src/a.txt` && e.text === 'a\n' && e.startLine === 1));
});

test('every unclear Jev answer falls back to the agent with its cause', () => {
  const cases = [
    ['missing launcher', { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'absent-launcher.mjs') }, /^Jev launcher not found at /],
    ['exit 1', { HB_JEV_STUB_ANSWER: 'exit1' }, /^Jev failed: Request failed validation or transport$/],
    ['no JSON', { HB_JEV_STUB_ANSWER: 'no-json' }, /^Jev exited 0 without printing an answer$/],
    ['timeout', { HB_JEV_STUB_ANSWER: 'timeout', HB_JEV_TIMEOUT_MS: '200' }, /^Jev did not answer within 200 ms$/],
    ['needs review', { HB_JEV_STUB_ANSWER: 'needs-review' }, /^Jev needs review on d0$/],
    ['conversion fails', { HB_JEV_STUB_ANSWER: answerFile({ decisions: { d0: { status: 'selected', value: 'nowhere', probability: 0.9 } } }) }, /^the Jev proposal failed the proposal checks: /],
  ];
  for (const [name, env, cause] of cases) {
    const { root, dir } = gateRepo();
    const res = gateRun(root, dir, env);
    assert.equal(res.stdout, 'agent\n', name);
    assert.equal(res.route.route, 'agent', name);
    assert.match(res.route.cause, cause, name);
    assert.equal(res.route.requests, name === 'missing launcher' ? 0 : 1, name);
    assert.ok(!fs.existsSync(path.join(dir, 'jev/output.json')), `${name} wrote a Jev proposal`);
  }
});

test('a code finding that names no file at its head falls back without calling Jev', () => {
  const { root, dir } = gateRepo('code', 'the rule is unclear');
  const res = gateRun(root, dir, { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'absent-launcher.mjs') });
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, /^code finding F1 names no file at its head$/);
  assert.equal(res.route.requests, 0);
});

test('a missing file in a command span becomes citable absence evidence that passes the proposal checks', () => {
  const text = 'The driver is missing: `node src/trial.mjs --candidate /tmp/candidate --scenarios all` exits 1 with `MODULE_NOT_FOUND`.';
  const { root, head, dir } = gateRepo('code', text);
  const ref = absenceRef(head, 'src/trial.mjs');
  const answer = answerFile({ decisions: {
    d0: { status: 'selected', value: 'accepted', probability: 0.9, margin: 0.5 },
    c0_0: { status: 'selected', value: false }, c0_1: { status: 'selected', value: false }, c0_2: { status: 'selected', value: true },
  } });
  const res = gateRun(root, dir, { HB_JEV_STUB_ANSWER: answer });
  assert.equal(res.stdout, 'jev\n');
  const record = `${JSON.stringify({ commit: head, path: 'src/trial.mjs', absent: true })}\n`;
  assert.equal(fs.readFileSync(path.join(dir, ref), 'utf8'), record);
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8'));
  assert.ok(request.state.findings[0].cites.includes(ref), 'the artifact is a citation candidate');
  assert.match(request.questions.c0_2.instructions, /the record that src\/trial\.mjs is absent at commit/);
  assert.deepEqual(request.state.evidence.find((e) => e.ref === ref), { ref, kind: 'absence', description: `the record that src/trial.mjs is absent at commit ${head}`, text: record }, 'the artifact text is sent to Jev');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'jev/output.json'), 'utf8')).findings[0].evidence, [ref]);
});

test('a Markdown link label names the absent file, never its destination', () => {
  const { root, head, dir } = gateRepo('code', '[src/trial.mjs:27](/home/someone/src/trial.mjs:27) still exits');
  gateRun(root, dir);
  const ref = absenceRef(head, 'src/trial.mjs');
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8'));
  assert.ok(request.state.findings[0].cites.includes(ref));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, ref), 'utf8')), { commit: head, path: 'src/trial.mjs', absent: true });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'evidence/absence')).sort(), [ref.slice('evidence/absence/'.length)]);
});

test('a finding naming a present and an absent file supplies both kinds of evidence', () => {
  const { root, head, dir } = gateRepo('code', '`src/a.txt` is right but `src/trial.mjs` is missing');
  gateRun(root, dir);
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8'));
  const labels = request.state.findings[0].cites;
  assert.ok(labels.includes(`${head}:src/a.txt`));
  assert.ok(labels.includes(absenceRef(head, 'src/trial.mjs')));
  assert.ok(request.state.evidence.some((e) => e.ref === `${head}:src/a.txt` && e.text === 'a\n'));
  assert.ok(request.state.evidence.some((e) => e.ref === absenceRef(head, 'src/trial.mjs')));
});

test('distinct commit/path pairs get distinct artifacts and a repeated pair shares one', () => {
  const { root, head, dir } = gateRepoWith([
    { text: '`src/one.mjs` is missing' },
    { text: '`src/one.mjs` is missing again' },
    { text: '`src/one.mjs` is missing once more' },
  ], 'code');
  fs.writeFileSync(path.join(root, 'later.txt'), 'x\n');
  git(root, 'add', 'later.txt');
  git(root, 'commit', '-qm', 'later');
  const later = git(root, 'rev-parse', 'HEAD');
  const selection = JSON.parse(fs.readFileSync(path.join(dir, 'selection.json'), 'utf8'));
  selection.findings[1].head = later;
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify(selection));
  const [same, other] = [absenceRef(head, 'src/one.mjs'), absenceRef(later, 'src/one.mjs')];
  assert.notEqual(same, other);
  const answer = answerFile({ decisions: {
    ...Object.fromEntries([['accepted', 0], ['rejected', 1], ['deferred', 2]].flatMap(([value, i]) => [
      [`d${i}`, { status: 'selected', value, probability: 0.9, margin: 0.5 }],
      [`c${i}_0`, { status: 'selected', value: false }], [`c${i}_1`, { status: 'selected', value: false }], [`c${i}_2`, { status: 'selected', value: true }],
    ])),
  } });
  const res = gateRun(root, dir, { HB_JEV_STUB_ANSWER: answer });
  assert.equal(res.stdout, 'jev\n');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'evidence/absence')).sort(),
    [same, other].map((r) => r.slice('evidence/absence/'.length)).sort());
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'jev/request.json'), 'utf8'));
  assert.deepEqual([0, 1, 2].map((i) => request.state.findings[i].cites.includes(same)), [true, false, true]);
  assert.ok(request.state.findings[1].cites.includes(other));
  const proposal = JSON.parse(fs.readFileSync(path.join(dir, 'jev/output.json'), 'utf8'));
  assert.deepEqual(proposal.findings.map((f) => f.evidence), [[same], [other], [same]]);
});

test('unsafe and ambiguous tokens are never turned into absence evidence', () => {
  const unsafe = ['/etc/passwd.mjs', '../src/x.mjs', 'src/./x.mjs', 'src//x.mjs', 'src\\x.mjs', 'src/*.mjs', 'https://example.com/src/x.mjs', 'www.example.com/src/x.mjs', 'src/dir/', 'src/Makefile', 'src/x.', 'C:/src/x.mjs', 'README.md'];
  const { root, dir } = gateRepo('code', unsafe.map((t) => `\`${t}\``).join(' '));
  const res = gateRun(root, dir, { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'absent-launcher.mjs') });
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, /^code finding F1 names no file at its head$/);
  assert.equal(res.route.requests, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'evidence/absence')));
});

test('a binary file at the head is present, never verified absence', () => {
  const { root, dir } = gateRepo('code', '`src/blob.bin` cannot be read');
  const res = gateRun(root, dir, { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'absent-launcher.mjs') });
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, /^code finding F1 names no file at its head$/);
  assert.equal(res.route.requests, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'evidence/absence')));
});

test('a finding whose request alone is over 96,000 characters falls back before calling Jev', () => {
  const { root, dir } = gateRepoWith([{ text: 'tighten the rule', pad: 250_000 }]);
  const res = gateRun(root, dir, { HB_JEV_STUB_ANSWER: 'needs-review' });
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, /^finding receipts\/DH-1\/g\.json#F1 alone needs \d+ characters, over the limit of 96000$/);
  assert.equal(res.route.requests, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'jev/request.json')));
});

test('the request limit is 96,000 characters, named as an estimate and not a token count', () => {
  assert.equal(MAX_REQUEST_CHARS, 96_000);
  const source = fs.readFileSync(path.join(repoRoot, 'components/backlog/lib/jev.mjs'), 'utf8');
  assert.match(source, /An estimate, not a token count\. Jev documents a limit of 32,000 tokens/);
  assert.match(source, /three characters per token, which is not measured/);
});

test('the stub refuses requests the installed launcher would refuse, one rule per case', async (t) => {
  const base = () => ({ model: 'jev-1.16.0', state: { goal: 'g' }, questions: { q: { type: 'choice', instructions: 'pick one', criteria: { a: 'a', b: 'b' } } } });
  const png = fs.readFileSync(IMAGE).toString('base64');
  const image = (over = {}) => ({ model: 'jev-1.16.0', state: { goal: 'image-1 shows it' }, questions: { q: { type: 'noul', instructions: 'met?' } }, assets: { 'image-1': { type: 'image', format: 'png', data_base64: png, ...over } } });
  const runStub = (request, { route = 'decide', args = [] } = {}) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'jev-stub-'));
    const file = path.join(dir, 'request.json');
    fs.writeFileSync(file, typeof request === 'string' ? request : JSON.stringify(request));
    return spawnSync(process.execPath, [STUB, route, file, ...args], { encoding: 'utf8', windowsHide: true });
  };
  const refused = (name, request, options) => t.test(name, () => {
    const res = runStub(request, options);
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '{"error":"Request failed validation or transport"}\n');
  });
  const tweak = (change, options) => { const r = base(); change(r); return [r, options]; };

  await t.test('an accepted request answers and exits 0', () => {
    const res = runStub(base());
    assert.equal(res.status, 0, res.stdout);
    assert.equal(JSON.parse(res.stdout).decisions.q.value, 'a');
  });
  await refused('an unknown route', base(), { route: 'compare' });
  await refused('a missing model', tweak((r) => { delete r.model; }));
  await refused('a model other than the requested version', tweak((r) => { r.model = 'jev-1.13.0'; }));
  await refused('an array for state', tweak((r) => { r.state = []; }));
  await refused('no questions', tweak((r) => { r.questions = {}; }));
  await refused('an unknown question type', tweak((r) => { r.questions.q.type = 'rank'; }));
  await refused('empty instructions', tweak((r) => { r.questions.q.instructions = ' '; }));
  await refused('a choice with one label', tweak((r) => { r.questions.q.criteria = { a: 'a' }; }));
  await refused('a choice with 256 labels', tweak((r) => { r.questions.q.criteria = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`l${i}`, `l${i}`])); }));
  await refused('an empty choice description', tweak((r) => { r.questions.q.criteria.b = ''; }));
  await refused('a noul criterion that is not a boolean', tweak((r) => { r.questions.q = { type: 'noul', instructions: 'met?', criteria: 'yes' }; }));
  await refused('assets on the decide route', image(), { route: 'decide' });
  await refused('decide-images without assets', { model: 'jev-1.16.0', state: { goal: 'g' }, questions: { q: { type: 'noul', instructions: 'met?' } } }, { route: 'decide-images' });
  await refused('an asset id missing from state', { ...image(), state: { goal: 'nothing named' } }, { route: 'decide-images' });
  await refused('an unsupported image format', image({ format: 'gif' }), { route: 'decide-images' });
  await refused('non-canonical base64', image({ data_base64: '!!!!' }), { route: 'decide-images' });
  const tiny = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';
  await refused('an image outside 280 to 1568 pixels', image({ data_base64: tiny }), { route: 'decide-images' });
  await t.test('a valid image request answers through decide-images', () => {
    const res = runStub(image(), { route: 'decide-images' });
    assert.equal(res.status, 0, res.stdout);
  });
});

// --- hb task jev-check ---------------------------------------------------------------------------

const withMarker = (p) => {
  fs.mkdirSync(path.join(p.project, '.archon/workflows/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(p.project, MARKER), JSON.stringify({ enabled: true }));
  return p;
};
const openFinding = (p) => task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
const jev = (p) => task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
const check = (p, args, env = {}) => run(p.project, ['jev-check', ...args], { env: { HB_JEV_LAUNCHER: STUB, ...env } });

test('jev-check prints one line per open finding and writes nothing', () => {
  const p = withMarker(fixtures.tasks(1));
  openFinding(p);
  const receipt = jev(p);
  const file = task(p.project, ['show', 'DH-1', '--json']).file;
  const tip = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  const res = check(p, ['DH-1', '--for', 'adjudication']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`^Jev jev-1\\.16\\.0\\n${receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}#F1: accepted \\(selected p=0\\.9\\) cites [0-9a-f]+:${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, [0-9a-f]+:${receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n$`));
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), tip);
  const json = check(p, ['DH-1', '--for', 'adjudication', '--json']);
  assert.equal(json.status, 0);
  const data = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(data), ['id', 'model', 'route', 'decisions']);
  assert.equal(data.route, 'decide');
  assert.deepEqual(data.decisions[0], { receipt, finding: 'F1', disposition: 'accepted', status: 'selected', probability: 0.9, margin: 0.5, references: [`${tip}:${file}`, `${tip}:${receipt}`] });
});

test('jev-check exits 0 when Jev needs review, and fails only when Jev cannot answer', () => {
  const p = withMarker(fixtures.tasks(1));
  openFinding(p);
  const review = check(p, ['DH-1', '--for', 'adjudication'], { HB_JEV_STUB_ANSWER: 'needs-review' });
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /\(needs_review p=0\.9\)/);
  const failed = check(p, ['DH-1', '--for', 'adjudication'], { HB_JEV_LAUNCHER: path.join(TEST_TMP, 'absent.mjs') });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^task: Jev call failed: Jev launcher not found at /);
});

test('jev-check refuses without the release marker or with images it cannot send', () => {
  const off = fixtures.tasks(1);
  openFinding(off);
  const res = check(off, ['DH-1', '--for', 'adjudication']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, 'task: Jev is off in this project; set "jev": true in hornbook.json\n');
  const p = withMarker(fixtures.tasks(1));
  openFinding(p);
  for (const args of [['DH-1', '--for', 'adjudication', '--image', IMAGE], ['DH-1', '--for', 'acceptance', '--image', path.join(TEST_TMP, 'shot.txt')]]) {
    if (args.includes('acceptance')) fs.writeFileSync(path.join(TEST_TMP, 'shot.txt'), 'x');
    const refused = check(p, args);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, 'task: --image takes PNG or JPEG files for --for acceptance\n');
  }
});

test('jev-check acceptance judges the criteria over the receipts, and sends screenshots', () => {
  const p = withMarker(fixtures.at('ACCEPTANCE'));
  const file = task(p.project, ['show', 'DH-1', '--json']).file;
  const tip = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  const keep = path.join(TEST_TMP, `kept-${process.pid}-acceptance.json`);
  const res = check(p, ['DH-1', '--for', 'acceptance'], { HB_JEV_STUB_KEEP: keep });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`^Jev jev-1\\.16\\.0\\n#1: met \\(selected p=0\\.9\\) cites [0-9a-f]+:${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n$`));
  const request = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.equal(request.questions.m0.type, 'noul');
  assert.deepEqual(request.state.criteria.map((c) => c.text), [task(p.project, ['show', 'DH-1', '--json']).sections.acceptance[0].text]);
  assert.ok(Array.isArray(request.state.evidence) && request.state.receipts === undefined);

  const pictured = check(p, ['DH-1', '--for', 'acceptance', '--image', IMAGE, '--json'], { HB_JEV_STUB_KEEP: keep });
  assert.equal(pictured.status, 0, pictured.stderr);
  assert.equal(JSON.parse(fs.readFileSync(`${keep}.argv.json`, 'utf8')).route, 'decide-images');
  const sent = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.equal(sent.assets['image-1'].format, 'png');
  assert.ok(sent.state.images.some((i) => i.ref === IMAGE));
  assert.equal(JSON.parse(pictured.stdout).decisions[0].met, true);

  // Two --image flags both reach the request; each gets its own asset id.
  const second = path.join(TEST_TMP, `second-${process.pid}.png`);
  fs.copyFileSync(IMAGE, second);
  const twice = check(p, ['DH-1', '--for', 'acceptance', '--image', IMAGE, '--image', second], { HB_JEV_STUB_KEEP: keep });
  assert.equal(twice.status, 0, twice.stderr);
  const both = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.deepEqual(Object.keys(both.assets), ['image-1', 'image-2']);
  assert.deepEqual(both.state.images.map((i) => i.ref), [IMAGE, second]);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), tip);
});

test('jev-check refuses an adjudication with nothing open instead of asking an empty question set', () => {
  const p = withMarker(fixtures.at('ACCEPTANCE'));
  const res = check(p, ['DH-1', '--for', 'adjudication', '--subject', 'task']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, 'task: DH-1 has no open material task findings\n');
});

test('jev-check refuses acceptance without a verify receipt', () => {
  const p = withMarker(fixtures.tasks(1));
  const res = check(p, ['DH-1', '--for', 'acceptance']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, 'task: DH-1 has no verify receipt to check\n');
});

test('jev-check acceptance sends bounded evidence, so one huge check no longer fills the request', () => {
  const p = withMarker(fixtures.at('ACCEPTANCE'));
  const receipt = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'verify').receipt;
  const original = JSON.parse(git(p.remote, 'show', `refs/heads/hb/backlog:${receipt}`));
  const big = writeJsonFile(tmp(), 'verify-big.json', { ...original, checks: [...original.checks, { name: 'It works', result: 'passed', source: 'x'.repeat(100_000) }] });
  task(p.project, ['record', 'DH-1', 'verify', '--file', big], { as: 'claude:coord' });
  const keep = path.join(TEST_TMP, `kept-${process.pid}-big.json`);
  const res = check(p, ['DH-1', '--for', 'acceptance'], { HB_JEV_STUB_KEEP: keep });
  assert.equal(res.status, 0, res.stderr);
  const request = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.ok(request.state.evidence.length && requestSize(request) < 20_000);
  assert.ok(request.state.evidence.every((e) => e.text.length <= 1_000), 'the one item that matches is reserved at 1,000 characters');
});

test('jev-check acceptance refuses a request over the limit before any call, when the Final Summary alone is too long', () => {
  const p = withMarker(fixtures.at('ACCEPTANCE'));
  task(p.project, ['accept', 'DH-1', '--channel', `chat: ${'x'.repeat(100_000)}`], { as: 'human:robert' });
  const env = standIn();
  const res = check(p, ['DH-1', '--for', 'acceptance'], env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^task: Jev call failed: the request is \d+ characters, over the limit of 96000\n$/);
  assert.deepEqual(callsLogged(env), []);
});

test('jev-check asks about the code findings from IMPLEMENTING on', () => {
  const p = withMarker(fixtures.at('REVIEW'));
  const status = task(p.project, ['status', 'DH-1', '--json', '--no-fetch']);
  const base = status.batchBaseline;
  const head = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [{ id: 'R1', severity: 'blocker', text: 'src/dh-1/DH-1.txt is wrong' }] })], { as: 'claude:reviewer' });
  const res = check(p, ['DH-1', '--for', 'adjudication', '--subject', 'code', '--json']);
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.decisions[0].finding, 'R1');
});

test('an unavailable reviewed head routes the whole run to the agent after load, before any Jev call', () => {
  const p = withMarker(fixtures.at('REVIEW'));
  const status = task(p.project, ['status', 'DH-1', '--json', '--no-fetch']);
  const head = '0'.repeat(40);
  task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status.batchBaseline, head, findings: [{ id: 'R1', severity: 'blocker', text: '`src/trial.mjs` is missing' }] })], { as: 'claude:reviewer' });
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'jev-load-'));
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: 'run-1' }));
  const env = { ...process.env, ...standIn() };
  const gate = (args) => spawnSync(process.execPath, [GATE, ...args], { cwd: p.project, encoding: 'utf8', env, windowsHide: true });
  const load = gate(['load-findings', art, 'DH-1', 'code']);
  assert.equal(load.status, 0, load.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8')).findings[0].head, head);
  const res = gate(['jev-adjudicate', art]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'agent\n');
  const route = JSON.parse(fs.readFileSync(path.join(art, 'jev/route.json'), 'utf8'));
  assert.match(route.cause, /^code finding R1: reviewed head 0{40} is not available$/);
  assert.equal(route.requests, 0);
  assert.deepEqual(callsLogged(env), []);
  assert.ok(!fs.existsSync(path.join(art, 'evidence/absence')));
});

// --- hb run --check route line ------------------------------------------------------------------

test('inspectProposal reports the route without touching the proposal bytes', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'jev-route-'));
  const bytes = Buffer.from('{"findings":[]}\n');
  fs.writeFileSync(path.join(dir, 'proposal.json'), bytes);
  fs.mkdirSync(path.join(dir, 'jev'));
  const inspect = (route) => {
    fs.writeFileSync(path.join(dir, 'jev/route.json'), JSON.stringify(route));
    return inspectProposal({ verdict: 'passed', artifacts: dir });
  };
  const jev = inspect({ route: 'jev', model: 'jev-1.14.0' });
  assert.equal(jev.digest, createHash('sha256').update(bytes).digest('hex'));
  assert.ok(jev.bytes.equals(bytes));
  assert.deepEqual(jev.by, { route: 'jev', model: 'jev-1.14.0' });
  assert.equal(proposalRouteLine(jev.by), 'proposed by: jev jev-1.14.0');
  fs.rmSync(path.join(dir, 'jev/route.json'));
  const agent = inspectProposal({ verdict: 'passed', artifacts: dir });
  assert.equal(agent.by, undefined);
  assert.equal(proposalRouteLine(agent.by), 'proposed by: agent (unknown)');
  const fallback = inspect({ route: 'agent', cause: 'Jev launcher not found' });
  assert.equal(proposalRouteLine(fallback.by), 'proposed by: agent (Jev launcher not found)');
});

test('the module pins only the jev-1.16.0 version and writes no key', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'components/backlog/lib/jev.mjs'), 'utf8');
  const models = (source.match(/['"]jev-[a-z0-9.-]+['"]/g) ?? []).map((s) => s.slice(1, -1));
  assert.deepEqual([...new Set(models)], ['jev-1.16.0']);
  const request = adjudicationRequest({ task: { ref: 'a:t', text: 't' }, findings: [taskFinding()] }).request;
  assert.ok(!/key|token|secret|authorization/i.test(JSON.stringify(request)));
});
