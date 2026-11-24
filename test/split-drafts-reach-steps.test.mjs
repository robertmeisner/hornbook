// DH-686: every step that needs the child drafts of a split finds them, and a parent may name its dotted children.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { BUILTIN } from '../components/backlog/lib/groom.mjs';
import { expandRounds } from '../src/build.mjs';
import { fixtures, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');

test('parent-coverage reads a dotted child id whole', () => {
  const rule = BUILTIN.find((r) => r.id === 'parent-coverage');
  const check = (kids, ...criteria) => rule.check({ id: 'APP-18', sections: { acceptance: criteria.map((text) => ({ text })) } }, { children: new Map([['APP-18', kids]]) });
  const dotted = ['APP-18.1', 'APP-18.2'];
  assert.deepEqual(check(dotted, 'APP-18.1 delivers the form', 'The list is delivered by APP-18.2.'), []);
  // The parent's own id and a child that does not exist name no child.
  assert.deepEqual(check(dotted, 'APP-18 delivers it', 'APP-18.3 delivers the rest'), ['criterion #1 names no child: APP-18 delivers it', 'criterion #2 names no child: APP-18.3 delivers the rest']);
  // A dotted id is never read as the plain id it starts with, and a plain child id still counts before a full stop.
  assert.deepEqual(check(['APP-19'], 'APP-19.2 delivers it', 'Delivered by APP-19.'), ['criterion #1 names no child: APP-19.2 delivers it']);
});

test('each reviewer round is told the folder that holds its own round\'s split drafts', () => {
  const yaml = expandRounds(fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8'), 'hornbook-groom');
  const node = (id) => yaml.slice(yaml.indexOf(`  - id: ${id}\n`), yaml.indexOf('\n  - id: ', yaml.indexOf(`  - id: ${id}\n`) + 1));
  for (const reviewer of ['grill-structure', 'grill-risk']) for (const round of [1, 2, 3]) {
    assert.ok(node(`${reviewer}-r${round}`).includes(`they are the files $ARTIFACTS_DIR/rounds/${round}/split/<k>.md`), `${reviewer}-r${round}`);
  }
  assert.ok(node('draft-r2').includes("the previous round's are in $ARTIFACTS_DIR/rounds/<n-1>/split/"));
});

test('a task adjudication gets the child drafts of its source receipts\' rounds as evidence', () => {
  const { project } = fixtures.tasks(1);
  const GROOM = 'groom-run-686';
  const version = task(project, ['status', 'DH-1', '--json']).version;
  const receipt = (reviewer, findings) => ({ type: 'grill', task: 'DH-1', run: GROOM, node: `${reviewer}-r1`, role: 'reviewer', round: 1, taskVersion: version, findings,
    actor: { kind: 'agent', id: `archon:${GROOM}:${reviewer}-r1`, host: 'archon', model: 'unknown', session: GROOM } });
  task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'b.json', { receipts: [receipt('grill-structure', [{ id: 'S1', severity: 'blocker', text: 'split/2.md "Scope": names no check' }])] })], { as: 'claude:coord' });
  // The runs of one project keep their artifacts side by side; the groom run left two drafts in its round 1.
  const runs = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-adj-')), 'artifacts/runs');
  const split = path.join(runs, GROOM, 'rounds/1/split');
  fs.mkdirSync(split, { recursive: true });
  fs.writeFileSync(path.join(split, '1.md'), 'first child draft\n');
  fs.writeFileSync(path.join(split, '2.md'), 'second child draft\n');
  fs.writeFileSync(path.join(split, 'notes.txt'), 'not a draft\n');
  const art = path.join(runs, 'adjudicate-run');
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: 'adjudicate-run' }));
  const gate = (args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: project, encoding: 'utf8', input, windowsHide: true });
  const load = gate(['load-findings', art, 'DH-1', 'task']);
  assert.equal(load.status, 0, load.stderr);
  assert.match(load.stdout, /2 split draft file\(s\) copied to evidence\/split\//);
  const copied = path.join(art, 'evidence/split', GROOM, '1');
  assert.deepEqual(fs.readdirSync(copied).sort(), ['1.md', '2.md']);
  assert.equal(fs.readFileSync(path.join(copied, '2.md'), 'utf8'), 'second child draft\n');
  // The proposer may cite a draft as evidence.
  const { findings } = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  const saved = gate(['save-adjudication', art], JSON.stringify({ findings: findings.map((f) => ({ receipt: f.receipt, finding: f.finding, disposition: 'accepted', reason: 'the draft names no check', evidence: [`evidence/split/${GROOM}/1/2.md`] })) }));
  assert.equal(saved.status, 0, saved.stderr);

  // A groom run whose files are gone leaves the load as it was: no drafts, no error.
  fs.rmSync(path.join(runs, GROOM), { recursive: true });
  const bare = path.join(runs, 'adjudicate-run-2');
  fs.mkdirSync(bare, { recursive: true });
  fs.writeFileSync(path.join(bare, 'provenance.json'), JSON.stringify({ run: 'adjudicate-run-2' }));
  const again = gate(['load-findings', bare, 'DH-1', 'task']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.existsSync(path.join(bare, 'evidence/split')), false);
});
