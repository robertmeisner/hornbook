// DH-1460: hb retro lists a passed hornbook-retro run's proposals and files one as an idea task through the task
// script; it refuses optimisation proposals, a proposal filed before and any filing inside a workflow run, and it never
// calls gh or anything else that publishes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ledgerTip, makeProject, snapshot, task, tmp } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';
import { fixtureEnv } from './fixture-program.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const AS = 'claude:coord';
const PO = 'human:robert';
const RUN = 'retro-run-1';
const PROPOSALS = [
  { kind: 'optimisation', option: 'Lower the review effort to medium; it should cut review cost', evidence: ['runs.report: review 40% of cost'] },
  { kind: 'task', title: 'Shorten the groom prompt', description: 'The groom prompt repeats the policy.\nDone: it names the policy once.' },
  { kind: 'bug', title: 'hb watch misses a paused run', rootCause: 'src/watch.mjs:120 reads only running runs', reproduction: '1. Pause a run.\n2. Run hb watch.', evidence: ['run abc: paused, no NEEDS COORDINATOR line', 'src/watch.mjs:120'], release: 'hornbook-0.12.344' },
];
// The module is loaded when a case runs, so the red commit fails on its assertions, not on a missing import.
const retro = () => import('../src/retro-file.mjs');
const runner = (project, args) => task(project, args);

// An empty ledger with role defaults, and a passed hornbook-retro run in the project's journal with its proposals.
const base = () => {
  const p = snapshot('retro-file ledger', () => {
    const made = makeProject();
    task(made.project, ['init', '--prefix', 'DH'], { as: AS });
    task(made.project, ['role-default', `po=${PO}`, `owner=${PO}`, `coordinator=${AS}`, 'implementer=pool:agents'], { as: PO });
    return made;
  });
  const artifacts = path.join(p.root, 'artifacts', 'runs', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'proposals.json'), JSON.stringify(PROPOSALS));
  const rows = [{ run: RUN, workflow: 'hornbook-retro', at: '2026-12-01T00:00:00.000Z' }, { run: RUN, workflow: 'hornbook-retro', verdict: 'passed', artifacts }];
  fs.writeFileSync(statePath(p.project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return p;
};
const ids = (project) => task(project, ['list', '--all', '--no-fetch', '--json']).tasks.map((t) => t.id);
const decisions = (project) => path.join(project, '..', 'artifacts', 'runs', RUN, 'proposal-decisions.json');
// The end of each proposal's line in the list: whether it waits, or how it was decided.
const states = async (project) => {
  const { retroList, retroText } = await retro();
  return retroText(retroList(project, RUN)).split('\n').filter((l) => /^ {2}\d/.test(l)).map((l) => l.match(/ \[(.*)\]$/)?.[1]);
};
const show = (project, id) => task(project, ['show', id, '--no-fetch', '--json']);

test('list: hb retro is a command, and it prints the numbered proposals without writing', async () => {
  const help = spawnSync(process.execPath, [HB, 'retro', '--help'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^usage: hb retro <run-id> \[--file <n> --as host:name \| --decide <n> --covered-by <id>\|--not-wanted --reason <text> --as host:name\]/);
  const { project, remote } = base();
  const before = ledgerTip(remote);
  const { retroList, retroText } = await retro();
  const list = retroList(project, RUN);
  assert.deepEqual(list.proposals.map((p) => [p.n, p.kind]), [[1, 'optimisation'], [2, 'task'], [3, 'bug']]);
  assert.equal(retroText(list), [
    `run ${RUN}: 3 proposals, 3 wait for a decision`,
    `  1. optimisation: ${PROPOSALS[0].option} [waits for a decision]`,
    `  2. task: ${PROPOSALS[1].title} [waits for a decision]`,
    `  3. bug: ${PROPOSALS[2].title} [waits for a decision]`,
    `decide each with hb retro ${RUN} --file <n>, or --decide <n> with --covered-by <id> or --not-wanted and --reason <text>`,
  ].join('\n'));
  assert.equal(fs.existsSync(decisions(project)), false, 'listing wrote the decisions file');
  assert.equal(ledgerTip(remote), before);
  assert.throws(() => retroList(project, 'other-run'), /run other-run is not in this project's run journal/);
});

test('task: --file files one idea task, and a second --file names it', async () => {
  const { project, remote } = base();
  const { retroFile } = await retro();
  const before = ids(project);
  const r = retroFile(project, RUN, '2', { actor: AS, task: runner, env: {} });
  const added = ids(project).filter((id) => !before.includes(id));
  assert.deepEqual(added, [r.task]);
  const t = show(project, r.task);
  assert.equal(t.meta.status, 'IDEA');
  assert.equal(t.meta.title, PROPOSALS[1].title);
  assert.deepEqual(t.meta.labels, []);
  assert.equal(t.sections.description, PROPOSALS[1].description);
  assert.match(t.sections.notes, new RegExp(`Filed by hb retro from run ${RUN}, proposal 2\\.`));
  const tip = ledgerTip(remote);
  assert.throws(() => retroFile(project, RUN, '2', { actor: AS, task: runner, env: {} }), new RegExp(`proposal 2 of run ${RUN} is already filed as ${r.task}`));
  assert.equal(ledgerTip(remote), tip);
  assert.deepEqual(ids(project), [...before, r.task]);
  assert.equal((await states(project))[1], `filed as ${r.task}`);
  // A proposal filed by an hb that kept no decisions is recorded when a second --file finds its task.
  fs.rmSync(decisions(project));
  assert.throws(() => retroFile(project, RUN, '2', { actor: AS, task: runner, env: {} }), /already filed as/);
  assert.deepEqual(await states(project), ['waits for a decision', `filed as ${r.task}`, 'waits for a decision']);
});

test('decide: a proposal is covered by a task or an optimisation entry, or not wanted, and a later decision replaces it', async () => {
  const { project, remote } = base();
  const { retroDecide } = await retro();
  const { id } = task(project, ['new', 'Shorten every prompt', '--json'], { as: AS });
  task(project, ['optimise', 'add', '--option', 'Medium review effort', '--effect', 'cheaper', '--evidence', 'r1', '--status', 'unclear'], { as: AS });
  const tip = ledgerTip(remote), journal = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8');
  const decide = (n, over) => retroDecide(project, RUN, n, { reason: 'same change', actor: AS, task: runner, env: {}, ...over });
  assert.equal(decide('1', { coveredBy: 'O1' }).by, 'O1');
  decide('2', { coveredBy: id });
  decide('3', { notWanted: true, reason: 'too\nrare' });
  assert.deepEqual(await states(project), ['covered by O1: same change', `covered by ${id}: same change`, 'not wanted: too rare']);
  decide('3', { coveredBy: id });
  assert.equal((await states(project))[2], `covered by ${id}: same change`);
  // An optimisation can be covered by a task as well.
  decide('1', { coveredBy: id });
  assert.equal((await states(project))[0], `covered by ${id}: same change`);
  assert.equal(ledgerTip(remote), tip, 'a decision wrote the ledger');
  assert.equal(fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'), journal, 'a decision wrote the run journal');
});

test('decide on the command line: the options reach the decision, and other commands refuse them', async () => {
  const { project } = base();
  const { direct } = await import('./coordinator-note-helpers.mjs');
  const said = await direct(project, 'retro', [RUN], { decide: '2', 'not-wanted': true, reason: 'too small', as: AS });
  assert.match(said.stdout, /^decided proposal 2 \(task\): not wanted: too small$/);
  assert.equal((await states(project))[1], 'not wanted: too small');
  for (const [opts, reason] of [[{ file: '2', decide: '2' }, /--file or --decide, not both/], [{ reason: 'too small' }, /--reason.*--decide/]]) {
    const r = await direct(project, 'retro', [RUN], { ...opts, as: AS });
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
  }
  for (const option of [['--decide', '1'], ['--not-wanted'], ['--covered-by', 'DH-1']]) {
    const r = spawnSync(process.execPath, [HB, 'watch', ...option], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
    assert.match(r.stderr, new RegExp(`unknown option '${option[0]}'`));
  }
});

test('a decision counts as a write, and listing as a read', async () => {
  const { readsOnly } = await import('../src/session.mjs');
  assert.equal(readsOnly('retro', [RUN], { decide: '1' }), false);
  assert.equal(readsOnly('retro', [RUN], { file: '1' }), false);
  assert.equal(readsOnly('retro', [RUN]), true);
});

test('bug: --file files one idea task labelled hb-bug with the whole draft, and gh never runs', async () => {
  const { project } = base();
  const { retroFile } = await retro();
  // Keep the Unix PATH trap for shell calls too. Windows needs a launcher for shell-free spawnSync.
  const bin = tmp(), log = path.join(bin, 'gh.log');
  const before = ids(project);
  let env;
  if (process.platform === 'win32') {
    const script = path.join(bin, 'gh.cjs');
    fs.writeFileSync(script, `
      require('node:fs').appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join('\\0') + '\\n');
      process.exit(1);
    `);
    env = fixtureEnv(bin, { gh: script }, {});
  } else {
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
printf '%s\\n' "$@" >> "\${0%/*}/gh.log"
exit 1
`, { mode: 0o755 });
    env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  }
  const probe = { ...env, PATH: bin };
  assert.ok(probe.PATH === bin, 'the gh probe must search only the fixture directory');
  assert.equal(spawnSync('gh', ['probe'], { env: probe, cwd: bin, windowsHide: true }).status, 1);
  assert.equal(fs.readFileSync(log, 'utf8'), 'probe\n');
  fs.rmSync(log);
  const keys = Object.keys(env);
  const saved = keys.map(key => [key, process.env[key]]);
  let r;
  try {
    for (const key of keys) process.env[key] = env[key];
    r = retroFile(project, RUN, '3', { actor: AS, task: runner, env });
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.deepEqual(ids(project), [...before, r.task]);
  assert.equal(fs.existsSync(log), false, 'gh ran');
  const t = show(project, r.task);
  const bug = PROPOSALS[2];
  assert.equal(t.meta.status, 'IDEA');
  assert.equal(t.meta.title, bug.title);
  assert.deepEqual(t.meta.labels, ['hb-bug']);
  for (const part of [bug.title, bug.rootCause, bug.reproduction, ...bug.evidence, bug.release]) assert.ok(t.sections.description.includes(part), part);
  assert.match(t.sections.notes, new RegExp(`Filed by hb retro from run ${RUN}, proposal 3\\.`));
});

test('refusals: an optimisation proposal names hb task optimise, and HB_READONLY refuses every --file', async () => {
  const { project, remote } = base();
  const { retroFile, retroDecide } = await retro();
  const before = ledgerTip(remote);
  const tasks = ids(project);
  assert.throws(() => retroFile(project, RUN, '1', { actor: AS, task: runner, env: {} }), /optimisation.*hb task optimise/);
  for (const n of ['1', '2', '3']) {
    assert.throws(() => retroFile(project, RUN, n, { actor: AS, task: runner, env: { HB_READONLY: '1' } }), /HB_READONLY/);
  }
  // DH-3017: each refused decision names its reason, and neither the ledger nor the decisions file is written.
  const refused = (n, over, reason) => assert.throws(() => retroDecide(project, RUN, n, { reason: 'why', actor: AS, task: runner, env: {}, ...over }), (e) => {
    assert.match(e.message, reason);
    assert.match(e.message, /nothing was written$/);
    return true;
  });
  refused('4', { notWanted: true }, /a proposal number from 1 to 3, not "4"/);
  refused('0', { notWanted: true }, /a proposal number from 1 to 3/);
  refused('2', { coveredBy: 'DH-99' }, /DH-99/);
  refused('1', { coveredBy: 'O7' }, /no active optimisation entry O7/);
  refused('2', { coveredBy: 'O7' }, /O7.*only an optimisation proposal/);
  refused('2', { coveredBy: '--all' }, /--covered-by/);
  refused('2', { notWanted: true, reason: ' ' }, /--reason/);
  refused('2', { notWanted: true, reason: undefined }, /--reason/);
  refused('2', { notWanted: true, actor: undefined }, /--as/);
  refused('2', { notWanted: true, actor: 'coord' }, /--as/);
  refused('2', {}, /--covered-by.*--not-wanted/);
  refused('2', { coveredBy: 'DH-1', notWanted: true }, /--covered-by.*--not-wanted/);
  refused('2', { notWanted: true, env: { HB_READONLY: '1' } }, /HB_READONLY/);
  assert.equal(fs.existsSync(decisions(project)), false);
  // A decisions file that cannot be read is neither replaced nor read as nothing decided.
  fs.writeFileSync(decisions(project), '{"1":');
  refused('2', { notWanted: true }, /proposal-decisions\.json/);
  assert.throws(() => retroFile(project, RUN, '2', { actor: AS, task: runner, env: {} }), /proposal-decisions\.json/);
  assert.equal(fs.readFileSync(decisions(project), 'utf8'), '{"1":');
  assert.equal(ledgerTip(remote), before);
  assert.deepEqual(ids(project), tasks);
});

test('fields: the fields filing needs are the ones the hornbook-retro evidence check requires', async () => {
  const { FIELDS } = await retro();
  const { KINDS } = await import('../components/workflows/.shared/retro-evidence.mjs');
  assert.deepEqual(FIELDS, { task: KINDS.task, bug: KINDS.bug });
});
