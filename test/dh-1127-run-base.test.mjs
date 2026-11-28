// DH-1127 (GitHub #98): a --task groom is cut from its integration branch whatever this checkout is on, and a worktree
// run whose base origin lacks is refused before any Archon process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport, preflightRun } from '../src/archon.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { git, setup } from './backlog-helpers.mjs';

// One project, its bare origin holding main and hb/backlog, and a checkout on a private branch origin lacks.
const { project, remote, root } = setup(1);
git(project, 'checkout', '-q', '-b', 'claude/x');
const groom = (options = {}) => preflightRun(project, 'hornbook-groom', options.task ? '' : 'x', options);
const taskGroom = () => groom({ task: 'DH-1', actor: 'claude:coord' });
const refusal = (fn) => { try { fn(); return null; } catch (e) { return e; } };

test('a --task groom is cut from the integration branch', () => {
  assert.equal(taskGroom().base, 'main');
});

test('release files are read from the groom\'s base', () => {
  const ledger = path.join(project, '.harness/ledger.json');
  writeJson(ledger, { files: { 'release-owned.txt': {} }, preexisting: {}, reused: {} });
  writeFile(path.join(project, 'release-owned.txt'), 'owned\n');
  git(project, 'add', 'release-owned.txt');
  git(project, 'commit', '-qm', 'release file only on claude/x');
  try {
    const e = refusal(taskGroom);
    assert.equal(e?.refusal, 'release-files-unsaved', e?.message);
    assert.ok(e.message.includes('origin/main') && e.message.includes('release-owned.txt'), e.message);
  } finally {
    fs.rmSync(ledger);
  }
});

test('a base origin lacks is refused', () => {
  const e = refusal(() => groom());
  assert.equal(e?.refusal, 'base-missing', e?.message);
  assert.ok(e.message.includes('claude/x') && e.message.includes('origin'), e.message);
  writeJson(path.join(project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  writeFile(path.join(project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    command: echo hi\n');
  const report = preflightReport(project, 'hornbook-groom', { message: 'x', env: { ...process.env, HB_HOME: path.join(root, 'home') } });
  assert.equal(report.ok, false);
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.equal(unmet.length, 1, report.lines.join('\n'));
  assert.ok(unmet[0].includes(e.message.split('\n')[0]), unmet[0]);
});

test('a base origin has, or an unreachable origin, adds no base-missing refusal', () => {
  git(project, 'checkout', '-q', 'main');
  try {
    assert.equal(groom().base, 'main');
    git(project, 'checkout', '-q', 'claude/x');
    git(project, 'remote', 'set-url', 'origin', path.join(root, 'no-such-origin.git'));
    assert.equal(groom().base, 'claude/x');
  } finally {
    git(project, 'remote', 'set-url', 'origin', remote);
    git(project, 'checkout', '-q', 'claude/x');
  }
});
