// DH-2985: where a project keeps no quotations (`hb task set keepQuotes false`), the remaining hints and refusals ask for a
// summary too, and an acceptance recorded before the project changed the setting is recognised when it is sent again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, fixtures, gate, git, ledgerTip, makeReady, refine, run, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases read the remote ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const CO = 'claude:coord', PAT = 'human:robert';
const TEXT = { words: 'Yes, take it.', summary: 'The owner accepted the result as it is.' };
const SOURCE = 'project chat of 2026-12-26';
const formOf = (keep) => (keep ? 'words' : 'summary');
const set = (p, keep) => task(p.project, ['set', 'keepQuotes', String(keep), '--channel', 'the project decides how it records'], { as: PAT });

// An agent coordinates and is product owner, nobody is owner, and DH-1 waits for its acceptance.
const ownerless = () => sharedSnapshot('quotes-hints ownerless', () => {
  const p = fixtures.tasks(0);
  task(p.project, ['role-default', `coordinator=${CO}`, `po=${CO}`, 'implementer=pool:agents'], { as: CO });
  task(p.project, ['new', 'Solo'], { as: CO });
  refine(p.project, 'DH-1', CO, { owner: '' });
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p.project, 'DH-1', 'ACCEPTANCE');
  return p;
});

// Runs a command that must exit 1 and leave the ledger where it was; returns what it says.
function refusal(p, args, as = CO) {
  const tip = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
  assert.equal(ledgerTip(p.remote), tip, `${args.join(' ')} wrote nothing`);
  return res.stderr;
}
// The text asks for what this setting records, and not for the other form.
function asks(text, keep, words) {
  assert.equal(text.includes(words), keep, text);
  assert.equal(text.includes('--channel "<a summary of the decision, never a quotation: who decided, when and where>"'), !keep, text);
}
const accept = (p) => {
  const { receipt } = task(p.project, ['history', 'DH-1', '--json']).history.find((r) => r.type === 'verify');
  return { task: 'DH-1', version: task(p.project, ['show', 'DH-1', '--json']).derived.version, verify: receipt, integrated: JSON.parse(git(p.remote, 'show', `refs/heads/hb/backlog:${receipt}`)).integrated };
};
const batch = (entry) => ['accept', '--batch', writeJsonFile(tmp(), 'accept.json', [entry])];

for (const keep of [false, true]) {
  test(`keepQuotes ${keep}: wherever hb says that the owner is missing, it asks for the form the project keeps`, () => {
    const p = ownerless();
    set(p, keep);
    const start = run(p.project, ['start', '--as', CO]).stdout.split('\n');
    const at = start.findIndex((l) => l.startsWith('the owner is still to be named'));
    assert.ok(at >= 0, start.join('\n'));
    asks(start.slice(at, at + 2).join('\n'), keep, '"<their words and where>"');
    assert.equal(/with their words/.test(start[at]), keep, start[at]);
    const brief = task(p.project, ['brief', '--json']);
    for (const [name, text] of Object.entries({
      reject: refusal(p, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x']),
      accept: refusal(p, ['accept', 'DH-1', '--channel', 'x']),
      gate: gate(p.project, 'DH-1', 'DONE').reasons.join('\n'),
      decision: brief.decisions.find((d) => d.kind === 'acceptance').text,
      next: brief.next.find((t) => t.id === 'DH-1').action,
    })) {
      assert.match(text, /no owner is named yet/, name);
      asks(text, keep, '"<their words and where>"');
    }
  });

  test(`keepQuotes ${keep}: hb task record names the command for a resume and a landing with the form the project keeps`, () => {
    const p = fixtures.tasks(1);
    set(p, keep);
    for (const [type, command] of [['resume', 'hb task resume DH-1 '], ['landing', 'hb task landed <id>']]) {
      const text = refusal(p, ['record', 'DH-1', type]);
      assert.ok(text.includes(`${type} has its own command: ${command}`), text);
      asks(text, keep, '"<your words>"');
    }
  });

  test(`keepQuotes ${keep}: an agent that may not move a default role is told what it gave, words or a decision`, () => {
    const p = fixtures.tasks(0), form = formOf(keep);
    set(p, keep);
    const text = refusal(p, ['role-default', 'po=codex:w1', '--person', PAT, `--${form}`, TEXT[form], '--source', SOURCE], 'codex:w1');
    assert.ok(text.includes(`limit (a): codex:w1 may not record ${PAT}'s ${keep ? 'words' : 'decision'} for a role default`), text);
  });

  test(`keepQuotes ${keep}: a batch entry in the wrong form is told the key of the file, a single command its option`, () => {
    const p = fixtures.at('ACCEPTANCE'), form = formOf(keep), other = formOf(!keep);
    set(p, keep);
    const text = refusal(p, batch({ ...accept(p), person: PAT, [other]: TEXT[other], source: SOURCE }));
    assert.match(text, new RegExp(`DH-1: .*keepQuotes is ${keep}.*give ${form}\\b.* in place of ${other}\\b`));
    assert.doesNotMatch(text, /--(words|summary)/);
    assert.match(refusal(p, ['accept', 'DH-1', '--person', PAT, `--${other}`, TEXT[other], '--source', SOURCE]), new RegExp(`give --${form}\\b.* in place of --${other}\\b`));
  });

  test(`keepQuotes ${keep}, then ${!keep}: a recorded acceptance sent again is recorded already, another text is refused`, () => {
    const p = fixtures.at('ACCEPTANCE'), form = formOf(keep);
    set(p, keep);
    const entry = { ...accept(p), person: PAT, [form]: TEXT[form], source: SOURCE };
    const plain = (text) => ['accept', 'DH-1', '--person', PAT, `--${form}`, text, '--source', SOURCE];
    const single = (text) => [...plain(text), '--expect-version', entry.version, '--expect-verify', entry.verify, '--expect-integrated', entry.integrated];
    task(p.project, batch(entry), { as: CO });
    set(p, !keep);
    const tip = ledgerTip(p.remote);
    for (const args of [batch(entry), single(TEXT[form])]) {
      const res = run(p.project, args, { as: CO });
      assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
      assert.match(res.stdout, args.includes('--batch') ? /DH-1 DONE \(recorded already\)/ : /DONE/);
      assert.equal(ledgerTip(p.remote), tip);
    }
    // Another text and an acceptance without the expected values are new decisions; who records is still checked.
    for (const args of [batch({ ...entry, [form]: 'Another text.' }), single('Another text.'), plain(TEXT[form])]) assert.match(refusal(p, args), /keepQuotes/);
    for (const args of [batch(entry), single(TEXT[form])]) assert.match(refusal(p, args, 'codex:other'), /limit \(a\)/);
  });
}
