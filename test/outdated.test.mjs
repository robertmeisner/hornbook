// DH-177: explicit, read-only update checks with local upstream fixtures; no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { formatOutdated, hornbookSource, outdatedReport } from '../src/outdated.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { snapshotDir } from '../src/resolve.mjs';
import { storeDir, writeFile, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const URL_TAGGED = 'https://github.com/fake/tagged';
const URL_PLAIN = 'https://github.com/fake/plain';
const URL_GOOD = 'https://github.com/fake/good';
const URL_BAD = 'https://github.com/fake/bad';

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


// DH-1091: a project extending a pinned git base whose complete snapshot is in the store the in-process load reads.
const DOMAIN = 'git:fake/domain@0.1';
const URL_DOMAIN = 'https://github.com/fake/domain';
function domainProject() {
  const commit = 'd'.repeat(40);
  writeJson(path.join(snapshotDir(commit), 'harness.json'), { name: 'domain', version: '0.1.0', components: {} });
  writeFile(path.join(snapshotDir(commit), '.hb-complete'), '');
  const dir = project({}, { extends: DOMAIN });
  writeJson(path.join(dir, 'harness.lock.json'), { lockVersion: 1, name: 'outdated-fixture', fingerprint: 'x', components: {}, bases: { [DOMAIN]: { version: '0.1.0', tag: 'v0.1.0', commit } } });
  return dir;
}

test('DH-1091 AC 1-2: a pinned git base gets a row with its newest tag in the prefix and the newest beyond it', async () => {
  const dir = domainProject();
  const { lookups, calls } = fakes({ refs: { [URL_DOMAIN]: tagsText('v0.1.0', 'v0.1.1', 'v0.2.0') } });
  const report = await outdatedReport(dir, { env: envOf(storeOf('bases')), lookups });
  assert.deepEqual(report.bases, [{ id: DOMAIN, pin: '0.1.0', newest: '0.1.1', state: 'newer', link: `${URL_DOMAIN}/releases/tag/v0.1.1`, outside: '0.2.0' }]);
  assert.deepEqual(calls, [['refs', URL_DOMAIN]]);
  const lines = formatOutdated(report).split('\n').filter((line) => line.includes(DOMAIN));
  assert.equal(lines.length, 1);
  for (const word of ['0.1.0', '0.1.1', 'newer', '0.2.0']) assert.ok(lines[0].includes(word), `${word} in ${lines[0]}`);

  const quiet = fakes();
  const unchecked = await outdatedReport(dir, { env: envOf(storeOf('bases'), true), lookups: quiet.lookups });
  assert.deepEqual(unchecked.bases, [{ id: DOMAIN, pin: '0.1.0', newest: null, state: 'unknown', reason: 'not checked: HB_NO_UPDATE_CHECK', link: null }]);
  assert.equal(quiet.calls.length, 0);
});

test('DH-1091: a base is current with no outside tag when nothing is newer, and a commit pin is never compared', async () => {
  const dir = domainProject();
  const current = await outdatedReport(dir, { env: envOf(storeOf('bases-current')), lookups: fakes({ refs: { [URL_DOMAIN]: tagsText('v0.1.0') } }).lookups });
  assert.deepEqual([current.bases[0].state, current.bases[0].newest, 'outside' in current.bases[0]], ['current', '0.1.0', false]);
  const lock = path.join(dir, 'harness.lock.json');
  const pinned = JSON.parse(fs.readFileSync(lock, 'utf8'));
  pinned.bases[DOMAIN] = { version: 'dddddddddddd', tag: null, commit: 'd'.repeat(40) };
  writeJson(lock, pinned);
  const { lookups, calls } = fakes();
  const row = (await outdatedReport(dir, { env: envOf(storeOf('bases-commit')), lookups })).bases[0];
  assert.deepEqual([row.pin, row.state, row.reason], ['dddddddddddd', 'unknown', 'pinned to a commit']);
  assert.equal(calls.length, 0);
});

test('fresh rows use the current IDs including disabled and repeated sources', async () => {
  const dir = project({ old: gitComponent('fake/tagged', { constraint: '1.0.0' }), duplicate: { ...gitComponent('fake/tagged', { constraint: '1.0.0' }), enabled: false } });
  const { lookups, calls } = fakes({ refs: { [URL_TAGGED]: refsTagged } });
  const firstRows = await outdatedReport(dir, { env: envOf(storeOf('fresh')), lookups });
  assert.deepEqual(firstRows.components.map((r) => r.id), ['old', 'duplicate']);
  writeJson(path.join(dir, 'harness.json'), { name: 'outdated-fixture', version: '1.0.0', components: { renamed: gitComponent('fake/tagged', { constraint: '1.0.0' }) } });
  const secondRows = await outdatedReport(dir, { env: envOf(storeOf('fresh')), lookups });
  assert.deepEqual(secondRows.components.map((r) => r.id), ['renamed']);
  assert.equal(calls.length, 3);
  assert.equal(fs.existsSync(cacheOf(storeOf('fresh'))), false);
});

test('effective lookup URL is checked before touching any remote', async () => {
  const { lookups, calls } = fakes({ refs: { [URL_GOOD]: tagsText('v1.0.0', 'v1.1.0') } });
  const dir = project({
    good: gitComponent('fake/good', { constraint: '1.0.0' }),
    conflicting: gitComponent('fake/good', { url: 'https://gitlab.com/team/repo', constraint: '1.0.0' }),
    ambiguous: { kind: 'skills', source: { type: 'git', url: 'https://github.com.evil.example/fake/good', constraint: '1.0.0' } },
  });
  const rows = byId(await outdatedReport(dir, { env: envOf(storeOf('url')), lookups }));
  assert.equal(rows.good.state, 'newer');
  assert.equal(rows.conflicting.state, 'unknown');
  assert.equal(rows.ambiguous.state, 'unknown');
  assert.deepEqual(calls.map((c) => c[1]), [URL_GOOD]);
});

test('suppression, timeout and CLI are read-only', async () => {
  const store = storeOf('no-network');
  const dir = project({ up: gitComponent('fake/good', { constraint: '1.0.0' }) });
  const { lookups, calls } = fakes();
  const before = fs.readFileSync(path.join(dir, 'harness.json'), 'utf8');
  const rows = await outdatedReport(dir, { env: envOf(store, true), lookups });
  assert.equal(calls.length, 0);
  assert.match(rows.components[0].reason, /HB_NO_UPDATE_CHECK/);
  assert.match(formatOutdated(rows), /not checked/);
  const timed = await outdatedReport(dir, { env: envOf(store), lookups: { refs: () => { throw new Error('timed out'); } } });
  assert.match(timed.components[0].reason, /timed out/);
  const cli = cliRun(store, ['outdated', '--json', '--project', dir], true);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(JSON.parse(cli.stdout).components[0].reason, /HB_NO_UPDATE_CHECK/);
  assert.notEqual(cliRun(store, ['outdated', '--refresh', '--project', dir], true).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'), before);
  assert.equal(fs.existsSync(cacheOf(store)), false);
});

test('shipped guidance names explicit weekly updates and no automatic polling', () => {
  const doc = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const file of ['docs/agent-guide.md', 'components/delivery/skills/hb-delivery/coordinator-playbook.md']) {
    const text = doc(file);
    for (const pattern of [/At least once a week/, /hb outdated/, /builder and base/, /release notes/, /tracked normal task/, /activate right after it lands, with runs in flight/, /changelog/, /Implementation Notes/]) assert.match(text, pattern, file);
  }
  for (const file of ['bin/hb.mjs', 'src/doctor.mjs']) assert.doesNotMatch(doc(file), /maybeRefresh|doctorOutdated/);
});

test('Git URL rewriting cannot redirect tag or commit lookup to a local repository', async () => {
  const config = path.join(TEST_TMP, 'rewrite-gitconfig');
  const trace = path.join(TEST_TMP, 'rewrite-trace.jsonl');
  const upstream = 'https://github.com/fake/rewritten.git';
  const destination = pathToFileURL(tagged).href;
  execFileSync('git', ['config', '--file', config, `url.${destination}.insteadOf`, upstream], { windowsHide: true });
  const names = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TRACE2_EVENT'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_TRACE2_EVENT = trace;
    const dir = project({
      tags: { kind: 'skills', source: { type: 'git', url: upstream, constraint: '1.0.0' } },
      head: { kind: 'skills', source: { type: 'git', url: upstream, commit: first } },
    });
    const rows = byId(await outdatedReport(dir, { env: envOf(storeOf('rewrites')) }));
    assert.equal(rows.tags.state, 'unknown');
    assert.equal(rows.head.state, 'unknown');
    assert.match(rows.tags.reason, /not checked/);
    assert.match(rows.head.reason, /not checked/);
    const events = fs.readFileSync(trace, 'utf8');
    assert.doesNotMatch(events, /upload-pack/);
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    }
  }
});

test('an allowed Git rewrite checks the effective destination and looks up the original once', async () => {
  const original = 'https://github.com/fake/original';
  const effective = 'https://github.com/fake/actual';
  const calls = [];
  const dir = project({ pinned: { kind: 'skills', source: { type: 'git', url: original, constraint: '1.0.0' } } });
  const rows = await outdatedReport(dir, { env: envOf(storeOf('allowed-rewrite')), lookups: {
    effective: (url) => { calls.push(['effective', url]); return effective; },
    refs: (url) => { calls.push(['refs', url]); return tagsText('v1.1.0'); },
  } });
  assert.deepEqual(calls, [['effective', original], ['refs', original]]);
  assert.equal(rows.components[0].link, effective + '/releases/tag/v1.1.0');
});

// DH-1954: the row of hb itself. Only v<x.y.z> tags are published versions; the plain ones mark every release.
const URL_HB = 'https://github.com/fake/hb';
const hornbookOf = async (version, refs, { url = URL_HB, noCheck = false } = {}) => {
  const { lookups, calls } = fakes({ refs: refs === undefined ? {} : { [url]: refs } });
  const report = await outdatedReport(project({}), { env: envOf(storeOf('hornbook'), noCheck), lookups, hornbook: { version, url } });
  return { row: report.hornbook, text: formatOutdated(report), calls };
};

test('hornbook row', async () => {
  const refs = tagsText('v0.9.0', 'v0.10.0', '0.10.0', '0.11.0', 'v0.12.0-rc1');
  const link = `${URL_HB}/releases/tag/v0.10.0`;
  const { row, text } = await hornbookOf('0.9.0', refs);
  assert.deepEqual(row, { id: 'hornbook', pin: '0.9.0', newest: '0.10.0', state: 'newer', link });
  assert.match(text.split('\n').at(-1), new RegExp(`^hornbook +0\\.9\\.0 +0\\.10\\.0 +newer +${link}$`));
  for (const version of ['0.10.0', '0.11.0']) {
    const { row: r } = await hornbookOf(version, refs);
    assert.deepEqual([r.newest, r.state, r.link], ['0.10.0', 'current', link], version);
  }
  const base = { id: 'git:https://github.com/fake/base#1', pin: '1.0.0', newest: '1.0.0', state: 'current', link: null };
  assert.match(formatOutdated({ components: [], bases: [base], hornbook: row }).split('\n').at(-1), /^hornbook /, 'last after the bases too');
});

test('hornbook source', async (t) => {
  const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const dir = project({});
  initRepo(dir);
  sh(dir, 'remote', 'add', 'origin', 'https://github.com/fake/origin');
  writeJson(path.join(dir, 'package.json'), { version: '9.9.9', repository: 'https://github.com/fake/project', devDependencies: { hornbook: 'git+https://github.com/fake/entry#v9.9.9' } });
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(dir);
  const { lookups, calls } = fakes({ refs: { [own.repository]: tagsText('v0.0.1') } });
  const { hornbook } = await outdatedReport(dir, { env: envOf(storeOf('source')), lookups, hornbook: hornbookSource() });
  assert.deepEqual(calls, [['refs', own.repository]]);
  assert.deepEqual([hornbook.pin, hornbook.state], [own.version, 'current']);

  const cli = cliRun(storeOf('source'), ['outdated', '--json', '--project', dir], true);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).hornbook.pin, own.version, 'the command passes the source');

  writeJson(path.join(dir, 'package.json'), { version: '1.2.3', repository: { type: 'git', url: 'git+https://github.com/fake/fork.git' } });
  assert.deepEqual(hornbookSource(dir), { version: '1.2.3', url: 'https://github.com/fake/fork.git' }, 'the object form npm writes');
});

test('hornbook unknown', async () => {
  const cases = [
    ['no published tag', /no published version/, tagsText('0.10.0', '0.11.0')],
    ['not on GitHub', /not an unambiguous GitHub repository/, tagsText('v9.0.0'), { url: 'https://example.invalid/hb' }],
    ['no address', /not an unambiguous GitHub repository/, undefined, { url: null }],
    ['failed lookup', /unreachable/, undefined],
    ['switched off', /HB_NO_UPDATE_CHECK/, tagsText('v9.0.0'), { noCheck: true }],
  ];
  for (const [label, reason, refs, options] of cases) {
    const { row, text, calls } = await hornbookOf('0.9.0', refs, options);
    assert.deepEqual([row.pin, row.newest, row.state, row.link], ['0.9.0', null, 'unknown', null], label);
    assert.match(row.reason, reason, label);
    assert.match(text.split('\n').at(-1), /^hornbook +0\.9\.0 +- +unknown \(/, label);
    if (options) assert.deepEqual(calls, [], `${label}: no lookup`);
  }
});
