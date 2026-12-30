import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { archon, exe, git, ROOT, RUN, stage } from './run-retrospective-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const sourceRun = '0a1b2c3d-0000-4000-8000-000000000002';
const workflow = 'hornbook-selftest';
const branch = 'hb/hornbook-selftest-1';
const source = (name) => JSON.stringify(pathToFileURL(path.join(ROOT, 'src', name + '.mjs')).href);
const home = archon().HB_HOME;
const bin = path.join(home, '.dev-harness/tools/archon/test', exe);
const shim = path.join(TEST_TMP, 'engine.cjs');
fs.writeFileSync(shim, `if (process.execPath === ${JSON.stringify(bin)}) {
  const fs = require('node:fs');
  const run = JSON.parse(fs.readFileSync(process.env.HB_TEST_DETAIL));
  const [cmd, sub, id] = process.argv.slice(1);
  switch (require('node:path').basename(cmd)) {
    case 'workflow':
      if (sub === 'run' && id === run.workflow_name) process.exit(0);
      if (sub === 'get' && id === run.id) fs.writeSync(1, JSON.stringify(run));
      else if (sub === 'runs') {
        const runs = [run];
        if (process.env.SCENARIO === 'adopt') runs.push({ ...run, id: '${sourceRun}', status: 'failed' });
        fs.writeSync(1, JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
      }
      else process.exit(2);
      break;
    case 'complete':
      if (sub !== '${branch}') process.exit(2);
      const git = (...args) => require('node:child_process').execFileSync('git', args, { windowsHide: true });
      git('worktree', 'remove', run.working_path);
      git('branch', '-d', sub);
      break;
    default: process.exit(2);
  }
  process.exit(0);
}`);

// Interpose after the supervisor's journal lookup, before its real check takes the lock.
const driver = `
  import { mock } from 'node:test';
  import * as engine from ${source('verdict-recording')};
  import * as clean from ${source('clean')};
  const scenario = process.env.SCENARIO;
  mock.module(${source('verdict-recording')}, { namedExports: { ...engine, async checkRun(...args) {
    if (scenario === 'other') console.log('other verdict', (await engine.checkRun(args[0], args[1], 'codex:other')).verdict);
    const result = await engine.checkRun(...args);
    if (scenario === 'pending') result.proposal = { digest: 'pending' };
    return result;
  } } });
  mock.module(${source('clean')}, { namedExports: { ...clean, retireRun(...args) {
    console.log('retirement attempt');
    if (scenario === 'error') throw new Error('fixture cleanup failure');
    return clean.retireRun(...args);
  } } });
  await (await import(${source('detach')})).supervise();
`;

function finish(scenario) {
  const kind = scenario === 'tryout' ? 'hornbook-tryout' : workflow;
  const status = ['failed', 'cancelled'].includes(scenario) ? scenario : 'completed';
  const { p, detail, artifacts } = stage({ workflow: kind, status, gate: scenario === 'blocked' ? 'failed' : 'completed',
    improvement: { retrospective: 'off' }, seed: false });
  const run = JSON.parse(fs.readFileSync(detail));
  const wt = run.working_path;
  const neighbor = wt + '-neighbor';
  git(p, 'clone', '-q', '--bare', '.', wt + '-origin');
  git(p, 'remote', 'add', 'origin', wt + '-origin');
  fs.renameSync(wt, wt + '-files');
  git(p, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-selftest-2', neighbor, 'main');
  fs.cpSync(wt + '-files', wt, { recursive: true });
  fs.appendFileSync(path.join(p, '.git/info/exclude'), '\n.archon/\n');
  if (scenario === 'dirty') fs.writeFileSync(path.join(wt, 'mine'), 'keep');
  const record = path.join(artifacts, 'run-record.json');
  if (scenario === 'stored') fs.writeFileSync(record, JSON.stringify({ run: RUN, workingPath: wt + '-gone', verdict: 'passed', status }));
  fs.writeFileSync(detail, JSON.stringify({ ...run, id: RUN, user_message: 'selftest' }));
  const journal = path.join(p, '.harness/runs.jsonl');
  const blocked = JSON.stringify({ run: sourceRun, workflow, verdict: 'blocked' });
  if (scenario === 'adopt') {
    const launch = { launch: 'adoption', run: RUN, workflow, recovery: 'adopt', attempt: 1, sourceRun };
    fs.writeFileSync(journal, blocked + '\n' + JSON.stringify(launch) + '\n');
  }
  const log = path.join(p, 'supervisor.log');
  const fd = fs.openSync(log, 'w');
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', driver], {
    cwd: p, stdio: ['pipe', fd, 'pipe'], encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_HOME: home, HB_TEST_DETAIL: detail, SCENARIO: scenario, NODE_OPTIONS: '--require="' + shim.replaceAll('\\', '/') + '"' },
    input: JSON.stringify({ project: p, bin, workflow: kind, expectedRun: RUN, args: [], log, token: randomBytes(12).toString('hex'),
      actor: scenario === 'unrecorded' ? null : 'codex:tester', timing: { heartbeatMs: 60000, spendMs: 60000, readMs: 30000 } }),
  });
  fs.closeSync(fd);
  const output = fs.readFileSync(log, 'utf8');
  assert.equal(result.status, 0, result.stderr + output);
  assert.ok(fs.existsSync(path.join(neighbor, '.git')));
  assert.doesNotMatch(output, /recording run .* was refused/);
  const verdict = fs.existsSync(record) && JSON.parse(fs.readFileSync(record)).verdict;
  assert.equal(verdict, ({ unrecorded: false, failed: 'blocked', cancelled: 'blocked', blocked: 'blocked' })[scenario] ?? 'passed', scenario + output);
  if (scenario === 'adopt') assert.equal(fs.readFileSync(journal, 'utf8').split('\n')[0], blocked);
  return { wt, output, attempts: output.match(/retirement attempt/g)?.length ?? 0 };
}

test('supervisor retires its own checkout and keeps the log and neighbor', () => {
  const { wt, output } = finish('pass');
  assert.equal(fs.existsSync(wt), false, output);
  assert.match(output, /retired worktree/);
});

test('protected and unsafe checkouts are retained', () => {
  for (const scenario of ['failed', 'cancelled', 'blocked', 'unrecorded', 'stored', 'pending', 'dirty', 'tryout']) {
    const { wt, output, attempts } = finish(scenario);
    assert.ok(fs.existsSync(wt), scenario);
    if (scenario === 'dirty') assert.match(output, /kept worktree .*uncommitted/);
    else assert.equal(attempts, 0, scenario);
  }
});

test('record race lets only the winning supervisor attempt retirement', () => {
  const other = finish('other');
  assert.match(other.output, /other verdict passed/);
  assert.equal(other.attempts, 0);
  assert.equal(finish('pass').attempts, 1);
});

test('cleanup failure leaves the recorded pass and exit code intact', () => {
  const { output, wt } = finish('error');
  assert.match(output, /fixture cleanup failure/);
  assert.ok(fs.existsSync(wt));
});

test('adopted checkout is retained for its failed source after a pass', () => {
  const { wt, attempts, output } = finish('adopt');
  assert.equal(attempts, 0, output);
  assert.ok(fs.existsSync(path.join(wt, '.git')));
  assert.match(output, /retirement skipped: .*adopt/);
});
