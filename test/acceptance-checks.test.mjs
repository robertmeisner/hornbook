// DH-2212: hb acceptance prints the acceptance packet's test commands for a delivered task, and never a command without
// a file; it reads the ledger only and works while a landing holds the delivery lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { acceptanceLookup, acceptanceOutput } from '../src/acceptance-checks.mjs';
import { releasePath } from '../src/project.mjs';
import { sharedWorkflowFile } from '../src/names.mjs';
import { readsOnly } from '../src/session.mjs';
import { acquireDeliveryLock, lockProcess, lockRecord } from '../src/task-launch.mjs';
import { writeJson } from '../src/util.mjs';

const VERIFY = 'receipts/DH-1/verify/01.json';
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One repository for the file: r1 configures singleTest, r0 does not. A run of test/x.test.mjs would leave a marker.
const project = fs.mkdtempSync(path.join(TEST_TMP, 'acceptance-'));
const marker = path.join(project, 'ran');
git(project, 'init', '-q');
for (const [file, body] of Object.entries({ 'test/x.test.mjs': `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, '');\n`, 'test/sub/y.test.mjs': '' })) {
  fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  fs.writeFileSync(path.join(project, file), body);
}
git(project, 'add', '-A');
git(project, 'commit', '-q', '-m', 'head');
const head = git(project, 'rev-parse', 'HEAD');
writeJson(sharedWorkflowFile(releasePath(project, 'r1'), 'check-tiers.json'), { full: { test: 'npm test' }, singleTest: ['npm', 'test', '--', '{test}'] });
writeJson(sharedWorkflowFile(releasePath(project, 'r0'), 'check-tiers.json'), { full: { test: 'npm test' } });

const criteria = (...texts) => texts.map((text) => ({ checked: false, text }));
const NAMED = criteria('`node --test test/x.test.mjs`: red before, green after.', 'The bare file `y.test.mjs` passes.', 'The guide names the option.');

// The ledger reads are stubbed; every task-script call is kept.
function lookup({ acceptance = NAMED, history = [{ task: 'DH-1', type: 'verify', receipt: VERIFY }], ignored = [], release = 'r1' } = {}) {
  const calls = [];
  const deps = {
    task: (_p, args) => {
      calls.push(args);
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { title: 't' }, sections: { acceptance } };
      if (args[0] === 'status') return { ledger: 'l', version: 'v', stage: 'ACCEPTANCE', ignored };
      if (args[0] === 'history') return { ledger: 'l', history };
      throw new Error(`unexpected task call ${args.join(' ')}`);
    },
    readReceipt: (_p, _l, file) => (file === VERIFY ? { task: 'DH-1', type: 'verify', integrated: head, reviewedHead: head } : null),
    active: () => ({ release }),
  };
  return { result: acceptanceLookup(project, 'DH-1', deps), calls };
}

test('a delivered task prints one ready command per named test file, a bare name resolved at the integrated commit', () => {
  const { result } = lookup();
  const out = acceptanceOutput(result);
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, 'npm test -- test/x.test.mjs\nnpm test -- test/sub/y.test.mjs\n');
  assert.match(out.stderr, new RegExp(`integrated commit: ${head}`));
  assert.match(out.stderr, /never run the whole suite again/);
  const json = acceptanceOutput(result, { json: true });
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout), {
    task: 'DH-1', version: 'v', stage: 'ACCEPTANCE', verify: VERIFY, integrated: head, files: ['test/x.test.mjs', 'test/sub/y.test.mjs'],
    unresolved: [], commands: ['npm test -- test/x.test.mjs', 'npm test -- test/sub/y.test.mjs'], note: result.note,
  });
});

test('with no command to print it exits 1 with the reason on standard error and nothing on standard output', () => {
  const cases = [
    // The only verify receipt is one the ledger ignored, so none counts.
    ['no counted verify receipt', { history: [{ task: 'DH-1', type: 'verify', receipt: VERIFY }], ignored: [{ receipt: VERIFY }] }, /no counted verify receipt/],
    ['no verify receipt at all', { history: [] }, /no counted verify receipt/],
    ['criteria naming no test file', { acceptance: criteria('The guide names the option.') }, /name no test file/],
    ['no singleTest in the release', { release: 'r0' }, /configures no singleTest/],
    ['an unresolved bare name only', { acceptance: criteria('`z.test.mjs` passes.') }, /no named test file resolves/],
  ];
  for (const [what, opts, reason] of cases) {
    const out = acceptanceOutput(lookup(opts).result);
    assert.equal(out.code, 1, what);
    assert.equal(out.stdout, '', what);
    assert.match(out.stderr, reason, what);
  }
  assert.match(acceptanceOutput(lookup({ acceptance: criteria('`z.test.mjs` passes.') }).result).stderr, /unresolved: z\.test\.mjs: no tracked file has this name/);
  const json = acceptanceOutput(lookup({ acceptance: criteria('The guide names the option.') }).result, { json: true });
  assert.equal(json.code, 1);
  const body = JSON.parse(json.stdout);
  assert.deepEqual(body.commands, []);
  assert.ok(typeof body.reason === 'string' && body.reason.length > 0, json.stdout);
  // A field it could not read is null.
  assert.equal(JSON.parse(acceptanceOutput(lookup({ history: [] }).result, { json: true }).stdout).integrated, null);
});

test('it reads only the ledger, runs no test and works while a landing holds the delivery lock', () => {
  const lock = path.join(project, '.git/hb/delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const other = lockRecord(lock, 'DH-2', 'codex:lander');
  const held = acquireDeliveryLock(lock, 'DH-2', 'codex:lander', other.body, { current: other.current, readProcess: lockProcess });
  assert.equal(held.blocked, undefined, JSON.stringify(held.blocked));
  try {
    const { result, calls } = lookup();
    assert.equal(acceptanceOutput(result).code, 0, result.reason);
    assert.deepEqual([...new Set(calls.map((c) => c[0]))].sort(), ['history', 'show', 'status']);
    assert.equal(fs.existsSync(marker), false, 'no test ran');
    assert.equal(fs.readFileSync(lock, 'utf8'), other.body, 'the landing keeps its lock');
  } finally {
    other.release(lock);
  }
  assert.equal(readsOnly('acceptance', ['DH-1']), true);
});
