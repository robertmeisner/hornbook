// DH-1127 (GitHub #98): a --task groom is cut from its integration branch whatever this checkout is on, and a worktree
// run whose base origin lacks is refused before any Archon process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { activation, groomCli } from './groom-preflight-fixture.mjs';
import { git, refine, setup, task } from './backlog-helpers.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

// One project, its bare origin holding main and hb/backlog, and a checkout on a private branch origin lacks.
const { project, remote, root } = setup(1);
git(project, 'checkout', '-q', '-b', 'claude/x');
const groom = (options = {}) => preflightRun(project, 'hornbook-groom', options.task ? '' : 'x', options);
const taskGroom = () => groom({ task: 'DH-1', actor: 'claude:coord' });
const refusal = (fn) => { try { fn(); return null; } catch (e) { return e; } };

test('a --task groom is cut from the integration branch', () => {
  assert.equal(taskGroom().base, 'main');
  const { project: p } = setup();
  const preview = groomCli(p, 'A');
  git(p, 'push', '-q', 'origin', 'main', 'main:refs/heads/hb/integration');
  git(p, 'remote', 'set-head', 'origin', 'main');
  task(p, ['set', 'integration', 'hb/integration'], { as: 'human:robert' });
  git(p, 'checkout', '-qb', 'approved');
  activation(p, 'override');
  git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/approved');
  git(p, 'checkout', '-qb', 'work', 'main');
  refine(p, 'DH-1', 'human:robert', { integration: 'approved' });
  const text = preview(), json = preview({ json: true });
  for (const output of [text, json]) {
    assert.match(output, /integration release: .*work/);
    assert.match(output, /groom source: origin\/approved .*release override .*verified/);
  }
});

test('release files are read from the groom\'s base', () => {
  const { project: p } = setup();
  activation(p, 'A');
  git(p, 'push', '-q', 'origin', 'main', 'main:refs/heads/hb/integration');
  git(p, 'remote', 'set-head', 'origin', 'main');
  task(p, ['set', 'integration', 'hb/integration'], { as: 'human:robert' });
  refine(p, 'DH-1', 'human:robert', { integration: 'hb/integration' });
  git(p, 'checkout', '-qb', 'work');
  const preview = groomCli(p, 'B');
  git(p, 'push', '-q', 'origin', 'work');
  const workOnly = preview();
  git(p, 'push', '-q', 'origin', 'work:refs/heads/hb/integration');
  const caughtUp = preview({ json: true });
  assert.match(workOnly, /groom source: origin\/hb\/integration .*release A .*verified/);
  assert.match(workOnly, /active release B/);
  assert.match(caughtUp, /groom source: origin\/hb\/integration .*release B .*verified/);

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
  sealRelease(path.join(project, '.harness/releases/rel'));
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  saveSetup(project, 'HEAD:main');
  writeFile(path.join(project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    bash: echo hi\n');
  const report = preflightReport(project, 'hornbook-groom', { message: 'x', env: { ...process.env, HB_HOME: path.join(root, 'home') } });
  assert.equal(report.ok, false);
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.equal(unmet.length, 1, report.lines.join('\n'));
  assert.ok(unmet[0].includes(e.message.split('\n')[0]), unmet[0]);
});

test('a base origin has, or an unreachable origin, adds no base-missing refusal', () => {
  // The ledger read succeeds independently of the failed branch fetch.
  const { project: p } = setup();
  const shown = task(p, ['show', 'DH-1', '--json']);
  writeFile(path.join(p, '.harness/bin/task.mjs'), `
    import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2), ['show', 'DH-1', '--json']);
    console.log(${JSON.stringify(JSON.stringify(shown))});
  `);
  activation(p, 'cached-A');
  git(p, 'push', '-q', 'origin', 'main');
  writeJson(path.join(p, '.harness/releases/cached-A/release.json'), { id: 'cached-A', tools: {} });
  sealRelease(path.join(p, '.harness/releases/cached-A'));
  writeFile(path.join(p, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    bash: echo hi\n');
  git(p, 'remote', 'set-url', 'origin', path.join(root, 'no-such-origin.git'));
  const report = preflightReport(p, 'hornbook-groom', { task: 'DH-1', actor: 'claude:coord' });
  assert.equal(report.ok, true, report.lines.join('\n'));
  assert.match(report.lines.join('\n'), /groom source: origin\/main .*release cached-A .*cached.*fetch failed/);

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
