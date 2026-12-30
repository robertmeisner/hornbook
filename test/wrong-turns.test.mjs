// DH-3065: a mistyped word, a missing or lower-case task id, a subfolder or an unknown component gets a short answer that
// names the right command, before anything is written.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, makeProject, refine, setup, task, writeJsonFile } from './backlog-helpers.mjs';
import { releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { builderIdentity } from '../src/build.mjs';
import { statePath, stateRel, workflowFile } from '../src/names.mjs';
import { install as activate, releasePath } from '../src/project.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { wrongTurn } from '../src/wrong-turns.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const { root, remote, project } = setup(2);
refine(project, 'DH-2', 'claude:coord', { dependencies: '[DH-1]' });
task(project, ['list']); // the first read fills the cache of the ledger, which is no write of a wrong turn
const sub = path.join(project, 'docs', 'deep');
fs.mkdirSync(sub, { recursive: true });
// The settings, two workflows and the record of what the release installed, so hb trusts the task script and answers through it.
function install(dir, more = {}) {
  writeJson(path.join(dir, 'hornbook.json'), { ...more, name: 'shop', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' }, components: Object.fromEntries(['core', 'mine'].map((id) => [id, { kind: 'skills', source: { type: 'local', path: './own' } }])) });
  const workflows = ['hornbook-task', 'hornbook-groom'].map((name) => workflowFile(dir, name, 'installed'));
  for (const file of workflows) writeFile(file, `name: ${path.basename(file, '.yaml')}\n`);
  const installed = [...walk(statePath(dir, 'bin')).map((f) => `${stateRel(dir, 'bin')}/${f}`), ...workflows.map((file) => path.relative(dir, file).split(path.sep).join('/'))];
  writeJson(statePath(dir, 'ledger.json'), { release: 'test', files: Object.fromEntries(installed.map((f) => [f, hashFile(path.join(dir, f))])), preexisting: {}, reused: {} });
}
install(project);
// A project on a sound release from before the tryout workflow, whose settings take every shipped workflow.
const older = makeProject().project;
const WORKFLOWS = { kind: 'workflows', source: { type: 'local', path: './own' } };
const settings = (workflows) => writeJson(path.join(older, 'hornbook.json'), { name: 'older', version: '1.0.0', agents: [], checks: 'none', components: workflows ? { workflows } : {} });
settings(WORKFLOWS);
const built = path.join(TEST_TMP, 'older-1.0.0');
fs.mkdirSync(built);
const facts = writeWorkflows(built, { 'hornbook-task': ['done'] });
writeJson(path.join(built, 'release.json'), { id: 'older-1.0.0', agents: [], skills: {}, plugins: [], tools: {}, lockFingerprint: writeLock(built, {}), ...facts, builder: builderIdentity(), content: releaseContent(built), archon: {} });
activate(older, built);
git(older, 'add', '-A');
git(older, 'commit', '-qm', 'Set up Hornbook');
git(older, 'push', '-q', 'origin', 'main');
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };

// Every file of the project and its refs: an answer to a wrong turn writes none of them.
const contents = (dir = project) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes(`${path.sep}.git`))
  .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => `${f} ${fs.readFileSync(f, 'base64')}`)
  .concat(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)'));

const hb = (args, cwd) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
const ROOT = new RegExp(`--project ["']?${fs.realpathSync(project).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}["']?`);
// What stops a right command here: this small project has no release.
const GATED = /^hb: run baseline has no active record/, GATED_DOCUMENT = /"outcome": "blocked",\s+"task": "DH-1",\s+"reason": "run baseline has no active record/;
// The words typed, what the answer names, the folder, and what each command in the answer (a group of the pattern) says
// when it is pasted back.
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
  // A mistyped dependency is recorded nowhere. An override lifts a gate, so hb names the only other one but prints no command for it.
  [['task', 'override', 'DH-2', '--dependency', 'dh-1', '--reason', 'r', '--as', 'claude:coord'], /run (hb task override DH-2 --dependency DH-1 --reason r --as claude:coord)$/, project, /^recorded dependency-override for DH-2$/],
  [['task', 'override', 'DH-2', '--dependency=DH-9', '--reason', 'DH-9', '--as', 'claude:coord'], /DH-9 is no dependency of DH-2, and nothing was recorded; DH-2 depends on DH-1$/],
  [['task', 'override', 'DH-1', '--dependency', 'DH-2', '--reason', 'r', '--as', 'claude:coord'], /DH-2 is no dependency of DH-1.*DH-1 has none/],
  [['task', 'claim', 'dh-2', '--on', 'dh-1', '--as', 'claude:coord'], /run (hb task claim DH-2 --on DH-1 --as claude:coord)$/, project, /DH-1 is at REFINING, and a task starts only on a reviewed one/],
  [['task', 'claim', 'DH-2', '--on', 'DH-9', '--as', 'claude:coord'], /DH-9 is no dependency of DH-2.*run (hb task claim DH-2 --on DH-1 --as claude:coord)$/, project, /DH-1 is at REFINING, and a task starts only on a reviewed one/],
  // A lesson names its task in an option, and its text can look like an id.
  [['task', 'lesson', 'dh-1', '--task', 'dh-1', '--as', 'claude:coord'], /run (hb task lesson dh-1 --task DH-1 --as claude:coord)$/, project, /DH-1/],
  // DH-3105: without a task a lesson is a new idea, and an empty --task, as from an unset variable, does not ask for one.
  [['task', 'lesson', 'Names stay short', '--task', '', '--as', 'claude:coord'], /--task is empty, and nothing was written.*run hb task lesson <text> --task <id>.*without --task/],
  [['task', 'lesson', 'Names stay short', '--task=', '--as', 'claude:coord'], /--task is empty, and nothing was written/],
  // The id as a plain word.
  [['run', 'hornbook-groom', 'dh-1'], /run (hb run hornbook-groom DH-1 --as <host>:<name>)$/, project, GATED],
  [['run', 'hornbook-groom', '--task', 'dh-1'], /run (hb run hornbook-groom --task DH-1 --as <host>:<name>)$/, project, GATED],
  [['run', 'hornbook-groom', 'dh-1', 'shorten', 'it'], /run the same command with DH-1 in place of dh-1$/],
  [['lane', 'prep', 'dh-1'], /run (hb lane prep DH-1)$/, project, GATED],
  [['lane', 'split', 'DH-2', 'dh-1', '--json'], /run (hb lane split DH-2 DH-1 --json)$/, project, GATED],
  // A mistyped word keeps every other word.
  [['--project', '../..', 'task', '--as', 'claude:me', 'shwo', 'DH-1', '--json'], /run (hb task --as claude:me show DH-1 --json --project \.\.\/\.\.);/, sub, /"id": "DH-1"/],
  [['task', 'shwo', 'DH-1', '--project', '../..', '--as', 'claude:me'], /run (hb task show DH-1 --as claude:me --project \.\.\/\.\.);/, sub, /^id: DH-1$/m],
  [['--project', '../..', 'lane', 'prp', '--as', 'claude:me', 'dh-1'], /run (hb --project \.\.\/\.\. lane prep --as claude:me DH-1)$/, sub, GATED],
  // Only the id is corrected, never the value of an option with the same text.
  [['task', 'answer', 'dh-1', '--question', '1', '--decision', 'dh-1', '--as', 'claude:coord'], /run (hb task answer DH-1 --question 1 --decision dh-1 --as claude:coord)$/, project, /DH-1 has no question 1/],
  [['run', 'hornbook-task', '--task=dh-1', '--branch', 'dh-1', '--as', 'claude:me'], /run (hb run hornbook-task --task=DH-1 --branch dh-1 --as claude:me)$/, project, GATED],
  [['deliver', '--admission', 'dh-1', 'dh-1', '--as', 'claude:me'], /run (hb deliver --admission dh-1 DH-1 --as claude:me)$/, project, GATED_DOCUMENT],
  // A digest confirms one weighing, and hb does not choose the task.
  [['deliver', 'dh-1', 'DH-2', '--digest', 'abc'], /a digest confirms the weighing of one task.*DH-1 and DH-2.*run (hb deliver <id> --digest <digest> --as <host>:<name>)$/, project, GATED_DOCUMENT],
  [['deliver', 'DH-1', 'DH-2', '--digest=abc', '--as', 'claude:me', '--json'], /run (hb deliver <id> --digest=<digest> --as claude:me --json)$/, project, GATED_DOCUMENT],
  // A build of nothing costs money, and one from a message alone always ends at its first gate, so only the form with a task is offered.
  [['run', 'hornbook-task'], /needs a task, and nothing was started; run (hb run hornbook-task --task <id> --as <host>:<name>)$/, project, GATED],
  [['run', 'hornbook-task', '--task', '', '--as', 'claude:me', '--branch', 'work'], /needs a task, and nothing was started; run (hb run hornbook-task --as claude:me --branch work --task <id>)$/, project, GATED],
  [['run', 'hornbook-task', 'fix the page'], GATED],
  [['run', 'hornbook-task', '--message-file', 'none.txt'], /cannot read --message-file none\.txt/],
  [['run', 'hornbook-task', '--preflight'], /no active harness in this project/],
  // A workflow this hb ships and the release of the project does not have yet.
  [['run', 'hornbook-tryout', '--task', 'DH-1', '--as', 'claude:me'], /no workflow 'hornbook-tryout' yet.*run (hb upgrade --bump patch --as claude:me),/, older, /local component not found/],
  // Settings without the workflows component get none from an upgrade, so hb run answers for itself.
  [['run', 'hornbook-tryout', '--task', 'DH-1', '--as', 'claude:me'], GATED],
];
// The words of a printed command, each <...> filled in.
const FILL = { '<id>': 'DH-1', '<host>:<name>': 'claude:coord', '<digest>': 'a'.repeat(64) };
const pasted = (command) => command.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g).slice(1)
  .map((word) => Object.entries(FILL).reduce((w, [blank, value]) => w.replace(blank, value), word.replace(/["']/g, '')));

test('each wrong turn is answered in at most two lines with the right command, and the project stays as it was', () => {
  const wrong = [];
  // A record shows in the remote before it shows here.
  const state = () => [...contents(), ...contents(older), git(remote, 'for-each-ref')].join('\n');
  for (const [args, names, cwd = project, then] of TURNS) {
    const before = state();
    const r = hb(args, cwd);
    const said = (r.stdout + r.stderr).trimEnd(), lines = said.split(/\r?\n/), where = `hb ${args.join(' ')}${cwd === sub ? ' in a subfolder' : ''}`;
    if (r.status === 0) wrong.push(`${where}: exits 0`);
    if (lines.length > 2) wrong.push(`${where}: ${lines.length} lines`);
    if (/undefined/.test(said)) wrong.push(`${where}: says undefined`);
    if (!names.test(said)) wrong.push(`${where}: does not name ${names}: ${lines.slice(0, 2).join(' / ').slice(0, 300)}`);
    if (state() !== before) wrong.push(`${where}: changed the project`);
    for (const command of then ? names.exec(said)?.slice(1) ?? [] : []) {
      const back = hb(pasted(command), cwd);
      if (!then.test((back.stdout + back.stderr).trimEnd())) wrong.push(`${where}: ${command} pasted back says ${(back.stdout + back.stderr).slice(0, 300)}`);
      // What the right command recorded is fetched here, not by the next wrong turn.
      git(project, 'fetch', '-q', 'origin', '+refs/heads/hb/backlog:refs/hb/fetched/origin/hb/backlog');
    }
  }
  assert.deepEqual(wrong, []);
});

// The rename notice is longer than the two lines of a wrong turn, and none of those answers may stand in its place (DH-3085).
test('a renamed workflow gets its new name, also without a message or with a plain id in the wrong case', () => {
  for (const [args, now] of [[['harness-task'], 'hornbook-task'], [['harness-groom', 'dh-1'], 'hornbook-groom']]) {
    const r = hb(['run', ...args], project);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.startsWith(`hb: Workflow ${args[0]} was renamed. Run hb run ${now} with the same arguments.`), r.stderr);
  }
});

// Each other cause of the missing workflow has an answer of its own, which hb upgrade would hide (DH-3085).
test('hb names an upgrade for a missing workflow only on a sound release without it', () => {
  const says = (workflow) => (wrongTurn({ project: older, cmd: 'run', args: [workflow], opts: { task: 'DH-1' }, typed: ['run', workflow, '--task', 'DH-1'], tokens: [] }) ?? []).join(' ');
  const upgrade = /run hb upgrade/, wrong = [];
  const release = releasePath(older, 'older-1.0.0'), installed = workflowFile(older, 'hornbook-task', 'installed');
  for (const [why, file, change, workflow = 'hornbook-tryout'] of [
    ['settings without the workflows component', path.join(older, 'hornbook.json'), () => settings()],
    ['settings with the component switched off', path.join(older, 'hornbook.json'), () => settings({ ...WORKFLOWS, enabled: false })],
    ['settings that choose their workflows', path.join(older, 'hornbook.json'), () => settings({ ...WORKFLOWS, include: ['hornbook-task'] })],
    ['a changed file of the release', workflowFile(release, 'hornbook-task'), (f) => fs.appendFileSync(f, '# edited\n')],
    ['a release record that is no JSON', path.join(release, 'release.json'), (f) => fs.writeFileSync(f, 'not JSON\n')],
    ['a workflow only the installed copy lacks', installed, (f) => fs.rmSync(f), 'hornbook-task'],
  ]) {
    const kept = fs.readFileSync(file);
    assert.match(says('hornbook-tryout'), upgrade, `before: ${why}`);
    change(file);
    if (upgrade.test(says(workflow))) wrong.push(why);
    fs.writeFileSync(file, kept);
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

test('a command that needs no project works in a subfolder', () => {
  // An address hb does not take is refused before any page opens or any remote is read.
  for (const args of [['store', 'verify'], ['probe', '--list'], ['shape'], ['doctor', '--pointer'], ['ui', '--remote', 'http://git.example/shop.git']]) {
    const r = hb(args, sub);
    assert.doesNotMatch(r.stderr, /lies inside the project/, args.join(' '));
    if (args[0] !== 'ui') assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  }
  // The words of the task commands are read above the folder (DH-3085).
  for (const args of [['task', '--help'], ['task', 'help'], ['task', 'override', '--help']]) {
    const r = hb(args, sub);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, /override <id> --dependency D/);
  }
  // Each of these reaches its own check of what was typed; port 0 stops the page look before any browser starts.
  for (const [args, own] of [[['ui', 'inspect', '/', '--port', '0'], /usage: hb ui inspect/], [['ablate', 'report'], /ablate report needs --full/],
    [['bench-replay', 'report', '--work', 'none'], /bench-replay report: .* holds no cards folder/]]) assert.match(hb(args, sub).stderr, own);
});

// A path in the command counts from the folder it is typed in, and hb cannot tell one from a title: it changes no word.
test('in a subfolder hb names the top folder and repeats no word of the command', () => {
  fs.mkdirSync(path.join(sub, 'web'));
  writeFile(path.join(sub, 'notes.json'), '{}\n');
  const top = fs.realpathSync(project), wrong = [];
  for (const args of [['doctor'], ['init'], ['task', 'paths', 'DH-1', 'notes.json'], ['task', 'answer', 'DH-2', '--question', '1', '--decision', 'web'], ['task', 'new', 'dh-1'], ['task', 'pause', 'DH-1', '--reason', '--help'],
    ['task', 'direct', 'DH-7', '--repo', '../../../sibling'], ['deliver', 'dh-1', 'dh-2'], ['component', 'add', 'own', 'skills', '--local', '../own']]) {
    const before = contents(), r = hb(args, sub), where = `hb ${args.join(' ')}`;
    const own = args[0] === 'init' ? '. For a project of its own in this folder, add --project . instead' : '';
    const said = `hb: this folder lies inside the project ${top}; hb works from its top folder, and nothing was read or written\nnext: run cd ${shellArg(top)}, then the same command again; a file or folder in it then counts from there${own}\n`;
    if (r.status !== 1 || r.stdout + r.stderr !== said) wrong.push(`${where}: ${r.status} ${r.stdout}${r.stderr}`);
    if (contents().join('\n') !== before.join('\n')) wrong.push(`${where}: changed the project`);
  }
  assert.deepEqual(wrong, []);
});

// Without a word in the wrong case each of these says only that there is no such task.
test('every hb task command that finds no task under an id names the one the project writes', () => {
  const as = ['--as', 'claude:coord'], wrong = [];
  for (const args of [['paths', 'dh-1', 'a.md', ...as], ['path-ownership', 'dh-1', 'a.md'], ['next-step', 'dh-1', ...as], ['goal-fit', 'dh-1', 'yes', 'G6', ...as], ['lesson', 'a lesson', '--task', 'dh-1', ...as],
    ['history', '--task', 'dh-1'], ['direct', '--preflight', 'dh-1', ...as], ['landed', 'dh-1', '--on', 'main', '--commit', git(project, 'rev-parse', 'origin/main'), '--channel', 'chat', ...as], ['land-yes', `dh-1@${'a'.repeat(40)}`, ...as]]) {
    const r = hb(['task', ...args], project);
    if (r.status === 0 || !/this project writes (it|the task id) DH-1\b/.test(r.stdout + r.stderr)) wrong.push(`hb task ${args.join(' ')}: ${r.status} ${r.stdout}${r.stderr}`);
  }
  assert.deepEqual(wrong, []);
  // No task under the id in any letters: nothing to correct.
  assert.doesNotMatch(hb(['task', 'history', '--task', 'dh-99'], project).stderr, /this project writes/);
});
