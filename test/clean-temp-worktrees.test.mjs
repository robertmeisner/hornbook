// hb clean lists and removes the temporary worktrees a killed hb lane check, hb integrate or acceptance packet run left
// in the system temporary folder, and keeps one with uncommitted changes, a live owner or, with no owner record, a
// folder younger than 6 hours (DH-1499).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';
import * as util from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
// The leftovers stand under the system temporary folder, where the three commands make theirs.
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

// The fake Archon: a link to node under tools/archon that prints an empty run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
fs.writeFileSync(RUNS, JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

const { project } = makeProject();
fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));

// A pid that has exited: a child that ran and ended.
const exitedPid = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);

// A leftover as a killed command leaves it: <tmpdir>/<prefix><random>/wt, a registered detached worktree, and the
// owner record written as given (none when owner is null).
function leftover(prefix, owner) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(folder);
  if (owner) fs.writeFileSync(path.join(folder, 'owner.json'), JSON.stringify(owner));
  git(project, 'worktree', 'add', '-q', '--detach', path.join(folder, 'wt'), 'main');
  return fs.realpathSync(path.join(folder, 'wt'));
}
const temps = (items) => items.filter((i) => i.kind === 'temp-worktree');
const find = (items, wt) => temps(items).find((i) => i.path === wt);

test('a clean leftover whose owner exited is listed as a temp-worktree and removed with its folder', () => {
  const wt = leftover('hb-lane-check-', { pid: exitedPid, host: os.hostname() });
  const plan = cleanPlan(project);
  const item = find(plan.remove, wt);
  assert.ok(item, `not listed for removal: ${JSON.stringify(plan)}`);
  assert.ok(item.bytes > 0);
  assert.match(item.reason, /MB$/);
  assert.match(formatClean(plan), /, 1 temp worktrees \([\d.]+ MB\); keep \d+ items$/m);

  const lines = [];
  const result = cleanRemove(project, { print: (l) => lines.push(l) });
  assert.deepEqual(result.failed, []);
  assert.ok(lines.includes(`removed temp-worktree ${wt}`), lines.join('\n'));
  assert.ok(!fs.existsSync(wt));
  assert.ok(!fs.existsSync(path.dirname(wt)), 'the folder goes with the worktree');
  assert.ok(!git(project, 'worktree', 'list', '--porcelain').includes(wt));
});

test('a leftover with an uncommitted file is kept and stays on disk', () => {
  const wt = leftover('hb-integrate-', { pid: exitedPid, host: os.hostname() });
  fs.writeFileSync(path.join(wt, 'check-output.txt'), 'left by a check\n');
  assert.equal(find(cleanPlan(project).keep, wt)?.reason, 'has uncommitted changes');
  cleanRemove(project);
  assert.ok(fs.existsSync(path.join(wt, 'check-output.txt')));
});

test('a leftover whose owner is still alive on this host is kept with that pid', () => {
  const wt = leftover('hb-acceptance-', { pid: process.pid, host: os.hostname() });
  assert.equal(find(cleanPlan(project).keep, wt)?.reason, `in use by pid ${process.pid}`);
  cleanRemove(project);
  assert.ok(fs.existsSync(wt));
});

test('a leftover with no owner record is kept while its folder is younger than 6 hours, removed after', () => {
  const wt = leftover('hb-lane-check-', null);
  assert.match(find(cleanPlan(project).keep, wt)?.reason ?? '', /no owner record.*younger than 6 hours/);
  assert.ok(!find(cleanPlan(project).remove, wt));
  fs.utimesSync(path.dirname(wt), hoursAgo(7), hoursAgo(7));
  assert.ok(find(cleanPlan(project).remove, wt));
  cleanRemove(project);
  assert.ok(!fs.existsSync(path.dirname(wt)));
});

test('a worktree under another name or outside the temporary folder is not listed', () => {
  const other = leftover('someone-else-', null);
  fs.utimesSync(path.dirname(other), hoursAgo(7), hoursAgo(7));
  const away = path.join(TEST_TMP, 'hb-lane-check-away', 'wt');
  git(project, 'worktree', 'add', '-q', '--detach', away, 'main');
  fs.utimesSync(path.dirname(away), hoursAgo(7), hoursAgo(7));
  const plan = cleanPlan(project);
  const outside = [os.tmpdir(), fs.realpathSync(os.tmpdir())].some((tmp) => TEST_TMP.startsWith(tmp + path.sep));
  assert.ok(!temps([...plan.remove, ...plan.keep]).some((i) => i.path === other || (!outside && i.path === fs.realpathSync(away))));
});

test('markTempOwner writes this process as the owner of a fresh folder', () => {
  const folder = fs.mkdtempSync(path.join(TEST_TMP, 'owner-'));
  util.markTempOwner(folder);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'owner.json'), 'utf8')), { pid: process.pid, host: os.hostname() });
  assert.equal(util.tempOwnerLive(folder), process.pid);
});

// A lane check or integration that cannot confirm its setup cleanup keeps the worktree and leaves setup-<id>.json
// beside it (DH-1516): hb clean keeps it registered and on disk, and says why.
test('a leftover holding a setup result file is kept with the unconfirmed setup cleanup as its reason', () => {
  const wt = leftover('hb-lane-check-', { pid: exitedPid, host: os.hostname() });
  const result = path.join(path.dirname(wt), 'setup-x.json');
  fs.writeFileSync(result, '{}');
  fs.utimesSync(path.dirname(wt), hoursAgo(7), hoursAgo(7));
  const plan = cleanPlan(project);
  assert.ok(!find(plan.remove, wt), 'listed for removal');
  assert.match(find(plan.keep, wt)?.reason ?? '', /setup cleanup.*unconfirmed|unconfirmed.*setup cleanup/);
  cleanRemove(project);
  assert.ok(git(project, 'worktree', 'list', '--porcelain').includes(wt), 'unregistered');
  assert.ok(fs.existsSync(wt) && fs.existsSync(result), 'folder or result file removed');
});

test('a leftover whose owner exited and with no setup result file is still removed', () => {
  const wt = leftover('hb-integrate-', { pid: exitedPid, host: os.hostname() });
  fs.utimesSync(path.dirname(wt), hoursAgo(7), hoursAgo(7));
  assert.ok(find(cleanPlan(project).remove, wt));
  const result = cleanRemove(project);
  assert.deepEqual(result.failed.filter((i) => i.path === wt), []);
  assert.ok(!fs.existsSync(path.dirname(wt)));
  assert.ok(!git(project, 'worktree', 'list', '--porcelain').includes(wt));
});
