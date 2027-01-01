// DH-2979: where a project keeps no quotations (`hb task set keepQuotes false`), a person's decision given in the chat is
// recorded as the recorder's own summary, counts like one in the person's words, and is never shown as their words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { rankMoves } from '../src/brief-moves.mjs';
import { pileUp } from '../src/flow-pace.mjs';
import { recordNames } from '../src/ui-fun-watch.mjs';
import { historyCard, settledLine } from '../src/ui-history.mjs';
import { fixtures, git, ledgerTip, refine, run, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const CO = 'claude:coord', PAT = 'human:robert', AGENT = 'codex:deputy';
const REF = 'refs/heads/hb/backlog';
const PACK = path.resolve(import.meta.dirname, '../components/workflows/.shared/context-pack.mjs');
const TEXT = { words: 'Yes, go on with it.', summary: 'The owner agreed and wants no new setting.' };
const SOURCE = 'project chat of 2026-12-25, about codex:deputy';
const QUESTIONS = '\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] Which port?\n<!-- SECTION:HB_QUESTIONS:END -->\n';

// DH-1 waits for its acceptance, DH-2 for its approval, DH-3 is paused and DH-4 has an open question.
const waiting = () => sharedSnapshot('decision-summary waiting', () => {
  const p = fixtures.at('ACCEPTANCE');
  for (const id of ['DH-2', 'DH-3', 'DH-4']) {
    task(p.project, ['new', `Task ${id}`], { as: CO });
    refine(p.project, id, CO);
  }
  task(p.project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(p.project, ['pause', 'DH-3', '--reason', 'owner hold'], { as: CO });
  fs.appendFileSync(taskPath(p.project, 'DH-4'), QUESTIONS);
  task(p.project, ['save', 'DH-4'], { as: CO });
  return p;
});
// The same ledger under one choice of keepQuotes; undefined leaves the setting absent.
const under = (keep) => sharedSnapshot(`decision-summary keepQuotes ${keep}`, () => {
  const p = waiting();
  if (keep !== undefined) task(p.project, ['set', 'keepQuotes', String(keep), '--channel', 'the project decides how it records'], { as: PAT });
  return p;
});
const formOf = (keep) => (keep === false ? 'summary' : 'words');
const said = (form, more = {}) => Object.entries({ person: PAT, [form]: TEXT[form], source: SOURCE, ...more }).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v]));
const history = (p, id) => task(p.project, ['history', id, '--json']).history;
const stage = (p, id) => task(p.project, ['status', id, '--json']).stage;

function passed(p, args, as = CO) {
  const res = run(p.project, args, { as });
  assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
  return res.stdout;
}
// Each refused command exits 1 and writes nothing.
function refused(p, args, ...patterns) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, args, { as: CO });
  assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
  for (const pattern of patterns) assert.match(res.stderr, pattern, args.join(' '));
  assert.equal(ledgerTip(p.remote), tip, `${args.join(' ')} wrote nothing`);
}
const batchFile = (p, more) => {
  const v = history(p, 'DH-1').find((r) => r.type === 'verify');
  const { integrated } = JSON.parse(git(p.remote, 'show', `${REF}:${v.receipt}`));
  return writeJsonFile(tmp(), 'accept.json', [{ task: 'DH-1', version: task(p.project, ['show', 'DH-1', '--json']).derived.version, verify: v.receipt, integrated, ...more }]);
};

// The six commands. `type` is the history row the decision leaves; answer writes into the card and leaves none.
const COMMANDS = [
  { name: 'resume', id: 'DH-3', args: ['resume', 'DH-3'], type: 'resume' },
  { name: 'ready --decline', id: 'DH-2', args: ['ready', 'DH-2', '--decline'], type: 'po-decision' },
  { name: 'ready', id: 'DH-2', args: ['ready', 'DH-2'], type: 'po-decision' },
  { name: 'answer', id: 'DH-4', args: ['answer', 'DH-4', '--question', '1', '--decision', '8080'] },
  { name: 'delegate', id: 'DH-2', args: ['delegate', 'DH-2', '--role', 'po', '--delegate', AGENT], type: 'delegation' },
  { name: 'delegate *', id: '*', args: ['delegate', '*', '--role', 'owner', '--delegate', AGENT], type: 'delegation' },
  { name: 'accept', id: 'DH-1', args: ['accept', 'DH-1'], type: 'owner-decision', own: true },
  { name: 'reject', id: 'DH-1', args: ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'the export times out'], type: 'owner-decision', own: true },
];

for (const keep of [false, true, undefined]) {
  test(`keepQuotes ${keep ?? 'absent'}: each command records a person's decision in the project's form and refuses the other`, () => {
    const form = formOf(keep), other = form === 'summary' ? 'words' : 'summary';
    const shared = under(keep);
    for (const { name, id, args, type, own } of COMMANDS) {
      const p = own ? under(keep) : shared;
      refused(p, [...args, ...said(other)], /keepQuotes/, new RegExp(`--${form}`));
      refused(p, [...args, ...said(form), `--${other}`, TEXT[other]], /never both/);
      refused(p, [...args, ...said(form, { source: undefined })], /together, none blank/);
      refused(p, [...args, ...said(form, { [form]: ' ' })], /together, none blank/);
      passed(p, [...args, ...said(form)]);
      if (!type) continue;
      const row = history(p, id).at(-1);
      const held = { person: PAT, ...(form === 'words' ? { words: TEXT.words } : { text: TEXT.summary }), source: SOURCE };
      assert.deepEqual([row.type, row.said, row.summary], [type, ...(form === 'words' ? [held, undefined] : [undefined, held])], name);
    }
    assert.equal(stage(shared, 'DH-2'), 'READY');
    assert.notEqual(task(shared.project, ['status', 'DH-3', '--json']).condition, 'PAUSED');
    // A ledger-wide delegation names its delegate in the decision or its source.
    refused(shared, ['delegate', '*', '--role', 'owner', '--delegate', 'codex:other', ...said(form)], /codex:other is not named/);
    passed(shared, ['delegate', '*', '--role', 'owner', '--delegate', 'codex:other', ...said(form, { [form]: 'codex:other accepts from now on.', source: 'chat' })]);
    const line = task(shared.project, ['show', 'DH-4', '--json']).sections.questions;
    assert.ok(line.includes(TEXT[form]) && line.includes(SOURCE), line);
    assert.equal(/\bsaid\b/.test(line), form === 'words', line);

    const p = under(keep);
    const entry = (more) => ({ person: PAT, source: SOURCE, ...more });
    refused(p, ['accept', '--batch', batchFile(p, entry({ [other]: TEXT[other] }))], /DH-1/, /keepQuotes/);
    refused(p, ['accept', '--batch', batchFile(p, entry(TEXT))], /never both/);
    refused(p, ['accept', '--batch', batchFile(p, entry({}))], /DH-1/, /together/);
    passed(p, ['accept', '--batch', batchFile(p, entry({ [form]: TEXT[form] }))]);
    assert.equal(stage(p, 'DH-1'), 'DONE');
  });
}

// Splits a printed command, with every "<...>" to fill in replaced by a text that fits it.
const filled = (line) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => (quoted === undefined ? bare : `filled in: ${quoted.replace(/[<>]/g, '')}`)).slice(2);
const printed = (text, name) => {
  const found = text.match(new RegExp(`hb task ${name} [^\`\\n;]*--as [a-z]+:[\\w-]+`))?.[0];
  assert.ok(found, `${name} in ${text}`);
  return found;
};

for (const keep of [false, true]) {
  test(`printed commands, keepQuotes ${keep}: the one hb prints for a resume, an approval and an acceptance is accepted as printed`, () => {
    const form = formOf(keep), p = under(keep);
    const steps = (id, as) => task(p.project, ['next-step', id, '--json'], { as }).steps[0].lines.join('\n');
    const hint = task(p.project, ['status', 'DH-3', '--json']).actionable.next_action;
    // The person's own command holds a text too, and asks for a quotation only where the project keeps them.
    for (const [id, name] of [['DH-3', 'resume'], ['DH-2', 'ready'], ['DH-1', 'reject']]) {
      const own = printed(steps(id, PAT), name);
      assert.equal(/words/.test(own), keep, own);
      assert.equal(/never a quotation/.test(own), !keep, own);
    }
    const [move] = rankMoves({ backlog: task(p.project, ['brief', '--json']) }).filter((m) => /hb task ready DH-2/.test(m.command));
    assert.equal(/words/.test(move.command), keep, move.command);
    assert.match(printed(hint, 'resume'), new RegExp(`--${form} `));
    for (const [id, name] of [['DH-3', 'resume'], ['DH-2', 'ready'], ['DH-1', 'accept']]) {
      const command = printed(steps(id, CO), name);
      assert.match(command, new RegExp(`--person ${PAT} --${form} "`));
      passed(p, filled(command).slice(0, -2));
    }
    assert.deepEqual([stage(p, 'DH-2'), stage(p, 'DH-1')], ['READY', 'DONE']);
    assert.notEqual(task(p.project, ['status', 'DH-3', '--json']).condition, 'PAUSED');
  });
}

test('reading: a summary reaches the next groom, the Final Summary and the history as a summary, never as the person\'s words', () => {
  const p = under(false);
  passed(p, ['ready', 'DH-2', '--decline', ...said('summary')]);
  const shown = task(p.project, ['show', 'DH-2', '--json', '--related']);
  const [decline] = shown.declines;
  assert.deepEqual([decline.summary, decline.person, decline.source, 'words' in decline], [TEXT.summary, PAT, SOURCE, false]);
  const art = tmp();
  fs.writeFileSync(path.join(art, 'task.json'), JSON.stringify(shown));
  const res = spawnSync(process.execPath, [PACK, art], { cwd: p.project, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
  const section = pack.slice(pack.indexOf('## Product owner declines')).split('\n## ')[0];
  assert.ok(section.includes(`> ${TEXT.summary}`), section);
  assert.match(section, /must follow/);
  assert.match(section, /summary/);
  assert.doesNotMatch(section, /words|undefined/);

  passed(p, ['accept', 'DH-1', ...said('summary')]);
  const card = task(p.project, ['show', 'DH-1', '--json']).sections.summary;
  assert.ok(card.includes(TEXT.summary) && card.includes(SOURCE) && card.includes(`accepted by: ${PAT}`), card);
  assert.doesNotMatch(card, /words/);
  for (const id of ['DH-1', 'DH-2']) {
    const line = passed(p, ['history', id]).split('\n').find((l) => l.includes(TEXT.summary));
    assert.ok(line?.includes(`${CO} summary of ${PAT}'s decision: ${JSON.stringify(TEXT.summary)} (${SOURCE})`), line);
    assert.doesNotMatch(line, /\bsaid\b|words/);
  }
});

test('counting: an approval, a rejection and an acceptance on a summary count in the panel, the flow figures and the file names it reads', () => {
  const p = under(false);
  passed(p, ['ready', 'DH-2', ...said('summary')]);
  const { receipt } = history(p, 'DH-1').find((r) => r.type === 'verify');
  passed(p, ['reject', 'DH-1', '--to', 'VERIFY', '--reason', 'the export times out', ...said('summary')]);
  assert.equal(stage(p, 'DH-1'), 'VERIFY');
  const { integrated, integration, range, reviewedHead, checks } = JSON.parse(git(p.remote, 'show', `${REF}:${receipt}`));
  passed(p, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated, integration, range, reviewedHead, checks })]);
  passed(p, ['accept', 'DH-1', ...said('summary')]);
  assert.deepEqual([stage(p, 'DH-1'), stage(p, 'DH-2')], ['DONE', 'READY']);

  const now = new Date().toISOString();
  const rows = history(p, 'DH-1');
  assert.match(settledLine(rows, now), /accepted/i);
  assert.match(historyCard(rows, now), /Owner decision: reject, back to Waiting to land/);
  assert.match(historyCard(rows, now), /Owner decision: accept/);
  assert.match(historyCard(history(p, 'DH-2'), now), /PO decision: approve/);

  assert.deepEqual(readLedgerHistory(p.project).completions.map((c) => c.id ?? c.task), ['DH-1']);
  const all = task(p.project, ['history', '--json']).history;
  for (const [at, left] of [['ACCEPTANCE', 1], ['REFINING', 2]]) {
    const three = ['DH-7', 'DH-8', 'DH-9'].map((id) => ({ id, stage: at }));
    assert.match(pileUp(all, three, now)?.note ?? '', new RegExp(`about ${Math.ceil(9 / left)} days`), at);
  }

  const names = recordNames(p.project, null, git(p.remote, 'rev-parse', REF)).filter((r) => /decision/.test(r.step));
  assert.deepEqual(names.map((r) => [r.task, r.step]).sort(), [['DH-1', 'owner-decision'], ['DH-1', 'owner-decision'], ['DH-1', 'po-decision'], ['DH-2', 'po-decision']]);
});

test('an hb without these records leaves them out with a warning, and they are written only by their own commands', () => {
  const p = under(false);
  for (const [type, own] of [['resume', 'DH-3'], ['po-decision', 'DH-2'], ['owner-decision', 'DH-1'], ['delegation', 'DH-2']]) {
    refused(p, ['record', own, `${type}-summary`, '--file', writeJsonFile(tmp(), 'r.json', {})], new RegExp(`${type}-summary has its own command`));
  }
  passed(p, ['ready', 'DH-2', ...said('summary')]);
  passed(p, ['resume', 'DH-3', ...said('summary')]);
  passed(p, ['delegate', 'DH-2', '--role', 'po', '--delegate', AGENT, ...said('summary')]);
  passed(p, ['accept', 'DH-1', ...said('summary')]);
  assert.deepEqual(task(p.project, ['verify', '--json'], { anyExit: true }).problems, []);
  // The types an older hb knows, taken from its list: the installed script loses the new ones.
  const state = path.join(p.project, '.harness/bin/lib/state.mjs');
  const text = fs.readFileSync(state, 'utf8');
  const older = text.replace('...CONTROL, ...SUMMARY_TYPES.keys()]', '...CONTROL]');
  assert.notEqual(older, text, 'the installed script no longer knows the new types');
  fs.writeFileSync(state, older);
  const verify = run(p.project, ['verify'], { cli: true }), status = run(p.project, ['status', 'DH-2'], { cli: true });
  assert.deepEqual([verify.status, status.status], [0, 0], `${verify.stderr}${status.stderr}`);
  const said4 = `${verify.stdout}${verify.stderr}`;
  for (const type of ['resume', 'po-decision', 'owner-decision', 'delegation']) assert.match(said4, new RegExp(`receipt type ${type}-summary is not known to this hb \\(written by a newer hb\\); it is not counted`));
});
