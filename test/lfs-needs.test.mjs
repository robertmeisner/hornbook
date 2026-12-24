// DH-2912: "lfs": { "needs": [...] } names the Git LFS files a project's checks read, and the setup of a built release
// fills just those from the local store. The repository uses the machine's git-lfs with its filter in the repository's own
// config, the machine's global and system Git config are shut out, and origin does not exist, so nothing can be fetched.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { buildRelease } from '../src/build.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { initProject } from '../src/edit.mjs';
import { SETUP_VIEW } from '../src/ui-setup.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
const emptyConfig = path.join(TEST_TMP, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.GIT_LFS_SKIP_SMUDGE;

const LFS = { skip: spawnSync('git', ['lfs', 'version'], { windowsHide: true }).status === 0 ? false : 'Git LFS is not installed' };
const SHARED = '.archon/workflows/hornbook/.shared';
const POINTER = 'version https://git-lfs.github.com/spec/v1\n';
// What a run and a host check of a pointers release have in their environment.
const RUN_ENV = { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' };
const git = (cwd, args, env = process.env) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const write = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

// Of these five, 'clips/a.mp4' and the pattern 'clips/checks/*.mp4', which reaches the subfolder, name two.
const MEDIA = ['top.mp4', 'clips/a.mp4', 'clips/b.mp4', 'clips/checks/sub/c[1].mp4', 'clips/d.mp4'];
const NEEDS = ['clips/a.mp4', 'clips/checks/*.mp4'];
const NAMED = ['clips/a.mp4', 'clips/checks/sub/c[1].mp4'];
// The project's own setup writes what it sees of the first clip to the file SETUP_RAN names.
const OWN_SETUP = ['node', '-e', "const fs = require('fs'); fs.writeFileSync(process.env.SETUP_RAN, fs.readFileSync('clips/a.mp4'))"];

let n = 0;
const fresh = (name) => path.join(TEST_TMP, `${name}-${++n}`);
// The settings of a project over the components of this checkout, as the other release tests build them.
const components = (id) => path.resolve(import.meta.dirname, '../components', id);
const project = (skills, extra) => ({
  name: 'lfs-needs', version: '1.0.0', agents: ['claude'],
  archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
    'read-guard': { kind: 'plugin', source: { type: 'local', path: components('hb-read-guard') } },
    skills: skillsComponent(skills),
    workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-task'] },
  },
  ...extra,
});
// One release per settings, built once and shared by the cases; `profile` puts the settings in a profile the project extends.
const releases = {};
const release = (extra, { profile = false } = {}) => (releases[JSON.stringify([extra, profile])] ??= (async () => {
  const dir = fresh('build'), base = profile ? path.join(dir, 'profile') : dir, settings = project(path.join(base, 'skills'), extra);
  if (profile) writeJson(path.join(base, 'hornbook.json'), settings);
  writeJson(path.join(dir, 'hornbook.json'), profile ? { name: 'lfs-needs', version: '1.0.0', extends: './profile' } : settings);
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
})());
const sharedOf = (rel) => path.join(rel, 'archon/hornbook/.shared');

// One repository with the five media files in Git LFS; every case commits on top of it in a worktree of its own.
let main;
function repository() {
  if (main) return main;
  main = path.join(TEST_TMP, 'media');
  git(TEST_TMP, ['init', '-q', '-b', 'main', main]);
  git(main, ['config', 'user.email', 'test@example.com']);
  git(main, ['config', 'user.name', 'test']);
  git(main, ['lfs', 'install', '--local']);
  git(main, ['remote', 'add', 'origin', path.join(TEST_TMP, 'missing-remote')]);
  write(main, '.gitattributes', '*.mp4 filter=lfs diff=lfs merge=lfs -text\n* -text\n');
  write(main, 'clips/notes.txt', 'no media\n');
  for (const file of MEDIA) write(main, file, `the clip ${file}\n`);
  git(main, ['add', '.']);
  git(main, ['commit', '-qm', 'media']);
  return main;
}
function worktree(at) {
  const dir = fresh('run');
  git(repository(), ['worktree', 'add', '-q', '--detach', dir, at], RUN_ENV);
  return dir;
}
// A commit over `parent` that holds `files` and, with `rel`, the release's shared folder; the project's settings are `lfs` alone.
function commit(parent, { rel, lfs, files = {} }) {
  const dir = worktree(parent);
  if (rel) fs.cpSync(sharedOf(rel), path.join(dir, SHARED), { recursive: true });
  writeJson(path.join(dir, 'hornbook.json'), { name: 'lfs-needs', ...(lfs && { lfs }) });
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'project']);
  return git(dir, ['rev-parse', 'HEAD']).trim();
}
// Runs the release's setup command as the checks gate does; `ran` is what the project's own setup wrote, null when it did not run.
function setup(dir) {
  const [command, ...args] = readJson(path.join(dir, SHARED, 'check-setup.json'));
  const file = fresh('ran');
  const r = spawnSync(command, args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...RUN_ENV, SETUP_RAN: file } });
  return { status: r.status, text: `${r.stdout}${r.stderr}`, ran: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
}
const filled = (dir, files = MEDIA) => files.filter((f) => !read(dir, f).startsWith(POINTER));
const place = (dir, file) => spawnSync(process.execPath, [`${SHARED}/lfs-needs.mjs`, 'path', file], { cwd: dir, encoding: 'utf8', windowsHide: true, env: RUN_ENV });

test('a run holds only the named clips, and the setup of the project runs after them', LFS, async () => {
  const lfs = { needs: NEEDS };
  const rel = await release({ lfs, checkSetup: OWN_SETUP });
  assert.deepEqual(readJson(path.join(sharedOf(rel), 'lfs.json')), { runs: 'pointers', needs: NEEDS });
  const dir = worktree(commit('main', { rel, lfs }));
  assert.deepEqual(filled(dir), [], 'a run starts with pointers');
  const r = setup(dir);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(filled(dir), NAMED);
  for (const file of NAMED) assert.equal(read(dir, file), `the clip ${file}\n`);
  assert.equal(git(dir, ['status', '--porcelain']), '');
  assert.equal(r.ran, 'the clip clips/a.mp4\n', 'the setup of the project saw the filled clip');
});

test('an empty list fills nothing, and a failing setup of the project fails the whole setup', LFS, async () => {
  const lfs = { needs: [] };
  const empty = worktree(commit('main', { rel: await release({ lfs }), lfs }));
  const r = setup(empty);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(filled(empty), []);
  const failing = setup(worktree(commit('main', { rel: await release({ lfs, checkSetup: ['node', '-e', 'process.exit(3)'] }), lfs })));
  assert.equal(failing.status, 3, failing.text);
});

test('a wrong name, a missing content and a malformed list each stop the setup with a sentence that names them', LFS, async () => {
  const rel = await release({ lfs: { needs: NEEDS }, checkSetup: OWN_SETUP });
  const absent = `${POINTER}oid sha256:${'0'.repeat(64)}\nsize 3000\n`;
  for (const [needs, names, others = []] of [
    [['clips/a.mp4', 'clips/notes.txt', 'video/*.mov'], ['clips/notes.txt', 'video/*.mov'], ['clips/a.mp4']],
    [['clips/a.mp4', 'clips/absent.mp4'], ['clips/absent.mp4', 'git lfs pull'], ['clips/a.mp4']],
    ['clips/a.mp4', ['lfs.needs']],
    [[''], ['lfs.needs']],
  ]) {
    const r = setup(worktree(commit('main', { rel, lfs: { needs }, files: { 'clips/absent.mp4': absent } })));
    assert.equal(r.status, 1, r.text);
    for (const name of names) assert.ok(r.text.includes(name), `${name}: ${r.text}`);
    for (const name of others) assert.ok(!r.text.includes(name), `${name}: ${r.text}`);
    assert.doesNotMatch(r.text, /node:internal/, 'no stack trace around the message');
    assert.equal(r.ran, null, 'the setup of the project does not run');
  }
});

test('the build refuses a malformed list, and the list together with content', async () => {
  await assert.rejects(release({ lfs: { needs: ['a.mp4'], runs: 'content' } }), /lfs\.needs .*"runs": "content"/);
  for (const needs of ['a.mp4', [''], [3], null]) await assert.rejects(release({ lfs: { needs } }), /lfs\.needs must be/);
});

test('the list belongs to the commit: a later commit names its new clip while the release still holds the old list', LFS, async () => {
  const rel = await release({ lfs: { needs: NEEDS } });
  const first = commit('main', { rel, lfs: { needs: NEEDS } });
  const later = commit(first, { lfs: { needs: ['clips/new.mp4'] }, files: { 'clips/new.mp4': 'a new clip\n' } });
  const dir = worktree(later);
  const r = setup(dir);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(filled(dir, [...MEDIA, 'clips/new.mp4']), ['clips/new.mp4']);
  assert.equal(git(dir, ['status', '--porcelain']), '');
});

test('a project without a list of its own gets the one of its profile', LFS, async () => {
  const rel = await release({ lfs: { needs: ['top.mp4'] } }, { profile: true });
  const dir = worktree(commit('main', { rel }));
  const r = setup(dir);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(filled(dir), ['top.mp4']);
});

test('one command prints the place of a clip in the shared store, and the work folder keeps its pointer', LFS, async () => {
  const lfs = { needs: ['clips/a.mp4'] };
  const rel = await release({ lfs });
  const dir = worktree(commit('main', { rel, lfs, files: { 'clips/absent.mp4': `${POINTER}oid sha256:${'0'.repeat(64)}\nsize 3000\n` } }));
  for (const file of ['clips/b.mp4', 'clips/checks/sub/c[1].mp4']) {
    const r = place(dir, file);
    assert.equal(r.status, 0, r.stderr);
    const at = r.stdout.trimEnd();
    assert.ok(path.isAbsolute(at), at);
    assert.equal(fs.readFileSync(at, 'utf8'), `the clip ${file}\n`);
  }
  assert.deepEqual(filled(dir), [], 'every file is still a pointer');
  // A clip a step has made anew is not the one in the store: the command names the file itself.
  write(dir, 'clips/d.mp4', 'a clip made anew\n');
  assert.equal(fs.readFileSync(place(dir, 'clips/d.mp4').stdout.trimEnd(), 'utf8'), 'a clip made anew\n');
  for (const [file, why] of [['clips/notes.txt', 'is not a file in Git LFS'], ['clips/none.mp4', 'is not a file in Git LFS'], ['clips', 'is not a file in Git LFS'], ['clips/absent.mp4', 'git lfs pull']]) {
    const r = place(dir, file);
    assert.equal(r.status, 1, file);
    assert.equal(r.stdout, '', file);
    assert.ok(r.stderr.includes(file) && r.stderr.includes(why), r.stderr);
  }
});

const lines = (rel) => fs.readFileSync(path.join(rel, 'policy.md'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('- Git LFS pointers:'));

test('the sentence for agents names the command in a release with the list', async () => {
  const found = lines(await release({ lfs: { needs: [] } }));
  assert.equal(found.length, 1);
  assert.ok(found[0].includes(`node ${SHARED}/lfs-needs.mjs path <file>`), found[0]);
  assert.match(found[0], /never write there/);
});

test('a project without the list keeps its setup command, its LFS setting and its sentence for agents', async () => {
  const before = '- Git LFS pointers: in run worktrees each Git LFS file is a pointer text starting `version https://git-lfs.github.com/spec/v1`. The project checkSetup command, if any, fills only the files it names and only when checks run. Before viewing, judging, hashing or comparing an LFS file, fill just the files you need with `git lfs checkout <path>`, report a missing object rather than judging the pointer, and never treat a pointer as the file.';
  for (const [extra, setting, sentence] of [[{}, null, []], [{ lfs: { runs: 'pointers' } }, { runs: 'pointers' }, [before]]]) {
    for (const own of [null, OWN_SETUP]) {
      const rel = await release({ ...extra, ...(own && { checkSetup: own }) });
      assert.deepEqual(readJson(path.join(sharedOf(rel), 'check-setup.json'), null), own);
      assert.deepEqual(readJson(path.join(sharedOf(rel), 'lfs.json'), null), setting);
      assert.deepEqual(lines(rel), sentence);
    }
  }
});

// The files carry the attribute alone, so neither this case nor the doctor's needs git-lfs.
function plain(files) {
  const dir = fresh('project');
  git(TEST_TMP, ['init', '-q', '-b', 'main', dir]);
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git(dir, ['add', '-A']);
  return dir;
}
const STORED = { '.gitattributes': '*.mp4 filter=lfs diff=lfs merge=lfs -text\n', 'a.mp4': `${POINTER}oid sha256:${'0'.repeat(64)}\nsize 3000\n` };
async function printed(stream, act) {
  const out = [], keep = console[stream];
  console[stream] = (...a) => out.push(a.join(' '));
  try { await act(); } finally { console[stream] = keep; }
  return out;
}

test('a new project with Git LFS files starts with the empty list and one line that says what it means', async () => {
  const media = plain(STORED), other = plain({ 'README.md': '# p\n' });
  const result = initProject(media, { probe: () => ({}) });
  assert.deepEqual(readJson(path.join(media, 'hornbook.json')).lfs, { needs: [] });
  assert.match(result.lfsNote, /lfs\.needs/);
  assert.ok(!result.lfsNote.includes('\n'), result.lfsNote);
  const without = initProject(other, { probe: () => ({}) });
  assert.ok(!('lfs' in readJson(path.join(other, 'hornbook.json'))));
  assert.ok(!without.lfsNote);
  // hb apply creates the settings the same way; it then stops, because this repository has no origin.
  const applied = plain(STORED);
  const said = await printed('error', () => assert.rejects(applyProject(applied, { actor: 'claude:setup' }), /no origin remote/));
  assert.deepEqual(readJson(path.join(applied, 'hornbook.json')).lfs, { needs: [] });
  assert.deepEqual(said.filter((l) => l.includes('lfs.needs')), [result.lfsNote]);
});

test('Setup shows the named files beside "left as pointers", and says when the list is empty', async () => {
  const shown = async (lfs) => {
    const setup = { doctor: async () => ({}), release: () => ({ version: '1.0.0' }), manifest: () => ({ lfs }), settings: () => ({}), task: async () => ({}), profiles: () => null, journal: () => '', env: {} };
    const html = await SETUP_VIEW.route({ project: { key: 'one', name: 'one', dir: path.join(TEST_TMP, 'no-project'), release: 'rel-1', ledger: 'f'.repeat(40) }, parts: ['p', 'one', 'setup'], ctx: { now: 0 }, setup });
    const row = [...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((m) => m[0]).find((r) => r.includes('Large files in runs'));
    return row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  };
  const some = await shown({ needs: NEEDS });
  assert.match(some, /lfs\.needs left as pointers/);
  for (const name of NEEDS) assert.ok(some.includes(name), some);
  assert.match(await shown({ needs: [] }), /lfs\.needs left as pointers; the checks read none/);
  const many = Array.from({ length: 12 }, (_, i) => `clips/${i}.mp4`);
  const long = await shown({ needs: many });
  assert.match(long, /12 names/);
  for (const name of many) assert.ok(long.includes(name), long);
  assert.match(await shown({ runs: 'pointers' }), /lfs\.runs left as pointers (?!;)/);
  assert.match(await shown(undefined), /fetched in full \(default\)/);
});

test('the Git LFS lines of hb doctor point to the list where it is set', async () => {
  const dir = plain(STORED), id = 'fixture-1.0.0', artifacts = path.join(dir, 'artifacts');
  const state = (file) => path.join(dir, '.hornbook', file);
  writeJson(path.join(dir, 'hornbook.json'), { name: 'fixture', version: '1.0.0', archon: { provider: 'claude' }, checks: { lint: 'x' } });
  writeJson(state('active.json'), { release: id });
  writeJson(state(`releases/${id}/release.json`), { id, components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'], archon: { provider: 'claude' } });
  writeJson(state(`releases/${id}/archon/hornbook/.shared/checks.json`), { lint: 'x' });
  writeJson(state(`releases/${id}/archon/hornbook/.shared/lfs.json`), { runs: 'pointers', needs: ['a.mp4'] });
  writeJson(path.join(artifacts, 'check-setup.json'), { command: ['node'], timedOut: false, exitCode: 0, durationMs: 4200, lfs: { files: 1, bytes: 3000 } });
  fs.writeFileSync(state('runs.jsonl'), `${JSON.stringify({ run: 'r', workflow: 'hornbook-task', release: id, artifacts })}\n`);
  const probe = { onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [], codexTrusted: () => true, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null };
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const out = await printed('log', () => printDoctor(doctor(dir, { probe, external, env: { ...process.env, HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '' } })));
  const found = out.filter((l) => /^lfs/.test(l));
  assert.equal(found.length, 2, out.join('\n'));
  assert.match(found[0], /get pointer files.*lfs\.needs/);
  assert.match(found[1], /that is every LFS file: name in lfs\.needs only those a check reads$/);
  for (const line of found) assert.doesNotMatch(line, /checkSetup/);
});
