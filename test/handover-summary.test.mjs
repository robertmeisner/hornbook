// DH-2618: a project that keeps no quotations (`hb task set keepQuotes false`) hands its tasks to another agent, and moves
// its role defaults, on a summary in place of the owner's exact words. The receipt has its own type, handover-summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { handoverRequest } from '../components/backlog/lib/handover.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { effectiveRoles } from '../components/backlog/lib/state.mjs';
import { fixtures, git, ledgerTip, refine, run, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const OWNER = 'human:robert', OLD = 'claude:coord', NEW = 'codex:new', DEPUTY = 'codex:deputy';
const REF = 'refs/heads/hb/backlog';
const ROLES = ['po', 'owner', 'coordinator', 'implementer'];
const SUMMARY = 'The owner appointed codex:new to all four roles on every task, with no new spending.';
const WORDS = 'Appoint codex:new to these four roles for every task.';
const SOURCE = 'owner decision of 2026-12-21 in the project chat';
const IDS = ['DH-1', 'DH-2'];

// Two tasks the old agent holds every role on; the owner default is a person, who also named a ledger-wide owner delegate.
const project = () => sharedSnapshot('handover-summary project', () => {
  const p = fixtures.tasks(2);
  for (const id of IDS) refine(p.project, id, OWNER, Object.fromEntries(ROLES.map((role) => [role, OLD])));
  task(p.project, ['role-default', `owner=${OWNER}`, `coordinator=${OLD}`, `po=${OLD}`, 'implementer=pool:agents'], { as: OWNER });
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', DEPUTY, '--channel', 'chat: deputy'], { as: OWNER });
  return p;
});
const keepQuotes = (p, value) => task(p.project, ['set', 'keepQuotes', String(value), '--channel', 'the project keeps its chats private'], { as: DEPUTY });
const quoteless = () => { const p = project(); keepQuotes(p, false); return p; };
const file = (form, more = {}) => writeJsonFile(tmp(), 'authorization.json', { owner: OWNER, delegate: NEW, roles: ROLES, tasks: ['*'], source: SOURCE, ...form, ...more });
const handoverArgs = (authorization, ids = ['*']) => ['handover', ...ids, '--authorization', authorization, '--json'];
const show = (p, id) => task(p.project, ['show', id, '--json']);
const message = (p) => git(p.remote, 'log', '-1', '--format=%B', REF);
const setting = (p) => JSON.parse(git(p.remote, 'show', `${REF}:hb.json`)).keepQuotes;
const handovers = (p) => git(p.remote, 'ls-tree', '-r', '--name-only', REF).split('\n').filter((f) => /^receipts\/.*-handover/.test(f))
  .map((f) => JSON.parse(git(p.remote, 'show', `${REF}:${f}`)));

function passed(p, args, as) {
  const res = run(p.project, args, { as });
  assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
  return res.stdout;
}
// Each refused command exits 1 and writes nothing.
function refused(p, args, as, ...patterns) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
  for (const pattern of patterns) assert.match(res.stderr, pattern, args.join(' '));
  assert.equal(ledgerTip(p.remote), tip, `${args.join(' ')} wrote nothing`);
}

test('takes over: with keepQuotes off, the appointed agent holds all four roles on every task from a summary', () => {
  const p = quoteless();
  const before = IDS.map((id) => task(p.project, ['status', id, '--json']));
  const authorization = file({ summary: SUMMARY });
  passed(p, handoverArgs(authorization), NEW);
  const receipts = handovers(p);
  assert.deepEqual(receipts.map((r) => [r.task, r.type, r.authorization.summary, 'words' in r.authorization]), IDS.map((id) => [id, 'handover-summary', SUMMARY, false]));
  const { tipModel } = readLedgerHistory(p.project);
  IDS.forEach((id, i) => {
    // The second read takes the receipts from the parsed store.
    for (const read of ['first', 'second']) assert.deepEqual(ROLES.map((role) => show(p, id).roles[role].holder), ROLES.map(() => NEW), `${id} ${read} read`);
    assert.deepEqual(effectiveRoles(tipModel, tipModel.tasks.get(id)), show(p, id).roles, `${id} in the replayed history`);
    const after = task(p.project, ['status', id, '--json']);
    assert.deepEqual([after.stage, after.version], [before[i].stage, before[i].version], `${id} stage and version`);
  });
  assert.deepEqual(task(p.project, ['verify', '--json'], { anyExit: true }).problems, []);

  // The same request again changes nothing, whatever the setting says by then.
  for (const value of [null, true]) {
    if (value !== null) keepQuotes(p, value);
    const tip = ledgerTip(p.remote);
    assert.equal(JSON.parse(passed(p, handoverArgs(authorization), NEW)).unchanged, true, `keepQuotes ${value}`);
    assert.equal(ledgerTip(p.remote), tip);
  }
  assert.equal(show(p, 'DH-1').roles.owner.holder, NEW);
});

test('default: a summary is refused while the project keeps quotations, and the refusal names keepQuotes', () => {
  const p = project();
  assert.equal(setting(p), undefined);
  refused(p, handoverArgs(file({ summary: SUMMARY })), NEW, /keepQuotes/, /a person/, /hb task set keepQuotes false --channel/);
  assert.equal(show(p, 'DH-1').roles.owner.holder, OLD);
  // The type is written by hb task handover alone: a valid record of it is refused for its type, not for what it holds.
  const authorization = { owner: OWNER, delegate: NEW, roles: ROLES, tasks: ['DH-1'], summary: SUMMARY, source: SOURCE };
  const receipt = { scope: 'DH-1', authorization, selection: { ledger: ledgerTip(p.remote), tasks: ['DH-1'], requested: ['DH-1'] }, request: handoverRequest(authorization, ['DH-1']) };
  refused(p, ['record', 'DH-1', 'handover-summary', '--file', writeJsonFile(tmp(), 'receipt.json', receipt)], NEW, /handover-summary has its own command/);
});

test('no quotes: with keepQuotes off, a handover file with the owner\'s words is refused', () => {
  const p = project();
  // A words handover recorded before the choice keeps counting, and may be requested again.
  const earlier = handoverArgs(file({ words: WORDS }, { tasks: ['DH-1'] }), ['DH-1']);
  passed(p, earlier, NEW);
  keepQuotes(p, false);
  refused(p, handoverArgs(file({ words: 'Appoint codex:new again.' })), NEW, /keepQuotes/, /summary/, /hb task set keepQuotes true --channel/);
  assert.equal(JSON.parse(passed(p, earlier, NEW)).unchanged, true);
  assert.deepEqual([show(p, 'DH-1').roles.owner.holder, show(p, 'DH-2').roles.owner.holder], [NEW, OLD]);
  // Both, neither and a blank one are refused under either choice.
  for (const value of [false, true]) {
    keepQuotes(p, value);
    for (const form of [{ words: WORDS, summary: SUMMARY }, {}, { summary: ' ' }, { words: '' }]) refused(p, handoverArgs(file(form)), NEW, /summary/, /words/);
  }
});

test('who may choose: a ledger-wide owner delegate with a reason sets keepQuotes, the coordinator default may not', () => {
  const p = project();
  refused(p, ['set', 'keepQuotes', 'false', '--channel', 'chat: private'], OLD, /claude:coord may not change keepQuotes/);
  refused(p, ['set', 'keepQuotes', 'false'], DEPUTY, /add --channel/);
  refused(p, ['set', 'keepQuotes', '"off"', '--channel', 'chat: private'], DEPUTY, /keepQuotes needs true or false/);
  keepQuotes(p, false);
  assert.equal(setting(p), false);
  assert.match(message(p), /Set keepQuotes to false \(by delegation .*; channel: the project keeps its chats private\)/);
  keepQuotes(p, true);
  assert.equal(setting(p), true);
});

test('history: a summary handover shows the owner, the summary marked as one, and its source', () => {
  const p = project();
  passed(p, handoverArgs(file({ words: WORDS }, { tasks: ['DH-2'] }), ['DH-2']), NEW);
  keepQuotes(p, false);
  passed(p, handoverArgs(file({ summary: SUMMARY }, { tasks: ['DH-1'] }), ['DH-1']), NEW);
  const line = passed(p, ['history', 'DH-1'], NEW).split('\n').find((l) => l.includes('handover'));
  assert.ok(line.includes(`${NEW} summary of ${OWNER}'s decision: ${JSON.stringify(SUMMARY)} (${SOURCE})`), line);
  assert.doesNotMatch(line, /\bsaid\b/);
  const row = (id) => task(p.project, ['history', id, '--json']).history.find((r) => r.type.startsWith('handover'));
  assert.equal(row('DH-1').type, 'handover-summary');
  assert.deepEqual(row('DH-1').summary, { owner: OWNER, text: SUMMARY, source: SOURCE });
  // A handover on the owner's words prints as before: its words appear nowhere here.
  assert.deepEqual([row('DH-2').type, 'summary' in row('DH-2')], ['handover', false]);
  assert.ok(!passed(p, ['history', 'DH-2'], NEW).includes(WORDS));

  const q = project();
  for (const [type, form] of [['handover-open', { words: WORDS }], ['handover-open-summary', { summary: SUMMARY }]]) {
    if (form.summary) keepQuotes(q, false);
    const args = ['handover', 'open', '--authorization', file(form, { tasks: ['open'] })];
    const before = ledgerTip(q.remote);
    const preview = passed(q, [...args, '--dry-run', '--json'], NEW);
    const text = passed(q, [...args, '--dry-run'], NEW);
    for (const raw of [preview, text]) assert.ok(!raw.includes(form.words ?? form.summary));
    assert.equal(ledgerTip(q.remote), before);
    passed(q, [...args, '--confirm', JSON.parse(preview).token], NEW);
    const proof = handovers(q).find((r) => r.type === type);
    assert.equal(proof.task, 'DH-1');
    if (form.summary) refused(q, ['record', proof.task, type, '--file', writeJsonFile(tmp(), 'open.json', proof)], NEW, /handover-open-summary has its own command/);
    const history = passed(q, ['history', 'DH-1', '--json'], NEW);
    const entry = JSON.parse(history).history.find((r) => r.type === type);
    const output = passed(q, ['history', '--task', 'DH-1'], NEW);
    for (const raw of [history, output]) assert.ok(!raw.includes(WORDS) && !raw.includes('undefined'));
    const line = output.split('\n').find((l) => l.includes(type));
    assert.ok(line, output);
    if (form.summary) {
      assert.deepEqual(entry.summary, { owner: OWNER, text: SUMMARY, source: SOURCE });
      assert.ok(line.includes(`summary of ${OWNER}'s decision: ${JSON.stringify(SUMMARY)} (${SOURCE})`), line);
    } else {
      assert.equal('summary' in entry, false);
      assert.ok(!line.includes('summary'));
    }
  }
});

test('new tasks: with keepQuotes off, role-default takes the owner\'s decision as a summary', () => {
  const p = quoteless();
  const move = (form, person = OWNER) => ['role-default', `owner=${NEW}`, '--person', person, ...form, '--source', SOURCE];
  const summary = ['--summary', SUMMARY], words = ['--words', WORDS];
  refused(p, move(words), OLD, /keepQuotes/, /--summary/);
  refused(p, move([...words, ...summary]), OLD, /--summary/);
  refused(p, move(summary), 'claude:other', /limit \(a\)/);
  refused(p, move(summary, 'human:bob'), OLD, /limit \(b\)/);
  passed(p, move(summary), OLD);
  const said = message(p);
  assert.ok(said.includes(`${OLD}'s summary of ${OWNER}'s decision: ${JSON.stringify(SUMMARY)} (${SOURCE})`), said);
  assert.doesNotMatch(said, /\bsaid\b/);
  const { id } = task(p.project, ['new', 'After the handover', '--json'], { as: NEW });
  assert.equal(show(p, id).roles.owner.holder, NEW);
  // With quotations kept, the summary form is refused and the words form is what it was.
  const kept = project();
  refused(kept, move(summary), OLD, /keepQuotes/, /--words/);
  passed(kept, move(words), OLD);
});

test('refusals: with keepQuotes off, each one about an owner asks for a summary, and the command it prints is accepted', () => {
  const p = quoteless();
  const refusal = (args, as) => {
    const tip = ledgerTip(p.remote), res = run(p.project, args, { as });
    assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}`);
    assert.equal(ledgerTip(p.remote), tip, `${args.join(' ')} wrote nothing`);
    assert.doesNotMatch(res.stderr, /words/, args.join(' '));
    assert.match(res.stderr, /summary/, args.join(' '));
    return res.stderr;
  };
  const command = (text) => text.match(/hb task (role-default owner=<agent> --person human:<name> --summary "[^"]+" --source "[^"]+") --as <the coordinator>/)?.[1] ?? assert.fail(`no summary form: ${text}`);
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, `owner: ${NEW}`));
  const forms = [
    refusal(['role-default', `owner=${NEW}`], OLD),
    refusal(['role-default', 'owner=human:bob', '--channel', 'chat: bob'], OLD),
    refusal(['new', 'Third', '--owner', NEW], OLD),
    refusal(['save', 'DH-1'], OLD),
  ].map(command);
  // The other refusals of role-default: a person with no --channel, a half-given decision, another role, a malformed call.
  refusal(['role-default', 'owner=human:bob'], OLD);
  refusal(['role-default', `owner=${NEW}`, '--person', OWNER], OLD);
  refusal(['role-default', `po=${NEW}`], 'claude:other');
  refusal(['role-default', 'owner='], OLD);

  const filled = forms[0].match(/"[^"]*"|\S+/g).map((arg) => arg.replace('<agent>', NEW).replace('human:<name>', OWNER).replace(/^"<your .*"$/, SUMMARY).replace(/^"<who .*"$/, SOURCE));
  passed(p, filled, OLD);
  assert.ok(message(p).startsWith(`Role default owner=${NEW} (${OLD}'s summary of ${OWNER}'s decision:`), message(p));

  // With no owner in force: the person who names one again, and the agent that may not become it.
  task(p.project, ['role-default', 'owner', '--clear'], { as: OWNER });
  forms.push(command(refusal(['role-default', 'owner=human:bob', '--channel', 'chat: bob'], OLD)), command(refusal(['new', 'Third', '--owner', NEW], OLD)));
  assert.deepEqual(new Set(forms).size, 1, 'one form everywhere');
});

test('the start screen: with keepQuotes off, one line before the first command asks everyone for a summary; the default has none', () => {
  const p = project();
  const notes = (as) => {
    const lines = task(p.project, ['start'], { as }).split('\n');
    return { found: lines.filter((l) => /keeps no quotations/.test(l)), at: lines.findIndex((l) => /keeps no quotations/.test(l)), command: lines.findIndex((l, i) => i > 0 && /\bhb (?:task|start|brief)\b/.test(l)) };
  };
  const actors = [OLD, 'codex:w1'];
  for (const as of actors) assert.deepEqual(notes(as).found, [], `${as} by default`);
  keepQuotes(p, false);
  for (const as of actors) {
    const { found, at, command } = notes(as);
    assert.equal(found.length, 1, as);
    assert.ok(command > at, `${as}: line ${at}, first command ${command}`);
    for (const word of [/summary in your own words/, /who decided/, /when/, /where/, /--channel/]) assert.match(found[0], word, as);
    assert.doesNotMatch(found[0], /pending/, as);
  }
});
