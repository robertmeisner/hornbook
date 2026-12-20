import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { COORD, fixture, receipts } from './lane-fixture.mjs';
import { task } from './backlog-helpers.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const readers = { guide: 'npm test -- test/guide-links.test.mjs', bun: 'npm test -- test/bun-files.test.mjs' };
const reportOnly = { directory: 'docs/investigations', checks: readers };
const pass = r => assert.equal(r.ok, true, r.lines.join('\n'));

test('a landed full pass covers the base, only quick and report checks run fresh', () => {
  const p = fixture({ base: {
    'package.json': JSON.stringify({ scripts: { test: 'node trace.cjs', 'test:quick': 'node trace.cjs quick', 'test:changed': 'node trace.cjs changed' } }),
    'trace.cjs': `require('fs').appendFileSync(process.env.LANE_CHECK_COUNTER, (process.argv[2] || 'full') + '\\n');`,
  }, adds: { 'DH-2': { 'docs/investigations/new.md': '# Findings' } } });
  const { project } = p;
  const shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  const tiers = { ...read(new URL('../hornbook.json', import.meta.url)).checkTiers, reportOnly };
  write(path.join(shared, 'check-tiers.json'), tiers);
  write(path.join(shared, 'checks.json'), tiers.full);
  write(path.join(shared, 'check-setup.json'), [process.execPath, 'trace.cjs', 'setup']);
  const trace = () => fs.readFileSync(process.env.LANE_CHECK_COUNTER, 'utf8').trim().split('\n');
  const stage = id => task(project, ['status', id, '--json'], { cli: true }).stage;
  pass(lanePrep(project, ['DH-1']));
  const base = laneCheck(project);
  pass(base);
  assert.deepEqual(trace(), ['setup', 'quick', 'changed', 'full']);
  pass(laneLand(project, { actor: COORD }));
  assert.equal(stage('DH-1'), 'ACCEPTANCE');
  const lane = receipts(p, 'DH-1', 'verify')[0].run;
  fs.writeFileSync(process.env.LANE_CHECK_COUNTER, '');
  pass(lanePrep(project, ['DH-2']));
  const checked = laneCheck(project);
  pass(checked);
  const expected = ['setup', 'quick', 'test/guide-links.test.mjs', 'test/bun-files.test.mjs'];
  assert.deepEqual(trace(), expected);
  const { result } = read(path.join(project, '.harness/integration/lane/current.json'));
  assert.deepEqual(result.reportBase, { lane, commit: base.head, release: 'test' });
  assert.ok(checked.lines.some(l => l.includes(lane) && l.includes(base.head)));
  assert.deepEqual(result.records.map(c => c.command), [tiers.quick.test, ...Object.values(readers)]);
  assert.equal(laneCheck(project).reused, true);
  assert.deepEqual(trace(), expected);
  pass(laneLand(project, { actor: COORD }));
  const receipt = receipts(p, 'DH-2', 'verify')[0];
  assert.deepEqual(receipt.reportBase, result.reportBase);
  assert.deepEqual(receipt.checks, result.records);
  assert.equal(stage('DH-2'), 'ACCEPTANCE');
});
