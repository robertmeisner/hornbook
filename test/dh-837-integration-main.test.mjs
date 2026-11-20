// DH-837: harness.json lets the coordinators integrate into main, and AGENTS.md states the migration rules (DH-185).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { permission } from '../src/integrate.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const harnessText = fs.readFileSync(path.join(root, 'harness.json'), 'utf8');
const allow = JSON.parse(harnessText).integration.allow;
const entriesFor = (target) => allow.filter((e) => e.target === target);
const COORDINATORS = entriesFor('hb/task/DH-2')[0]?.actors ?? [];

test('integration.allow holds exactly one main entry for the two coordinators', () => {
  assert.deepEqual(entriesFor('main'), [{ target: 'main', actors: COORDINATORS }]);
});

test('the hb/task/DH-2 entry is kept with its two actors', () => {
  assert.deepEqual(entriesFor('hb/task/DH-2'), [{ target: 'hb/task/DH-2', actors: COORDINATORS }]);
  assert.deepEqual(COORDINATORS.map((actor) => actor.split(':')), [['claude', 'dh-coordinator'], ['codex', 'dh-coordinator']]);
});

test('permission accepts a coordinator for main and hb/task/DH-2 and refuses an unlisted actor', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh-837-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true });
    git('init');
    fs.writeFileSync(path.join(dir, 'harness.json'), harnessText);
    git('add', 'harness.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'fixture');
    for (const branch of ['main', 'hb/task/DH-2']) {
      for (const actor of COORDINATORS) assert.equal(permission(dir, 'HEAD', branch, actor).ok, true, `${branch}: ${actor}`);
      const unlisted = 'codex:unlisted-agent';
      assert.ok(!COORDINATORS.includes(unlisted));
      assert.equal(permission(dir, 'HEAD', branch, unlisted).ok, false, branch);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AGENTS.md ends with the migration section stating the six rules', () => {
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const sections = agents.split(/^## /m);
  const last = sections.at(-1);
  assert.ok(last.startsWith('Integration migration in progress (DH-185)\n'), 'the migration section is the last one');
  const text = last.replace(/\s+/g, ' ').toLowerCase();
  for (const part of [
    '`main` is the neutral integration target and the baseline for new work',
    'tasks that already have approvals, claims or runs targeting `hb/task/DH-2` finish on their approved target',
    'their mismatch warnings are expected; do not rewrite their fields, versions, approvals, claims or history merely to normalize the branch name',
    'new tasks, IDEA tasks, run-filed ideas and split children use baseline and integration `main` before first grooming',
    "preserve the original source's target, approvals and history unchanged",
    "set only the new IDEA's baseline and integration to `main` in the normal preapproval save before its first groom",
    "without inheriting the source's approval or scope-changing the source",
    'every ledger writer uses the compatible release',
    'no workflow run is in progress',
    "the legacy branch's own task has no unreleased active claim",
    'validate `integration` as `main` only when fresh origin heads are equal',
    'record the writer check, no-run check, heads, setting result and doctor result in DH-185',
    'synchronize after landings and activation: use one project lane at a time',
    'mirror `main` and `hb/task/DH-2` with fast-forward pushes only, never force or history replay',
    'make at most three fresh comparisons',
    'stop on divergent history, a failed or unreadable operation, unknown ownership or authority, or unequal heads after the third comparison',
    'the legacy branch is retained for history and for approved work until nothing needs it',
    'a later task decides its retirement and removes this temporary mirror rule',
    'no permanent paired integration branch is introduced',
  ]) assert.ok(text.includes(part.toLowerCase()), `missing: ${part}`);
});
