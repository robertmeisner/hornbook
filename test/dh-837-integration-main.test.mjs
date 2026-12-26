// DH-837: hornbook.json lets the coordinators integrate into main, and the coordinator rules state the legacy retirement rule (DH-185).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { permission } from '../src/integrate.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const harnessText = fs.readFileSync(path.join(root, 'hornbook.json'), 'utf8');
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
  } finally { removeFolder(dir); }
});

test('the rule procedures end with the retirement section stating the frozen branch and the helper', () => {
  const rules = fs.readFileSync(path.join(root, 'docs/coordinator-rules.md'), 'utf8');
  const procedures = fs.readFileSync(path.join(root, 'docs/rule-procedures.md'), 'utf8');
  const sections = procedures.split(/^## /m);
  const last = sections.at(-1);
  assert.ok(last.startsWith('Legacy integration retirement\n'), 'the retirement section is the last one');
  const text = last.replace(/\s+/g, ' ').toLowerCase();
  for (const part of [
    'the legacy branch `hb/task/dh-2` is frozen once `legacyretiredhead` is recorded',
    'its history stays on origin as retained history',
    'is retained as drain-history tooling',
    'with `--unless-retired` it notes a recorded retirement and exits 0 before any comparison or push',
    'a plain `--apply` run still refuses while `legacyretiredhead` is set (dh-890)',
    'a settings read from an older release that lacks the key stops it as unreadable too',
  ]) assert.ok(text.includes(part.toLowerCase()), `missing: ${part}`);
  assert.ok(rules.includes('The legacy branch `hb/task/DH-2` is frozen once `legacyRetiredHead` is recorded. Before you touch it, Procedure: Legacy integration retirement.'), 'the coordinator rules state the frozen branch and name the section');
  for (const text of [rules, procedures]) assert.doesNotMatch(text, /mirror/i, 'the temporary mirror rule is gone');
});
