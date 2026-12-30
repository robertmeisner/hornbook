import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, fixtures, task, tmp, writeJsonFile, git } from './backlog-helpers.mjs';
import { fastLaneDiff, fastLaneSettings } from '../components/backlog/lib/fast-lane.mjs';

// DH-3092: a diff does not show a picture, so the coordinator is told to open it and can then confirm the change.

// Two real pictures of one pixel each, a red one and a blue one.
const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC', 'base64');
const BLUE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC', 'base64');
const DIFF = ['fast-lane-diff', 'DH-1'];
const COORD = 'claude:coord';

function claimed() {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  return project;
}

// Commits `files` ({ path: content }) on the task branch and records the run and the independent review of that commit.
function reviewed(project, files) {
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work-DH-1', 'origin/hb/task/DH-1');
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(project, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
  }
  git(project, 'add', '--', ...Object.keys(files));
  git(project, 'commit', '-qm', 'work on DH-1');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'fetch', '-q', 'origin');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: `run-${head.slice(0, 8)}`, head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
}

const attest = (project, digest, options) => task(project, [...DIFF, '--attest', 'eligible', '--digest', digest], { as: COORD, ...options });
const derived = (project) => task(project, ['show', 'DH-1', '--json']).derived;

test('a change with a page and a picture names the picture to open, is confirmed and lands; a changed picture asks for a new look', () => {
  const project = claimed();
  reviewed(project, { 'docs/page.md': 'A page\n', 'docs/red dot.png': RED });
  const probe = task(project, [...DIFF, '--json']);
  assert.deepEqual(probe.filesToOpen, ['docs/red dot.png']);
  assert.deepEqual([probe.source, probe.support], [{ files: 0, lines: 0 }, { files: 2, lines: 1 }]);
  assert.match(task(project, DIFF), /Open each of these files too, because a diff does not show what they look or sound like: docs\/red dot\.png\./);

  attest(project, probe.digest);
  const confirmed = derived(project);
  assert.deepEqual([confirmed.stage, confirmed.fastLane.eligible], ['VERIFY', true]);
  assert.equal(confirmed.gates.find((g) => g.into === 'READY').ok, true);

  // The same page with another picture: only the bytes of the picture differ from what the coordinator confirmed.
  reviewed(project, { 'docs/red dot.png': BLUE });
  const stale = derived(project).fastLane;
  assert.deepEqual([stale.eligible, stale.next], [false, 'hb task fast-lane-diff DH-1']);
  assert.match(attest(project, probe.digest, { fail: true }), /not the digest of the inspected diff.*inspect it again with hb task fast-lane-diff DH-1/);

  attest(project, task(project, [...DIFF, '--json']).digest);
  advance(project, 'DH-1', 'ACCEPTANCE');
  const landed = derived(project);
  assert.deepEqual([landed.stage, landed.fastLane.eligible], ['ACCEPTANCE', true]);
});

test('a change with a program beside its picture is refused and the refusal names the program', () => {
  const project = claimed();
  reviewed(project, { 'docs/dot.png': RED, 'tools/run.exe': Buffer.from([0x4d, 0x5a, 0, 0, 1]) });
  const out = task(project, DIFF, { fail: true });
  assert.match(out, /binary or unreadable diff: tools\/run\.exe;/);
  assert.doesNotMatch(out, /dot\.png/);
});

const evidence = (stats) => fastLaneDiff('repo', 'a'.repeat(40), 'b'.repeat(40), fastLaneSettings({ fastLane: { enabled: true } }), (_repo, args) => (args.includes('--numstat') ? stats : 'patch'));

test('every file people can open is listed and counts as one file of its class without lines, whatever git counts for it', () => {
  for (const file of ['art/a.png', 'art/B.JPG', 'art/c.mp3', 'art/d.mp4', 'art/e.woff2', 'art/f.pdf']) {
    const result = evidence(`2\t1\tsrc/a.mjs\0-\t-\t${file}\0`);
    assert.deepEqual([result.filesToOpen, result.source, result.support], [[file], { files: 2, lines: 3 }, { files: 0, lines: 0 }], file);
  }
  for (const file of ['art/a.zip', 'art/png', 'art/a.png.exe']) assert.equal(evidence(`-\t-\t${file}\0`).reason, `binary or unreadable diff: ${file}`);
  // Git counts lines for an SVG and for the text pointer of a picture in Git LFS; neither shows the picture.
  const counted = evidence('1002\t0\tart/chart.svg\x003\t3\tdocs/lfs.png\x002\t1\tsrc/a.mjs\0');
  assert.deepEqual([counted.filesToOpen, counted.source, counted.support], [['art/chart.svg', 'docs/lfs.png'], { files: 2, lines: 3 }, { files: 1, lines: 0 }]);
  // A harness-managed path stays refused, and the limit on files still counts pictures.
  assert.match(evidence('-\t-\t.claude/a.png\0').reason, /harness-managed path \.claude\/a\.png/);
  assert.match(evidence(Array.from({ length: 4 }, (_, i) => `-\t-\tart/${i}.png\0`).join('')).reason, /source cap of 3 files/);
});
