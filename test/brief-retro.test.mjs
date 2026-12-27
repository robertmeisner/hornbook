// DH-2941: hb brief says in one line that the delivery report is overdue, once twice the project's own pace has passed.
// DH-3017: hb brief and hb start name each report of the last seven days whose proposals still wait for a decision.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { advance, makeReady, setup, snapshot, task } from './backlog-helpers.mjs';
import { chatEnv, ok, releasedProject } from './coordinator-note-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';
const NOW = '2026-12-25T12:00:00.000Z';
const ago = (hours, now = NOW) => new Date(Date.parse(now) - hours * 3600000).toISOString();
const DAILY = { everyHours: 24, everyAccepted: null, everyLanded: null };
// A passed report and its proposals.json: nothing waits in it unless given, and null leaves the file out.
const passed = (at, proposals = [], run = 'retro-1') => ({ run, workflow: 'hornbook-retro', verdict: 'passed', at, proposals });
const PROPOSALS = [{ kind: 'optimisation', option: 'Lower the review effort' }, { kind: 'task', title: 'Shorten the prompt', description: 'It repeats.' }];
const FIRST = { run: 'task-1', workflow: 'hornbook-task', verdict: 'passed', at: ago(500) };

const { project } = setup(0);
const journal = (dir, rows) => fs.writeFileSync(statePath(dir, 'runs.jsonl'), rows.map(({ proposals, ...row }) => {
  if (proposals === undefined) return row;
  const artifacts = path.join(path.dirname(dir), 'artifacts', 'runs', row.run);
  fs.rmSync(artifacts, { recursive: true, force: true });
  fs.mkdirSync(artifacts, { recursive: true });
  if (proposals) fs.writeFileSync(path.join(artifacts, 'proposals.json'), JSON.stringify(proposals));
  return { ...row, artifacts };
}).map((r) => `${JSON.stringify(r)}\n`).join(''));
const write = (dir, deliveryRetro, rows) => {
  fs.writeFileSync(manifestPath(dir), JSON.stringify({ name: 'p', version: '1.0.0', deliveryRetro }));
  journal(dir, rows);
};
// The report's lines in the brief of a project with this pace, run journal and Archon run list.
const read = (runs = []) => {
  const archon = { runs: () => ({ runs }), get: () => ({}) };
  return briefText(brief(project, { fetch: false, now: NOW, archon }), NOW).split('\n').filter((l) => /delivery report|hornbook-retro/.test(l));
};
const lines = (deliveryRetro, rows, runs) => { write(project, deliveryRetro, rows); return read(runs); };
const overdue = (date) => [`delivery report: overdue, the last one is from ${date}; write it with hb run hornbook-retro --as <coordinator>`];

test('a report five days old is overdue: one line with its date and the command', () => {
  assert.deepEqual(lines(DAILY, [FIRST, passed(ago(120))]), overdue('2026-12-20'));
});

test('the line waits until twice the pace has passed', () => {
  assert.deepEqual(lines(DAILY, [FIRST, passed(ago(47))]), []);
  assert.deepEqual(lines(DAILY, [FIRST, passed(ago(48))]), overdue('2026-12-23'));
});

test('a project that ran tasks but never a report reads since when', () => {
  assert.deepEqual(lines(DAILY, [FIRST]), ['delivery report: overdue, none since the first run on 2026-12-04; write it with hb run hornbook-retro --as <coordinator>']);
});

test('no line with a report from today, with the report turned off and in a project without runs', () => {
  assert.deepEqual(lines(DAILY, [FIRST, passed(ago(3))]), []);
  assert.deepEqual(lines({ ...DAILY, off: true }, [FIRST, passed(ago(120))]), []);
  assert.deepEqual(lines(DAILY, []), []);
});

test('no overdue line while a report is being written', () => {
  const run = { id: 'retro-2', workflow_name: 'hornbook-retro', user_message: '', status: 'running', started_at: ago(0.1) };
  assert.deepEqual(lines(DAILY, [FIRST, passed(ago(120))], [run]).filter((l) => l.startsWith('delivery report')), []);
});

test('a bad pace is named, not read as nothing due', () => {
  assert.match(lines({ everyHours: 0 }, [FIRST]).join('\n'), /^delivery report: unavailable: .*deliveryRetro\.everyHours/);
});

test('accepted tasks count, from the one ledger read the brief makes anyway', () => {
  const p = snapshot('brief retro two accepted', () => {
    const made = setup(2);
    for (const id of ['DH-1', 'DH-2']) {
      makeReady(made.project, id);
      task(made.project, ['claim', id], { as: 'codex:w1' });
      for (const stage of ['REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE']) advance(made.project, id, stage);
    }
    return made;
  });
  const done = task(p.project, ['list', '--json', '--no-fetch']).tasks.map((t) => t.stageSince);
  const now = new Date(Math.max(...done.map(Date.parse)) + 60000).toISOString();
  // Each start of the task script is logged; the real one runs from a copy, since its command modules import their neighbour.
  const bin = statePath(p.project, 'bin'), real = statePath(p.project, 'bin-real'), log = path.join(p.root, 'starts.log');
  fs.cpSync(bin, real, { recursive: true });
  fs.writeFileSync(path.join(bin, 'task.mjs'), `import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
fs.appendFileSync(${JSON.stringify(log)}, process.argv[2] + '\\n');
process.argv[1] = fileURLToPath(new URL('../bin-real/task.mjs', import.meta.url));
await import('../bin-real/task.mjs');
`);
  const since = ago(5, now);
  const read = (everyAccepted) => {
    write(p.project, { everyHours: null, everyAccepted, everyLanded: null }, [passed(since)]);
    return brief(p.project, { fetch: false, now, archon: { runs: () => ({ runs: [] }), get: () => ({}) } }).retro;
  };
  assert.deepEqual(read(1), { since, first: false });
  assert.equal(fs.readFileSync(log, 'utf8'), 'reads\n');
  assert.equal(read(2), undefined, 'two accepted tasks are not twice a pace of two');
});

const waits = (run, date, n, total) => `delivery report ${run} of ${date}: ${n} of ${total} proposals wait for a decision; list them with hb retro ${run}`;

test('a report with undecided proposals is named with their number and the command, until each is decided', async () => {
  const LOW = { ...DAILY, everyHours: 1000 };
  assert.deepEqual(lines(LOW, [FIRST, passed(ago(3), PROPOSALS)]), [waits('retro-1', '2026-12-25', 2, 2)]);
  const { retroDecide } = await import('../src/retro-file.mjs');
  const decide = (n) => retroDecide(project, 'retro-1', n, { notWanted: true, reason: 'too small', actor: 'claude:coord', env: {} });
  decide('1');
  assert.deepEqual(read(), [waits('retro-1', '2026-12-25', 1, 2)]);
  decide('2');
  assert.deepEqual(read(), []);
});

test('each report of the last seven times 24 hours is named, newest first, also with the cadence off', () => {
  const rows = [FIRST, passed(ago(168.1), PROPOSALS, 'old'), passed(ago(168), PROPOSALS, 'edge'), passed(ago(3), PROPOSALS, 'new')];
  assert.deepEqual(lines({ ...DAILY, off: true }, rows), [waits('new', '2026-12-25', 2, 2), waits('edge', '2026-12-18', 2, 2)]);
  // A run whose verdict was recorded twice is one report, and one that was blocked is none.
  assert.deepEqual(lines({ off: true }, [passed(ago(4), PROPOSALS), passed(ago(3), PROPOSALS), { ...passed(ago(2), PROPOSALS, 'blocked'), verdict: 'blocked' }]).length, 1);
});

test('a report whose proposals or decisions cannot be read is named with the reason, not as nothing waiting', () => {
  const named = (reason) => (line) => { assert.match(line, /^delivery report retro-1 of 2026-12-25: how many proposals wait is unknown \(/); assert.match(line, reason); };
  const missing = lines({ off: true }, [passed(ago(3), null)]);
  assert.equal(missing.length, 1);
  named(/cannot read run retro-1's proposals\.json: ENOENT.*look at it with hb retro retro-1$/)(missing[0]);
  write(project, { off: true }, [passed(ago(3), PROPOSALS)]);
  fs.writeFileSync(path.join(path.dirname(project), 'artifacts', 'runs', 'retro-1', 'proposal-decisions.json'), '{"1":');
  const torn = read();
  assert.equal(torn.length, 1);
  named(/proposal-decisions\.json/)(torn[0]);
});

test('hb start says the same line', async () => {
  const dir = releasedProject(), env = chatEnv();
  const at = new Date().toISOString();
  journal(dir, [passed(at, PROPOSALS)]);
  const line = waits('retro-1', at.slice(0, 10), 2, 2);
  assert.ok((await ok(dir, env, 'start', '--no-fetch')).split('\n').includes(line));
  assert.doesNotMatch(await ok(dir, env, 'start', '--no-fetch', '--json'), /delivery report/, 'the JSON stays the task script\'s own');
});
