// DH-453: record --example prints, without a ledger, actor or --file, one payload for each of the twelve types record
// writes; --out writes the printed bytes, and a type with its own command or an unknown one is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { makeProject, run, tmp } from './backlog-helpers.mjs';

// The required keys validateReceipt lists for each type; REQUIRED is not exported, so the test spells them out.
const TYPES = ['draft', 'grill', 'run', 'review', 'verify', 'adjudication', 'recheck', 'scope-change', 'checkpoint', 'resume', 'delegation', 'dependency-override'];
const REQUIRED = {
  draft: ['taskVersion'], grill: ['taskVersion', 'findings'], run: ['run', 'head', 'verdict'], review: ['base', 'head', 'findings'],
  verify: ['integrated', 'integration', 'range', 'reviewedHead', 'checks'], adjudication: ['subject', 'dispositions'],
  recheck: ['subject', 'findings'], 'scope-change': ['reason'], checkpoint: ['condition', 'reason'], resume: ['channel'],
  delegation: ['role', 'delegate', 'scope', 'channel'], 'dependency-override': ['dependency', 'reason'],
};
const receipt = (type, payload) => ({
  at: '2026-11-10T00:00:00.000Z', harness: 'test', task: 'DH-1', type,
  actor: { id: 'claude:me', kind: 'agent', host: 'claude', session: 's', model: 'm' }, role: 'reviewer', ...payload,
});

test('record --example prints a valid payload for each type with no ledger, actor or file, and --out writes the printed bytes', () => {
  const { project } = makeProject();
  for (const type of TYPES) {
    const res = run(project, ['record', '--example', type]);
    assert.equal(res.status, 0, `${type}: ${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    for (const key of REQUIRED[type]) assert.ok(Object.hasOwn(payload, key), `${type} names ${key}`);
    assert.deepEqual(validateReceipt(receipt(type, payload)), [], type);
    const out = path.join(tmp(), `${type}.json`);
    const written = run(project, ['record', '--example', type, '--out', out]);
    assert.equal(written.status, 0, `${type}: ${written.stderr}`);
    assert.equal(fs.readFileSync(out, 'utf8'), res.stdout, type);
  }
  for (const type of ['claim', 'made-up']) {
    const res = run(project, ['record', '--example', type]);
    assert.equal(res.status, 1, type);
    assert.equal(res.stderr, `task: ${type} ${type === 'claim' ? 'has its own command' : 'is not a record type'}; record --example takes one of ${TYPES.join(', ')}\n`);
  }
});
