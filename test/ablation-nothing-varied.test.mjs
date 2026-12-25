// DH-2929: hb ablate report on five tasks whose results never varied. Nothing passed anywhere: no evidence about the
// rule, so it is not proposed, with that reason. Everything passed everywhere: the verdict stands, with the sentence that
// the tasks may have been too easy. Fixture cards; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const NOT_ENOUGH = 'not enough evidence';
const NO_BENEFIT = 'no benefit: propose removal or shortening';
const NOTHING_PASSED = /no attempt passed in either set/;
const TOO_EASY = /tasks may have been too easy to show harm/;
const none = [false, false, false, false, false];
const all = [true, true, true, true, true];

function work(dir, solved, reviewRounds = 1) {
  fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
  solved.forEach((value, i) => fs.writeFileSync(path.join(dir, 'cards', `T${i + 1}-harness.json`), JSON.stringify({
    task: `T${i + 1}`, arm: 'harness', sizeClass: 'M', kind: 'code', model: 'claude/m1', effort: 'high', solved: value, regressed: null, wallSeconds: 100, costUsd: 1, reviewRounds,
  })));
}

// The report of one rule, named by its folder, as text and as JSON.
function report(full, variant, variantRounds) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ablate-same-'));
  work(path.join(root, 'full'), full);
  work(path.join(root, 'variants', 'skill-hb-alpha'), variant, variantRounds);
  const hb = (...extra) => {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'ablate', 'report', '--full', path.join(root, 'full'), '--variants', path.join(root, 'variants'), '--project', root, ...extra], {
      encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_FETCH_WINDOW: '0' },
    });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return res.stdout;
  };
  const json = JSON.parse(hb('--json'));
  return { text: hb(), proposed: json.proposed, item: json.items[0], row: json.items[0].rows[0] };
}

test('no attempt passed in either set: not enough evidence with that reason, and the rule is not proposed', () => {
  const { text, proposed, item, row } = report(none, none);
  assert.equal(item.verdict, NOT_ENOUGH);
  assert.equal(row.tasks, 5);
  assert.match(row.reason, NOTHING_PASSED);
  assert.deepEqual(proposed, []);
  assert.match(text, /all: 5 tasks;.*; not enough evidence: no attempt passed in either set/);
  assert.match(text, /Nothing proposed for removal\./);
});

test('every attempt passed in both sets: the verdict stays, and one sentence says the tasks may have been too easy', () => {
  const same = report(all, all);
  assert.equal(same.item.verdict, NO_BENEFIT);
  assert.match(same.row.reason, TOO_EASY);
  assert.deepEqual(same.proposed, [{ item: 'skill-hb-alpha', workKind: null }, { item: 'skill-hb-alpha', workKind: 'code' }]);
  assert.match(same.text, TOO_EASY);
  const dearer = report(all, all, 2);
  assert.equal(dearer.item.verdict, 'keep');
  assert.match(dearer.row.reason, TOO_EASY);
});

test('a result that varied, or an attempt nobody could grade, gets neither sentence', () => {
  const some = [true, false, false, false, false];
  for (const [full, variant, verdict] of [[some, some, NO_BENEFIT], [none, some, NO_BENEFIT], [all, none, 'keep'], [[...all.slice(1), null], all, NO_BENEFIT]]) {
    const { text, item, row } = report(full, variant);
    assert.equal(item.verdict, verdict);
    assert.equal(row.reason, null);
    assert.doesNotMatch(text, NOTHING_PASSED);
    assert.doesNotMatch(text, TOO_EASY);
  }
});
