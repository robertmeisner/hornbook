// DH-1802: Archon 0.18.0 deletes an ended run's files after 14 days unless its home's config.yaml turns retention off.
// hb reads those files, so installTools writes `retention:` / `days: false` into every 0.18.0 or later engine home it
// provisions, and leaves a home's own retention setting and older engines' homes alone. Provider registration is stubbed;
// the opt-in real-engine case (HB_DH1131_REAL_ARCHON_TEST=1) shows the lock's engine accepts the file hb wrote.
// DH-3169: the first setup of a newer engine's folder also takes over the person's .env and config.yaml, once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { installTools } from '../src/archon.mjs';
import { PROVIDER_RECEIPTS, engineHome } from '../src/archon-home.mjs';
import { signInElsewhere } from '../src/sign-in.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { enginePath, pinnedEngine } from './archon-fixtures.mjs';

const platform = `${process.platform}-${process.arch}`;
const OFF = 'retention:\n  days: false\n';

// A project whose active release pins Archon `version`, with a stand-in binary installed, in a fresh HB_HOME and base.
function setup(version) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `retention-${version}-`));
  process.env.HB_HOME = path.join(root, 'hb-home');
  process.env.ARCHON_HOME = path.join(root, 'archon-base');
  const tool = { version, bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', tools: { archon: tool }, archon: { provider: 'claude' } });
  placeStandIn(toolPath('archon', tool));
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

test('an old .env that cannot be read stops the setup, names the file and leaves no new folder', async () => {
  const blocks = [(file) => fs.mkdirSync(file)];
  if (process.platform !== 'win32') blocks.push((file) => fs.symlinkSync(`${file}-gone`, file)); // Windows asks for a right to link
  for (const block of blocks) {
    const { p, home } = setup('0.21.2');
    const file = path.join(engineFolder(home, '0.20.2', { 'config.yaml': SETTINGS }), '.env');
    block(file);
    await assert.rejects(printed(p), (e) => e.message.includes(file));
    assert.ok(!fs.existsSync(home));
  }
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
