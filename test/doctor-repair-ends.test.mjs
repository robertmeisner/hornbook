// DH-3080: following hb doctor ends in "nothing needs repair". Every row takes the step hb doctor prints, runs it as
// printed and reads the verdict again. One real project with a bare remote is set up once and copied for each row.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { runSetupCommands } from './setup-shell.mjs';
import { applyProject } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import { shortDoctorLines } from '../src/doctor-short.mjs';
import { doctor } from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import { install } from '../src/project.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'hb-home');
const HB = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const part = (name) => ({ kind: name, source: { type: 'local', path: fileURLToPath(new URL(`../components/${name}`, import.meta.url)) } });
const HEALTHY = /^hb doctor: release \S+ is active; nothing needs repair$/;

// Everything outside the project is in order, so only the project's own state is read.
const probe = {
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }),
  plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }], codexTrusted: () => true, claudeHook: () => ({ exe: 'rtk', bare: true, version: '1' }),
  local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
};
const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [], load: () => ({ load15: 0, cores: 8 }), gitObjects: {} };
const says = (dir) => shortDoctorLines(doctor(dir, { probe, external }));
const hb = (dir, ...args) => {
  const r = spawnSync(process.execPath, [HB, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  return { ...r, text: `${r.stdout}\n${r.stderr}` };
};

// The commands of the last step: "...: run <command>, then <command>", or a line that starts with an hb command.
function printed(lines) {
  const line = lines.filter((l) => l.startsWith('next: ')).at(-1).slice('next: '.length).split('; then hb doctor again')[0];
  if (!line.includes(': run ')) return [/^hb (?:apply --force|activate \S+)/.exec(line)?.[0] ?? assert.fail(`no command in: ${line}`)];
  return line.slice(line.indexOf(': run ') + ': run '.length).split(', then ');
}

// Runs them as printed. An hb command that lists git commands is followed by those.
function run(dir, commands) {
  for (const command of commands) {
    const own = /^hb (.+?)(?: and the git add commands it lists)?$/.exec(command);
    if (!own) { runSetupCommands(dir, [command]); continue; }
    const r = hb(dir, ...own[1].split(' '));
    assert.equal(r.status, 0, `${command}: ${r.text}`);
    if (command !== `hb ${own[1]}`) runSetupCommands(dir, r.text.split(/\r?\n/).filter((l) => /^ {2}git (add|rm) /.test(l)).map((l) => l.trim()));
  }
  return commands.join('\n');
}
// `lines` are what hb doctor said, when a row has read them already.
const follow = (dir, lines = says(dir)) => run(dir, printed(lines));
function healthy(dir, why) {
  const lines = says(dir);
  assert.match(lines[0], HEALTHY, `${why}\n${lines.join('\n')}`);
}

async function fresh(name, { without = [], save = true } = {}) {
  const root = path.join(TEST_TMP, name), dir = path.join(root, 'p');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(root, 'clone', '-q', 'origin.git', 'p');
  for (const [key, value] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['maintenance.auto', 'false']]) git(dir, 'config', key, value);
  const components = { policy: part('policy'), backlog: part('backlog') };
  for (const id of without) delete components[id];
  writeJson(path.join(dir, 'hornbook.json'), { name: 'shop', version: '1.0.0', agents: ['claude'], checks: 'none', archon: { provider: 'claude', model: 'test', effort: 'low' }, components });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'the project before Hornbook');
  git(dir, 'push', '-q', 'origin', 'main');
  const { setup } = await applyProject(dir, { actor: 'claude:coord' });
  if (save) {
    runSetupCommands(dir, setup.commands);
    git(dir, 'commit', '-qm', 'Set up Hornbook');
    git(dir, 'push', '-q', 'origin', 'main');
  }
  return dir;
}

let saved, unsaved, copies = 0;
async function project({ save = true } = {}) {
  const from = path.dirname(save ? await (saved ??= fresh('saved')) : await (unsaved ??= fresh('unsaved', { save: false })));
  const root = path.join(TEST_TMP, `copy-${++copies}`), dir = path.join(root, 'p');
  fs.cpSync(from, root, { recursive: true });
  git(dir, 'remote', 'set-url', 'origin', path.join(root, 'origin.git'));
  return dir;
}
const releaseDir = (dir) => statePath(dir, 'releases', 'shop-1.0.0');
const RELEASE = '.hornbook/releases/shop-1.0.0';

test('after hb apply --force the setup is named as not saved, then as not pushed, and then nothing needs repair', async () => {
  const dir = await project();
  healthy(dir, 'the project starts in order');
  fs.appendFileSync(path.join(dir, '.claude/skills/hb-guide/SKILL.md'), 'edited\n');
  assert.equal(follow(dir), 'hb apply --force');
  let lines = says(dir);
  assert.match(lines[0], /the setup is not saved yet/);
  const [add, commit, push, ...more] = printed(lines);
  assert.match(add, /^git add .*\.hornbook\/active\.json/, 'the step names the file');
  assert.match(commit, /^git commit /);
  assert.equal(push, 'git push origin main');
  assert.deepEqual(more, []);
  run(dir, [add]);
  assert.deepEqual(printed(says(dir)), [commit, push], 'what is staged is not asked for again');
  run(dir, [commit]);
  lines = says(dir);
  assert.match(lines[0], /the setup is not pushed yet/);
  assert.deepEqual(printed(lines), [push]);
  // Someone else pushed meanwhile, without touching the setup.
  const other = path.join(path.dirname(dir), 'other');
  git(path.dirname(dir), 'clone', '-q', path.join(path.dirname(dir), 'origin.git'), other);
  git(other, '-c', 'user.name=o', '-c', 'user.email=o@example.com', 'commit', '-q', '--allow-empty', '-m', 'other work');
  git(other, 'push', '-q', 'origin', 'main');
  git(dir, 'fetch', '-q', 'origin');
  follow(dir);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), git(path.join(path.dirname(dir), 'origin.git'), 'rev-parse', 'main'));
  healthy(dir, 'after the push');
});

test('after hb activate finished an interrupted activation the saved setup ends the state', async () => {
  for (const [components, step] of [
    [{}, /^git add .*shop-1\.0\.1.*\ngit rm .*shop-1\.0\.0/],
    // More files than a line should hold: the command that lists them stands in their place.
    [{ delivery: { ...part('delivery'), kind: 'skills' } }, /^hb activate shop-1\.0\.1 and the git add commands it lists\ngit commit /],
  ]) {
    const dir = await project(), manifest = path.join(dir, 'hornbook.json'), old = readJson(manifest);
    writeJson(manifest, { ...old, version: '1.0.1', components: { ...old.components, ...components } });
    const built = await buildRelease(dir);
    install(dir, built.dir, { activateNow: false });
    writeJson(statePath(dir, 'pending.json'), { target: 'shop-1.0.1', from: 'shop-1.0.0', action: 'activate', files: {} });
    assert.equal(follow(dir), 'hb activate shop-1.0.1');
    const lines = says(dir);
    assert.match(lines[0], /release shop-1\.0\.1 is active; the setup is not saved yet/);
    assert.match(follow(dir, lines), step);
    healthy(dir, 'after the setup was saved and pushed');
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.equal(git(dir, 'ls-files', RELEASE), '', 'the older release folder is out of Git');
  }
});

test('one step repairs a damaged release: changed in the folder only, staged, committed and pushed', async () => {
  const wrong = [];
  for (const state of ['folder', 'staged', 'committed', 'pushed']) {
    const dir = await project();
    fs.appendFileSync(path.join(releaseDir(dir), 'policy.md'), 'damage\n');
    fs.rmSync(path.join(releaseDir(dir), 'bin/task.mjs'));
    if (state !== 'folder') git(dir, 'add', '-u');
    if (['committed', 'pushed'].includes(state)) git(dir, 'commit', '-qm', 'damage');
    if (state === 'pushed') git(dir, 'push', '-q', 'origin', 'main');
    const lines = says(dir);
    assert.match(lines[0], /the active release is damaged/, state);
    const step = follow(dir, lines), [verdict] = says(dir);
    const tip = git(path.join(path.dirname(dir), 'origin.git'), 'show', `main:${RELEASE}/policy.md`);
    if (!HEALTHY.test(verdict) || git(dir, 'status', '--porcelain') || tip.includes('damage')) wrong.push(`${state}: ${step}\n${verdict}`);
  }
  assert.deepEqual(wrong, []);
});

// Neither the content hash nor the ledger covers these files, so only the saved copy shows the damage.
test('a changed file that hb run does not check is restored from the saved copy, never named as setup to save', async () => {
  const wrong = [];
  for (const [name, file, damage, state] of [
    ['a changed lock', 'harness.lock.json', (f) => fs.writeFileSync(f, 'zzz\n'), 'folder'],
    ['a deleted lock', 'harness.lock.json', (f) => fs.rmSync(f), 'committed'],
    ['an altered record that is valid JSON', 'release.json', (f) => writeJson(f, { ...readJson(f), archon: {} }), 'staged'],
    ['a changed guide', 'skills/hb-guide/guide.md', (f) => fs.appendFileSync(f, 'edited\n'), 'committed'],
    ['a file added to the guide', 'skills/hb-guide/notes.md', (f) => fs.writeFileSync(f, 'mine\n'), 'folder'],
  ]) {
    const dir = await project(), saved = git(dir, 'rev-parse', `HEAD:${RELEASE}`);
    damage(path.join(releaseDir(dir), file));
    if (state !== 'folder') git(dir, 'add', '-u');
    if (state === 'committed') git(dir, 'commit', '-qm', 'damage');
    const lines = says(dir);
    if (!/the active release is damaged/.test(lines[0])) { wrong.push(`${name}: ${lines[0]}\n${lines.at(-1)}`); continue; }
    follow(dir, lines);
    healthy(dir, name);
    assert.equal(git(dir, 'status', '--porcelain'), '', name);
    assert.equal(git(path.join(path.dirname(dir), 'origin.git'), 'rev-parse', `main:${RELEASE}`), saved, name);
  }
  assert.deepEqual(wrong, []);
});

test('a release folder that hb doctor put back ends healthy, also in a project that saved a copy built again', async () => {
  const dir = await project(), record = path.join(releaseDir(dir), 'release.json');
  fs.rmSync(releaseDir(dir), { recursive: true });
  hb(dir, 'doctor');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'the copy is the saved one');
  healthy(dir, 'the saved copy is back');
  // A release built again has no cost estimate; an older hb left such a copy, and the project saved it.
  const { estimate, ...built } = readJson(record);
  assert.ok(estimate);
  writeJson(record, built);
  git(dir, 'add', '-f', RELEASE); git(dir, 'commit', '-qm', 'built again'); git(dir, 'push', '-q', 'origin', 'main');
  healthy(dir, 'the project saved the new copy');
});

test('a file added to the release folder is named with the step that removes it, in Git or not', async () => {
  for (const state of ['folder', 'committed']) {
    const dir = await project();
    writeFile(path.join(releaseDir(dir), 'skills/my notes.txt'), 'mine\n');
    if (state === 'committed') { git(dir, 'add', '-f', RELEASE); git(dir, 'commit', '-qm', 'notes'); }
    const lines = says(dir);
    assert.match(lines[0], /the active release is damaged/);
    assert.ok(lines.some((l) => l.startsWith('next: ') && l.includes('skills/my notes.txt') && /remove/.test(l)), lines.join('\n'));
    follow(dir, lines);
    assert.equal(fs.existsSync(path.join(releaseDir(dir), 'skills/my notes.txt')), false, state);
    healthy(dir, state);
  }
});

test('before the first commit of the setup the step for a damaged release works without a committed copy', async () => {
  let before;
  for (const state of ['folder', 'staged']) {
    const dir = await project({ save: false });
    before ??= says(dir)[0];
    writeFile(path.join(releaseDir(dir), 'notes.txt'), 'mine\n');
    fs.appendFileSync(path.join(releaseDir(dir), 'policy.md'), 'damage\n');
    if (state === 'staged') git(dir, 'add', '-f', RELEASE);
    const lines = says(dir);
    assert.match(lines[0], /the active release is damaged/, state);
    const step = lines.find((line) => line.startsWith('next: ') && line.includes(RELEASE));
    assert.match(step, /keep .*restore .*original .*move .*aside.*then hb doctor again/i);
    assert.doesNotMatch(step, /git clean|git rm/);
    const aside = path.join(path.dirname(dir), 'aside');
    fs.renameSync(releaseDir(dir), aside);
    hb(dir, 'doctor');
    assert.equal(fs.readFileSync(path.join(aside, 'notes.txt'), 'utf8'), 'mine\n');
    assert.equal(says(dir)[0], before, `${state}: the project reads as before the damage`);
    assert.equal(fs.existsSync(path.join(releaseDir(dir), 'notes.txt')), false);
  }
  assert.match(before, /release shop-1\.0\.0 is active; the setup is not saved yet/);
});

test('hb doctor calls a release damaged whenever hb run refuses it: a record that is no JSON, a changed licence list', async () => {
  const REFUSED = /release shop-1\.0\.0 (?:is not whole, and a file in it was changed|differs from the baseline ledger)/;
  for (const [name, damage] of [
    ['a record that is no JSON', (dir) => fs.writeFileSync(path.join(releaseDir(dir), 'release.json'), 'not JSON\n')],
    ['a changed licence list', (dir) => fs.appendFileSync(path.join(releaseDir(dir), 'LICENSES.md'), 'edited\n')],
  ]) {
    const dir = await project();
    const refused = () => REFUSED.test(hb(dir, 'run', 'hornbook-task', 'work', '--as', 'claude:coord').text);
    damage(dir);
    assert.equal(refused(), true, `hb run refuses ${name}`);
    const all = hb(dir, 'doctor');
    assert.match(all.stdout.split('\n')[0], /^hb doctor: .*the active release is damaged/, `${name}: ${all.text}`);
    follow(dir);
    healthy(dir, name);
    assert.equal(refused(), false, `hb run takes the release after the step for ${name}`);
  }
});

test('a saved and pushed project without the backlog component needs no repair', async () => {
  const dir = await fresh('no-backlog', { without: ['backlog'] });
  healthy(dir, 'saved and pushed');
  // An activation that is not saved is still named there.
  fs.appendFileSync(path.join(dir, '.claude/skills/hb-guide/SKILL.md'), 'edited\n');
  follow(dir);
  const lines = says(dir);
  assert.match(lines[0], /the setup is not saved yet/);
  follow(dir, lines);
  healthy(dir, 'saved and pushed again');
});

test('a clone with too short a history says so and names the command that fetches the rest', async () => {
  const from = await project(), root = path.dirname(from), dir = path.join(root, 'short');
  git(from, 'commit', '-q', '--allow-empty', '-m', 'later work');
  git(from, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', '--depth', '1', pathToFileURL(path.join(root, 'origin.git')).href, dir);
  const lines = says(dir);
  assert.match(lines[0], /only part of the history/);
  assert.match(follow(dir, lines), /^git fetch --unshallow origin /);
  healthy(dir, 'after the fetch');
});
