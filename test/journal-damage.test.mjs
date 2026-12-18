// DH-2372: a journal line that starts with zero bytes left by an interrupted write is one lost row followed by the row
// after the zeros; the Workflows page names the line until the coordinator's hb recover run-journal review covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as workflows from '../src/ui-workflows.mjs';
import { task, writeJsonFile } from './backlog-helpers.mjs';
import { deliverProject, writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const verdict = JSON.stringify({ run: 'after-zeros', workflow: 'hornbook-groom', verdict: 'passed', at: '2026-11-07T00:00:00Z' });
const zeroed = (first) => Buffer.concat([Buffer.from(first + '\n'), Buffer.alloc(466), Buffer.from(verdict + '\n')]);
const notes = (dir) => workflows.journalNotes(dir, workflows.readJournal(dir)).map((n) => n.text).join(' ');

function scratch(bytes) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'journal-damage-'));
  fs.mkdirSync(path.join(dir, '.harness'));
  fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), bytes);
  return dir;
}

test('the row after the zeros is read and only the zeros count as lost', () => {
  const dir = scratch(zeroed(JSON.stringify({ note: 'first' })));
  assert.deepEqual(workflows.readJournal(dir).verdicts.map((v) => v.run), ['after-zeros']);
  const r = spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', '--json'], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).unreadableLines, 1);
});

test('before a review the page names the zeroed line, the lost row and the repair', () => {
  const text = notes(scratch(zeroed(JSON.stringify({ note: 'first' }))));
  assert.match(text, /Journal line 2 lost a row of an unknown run in an interrupted write \(466 zero bytes\); the row after it was read\./);
  assert.match(text, /hb recover run-journal/);
  assert.doesNotMatch(text, /unreadable journal line/);
});

test('a torn fragment keeps the unreadable-line note', () => {
  const text = notes(scratch(JSON.stringify({ note: 'first' }) + '\n{"run":'));
  assert.equal(text, '1 unreadable journal line was skipped.');
  assert.doesNotMatch(text, /interrupted write/);
});

test('the coordinator review clears the note and leaves the journal untouched', (t) => {
  const coordinator = 'claude:coord';
  const { project: p, root, home } = deliverProject();
  task(p, ['role-default', 'coordinator=' + coordinator, '--channel', 'fixture'], { as: 'human:robert' });
  const shim = path.join(root, 'shim.cjs');
  const detail = { id: 'abcdef01-2345-4789-abcd-ef0123456789', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version fixture)', status: 'failed' };
  writeDeliveryArchonShim(shim, writeJsonFile(root, 'detail.json', detail), { launches: path.join(root, 'launches'), listing: path.join(root, 'listing') });
  const env = { ...process.env, HB_HOME: home, ARCHON_HOME: path.join(root, 'archon'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"`, HB_FETCH_WINDOW: '0',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' };
  const file = path.join(p, '.harness/runs.jsonl');
  const bytes = zeroed(JSON.stringify({ note: 'first' }));
  fs.writeFileSync(file, bytes);
  assert.match(notes(p), /Journal line 2 lost a row/);
  const hb = (args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: p, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    t.diagnostic(`hb ${args.join(' ')}\n${r.stdout}`);
    return JSON.parse(r.stdout);
  };
  const preview = ['recover', 'run-journal', '--as', coordinator];
  const { token } = hb(preview);
  hb([...preview, '--expect-journal', token, '--confirm-reconciled', '--confirm-inactive-everywhere']);
  assert.equal(notes(p), '');
  assert.deepEqual(fs.readFileSync(file), bytes);
});
