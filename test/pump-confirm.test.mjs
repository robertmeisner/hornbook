// hb pump under the ledger setting pumpConfirm (on when unset): run by the task's PO or a PO delegate, it confirms an
// adjudication that rejects every finding and records READY on the version it weighed; anything else stays a NEEDS
// COORDINATOR line. The settings tests read isolated ledgers; only the pump's run scheduling is stubbed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildProposal } from '../components/backlog/lib/adjudicate.mjs';
import { pumpConfirmSetting } from '../components/backlog/lib/state.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { gate, git, importCommits, ledgerTip, setup, task, writeJsonFile, tmp } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const PO = 'claude:po';
const V = 'a'.repeat(64);
const run = (id, workflow, minutesAgo) => ({ id, workflow: `hornbook-${workflow}`, task: 'DH-1', status: 'completed', stale: false, live: false, started: NOW - minutesAgo * 60000, ended: NOW - minutesAgo * 60000 });
const HUMAN = [{ role: 'po', delegate: PO, scope: '*', actor: 'human:robert' }];
const REF = 'refs/heads/hb/backlog';
const stored = (remote) => JSON.parse(git(remote, 'show', `${REF}:hb.json`)).pumpConfirm;

const save = (p, data, as = 'human:robert') => task(p, ['edit', 'DH-1', '--file', writeJsonFile(tmp(), 'edit.json', data)], { as });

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
    brief: () => ({ claims: [], decisions: [], next: [], delegations, settings: { pumpConfirm: { value: pumpConfirm, source: 'default' } } }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { calls, lines, cycle, needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}
// A pump under --land on a real ledger: its reads, its READY write and, with a build place, its claim are the pump's own.
function landing(p, { builds = 0 } = {}) {
  const real = projectIo(p, PO);
  const lines = [], started = [];
  const io = {
    status: real.status, roles: real.roles, splitDrafts: real.splitDrafts, brief: real.brief, ready: real.ready, acceptedBlockers: real.acceptedBlockers,
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [], launches: () => ({ tasks: [], unnamed: [] }),
    lane: (sub) => { if (sub === 'status') return { lane: null, steps: [] }; throw new Error(`unexpected lane ${sub}`); },
    propose: builds ? real.propose : () => ({ ids: [], free: 0 }), claim: (id) => { if (!builds) throw new Error('unexpected claim'); return real.claim(id); },
    start: (workflow, id) => { if (!builds) throw new Error('unexpected launch'); started.push(`${workflow} ${id}`); return { run: 'build-1' }; },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds, grooms: 0, land: true, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { lines, started, cycle, readied: () => lines.filter((l) => l.startsWith('recorded READY for DH-1')).length, asked: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: approve READY for DH-1')) };
}
const left = (why) => `NEEDS COORDINATOR: the adjudication of DH-1 ended (run adj); hb run --check adj --as ${PO} prints the proposal and its digest, and --digest confirms it; then groom DH-1 again or approve READY${why ? ` (not confirmed by the pump: ${why})` : ''}`;

test('a PO delegate confirms an adjudication that rejects every finding and records READY, once', async () => {
  const p = project();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, ['check adj', 'confirm adj dddd', 'ready DH-1 aaaa']);
  assert.deepEqual(p.needs(), []);
  assert.ok(p.lines.includes('confirmed adjudication adj of DH-1 (2 findings rejected, none accepted or deferred) and recorded READY under pumpConfirm'), p.lines.join('\n'));
  assert.match(p.lines.find((l) => l.startsWith('channel: ')), /^channel: confirmed by hb pump under the ledger setting pumpConfirm: adjudication run adj rejects all 2 findings .* READY recorded by claude:po as the PO of DH-1 or a PO delegate/);
});

test('with the setting off, or for anything that needs judgement, the adjudication stays with the coordinator', async () => {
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

test('pumpConfirm is on when unset and shown so, an authorized set stores a choice, and ready can be bound to a version', () => {
  const { project, remote } = setup(1);
  const tip = ledgerTip(remote);
  const brief = () => task(project, ['brief', '--json']).settings.pumpConfirm;
  assert.deepEqual(brief(), { value: true, source: 'default' });
  assert.match(task(project, ['brief']), /^ {2}pumpConfirm: true \(default\)$/m);
  assert.equal(ledgerTip(remote), tip, 'reads do not store the default');
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: 'claude:coord', fail: true }), /claude:coord may not change pumpConfirm: it is changed by a person, the owner \(none named\), a ledger-wide owner or PO delegate/);
  task(project, ['delegate', '*', '--role', 'po', '--delegate', PO, '--channel', 'chat: "you approve READY"'], { as: 'human:robert' });
  const delegated = ledgerTip(remote);
  assert.match(task(project, ['set', 'pumpConfirm', '1', '--channel', 'chat: on'], { as: PO, fail: true }), /pumpConfirm needs true or false/);
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: PO, fail: true }), /gives its reason: add --channel/);
  assert.equal(ledgerTip(remote), delegated, 'refused sets write nothing');
  assert.equal(task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO }), 'set pumpConfirm to true\n');
  assert.equal(stored(remote), true, 'a choice equal to the default is stored');
  assert.deepEqual(brief(), { value: true, source: 'stored' });
  assert.match(task(project, ['brief']), /^ {2}pumpConfirm: true \(stored\)$/m);

  // Receipts of the PO's delegate: they count while pumpConfirm is on, whoever switched it, and stop counting on opt-out.
  const dir = tmp();
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  const adjudicate = (disposition, subject = 'task', receipt = g, finding = 'F1') => task(project, ['record', 'DH-1', 'adjudication', '--file',
    writeJsonFile(dir, `a-${subject}-${disposition}.json`, { subject, dispositions: [{ receipt, finding, disposition, note: 'weighed' }] })], { as: PO });
  const ignored = () => task(project, ['status', 'DH-1', '--json']).ignored.filter((i) => i.reason === `${PO} is not the coordinator or a delegate`).length;
  adjudicate('rejected');
  assert.equal(ignored(), 0, 'with pumpConfirm on a task adjudication that rejects every finding counts');
  assert.equal(task(project, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' }), 'set pumpConfirm to false\n');
  assert.deepEqual(brief(), { value: false, source: 'stored' });
  assert.equal(ignored(), 1, 'after the opt-out it stops counting');
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat'], { as: PO, fail: true }), /unadjudicated material findings/);
  task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO });
  assert.equal(ignored(), 0);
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

test('a model that read no settings is not a default: pumpConfirm stays off', () => {
  assert.deepEqual(pumpConfirmSetting({}), { value: false, source: 'invalid', problem: 'settings were not read' });
  assert.deepEqual(pumpConfirmSetting({ hb: {} }), { value: true, source: 'default' });
  assert.deepEqual(pumpConfirmSetting({ hb: {}, hbError: 'hb.json: unreadable blob' }), { value: false, source: 'invalid', problem: 'hb.json: unreadable blob' });
});

test('a damaged hb.json or an invalid stored value never turns pumpConfirm on; only a missing file or key is the default', () => {
  const { project: p, remote } = setup(1);
  const dir = tmp();
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }, { id: 'F2', severity: 'blocker', text: 'clarify' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
  const grill = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  task(p, ['delegate', 'DH-1', '--role', 'po', '--delegate', PO, '--channel', 'chat: delegate'], { as: 'human:robert' });
  // The task's PO and a PO delegate each record a manual all-rejected task adjudication.
  for (const [finding, as] of [['F1', 'human:robert'], ['F2', PO]]) {
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, `${finding}.json`, { subject: 'task', dispositions: [{ receipt: grill, finding, disposition: 'rejected', note: 'already addressed' }] })], { as });
  }
  const ignored = (...args) => task(p, ['status', 'DH-1', '--json', ...args]).ignored.filter((i) => /^(human:robert|claude:po) is not the coordinator or a delegate$/.test(i.reason)).length;
  assert.equal(ignored(), 0, 'both count on the unset ledger');
  const raw = git(remote, 'show', `${REF}:hb.json`);
  for (const text of ['{', 'null', '[]', '42', '{"pumpConfirm":"true"}', '{"pumpConfirm":null}']) {
    importCommits(remote, REF, [{ files: { 'hb.json': text } }]);
    const before = ledgerTip(remote);
    assert.equal(ignored(), 2, text);
    if (text.startsWith('{"pump')) assert.deepEqual(task(p, ['brief', '--json']).settings.pumpConfirm, { value: false, source: 'invalid', problem: 'hb.json pumpConfirm must be true or false' }, text);
    else assert.match(task(p, ['brief', '--json'], { fail: true }), /hb\.json/, text);
    assert.equal(ledgerTip(remote), before, 'reads do not change the ledger');
  }
  // An hb.json blob git cannot read is damage, not absence.
  const env = { ...process.env, GIT_INDEX_FILE: path.join(p, '.git', 'hb-missing-index') };
  const runGit = (...args) => execFileSync('git', args, { cwd: p, env, encoding: 'utf8', windowsHide: true }).trim();
  const tip = runGit('rev-parse', `refs/remotes/origin/hb/backlog`);
  runGit('read-tree', tip);
  runGit('update-index', '--add', '--cacheinfo', `100644,${'f'.repeat(40)},hb.json`);
  const unreadable = runGit('commit-tree', runGit('write-tree', '--missing-ok'), '-p', tip, '-m', 'unreadable settings fixture');
  assert.equal(ignored('--ref', unreadable), 2, 'an unreadable hb.json');
  importCommits(remote, REF, [{ files: { 'hb.json': null } }]);
  assert.deepEqual(task(p, ['brief', '--json']).settings.pumpConfirm, { value: true, source: 'default' }, 'a missing file is the default');
  assert.equal(ignored(), 0);
  importCommits(remote, REF, [{ files: { 'hb.json': raw } }]);
  assert.equal(ignored(), 0);
  task(p, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
  assert.equal(stored(remote), false, 'false is persisted on a previously unset ledger');
  assert.equal(ignored(), 2);
});

test('a distinct PO pumps a digest-bound adjudication on an unset ledger through the real write, but not after opt-out or of a text nobody has read', async () => {
  for (const variant of ['plain', 'optOut', 'rewritten']) {
    const optOut = variant === 'optOut', rewritten = variant === 'rewritten';
    const { project: p, remote } = setup(1);
    if (optOut) task(p, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' });
    const dir = tmp();
    task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
    if (rewritten) save(p, { scope: 'Another change.' });
    const selection = task(p, ['findings', 'DH-1', '--subject', 'task', '--json']);
    const art = path.join(dir, 'art');
    fs.mkdirSync(path.join(art, 'evidence'), { recursive: true });
    fs.writeFileSync(path.join(art, 'evidence', 'task.txt'), 'evidence');
    const bytes = buildProposal(selection, { findings: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, disposition: 'rejected', reason: 'already addressed', evidence: ['evidence/task.txt'] })) }, 'adj');
    const proposal = path.join(art, 'proposal.json');
    fs.writeFileSync(proposal, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (variant === 'plain') {
      // The setting never widens who or what may be confirmed: another actor, a finding kept, code findings and a stale version are refused.
      const refuse = (buffer, subject, as) => {
        const file = path.join(art, 'refused.json');
        fs.writeFileSync(file, buffer);
        return task(p, ['adjudicate', 'DH-1', '--run', 'adj', '--subject', subject, '--proposal', file, '--digest', createHash('sha256').update(buffer).digest('hex'), '--artifacts', art, '--json'], { as, fail: true });
      };
      const altered = (change) => Buffer.from(JSON.stringify(change(JSON.parse(bytes))));
      assert.match(refuse(bytes, 'task', 'codex:other'), /not the coordinator/);
      assert.match(refuse(altered((v) => { v.findings[0].disposition = 'accepted'; return v; }), 'task', 'human:robert'), /not the coordinator/);
      assert.match(refuse(altered((v) => { v.subject = 'code'; return v; }), 'code', 'human:robert'), /not the coordinator/);
      assert.match(refuse(altered((v) => { v.taskVersion = 'b'.repeat(64); return v; }), 'task', 'human:robert'), /stale or invalid proposal/);
    }
    const lines = [];
    let kept = [], checks = 0;
    const actor = 'human:robert';
    const io = {
      status: projectIo(p, actor).status, requests: (list) => { kept = list.open; },
      runs: () => [run('groom', 'groom', 60), run('adj', 'adjudicate', 5)],
      recorded: () => new Map([['groom', 'passed'], ['adj', 'passed']]),
      check: () => { checks++; return { verdict: 'passed', proposal: { text: bytes.toString(), digest } }; },
      confirm: (id, sha) => task(p, ['adjudicate', 'DH-1', '--run', id, '--subject', 'task', '--proposal', proposal, '--digest', sha, '--artifacts', art, '--json'], { as: actor }),
      ready: (id, version, channel) => task(p, ['ready', id, '--expect-version', version, '--channel', channel], { as: actor }),
      roles: () => ({ ...task(p, ['show', 'DH-1', '--json']).meta, version: selection.taskVersion }),
      refining: () => [{ id: 'DH-1', condition: null }],
      brief: () => task(p, ['brief', '--json']),
      propose: () => ({ ids: [], free: 0 }), start: () => { throw new Error('unexpected launch'); }, claim: () => {},
    };
    const before = ledgerTip(remote);
    const memo = { said: new Set(), tried: new Set() };
    const cycle = () => pumpCycle({ actor, builds: 0, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l) });
    await cycle();
    if (rewritten) {
      await cycle();
      assert.equal(ledgerTip(remote), before, lines.join('\n'));
      const asked = lines.filter((l) => l.startsWith('NEEDS COORDINATOR: '));
      assert.equal(asked.length, 1, lines.join('\n'));
      // The kept request still says it after the second cycle, and the ended run was read once.
      assert.deepEqual(kept.map((r) => `NEEDS COORDINATOR: ${r.text}`), asked);
      assert.equal(checks, 1);
      assert.match(asked[0], /the adjudication of DH-1 ended .*no independent reviewer has read these parts of its text: Scope; .*hb run --check adj --digest <digest> --as <coordinator>, then hb task ready DH-1 .*hb task scope-change DH-1 --reason "<why>" --regrill/);
      // The first way on, as the request gives it: the confirmation by the digest, then READY.
      assert.match(task(p, ['ready', 'DH-1', '--channel', 'chat: as it is'], { as: actor, fail: true }), /unadjudicated material findings/);
      io.confirm('adj', digest);
      task(p, ['ready', 'DH-1', '--channel', 'chat: as it is'], { as: actor });
      assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
      continue;
    }
    if (optOut) {
      assert.equal(ledgerTip(remote), before);
      assert.ok(lines.some((l) => l.startsWith('NEEDS COORDINATOR: the adjudication')), lines.join('\n'));
      assert.notEqual(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
      continue;
    }
    assert.ok(lines.some((l) => l.startsWith('confirmed adjudication')), lines.join('\n'));
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.stage, 'READY');
    const receiptPath = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'adjudication').receipt;
    const receipt = JSON.parse(git(remote, 'show', `${REF}:${receiptPath}`));
    assert.equal(receipt.actor.id, actor);
    assert.equal(receipt.taskVersion, selection.taskVersion);
    assert.equal(receipt.proposalDigest, digest);
    assert.ok(!status.ignored.some((r) => r.receipt === receiptPath), 'status counts the receipt');
    assert.equal(stored(remote), undefined, 'the pump stored no setting');
  }
});

// DH-1971: the pump's own READY approval under --land reads the ledger. A task whose counted task adjudication of its
// current version accepted a blocker finding still has that fault in its text, so the pump leaves it to the coordinator
// until a groom after that adjudication leaves no accepted blocker; one whose adjudication rejected every finding is
// approved once, as before. The ledger and the pump's reads and READY write are real; only scheduling is stubbed.
test('the pump does not approve READY while an accepted blocker finding is still in the task, and does once a later groom leaves none', async () => {
  for (const disposition of ['accepted', 'rejected']) {
    const { project: p } = setup(1);
    const dir = tmp();
    task(p, ['delegate', 'DH-1', '--role', 'po', '--delegate', PO, '--channel', 'chat: delegate'], { as: 'human:robert' });
    task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'the criterion contradicts the scope' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
    const grill = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'a.json', { subject: 'task', taskVersion: task(p, ['show', 'DH-1', '--json']).version, dispositions: [{ receipt: grill, finding: 'F1', disposition, note: 'weighed' }] })], { as: 'claude:coord' });
    assert.deepEqual(gate(p, 'DH-1', 'READY').reasons, ['no PO approval for the current version'], disposition);
    const { lines, cycle, readied, asked: requests } = landing(p);
    await cycle();
    await cycle();
    if (disposition === 'rejected') {
      assert.equal(readied(), 1, lines.join('\n'));
      assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
      continue;
    }
    assert.equal(readied(), 0, lines.join('\n'));
    assert.notEqual(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
    const asked = requests();
    assert.equal(asked.length, 1, lines.join('\n'));
    assert.ok(asked[0].includes(`${grill}#F1`) && asked[0].includes('groom DH-1 again') && asked[0].includes('approve READY by hand'), asked[0]);
    // A later groom round of the same version that leaves no blocker clears it: the pump approves as before.
    task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g2.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review-2' } });
    assert.deepEqual(gate(p, 'DH-1', 'READY').reasons, ['no PO approval for the current version']);
    await cycle();
    assert.equal(readied(), 1, lines.join('\n'));
    assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'READY');
  }
});

// DH-3012: a version its PO drafted needs no recheck, so its READY gate can miss only the approval although nobody but
// its writer has read it. The pump leaves that approval to a person or agent; both ways its request names go on from there.
const grilled = (findings = []) => {
  const { project: p } = setup(1);
  task(p, ['delegate', 'DH-1', '--role', 'po', '--delegate', PO, '--channel', 'chat: delegate'], { as: 'human:robert' });
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
  return p;
};
const onlyApproval = (p) => assert.deepEqual(gate(p, 'DH-1', 'READY').reasons, ['no PO approval for the current version']);

test('the pump asks once about a text the PO rewrote after its review, and goes on once it is approved on purpose or sent to a groom', async () => {
  for (const way of ['ready', 'regrill']) {
    const p = grilled();
    save(p, { scope: 'Another change.' });
    onlyApproval(p);
    const pump = landing(p, { builds: 1 });
    await pump.cycle();
    await pump.cycle();
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.stage, 'REFINING', pump.lines.join('\n'));
    assert.deepEqual(status.unread, ['Scope']);
    assert.equal(pump.readied(), 0);
    assert.equal(pump.asked().length, 1, pump.lines.join('\n'));
    assert.match(pump.asked()[0], /not approved by the pump: no independent reviewer has read these parts of its text: Scope; .*hb task ready DH-1 .*hb task scope-change DH-1 --reason "<why>" --regrill/);
    if (way === 'ready') task(p, ['ready', 'DH-1', '--channel', 'chat: as it is'], { as: 'human:robert' });
    else task(p, ['scope-change', 'DH-1', '--reason', 'a reviewer reads it', '--regrill', '--channel', 'chat: read it'], { as: 'human:robert' });
    await pump.cycle();
    assert.ok(pump.lines.includes('HANDLED: DH-1 no longer waits for READY approval'), pump.lines.join('\n'));
    assert.equal(pump.readied(), 0);
    assert.deepEqual(pump.started, way === 'ready' ? ['hornbook-task DH-1'] : []);
    if (way === 'ready') assert.equal(task(p, ['status', 'DH-1', '--json']).claim.actor.id, PO);
    else assert.match(gate(p, 'DH-1', 'READY').reasons.join('\n'), /grill/);
  }
});

test('the pump still approves reviewed work by itself: a plain groom, other paths, a reviewer\'s exact words and a recheck of the new text', async () => {
  const cases = {
    'a plain groom': () => grilled(),
    'other paths': () => { const p = grilled(); save(p, { paths: ['src/other'] }); return p; },
    'exact words': () => {
      const p = grilled([{ id: 'F1', severity: 'blocker', text: 'name the page', section: 'scope', replace: [{ old: 'The change.', new: 'The change, and its page.' }] }]);
      const { receipt } = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill');
      task(p, ['edit', 'DH-1', '--apply', `${receipt}#F1`], { as: 'human:robert' });
      return p;
    },
    'a recheck of the new text': () => {
      const p = grilled();
      save(p, { scope: 'Another change.' });
      task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 'review' } });
      return p;
    },
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const p = prepare();
    onlyApproval(p);
    const pump = landing(p);
    await pump.cycle();
    assert.equal(pump.readied(), 1, `${name}: ${pump.lines.join('\n')}`);
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.stage, 'READY', name);
    assert.ok(!('unread' in status), name);
  }
});
