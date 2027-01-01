// DH-3183: a browser under a long temporary folder works in a short one, /tmp/hb-browser-<random>. A command stopped from outside
// cannot remove it, so hb clean does a day later. Every test process looks in a folder of its own in place of /tmp
// (HB_TEST_BROWSER_TMP_ROOT, set in test/run-suite.mjs), so no test lists or removes what the person has there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hb, inProcess, project } from './clean-fixture.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean } from '../src/clean.mjs';

const ROOT = process.env.HB_TEST_BROWSER_TMP_ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'short-'));
const LINUX = process.platform === 'linux';
const host = os.hostname();
const age = (dir, hours) => { const at = new Date(Date.now() - hours * 3600 * 1000); fs.utimesSync(dir, at, at); };
// A folder as a stopped browser leaves it, with what the browser had in it.
function left(name, { owner, hours = 25 } = {}) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(path.join(dir, '.com.google.Chrome.for.Testing.abcdef'), { recursive: true });
  if (owner) fs.writeFileSync(path.join(dir, 'owner.json'), `${JSON.stringify(owner)}\n`);
  age(dir, hours);
  return dir;
}
const folders = (items) => Object.fromEntries(items.filter((i) => i.kind === 'browser-folder').map((i) => [path.basename(i.path), i.reason]));
const gone = { pid: DEAD_PID, host };

test('the short browser folder a stopped command left is listed after a day and goes on --yes; one that is young, in use or not hb\'s own stays', () => {
  const f = project();
  left('hb-browser-old', { owner: gone });
  left('hb-browser-unrecorded');
  left('hb-browser-young', { owner: gone, hours: 23 });
  left('hb-browser-running', { owner: { pid: process.pid, host } });
  left('hb-browser-changes', { owner: gone });
  left('someone-else');
  fs.writeFileSync(path.join(ROOT, 'hb-browser-file'), '');
  age(path.join(ROOT, 'hb-browser-file'), 25);
  const target = fs.mkdtempSync(path.join(TEST_TMP, 'target-'));
  fs.writeFileSync(path.join(target, 'kept'), '');
  age(target, 25);
  fs.symlinkSync(target, path.join(ROOT, 'hb-browser-link'), 'junction');
  const all = fs.readdirSync(ROOT).sort();

  const plan = inProcess(f, () => cleanPlan(f.project));
  if (!LINUX) return assert.deepEqual([folders(plan.remove), folders(plan.keep)], [{}, {}], 'only Linux has such folders');
  assert.deepEqual(Object.keys(folders(plan.remove)).sort(), ['hb-browser-changes', 'hb-browser-old', 'hb-browser-unrecorded']);
  assert.deepEqual(folders(plan.keep), { 'hb-browser-running': `in use by pid ${process.pid}`, 'hb-browser-young': 'it is less than a day old' });
  assert.match(formatClean(plan), /^total: .*, 3 browser folders \([\d.]+ MB\); keep \d+ items$/m);
  assert.deepEqual(fs.readdirSync(ROOT).sort(), all, 'the listing removes nothing');

  // A folder that another person owns is none of ours.
  const { getuid } = process;
  process.getuid = () => getuid() + 1;
  try {
    const other = inProcess(f, () => cleanPlan(f.project));
    assert.deepEqual([folders(other.remove), folders(other.keep)], [{}, {}]);
  } finally { process.getuid = getuid; }

  // Used again between the listing and its removal.
  const r = inProcess(f, () => cleanRemove(f.project, { beforeRemove: () => age(path.join(ROOT, 'hb-browser-changes'), 0) }));
  assert.deepEqual(Object.keys(folders(r.removed)).sort(), ['hb-browser-old', 'hb-browser-unrecorded']);
  assert.deepEqual(folders(r.failed), { 'hb-browser-changes': 'it is less than a day old' });
  assert.deepEqual(fs.readdirSync(ROOT).sort(), all.filter((name) => !['hb-browser-old', 'hb-browser-unrecorded'].includes(name)));
  assert.ok(fs.existsSync(path.join(target, 'kept')), 'what a link points to stays');
});

test('the command hb clean lists and removes such a folder, and looks only where it is told', { skip: !LINUX && 'only Linux has such folders' }, () => {
  const f = project();
  const dir = left('hb-browser-command', { owner: gone });
  const listed = hb(f, []);
  assert.match(listed.stdout, new RegExp(`^remove browser-folder ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `, 'm'), listed.stdout + listed.stderr);
  assert.ok(fs.existsSync(dir));
  const removed = hb(f, ['--yes']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.ok(removed.stdout.includes(`removed browser-folder ${dir}`), removed.stdout);
  assert.equal(fs.existsSync(dir), false);
});
