// DH-1402: the groom runs its baseline checks beside split-state, the context pack and the drafter; only the reviewers wait for them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { expandRounds } from '../src/build.mjs';

const GROOM = path.resolve(import.meta.dirname, '../components/workflows/hornbook-groom/hornbook-groom.yaml');
const yaml = fs.readFileSync(GROOM, 'utf8').replace(/\r\n/g, '\n');
const deps = (text, id) => text.match(new RegExp(`^  - id: ${id}(?: #.*)?\\n(?: *#.*\\n)*    depends_on: \\[(.*)\\]`, 'm'))?.[1];

test('AC 1: baseline-check and split-state both start after load; the pack and the cycle keep their order', () => {
  assert.equal(deps(yaml, 'baseline-check'), 'load');
  assert.equal(deps(yaml, 'split-state'), 'load');
  assert.equal(deps(yaml, 'context-pack'), 'split-state');
  assert.equal(deps(yaml, 'refine-cycle'), 'context-pack');
});

test('AC 2: the round-1 draft waits for the pack only, and check-proposal (so the reviewers) for the baseline too', () => {
  const groom = expandRounds(yaml, 'hornbook-groom.yaml');
  assert.equal(deps(groom, 'draft-r1'), 'context-pack');
  assert.equal(deps(groom, 'check-proposal-r1'), 'draft-r1, baseline-check');
  assert.equal(deps(groom, 'check-proposal-r2'), 'draft-r2, baseline-check');
});

test('AC 3: the drafter reads the baseline result last and drafts without it while it is pending', () => {
  const draft = yaml.slice(yaml.indexOf('        - id: draft\n'), yaml.indexOf('        - id: check-proposal\n'));
  assert.ok(/Read `red` in \$ARTIFACTS_DIR\/groom-baseline\/results\.json last, just before you write proposal\.md/.test(draft), 'the drafter reads the baseline result last');
  assert.ok(/When that file is missing or does not parse, the baseline checks are still running: draft without it, say so in Implementation Notes/.test(draft), 'a missing or unparsable result means the baseline is pending');
});

test('DH-1520: draft-r2 and draft-r3 wait for baseline-check with the default trigger rule, so a failed baseline skips them', () => {
  const groom = expandRounds(yaml, 'hornbook-groom.yaml');
  const block = (id) => groom.slice(groom.indexOf(`  - id: ${id}\n`), groom.indexOf('\n  - id: ', groom.indexOf(`  - id: ${id}\n`) + 1));
  for (const id of ['draft-r2', 'draft-r3']) {
    assert.ok(deps(groom, id).split(', ').includes('baseline-check'), `${id} depends on baseline-check`);
    assert.doesNotMatch(block(id), /^    trigger_rule:/m, `${id} keeps the default trigger rule`);
  }
});
