// DH-2243: on Windows every Git process hb clean and hb uninstall start into a run worktree allows long paths, as runs do
// (DH-1551), so a deep worktree nobody changed reads as clean and its removal finishes. The platform is injected and Git's
// trace2 def_param events show the process-scoped core.longpaths, so Linux proves it without a stand-in Git.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
// A namespace import: a missing export fails its test, not the whole file.
import * as clean from '../src/clean.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

let n = 0;
// A repository with one commit and a clean linked worktree beside it.
function linked() {
  const repo = path.join(TEST_TMP, `repo-${++n}`);
  git(TEST_TMP, 'init', '-q', '-b', 'main', repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'one');
  const wt = path.join(TEST_TMP, `wt-${n}`);
  git(repo, 'worktree', 'add', '-q', '-b', `hb/run-${n}`, wt);
  return { repo, wt };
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

test('dirty reads a worktree with long paths on Windows', () => {
  const { wt } = linked();
  const win = traced(() => clean.dirty(wt, 'win32'));
  assert.equal(win.result, null);
  assert.ok(win.longpaths.length > 0 && win.longpaths.every((v) => v === 'true'), `win32 traced ${JSON.stringify(win.longpaths)}`);
  const linux = traced(() => clean.dirty(wt, 'linux'));
  assert.equal(linux.result, null);
  assert.deepEqual(linux.longpaths, []);
});

test('worktree removal allows long paths on Windows', () => {
  const { repo, wt } = linked();
  assert.equal(typeof clean.removeWorktree, 'function', 'src/clean.mjs exports the removal hb clean and hb uninstall use');
  const { result, longpaths } = traced(() => clean.removeWorktree(repo, wt, { platform: 'win32' }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(wt), false);
  const listed = git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '));
  assert.equal(listed.some((l) => path.basename(l) === path.basename(wt)), false, listed.join('\n'));
  assert.ok(longpaths.length > 0 && longpaths.every((v) => v === 'true'), `win32 traced ${JSON.stringify(longpaths)}`);
});
