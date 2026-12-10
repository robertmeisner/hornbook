// DH-1670: a project sets its own heavy-check limit in its hornbook.json, between HB_HEAVY_CHECKS and machine.json, so
// the slots above the machine limit are that project's alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { validate } from '../src/manifest.mjs';
import { acquireHeavyCheck, heavyCheckSettings } from '../components/workflows/.shared/heavy-checks.mjs';

// A fresh hb home whose machine.json sets heavyChecks 2, and project folders with the given hornbook.json content.
function machineHome() {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-project-heavy-home-'));
  fs.mkdirSync(path.join(home, '.hornbook'));
  fs.writeFileSync(path.join(home, '.hornbook', 'machine.json'), JSON.stringify({ heavyChecks: 2 }));
  return home;
}

function project(manifest) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-project-heavy-'));
  if (manifest !== undefined) fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(manifest));
  return { dir, file: path.join(dir, 'hornbook.json') };
}

test('project limit: hornbook.json heavyChecks 3 wins over machine.json 2 and names the file', () => {
  const home = machineHome();
  const p = project({ heavyChecks: 3 });
  const settings = heavyCheckSettings({ HB_HOME: home }, p.dir);
  assert.deepEqual([settings.limit, settings.source, settings.notes], [3, p.file, []]);
});

test('environment wins: HB_HEAVY_CHECKS 1 overrides the project file', () => {
  const home = machineHome();
  const p = project({ heavyChecks: 3 });
  const settings = heavyCheckSettings({ HB_HOME: home, HB_HEAVY_CHECKS: '1' }, p.dir);
  assert.deepEqual([settings.limit, settings.source], [1, 'HB_HEAVY_CHECKS']);
});

test('slot above the machine limit: the project with limit 3 takes slot 3 while slots 1 and 2 are held', async () => {
  const home = machineHome();
  const env = { HB_HOME: home, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' };
  const mine = project({ heavyChecks: 3 });
  const other = project({ name: 'other' });
  const log = () => {};
  assert.equal(heavyCheckSettings(env, other.dir).limit, 2);
  const held = [];
  try {
    held.push(await acquireHeavyCheck({ project: other.dir, run: 'other-1', env, log }));
    // A long check leaves the top slot of its limit to short checks (DH-1667), so the top-slot takers here are short.
    held.push(await acquireHeavyCheck({ project: other.dir, run: 'other-2', short: true, env, log }));
    assert.deepEqual(held.map((h) => h.slot), [1, 2]);
    held.push(await acquireHeavyCheck({ project: mine.dir, run: 'mine', short: true, env, log }));
    assert.equal(held[2].slot, 3);
  } finally {
    for (const h of held) assert.equal(h.releaseSync(), true);
  }
});

test('invalid project limit: validate refuses it, and the settings fall through to the machine limit with a note', () => {
  const base = { name: 'p', version: '1.0.0', components: {} };
  for (const bad of [0, -1, 1.5, '3']) {
    assert.throws(() => validate({ ...base, heavyChecks: bad }), /heavyChecks must be a positive integer/, String(bad));
  }
  validate({ ...base, heavyChecks: 3 });
  const home = machineHome();
  const p = project({ heavyChecks: 0 });
  const settings = heavyCheckSettings({ HB_HOME: home }, p.dir);
  assert.deepEqual([settings.limit, settings.source], [2, path.join(home, '.hornbook', 'machine.json')]);
  assert.equal(settings.notes.length, 1);
  assert.ok(settings.notes[0].includes(p.file), settings.notes[0]);
});
