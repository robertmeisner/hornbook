// DH-2582: a build on a shared harness behind a URL downloads its manifest and its own component folders, not the samples
// beside them. The remotes are bare repositories behind file:// addresses, so no test reaches the network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { withConfigEntry } from '../src/git-longpaths.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { snapshotGit } from '../src/resolve.mjs';
import { storeDir, walk, writeJson } from '../src/util.mjs';

const POLICY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/policy');
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const git = (cwd, args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const urlOf = (name) => pathToFileURL(path.join(TEST_TMP, `${name}.git`)).href;
const ref = (name, profile) => `git:${urlOf(name)}@1.0${profile ? `//profiles/${profile}` : ''}`;
const headOf = (name) => git(path.join(TEST_TMP, `${name}.git`), ['rev-parse', 'refs/tags/v1.0.0']);

// A remote with one commit, tagged v1.0.0, that offers partial downloads. A { target } is a symbolic link to that target.
function remote(name, files) {
  const bare = path.join(TEST_TMP, `${name}.git`);
  git(TEST_TMP, ['init', '-q', '--bare', '-b', 'main', bare]);
  git(bare, ['config', 'uploadpack.allowFilter', 'true']);
  const entries = Object.entries(files).map(([file, body]) => {
    const text = body.target ?? body;
    return `M ${body.target ? '120000' : '100644'} inline ${file}\ndata ${Buffer.byteLength(text)}\n${text}\n`;
  });
  git(bare, ['fast-import', '--quiet'], `commit refs/heads/main\nmark :1\ncommitter t <t@t> 0 +0000\ndata 1\nx\n${entries.join('')}reset refs/tags/v1.0.0\nfrom :1\n\n`);
}

const skills = (source) => ({ kind: 'skills', source: { type: 'local', path: source } });
const harness = (name, components, base) => json({ name, version: '1.0.0', ...(base && { extends: base }), components });
const skill = (folder, name) => ({
  [`${folder}/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: Use this skill when a test asks.\n---\n${name}\n`,
  [`${folder}/${name}/notes.txt`]: 'one\ntwo\n',
  [`${folder}/${name}/run.cmd`]: 'one\ntwo\n',
});
const SAMPLE = 'samples/clip.bin';

let n = 0;
function project(reference) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  writeJson(path.join(dir, 'hornbook.json'), { name: 'fixture', version: '1.0.0', extends: reference, components: {} });
  return dir;
}

// Every file of a folder with its raw bytes: the hashes in the lock ignore line endings.
const bytesOf = (dir) => Object.fromEntries(walk(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'latin1')]));
const cache = () => path.join(storeDir(), 'cache', 'git');
const copiesOf = (name) => fs.readdirSync(cache()).filter((f) => f.startsWith(headOf(name))).sort();
const stored = () => walk(cache()).map((f) => f.slice(f.indexOf('/') + 1));

// The lines fn prints on stderr; `lines` is filled also when fn throws.
async function printed(fn, lines = []) {
  const { error } = console;
  console.error = (line) => lines.push(line);
  try { await fn(); } finally { console.error = error; }
  return lines;
}

// Runs fn with these variables set for this process only.
async function withEnv(env, fn) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

before(() => {
  remote('low', { 'harness.json': harness('low', { low: skills('skills') }), ...skill('skills', 'low-skill'), [SAMPLE]: 'low sample\n' });
  remote('shared', {
    '.gitattributes': '*.txt text eol=crlf\n',
    'components/.gitattributes': '*.cmd text eol=crlf\n',
    'samples/.gitattributes': '*.bin binary\n',
    'profiles/a/hornbook.json': harness('a', { policy: { kind: 'policy', source: { type: 'local', path: POLICY } }, one: skills('../../components/one [1]') }, ref('low')),
    'profiles/b/hornbook.json': harness('b', { policy: { kind: 'policy', source: { type: 'local', path: POLICY } }, two: skills('../../components/two') }),
    'profiles/root/hornbook.json': harness('root', { all: skills('../..') }),
    ...skill('components/one [1]', 'one-skill'),
    ...skill('components/two', 'two-skill'),
    [SAMPLE]: 'sample\n',
  });
  remote('linked', { 'hornbook.json': harness('linked', { one: skills('skills') }), skills: { target: 'real' }, ...skill('real', 'one-skill'), [SAMPLE]: 'sample\n' });
});

// Each case starts with an empty store.
beforeEach(() => { process.env.HB_HOME = path.join(TEST_TMP, `home-${++n}`); });

test('a first build leaves the samples out', async () => {
  const dir = project(ref('shared', 'a'));
  const build = async () => {
    const built = await buildRelease(dir);
    const result = { lock: fs.readFileSync(path.join(dir, 'hornbook.lock.json'), 'utf8'), files: bytesOf(built.dir) };
    fs.rmSync(built.dir, { recursive: true });
    fs.rmSync(path.join(dir, 'hornbook.lock.json'));
    return result;
  };
  let small;
  const lines = await printed(async () => { small = await build(); });
  assert.deepEqual(stored().filter((f) => f.startsWith('samples/')), [], 'a sample landed in the store');
  assert.deepEqual(stored().filter((f) => f.includes('two')), [], 'a component of another profile landed in the store');
  assert.ok(stored().includes('components/.gitattributes'));
  assert.deepEqual(lines.filter((l) => l.includes('whole')), []);
  assert.equal(small.files['skills/one-skill/notes.txt'], 'one\r\ntwo\r\n');
  assert.equal(small.files['skills/one-skill/run.cmd'], 'one\r\ntwo\r\n');
  // The same build from whole copies: they are used first, so nothing smaller is downloaded beside them.
  process.env.HB_HOME = path.join(TEST_TMP, `home-${++n}`);
  for (const name of ['shared', 'low']) snapshotGit({ url: urlOf(name) }, headOf(name));
  assert.deepEqual(await build(), small);
  for (const name of ['shared', 'low']) assert.deepEqual(copiesOf(name), [headOf(name)]);
});

test('a second profile gets its own copy', async () => {
  const dir = project(ref('shared', 'a'));
  await buildRelease(dir);
  const first = copiesOf('shared');
  writeJson(path.join(dir, 'hornbook.json'), { name: 'fixture', version: '1.1.0', extends: ref('shared', 'b'), components: {} });
  const built = await buildRelease(dir);
  const second = copiesOf('shared').filter((f) => !first.includes(f));
  const holding = (copies, folder) => copies.filter((f) => fs.existsSync(path.join(cache(), f, 'components', folder)));
  assert.deepEqual([holding(first, 'one [1]').length, holding(first, 'two').length], [1, 0]);
  assert.deepEqual([holding(second, 'one [1]').length, holding(second, 'two').length], [0, 1]);
  // A copy that lacks files is never named or marked as the whole commit, which is what every hb release looks for.
  for (const f of [...first, ...second]) {
    assert.notEqual(f, headOf('shared'));
    assert.deepEqual([fs.existsSync(path.join(cache(), f, '.hb-complete')), fs.existsSync(path.join(cache(), f, '.hb-part'))], [false, true]);
  }
  const bares = ['shared', 'low'].map((name) => path.join(TEST_TMP, `${name}.git`));
  for (const bare of bares) fs.renameSync(bare, `${bare}.away`);
  try {
    assert.equal((await buildRelease(dir)).id, built.id);
    assert.deepEqual(Object.keys(loadManifest(dir, { offline: true }).components), ['policy', 'two']);
  } finally {
    for (const bare of bares) fs.renameSync(`${bare}.away`, bare);
  }
});

// The whole commit is stored, and exactly one line says why it came.
async function wholeComes(name, profile, why) {
  const [line, ...more] = (await printed(() => loadManifest(project(ref(name, profile))))).filter((l) => l.includes(urlOf(name)));
  assert.match(line ?? 'no line was printed', why);
  assert.match(line, /whole repository/);
  assert.ok(!line.includes('\n'), line);
  assert.deepEqual(more, []);
  assert.ok(fs.existsSync(path.join(cache(), headOf(name), '.hb-complete')));
  assert.ok(fs.existsSync(path.join(cache(), headOf(name), SAMPLE)));
}

test('the whole repository comes when the server has no partial downloads, in one fetch', async () => {
  const bare = path.join(TEST_TMP, 'shared.git');
  const trace = path.join(TEST_TMP, 'trace.jsonl');
  git(bare, ['config', 'uploadpack.allowFilter', 'false']);
  try {
    await withEnv({ GIT_TRACE2_EVENT: trace }, () => wholeComes('shared', 'b', /partial downloads/));
  } finally {
    git(bare, ['config', 'uploadpack.allowFilter', 'true']);
  }
  const names = fs.readFileSync(trace, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.event === 'cmd_name').map((e) => e.name);
  assert.equal(names.filter((name) => name === 'fetch').length, 1, names.join(' '));
});

test('the whole repository comes when the server refuses single files', async () => {
  // Version 0 of Git's protocol serves only the commits its refs name.
  const env = withConfigEntry(process.env, 'protocol.version', '0');
  await withEnv(Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('GIT_CONFIG_'))), () => wholeComes('shared', 'b', /checkout/));
});

test('the whole repository comes when a component folder is a link', () => wholeComes('linked', undefined, /skills is a symbolic link/));

test('a component that is the repository root takes the whole commit without a line', async () => {
  const lines = await printed(() => loadManifest(project(ref('shared', 'root'))));
  assert.deepEqual(lines, []);
  assert.ok(copiesOf('shared').includes(headOf('shared')));
});

test('a file lost during the checkout is refused', async () => {
  const lost = 'components/two/two-skill/notes.txt';
  const hooks = path.join(TEST_TMP, 'hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\nrm -f ${lost}\nexit 0\n`, { mode: 0o755 });
  const env = withConfigEntry(process.env, 'core.hooksPath', hooks);
  const lines = [];
  await assert.rejects(withEnv(Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('GIT_CONFIG_'))),
    () => printed(() => buildRelease(project(ref('shared', 'b'))), lines)), (err) => err.message.includes(lost));
  assert.equal(lines.filter((l) => l.includes(lost) && l.includes('whole repository')).length, 1, `no line reports the failed smaller copy: ${lines.join('\n')}`);
  assert.deepEqual(stored().filter((f) => f.startsWith('components/two')), []);
});
