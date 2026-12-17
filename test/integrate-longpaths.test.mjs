// DH-2278: on Windows the landing's check of the candidate reads the run's worktree with long paths allowed, as runs
// (DH-1551) and hb clean (DH-2243) do, so a deep clean candidate is accepted; a path Git still cannot open is named in the
// refusal. The platform is injected and Git's trace2 def_param events show the process-scoped core.longpaths.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
// A namespace import: a missing export fails its test, not the whole file.
import * as integrate from '../src/integrate.mjs';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

let n = 0;
// A project whose main is the pinned target, a reviewed head on a branch, and a linked worktree holding their merge.
function landing() {
  const repo = path.join(TEST_TMP, `repo-${++n}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, ...ID, 'commit', '-q', '-m', 'base');
  git(repo, 'switch', '-q', '-c', 'task');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', 'b.txt');
  git(repo, ...ID, 'commit', '-q', '-m', 'task');
  git(repo, 'switch', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'c.txt'), 'c\n');
  git(repo, 'add', 'c.txt');
  git(repo, ...ID, 'commit', '-q', '-m', 'target');
  const target = git(repo, 'rev-parse', 'main');
  const reviewedHead = git(repo, 'rev-parse', 'task');
  const wt = path.join(TEST_TMP, `wt-${n}`);
  git(repo, 'worktree', 'add', '-q', '-b', `hb/integrate-${n}`, wt, target);
  git(wt, ...ID, 'merge', '-q', '--no-ff', '-m', 'merge', reviewedHead);
  const at = { file: path.join(TEST_TMP, `journal-${n}.json`), j: { run: `run-${n}`, candidate: null, target, reviewedHead, integration: 'main', phase: 'launched' } };
  return { repo, wt, at, candidate: git(wt, 'rev-parse', 'HEAD') };
}

// Runs fn with Git tracing core.longpaths into a fresh file and no inherited process-scoped Git config; returns fn's result
// and the core.longpaths values set for the command itself (scope command), so a system or global setting never counts.
function traced(fn) {
  const file = path.join(TEST_TMP, `trace-${++n}.json`);
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(k)) delete process.env[k];
  Object.assign(process.env, { GIT_TRACE2_EVENT: file, GIT_TRACE2_CONFIG_PARAMS: 'core.longpaths' });
  let result;
  try { result = fn(); } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  const events = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { result, longpaths: events.filter((e) => e.event === 'def_param' && e.param === 'core.longpaths' && e.scope === 'command').map((e) => e.value) };
}

test('the candidate check reads the run worktree with long paths on Windows and unchanged elsewhere', () => {
  assert.equal(typeof integrate.acceptCandidate, 'function', 'src/integrate.mjs exports the candidate check landing uses');
  const win = landing();
  const w = traced(() => integrate.acceptCandidate(win.repo, win.at, win.wt, 'win32'));
  assert.equal(w.result, win.candidate);
  assert.ok(w.longpaths.length > 0 && w.longpaths.every((v) => v === 'true'), `win32 traced ${JSON.stringify(w.longpaths)}`);
  const lin = landing();
  const l = traced(() => integrate.acceptCandidate(lin.repo, lin.at, lin.wt, 'linux'));
  assert.equal(l.result, lin.candidate);
  assert.deepEqual(l.longpaths, []);
});

test('an ordinary dirty worktree keeps the candidate-dirty text', () => {
  const { repo, wt, at } = landing();
  fs.writeFileSync(path.join(wt, 'a.txt'), 'changed\n');
  assert.throws(() => integrate.acceptCandidate(repo, at, wt, 'win32'), (e) => e.code === 'candidate-dirty' && e.message.includes(`[candidate-dirty]: the run's worktree ${wt} is not clean; journal`));
});

test('a status read that met a path too long says so in the refusal', () => {
  assert.equal(typeof integrate.dirtText, 'function', 'src/integrate.mjs exports the candidate-dirty text');
  // The stderr shape of the reported Windows worktree (issue #284).
  const st = { ok: true, stdout: ' D .hornbook/releases/x/a.json\n', stderr: "warning: could not open directory '.hornbook/releases/x/': Filename too long\n" };
  assert.match(integrate.dirtText('/w', st), /long paths/);
  assert.equal(integrate.dirtText('/w', { ok: true, stdout: ' M a.txt\n', stderr: '' }), "the run's worktree /w is not clean");
  assert.equal(integrate.dirtText('/w', { ok: true, stdout: '', stderr: '' }), null);
});
