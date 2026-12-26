// DH-2256: a product owner's decline words reach the next groom: `hb task show --json` lists the declines a later
// approval has not answered, the context pack opens with them, and the groom tells its drafter to follow them and its
// grills to check them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fixtures, makeReady, refine, task } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const PACK = path.join(repoRoot, 'components/workflows/.shared/context-pack.mjs');
const GROOM = path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml');

const CHANNEL = 'chat 2026-12-16: drop the per-test timeout from Scope and the criteria';
const WORDS = 'Keep the retry, but no per-test timeout anywhere > not even as a default.';
const SOURCE = 'coordinator chat 2026-12-16 (synthetic)';

let p;
before(() => {
  p = fixtures.tasks(3);
  // DH-1: never approved, declined twice, once in each form.
  task(p.project, ['ready', 'DH-1', '--decline', '--channel', CHANNEL], { as: 'human:robert' });
  task(p.project, ['ready', 'DH-1', '--decline', '--person', 'human:robert', '--words', WORDS, '--source', SOURCE], { as: 'claude:coord' });
  // DH-2: declined, approved, redrafted and declined again.
  task(p.project, ['ready', 'DH-2', '--decline', '--channel', 'chat: answered by the approval'], { as: 'human:robert' });
  makeReady(p.project, 'DH-2');
  refine(p.project, 'DH-2', 'claude:coord', { description: 'Do DH-2, redrafted.' });
  task(p.project, ['ready', 'DH-2', '--decline', '--channel', 'chat: declined after the approval'], { as: 'human:robert' });
});
after(() => removeFolder(p.root));

const show = (id, ...more) => task(p.project, ['show', id, '--json', ...more]);

test('AC 1: both decline forms reach show --json, newest first, the chat form with its said words', () => {
  const { declines, version } = show('DH-1');
  assert.ok(Array.isArray(declines), 'show --json carries a declines list');
  assert.deepEqual(declines.map((d) => d.words), [WORDS, CHANNEL]);
  assert.deepEqual(declines.map((d) => d.version), [version, version]);
  assert.equal(declines[0].person, 'human:robert');
  assert.equal(declines[0].source, SOURCE);
  assert.ok(!('person' in declines[1]) && !('source' in declines[1]), 'the channel form names no person or source');
  for (const d of declines) assert.match(d.at, /^\d{4}-\d{2}-\d{2}T/);
});

test('AC 2: a decline a later approval answered is not listed', () => {
  assert.deepEqual((show('DH-2').declines ?? []).map((d) => d.words), ['chat: declined after the approval']);
  assert.ok(!('declines' in show('DH-3')), 'a never-declined task has no declines key');
});

function packFor(id, art) {
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'task.json'), JSON.stringify(show(id, '--related')));
  const res = spawnSync(process.execPath, [PACK, art], { cwd: p.project, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
}

test('AC 3: the declined task\'s pack opens with its declines, an undeclined task\'s pack has none', () => {
  const pack = packFor('DH-1', path.join(p.root, 'art-1'));
  const section = pack.indexOf('## Product owner declines');
  assert.ok(section > 0, 'the pack has a Product owner declines section');
  assert.ok(section < pack.indexOf('## Matching files'), 'before Matching files');
  assert.ok(pack.indexOf('Read it first') < section, 'after the opening paragraph');
  const words = pack.indexOf(`> ${WORDS}`), channel = pack.indexOf(`> ${CHANNEL}`);
  assert.ok(words > section && channel > words, 'each decline quoted in full, newest first');
  assert.match(pack.slice(section), /must follow/);
  assert.match(pack.slice(section, words), new RegExp(`${show('DH-1').version.slice(0, 12)}.*human:robert.*${SOURCE.replace(/[()]/g, '\\$&')}`));

  const plain = packFor('DH-3', path.join(p.root, 'art-3'));
  assert.ok(!plain.includes('Product owner declines'), 'no section without a decline');
});

function nodeBlock(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*- id: ${id}\\b`).test(l));
  assert.ok(start >= 0, `${id} is in hornbook-groom.yaml`);
  const indent = lines[start].match(/^\s*/)[0].length;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const m = lines[end].match(/^(\s*)- id: /);
    if (m && m[1].length <= indent) break;
  }
  return lines.slice(start, end).join('\n');
}

test('AC 4: the draft follows the declines and both grills report a draft that keeps what a decline refused', () => {
  const yaml = fs.readFileSync(GROOM, 'utf8');
  assert.match(nodeBlock(yaml, 'draft'), /`## Product owner declines`[^\n]*binding/);
  for (const id of ['grill-structure', 'grill-risk']) {
    assert.match(nodeBlock(yaml, id), /`## Product owner declines`[^\n]*blocker[^\n]*keeps what a decline refused[^\n]*cit/, id);
  }
});
