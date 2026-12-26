// DH-104: Jev requests replayed from the DH-102 adjudication and the DH-98 acceptance check: per-candidate citations, each
// text sent once, bounded file passages, and per-criterion acceptance evidence. Every request goes to the stub launcher, which
// validates it as the installed one does and calls no service; nothing here reads ~/.archon or reaches a network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import {
  MAX_CRITERION_CHARS, STOPWORDS, acceptanceRequest, acceptanceSources, adjudicationAnswers, adjudicationRequest, codePassages, criterionEvidence,
  receiptCite, requestSize, termsOf, toProposalOutput,
} from '../components/backlog/lib/jev.mjs';

const FIXTURES = path.join(import.meta.dirname, 'fixtures/jev');
const STUB = path.join(FIXTURES, 'stub.mjs');
const read = (...p) => fs.readFileSync(path.join(FIXTURES, ...p), 'utf8');
const readJson = (...p) => JSON.parse(read(...p));

// Every string value of a request, to count how often a text is sent.
const strings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
};
const sentOnce = (request, text) => strings(request).filter((s) => s === text).length;

// Both fixtures are built once per file; a case that changes a repository copies it first.
function repo(files) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'jev-evidence-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  const commit = (tree, message) => {
    for (const [file, text] of Object.entries(tree)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', message);
    return git(root, 'rev-parse', 'HEAD');
  };
  return { root, commit };
}

// --- DH-102 adjudication -------------------------------------------------------------------------------------

const dh102 = (() => {
  const { root, commit } = repo({});
  const head = commit({
    'docs/testing.md': read('dh-102/files/docs/testing.md'),
    'test/backlog-claim-restart.test.mjs': read('dh-102/files/test/backlog-claim-restart.test.mjs.txt'),
  }, 'DH-102 head');
  const receipt = readJson('dh-102/review-receipt.json');
  const receiptText = read('dh-102/review-receipt.json');
  const taskRef = 'ledger:tasks/dh-102.md';
  const receiptRef = 'ledger:receipts/DH-102/review.json';
  const open = receipt.findings.map((f) => ({ receipt: 'receipts/DH-102/review.json', finding: f.id, severity: f.severity, text: f.text, head }));
  const passages = codePassages(root, open);
  const task = { ref: taskRef, text: read('dh-102/task.md') };
  const findings = open.map((f, i) => ({
    ...f, index: i, cites: [{ ...task, kind: 'task' }, receiptCite(receiptRef, receiptText), ...passages[i]],
  }));
  return { head, task, receiptText, passages, findings, request: adjudicationRequest({ task, findings }).request };
})();

const runStub = (request, route = 'decide', env = {}) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'jev-evidence-req-'));
  const file = path.join(dir, 'request.json');
  fs.writeFileSync(file, JSON.stringify(request));
  const res = spawnSync(process.execPath, [STUB, route, file, '--live'], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  removeFolder(dir);
  return res;
};

test('DH-102: each finding gets a disposition and one yes/no question per candidate, told apart by ref and description', () => {
  const { request, head } = dh102;
  assert.deepEqual(Object.keys(request.questions), ['d0', 'c0_0', 'c0_1', 'c0_2', 'c0_3', 'd1', 'c1_0', 'c1_1', 'c1_2']);
  assert.deepEqual(Object.keys(request.questions).filter((id) => id.startsWith('c')).map((id) => request.questions[id].type), Array(7).fill('noul'));
  const [docs, code] = [request.questions.c0_2.instructions, request.questions.c0_3.instructions];
  assert.notEqual(docs, code);
  assert.match(docs, new RegExp(`the file docs/testing\\.md at commit ${head} \\(${head}:docs/testing\\.md\\)`));
  assert.match(code, new RegExp(`the file test/backlog-claim-restart\\.test\\.mjs at commit ${head} \\(${head}:test/backlog-claim-restart\\.test\\.mjs\\)`));
  assert.match(request.questions.c0_0.instructions, /^Does the task file \(ledger:tasks\/dh-102\.md\)/);
  assert.match(request.questions.c0_1.instructions, /the finding's source receipt \(ledger:receipts\/DH-102\/review\.json\)/);
  assert.equal(runStub(request).status, 0, 'the stub accepts the request as the installed launcher would');
});

test('DH-102: the task, the receipt and each file passage are each one string in the request', () => {
  const { request, task, receiptText, passages } = dh102;
  assert.equal(sentOnce(request, task.text), 1);
  assert.equal(sentOnce(request, receiptText), 1);
  const [docs, code] = passages[0];
  assert.equal(passages[1][0], code, 'findings naming one file share its passage');
  for (const p of [docs, code]) assert.equal(sentOnce(request, p.text), 1, p.ref);
  assert.deepEqual(request.state.evidence.map((e) => e.ref), ['ledger:receipts/DH-102/review.json', docs.ref, code.ref]);
  assert.equal(request.state.task.text, task.text);
  assert.deepEqual(request.state.findings.map((f) => f.cites.length), [4, 3]);
});

test('DH-102: the passages are bounded and the request is at most half of the recorded 89,244 characters', () => {
  const { request, passages } = dh102;
  const [docs, code] = passages[0];
  assert.equal(docs.text.length, 6000, 'a file over 6,000 characters is cut to 6,000');
  assert.equal(docs.startLine, 1, 'no finding names a line in it, so it starts at its head');
  assert.equal(code.text, read('dh-102/files/test/backlog-claim-restart.test.mjs.txt'), 'a shorter file is sent whole');
  assert.equal(code.startLine, 1);
  const size = requestSize(request);
  assert.ok(size <= 44_622, `${size} characters`);
  assert.ok(size < 89_244);
});

test('DH-102: citation answers never send the run to the agent', () => {
  const { findings } = dh102;
  const base = { d0: { status: 'selected', value: 'accepted', probability: 0.93, margin: 0.4 }, d1: { status: 'selected', value: 'accepted', probability: 0.86, margin: 0.3 } };
  const refs = (f) => f.cites.map((c) => c.ref);
  const all = { ...base, ...Object.fromEntries(findings.flatMap((f, i) => f.cites.map((_, k) => [`c${i}_${k}`, { status: 'selected', value: true }]))) };
  assert.deepEqual(toProposalOutput(findings, all, { model: 'm' }).findings.map((f) => f.evidence), findings.map(refs));
  const none = { ...base, ...Object.fromEntries(findings.flatMap((f, i) => f.cites.map((_, k) => [`c${i}_${k}`, { status: 'selected', value: false }]))) };
  assert.deepEqual(toProposalOutput(findings, none, { model: 'm' }).findings.map((f) => f.evidence), [['ledger:receipts/DH-102/review.json'], ['ledger:receipts/DH-102/review.json']]);
  const mixed = { ...base, c0_0: { status: 'needs_review', value: true }, c0_3: { status: 'selected', value: true } };
  assert.deepEqual(adjudicationAnswers(findings, mixed).map((r) => r.references), [[findings[0].cites[0].ref, findings[0].cites[3].ref], ['ledger:receipts/DH-102/review.json']]);
});

// --- DH-98 acceptance ----------------------------------------------------------------------------------------

// The stand-in repository: two commits stand for the verify receipt's range.base and range.head.
const dh98 = (() => {
  const { root, commit } = repo({});
  const folder = (side) => {
    const out = {};
    const walk = (dir) => fs.readdirSync(path.join(FIXTURES, 'dh-98/files', side, dir), { withFileTypes: true }).forEach((e) => {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else out[rel.replace(/\.txt$/, '').replaceAll('\\', '/')] = read('dh-98/files', side, rel);
    });
    walk('');
    return out;
  };
  const base = commit(folder('base'), 'DH-98 base');
  const head = commit(folder('head'), 'DH-98 head');
  const verify = { ...readJson('dh-98/verify-receipt.json'), range: { base, head }, reviewedHead: head, integrated: head };
  const task = read('dh-98/task.md');
  const criteria = [...task.split('<!-- AC:BEGIN -->')[1].split('<!-- AC:END -->')[0].matchAll(/^- \[ \] #(\d+) (.+)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
  const ref = (name) => `ledger:receipts/DH-98/${name}.json`;
  const reviews = [{ ref: ref('review'), type: 'review', receipt: readJson('dh-98/review-receipt.json') }];
  const sources = acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt: verify }, reviews });
  const goal = 'Say whether each acceptance criterion is met by the task, its final summary and the evidence listed for it, citing the reference that best shows it.';
  const summary = read('dh-98/summary.md');
  const built = acceptanceRequest({ goal, task: { ref: 'ledger:tasks/dh-98.md', text: task }, summary, criteria, verify: { ref: ref('verify') }, sources });
  return { root, commit, base, head, verify, task, summary, criteria, ref, reviews, sources, built, request: built.request };
})();

test('DH-98: the task and the summary are sent once, with a deduplicated evidence list and each criterion\'s refs', () => {
  const { request, task, summary, criteria } = dh98;
  assert.equal(criteria.length, 16);
  assert.equal(sentOnce(request, task), 1);
  assert.equal(sentOnce(request, summary), 1);
  assert.equal(request.state.receipts, undefined);
  const refs = request.state.evidence.map((e) => e.ref);
  assert.equal(new Set(refs).size, refs.length);
  assert.deepEqual(request.state.criteria.map((c) => c.text), criteria.map((c) => c.text));
  for (const c of request.state.criteria) for (const r of c.refs) assert.ok(refs.includes(r), r);
  for (const e of request.state.evidence) assert.deepEqual(Object.keys(e).filter((k) => !['ref', 'kind', 'description', 'text'].includes(k)), []);
  for (const c of request.state.criteria) {
    const sent = c.refs.reduce((n, r) => n + request.state.evidence.find((e) => e.ref === r).text.length, 0);
    assert.ok(sent <= MAX_CRITERION_CHARS, `${c.text.slice(0, 30)}: ${sent}`);
  }
  assert.equal(runStub(request).status, 0, 'the stub accepts the request');
});

test('DH-98: the m<i> question names the task, the summary and the evidence; c<i> offers the deduplicated labels', () => {
  const { request, criteria, ref } = dh98;
  for (let i = 0; i < criteria.length; i++) {
    assert.equal(request.questions[`m${i}`].type, 'noul');
    assert.match(request.questions[`m${i}`].instructions, /met by the task, the summary and the evidence listed for it in state/);
    const labels = Object.keys(request.questions[`c${i}`].criteria);
    assert.deepEqual(labels, [...new Set(['ledger:tasks/dh-98.md', ref('verify'), ...request.state.criteria[i].refs])]);
    assert.ok(labels.length >= 2);
  }
  assert.equal(dh98.built.route, 'decide');
});

test('DH-98: a criterion naming a file and a test file carries the check, the test titles and the diff hunks', () => {
  const { sources, criteria, head, ref } = dh98;
  const one = criterionEvidence(criteria[0].text, sources);
  assert.deepEqual([...new Set(one.map((e) => e.kind))].filter((k) => k === 'test' || k === 'diff'), ['test', 'diff'], 'the sources keep their order');
  const hunks = one.filter((e) => e.kind === 'diff');
  // the first hunk is reserved; the second is dropped because the matching findings left under 200 characters of room
  assert.deepEqual(hunks.map((h) => [h.ref, h.description]), [[`${head}:docs/workflows.md`, 'diff of docs/workflows.md']]);
  assert.ok(total(one) <= MAX_CRITERION_CHARS && total(one) > MAX_CRITERION_CHARS - 200);
  assert.ok(hunks.every((h) => h.text.startsWith('@@')));
  assert.match(hunks[0].text, /\+## Jev mode/);
  assert.equal(one.find((e) => e.kind === 'test').ref, `${head}:test/workflows-doc.test.mjs:3`, 'the first matching title is reserved');
  const test = sources.tests.find((e) => e.ref.endsWith(':5'));
  assert.equal(test.ref, `${head}:test/workflows-doc.test.mjs:5`);
  assert.equal(test.description, 'test every model node has a row in the Jev mode inventory');
  assert.equal(test.text, 'every model node has a row in the Jev mode inventory — passed');
  const last = criterionEvidence(criteria[15].text, sources);
  assert.deepEqual([last[0].kind, last[0].ref, last[0].description, last[0].text.split(':')[0]], ['check', `${ref('verify')}#check-1`, 'check npm test on the integrated head in the verify receipt', 'passed']);
  assert.ok(last.every((e) => e.kind !== 'diff'), 'no path in the criterion, so no hunk');
});

test('DH-98: describe, it and t.test titles count, and a test result without a test check is not recorded', () => {
  const { root, head, ref, verify, reviews } = dh98;
  const titles = acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt: verify }, reviews }).tests.map((t) => t.description);
  assert.deepEqual(titles, [
    'test the workflows document names every node',
    'test every model node has a row in the Jev mode inventory',
    'test the Jev mode inventory',
    'test says Jev only for harness-adjudicate.propose and the two checks',
    'test gives each row its output and reason',
    'test hb validate passes on a release with jev set',
    'test rendered workflows hold no #hb-jev line',
  ]);
  const unrecorded = acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt: { ...verify, checks: [{ name: 'lint', result: 'passed', source: 'ok' }] } }, reviews });
  assert.ok(unrecorded.tests.every((t) => t.text.endsWith(' — not recorded')));
  // The verified head is range.head, else reviewedHead, else integrated.
  const heads = (receipt) => acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt }, reviews }).tests.length;
  const { range, ...noRange } = verify;
  assert.equal(heads(noRange), 7);
  assert.equal(heads({ ...noRange, reviewedHead: dh98.base }), 1);
  const { reviewedHead, ...noReviewed } = noRange;
  assert.equal(heads({ ...noReviewed, integrated: dh98.base }), 1);
  assert.equal(acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt: noRange }, reviews }).hunk('docs/workflows.md'), null, 'no range, no hunks');
  assert.equal(head.length, 40);
});

test('DH-98: review and recheck findings match whole words and carry their verdict or subject', () => {
  const { root, ref, verify, reviews } = dh98;
  const recheck = { ref: ref('recheck'), type: 'recheck', receipt: { subject: 'task', findings: [{ id: 'R1', severity: 'should', text: 'The zebra table lacks a row for the acceptance check.' }] } };
  const sources = acceptanceSources({ repo: root, verify: { ref: ref('verify'), receipt: verify }, reviews: [...reviews, recheck] });
  const found = criterionEvidence('Zebra', sources).filter((e) => e.kind === 'finding');
  assert.deepEqual(found.map((e) => [e.ref, e.description]), [[`${ref('recheck')}#R1`, 'finding R1 in the recheck receipt']]);
  assert.equal(found[0].text, 'The zebra table lacks a row for the acceptance check.\nsubject task');
  const review = sources.findings.filter((e) => e.ref.startsWith(ref('review')));
  assert.equal(review.length, 4);
  assert.ok(review.every((e) => e.text.endsWith('\nverdict approve')));
  assert.equal(criterionEvidence('zebras', sources).length, 0, 'whole words only: zebras is not zebra');
});

test('the terms of a criterion drop function words and short tokens: that is filtered, test is not', () => {
  assert.ok(STOPWORDS.has('that') && !STOPWORDS.has('test'));
  assert.deepEqual(termsOf('That the npm Test passes, and that it WORKS'), ['test', 'passes', 'works']);
  const sources = {
    checks: [{ ref: 'v#check-0', kind: 'check', description: 'check unit in the verify receipt', text: 'passed: ok', match: 'that unit' }, { ref: 'v#check-1', kind: 'check', description: 'check test in the verify receipt', text: 'passed: ok', match: 'npm test' }],
  };
  assert.deepEqual(criterionEvidence('It is that', sources), [], 'a filtered term matches nothing');
  assert.deepEqual(criterionEvidence('The test', sources).map((e) => e.ref), ['v#check-1'], 'an unfiltered term matches');
});

// --- the cap -------------------------------------------------------------------------------------------------

const item = (kind, n, size) => ({ ref: `r-${kind}-${n}`, kind, description: `${kind} ${n}`, text: `${n}`.repeat(size), match: 'term' });
const total = (items) => items.reduce((n, e) => n + e.text.length, 0);

test('a criterion with no match has no evidence, and its choice still has two labels', () => {
  assert.deepEqual(criterionEvidence('Nothing here matches', { checks: [item('check', 1, 10)] }), []);
  const { request } = acceptanceRequest({
    goal: 'g', task: { ref: 'task:1', text: 't' }, criteria: [{ text: 'Nothing here matches' }], verify: { ref: 'verify:1' }, sources: { checks: [item('check', 1, 10)] },
  });
  assert.deepEqual(request.state.criteria, [{ text: 'Nothing here matches', refs: [] }]);
  assert.deepEqual(request.state.evidence, []);
  assert.deepEqual(Object.keys(request.questions.c0.criteria), ['task:1', 'verify:1']);
});

test('an item over its room is truncated, not sent whole, and the first item of a kind is reserved first', () => {
  const sources = { checks: [item('check', 1, 5000), item('check', 2, 5000)], findings: [item('finding', 1, 5000)], tests: [item('test', 1, 5000), item('test', 2, 300)], paths: ['a.mjs'], hunk: () => item('diff', 1, 5000) };
  const evidence = criterionEvidence('A term in a.mjs', sources);
  const lengths = Object.fromEntries(evidence.map((e) => [e.ref, e.text.length]));
  // the four first items are reserved at 1,000 each, so no room is left for the others
  assert.deepEqual(lengths, { 'r-check-1': 1000, 'r-finding-1': 1000, 'r-test-1': 1000, 'r-diff-1': 1000 });
  assert.ok(evidence.every((e) => e.text.endsWith('… (truncated)')));
  assert.equal(total(evidence), MAX_CRITERION_CHARS);
  // a short first item leaves room: the next item is cut to fit it, and an item with under 200 characters of room is dropped
  const roomy = criterionEvidence('A term', { checks: [item('check', 1, 100), item('check', 2, 5000), item('check', 3, 5000), item('check', 4, 50)] });
  assert.deepEqual(roomy.map((e) => [e.ref, e.text.length]), [['r-check-1', 100], ['r-check-2', 3900]]);
  const tight = criterionEvidence('A term', { checks: [item('check', 1, 100), item('check', 2, 3750), item('check', 3, 500)] });
  assert.deepEqual(tight.map((e) => [e.ref, e.text.length]), [['r-check-1', 100], ['r-check-2', 3750]], 'only 150 characters remain, under 200, so the last item is dropped');
});

test('a criterion with many matching tests still carries its diff hunk', () => {
  const tests = Array.from({ length: 60 }, (_, n) => item('test', n + 1, 120));
  const evidence = criterionEvidence('A term in a.mjs', { tests, paths: ['a.mjs'], hunk: () => ({ ...item('diff', 1, 2500) }) });
  assert.equal(evidence.at(-1).kind, 'diff');
  assert.equal(evidence.at(-1).text.length, 1000, 'the reserved hunk is cut to 1,000 characters');
  assert.ok(evidence.filter((e) => e.kind === 'test').length > 1);
  assert.ok(total(evidence) <= MAX_CRITERION_CHARS);
});

test('a diff hunk over 3,000 characters is cut with the marker', () => {
  const { root, commit } = repo({});
  const base = commit({ 'a.mjs': 'one\n' }, 'base');
  const head = commit({ 'a.mjs': Array.from({ length: 800 }, (_, i) => `line ${i}`).join('\n') }, 'head');
  const sources = acceptanceSources({ repo: root, verify: { ref: 'v', receipt: { range: { base, head }, checks: [] } } });
  const hunk = sources.hunk('a.mjs');
  assert.equal(hunk.text.length, 3000);
  assert.ok(hunk.text.endsWith('… (truncated)') && hunk.text.startsWith('@@'));
  assert.equal(sources.hunk('missing.mjs'), null);
});

test('an item shared by two criteria is listed once, with the shorter text', () => {
  const sources = { checks: [item('check', 1, 3000)], findings: [item('finding', 1, 500)] };
  const { request } = acceptanceRequest({
    goal: 'g', task: { ref: 'task:1', text: 't' }, criteria: [{ text: 'A term' }, { text: 'Another term' }], verify: { ref: 'verify:1' }, sources,
  });
  assert.deepEqual(request.state.evidence.map((e) => e.ref), ['r-check-1', 'r-finding-1']);
  assert.deepEqual(request.state.criteria.map((c) => c.refs), [['r-check-1', 'r-finding-1'], ['r-check-1', 'r-finding-1']]);
});
