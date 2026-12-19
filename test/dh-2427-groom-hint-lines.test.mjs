// DH-2427: the groom's check-proposal step drops hb's own hint lines that a drafter copied outside every section.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { SECTIONS, parseTask, proposalProblems, taskVersion } from '../components/backlog/lib/format.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const FIXTURE = path.join(repoRoot, 'test/fixtures/groom-6ae7aef1');
const FORMAT = path.join(repoRoot, 'components/backlog/lib/format.mjs');
const Q = SECTIONS.questions.hint;
const N = SECTIONS.notes.hint;
const NOTES = '## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\n';

// The fixture has no Open Questions section, so an empty one goes in before Implementation Notes.
function draft({ hints = true, stray = false, inside = false } = {}) {
  const text = fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8');
  assert.ok(text.includes(NOTES));
  const questions = `## Open Questions\n\n${hints ? `${Q}\n\n` : ''}<!-- SECTION:HB_QUESTIONS:BEGIN -->\n<!-- SECTION:HB_QUESTIONS:END -->\n\n`;
  const notes = `## Implementation Notes\n\n${hints ? `${N}\n\n` : ''}${stray ? 'A stray note.\n\n' : ''}<!-- SECTION:NOTES:BEGIN -->\n${inside ? `${N}\n` : ''}`;
  return text.replace(NOTES, `${questions}${notes}`);
}

// The check-proposal node of round 1 run on one drafted proposal, in a scratch folder of its own.
function checkProposal(text) {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-hint-'));
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(FORMAT, path.join(cwd, '.harness/bin/lib/format.mjs'));
  fs.mkdirSync(path.join(cwd, 'art'));
  writeJson(path.join(cwd, 'art/task.json'), { ...readJson(path.join(FIXTURE, 'task.json')), size: { budget: 40000 } });
  fs.writeFileSync(path.join(cwd, 'art/proposal.md'), text);
  const env = { ...process.env, HB_HEAVY_CHECKS: '0', WORKFLOW_ID: 'run1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run1', path: 'check-proposal-r1' }) };
  const res = spawnSync(process.execPath, [GATE, 'proposal', 'art', '1'], { cwd, env, encoding: 'utf8', windowsHide: true });
  const round = path.join(cwd, 'art/rounds/1');
  const saved = fs.existsSync(path.join(round, 'proposal.md')) ? fs.readFileSync(path.join(round, 'proposal.md'), 'utf8') : null;
  return { res, saved, round: saved === null ? null : readJson(path.join(round, 'round.json')) };
}

test('criterion 1: hb hint lines above the Open Questions and Implementation Notes markers pass the format check', () => {
  const { res } = checkProposal(draft());
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /text outside any section/);
});

test('criterion 2: the saved round holds no hint line, has its version and says what was dropped', () => {
  const { res, saved, round } = checkProposal(draft());
  assert.notEqual(saved, null, `no round was saved: ${res.stderr}`);
  assert.ok(!saved.includes(Q) && !saved.includes(N));
  assert.deepEqual(proposalProblems(saved), []);
  assert.equal(round.version, taskVersion(parseTask(saved)));
  assert.match(res.stdout, /^round 1: dropped hb's hint lines under Open Questions, Implementation Notes$/m);
});

test('criterion 3: real stray text outside a section is still refused, without the hint lines', () => {
  const { res, saved } = checkProposal(draft({ stray: true }));
  assert.equal(res.status, 1);
  assert.equal(saved, null);
  assert.match(res.stderr, /text outside any section: A stray note\./);
  assert.ok(!res.stderr.includes(Q.slice(0, 40)) && !res.stderr.includes(N.slice(0, 40)), res.stderr);
});

test('criterion 4: a proposal without hint lines, or with one inside the notes markers, is saved byte for byte', () => {
  for (const text of [draft({ hints: false }), draft({ hints: false, inside: true })]) {
    const { res, saved } = checkProposal(text);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(saved, text);
    assert.doesNotMatch(res.stdout, /dropped/);
  }
});
