// A merge hb made without an agent, in progress in a run's worktree: shared by test/conflict-clean-build.test.mjs and
// test/quiet-check-limit.test.mjs. Offline: origin is a local bare repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const root = path.join(import.meta.dirname, '..');
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const REF_LOCK = path.join(root, 'components/backlog/lib/ref-lock.mjs');
// The afterFix check exits 1 when .hornbook/fail exists, and hangs past its limit when .hornbook/hang exists. It writes
// its ready file at once, so the lowered limit starts only when the check is running (HB_TEST_CHECK_READY).
const TIERS = JSON.stringify({
  quick: { quick: 'node -e "process.exit(1)"' },
  afterFix: { changed: `node -e "const fs=require('fs'),p=require('path');fs.writeFileSync(p.join(process.env.HB_TEST_CHECK_READY,'changed.ready'),'');if(fs.existsSync('.hornbook/hang'))setTimeout(()=>{},60000);else if(fs.existsSync('.hornbook/fail')){console.error('doc index is stale, sign '+(process.env.HB_NO_FAILED_CHECK||'unset'));process.exit(1)}"` },
});
const hash = (bytes) => createHash('sha256').update(Buffer.from(bytes).toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
const releaseFiles = (limit) => ({ [`${SHARED}/check-tiers.json`]: hash(TIERS), [`${SHARED}/check-limit.json`]: hash(limit), '.hornbook/bin/lib/ref-lock.mjs': hash(fs.readFileSync(REF_LOCK)) });

function gitIn(dir, ...a) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// hb/task/DH-1 and main change different words of one doc paragraph (git conflicts, the word merge resolves it); main
// also moves the ledger to rel-B and changes x.txt, which the task does not touch.
function build(limit) {
  const ledgerText = (release) => `${JSON.stringify({ release, files: releaseFiles(limit) })}\n`;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-clean-build-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(path.join(seed, '.hornbook'), { recursive: true });
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); };
  const doc = (first, last) => `# Doc\n\nThe ${first} word and the middle word and the ${last} word of one paragraph.\n`;
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('doc.md', doc('first', 'last'));
  write('x.txt', 'x one\n');
  write('.hornbook/ledger.json', ledgerText('rel-A'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-1');
  write('doc.md', doc('FIRST', 'last'));
  commit('DH-1 work');
  gitIn(seed, 'checkout', '-q', 'main');
  write('doc.md', doc('first', 'LAST'));
  write('x.txt', 'x main\n');
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('main work');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return origin;
}

// The run's worktree on the task branch, prepared: the merge is in progress with doc.md merged word by word.
function prepare(origin, limit) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-clean-build-run-'));
  const repo = path.join(dir, 'repo');
  gitIn(dir, 'clone', '-q', origin, repo);
  gitIn(repo, 'checkout', '-q', '-b', 'hb/hornbook-conflict-1', 'origin/hb/task/DH-1');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.hornbook/\n');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.writeFileSync(path.join(repo, SHARED, 'check-tiers.json'), TIERS);
  fs.writeFileSync(path.join(repo, SHARED, 'check-limit.json'), limit);
  fs.mkdirSync(path.join(repo, '.hornbook/bin/lib'), { recursive: true });
  fs.copyFileSync(REF_LOCK, path.join(repo, '.hornbook/bin/lib/ref-lock.mjs'));
  const out = path.join(dir, 'artifacts');
  const ready = path.join(dir, 'ready');
  fs.mkdirSync(out);
  fs.mkdirSync(ready);
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ baseline: head, workflow: 'hornbook-conflict', task: 'DH-1' }));
  const env = { ...process.env, HB_INTEGRATION_BRANCH: 'main', WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', HB_TEST_CHECK_READY: ready, HB_NO_FAILED_CHECK: '1' };
  for (const k of ['HB_WORKFLOW_REFS', 'HB_FULL_PASS_HEAD', 'HB_CHANGED_BASE', 'HB_QUICK_PASS_TREE', 'ARCHON_NODE_EXECUTION']) delete env[k];
  const gate = (...a) => spawnSync(process.execPath, [GATE, ...a], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  const git = (...a) => gitIn(repo, ...a);
  const json = (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
  const has = (f) => fs.existsSync(path.join(out, f));
  const prep = gate('conflict-prepare', out, 'DH-1');
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'clean', 'no conflicted file is left for an agent');
  assert.deepEqual(json('conflict.json').wordMerged, ['doc.md']);
  return { repo, head, main: git('rev-parse', 'origin/main'), git, json, has, write: (f, t) => fs.writeFileSync(path.join(repo, f), t), first: () => gate('conflict-finish', out, '--first'), finish: () => gate('conflict-finish', out) };
}

// One origin whose release holds `checkLimit` as its check-limit.json; each call of the result prepares a fresh worktree of it.
export function cleanMerges(checkLimit) {
  const limit = JSON.stringify(checkLimit), origin = build(limit);
  return () => prepare(origin, limit);
}
