// DH-3065: a mistyped word, a missing or lower-case task id, a subfolder or an unknown component gets a short answer that
// names the right command, before anything is written.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, makeProject, setup, task, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath, stateRel, workflowFile } from '../src/names.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const { root, remote, project } = setup(1);
const sub = path.join(project, 'docs', 'deep');
fs.mkdirSync(sub, { recursive: true });
// The settings, a workflow and the record of what the release installed, so hb trusts the task script and answers through it.
function install(dir, more = {}) {
  writeJson(path.join(dir, 'hornbook.json'), { ...more, name: 'shop', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' }, components: Object.fromEntries(['core', 'mine'].map((id) => [id, { kind: 'skills', source: { type: 'local', path: './own' } }])) });
  writeFile(workflowFile(dir, 'hornbook-task', 'installed'), 'name: hornbook-task\n');
  const installed = [...walk(statePath(dir, 'bin')).map((f) => `${stateRel(dir, 'bin')}/${f}`), path.relative(dir, workflowFile(dir, 'hornbook-task', 'installed')).split(path.sep).join('/')];
  writeJson(statePath(dir, 'ledger.json'), { release: 'test', files: Object.fromEntries(installed.map((f) => [f, hashFile(path.join(dir, f))])), preexisting: {}, reused: {} });
}
install(project);
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };

// Every file of the project and its refs: an answer to a wrong turn writes none of them.
const contents = (dir = project) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes(`${path.sep}.git`))
  .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => `${f} ${fs.readFileSync(f, 'base64')}`)
  .concat(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)'));

const hb = (args, cwd) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
const ROOT = new RegExp(`--project ["']?${fs.realpathSync(project).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}["']?`);
const TURNS = [
  [['taks'], /\bhb task\b|did you mean task\?/],
  [['run'], /\bhb run hornbook-task --task <id>/],
  [['run', 'hornbok-task'], /\bhb run hornbook-task\b/],
  [['activate'], /\bhb activate <release-id>/],
  [['guide', 'landng'], /\bhb guide landing\b/],
  [['deliver'], /\bhb deliver <id> --as <host>:<name>/],
  [['deliver', 'dh-1'], /\bhb deliver DH-1 --as <host>:<name>/],
  [['task'], /\bhb task list\b.*\bhb task help\b/],
  [['task', 'shwo', 'DH-1'], /\bhb task show DH-1\b/],
  [['task', 'show'], /\bhb task show <id>/],
  [['task', 'show', 'dh-1'], /\bhb task show DH-1\b/],
  // The answer repeats every typed option; a message, which can be long, stays the person's to repeat.
  [['run', 'hornbook-task', '--task', 'dh-1', '--as', 'claude:me', 'run', 'it'], /run the same command with --task DH-1$/],
  [['task', 'claim', 'dh-1', '--as', 'claude:me', '--json'], /run hb task claim DH-1 --as claude:me --json$/],
  [['task', 'claim', 'dh-1', '--as', 'claude:me', '--project', fs.realpathSync(project)], new RegExp(`run hb task claim DH-1 --as claude:me ${ROOT.source}$`), sub],
  [['deliver', 'DH-1', 'DH-2', '--as', 'claude:me'], /run hb deliver --batch DH-1 DH-2 --as claude:me$/],
  [['--as', 'claude:me', 'deliver', 'dh-1', 'DH-2'], /run hb --as claude:me deliver --batch DH-1 DH-2$/],
  [['deliver', 'dh-1', 'dh-2'], /run hb deliver --batch DH-1 DH-2 --as <host>:<name>$/],
  // A message is no second task.
  [['deliver', 'DH-1', 'run', 'it', '--as', 'claude:me'], /^(?!.*--batch)/s],
  [['lane', 'prp'], /\bhb lane prep\b/],
  [['component', 'enable'], /\bhb component enable <id>/],
  [['component', 'set'], /\bhb component set <id> <key> <json>/],
  // `core` is two letters from `nope`: hb names no component to switch off or remove, only the ones there are.
  [['component', 'disable', 'nope'], /'nope'.*its components: core, mine; run hb component disable <id>$/],
  [['component', 'remove', 'nope'], /'nope'.*its components: core, mine; run hb component remove <id>$/],
  [['init'], ROOT, sub],
  [['doctor'], ROOT, sub],
  [['brief'], ROOT, sub],
  [['task', 'list'], ROOT, sub],
];

test('each wrong turn is answered in at most two lines with the right command, and the project stays as it was', () => {
  const wrong = [];
  for (const [args, names, cwd = project] of TURNS) {
    const before = contents();
    const r = hb(args, cwd);
    const said = (r.stdout + r.stderr).trimEnd(), lines = said.split(/\r?\n/), where = `hb ${args.join(' ')}${cwd === sub ? ' in a subfolder' : ''}`;
    if (r.status === 0) wrong.push(`${where}: exits 0`);
    if (lines.length > 2) wrong.push(`${where}: ${lines.length} lines`);
    if (/undefined/.test(said)) wrong.push(`${where}: says undefined`);
    if (!names.test(said)) wrong.push(`${where}: does not name ${names}: ${lines.slice(0, 2).join(' / ').slice(0, 300)}`);
    if (contents().join('\n') !== before.join('\n')) wrong.push(`${where}: changed the project`);
  }
  assert.deepEqual(wrong, []);
});

test('a project named with --project, and a folder of its own Git checkout, are no subfolder', () => {
  const own = path.join(project, 'vendor');
  fs.mkdirSync(own);
  git(own, 'init', '-q', '-b', 'main');
  for (const [cwd, args] of [[own, ['brief', '--no-fetch']], [sub, ['brief', '--no-fetch', '--project', sub]]]) {
    const r = hb(args, cwd);
    assert.match(r.stdout, /no harness yet/, r.stderr);
  }
});

// A clone holds the ledger only as a ref of its workflow remote, and hb reads no remote to correct an id.
test('every copy of a project names the id as the project writes it, also with its backlog on a private remote', () => {
  const PRIVATE = 'hb-private', as = 'claude:coord', copies = [];
  const copy = clone(root, remote, 'copy');
  install(copy);
  copies.push(copy);
  const own = makeProject(), privateRepo = path.join(own.root, 'private.git');
  git(own.root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  for (const key of ['maintenance.auto', 'receive.autoGc']) git(privateRepo, 'config', key, 'false');
  git(own.project, 'remote', 'add', PRIVATE, privateRepo);
  git(own.project, 'push', '-q', PRIVATE, 'main');
  writeJsonFile(own.project, 'hornbook.json', { name: 'shop', version: '1.0.0', checks: 'none', workflowRemote: PRIVATE });
  task(own.project, ['init', '--prefix', 'DH'], { as });
  task(own.project, ['new', 'Task 1'], { as });
  const other = clone(own.root, own.remote, 'other');
  git(other, 'remote', 'add', PRIVATE, privateRepo);
  install(other, { workflowRemote: PRIVATE });
  const list = hb(['task', 'list'], other);
  assert.equal(list.status, 0, list.stderr);
  copies.push(other);
  // The remotes move on, so a fetch would show in the refs.
  task(own.project, ['new', 'Task 2'], { as });
  task(project, ['new', 'Task 2'], { as });
  const wrong = [];
  for (const dir of copies) for (const args of [['deliver', 'dh-1'], ['task', 'show', 'dh-1']]) {
    const before = contents(dir), r = hb(args, dir), where = `${path.basename(dir)}: hb ${args.join(' ')}`;
    if (r.status !== 1 || !r.stderr.includes(`run hb ${args.join(' ').replace('dh-1', 'DH-1')}`)) wrong.push(`${where}: ${r.status} ${r.stderr.trim()}`);
    if (contents(dir).join('\n') !== before.join('\n')) wrong.push(`${where}: changed the copy`);
  }
  assert.deepEqual(wrong, []);
});

// The project's own prefix says how an id is written: hb task init takes a lower-case and a mixed one too.
test('a project whose task prefix is not in capitals reads, runs and delivers its tasks under their own ids', () => {
  const wrong = [];
  for (const [prefix, typed] of [['app', 'App-1'], ['App', 'app-1']]) {
    const { project: own } = makeProject(), id = `${prefix}-1`, as = 'claude:coord';
    task(own, ['init', '--prefix', prefix], { as });
    task(own, ['new', 'Task 1'], { as });
    install(own);
    const shown = hb(['task', 'show', id], own);
    if (shown.status !== 0 || !shown.stdout.includes(`id: ${id}`)) wrong.push(`hb task show ${id}: ${shown.stderr.trim()}`);
    const uses = (given) => [['deliver', given, '--as', as], ['run', 'hornbook-task', '--task', given, '--as', as, '--profile', 'mine'], ['task', 'show', given]];
    // What stops these two here is this small project's missing release, never the spelling of the id.
    for (const args of uses(id).slice(0, 2)) {
      const said = hb(args, own).stderr;
      if (/written in capitals|writes the task id|APP-1/.test(said)) wrong.push(`hb ${args.join(' ')}: ${said.trim()}`);
    }
    for (const args of uses(typed)) {
      const r = hb(args, own), lines = r.stderr.trimEnd().split(/\r?\n/);
      if (r.status === 0 || lines.length > 2 || !lines.join(' ').includes(`hb ${args.join(' ').replace(typed, id)}`)) wrong.push(`hb ${args.join(' ')} names no ${id}: ${r.stderr.trim()}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a command that needs no project works in a subfolder, and a task file named there is printed with its whole path', () => {
  // An address hb does not take is refused before any page opens or any remote is read.
  for (const args of [['store', 'verify'], ['probe', '--list'], ['shape'], ['doctor', '--pointer'], ['ui', '--remote', 'http://git.example/shop.git']]) {
    const r = hb(args, sub);
    assert.doesNotMatch(r.stderr, /lies inside the project/, args.join(' '));
    if (args[0] !== 'ui') assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  }
  // Each of these reaches its own check of what was typed; port 0 stops the page look before any browser starts.
  for (const [args, own] of [[['ui', 'inspect', '/', '--port', '0'], /usage: hb ui inspect/], [['ablate', 'report'], /ablate report needs --full/],
    [['bench-replay', 'report', '--work', 'none'], /bench-replay report: .* holds no cards folder/]]) assert.match(hb(args, sub).stderr, own);
  const file = path.join(fs.realpathSync(sub), 'notes.json');
  writeFile(file, '{}\n');
  for (const named of [['--file', 'notes.json'], ['--file=notes.json']]) {
    const said = hb(['task', 'edit', 'DH-1', ...named], sub).stderr;
    assert.ok(said.includes(file), said);
    assert.match(said, ROOT);
  }
  // A path a command records is written from the top folder, whether the file is there yet or not; a title stays a title.
  const wrong = [];
  for (const [args, line] of [
    [['task', 'paths', 'DH-1', 'notes.json'], 'hb task paths DH-1 docs/deep/notes.json'],
    [['task', 'paths', '--as', 'claude:me', 'DH-1', '--json', 'new.md', 'drafts/', '../a.md'], 'hb task paths --as claude:me DH-1 --json docs/deep/new.md docs/deep/drafts docs/a.md'],
    [['task', 'path-ownership', 'DH-1', 'notes.json', '--json'], 'hb task path-ownership DH-1 docs/deep/notes.json --json'],
    [['task', 'show', 'dh-1'], 'hb task show DH-1'],
    [['task', 'new', 'notes.json'], 'hb task new notes.json'],
    [['task', 'improvement', '--title', 'notes.json', '--body', 'notes.json'], `hb task improvement --title notes.json --body ${file}`],
    [['component', 'add', 'own', 'skills', '--local', '../own'], 'hb component add own skills --local docs/own'],
    [['component', 'add', 'own', 'skills', '--local=.'], 'hb component add own skills --local=docs/deep'],
  ]) {
    const said = hb(args, sub).stderr;
    if (!said.includes(`next: ${line} --project `)) wrong.push(`hb ${args.join(' ')}: ${said.trim()}`);
  }
  assert.deepEqual(wrong, []);
});
