// DH-2941: hb brief says in one line that the delivery report is overdue, once twice the project's own pace has passed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { advance, makeReady, setup, snapshot, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';
const NOW = '2026-12-25T12:00:00.000Z';
const ago = (hours, now = NOW) => new Date(Date.parse(now) - hours * 3600000).toISOString();
const DAILY = { everyHours: 24, everyAccepted: null, everyLanded: null };
const passed = (at) => ({ run: 'retro-1', workflow: 'hornbook-retro', verdict: 'passed', at });
const FIRST = { run: 'task-1', workflow: 'hornbook-task', verdict: 'passed', at: ago(500) };

const { project } = setup(0);
const write = (dir, deliveryRetro, rows) => {
  fs.writeFileSync(manifestPath(dir), JSON.stringify({ name: 'p', version: '1.0.0', deliveryRetro }));
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
// The report's lines in the brief of a project with this pace, run journal and Archon run list.
const lines = (deliveryRetro, rows, runs = []) => {
  write(project, deliveryRetro, rows);
  const archon = { runs: () => ({ runs }), get: () => ({}) };
  return briefText(brief(project, { fetch: false, now: NOW, archon }), NOW).split('\n').filter((l) => /delivery report|hornbook-retro/.test(l));
};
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
