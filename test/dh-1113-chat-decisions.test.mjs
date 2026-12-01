// DH-1114 (child of DH-1113): a person's resume, READY approval, acceptance or rejection given in the chat counts when an
// agent holding the task's coordinator role records it with their words (`said`), and only when that person could have
// made the decision themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, fixtures, importCommits, ledgerTip, receiptFile, refine, run, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const ANN = 'human:ann';
const CO = 'claude:coord';
const status = (p, id) => task(p.project, ['status', id, '--json']);
const history = (p, id) => task(p.project, ['history', '--task', id, '--json']).history;
const words = (person = ANN) => ['--person', person, '--words', 'yes, go on', '--source', 'chat 2026-11-27'];
const pause = (p, id) => task(p.project, ['pause', id, '--reason', 'owner hold'], { as: CO });
const grill = (p, id) => task(p.project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'codex:reviewer', env: { HB_SESSION: 's-review' } });

// DH-1 to DH-4 with PO and owner human:ann and coordinator claude:coord; claude:deputy appointed coordinator of DH-4.
const ann = () => snapshot('chat ann', () => {
  const p = fixtures.tasks(4);
  for (const id of ['DH-1', 'DH-2', 'DH-3', 'DH-4']) refine(p.project, id, ANN, { po: ANN, owner: ANN, coordinator: CO });
  task(p.project, ['appoint-coordinator', 'DH-4', '--delegate', 'claude:deputy', '--channel', 'chat: deputy coordinates DH-4'], { as: ANN });
  return p;
});

// The same, with DH-1 grilled, DH-2 and DH-3 at ACCEPTANCE and DH-4 paused.
const deciding = () => snapshot('chat deciding', () => {
  const p = ann();
  for (const [id, claimant] of [['DH-2', 'codex:w2'], ['DH-3', 'codex:w3']]) {
    grill(p, id);
    task(p.project, ['ready', id, '--channel', 'chat: ready'], { as: ANN });
    task(p.project, ['claim', id], { as: claimant });
    advance(p.project, id, 'ACCEPTANCE');
  }
  grill(p, 'DH-1');
  pause(p, 'DH-4');
  return p;
});

const boundAccept = (p, id) => {
  const d = task(p.project, ['show', id, '--json']).derived;
  const verify = history(p, id).filter((r) => r.type === 'verify').at(-1).receipt;
  return ['accept', id, '--expect-version', d.version, '--expect-verify', verify];
};

test('the coordinator by field and an appointed coordinator lift a pause with the person\'s words, shown in history', () => {
  const p = ann();
  pause(p, 'DH-1');
  pause(p, 'DH-4');
  for (const [id, as] of [['DH-1', CO], ['DH-4', 'claude:deputy']]) {
    const res = run(p.project, ['resume', id, ...words()], { as });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(status(p, id).condition, null, `${id} is no longer paused`);
  }

  const row = history(p, 'DH-1').find((r) => r.type === 'resume');
  assert.equal(row.actor.id, CO);
  assert.deepEqual(row.said, { person: ANN, words: 'yes, go on', source: 'chat 2026-11-27' });
  const line = task(p.project, ['history', 'DH-1']).split('\n').find((l) => / resume /.test(l));
  assert.match(line, /claude:coord for human:ann/);
  assert.ok(line.includes('"yes, go on"') && line.includes('chat 2026-11-27'), line);

  // A person's own resume carries no `said`.
  pause(p, 'DH-1');
  task(p.project, ['resume', 'DH-1', '--channel', 'chat: go on'], { as: ANN });
  const own = history(p, 'DH-1').filter((r) => r.type === 'resume').at(-1);
  assert.equal(own.actor.id, ANN);
  assert.ok(!('said' in own), JSON.stringify(own));
});

test('the coordinator records a READY approval, a bound acceptance and a rejection in the person\'s words', () => {
  const p = deciding();
  let res = run(p.project, ['ready', 'DH-1', ...words()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(status(p, 'DH-1').stage, 'READY');

  res = run(p.project, [...boundAccept(p, 'DH-2'), ...words()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(status(p, 'DH-2').stage, 'DONE');
  const record = task(p.project, ['show', 'DH-2']).split('\n').find((l) => l.startsWith('accepted by:'));
  assert.match(record, /^accepted by: human:ann \(owner\).*claude:coord/);

  res = run(p.project, ['reject', 'DH-3', '--to', 'IMPLEMENTING', '--reason', 'redo', ...words()], { as: CO });
  assert.equal(res.status, 0, res.stderr);
  // The rejection sends DH-3 back to IMPLEMENTING: it ends the claim, so the derived stage reads READY, as for a person's
  // own reject (test/backlog-flow.test.mjs).
  const s = status(p, 'DH-3');
  assert.equal(s.rejection?.returnTo, 'IMPLEMENTING');
  assert.equal(s.stage, 'READY');
});

test('each words form is refused, writing nothing, when the recorder does not coordinate or the person holds no role', () => {
  const p = deciding();
  const forms = [
    ['resume', ['resume', 'DH-4'], /PO|owner/],
    ['ready', ['ready', 'DH-1'], /PO/],
    ['accept', boundAccept(p, 'DH-2'), /owner/],
    ['reject', ['reject', 'DH-3', '--to', 'IMPLEMENTING'], /owner/],
  ];
  const tip = ledgerTip(p.remote);
  for (const [name, args, role] of forms) {
    let res = run(p.project, [...args, ...words()], { as: 'claude:other' });
    assert.equal(res.status, 1, `${name}: ${res.stdout}`);
    assert.match(res.stderr, /limit \(a\): claude:other .*coordinator role/, name);
    res = run(p.project, [...args, ...words('human:mallory')], { as: CO });
    assert.equal(res.status, 1, `${name}: ${res.stdout}`);
    assert.match(res.stderr, /limit \(b\): human:mallory may not/, name);
    assert.match(res.stderr, role, name);
  }
  // An agent named as the person, and the options given in part, are refused too.
  for (const extra of [words('claude:po'), ['--words', 'yes, go on'], ['--person', ANN, '--words', ' ', '--source', 'chat']]) {
    const res = run(p.project, ['resume', 'DH-4', ...extra], { as: CO });
    assert.equal(res.status, 1, res.stdout);
  }
  assert.equal(ledgerTip(p.remote), tip, 'nothing was written');
  assert.equal(status(p, 'DH-4').condition, 'PAUSED');
});

test('the ledger ignores a words-form resume by a non-coordinator, and one naming an agent as the person', () => {
  const p = ann();
  pause(p, 'DH-1');
  const said = { person: ANN, words: 'yes, go on', source: 'chat 2026-11-27' };
  const [other, otherText] = receiptFile('DH-1', 'resume', 'claude:other', 90, { channel: 'chat', said });
  const [agent, agentText] = receiptFile('DH-1', 'resume', CO, 91, { channel: 'chat', said: { ...said, person: 'claude:po' } });
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [other]: otherText } }, { files: { [agent]: agentText } }]);
  const s = status(p, 'DH-1');
  assert.equal(s.condition, 'PAUSED');
  for (const file of [other, agent]) assert.ok(s.ignored.some((x) => x.receipt === file), JSON.stringify(s.ignored));
});
