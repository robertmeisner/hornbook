// DH-1383: hb upgrade marks the state folder while it builds a release it will activate; hb lane prep waits on a live mark.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { fixture, message } from './lane-fixture.mjs';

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
