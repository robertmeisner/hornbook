// DH-1677: maintain-report.mjs renders maintenance-report.md from evidence.json and the guard's proposals.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { save, write } from '../components/workflows/.shared/maintain-report.mjs';

const GB = 1e9;
const kept = (kind, tier, target, bytes) => ({ kind, tier, batch: tier !== 'judgment', target, apply: `rm -rf ${target}`, reason: 'old', ...(bytes !== undefined && { bytes }), proofs: {} });

function artifacts({ disk, keptRows, dropped = [], fixes }) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-'));
  fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify({ evidence: 'hornbook-maintain', disk, topWriters: [], processes: { unavailable: 'no /proc' } }));
  fs.writeFileSync(path.join(dir, 'proposals.json'), JSON.stringify({ kept: keptRows, dropped }));
  if (fixes) save(dir, JSON.stringify({ proposals: [], sourceFixes: fixes }));
  return dir;
}

test('the report leads with free disk, hours until full and the bytes kept proposals free, then kinds in tier order', () => {
  // Seven releases fold into one line; judgment comes last, lossless first, whatever order the guard wrote them in.
  const releases = Array.from({ length: 7 }, (_, i) => kept('releases', 'regenerable', `/p/.hornbook/releases/r${i}`, 0.5 * GB));
  const rows = [kept('runRecords', 'judgment', '/w/logs', 2 * GB), ...releases, kept('worktrees', 'orphan', '/w/worktrees/a', 1 * GB),
    kept('claim', 'judgment', 'DH-9'), kept('gitTemp', 'lossless', '/p/.git/objects/pack/tmp_pack_1', 0.1 * GB)];
  const dir = artifacts({
    disk: { freeBytes: 40 * GB, bytesPerHour: 2 * GB, hoursUntilFull: 20, since: '2026-12-09T10:00:00.000Z', crisis: false },
    keptRows: rows,
    dropped: [{ kind: 'checkTemp', target: '/tmp/hb-lane-check-x', reason: 'quiet', detail: '/tmp/hb-lane-check-x/f changed within its window' }],
    fixes: [{ title: 'Rotate the pump log', writer: '/p/.hornbook/pump', description: 'it grows 1 GB a day' }],
  });
  const text = write(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'maintenance-report.md'), 'utf8'), text);
  const lines = text.split('\n');
  assert.equal(lines[0], 'Free disk: 40.0 GB');
  assert.equal(lines[1], 'Hours until full: 20 (losing 2.0 GB an hour since 2026-12-09T10:00:00.000Z)');
  assert.match(lines[2], /^Kept proposals would free: 6\.6 GB \(4\.6 GB of it in the lossless, regenerable, orphan tiers/);
  const sections = lines.filter((l) => l.startsWith('## '));
  assert.deepEqual(sections, ['## gitTemp (lossless)', '## releases (regenerable)', '## worktrees (orphan)', '## runRecords (judgment)',
    '## claim (judgment)', '## Source fixes', '## Dropped', '## Evidence not read']);
  const folded = lines.slice(lines.indexOf('## releases (regenerable)') + 1).filter(Boolean);
  assert.equal(folded[0], '- 7 proposals, 3.5 GB in total; proposals.json lists each target and its apply command');
  assert.ok(folded[1].startsWith('## '), 'the folded kind has one line');
  assert.ok(lines.includes('- `/w/worktrees/a` (1.0 GB): old. Apply: `rm -rf /w/worktrees/a`'));
  assert.ok(lines.includes('- `DH-9`: old. Apply: `rm -rf DH-9`'), 'a ledger kind has no size');
  assert.ok(lines.includes('- Rotate the pump log (writes into `/p/.hornbook/pump`): it grows 1 GB a day'));
  assert.ok(lines.includes('- checkTemp `/tmp/hb-lane-check-x`: quiet (/tmp/hb-lane-check-x/f changed within its window)'));
  assert.ok(lines.includes('- processes: no /proc'));
});

test('without an earlier run or a disk reading the lead lines say unknown, and an empty run says so in one line', () => {
  let lines = write(artifacts({ disk: { freeBytes: 15 * GB, bytesPerHour: null, hoursUntilFull: null, since: null, crisis: true }, keptRows: [] })).split('\n');
  assert.equal(lines[0], 'Free disk: 15.0 GB (crisis: under 20 GB or under 12 hours to full)');
  assert.equal(lines[1], 'Hours until full: unknown (no earlier maintenance run to compare with)');
  assert.equal(lines[2], 'Kept proposals would free: 0 B (0 B of it in the lossless, regenerable, orphan tiers, which need no judgment)');
  assert.ok(lines.includes('No proposal was kept.'));
  assert.ok(lines.includes('- none'));
  lines = write(artifacts({ disk: { unavailable: 'statfs failed' }, keptRows: [] })).split('\n');
  assert.equal(lines[0], 'Free disk: unknown (statfs failed)');
  assert.equal(lines[1], 'Hours until full: unknown (statfs failed)');
});

test('save refuses report output without both lists and writes the drafts the guard reads', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'save-'));
  assert.throws(() => save(dir, JSON.stringify({ proposals: [] })), /no sourceFixes list/);
  assert.throws(() => save(dir, JSON.stringify({ sourceFixes: [] })), /no proposals list/);
  assert.equal(fs.existsSync(path.join(dir, 'draft-proposals.json')), false);
  const proposal = { kind: 'claim', target: 'DH-9', apply: 'release it', reason: 'idle 80 h' };
  save(dir, JSON.stringify({ proposals: [proposal], sourceFixes: [] }));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'draft-proposals.json'), 'utf8')).proposals, [proposal]);
});
