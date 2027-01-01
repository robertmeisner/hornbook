// DH-1383: hb upgrade marks the state folder while it builds a release it will activate; hb lane prep waits on a live mark.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { fixture, message } from './lane-fixture.mjs';
import { hourAgo, playLaterProgram } from './later-program.mjs';
import { upgradeBuilding } from '../src/upgrade-mark.mjs';
import { TEST_TMP } from './temp-root.mjs';

process.env.HB_HEAVY_CHECKS = '0';

const mark = (p, pid) => fs.writeFileSync(path.join(p.project, '.harness/upgrade-building.json'), JSON.stringify({ pid }));

test('prep refuses with the activation wait while a live upgrade holds the mark and prepares nothing', () => {
  const p = fixture();
  mark(p, process.pid);
  assert.match(message(() => lanePrep(p.project, ['DH-1', 'DH-2'])), new RegExp(`hb upgrade \\(process ${process.pid}\\).*the activation is written but not committed.*nothing was prepared`));
  assert.equal(laneStatus(p.project).lane, null);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/lane')), false);
});

test('a mark whose process has ended does not stop prep', () => {
  const p = fixture();
  const ended = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(ended.status, 0);
  mark(p, ended.pid);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.added, ['DH-1', 'DH-2']);
  assert.equal(laneDrop(p.project).ok, true);
});

// DH-3205
test('a mark whose number a later program has on Windows counts no longer, told by the time it was written', (t) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'upgrade-mark-'));
  fs.mkdirSync(path.join(project, '.harness'));
  mark({ project }, process.pid);
  playLaterProgram(t);
  assert.equal(upgradeBuilding(project), process.pid);
  fs.utimesSync(path.join(project, '.harness/upgrade-building.json'), hourAgo(), hourAgo());
  assert.equal(upgradeBuilding(project), null);
});
