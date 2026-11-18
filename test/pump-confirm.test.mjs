// hb pump under the ledger setting pumpConfirm: run by the task's PO or a PO delegate, it confirms an adjudication that
// rejects every finding and records READY on the version it weighed; anything else stays a NEEDS COORDINATOR line.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pumpCycle } from '../src/pump.mjs';
import { buildProposal } from '../components/backlog/lib/adjudicate.mjs';
import { buildModel } from '../components/backlog/lib/state.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
import { openCache } from '../components/backlog/lib/cache.mjs';
import { git, importCommits, ledgerTip, setup, task, writeJsonFile, tmp } from './backlog-helpers.mjs';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const PO = 'claude:po';
const V = 'a'.repeat(64);
const run = (id, workflow, minutesAgo) => ({ id, workflow: `harness-${workflow}`, task: 'DH-1', status: 'completed', stale: false, live: false, started: NOW - minutesAgo * 60000, ended: NOW - minutesAgo * 60000 });
const HUMAN = [{ role: 'po', delegate: PO, scope: '*', actor: 'human:robert' }];

function project({ pumpConfirm = true, dispositions = ['rejected', 'rejected'], subject = 'task', version = V, delegations = HUMAN, ready } = {}) {
  const calls = [], lines = [];
  const proposal = { run: 'adj', task: 'DH-1', subject, taskVersion: V, findings: dispositions.map((d, i) => ({ receipt: 'g', finding: `F${i}`, disposition: d })) };
  const io = {
    runs: () => [run('groom', 'groom', 60), run('adj', 'adjudicate', 5)],
    recorded: () => new Map([['groom', 'passed'], ['adj', 'passed']]),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed', proposal: { text: JSON.stringify(proposal), digest: 'd'.repeat(64) } }; },
    confirm(id, digest) { calls.push(`confirm ${id} ${digest.slice(0, 4)}`); return { recorded: { receipt: 'r' } }; },
    ready(id, v, channel) { calls.push(`ready ${id} ${v.slice(0, 4)}`); lines.push(`channel: ${channel}`); if (ready) throw ready; },
    start() { throw new Error('nothing starts here'); },
    propose: () => ({ ids: [], free: 0 }),
    claim() {},
    roles: () => ({ coordinator: PO, po: 'human:robert', version }),
    refining: () => [{ id: 'DH-1', condition: null }],
    brief: () => ({ claims: [], decisions: [], next: [], delegations, ...(pumpConfirm && { pumpConfirm: true }) }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { calls, lines, cycle, needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}
const left = (why) => `NEEDS COORDINATOR: the adjudication of DH-1 ended (run adj); hb run --check adj --as ${PO} prints the proposal and its digest, and --digest confirms it; then groom DH-1 again or approve READY${why ? ` (not confirmed by the pump: ${why})` : ''}`;

test('under pumpConfirm a PO delegate confirms an adjudication that rejects every finding and records READY, once', async () => {
  const p = project();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, ['check adj', 'confirm adj dddd', 'ready DH-1 aaaa']);
  assert.deepEqual(p.needs(), []);
  assert.ok(p.lines.includes('confirmed adjudication adj of DH-1 (2 findings rejected, none accepted or deferred) and recorded READY under pumpConfirm'), p.lines.join('\n'));
  assert.match(p.lines.find((l) => l.startsWith('channel: ')), /^channel: confirmed by hb pump under the ledger setting pumpConfirm: adjudication run adj rejects all 2 findings .* READY recorded by claude:po as the PO of DH-1 or a PO delegate it recorded$/);
});

test('without the setting, or for anything that needs judgement, the adjudication stays with the coordinator', async () => {
  const cases = [
    [{ pumpConfirm: false }, null, []],
    [{ dispositions: ['rejected', 'accepted'] }, 'it accepted 1 of 2 findings, which needs judgement', ['check adj']],
    [{ dispositions: ['deferred', 'rejected'] }, 'it deferred 1 of 2 findings, which needs judgement', ['check adj']],
    [{ subject: 'code' }, 'it has no passed proposal on task findings', ['check adj']],
    [{ version: 'b'.repeat(64) }, 'DH-1 changed since the adjudication weighed it', ['check adj']],
    [{ delegations: [] }, 'claude:po is neither the PO of DH-1 (human:robert) nor a PO delegate it recorded', []],
    // A delegation another agent wrote is not the PO's.
    [{ delegations: [{ ...HUMAN[0], actor: 'claude:other' }] }, 'claude:po is neither the PO of DH-1 (human:robert) nor a PO delegate it recorded', []],
    [{ ready: new Error('DH-1 is not READY: field paths is empty') }, 'the adjudication is confirmed, but READY was refused: DH-1 is not READY: field paths is empty', ['check adj', 'confirm adj dddd', 'ready DH-1 aaaa']],
  ];
  for (const [options, why, calls] of cases) {
    const p = project(options);
    await p.cycle();
    await p.cycle();
    assert.deepEqual(p.calls, calls, JSON.stringify(options));
    assert.deepEqual(p.needs(), [left(why)], JSON.stringify(options));
  }
});

test('pumpConfirm is on by default, explicit choices require authority, and ready can be bound to a version', () => {
  const { project, remote } = setup(1);
  const tip = ledgerTip(remote);
  const brief = () => task(project, ['brief', '--json']);
  assert.equal(brief().pumpConfirm, true);
  assert.equal(brief().pumpConfirmSource, 'default');
  assert.match(task(project, ['brief']), /pumpConfirm: true \(default\)/);
  assert.equal(ledgerTip(remote), tip);
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: 'claude:coord', fail: true }), /claude:coord may not change pumpConfirm: it is changed by a person, the owner \(none named\), a ledger-wide owner or PO delegate/);
  task(project, ['delegate', '*', '--role', 'po', '--delegate', PO, '--channel', 'chat: "you approve READY"'], { as: 'human:robert' });
  assert.match(task(project, ['set', 'pumpConfirm', '1', '--channel', 'chat: on'], { as: PO, fail: true }), /pumpConfirm needs true or false/);
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: PO, fail: true }), /gives its reason: add --channel/);
  assert.equal(task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO }), 'set pumpConfirm to true\n');
  assert.equal(brief().pumpConfirm, true);
  assert.equal(brief().pumpConfirmSource, 'stored');
  assert.equal(JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json')).pumpConfirm, true);
  assert.equal(task(project, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' }), 'set pumpConfirm to false\n');
  assert.equal(brief().pumpConfirm, false);
  assert.equal(brief().pumpConfirmSource, 'stored');

  const dir = tmp();
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  // The PO's delegate weighs findings only under pumpConfirm, only task findings and only by rejecting every one.
  const adjudicate = (disposition, subject = 'task', receipt = g, finding = 'F1') => task(project, ['record', 'DH-1', 'adjudication', '--file',
    writeJsonFile(dir, `a-${subject}-${disposition}.json`, { subject, dispositions: [{ receipt, finding, disposition, note: 'weighed' }] })], { as: PO });
  const ignored = () => task(project, ['status', 'DH-1', '--json']).ignored.filter((i) => i.reason === `${PO} is not the coordinator or a delegate`).length;
  adjudicate('rejected');
  assert.equal(ignored(), 1, 'with pumpConfirm off a task adjudication by the PO does not count');
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat'], { as: PO, fail: true }), /unadjudicated material findings/);
  task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO });
  assert.equal(ignored(), 0);
  task(project, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
  assert.equal(ignored(), 1, 'historical manual receipt stops counting on opt-out');
  task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO });
  adjudicate('accepted');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'r.json', { base: 'a'.repeat(40), head: 'b'.repeat(40), findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] })], { as: 'claude:reviewer' });
  const r = task(project, ['history', '--task', 'DH-1', '--json']).history.find((x) => x.type === 'review').receipt;
  adjudicate('rejected', 'code', r, 'B1');
  assert.equal(ignored(), 2, 'one that accepts a finding, and a code adjudication, do not count even with pumpConfirm on');
  const version = task(project, ['show', 'DH-1', '--json']).version;
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat', '--expect-version', 'b'.repeat(64)], { as: PO, fail: true }), new RegExp(`DH-1 is at version ${version}, not the expected b{64}; nothing recorded`));
  task(project, ['ready', 'DH-1', '--channel', 'chat', '--expect-version', version], { as: PO });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
});

test('invalid settings never default on', () => {
  for (const text of ['{', 'null', '[]', '42', '{"pumpConfirm":"true"}', '{"pumpConfirm":null}', undefined]) {
    const model = buildModel(new Map([['hb.json', text]]), new Map());
    assert.equal(model.pumpConfirm, false, String(text));
    assert.ok(model.errors.some((e) => e.startsWith('hb.json:')), String(text));
  }
  const missing = buildModel(new Map(), new Map());
  assert.equal(missing.pumpConfirm, true);
});

test('historical PO receipts count while unset; real ledger readers fail closed on invalid settings', () => {
  const { project: p, remote } = setup(1);
  const dir = tmp();
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }, { id: 'F2', severity: 'blocker', text: 'clarify' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
  const grill = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  task(p, ['delegate', 'DH-1', '--role', 'po', '--delegate', PO, '--channel', 'chat: delegate'], { as: 'human:robert' });
  for (const [finding, as] of [['F1', 'human:robert'], ['F2', PO]]) {
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, `${finding}.json`, { subject: 'task', dispositions: [{ receipt: grill, finding, disposition: 'rejected', note: 'already addressed' }] })], { as });
  }
  const ignored = () => task(p, ['status', 'DH-1', '--json']).ignored.filter((i) => /^(human:robert|claude:po) is not the coordinator or a delegate$/.test(i.reason)).length;
  assert.equal(ignored(), 0, 'manual PO and delegate receipts count on the unset ledger');
  const raw = git(remote, 'show', 'refs/heads/hb/backlog:hb.json');
  for (const text of ['{', 'null', '[]', '{"pumpConfirm":"true"}']) {
    importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': text } }]);
    const before = ledgerTip(remote);
    const brief = task(p, ['brief', '--json']);
    assert.equal(brief.pumpConfirm, false, text);
    assert.equal(brief.pumpConfirmSource, 'invalid', text);
    assert.match(brief.pumpConfirmProblem, /hb\.json:/);
    assert.equal(ignored(), 2, text);
    if (text !== '{"pumpConfirm":"true"}') assert.match(task(p, ['set', 'pumpConfirm', 'false'], { as: 'human:robert', fail: true }), /hb\.json is unreadable or not an object/);
    assert.equal(ledgerTip(remote), before, 'reads and refused writes do not change the ledger');
  }
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': null } }]);
  assert.equal(task(p, ['brief', '--json']).pumpConfirmSource, 'default', 'a genuinely missing file defaults on');
  assert.equal(ignored(), 0);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': raw } }]);
  assert.equal(ignored(), 0);
  task(p, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
  assert.equal(JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json')).pumpConfirm, false, 'false is persisted even on a previously unset ledger');
  assert.equal(ignored(), 2);
});

test('an unreadable ledger blob cannot be mistaken for an absent settings file', () => {
  const { remote } = setup(0);
  const tip = ledgerTip(remote);
  const blob = git(remote, 'rev-parse', `${tip}:hb.json`);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': null, 'hb.json/child': 'not settings' } }]);
  assert.throws(() => readLedger(remote, ledgerTip(remote)), /hb\.json is a directory/);
  fs.unlinkSync(path.join(remote, 'objects', blob.slice(0, 2), blob.slice(2)));
  assert.throws(() => readLedger(remote, tip), /cannot read ledger blob/);
});

test('settings must be a regular UTF-8 file, even when a blob was cached under another path', async (t) => {
  const { project } = setup(0);
  const gitInput = (args, input) => execFileSync('git', args, { cwd: project, input, encoding: 'utf8', windowsHide: true }).trim();
  const commit = (mode, name, bytes) => {
    const blob = gitInput(['hash-object', '-w', '--stdin'], bytes);
    const tree = gitInput(['mktree'], `${mode} blob ${blob}\t${name}\n`);
    return gitInput(['commit-tree', tree, '-m', 'settings fixture']);
  };
  const invalid = Buffer.concat([Buffer.from('{"pumpConf'), Buffer.from([0xff]), Buffer.from('m":false}')]);
  const other = commit('100644', 'other.json', invalid);
  const malformed = commit('100644', 'hb.json', invalid);
  const link = commit('120000', 'hb.json', Buffer.from('{}'));
  const valid = commit('100755', 'hb.json', Buffer.from('{"description":"�"}'));
  const cache = openCache(null, 'fixture');
  await t.test('malformed UTF-8 is refused even when that blob is cached under another path', () => {
    readLedger(project, other, cache);
    assert.throws(() => readLedger(project, malformed, cache), /hb\.json.*UTF-8/);
    assert.throws(() => readLedger(project, malformed), /hb\.json.*UTF-8/);
    assert.match(task(project, ['brief', '--ref', malformed, '--json'], { fail: true }), /hb\.json.*UTF-8/);
  });
  await t.test('a symlink is not a regular settings file', () => {
    assert.throws(() => readLedger(project, link, cache), /hb\.json.*regular/);
    assert.match(task(project, ['brief', '--ref', link, '--json'], { fail: true }), /hb\.json.*regular/);
  });
  await t.test('a regular executable file and valid replacement character are readable', () => {
    const snapshot = readLedger(project, valid, cache);
    assert.equal(buildModel(new Map(snapshot.files.map(([name, , text]) => [name, text])), new Map()).pumpConfirm, true);
  });
});

test('a distinct PO pumps a digest-bound adjudication on an unset ledger, but not after opt-out', async () => {
  for (const optOut of [false, true]) {
    const { project: p, remote } = setup(1);
    if (optOut) task(p, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
    const dir = tmp();
    task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
    const selection = task(p, ['findings', 'DH-1', '--subject', 'task', '--json']);
    const art = path.join(dir, 'art');
    fs.mkdirSync(path.join(art, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(art, 'evidence', 'task.txt'), 'evidence');
    const bytes = buildProposal(selection, { findings: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, disposition: 'rejected', reason: 'already addressed', evidence: ['evidence/task.txt'] })) }, 'adj');
    const proposal = path.join(art, 'proposal.json');
    fs.writeFileSync(proposal, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!optOut) {
      const reject = (buffer, subject, as) => {
        const file = path.join(art, 'refused.json');
        fs.writeFileSync(file, buffer);
        return task(p, ['adjudicate', 'DH-1', '--run', 'adj', '--subject', subject, '--proposal', file, '--digest', createHash('sha256').update(buffer).digest('hex'), '--artifacts', art, '--json'], { as, fail: true });
      };
      const variant = (change) => Buffer.from(JSON.stringify(change(JSON.parse(bytes))));
      assert.match(reject(bytes, 'task', 'codex:other'), /not the coordinator/);
      assert.match(reject(variant((v) => { v.findings[0].disposition = 'accepted'; return v; }), 'task', 'human:robert'), /not the coordinator/);
      assert.match(reject(variant((v) => { v.subject = 'code'; return v; }), 'code', 'human:robert'), /not the coordinator/);
      assert.match(reject(variant((v) => { v.taskVersion = 'b'.repeat(64); return v; }), 'task', 'human:robert'), /stale or invalid proposal/);
    }
    const lines = [];
    const actor = 'human:robert';
    const io = {
      runs: () => [run('groom', 'groom', 60), run('adj', 'adjudicate', 5)],
      recorded: () => new Map([['groom', 'passed'], ['adj', 'passed']]),
      check: () => ({ verdict: 'passed', proposal: { text: bytes.toString(), digest } }),
      confirm: (id, sha) => task(p, ['adjudicate', 'DH-1', '--run', id, '--subject', 'task', '--proposal', proposal, '--digest', sha, '--artifacts', art, '--json'], { as: actor }),
      ready: (id, version, channel) => task(p, ['ready', id, '--expect-version', version, '--channel', channel], { as: actor }),
      roles: () => ({ ...task(p, ['show', 'DH-1', '--json']).meta, version: selection.taskVersion }),
      refining: () => [{ id: 'DH-1', condition: null }],
      brief: () => task(p, ['brief', '--json']),
      propose: () => ({ ids: [], free: 0 }), start: () => { throw new Error('unexpected launch'); }, claim: () => {},
    };
    const before = ledgerTip(remote);
    await pumpCycle({ actor, builds: 0, grooms: 0, io, memo: { said: new Set(), tried: new Set() }, now: NOW, say: (l) => lines.push(l) });
    if (optOut) {
      assert.equal(ledgerTip(remote), before);
      assert.ok(lines.some((l) => l.startsWith('NEEDS COORDINATOR: the adjudication')), lines.join('\n'));
      assert.notEqual(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
      continue;
    }
    assert.notEqual(ledgerTip(remote), before);
    assert.ok(lines.some((l) => l.startsWith('confirmed adjudication')), lines.join('\n'));
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.stage, 'READY');
    const history = task(p, ['history', '--task', 'DH-1', '--json']).history;
    const receiptPath = history.find((r) => r.type === 'adjudication').receipt;
    const receipt = JSON.parse(git(remote, 'show', `refs/heads/hb/backlog:${receiptPath}`));
    assert.equal(receipt.actor.id, actor);
    assert.equal(receipt.taskVersion, selection.taskVersion);
    assert.equal(receipt.proposalDigest, digest);
    assert.ok(!status.ignored.some((r) => r.receipt === receiptPath));
    assert.equal(JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json')).pumpConfirm, undefined);
  }
});
