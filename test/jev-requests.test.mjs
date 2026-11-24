// DH-134: an adjudication run sends as many requests as its findings need within the limit and merges their answers by
// each finding's own question ids; a finding too large alone is refused before any call; hb task jev-check does the same.
// Every call goes to the stand-in launcher, which checks the request with the stub: no network, no key, no installed Jev.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixtures, git, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { callsLogged, gateRepoWith, gateRun, standIn } from './jev-helpers.mjs';
import { MAX_REQUEST_CHARS, requestSize } from '../components/backlog/lib/jev.mjs';

const MARKER = '.archon/workflows/hornbook/.shared/jev.json';
const LIMIT = `over the limit of ${MAX_REQUEST_CHARS}`;
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
// Three findings of 40,000 characters each: two fit in one request, the third starts the next.
const three = [{ text: 'one', pad: 40_000 }, { text: 'two', pad: 40_000 }, { text: 'three', pad: 40_000 }];

test('a run whose findings fit in one request sends one request and records requests: 1', () => {
  const { root, dir } = gateRepoWith([{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
  const env = standIn();
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'jev\n');
  assert.deepEqual(res.route, { route: 'jev', model: 'jev-stub-1.0.0', requests: 1 });
  assert.deepEqual(callsLogged(env).map((c) => c.request), ['request.json']);
  assert.ok(!fs.existsSync(path.join(dir, 'jev/request-2.json')));
  assert.deepEqual(Object.keys(read(path.join(dir, 'jev/request.json')).questions), ['d0', 'c0_0', 'c0_1', 'd1', 'c1_0', 'c1_1', 'd2', 'c2_0', 'c2_1']);
  const proposal = read(path.join(dir, 'jev/output.json'));
  assert.deepEqual(proposal.findings.map((f) => [f.finding, f.disposition, f.evidence]), [
    ['F1', 'accepted', ['evidence/receipts/DH-1/g-1.json']],
    ['F1', 'rejected', ['evidence/receipts/DH-1/g-2.json']],
    ['F1', 'deferred', ['evidence/receipts/DH-1/g-3.json']],
  ]);
});

test('a run over the limit sends consecutive requests and merges each finding its own answers', () => {
  const { root, dir } = gateRepoWith(three);
  const env = standIn();
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'jev\n');
  assert.deepEqual(res.route, { route: 'jev', model: 'jev-stub-1.0.0', requests: 2 });
  assert.deepEqual(callsLogged(env).map((c) => c.request), ['request.json', 'request-2.json']);
  const first = read(path.join(dir, 'jev/request.json'));
  const second = read(path.join(dir, 'jev/request-2.json'));
  assert.deepEqual(Object.keys(first.questions), ['d0', 'c0_0', 'c0_1', 'd1', 'c1_0', 'c1_1']);
  assert.deepEqual(Object.keys(second.questions), ['d2', 'c2_0', 'c2_1']);
  for (const request of [first, second]) assert.ok(requestSize(request) <= MAX_REQUEST_CHARS);
  assert.ok(fs.existsSync(path.join(dir, 'jev/response-2.json')));
  const proposal = read(path.join(dir, 'jev/output.json'));
  assert.deepEqual(proposal.findings.map((f) => [f.receipt, f.disposition, f.evidence]), [
    ['receipts/DH-1/g-1.json', 'accepted', ['evidence/receipts/DH-1/g-1.json']],
    ['receipts/DH-1/g-2.json', 'rejected', ['evidence/receipts/DH-1/g-2.json']],
    ['receipts/DH-1/g-3.json', 'deferred', ['evidence/receipts/DH-1/g-3.json']],
  ]);
});

test('a finding too large alone is refused before any call, wherever it stands in the run', () => {
  const { root, dir } = gateRepoWith([{ text: 'one' }, { text: 'two', pad: 100_000 }]);
  const env = standIn();
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, new RegExp(`^finding receipts/DH-1/g-2\\.json#F1 alone needs \\d+ characters, ${LIMIT}$`));
  assert.equal(res.route.requests, 0);
  assert.deepEqual(callsLogged(env), []);
});

test('a failed second request stops the run, falls back with its cause and writes no proposal', () => {
  const { root, dir } = gateRepoWith(three);
  const env = standIn({ fail: 2 });
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'agent\n');
  assert.equal(res.route.cause, 'Jev failed: Request failed validation or transport');
  assert.equal(res.route.requests, 2);
  assert.equal(callsLogged(env).length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'jev/response.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'jev/response-2.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'jev/output.json')));
});

test('a second answer that names another model stops the run', () => {
  const { root, dir } = gateRepoWith(three);
  const env = standIn({ model: { 2: 'jev-stub-2.0.0' } });
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'agent\n');
  assert.equal(res.route.cause, 'Jev answered with jev-stub-2.0.0 after jev-stub-1.0.0; a run uses one model');
  assert.equal(res.route.requests, 2);
  assert.ok(!fs.existsSync(path.join(dir, 'jev/output.json')));
});

test('a decision left unselected in a later request stops the run', () => {
  const { root, dir } = gateRepoWith(three);
  const env = standIn({ review: 2 });
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'agent\n');
  assert.equal(res.route.cause, 'Jev needs review on d2');
  assert.equal(res.route.requests, 2);
  assert.ok(!fs.existsSync(path.join(dir, 'jev/output.json')));
});

test('an exception after a call keeps the calls already started in the route record', () => {
  const { root, dir } = gateRepoWith(three);
  // The stand-in makes request-2.json a folder during call 1, so the gate cannot write the second request.
  const env = standIn({ blockNext: 1 });
  const res = gateRun(root, dir, env);
  assert.equal(res.stdout, 'agent\n');
  assert.match(res.route.cause, /^Jev step failed: /);
  assert.equal(res.route.requests, 1);
  assert.equal(callsLogged(env).length, 1);
});

// --- hb task jev-check over a split --------------------------------------------------------------

const check = (p, args, env = {}) => run(p.project, ['jev-check', ...args], { env });

// Each finding gets its own grill receipt; pad adds characters to that receipt only.
function jevCheckRepo(findings) {
  const p = fixtures.tasks(1);
  fs.mkdirSync(path.join(p.project, '.archon/workflows/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(p.project, MARKER), JSON.stringify({ enabled: true }));
  findings.forEach((f, k) => {
    const body = { findings: [{ id: 'F1', severity: 'blocker', text: `tighten ${k}` }], ...(f.pad && { note: 'x'.repeat(f.pad) }) };
    task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), `g-${k}.json`, body)], { as: 'claude:reviewer', env: { HB_SESSION: `s-rev-${k}` } });
  });
  return p;
}

test('jev-check over a split prints one line per finding, in order, and writes nothing', () => {
  const p = jevCheckRepo([{ pad: 50_000 }, { pad: 50_000 }]);
  const tip = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  const env = standIn();
  const res = check(p, ['DH-1', '--for', 'adjudication'], env);
  assert.equal(res.status, 0, res.stderr);
  const [head, ...rows] = res.stdout.trim().split('\n');
  assert.equal(head, 'Jev jev-stub-1.0.0');
  const cited = rows.map((l) => /^(\S+)#F1: (\w+) \(selected p=0\.9\) cites (\S+)$/.exec(l));
  assert.deepEqual(cited.map((m) => m?.[2]), ['accepted', 'rejected']);
  assert.deepEqual(cited.map((m) => m[3]), cited.map((m) => `${tip}:${m[1]}`));
  assert.deepEqual(callsLogged(env).map((c) => c.request), ['request.json', 'request-2.json']);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), tip);
});

test('jev-check exits 1 and writes nothing when a request of the split fails', () => {
  const p = jevCheckRepo([{ pad: 50_000 }, { pad: 50_000 }]);
  const tip = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  const env = standIn({ fail: 2 });
  const res = check(p, ['DH-1', '--for', 'adjudication'], env);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, 'task: Jev call failed: Jev failed: Request failed validation or transport\n');
  assert.equal(callsLogged(env).length, 2);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), tip);
});

test('jev-check names a finding too large alone and sends nothing', () => {
  const p = jevCheckRepo([{ pad: 0 }, { pad: 100_000 }]);
  const env = standIn();
  const res = check(p, ['DH-1', '--for', 'adjudication'], env);
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`^task: Jev call failed: finding receipts/DH-1/\\S+\\.json#F1 alone needs \\d+ characters, ${LIMIT}\\n$`));
  assert.deepEqual(callsLogged(env), []);
});
