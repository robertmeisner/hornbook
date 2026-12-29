// DH-78: runSync() and run() give what the program gives, in the test process, with the call's own project,
// environment and working directory.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { run, runSync } from '../components/backlog/task.mjs';
import { casWrite } from '../components/backlog/lib/ledger.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { clone, fixtures, git, makeProject, run as helperRun, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'components/backlog/task.mjs');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const NOW = ['--now', '2026-11-05T12:00:00.000Z'];
const ENV = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' };
const at = (project, env = {}, cwd = project) => ({ project, cwd, env: { ...ENV, ...env } });
const result = (r) => ({ stdout: r.stdout, stderr: r.stderr, status: r.status });
// A process: the program's result for the same call, to compare with.
const program = (project, args) => result(helperRun(project, args, { cli: true }));
// Replaces the values a dry-run write takes from the wall clock: receipt `at` values, and the time stamp and hash in
// receipt file names.
const maskText = (s) => s.replace(/"at": "[^"]+"/g, '"at": "<at>"').replace(/\d{8}T\d{9}Z-([a-z-]+)-[0-9a-f]{8}\.json/g, '<stamp>-$1-<hash>.json');
const mask = (r) => ({ ...r, stdout: maskText(r.stdout), stderr: maskText(r.stderr) });
const same = (r) => r;
const tipOf = (p) => git(p, 'rev-parse', 'origin/hb/backlog');

describe('runSync and run', () => {
  test('importing the script runs nothing; the program still prints the help', () => {
    const { project } = fixtures.tasks(1);
    const empty = tmp();
    const trace = path.join(tmp(), 'trace.log');
    // Processes: an import into a fresh Node, and the program by absolute and by relative path.
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { cwd: empty, encoding: 'utf8', env: { ...ENV, GIT_TRACE: trace }, windowsHide: true });
    assert.deepEqual(result(imported), { stdout: '', stderr: '', status: 0 });
    assert.equal(fs.existsSync(trace), false, 'no git process started');
    assert.deepEqual(fs.readdirSync(empty), []);
    for (const [cwd, script] of [[empty, SCRIPT], [project, '.harness/bin/task.mjs']]) {
      const res = spawnSync(process.execPath, [script, 'help'], { cwd, encoding: 'utf8', env: ENV, windowsHide: true });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /^usage: task\.mjs/);
    }
  });

  test('runSync gives the stdout, stderr and status the program gives', () => {
    const { project } = fixtures.tasks(1);
    const g = writeJsonFile(tmp(), 'g.json', { findings: [] });
    const cases = [
      [['help'], same, 0],
      [['nope'], same, 1],
      [['list', '--json', '--no-fetch', ...NOW], same, 0],
      [['status', 'DH-1', '--json', '--no-fetch', ...NOW], same, 0],
      [['record', 'DH-1', 'grill', '--file', g, '--dry-run', '--json', '--no-fetch', '--as', 'claude:reviewer'], mask, 0],
      [['claim', 'DH-1', '--as', 'codex:w1'], same, 1],
      [['list', '--as'], same, 1],
    ];
    const results = cases.map(([args, fix, status]) => {
      const want = fix(program(project, args));
      assert.equal(want.status, status, `${args.join(' ')}: ${want.stderr}`);
      assert.deepEqual(fix(runSync(args, at(project))), want, args.join(' '));
      return want;
    });
    assert.match(results[0].stdout, /^usage: task\.mjs/);
    assert.match(results[1].stderr, /^task: no backlog command nope; hb task help lists every command\n$/);
    assert.match(results[4].stdout, /"receipts\/DH-1\/<stamp>-grill-<hash>\.json"/, 'the dry run names the receipt it would write');
    assert.match(results[5].stderr, /^task: DH-1 is not READY/);
    assert.equal(results[6].stderr, 'task: --as needs a value\n', 'a malformed argument is a one-line error, not a stack trace');

    // verify on a ledger with a commit the script did not write.
    const v = fixtures.tasks(1).project;
    const tip = tipOf(v);
    git(v, 'push', '-q', 'origin', `${git(v, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'by hand')}:refs/heads/hb/backlog`);
    git(v, 'fetch', '-q', 'origin');
    const want = program(v, ['verify', '--json', '--no-fetch']);
    assert.equal(want.status, 1);
    assert.match(want.stdout, /not written by the task script/);
    assert.deepEqual(runSync(['verify', '--json', '--no-fetch'], at(v)), want);
  });

  test('a plain word for a note is answered with the command that adds it, ready to run', () => {
    const { project } = fixtures.tasks(1);
    const text = `it's "slow" for $HOME`;
    const calls = [
      ['note', 'DH-1', `note ${text}`, '--as', 'claude:w1'],
      ['comment', '--task=DH-1', '--as', 'claude:w1', 'comment', ...text.split(' ')],
      ['log', `log ${text}`, 'DH-1', '--as=claude:w1'],
      ['remark', 'DH-1', '--as', 'claude:w1', '--project', project, '--', `--remark ${text}`],
    ];
    const printed = calls.map((args) => {
      // hb takes --project off the line and hands it on beside it.
      const flag = args.indexOf('--project');
      const res = flag < 0 ? runSync(args, at(project)) : runSync(args.toSpliced(flag, 2), at(project, { HB_TYPED_PROJECT: project }));
      assert.equal(res.status, 1);
      const [, command] = /^task: no backlog command \w+; run (hb task lesson .+); hb task help lists every command\n$/.exec(res.stderr) ?? assert.fail(res.stderr);
      assert.equal(command.includes('--project'), flag >= 0, command);
      return command;
    });
    // A real shell reads the printed commands; each word comes back on a line of its own.
    const shell = spawnSync('sh', ['-c', `hb() { printf '%s\\n' "$@" .; }\n${printed.join('\n')}`], { encoding: 'utf8', windowsHide: true });
    assert.equal(shell.status, 0, shell.stderr);
    const read = shell.stdout.split('\n.\n').slice(0, -1).map((words) => words.split('\n'));
    for (const [cmd, ...args] of read) {
      assert.equal(cmd, 'task');
      const flag = args.indexOf('--project');
      const res = runSync(flag < 0 ? args : args.toSpliced(flag, 2), at(project));
      assert.equal(res.status, 0, res.stderr);
    }
    const notes = runSync(['show', 'DH-1'], at(project)).stdout;
    for (const line of [`note ${text}`, `comment ${text}`, `log ${text}`, `--remark ${text}`]) assert.ok(notes.includes(`: ${line}\n`), `${line}\n${notes}`);

    for (const word of ['note', 'comment', 'log', 'remark']) {
      assert.equal(runSync([word], at(project)).stderr, `task: no backlog command ${word}; run hb task lesson "<text>" --task <id> --as <host>:<name>; hb task help lists every command\n`);
    }
  });

  test('run gives what runSync gives; groom runs through run as through the program, and runSync refuses it', async () => {
    const { project } = fixtures.tasks(1);
    const g = writeJsonFile(tmp(), 'g.json', { findings: [] });
    for (const [args, fix] of [
      [['status', 'DH-1', '--json', '--no-fetch', ...NOW], same],
      [['record', 'DH-1', 'grill', '--file', g, '--dry-run', '--json', '--no-fetch', '--as', 'claude:reviewer'], mask],
    ]) {
      const want = fix(runSync(args, at(project)));
      assert.equal(want.status, 0, want.stderr);
      assert.deepEqual(fix(await run(args, at(project))), want, args.join(' '));
    }
    const rules = path.join(project, '.harness/rules/my-rules');
    fs.mkdirSync(rules, { recursive: true });
    fs.writeFileSync(path.join(rules, 'labels.mjs'), "export default { id: 'needs-label', check: (t) => (t.meta.labels?.length ? [] : ['no labels']) };\n");
    const groom = ['groom', '--json', '--no-fetch', ...NOW];
    const want = program(project, groom);
    assert.equal(want.status, 0, want.stderr);
    assert.ok(JSON.parse(want.stdout).rules.includes('needs-label'));
    assert.deepEqual(await run(groom, at(project)), want);
    const tip = tipOf(project);
    const checkout = git(path.join(project, 'backlog'), 'status', '--porcelain');
    const refused = runSync(groom, at(project));
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /^task: .*run\(\)/);
    assert.equal(tipOf(project), tip);
    assert.equal(git(path.join(project, 'backlog'), 'status', '--porcelain'), checkout);
  });

  for (const [name, call] of [['runSync', runSync], ['run', run]]) {
    test(`${name} takes the environment only from options.env and leaves the process as it was`, async () => {
      const { project } = fixtures.tasks(1);
      const trace = path.join(tmp(), 'trace.log');
      const g = writeJsonFile(tmp(), 'g.json', { findings: [] });
      const before = { env: { ...process.env }, exitCode: process.exitCode, cwd: process.cwd() };
      const exit = process.exit;
      let exited = false;
      process.exit = () => { exited = true; throw new Error('process.exit called'); };
      try {
        const ok = await call(['record', 'DH-1', 'grill', '--file', g, '--json'], at(project, { HB_ACTOR: 'claude:from-env', GIT_TRACE: trace }));
        assert.equal(ok.status, 0, ok.stderr);
        assert.match(fs.readFileSync(trace, 'utf8'), /trace: /, 'git processes got GIT_TRACE');
        const refused = await call(['new', 'x', '--as', 'claude:coord'], at(project, { HB_READONLY: '1' }));
        assert.deepEqual(refused, { stdout: '', stderr: 'task: this process may only read the backlog (HB_READONLY is set, as in workflow runs)\n', status: 1 });
      } finally {
        process.exit = exit;
      }
      assert.equal(exited, false);
      assert.deepEqual({ env: { ...process.env }, exitCode: process.exitCode, cwd: process.cwd() }, before);
      const grill = task(project, ['history', '--task', 'DH-1', '--json', '--no-fetch']).history.filter((r) => r.type === 'grill').at(-1);
      assert.equal(grill.actor.id, 'claude:from-env');
    });
  }

  test('relative --file and --out are read against options.cwd; a call without a project touches nothing', () => {
    const { project } = fixtures.tasks(1);
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'g.json'), JSON.stringify({ findings: [] }));
    assert.equal(fs.existsSync(path.resolve('g.json')), false);
    const rec = runSync(['record', 'DH-1', 'grill', '--file', 'g.json', '--as', 'claude:reviewer'], at(project, {}, dir));
    assert.equal(rec.status, 0, rec.stderr);
    const out = runSync(['list', '--json', '--no-fetch', '--out', 'list.json'], at(project, {}, dir));
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, '');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'list.json'), 'utf8')).ledger, tipOf(project));
    const trace = path.join(tmp(), 'trace.log');
    const none = runSync(['list'], { env: { ...ENV, GIT_TRACE: trace }, cwd: project });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /^task: the project is missing/);
    assert.equal(fs.existsSync(trace), false);
  });

  test('migrate reads a relative file against options.cwd and records it as given', () => {
    const { project } = makeProject();
    task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'backlog.md'), '# Backlog\n\n## DH-1: Old work\n\n- **Outcome:** it shipped.\n');
    const res = runSync(['migrate', 'backlog.md', '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord', '--as', 'claude:coord'], at(project, {}, dir));
    assert.equal(res.status, 0, res.stderr);
    const tip = tipOf(project);
    assert.equal(git(project, 'log', '-1', '--format=%s', tip), 'Migrate backlog.md');
    assert.match(task(project, ['show', 'DH-1', '--json', '--no-fetch']).sections.notes, /Migrated verbatim from backlog\.md\./);
    const receipt = task(project, ['history', '--json', '--no-fetch']).history.find((r) => r.type === 'migrated').receipt;
    assert.equal(JSON.parse(git(project, 'show', `${tip}:${receipt}`)).history, 'backlog.md#DH-1');
  });

  test('adjudicate reads a relative --proposal and --artifacts against options.cwd', () => {
    const { project } = fixtures.tasks(1);
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'a' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
    const root = tmp();
    const rel = 'artifacts/runs/rel-run';
    const art = path.join(root, rel);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: 'rel-run' }));
    // Processes: the workflow gate writes the proposal and its evidence, as in a run.
    const gate = (args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: project, encoding: 'utf8', input, windowsHide: true });
    assert.equal(gate(['load-findings', art, 'DH-1', 'task']).status, 0);
    const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
    const findings = selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, disposition: 'accepted', reason: 'right', evidence: [`evidence/${f.receipt}`] }));
    assert.equal(gate(['save-adjudication', art], JSON.stringify({ findings })).status, 0);
    const digest = createHash('sha256').update(fs.readFileSync(path.join(art, 'proposal.json'))).digest('hex');
    const res = runSync(['adjudicate', 'DH-1', '--run', 'rel-run', '--subject', 'task', '--proposal', `${rel}/proposal.json`, '--digest', digest, '--artifacts', rel, '--as', 'claude:coord', '--json'], at(project, {}, root));
    assert.equal(res.status, 0, res.stderr);
    assert.match(JSON.parse(res.stdout).receipt, /-adjudication-/);
  });

  test('a call after a fetch sees the new ledger tip; only the on-disk cache carries over between calls', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const first = JSON.parse(runSync(['list', '--json', '--no-fetch'], at(project)).stdout);
    // The other clone writes through casWrite directly, so no task call runs between the two reads.
    const other = clone(root, remote, 'other');
    const file = git(other, 'ls-tree', '--name-only', 'origin/hb/backlog', 'tasks/').split('\n').find((f) => f.startsWith('tasks/dh-1'));
    const content = `${git(other, 'show', `origin/hb/backlog:${file}`).replace(/^id: DH-1$/m, 'id: DH-2').replace(/^title: .*$/m, 'title: From the other clone')}\n`;
    casWrite(other, () => ({ message: 'other', changes: new Map([['tasks/dh-2 - From-the-other-clone.md', content]]) }));
    git(project, 'fetch', '-q', 'origin');
    const second = JSON.parse(runSync(['list', '--json', '--no-fetch'], at(project)).stdout);
    assert.notEqual(second.ledger, first.ledger);
    assert.equal(second.ledger, tipOf(project));
    assert.ok(second.tasks.some((t) => t.title === 'From the other clone'));
    const cacheRoot = path.join(commonDir(project), 'hb/cache');
    assert.ok(fs.readdirSync(cacheRoot).some((d) => fs.existsSync(path.join(cacheRoot, d, `files-${first.ledger}.bin`))), 'the first call left its file list on disk');
  });

  test('a note comes before the result, from the program into one file and through the writers', () => {
    const args = ['scope-change', 'DH-1', '--reason', 'R', '--channel', 'C', '--json', '--as', 'human:robert'];
    const note = 'note: DH-1 moved from DONE to REFINING (scope-change)\n';
    const { project } = fixtures.at('DONE');
    const file = path.join(tmp(), 'both.txt');
    const fd = fs.openSync(file, 'w');
    // A process: the order of the two streams sent to one file is the program's.
    try { spawnSync(process.execPath, [path.join(project, '.harness/bin/task.mjs'), ...args], { cwd: project, stdio: ['ignore', fd, fd], env: ENV, windowsHide: true }); } finally { fs.closeSync(fd); }
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith(note), text);
    assert.equal(JSON.parse(text.slice(note.length)).id, 'DH-1');
    const events = [];
    const res = runSync(args, { ...at(fixtures.at('DONE').project), stdout: (s) => events.push(['stdout', s]), stderr: (s) => events.push(['stderr', s]) });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(events[0], ['stderr', note]);
    assert.equal(events[1][0], 'stdout');
    for (const stream of ['stdout', 'stderr']) assert.equal(events.filter(([s]) => s === stream).map(([, t]) => t).join(''), res[stream]);
  });

  test('a writer that throws ends the call; the next call runs', async () => {
    const { project } = fixtures.tasks(1);
    const stderr = () => { throw new Error('writer broke'); };
    assert.throws(() => runSync(['list', '--as'], { ...at(project), stderr }), /writer broke/);
    assert.equal(runSync(['help'], at(project)).status, 0);
    await assert.rejects(run(['list', '--as'], { ...at(project), stderr }), /writer broke/);
    assert.equal((await run(['help'], at(project))).status, 0);
  });
});
