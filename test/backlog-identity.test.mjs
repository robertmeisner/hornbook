// DH-1036: every receipt records the Git identity of the checkout that wrote it (the configured name and a key derived
// from its e-mail, never the address), history shows it and marks differing callers, verify groups them and doctor warns.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { doctor } from '../src/doctor.mjs';
import { fixtures, git, importCommits, receiptFile, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const KEY = (email) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 12);
const TESTER = { name: 'tester', key: KEY('tester@example.com') };
const OTHER = { name: 'other', key: KEY('other@example.com') };
const rows = (project, id) => task(project, ['history', '--task', id, '--json']).history;
const stored = (project, receipt) => JSON.parse(git(project, 'show', `origin/hb/backlog:${receipt}`));
const grill = (project, body = { findings: [] }) => writeJsonFile(tmp(), 'grill.json', body);
// Writes a grill receipt for DH-1 and returns it as history shows it.
const writeGrill = (project, as = 'claude:reviewer', body) => {
  task(project, ['record', 'DH-1', 'grill', '--file', grill(project, body)], { as });
  return rows(project, 'DH-1').findLast((r) => r.type === 'grill');
};

describe('the recorded caller of a receipt', () => {
  test('a write records the configured name and a 12-character e-mail key, never the address, and replaces a supplied caller (AC1)', () => {
    const { project } = fixtures.tasks(1);
    const row = writeGrill(project, 'claude:reviewer', { findings: [], caller: { name: 'forger', key: 'f'.repeat(12) } });
    assert.deepEqual(row.caller, TESTER);
    assert.equal(row.mismatch, false);
    const receipt = stored(project, row.receipt);
    assert.deepEqual(receipt.caller, TESTER, 'a caller a recorded file names is replaced by the script’s own');
    assert.equal(receipt.caller.key.length, 12);
    assert.equal(JSON.stringify(receipt).includes('tester@example.com'), false, 'no receipt holds the address');
    assert.equal(task(project, ['history', '--task', 'DH-1']).includes('tester@example.com'), false, 'no command output holds the address');

    // record-batch writes the same field, replaces one a receipt names, and does not read the caller as changed evidence.
    const t = tmp();
    const body = {
      receipts: [{
        type: 'grill', task: 'DH-1', run: 'run-1', node: 'review', role: 'reviewer',
        actor: { kind: 'workflow-node', id: 'archon:run-1:review', host: 'claude', session: 'run-1', model: 'm' },
        taskVersion: task(project, ['show', 'DH-1', '--json']).version, findings: [], caller: { name: 'forger', key: 'f'.repeat(12) },
      }],
    };
    const file = writeJsonFile(t, 'batch.json', body);
    task(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    const batch = rows(project, 'DH-1').findLast((r) => r.actor.id === 'archon:run-1:review');
    assert.deepEqual(batch.caller, TESTER);
    git(project, 'config', 'user.name', 'other');
    git(project, 'config', 'user.email', 'other@example.com');
    const again = run(project, ['record-batch', '--file', file], { as: 'claude:coord' });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already recorded/, 'a different caller on a retry is not a conflict');
    assert.deepEqual(stored(project, batch.receipt).caller, TESTER, 'the retry writes nothing');
  });

  test('a write from a checkout with no identity configured succeeds and records the unknown caller (AC1)', () => {
    const { project } = fixtures.tasks(1);
    git(project, 'config', '--unset-all', 'user.name');
    git(project, 'config', '--unset-all', 'user.email');
    // An empty home and no system config, so the global identity of the machine running the test is really unset too.
    const home = tmp();
    const global = path.join(home, 'gitconfig');
    fs.writeFileSync(global, '');
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' };
    const res = run(project, ['record', 'DH-1', 'grill', '--file', grill(project)], { as: 'claude:reviewer', env });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    const row = rows(project, 'DH-1').findLast((r) => r.type === 'grill');
    assert.deepEqual(row.caller, { name: null, key: null });
    assert.match(task(project, ['history', '--task', 'DH-1']), /claude:reviewer caller unknown/);
  });
});

describe('the caller shown beside the declared actor', () => {
  test('history marks every receipt of an actor whose recorded callers differ, in text and in --json (AC2)', () => {
    const { project } = fixtures.tasks(1);
    const first = writeGrill(project);
    git(project, 'config', 'user.name', 'other');
    git(project, 'config', 'user.email', 'other@example.com');
    const second = writeGrill(project);
    const text = task(project, ['history', '--task', 'DH-1']).trim().split('\n').filter((line) => line.includes('claude:reviewer'));
    assert.equal(text.length, 2);
    assert.match(text[0], new RegExp(`claude:reviewer caller tester/${TESTER.key} mismatch$`));
    assert.match(text[1], new RegExp(`claude:reviewer caller other/${OTHER.key} mismatch$`));
    const reviewer = rows(project, 'DH-1').filter((r) => r.actor.id === 'claude:reviewer');
    assert.deepEqual(reviewer.map((r) => [r.caller, r.mismatch]), [[TESTER, true], [OTHER, true]]);
    assert.ok(reviewer.every((r) => [first.receipt, second.receipt].includes(r.receipt)));
    // An actor whose receipts all name one caller is shown without the mark.
    const coord = rows(project, 'DH-1').filter((r) => r.actor.id === 'claude:coord');
    assert.ok(coord.length > 0);
    assert.ok(coord.every((r) => r.caller.name === 'tester' && r.mismatch === false));
  });

  test('a receipt without a caller object is shown as not recorded and does not vote (AC2)', () => {
    const { project } = fixtures.tasks(1);
    writeGrill(project);
    // An older hb wrote this receipt, before the field existed.
    const [file, content] = receiptFile('DH-1', 'grill', 'claude:reviewer', 7, { taskVersion: task(project, ['show', 'DH-1', '--json']).version, findings: [] }, 'reviewer');
    const ref = 'refs/remotes/origin/hb/backlog';
    importCommits(project, ref, [{ files: { [file]: content }, message: 'an older hb wrote this grill' }]);
    git(project, 'push', '-q', 'origin', `${ref}:refs/heads/hb/backlog`);
    const old = rows(project, 'DH-1').find((r) => r.receipt === file);
    assert.equal(old.caller, null);
    assert.equal(old.mismatch, false);
    assert.ok(rows(project, 'DH-1').filter((r) => r.actor.id === 'claude:reviewer').every((r) => r.mismatch === false), 'an unrecorded receipt raises no mismatch by itself');
    assert.match(task(project, ['history', '--task', 'DH-1']), /claude:reviewer caller not recorded/);
    assert.equal(/ mismatch$/m.test(task(project, ['history', '--task', 'DH-1'])), false);
  });

  test('verify reports the grouping and keeps ok and the exit status through a mismatch (AC3)', () => {
    const { project } = fixtures.tasks(1);
    writeGrill(project);
    const clean = run(project, ['verify', '--json']);
    assert.equal(clean.status, 0, clean.stderr);
    const agree = JSON.parse(clean.stdout);
    assert.equal(agree.ok, true);
    assert.equal(agree.identities.unrecorded, 0);
    assert.ok(agree.identities.recorded > 1);
    assert.deepEqual(agree.identities.mismatches, []);
    git(project, 'config', 'user.name', 'other');
    git(project, 'config', 'user.email', 'other@example.com');
    writeGrill(project);
    const mixed = run(project, ['verify', '--json']);
    assert.equal(mixed.status, 0, 'a mismatch changes no exit status');
    const differ = JSON.parse(mixed.stdout);
    assert.equal(differ.ok, true, 'a mismatch is not a problem');
    assert.deepEqual(differ.problems, agree.problems);
    assert.deepEqual(differ.identities.mismatches, [{ actor: 'claude:reviewer', identities: [TESTER, OTHER] }]);
    assert.equal(differ.identities.recorded, agree.identities.recorded + 1);
    assert.equal(differ.identities.unrecorded, 0);
  });

  test('doctor prints one warning line for each actor whose callers differ and none when they agree (AC4)', () => {
    const { project } = fixtures.tasks(1);
    writeGrill(project);
    const identityWarnings = (report) => report.warnings.filter((w) => w.startsWith('backlog identity:'));
    const agree = doctor(project);
    assert.deepEqual(identityWarnings(agree), []);
    // The exit status follows drift alone, so the same project exits the same way with and without the warning.
    const cli = () => spawnSync(process.execPath, [CLI, 'doctor', '--project', project, '--json'], { encoding: 'utf8', windowsHide: true });
    const clean = cli();
    assert.equal(JSON.parse(clean.stdout).warnings.filter((w) => w.startsWith('backlog identity:')).length, 0);
    git(project, 'config', 'user.name', 'other');
    git(project, 'config', 'user.email', 'other@example.com');
    writeGrill(project);
    const mixed = doctor(project);
    const warnings = identityWarnings(mixed);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /claude:reviewer/);
    assert.match(warnings[0], new RegExp(`tester/${TESTER.key}`));
    assert.match(warnings[0], new RegExp(`other/${OTHER.key}`));
    assert.deepEqual(mixed.drift, agree.drift);
    const warned = cli();
    assert.equal(warned.status, clean.status, 'the identity warning changes no exit status');
    assert.equal(JSON.parse(warned.stdout).warnings.filter((w) => w.startsWith('backlog identity:')).length, 1);
  });
});
