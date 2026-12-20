// DH-2154: a release built in a linked git worktree learns its step caps from the main checkout's run journal, which is
// ignored local state and so absent from the worktree, says which journal it learned from, and warns when it finds none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { LIMITS_FILE } from '../src/limits.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const journalFile = (dir) => path.join(dir, '.hornbook', 'runs.jsonl');
const ten = [0.5, 0.8, 1.0, 1.1, 1.2, 1.3, 1.4, 1.45, 1.5, 2.0];

const WORKFLOW = `name: demo
description: demo workflow
provider: claude
model: m
effort: high
nodes:
  - id: gate # hb:gate
    bash: echo ok
  - id: draft
    depends_on: [gate]
    context: fresh
    prompt: write it
  - id: judge
    depends_on: [draft]
    context: fresh
    prompt: judge it
`;

// No background gc or maintenance, so the repository holds only what the test makes.
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A project (in `sub` of the repository when given) committed in a new repository, and a linked worktree of it. The
// project's state folder stays untracked, as runs.jsonl is in a real project. Paths are real, as git prints them.
function repository({ sub = '' } = {}) {
  const main = fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, 'main-')));
  const project = path.join(main, sub);
  writeFile(path.join(project, 'flows/demo/demo.yaml'), WORKFLOW);
  writeJson(path.join(project, 'hornbook.json'), {
    name: 'cap', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'high' },
    limits: { stepUsd: 10 },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
    },
  });
  git(main, 'init', '-q');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'project');
  const worktree = path.join(fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, 'wt-'))), 'wt');
  git(main, 'worktree', 'add', '-q', '--detach', worktree);
  return { main: project, worktree: path.join(worktree, sub) };
}

// One passed run's journal line and its run record, as a finished run writes them, in `dir`'s .hornbook/runs.jsonl.
function passedRun(dir, id, usd) {
  const artifacts = path.join(dir, 'runs', id);
  writeJson(path.join(artifacts, 'run-record.json'), {
    workflow: 'demo', verdict: 'passed',
    steps: { draft: { provider: 'claude', model: 'm', state: 'completed' } },
    bindings: { draft: { provider: 'claude', requestedModel: 'm', effort: 'high' } },
    spend: { nodes: { draft: { usd, tokens: 10 } } },
  });
  const file = journalFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ run: id, workflow: 'demo', verdict: 'passed', artifacts, at: '2026-12-14T10:00:00.000Z' })}\n`);
}

// The release's step caps and the build's stderr lines that start with `hb: ` and name a journal.
async function build(dir) {
  const lines = [];
  const error = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  let out;
  try { ({ dir: out } = await buildRelease(dir, { outDir: path.join(dir, 'out') })); } finally { console.error = error; }
  return { caps: readJson(path.join(out, LIMITS_FILE)).stepCaps.demo, journal: lines.filter((l) => /^hb: (step caps learned from|no run journal at) /.test(l)) };
}

test('AC1, AC2: a worktree build learns the caps from the main checkout journal and names it', async () => {
  const { main, worktree } = repository();
  ten.forEach((usd, i) => passedRun(main, `r${i}`, usd));
  const { caps, journal } = await build(worktree);
  assert.deepEqual(caps, { draft: { usd: 3, samples: 10 }, judge: { usd: 10, samples: 0 } });
  assert.deepEqual(journal, [`hb: step caps learned from ${journalFile(main)} (10 runs)`]);
});

test('a project in a repository subfolder learns from the same subfolder of the main checkout', async () => {
  const { main, worktree } = repository({ sub: 'app' });
  ten.forEach((usd, i) => passedRun(main, `r${i}`, usd));
  const { caps, journal } = await build(worktree);
  assert.deepEqual(caps.draft, { usd: 3, samples: 10 });
  assert.deepEqual(journal, [`hb: step caps learned from ${journalFile(main)} (10 runs)`]);
});

test('AC3: a worktree build with no journal anywhere warns; a main checkout build with none prints neither line', async () => {
  const { main, worktree } = repository();
  const { caps, journal } = await build(worktree);
  assert.deepEqual(caps, { draft: { usd: 10, samples: 0 }, judge: { usd: 10, samples: 0 } });
  assert.deepEqual(journal, [`hb: no run journal at ${journalFile(worktree)} or ${journalFile(main)}; every capped step keeps its configured cap (stepUsd 10 USD)`]);
  assert.deepEqual((await build(main)).journal, [], 'a fresh project has no history by nature');
});

test('AC4: a worktree with a journal of its own learns from it, not from the main checkout', async () => {
  const { main, worktree } = repository();
  ten.forEach((usd, i) => passedRun(main, `r${i}`, usd));
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 5].forEach((usd, i) => passedRun(worktree, `w${i}`, usd));
  const { caps, journal } = await build(worktree);
  assert.deepEqual(caps.draft, { usd: 5, samples: 10 });
  assert.deepEqual(journal, [`hb: step caps learned from ${journalFile(worktree)} (10 runs)`]);
});
