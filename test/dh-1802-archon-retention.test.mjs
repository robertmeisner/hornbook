// DH-1802: Archon 0.18.0 deletes an ended run's files after 14 days unless its home's config.yaml turns retention off.
// hb reads those files, so installTools writes `retention:` / `days: false` into every 0.18.0 or later engine home it
// provisions, and leaves a home's own retention setting and older engines' homes alone. Provider registration is stubbed;
// the opt-in real-engine case (HB_DH1131_REAL_ARCHON_TEST=1) shows the lock's engine accepts the file hb wrote.
// DH-3169: the first setup of a newer engine's folder also takes over the person's .env and config.yaml, once.
// DH-3172: they come from the folder of the engine the project used until now, which active.json names, and from the newest
// older folder only when it names none. At a move to another engine hb says in one line per file that the two differ.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { installTools } from '../src/archon.mjs';
import { PROVIDER_RECEIPTS, engineHome } from '../src/archon-home.mjs';
import { activate, readActive, releasePath } from '../src/project.mjs';
import { signInElsewhere } from '../src/sign-in.mjs';
import { toolPath } from '../src/tools.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { enginePath, pinnedEngine } from './archon-fixtures.mjs';

const platform = `${process.platform}-${process.arch}`;
const OFF = 'retention:\n  days: false\n';

const engineTool = (version) => ({ version, bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } });
// A fresh HB_HOME and Archon base.
function freshRoot(name) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `retention-${name}-`));
  process.env.HB_HOME = path.join(root, 'hb-home');
  process.env.ARCHON_HOME = path.join(root, 'archon-base');
  return root;
}
const release = (p, id, version) => writeJson(path.join(p, `.harness/releases/${id}/release.json`), { id, tools: { archon: engineTool(version) }, archon: { provider: 'claude' } });
// A project whose active release pins Archon `version`, with a stand-in binary installed, in a fresh HB_HOME and base.
function setup(version, history) {
  const p = path.join(freshRoot(version), 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test', ...(history && { history }) });
  release(p, 'test', version);
  placeStandIn(toolPath('archon', engineTool(version)));
  return { p, home: engineHome(version) };
}
const provision = (p) => installTools(p, { exec: () => {}, announce: () => {} });
const config = (home) => path.join(home, 'config.yaml');

test('a fresh 0.18.0 engine home turns Archon run-file retention off', async () => {
  const { p, home } = setup('0.18.0');
  await provision(p);
  assert.equal(fs.readFileSync(config(home), 'utf8'), OFF);
  await provision(p);
  assert.equal(fs.readFileSync(config(home), 'utf8'), OFF, 'a second provisioning adds nothing');
});

test("a 0.18.0 home's own retention setting is kept byte for byte, and other settings gain the key", async () => {
  const own = setup('0.18.0');
  const mine = '# my home\nretention:\n  days: 30\n';
  fs.mkdirSync(own.home, { recursive: true });
  fs.writeFileSync(config(own.home), mine);
  await provision(own.p);
  assert.equal(fs.readFileSync(config(own.home), 'utf8'), mine);

  // A commented or nested `retention:` is not the home's setting, so the key is appended after the existing text.
  const other = setup('0.18.0');
  const text = '# retention:\n#   days: 7\nassistants:\n  retention: x';
  fs.mkdirSync(other.home, { recursive: true });
  fs.writeFileSync(config(other.home), text);
  await provision(other.p);
  assert.equal(fs.readFileSync(config(other.home), 'utf8'), `${text}\n${OFF}`);
});

test('a 0.17.2 engine home gets no retention key', async () => {
  const { p, home } = setup('0.17.2');
  await provision(p);
  assert.ok(fs.existsSync(home), 'the home was provisioned');
  assert.ok(!fs.existsSync(config(home)) || !/^retention\s*:/m.test(fs.readFileSync(config(home), 'utf8')));
});

test('an unreadable config.yaml stops provisioning, naming the file', async () => {
  const { p, home } = setup('0.18.0');
  fs.mkdirSync(config(home), { recursive: true }); // a folder where the file belongs cannot be read
  await assert.rejects(provision(p), (e) => e.message.includes(config(home)));
});

const KEY = 'invented-key-3169';
const ENV = `# my key\nANTHROPIC_API_KEY=${KEY}\n`;
const SETTINGS = '# mine\nassistants:\n  claude:\n    model: sonnet\n';
// An engine folder beside the one `home` names, holding `files`.
function engineFolder(home, name, files) {
  const dir = path.join(path.dirname(home), name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text, { mode: 0o644 });
  return dir;
}
// Sets the engine folder up and returns every line hb printed.
async function printed(p) {
  const lines = [];
  await installTools(p, { exec: () => {}, announce: (line) => lines.push(line) });
  return lines;
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test("a newer engine's folder takes over the key and the settings of the newest older one, and says so without them", async () => {
  const { p, home } = setup('0.21.2');
  engineFolder(home, '0.9.0', { '.env': 'ANTHROPIC_API_KEY=invented-older\n' });
  const old = engineFolder(home, '0.20.2', { '.env': ENV, 'config.yaml': SETTINGS });
  for (const other of ['0.22.0', '0.21.0-copy', 'backup']) engineFolder(home, other, { '.env': 'ANTHROPIC_API_KEY=invented-other\n' });
  const lines = await printed(p);

  assert.ok(fs.existsSync(path.join(home, '.env')), 'the new folder has the .env');
  assert.equal(read(home, '.env'), ENV);
  assert.equal(signInElsewhere('claude', { HOME: p, USERPROFILE: p, ARCHON_HOME: home }, p), true);
  assert.equal(read(home, 'config.yaml'), `${SETTINGS}${OFF}`);
  if (process.platform !== 'win32') for (const file of ['.env', 'config.yaml']) assert.equal(fs.statSync(path.join(home, file)).mode & 0o077, 0, file);

  const said = lines.filter((line) => line.includes(old));
  assert.equal(said.length, 1, lines.join('\n'));
  for (const part of ['.env', 'config.yaml', home]) assert.ok(said[0].includes(part), said[0]);
  assert.doesNotMatch(lines.join('\n'), new RegExp(`${KEY}|ANTHROPIC_API_KEY`));
  assert.deepEqual([read(old, '.env'), read(old, 'config.yaml')], [ENV, SETTINGS], 'the old folder is only read');
});

test('a file the new engine folder already has stays, and the line names only the file that was taken over', async () => {
  const { p, home } = setup('0.21.2');
  const old = engineFolder(home, '0.20.2', { '.env': ENV, 'config.yaml': SETTINGS });
  const mine = 'ANTHROPIC_API_KEY=invented-newer';
  engineFolder(home, '0.21.2', { '.env': mine });
  const said = (await printed(p)).filter((line) => line.includes(old));
  assert.equal(read(home, '.env'), mine);
  assert.equal(read(home, 'config.yaml'), `${SETTINGS}${OFF}`);
  assert.equal(said.length, 1);
  assert.match(said[0], /config\.yaml/);
  assert.doesNotMatch(said[0], /\.env/);
});

test('an old file with only comments and the lines hb wrote is neither taken over nor named', async () => {
  const comments = `# Archon's own comment lines\n\n${OFF}`;
  const none = setup('0.21.2');
  const quiet = engineFolder(none.home, '0.20.2', { '.env': '# no key yet\n', 'config.yaml': comments });
  assert.deepEqual((await printed(none.p)).filter((line) => line.includes(quiet)), []);
  assert.ok(!fs.existsSync(path.join(none.home, '.env')));
  assert.equal(read(none.home, 'config.yaml'), OFF);

  // The usual case: a key beside the config.yaml that hb wrote.
  const key = setup('0.21.2');
  const old = engineFolder(key.home, '0.20.2', { '.env': ENV, 'config.yaml': comments });
  const said = (await printed(key.p)).filter((line) => line.includes(old));
  assert.equal(said.length, 1);
  assert.match(said[0], /\.env/);
  assert.doesNotMatch(said[0], /config\.yaml/);
  assert.equal(read(key.home, 'config.yaml'), OFF);
});

test('an engine folder that already has a provider gets no key later', async () => {
  const { p, home } = setup('0.21.2');
  engineFolder(home, '0.20.2', { '.env': ENV });
  writeJson(path.join(home, ...PROVIDER_RECEIPTS, 'claude', 'receipt.json'), { tag: 'v0.21.2', descriptor: { id: 'claude', protocol: 8 }, manifest: {} });
  await printed(p);
  assert.ok(!fs.existsSync(path.join(home, '.env')));
});

const posix = process.platform !== 'win32'; // Windows asks for a right to link, and has no pipes or modes of this kind
const locks = posix && process.getuid() !== 0; // root may enter every folder
test('an old .env that cannot be read stops the setup, names the file and leaves no new folder', async () => {
  const blocks = [
    (file) => fs.mkdirSync(file),
    // Copied without a word before DH-3172; only a file longer than the longest text of Node (600 MiB) gave a raw error.
    (file) => fs.writeFileSync(file, `${ENV}#${'x'.repeat(1024 * 1024)}\n`),
    ...(posix ? [(file) => fs.symlinkSync(`${file}-gone`, file), (file) => execFileSync('mkfifo', [file], { windowsHide: true })] : []),
    ...(locks ? [(file) => { fs.writeFileSync(file, ENV); fs.chmodSync(path.dirname(file), 0o600); }] : []),
  ];
  for (const block of blocks) {
    const { p, home } = setup('0.21.2');
    const dir = engineFolder(home, '0.20.2', { 'config.yaml': SETTINGS });
    const file = path.join(dir, '.env');
    block(file);
    try {
      await assert.rejects(printed(p), (e) => e.message.includes(`cannot read ${file}, which hb takes over`), String(block));
    } finally { fs.chmodSync(dir, 0o700); }
    assert.ok(!fs.existsSync(home), String(block));
  }
});

const OTHER = 'ANTHROPIC_API_KEY=invented-other\n';
const moved = (engine, from) => [{ release: 'test', from: 'gone', engine, fromEngine: from }];

test('the engine the project used until now decides which key moves along', async () => {
  // [the engine set up, the history, the old folders, the key the new folder gets, a release folder still there]
  const rows = {
    'the last other engine holds nothing': ['0.21.2', moved('0.21.2', '0.20.2'), { '0.20.2': {}, '0.21.0': { '.env': OTHER } }, null],
    'an older entry names no engine, its release folder does': ['0.21.2', [{ release: 'test', from: 'old' }], { '0.20.2': { '.env': ENV }, '0.21.0': { '.env': OTHER } }, ENV, ['old', '0.20.2']],
    'an entry nobody can tell comes before a known engine': ['0.21.2', [{ release: 'mid', from: 'old', fromEngine: '0.20.2' }, { release: 'test', from: 'mid', engine: '0.21.2' }], { '0.20.2': { '.env': ENV }, '0.21.0': { '.env': OTHER } }, OTHER],
    'a name that is no folder name counts as none': ['0.21.2', moved('0.21.2', '../elsewhere'), { '0.21.0': { '.env': OTHER } }, OTHER],
    'the engine used until now is newer': ['0.20.2', moved('0.20.2', '0.21.2'), { '0.21.2': { '.env': ENV }, '0.18.0': { '.env': OTHER } }, null],
    'the engine used until now is Archon 0.14.0': ['0.21.2', moved('0.21.2', '0.14.0'), { '0.20.2': { '.env': OTHER } }, null],
  };
  for (const [name, [version, history, folders, key, left]] of Object.entries(rows)) {
    const { p, home } = setup(version, history);
    if (left) release(p, ...left);
    for (const [folder, files] of Object.entries(folders)) engineFolder(home, folder, files);
    await printed(p);
    assert.equal(fs.existsSync(path.join(home, '.env')) ? read(home, '.env') : null, key, name);
  }
});

test('a linked old .env is copied as a file of its own', { skip: !posix }, async () => {
  const { p, home } = setup('0.21.2');
  const dir = engineFolder(home, '0.20.2', { 'my-key': ENV });
  fs.symlinkSync('my-key', path.join(dir, '.env'));
  await printed(p);
  assert.equal(read(home, '.env'), ENV);
  assert.ok(fs.lstatSync(path.join(home, '.env')).isFile());
});

test('a setup that is cut off leaves no copy of a key, and the next one removes what a killed one left', async (t) => {
  const { p, home } = setup('0.21.2');
  engineFolder(home, '0.20.2', { '.env': ENV, 'config.yaml': SETTINGS });
  const write = fs.writeFileSync;
  const full = t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (!path.basename(String(file)).startsWith('config.yaml')) return write(file, ...rest);
    write(file, '');
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  await assert.rejects(printed(p), /ENOSPC/);
  full.mock.restore();
  assert.deepEqual(fs.readdirSync(home), []);

  const GONE = 2 ** 22 + 12345; // above the largest pid Linux gives out
  const copies = [`.env.${GONE}.tmp`, `config.yaml.${GONE}.tmp`, `.env.${process.ppid}.tmp`];
  engineFolder(home, '0.21.2', Object.fromEntries(copies.map((name) => [name, ENV])));
  await printed(p);
  assert.deepEqual(fs.readdirSync(home).sort(), ['.env', copies[2], 'config.yaml'], 'the copy of a process at work stays');
});

test('the retention lines replace config.yaml as a whole, with its rights, and a link stays a link', async () => {
  const { p, home } = setup('0.21.2');
  engineFolder(home, '0.21.2', { 'config.yaml': SETTINGS });
  fs.linkSync(config(home), path.join(home, 'reader'));
  if (posix) fs.chmodSync(config(home), 0o664);
  await provision(p);
  assert.equal(read(home, 'reader'), SETTINGS, 'whoever has the old file open still reads all of it');
  assert.equal(read(home, 'config.yaml'), `${SETTINGS}${OFF}`);
  if (!posix) return;
  assert.equal(fs.statSync(config(home)).mode & 0o777, 0o664);

  for (const text of [SETTINGS, null]) { // null: the link leads to a file that is not there yet
    const linked = setup('0.21.2');
    engineFolder(linked.home, '0.21.2', text === null ? {} : { mine: text });
    fs.symlinkSync('mine', config(linked.home));
    await provision(linked.p);
    assert.equal(fs.readlinkSync(config(linked.home)), 'mine');
    assert.equal(read(linked.home, 'mine'), `${text ?? ''}${OFF}`);
    assert.deepEqual(fs.readdirSync(linked.home).sort(), ['config.yaml', 'mine']);
  }
});

// One project with a release on each of two engines, built once: the first is active, the second installed. Its history
// was written before a release named its engine. Every case below works in a copy.
const [R1, R2] = ['shop-1.0.0', 'shop-2.0.0'];
const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const applyOptions = { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'claude:test' };
let template;
before(async () => {
  template = path.join(freshRoot('template'), 'p');
  const git = (...args) => execFileSync('git', args, { stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main', template);
  git('init', '-q', '--bare', '-b', 'main', `${template}.git`);
  for (const args of [['config', 'user.name', 'Test'], ['config', 'user.email', 'test@example.com'], ['remote', 'add', 'origin', `${template}.git`]]) git('-C', template, ...args);
  for (const [id, engine] of [[R1, '0.20.2'], [R2, '0.21.2']]) {
    writeJson(path.join(template, 'hornbook.json'), { name: 'shop', version: id.slice(5), agents: ['claude'], checks: { test: 'true' },
      components: { policy: { kind: 'policy', source: { type: 'local', path: path.resolve(import.meta.dirname, '../components/policy') } } } });
    await applyProject(template, applyOptions);
    pinEngine(template, id, engine);
  }
  activate(template, R1);
  const file = path.join(template, '.hornbook/active.json');
  const active = readJson(file);
  for (const entry of active.history) { delete entry.engine; delete entry.fromEngine; }
  writeJson(file, active);
});
// release.json is outside the content hash, so the engine can be named after the build.
function pinEngine(p, id, engine) {
  const file = path.join(releasePath(p, id), 'release.json');
  writeJson(file, { ...readJson(file), tools: { archon: engineTool(engine) }, archon: { provider: 'claude' } });
}

// A copy of that project, moving from `from` to `to`, with the files each engine's folder holds (null: no such folder).
// The new folder has a provider unless `ready` is false.
function switching(old, next, { from = '0.20.2', to = '0.21.2', ready = true } = {}) {
  const p = path.join(freshRoot('switch'), 'p');
  fs.cpSync(template, p, { recursive: true });
  pinEngine(p, R1, from);
  pinEngine(p, R2, to);
  const [a, b] = [engineHome(from), engineHome(to)];
  for (const [dir, files] of [[a, old], [b, next]]) if (files) engineFolder(path.join(path.dirname(dir), 'x'), path.basename(dir), files);
  if (ready) writeJson(path.join(b, ...PROVIDER_RECEIPTS, 'claude', 'receipt.json'), { tag: `v${to}`, descriptor: { id: 'claude', protocol: 8 }, manifest: {} });
  placeStandIn(toolPath('archon', engineTool(to)));
  return { p, a, b, about: (text, file) => text.split('\n').filter((line) => line.includes(path.join(a, file)) && line.includes(path.join(b, file))) };
}
const hbActivate = (p, id = R2) => spawnSync(process.execPath, [HB, 'activate', id], { cwd: p, encoding: 'utf8', windowsHide: true });
// What activate() prints in this process, for a row that needs no command of its own.
function saidBy(t, fn) {
  const said = t.mock.method(console, 'error', () => {});
  try { fn(); return said.mock.calls.map((c) => c.arguments[0]).join('\n'); } finally { said.mock.restore(); }
}
const SECRET = /invented|ANTHROPIC|sonnet|assistants/;

test('hb activate says in one line per file that another key or setting counts from now on', async (t) => {
  const rows = {
    'another key': [{ '.env': ENV }, { '.env': OTHER }, ['.env']],
    'a key removed since': [{}, { '.env': ENV }, ['.env']],
    'a key missing in the new folder': [{ '.env': ENV, 'config.yaml': SETTINGS }, { 'config.yaml': `${SETTINGS}${OFF}` }, ['.env']],
    'another setting': [{ '.env': ENV, 'config.yaml': SETTINGS }, { '.env': ENV, 'config.yaml': OFF }, ['config.yaml']],
  };
  for (const [name, [old, next, differ]] of Object.entries(rows)) {
    const { p, a, b, about } = switching(old, next);
    const r = hbActivate(p);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).id, R2);
    for (const file of ['.env', 'config.yaml']) {
      const lines = about(r.stderr, file);
      assert.equal(lines.length, differ.includes(file) ? 1 : 0, `${name}, ${file}: ${r.stderr}`);
      for (const line of lines) assert.match(line, /counts from now on/);
    }
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, SECRET, name);
    for (const [dir, files] of [[a, old], [b, next]]) for (const file of ['.env', 'config.yaml']) assert.equal(fs.existsSync(path.join(dir, file)) ? read(dir, file) : undefined, files[file], `${name}: ${file} is unchanged`);
  }

  // Back to an older engine, and to and from Archon 0.14.0, whose folder is the base itself.
  for (const [from, to] of [['0.21.2', '0.20.2'], ['0.14.0', '0.21.2'], ['0.21.2', '0.14.0']]) {
    const { p, about } = switching({ '.env': ENV }, { '.env': OTHER }, { from, to });
    assert.equal(about(saidBy(t, () => activate(p, R2)), '.env').length, 1, `${from} to ${to}`);
  }
});

test('a file that cannot be read at the switch is named as not compared and stops nothing', () => {
  const { p, a, about } = switching({}, { '.env': ENV });
  fs.mkdirSync(path.join(a, '.env'));
  const r = hbActivate(p);
  assert.equal(r.status, 0, r.stderr);
  const lines = about(r.stderr, '.env');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /could not compare/);
  assert.doesNotMatch(r.stderr, SECRET);
});

test('nothing is said when nothing changed for the person', async (t) => {
  const rows = {
    'comments, blank lines and the retention lines': [{ '.env': ENV, 'config.yaml': SETTINGS }, { '.env': `\r\n${ENV.replace('my key', 'the key').replaceAll('\n', '\r\n')}`, 'config.yaml': `# other\n${SETTINGS}\n${OFF}` }],
    'only comments on one side': [{ '.env': '# no key\n' }, { 'config.yaml': OFF }],
    'no folder of the engine used until now on this computer': [null, { '.env': ENV }],
  };
  for (const [name, [old, next]] of Object.entries(rows)) {
    const { p, a } = switching(old, next);
    assert.ok(!saidBy(t, () => activate(p, R2)).includes(a), name);
  }

  // hb apply switches first and sets the new folder up after that, so the comparison waits for the copy.
  const { p, a, b, about } = switching({ '.env': ENV }, null, { ready: false });
  const lines = [];
  const said = t.mock.method(console, 'error', (line) => lines.push(line));
  await applyProject(p, { ...applyOptions, installTools: (dir, options) => installTools(dir, { ...options, exec: () => {} }) });
  said.mock.restore();
  assert.equal(readActive(p).release, R2);
  assert.equal(read(b, '.env'), ENV);
  assert.equal(lines.filter((line) => line.includes(`took over .env from ${a}`)).length, 1);
  assert.deepEqual(about(lines.join('\n'), '.env'), []);
});

test('the key of the engine used until now moves along on a computer that got the update by a pull', async () => {
  const { p, a, b } = switching({ '.env': ENV }, null, { ready: false });
  engineFolder(a, '0.21.0', { '.env': OTHER });
  activate(p, R2);
  fs.rmSync(releasePath(p, R1), { recursive: true }); // an update takes the older release's folder out of Git
  await printed(p);
  assert.equal(read(b, '.env'), ENV);
});

test('a first setup after Archon 0.14.0 copies nothing and says that the key in its folder no longer counts', async () => {
  const { p, about } = switching({ '.env': ENV }, null, { from: '0.14.0', ready: false });
  activate(p, R2);
  const lines = (await printed(p)).join('\n');
  assert.equal(about(lines, '.env').length, 1, lines);
  assert.doesNotMatch(lines, SECRET);
});

const PIN = pinnedEngine().version;
const BIN = enginePath(PIN);
test(`the lock's Archon ${PIN} reads the config.yaml hb wrote and keeps run files`, {
  skip: process.env.HB_DH1131_REAL_ARCHON_TEST !== '1' ? 'opt-in: HB_DH1131_REAL_ARCHON_TEST=1' : !fs.existsSync(BIN) && `run node scripts/ci-prepare.mjs (${BIN})`,
}, async () => {
  const { p, home } = setup(PIN);
  await provision(p);
  assert.equal(fs.readFileSync(config(home), 'utf8'), OFF);
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'retention-project-'));
  spawnSync('git', ['init', '-q'], { cwd: project, windowsHide: true });
  const archon = (args) => spawnSync(BIN, args, { cwd: project, encoding: 'utf8', env: { ...process.env, ARCHON_HOME: home }, timeout: 60_000, windowsHide: true });
  const list = archon(['workflow', 'list', '--json']);
  assert.equal(list.status, 0, `${list.stdout}\n${list.stderr}`);
  assert.doesNotMatch(`${list.stdout}${list.stderr}`, /Invalid retention config/);
  const listing = archon(['workflow', 'cleanup', '--retention']);
  assert.equal(listing.status, 2, `${listing.stdout}\n${listing.stderr}`);
  assert.equal(listing.stderr.trim(), `Error: Run-file retention is off (retention.days: false in ${config(home)}).`);
});
