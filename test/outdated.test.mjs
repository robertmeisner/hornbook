// DH-177: hb outdated, its per-source cache, the offline load and the automatic refresh. Every upstream is a local
// fake — a local git repository through injected lookups, or a missing local path — so the file reaches no network.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { doctorOutdated, formatOutdated, maybeRefresh, outdatedReport, refresh } from '../src/outdated.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { sourceKey } from '../src/resolve.mjs';
import { hashFile, sha256, storeDir, walk, writeFile, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const HOSTS = ['node', 'git', 'claude', 'codex'];
const URL_TAGGED = 'https://github.com/fake/tagged';
const URL_PLAIN = 'https://github.com/fake/plain';
const URL_GOOD = 'https://github.com/fake/good';
const URL_BAD = 'https://github.com/fake/bad';
const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-11-01T00:00:00.000Z');

let tagged;
let plain;
let first;
let second;
let headPlain;
let refsTagged;
let refsPlain;
let gitBin;

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  return dir;
}

function commit(dir, body) {
  writeFile(path.join(dir, 'file.txt'), `${body}\n`);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', body);
  return sh(dir, 'rev-parse', 'HEAD');
}

function refsOf(dir) {
  return execFileSync('git', ['ls-remote', '--tags', dir], { encoding: 'utf8', windowsHide: true });
}

const tagsText = (...versions) => versions.map((version, i) => `${(i + 1).toString(16).repeat(40).slice(0, 40)}\trefs/tags/${version}\n`).join('');
const storeOf = (name) => path.join(TEST_TMP, `store-${name}`);
const storeDirOf = (store) => storeDir({ HB_HOME: store });
const cacheOf = (store) => path.join(storeDirOf(store), 'cache', 'outdated');
const entryOf = (store, source) => path.join(cacheOf(store), `${sha256(JSON.stringify(sourceKey(source)))}.json`);
const lockOf = (store) => path.join(cacheOf(store), 'refresh.lock');

// The suite sets HB_NO_UPDATE_CHECK for every test process; these tests need the lookup path unless they say otherwise.
function envOf(store, noCheck = false) {
  const env = { ...process.env, HB_HOME: store };
  if (noCheck) env.HB_NO_UPDATE_CHECK = '1';
  else delete env.HB_NO_UPDATE_CHECK;
  return env;
}

let projectN = 0;
function project(components, extra = {}) {
  const dir = path.join(TEST_TMP, `project-${++projectN}`);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'harness.json'), { name: 'outdated-fixture', version: '1.0.0', components, ...extra });
  return dir;
}

const gitComponent = (repo, extra = {}) => ({ kind: 'skills', source: { type: 'git', repo, ...extra } });
const releaseComponent = (repo, constraint) => ({ kind: 'tool', source: { type: 'github-release', repo, constraint }, assets: { 'linux-x64': 'tool.tgz' } });

// Injected lookups: a URL with no fake result is unreachable, as an offline upstream would be.
function fakes({ refs = {}, heads = {}, host = () => ({ installed: null, newest: null }) } = {}) {
  const calls = [];
  return {
    calls,
    lookups: {
      refs: (url) => { calls.push(['refs', url]); if (!(url in refs)) throw new Error(`unreachable: ${url}`); return refs[url]; },
      head: (url) => { calls.push(['head', url]); if (!(url in heads)) throw new Error(`unreachable: ${url}`); return heads[url]; },
      host: (name) => { calls.push(['host', name]); return host(name); },
    },
  };
}

const cliRun = (store, args, noCheck = false) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: envOf(store, noCheck), windowsHide: true, cwd: TEST_TMP });

// The report of the rows, by id, for readable assertions.
const byId = (report) => Object.fromEntries(report.components.map((row) => [row.id, row]));

before(() => {
  tagged = initRepo(path.join(TEST_TMP, 'upstream-tagged'));
  first = commit(tagged, 'one');
  sh(tagged, 'tag', 'v1.0.0');
  second = commit(tagged, 'two');
  sh(tagged, 'tag', 'v1.1.0');
  sh(tagged, 'tag', 'v2.0.0-rc1');
  refsTagged = refsOf(tagged);

  plain = initRepo(path.join(TEST_TMP, 'upstream-plain'));
  headPlain = commit(plain, 'only');
  refsPlain = refsOf(plain);

  // A PATH holding only git, so doctor's probes resolve no provider CLI (the convention of the other doctor tests).
  gitBin = path.join(TEST_TMP, 'git-bin');
  fs.mkdirSync(gitBin, { recursive: true });
  const gitOnPath = (process.env.PATH ?? '').split(path.delimiter)
    .map((dir) => path.join(dir, process.platform === 'win32' ? 'git.exe' : 'git'))
    .find((file) => fs.existsSync(file));
  assert.ok(gitOnPath, 'git is on PATH for this test');
  try { fs.symlinkSync(gitOnPath, path.join(gitBin, path.basename(gitOnPath))); }
  catch { fs.copyFileSync(gitOnPath, path.join(gitBin, path.basename(gitOnPath))); }
});

test('AC 1: one row for each remote component of this repository, printed and as --json', async () => {
  const store = storeOf('ac1');
  const shuntCommit = 'aa252eb21df5bbf32b0beb45f84a2c03341ccad8';
  const { lookups } = fakes({
    refs: {
      'https://github.com/coleam00/Archon': tagsText('v0.14.0', 'v0.15.0'),
      'https://github.com/rtk-ai/rtk': tagsText('v1.1.0'),
      'https://github.com/DietrichGebert/ponytail': tagsText('v5.3.3'),
      'https://github.com/google/elephant-goldfish-model': tagsText('v0.1.1'),
    },
    heads: {
      'https://github.com/aicodeking/deepseek-stack': 'f'.repeat(40),
      'https://github.com/spotify/portal-ai-plugins': shuntCommit,
    },
    host: (name) => ({ installed: name === 'node' ? '22.1.0' : null, newest: name === 'node' ? '22.2.0' : null }),
  });
  const report = await outdatedReport(ROOT, { env: envOf(store), lookups });
  const rows = byId(report);
  assert.deepEqual(report.components.map((r) => r.id), ['archon', 'rtk', 'ponytail', 'egm', 'ds', 'shunt']);
  for (const r of report.components) {
    assert.ok(Object.hasOwn(r, 'pin') && Object.hasOwn(r, 'newest') && Object.hasOwn(r, 'state') && Object.hasOwn(r, 'link'), JSON.stringify(r));
  }
  assert.deepEqual([rows.archon.pin, rows.archon.newest, rows.archon.state, rows.archon.link], ['0.14.0', '0.15.0', 'newer', 'https://github.com/coleam00/Archon/releases/tag/v0.15.0']);
  assert.deepEqual([rows.rtk.pin, rows.rtk.newest, rows.rtk.state], ['1.1.0', '1.1.0', 'current']);
  assert.equal(rows.ds.state, 'newer');
  assert.equal(rows.ds.link, `https://github.com/aicodeking/deepseek-stack/compare/d4f1ebe72e8314c3a0c6135bb82f623c650f7218...${'f'.repeat(40)}`);
  assert.deepEqual([rows.shunt.newest, rows.shunt.state], [shuntCommit.slice(0, 12), 'current']);

  const text = formatOutdated(report);
  for (const id of ['archon', 'rtk', 'ponytail', 'egm', 'ds', 'shunt']) assert.ok(text.split('\n').some((line) => line.startsWith(`${id} `)), `${id} row is missing\n${text}`);
  assert.ok(text.split('\n').some((line) => line.startsWith('archon ') && line.includes('0.15.0') && line.includes('newer') && line.includes('/releases/tag/v0.15.0')), text);

  // With the cache fresh, the CLI needs no lookup and prints the same rows as one JSON object.
  const cli = cliRun(store, ['outdated', '--json', '--project', ROOT]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).components, report.components);
});

test('AC 2: a version pin compares stable tags, a commit pin compares the default branch, ranges and unpinned are listed', async () => {
  const store = storeOf('ac2');
  const { lookups } = fakes({ refs: { [URL_TAGGED]: refsTagged, [URL_PLAIN]: refsPlain }, heads: { [URL_TAGGED]: second, [URL_PLAIN]: headPlain } });
  const p = project({
    older: gitComponent('fake/tagged', { constraint: '1.0.0' }),
    current: gitComponent('fake/tagged', { constraint: '1.1.0' }),
    notag: gitComponent('fake/plain', { constraint: '1.0.0' }),
    moved: gitComponent('fake/tagged', { commit: first }),
    same: gitComponent('fake/tagged', { commit: second }),
    ranged: gitComponent('fake/tagged', { constraint: '1' }),
    unpinned: gitComponent('fake/tagged'),
    unpinnedHead: gitComponent('fake/plain'),
    released: releaseComponent('fake/tagged', '1.0.0'),
    releasedUnpinned: { kind: 'tool', source: { type: 'github-release', repo: 'fake/plain' }, assets: { 'linux-x64': 'tool.tgz' } },
  });
  const rows = byId(await outdatedReport(p, { env: envOf(store), lookups }));

  assert.deepEqual([rows.older.newest, rows.older.state], ['1.1.0', 'newer'], 'a higher stable tag makes it newer');
  assert.deepEqual([rows.current.newest, rows.current.state], ['1.1.0', 'current'], 'a pre-release above it is not a stable tag');
  assert.equal(rows.notag.state, 'unknown');
  assert.match(rows.notag.reason, /no stable tag/);
  assert.deepEqual([rows.moved.newest, rows.moved.state], [second.slice(0, 12), 'newer'], 'a moved default branch makes a commit pin newer');
  assert.equal(rows.moved.link, `https://github.com/fake/tagged/compare/${first}...${second}`);
  assert.deepEqual([rows.same.newest, rows.same.state], [second.slice(0, 12), 'current']);
  assert.deepEqual([rows.ranged.pin, rows.ranged.newest, rows.ranged.state], ['1', '1.1.0', 'range']);
  assert.deepEqual([rows.unpinned.pin, rows.unpinned.newest, rows.unpinned.state], ['unpinned', '1.1.0', 'unpinned']);
  assert.deepEqual([rows.unpinnedHead.newest, rows.unpinnedHead.state], [headPlain.slice(0, 12), 'unpinned']);
  assert.deepEqual([rows.released.newest, rows.released.state], ['1.1.0', 'newer']);
  assert.deepEqual([rows.releasedUnpinned.pin, rows.releasedUnpinned.newest, rows.releasedUnpinned.state], ['unpinned', headPlain.slice(0, 12), 'unpinned'], 'an unpinned release source is listed too');
});

test('AC 3: a GitHub row gets its link; other hosts and local paths keep a row with no link and are not looked up', async () => {
  const store = storeOf('ac3');
  const localPath = path.join(TEST_TMP, 'missing-upstream');
  const { lookups, calls } = fakes({ refs: { 'https://github.com/fake/gh': tagsText('v1.0.0', 'v1.1.0') }, heads: { 'https://github.com/fake/gh': 'f'.repeat(40) } });
  const p = project({
    gh: gitComponent('fake/gh', { constraint: '1.0.0' }),
    gitlab: { kind: 'skills', source: { type: 'git', url: 'https://gitlab.com/team/repo', constraint: '1.0.0' } },
    local: { kind: 'skills', source: { type: 'git', url: localPath, constraint: '1.0.0' } },
  });
  const rows = byId(await outdatedReport(p, { env: envOf(store), lookups }));

  assert.equal(rows.gh.link, 'https://github.com/fake/gh/releases/tag/v1.1.0');
  assert.deepEqual([rows.gitlab.state, rows.gitlab.link, rows.gitlab.reason], ['unknown', null, 'not checked: gitlab.com is not GitHub']);
  assert.deepEqual([rows.local.state, rows.local.link, rows.local.reason], ['unknown', null, 'not checked: local path is not GitHub']);
  const touched = calls.map(([, url]) => String(url));
  assert.equal(touched.some((url) => url.includes('gitlab') || url.includes('missing-upstream')), false, touched.join(', '));

  const lines = formatOutdated({ components: [rows.gitlab, rows.local], hostTools: [] }).split('\n');
  assert.equal(lines.length, 3);
  for (const line of lines.slice(1)) assert.ok(line.includes('unknown (not checked:'), line);
  assert.ok(lines[1].startsWith('gitlab ') && lines[1].includes('no link'), lines[1]);
  assert.ok(lines[2].startsWith('local ') && lines[2].includes('no link'), lines[2]);
});

test('AC 4: an unreachable upstream marks only its row unknown, the report resolves and the exit code is 0', async () => {
  const store = storeOf('ac4');
  const { lookups, calls } = fakes({ refs: { [URL_GOOD]: tagsText('v1.0.0', 'v1.1.0') } });
  const p = project({ bad: gitComponent('fake/bad', { constraint: '1.0.0' }), good: gitComponent('fake/good', { constraint: '1.0.0' }) });
  const report = await outdatedReport(p, { env: envOf(store), lookups });
  const rows = byId(report);
  assert.equal(rows.bad.state, 'unknown');
  assert.match(rows.bad.reason, /^unreachable: https:\/\/github\.com\/fake\/bad$/);
  assert.deepEqual([rows.good.newest, rows.good.state], ['1.1.0', 'newer']);
  assert.equal(calls.filter(([kind]) => kind === 'refs').length, 2);

  // Freshly cached rows make the CLI print both without a lookup; newer and unknown both exit 0.
  const cli = cliRun(store, ['outdated', '--project', p]);
  assert.equal(cli.status, 0, cli.stderr);
  const text = cli.stdout;
  assert.ok(text.split('\n').some((line) => line.startsWith('bad ') && line.includes('unreachable')), text);
  assert.ok(text.split('\n').some((line) => line.startsWith('good ') && line.includes('newer')), text);
});

test('AC 5: host tools show installed and newest values and are never counted in the doctor line', async () => {
  const store = storeOf('ac5');
  const host = (name) => ({
    node: { installed: '22.1.0', newest: '22.2.0' },
    git: { installed: '2.44.0', newest: '2.45.0' },
    claude: { installed: null, newest: '1.2.3' },
    codex: { installed: '0.9.0', newest: null },
  })[name];
  const { lookups } = fakes({ refs: { [URL_GOOD]: tagsText('v1.0.0') }, heads: { [URL_GOOD]: 'f'.repeat(40) }, host });
  const p = project({ up: gitComponent('fake/good', { constraint: '1.0.0' }) });
  const report = await outdatedReport(p, { env: envOf(store), lookups });
  assert.deepEqual(report.hostTools, [
    { name: 'node', installed: '22.1.0', newest: '22.2.0' },
    { name: 'git', installed: '2.44.0', newest: '2.45.0' },
    { name: 'claude', installed: null, newest: '1.2.3' },
    { name: 'codex', installed: '0.9.0', newest: null },
  ]);
  const lines = formatOutdated(report).split('\n');
  assert.ok(lines.some((line) => line.startsWith('claude ') && line.includes('not installed') && line.includes('1.2.3')), lines.join('\n'));
  const line = doctorOutdated(p, { env: envOf(store) }).line;
  assert.equal(line, 'outdated: no pinned component has a newer release');
  for (const name of HOSTS) assert.equal(line.includes(name), false, line);

  // Nothing newer still exits 0, and the cached row prints as current.
  const cli = cliRun(store, ['outdated', '--project', p]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(cli.stdout.split('\n').some((row) => row.startsWith('up ') && row.includes('current')), cli.stdout);
});

test('AC 6: hb outdated changes no manifest, .harness file or store file outside cache/outdated', async () => {
  const store = storeOf('ac6');
  const { lookups } = fakes({ refs: { [URL_GOOD]: tagsText('v1.0.0', 'v1.1.0') } });
  const p = project({ up: gitComponent('fake/good', { constraint: '1.0.0' }) });
  writeFile(path.join(p, 'harness.lock.json'), '{"lockVersion":1,"components":{}}\n');
  writeFile(path.join(p, '.harness/keep.txt'), 'kept\n');
  writeFile(path.join(storeDirOf(store), 'cache/git/abc/.hb-complete'), '');
  writeFile(path.join(storeDirOf(store), 'keep.txt'), 'kept\n');

  const hashes = () => {
    const files = [
      ...walk(p).map((f) => [f, path.join(p, f)]),
      ...walk(storeDirOf(store)).filter((f) => !f.startsWith('cache/outdated/')).map((f) => [`store:${f}`, path.join(storeDirOf(store), f)]),
    ];
    return Object.fromEntries(files.map(([key, file]) => [key, hashFile(file)]));
  };
  const before = hashes();
  await outdatedReport(p, { env: envOf(store), lookups });
  assert.deepEqual(hashes(), before);
  assert.ok(fs.readdirSync(cacheOf(store)).length > 0, 'the cache was written');
});

test('AC 7: a git base with no lock pin or no complete snapshot refuses the offline load, exits 1 and creates no snapshot', async () => {
  const missing = path.join(TEST_TMP, 'missing-base');
  const ref = `git:${missing}@1.0`;
  const make = (lock) => {
    const dir = project({}, { extends: ref });
    if (lock) writeJson(path.join(dir, 'harness.lock.json'), { lockVersion: 1, name: 'outdated-fixture', fingerprint: 'x', components: {}, bases: { [ref]: lock } });
    return dir;
  };
  const cases = [['no lock pin', make(null)], ['lock pin without a snapshot', make({ version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40) })]];
  for (const [label, dir] of cases) {
    assert.throws(() => loadManifest(dir, { offline: true }), (e) => e.message.includes(ref) && /is not in the store; run hb build or hb update/.test(e.message), label);
    const store = storeOf(`ac7-${label.replaceAll(' ', '-')}`);
    const cli = cliRun(store, ['outdated', '--project', dir], true);
    assert.equal(cli.status, 1, label);
    const shown = `${cli.stdout}${cli.stderr}`;
    assert.ok(shown.includes(ref), `${label}: ${shown}`);
    assert.match(shown, /is not in the store; run hb build or hb update/, label);
    assert.equal(fs.existsSync(path.join(storeDirOf(store), 'cache', 'git')), false, `${label}: a snapshot folder was created`);
  }
  assert.equal(fs.existsSync(missing), false, 'the missing local base still does not exist');
});

test('AC 8: entries are fresh for 24 hours, a changed pin is new, and projects keep their own entries', async () => {
  const store = storeOf('ac8-fresh');
  const { lookups, calls } = fakes({ refs: { [URL_TAGGED]: refsTagged }, heads: { [URL_TAGGED]: second } });
  const p = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });
  const refsCalls = () => calls.filter(([kind]) => kind === 'refs').length;
  assert.equal(byId(await outdatedReport(p, { env: envOf(store), lookups, now: T0 })).up.newest, '1.1.0');
  assert.equal(refsCalls(), 1);
  await outdatedReport(p, { env: envOf(store), lookups, now: T0 + 23 * HOUR });
  assert.equal(refsCalls(), 1, 'a 23-hour-old entry is used');
  await outdatedReport(p, { env: envOf(store), lookups, now: T0 + 25 * HOUR });
  assert.equal(refsCalls(), 2, 'a 25-hour-old entry is looked up again');

  const manifest = path.join(p, 'harness.json');
  writeJson(manifest, { name: 'outdated-fixture', version: '1.0.0', components: { up: gitComponent('fake/tagged', { constraint: '1.0.1' }) } });
  await outdatedReport(p, { env: envOf(store), lookups, now: T0 + 25 * HOUR });
  assert.equal(refsCalls(), 3, 'a changed pin has a new entry and is looked up at once');

  // Two projects, one store, two pins: both entries stay and each project reads its own.
  const shared = storeOf('ac8-shared');
  const a = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });
  const b = project({ up: gitComponent('fake/tagged', { constraint: '1.1.0' }) });
  await outdatedReport(a, { env: envOf(shared), lookups, now: T0 });
  await outdatedReport(b, { env: envOf(shared), lookups, now: T0 });
  const entries = fs.readdirSync(cacheOf(shared)).filter((f) => f.endsWith('.json') && !HOSTS.some((h) => f === `${h}.json`));
  assert.equal(entries.length, 2);
  assert.match(doctorOutdated(a, { env: envOf(shared) }).line, /1 newer release: up 1\.1\.0/);
  assert.equal(doctorOutdated(b, { env: envOf(shared) }).line, 'outdated: no pinned component has a newer release');
  assert.equal(fs.readdirSync(cacheOf(shared)).filter((f) => f.endsWith('.json') && !HOSTS.some((h) => f === `${h}.json`)).length, 2);
});

test('AC 8: two concurrent writers of different sources both persist', async () => {
  const store = storeOf('ac8-concurrent');
  const writer = path.join(TEST_TMP, 'write-entry.mjs');
  const moduleUrl = new URL('../src/outdated.mjs', import.meta.url).href;
  writeFile(writer, `
import { outdatedReport } from ${JSON.stringify(moduleUrl)};
const [dir, url, refs] = process.argv.slice(2);
const lookups = { refs: (u) => { if (u !== url) throw new Error('unexpected ' + u); return refs; }, head: () => '', host: () => ({ installed: null, newest: null }) };
await outdatedReport(dir, { lookups });
`);
  const comp = (repo) => ({ up: gitComponent(repo, { constraint: '1.0.0' }) });
  const a = project(comp('fake/concurrent-a'));
  const b = project(comp('fake/concurrent-b'));
  const run = (dir, url) => new Promise((resolve) => {
    const child = spawn(process.execPath, [writer, dir, url, tagsText('v1.1.0')], { env: envOf(store), windowsHide: true });
    child.once('exit', (code) => resolve(code));
  });
  assert.deepEqual(await Promise.all([run(a, 'https://github.com/fake/concurrent-a'), run(b, 'https://github.com/fake/concurrent-b')]), [0, 0]);
  const entries = fs.readdirSync(cacheOf(store)).filter((f) => f.endsWith('.json') && !HOSTS.some((h) => f === `${h}.json`));
  assert.equal(entries.length, 2);
  for (const file of entries) assert.equal(fs.statSync(path.join(cacheOf(store), file)).isFile(), true);
});

test('AC 8: an unreadable or unparsable entry is looked up again and rewritten', async () => {
  const store = storeOf('ac8-corrupt');
  const { lookups, calls } = fakes({ refs: { [URL_TAGGED]: refsTagged }, heads: { [URL_TAGGED]: second } });
  const p = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });
  const source = { type: 'git', repo: 'fake/tagged', constraint: '1.0.0' };
  const file = entryOf(store, source);
  const refsCalls = () => calls.filter(([kind]) => kind === 'refs').length;

  fs.mkdirSync(file, { recursive: true });
  assert.equal(byId(await outdatedReport(p, { env: envOf(store), lookups })).up.newest, '1.1.0');
  assert.equal(fs.statSync(file).isFile(), true, 'the directory was replaced by the rewritten entry');
  assert.equal(refsCalls(), 1);

  writeFile(file, '{not json');
  assert.equal(byId(await outdatedReport(p, { env: envOf(store), lookups })).up.newest, '1.1.0');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).result.newest, '1.1.0');
  assert.equal(refsCalls(), 2);
});

test('AC 9: an unreadable manifest, an absent git base or a bad cache entry gives one unavailable doctor line', async () => {
  const invalid = project({});
  writeFile(path.join(invalid, 'harness.json'), '{not json');
  assert.match(doctorOutdated(invalid, { env: envOf(storeOf('ac9-invalid')) }).line, /^outdated: unavailable: /);

  const missing = path.join(TEST_TMP, 'missing-doctor-base');
  const base = project({}, { extends: `git:${missing}@1.0` });
  const baseLine = doctorOutdated(base, { env: envOf(storeOf('ac9-base')) }).line;
  assert.match(baseLine, /^outdated: unavailable: /);
  assert.match(baseLine, /is not in the store; run hb build or hb update/);

  const store = storeOf('ac9-cache');
  const p = project({ up: gitComponent('fake/good', { constraint: '1.0.0' }) });
  const entry = entryOf(store, { type: 'git', repo: 'fake/good', constraint: '1.0.0' });
  fs.mkdirSync(entry, { recursive: true });
  assert.match(doctorOutdated(p, { env: envOf(store) }).line, /^outdated: unavailable: up: /, 'an unreadable entry is unavailable');
  fs.rmSync(entry, { recursive: true, force: true });
  writeFile(entry, '{not json');
  assert.match(doctorOutdated(p, { env: envOf(store) }).line, /^outdated: unavailable: up: /, 'an unparsable entry is unavailable');

  // hb doctor keeps its other lines and its exit code, and --json carries the same result.
  const env = { ...envOf(store, true), PATH: gitBin, ARCHON_HOME: path.join(TEST_TMP, 'archon-home') };
  const text = spawnSync(process.execPath, [CLI, 'doctor', '--project', p], { encoding: 'utf8', env, windowsHide: true, cwd: TEST_TMP });
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.split('\n').filter((line) => line.startsWith('outdated:'));
  assert.equal(lines.length, 1, text.stdout);
  assert.match(lines[0], /^outdated: unavailable: up: /);
  assert.ok(text.stdout.includes(`project ${p}`), text.stdout);
  assert.ok(text.stdout.includes('drift none'), text.stdout);

  const json = spawnSync(process.execPath, [CLI, 'doctor', '--json', '--project', p], { encoding: 'utf8', env, windowsHide: true, cwd: TEST_TMP });
  assert.equal(json.status, 0, json.stderr);
  assert.match(JSON.parse(json.stdout).outdated.line, /^outdated: unavailable: up: /);
});

test('AC 10: a stale cache starts one detached refresh; fresh cache, live lock, failed load and the variable start none', async () => {
  const { lookups } = fakes({ refs: { [URL_TAGGED]: refsTagged }, heads: { [URL_TAGGED]: second } });
  const p = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });

  const store = storeOf('ac10-trigger');
  const spawned = [];
  let written;
  const spawner = (args, options) => {
    spawned.push({ args, options });
    written = outdatedReport(p, { env: envOf(store), lookups });
    return { unref() {} };
  };
  assert.ok(maybeRefresh(p, { env: envOf(store), spawner }));
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['outdated', '--refresh', '--project', p]);
  assert.equal(spawned[0].options.detached, true);
  assert.equal(spawned[0].options.stdio, 'ignore');
  await written;
  assert.equal(byId(await outdatedReport(p, { env: envOf(store), lookups, cacheOnly: true })).up.newest, '1.1.0', 'the refresh wrote the stale entry');

  assert.equal(maybeRefresh(p, { env: envOf(store), spawner }), null, 'a fresh cache starts none');

  const live = storeOf('ac10-live');
  fs.mkdirSync(cacheOf(live), { recursive: true });
  writeFile(lockOf(live), '');
  assert.equal(maybeRefresh(p, { env: envOf(live), spawner }), null, 'a live lock starts none');
  assert.equal(spawned.length, 1);

  const broken = project({}, { extends: `git:${path.join(TEST_TMP, 'missing-trigger-base')}@1.0` });
  assert.equal(maybeRefresh(broken, { env: envOf(storeOf('ac10-broken')), spawner }), null, 'a failed offline load starts none');

  assert.equal(maybeRefresh(p, { env: envOf(storeOf('ac10-variable'), true), spawner }), null, 'HB_NO_UPDATE_CHECK starts none');
  assert.equal(spawned.length, 1);

  const stale = storeOf('ac10-stale');
  fs.mkdirSync(cacheOf(stale), { recursive: true });
  writeFile(lockOf(stale), '');
  const old = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(lockOf(stale), old, old);
  assert.ok(maybeRefresh(p, { env: envOf(stale), spawner }), 'a lock older than ten minutes does not block');
  assert.equal(spawned.length, 2);
});

test('AC 10: hb doctor starts the real detached refresh, which writes its entry and removes its lock', async () => {
  // A non-GitHub source is cached as unknown without a lookup, so the child reaches no network while still proving
  // the whole path: hb doctor, the trigger, the detached child with the project as its cwd, the lock and its release.
  const store = storeOf('ac10-e2e');
  const source = { type: 'git', url: 'https://gitlab.com/team/repo', constraint: '1.0.0' };
  const p = project({ remote: { kind: 'skills', source } });
  const env = { ...envOf(store), PATH: gitBin, ARCHON_HOME: path.join(TEST_TMP, 'archon-e2e') };
  const run = spawnSync(process.execPath, [CLI, 'doctor', '--project', p], { encoding: 'utf8', env, windowsHide: true, cwd: TEST_TMP });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^outdated: no pinned component could be checked/m);
  const file = entryOf(store, source);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && (!fs.existsSync(file) || fs.existsSync(lockOf(store)))) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(fs.existsSync(file), true, 'the detached refresh wrote its entry');
  assert.equal(fs.existsSync(lockOf(store)), false, 'the refresh removed its lock');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([entry.result.state, entry.result.reason], ['unknown', 'not checked: gitlab.com is not GitHub']);
});

test('AC 10: the refresh holds one lock, removes it, and takes over a stale one', async () => {
  const { lookups, calls } = fakes({ refs: { [URL_TAGGED]: refsTagged }, heads: { [URL_TAGGED]: second } });
  const p = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });
  const refsCalls = () => calls.filter(([kind]) => kind === 'refs').length;

  const firstStore = storeOf('ac10-lock-first');
  assert.deepEqual(await refresh(p, { env: envOf(firstStore), lookups }), { locked: false });
  assert.equal(fs.existsSync(lockOf(firstStore)), false, 'the lock was removed on exit');
  assert.equal(refsCalls(), 1);

  const secondStore = storeOf('ac10-lock-second');
  fs.mkdirSync(cacheOf(secondStore), { recursive: true });
  writeFile(lockOf(secondStore), '');
  assert.deepEqual(await refresh(p, { env: envOf(secondStore), lookups }), { locked: true });
  assert.equal(refsCalls(), 1, 'a live lock means no lookup');
  assert.equal(fs.existsSync(lockOf(secondStore)), true);

  const old = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(lockOf(secondStore), old, old);
  assert.deepEqual(await refresh(p, { env: envOf(secondStore), lookups }), { locked: false }, 'a stale lock is taken over');
  assert.equal(refsCalls(), 2);
  assert.equal(fs.existsSync(lockOf(secondStore)), false);
});

test('AC 11: HB_NO_UPDATE_CHECK looks up nothing and shows an uncached row as not checked', async () => {
  const store = storeOf('ac11');
  const { lookups, calls } = fakes({ refs: { [URL_TAGGED]: refsTagged }, heads: { [URL_TAGGED]: second } });
  const p = project({ up: gitComponent('fake/tagged', { constraint: '1.0.0' }) });
  const report = await outdatedReport(p, { env: envOf(store, true), lookups });
  assert.equal(calls.length, 0, 'nothing was looked up');
  assert.deepEqual([report.components[0].state, report.components[0].reason], ['unknown', 'not checked']);
  assert.equal(report.hostTools.every((t) => t.reason === 'not checked'), true);
  assert.equal(fs.existsSync(cacheOf(store)), false, 'nothing was written');

  const cli = cliRun(store, ['outdated', '--json', '--project', p], true);
  assert.equal(cli.status, 0, cli.stderr);
  const json = JSON.parse(cli.stdout);
  assert.deepEqual([json.components[0].state, json.components[0].reason], ['unknown', 'not checked']);
  assert.equal(fs.existsSync(cacheOf(store)), false);
});

test('AC 12 and 13: the rules and the docs describe the check, the cache, the variable and the weekly rule', () => {
  const doc = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const agents = doc('AGENTS.md');
  const skill = doc('components/delivery/skills/hb-delivery/SKILL.md');
  for (const text of [agents, skill]) {
    assert.match(text, /At least once a week/);
    assert.match(text, /after each acceptance batch/);
    assert.match(text, /hb outdated/);
    assert.match(text, /DH-151/);
    assert.match(text, /unless one is already open/);
  }
  const guide = doc('docs/guide.md');
  for (const pattern of [/hb outdated/, /cache\/outdated/, /HB_NO_UPDATE_CHECK/, /at most once a day/, /outdated: unavailable/, /is not in the store; run hb build or hb update/, /At least once a week/, /unless one is already open/]) {
    assert.match(guide, pattern);
  }
  const readme = doc('README.md');
  assert.match(readme, /hb outdated/);
  assert.match(readme, /HB_NO_UPDATE_CHECK/);
  assert.match(readme, /docs\/guide\.md#keeping-the-harness-up-to-date/);
});
