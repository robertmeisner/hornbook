// DH-1802: Archon 0.18.0 deletes an ended run's files after 14 days unless its home's config.yaml turns retention off.
// hb reads those files, so installTools writes `retention:` / `days: false` into every 0.18.0 or later engine home it
// provisions, and leaves a home's own retention setting and older engines' homes alone. Provider registration is stubbed;
// the opt-in real-engine case (HB_DH1131_REAL_ARCHON_TEST=1) shows the lock's engine accepts the file hb wrote.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { installTools } from '../src/archon.mjs';
import { engineHome } from '../src/archon-home.mjs';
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
