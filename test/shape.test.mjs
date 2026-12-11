// DH-1732: hb shape reads a project's lane conflicts, git history and check times of the last 30 days and names, worst
// first, the files that keep agents from working at once, each with its hb-project-shape rule and one action.
// One fixture project per file: a small git history, lane records and host-check records, dated relative to now.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { formatShape, shapeReport } from '../src/shape.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO, 'bin/hb.mjs');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const ago = (days) => new Date(now - days * DAY).toISOString();
const write = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content)); };
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n') + '\n';

function git(cwd, args, date = ago(0)) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

// Four tasks change big.md (1,800 lines) and small.md (200 lines) in the window, T-4 through an Integrate merge whose
// branch commit names no task; T-9 changed big.md 40 days ago, outside the window.
function project() {
  const dir = path.join(TEST_TMP, 'shape-project');
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  const edit = (subject, date, name = 'big.md') => {
    fs.appendFileSync(path.join(dir, name), `${subject}\n`);
    fs.appendFileSync(path.join(dir, 'small.md'), `${subject}\n`);
    git(dir, ['commit', '-qam', subject], date);
  };
  write(path.join(dir, 'big.md'), lines(1795, 'big'));
  write(path.join(dir, 'small.md'), lines(195, 'small'));
  git(dir, ['add', '-A'], ago(41));
  git(dir, ['commit', '-qm', 'start'], ago(41));
  edit('T-9: an old change', ago(40));
  edit('T-1: read UTF-8 text', ago(3));
  edit('T-2: second', ago(2));
  edit('T-3: third', ago(1));
  git(dir, ['checkout', '-qb', 'task']);
  edit('Test: the fourth task', ago(1));
  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['merge', '-q', '--no-ff', '-m', 'Integrate T-4 (abc)', 'task']);

  const lane = (name, record) => write(path.join(dir, '.hornbook/integration/lane', name), record);
  lane('lane-1/lane.json', { outcome: 'landed', steps: [{ task: 'T-1' }], conflicts: [
    { task: 'T-2', files: ['docs/guide.md', 'src/a.mjs'], at: ago(2) }, { task: 'T-3', files: ['docs/guide.md'], at: ago(3) }] });
  // Not counted: a lane dropped after a task joined (rebuilt, so its conflicts repeat) and a conflict older than 30 days.
  lane('lane-2/lane.json', { outcome: 'dropped', steps: [{ task: 'T-2' }], conflicts: [{ task: 'T-6', files: ['docs/guide.md', 'src/a.mjs'], at: ago(1) }] });
  lane('lane-3/lane.json', { outcome: 'landed', steps: [], conflicts: [{ task: 'T-7', files: ['docs/guide.md', 'src/a.mjs'], at: ago(40) }] });
  lane('current.json', { steps: [], conflicts: [{ task: 'T-8', files: ['docs/guide.md'], at: ago(0.5) }] });

  // Two full-tier lane checks of the whole suite, each with a durations sidecar timing four test files.
  const results = 'results-0123456789abcdef';
  [[1, 600000, [90000, 30000, 45000, 5000]], [2, 400000, [70000, 34000, 41000, 3000]]].forEach(([n, durationMs, times]) => {
    const folder = path.join(dir, `.hornbook/integration/host-checks/run-${n}`);
    write(path.join(folder, `${String(n).repeat(32)}.json`), { name: 'test', exitCode: 0, durationMs,
      timing: { at: ago(n), id: String(n).repeat(32), source: 'lane', tier: 'full', results: `${results}.json` } });
    write(path.join(folder, `${results}.json`), []);
    write(path.join(folder, `${results}-durations.json`), ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs']
      .map((file, i) => ({ nesting: 0, file, durationMs: times[i] })));
  });
  return dir;
}

const dir = project();
const cli = spawnSync(process.execPath, [CLI, 'shape'], { cwd: dir, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
const out = cli.stdout;
// The lines of one group: from its heading to the next blank line.
const group = (heading) => {
  const all = out.split('\n');
  const at = all.findIndex((l) => l.startsWith(heading));
  assert.ok(at >= 0, `${heading} in\n${out}`);
  const end = all.indexOf('', at);
  return all.slice(at, end === -1 ? undefined : end);
};

test('AC 1: hb shape lists the conflict hotspots of the lane records worst first, each with its rule and one action', () => {
  assert.equal(cli.status, 0, cli.stderr);
  const g = group('Conflict hotspots');
  assert.deepEqual(g.filter((l) => /^ {2}\S/.test(l)), [`  docs/guide.md: 3 conflicts, the last on ${ago(0.5).slice(0, 10)}`, `  src/a.mjs: 1 conflict, the last on ${ago(2).slice(0, 10)}`]);
  assert.equal(g.filter((l) => l.startsWith('    rule (hb-project-shape): "One file per unit of work"')).length, 2);
  assert.equal(g.filter((l) => l.startsWith('    action: split it by unit of work')).length, 2);
});

test('DH-1902: each conflict hotspot shows the date of its last conflict', () => {
  const home = path.join(TEST_TMP, 'last-conflict');
  write(path.join(home, '.hornbook/integration/lane/lane-1/lane.json'), { outcome: 'landed', steps: [{ task: 'T-1' }], conflicts: [
    { task: 'T-2', files: ['test/guide-links.test.mjs'], at: '2026-12-10T14:37:00Z' }, { task: 'T-3', files: ['test/guide-links.test.mjs'], at: '2026-12-09T09:00:00Z' }] });
  const text = formatShape(shapeReport(home, { now: Date.parse('2026-12-11T12:00:00Z') })).split('\n');
  assert.ok(text.includes('  test/guide-links.test.mjs: 2 conflicts, the last on 2026-12-10'), text.join('\n'));
});

test('AC 2: hb shape lists a long file many tasks changed, with its line and task counts, and not a short one', () => {
  const g = group('Long shared files');
  assert.deepEqual(g.filter((l) => /^ {2}\S/.test(l)), ['  big.md: 1800 lines, 4 tasks']);
  assert.match(g.join('\n'), /rule \(hb-project-shape\): "A file past about 1,500 lines that several tasks touch is split by unit"\n {4}action: split it/);
  assert.ok(!out.includes('small.md'), 'the 200-line file is not listed');
});

test('AC 3: hb shape lists the three slowest test files and the whole suite time, or one line naming testBudget.fileSeconds', () => {
  const g = group('Slow checks');
  assert.equal(g[0], 'Slow checks (full tier, slowest test files first):');
  assert.deepEqual(g.filter((l) => /^ {2}\S/.test(l)), ['  test/a.test.mjs: 1.3 min median (partial: sidecar subtotal)', '  test/c.test.mjs: 43.0 s median (partial: sidecar subtotal)',
    '  test/b.test.mjs: 32.0 s median (partial: sidecar subtotal)', '  whole suite: test 8.3 min median over 2 runs']);
  assert.equal(g.filter((l) => l.includes("rule (hb-project-shape): \"Where a project has automated checks, each unit's checks sit in a file of their own that runs alone\"")).length, 3);

  const empty = path.join(TEST_TMP, 'no-times');
  fs.mkdirSync(empty);
  const text = formatShape(shapeReport(empty, { now })).split('\n');
  const slow = text.filter((l) => l.startsWith('Slow checks'));
  assert.equal(slow.length, 1);
  assert.match(slow[0], /no test-file times recorded.*`testBudget\.fileSeconds` in hornbook\.json/);
  assert.equal(text.at(-1), slow[0], 'the group is that one line');
  assert.ok(text.includes('Conflict hotspots: no lane conflict in the last 30 days.'), 'an empty group is one line');
});

test('AC 4: the coordinator skill says when to run hb shape, and the project-shape skill holds the scratch rule and the check-file time limit', () => {
  const coordinator = read('components/delivery/skills/hb-coordinator/SKILL.md');
  const section = coordinator.slice(coordinator.indexOf('## Files that keep conflicting'), coordinator.indexOf('\n## ', coordinator.indexOf('## Files that keep conflicting') + 3));
  for (const phrase of ['`hb shape`', 'weekly', 'after each landing batch that left a task out with a conflict', 'open task with the same purpose']) assert.ok(section.includes(phrase), phrase);
  const shape = read('components/delivery/skills/hb-project-shape/SKILL.md');
  const rule = shape.split('\n').find((l) => l.includes('runs alone'));
  assert.match(rule, /60 seconds/);
  assert.match(rule, /`testBudget\.fileSeconds`/);
  assert.ok(shape.split('\n').some((l) => l.startsWith('- ') && /scratch/.test(l) && /held in memory/.test(l)), 'the scratch rule');
});

test('AC 5: the guide page describes hb shape and its three groups, and the guide index links it', () => {
  const page = read('docs/guide/project-shape.md');
  for (const phrase of ['`hb shape`', 'Conflict hotspots', 'Long shared files', 'Slow checks', '`testBudget.fileSeconds`']) assert.ok(page.includes(phrase), phrase);
  assert.ok(read('docs/guide.md').includes('](guide/project-shape.md)'), 'the index links the page');
});
