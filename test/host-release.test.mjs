// release.json is not covered by the release content hash, so every field a check, wait or delivery uses is proven by a
// file the release does record: gates, sessions and node bindings by its rendered workflows read with the recorded
// host's parser, and tools by the pinned lock. These are the disposable release fixtures for that verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkGateRules, checkSessionRules } from '../src/build.mjs';
import { releaseFacts, releaseTools } from '../src/host.mjs';
import { parseNodes } from '../src/models.mjs';
import { sha256 } from '../src/util.mjs';
import { PLATFORM, gateWorkflow, releaseContent, writeLock, writeWorkflow, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { removeFolder } from './remove-folder.mjs';
import { madeHere } from './test-root.mjs';

const parser = { checkGateRules, checkSessionRules, parseNodes };
const base = process.env.HB_TEST_TMP ?? path.join(os.tmpdir(), 'hb-test-tmp');
fs.mkdirSync(base, { recursive: true });
const root = fs.mkdtempSync(path.join(base, madeHere('host-release-')));
test.after(() => removeFolder(root));

let n = 0;
const node = (id, keys) => `  - id: ${id}\n${Object.entries(keys).map(([k, v]) => `    ${k}: ${v}\n`).join('')}`;
const prompt = (id, keys = {}) => node(id, { prompt: 'test', context: 'fresh', ...keys });
const testHome = path.join(root, 'fixture home');
const savedHome = process.env.HB_HOME;
process.env.HB_HOME = testHome;
test.after(() => { if (savedHome === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = savedHome; });
const fixtureBin = path.join(testHome, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
fs.mkdirSync(path.dirname(fixtureBin), { recursive: true });
placeStandIn(fixtureBin);
const tool = (version = '0.14.0') => ({ version, bin: { [PLATFORM]: path.basename(process.execPath) } });

// A release folder whose release.json facts are what its own rendered workflows and pinned lock record.
function fixture({ gates = { w: ['gate'] }, texts = {}, tools = {}, release = {} } = {}) {
  const dir = path.join(root, `release-${++n}`);
  const facts = writeWorkflows(dir, gates, texts);
  const lockFingerprint = Object.keys(tools).length ? writeLock(dir, tools) : undefined;
  const record = {
    id: `fixture-${n}`,
    content: releaseContent(dir),
    ...(lockFingerprint ? { lockFingerprint } : {}),
    gates: facts.gates,
    sessions: facts.sessions,
    ...(Object.keys(tools).length ? { tools: structuredClone(tools) } : {}),
    ...release,
  };
  const file = path.join(dir, 'release.json');
  fs.writeFileSync(file, JSON.stringify(record));
  return { dir, record, facts, write: (value) => fs.writeFileSync(file, JSON.stringify(value)) };
}

const withSession = () => gateWorkflow(['gate'], { name: 'w' }) + prompt('review-r1', { provider: 'codex', model: '"gpt-5"' });

test('derives gates, sessions, node models and tools from the files the release records', () => {
  const tools = { archon: tool() };
  const f = fixture({
    texts: { w: withSession() },
    tools,
    release: { archon: { models: { w: { review: { provider: 'codex', model: 'gpt-5' } } } } },
  });
  assert.deepEqual(releaseFacts(f.record, f.dir, parser), {
    gates: { w: ['gate'] },
    sessions: { w: { 'review-r1': 'fresh' } },
    models: { w: { review: { provider: 'codex', model: 'gpt-5' } } },
    tools: { archon: { ...tools.archon, version: '0.14.0' } },
  });
});

test('refuses a gates, sessions or node binding that disagrees with the rendered workflows', () => {
  const f = fixture({ texts: { w: withSession() }, release: { archon: { models: { w: { review: { provider: 'codex', model: 'gpt-5' } } } } } });
  const fails = (edit, pattern) => {
    const record = structuredClone(f.record);
    edit(record);
    assert.throws(() => releaseFacts(record, f.dir, parser), pattern);
  };
  fails((r) => { r.gates.w = ['other']; }, /gates cannot be verified from its recorded release files \(release\.json disagrees with the gates in its rendered workflows\)/);
  fails((r) => { r.sessions.w = { 'review-r1': { resume: 'gate' } }; }, /sessions cannot be verified .*release\.json disagrees with the sessions/);
  fails((r) => { delete r.sessions.w; }, /sessions cannot be verified/);
  fails((r) => { r.archon.models.w.review.model = 'other'; }, /archon\.models cannot be verified .*disagrees with the provider bindings/);
  fails((r) => { delete r.archon.models; }, /archon\.models cannot be verified .*records no mapping/);
  assert.throws(() => releaseFacts(structuredClone({ ...f.record, gates: { w: ['other'] } }), f.dir, parser), /nothing was started and no receipt was written; restore .*release-\d+ from the recorded local release and retry/);
});

test('refuses tools the pinned lock cannot prove, and needs no lock when no tools are recorded', () => {
  const tools = { archon: tool() };
  const f = fixture({ tools });
  const fails = (edit, pattern) => {
    const record = structuredClone(f.record);
    edit(record);
    assert.throws(() => releaseFacts(record, f.dir, parser), pattern);
  };
  fails((r) => { r.tools.archon.version = '9.9.9'; }, /tools cannot be verified .*archon records version "9\.9\.9" but the lock pins "0\.14\.0"/);
  fails((r) => { r.tools.extra = tool(); }, /release\.json records archon, extra but the lock pins archon/);
  fails((r) => { r.tools.archon.bin = {}; }, /archon records no executable names/);
  fails((r) => { r.tools.archon.bin = { linux: '../archon' }; }, /archon records an unsafe executable name for linux/);
  // DH-1563: one wrapper folder plus a file name, as Pi's Unix archives unpack, is the only deeper path accepted.
  for (const file of ['../x', '/x', 'C:x', 'a/b/c', '']) fails((r) => { r.tools.archon.bin = { linux: file }; }, /archon records an unsafe executable name for linux/);
  const wrapped = fixture({ tools: { pi: { version: '1.8.0', bin: { [PLATFORM]: 'pi/pi' } } } });
  assert.equal(releaseTools(wrapped.record, wrapped.dir).pi.bin[PLATFORM], 'pi/pi');
  fails((r) => { r.lockFingerprint = '0'.repeat(64); }, /its lock does not hash to the recorded lock fingerprint/);
  fs.rmSync(path.join(f.dir, 'harness.lock.json'));
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /harness\.lock\.json is missing or unreadable/);
  fs.writeFileSync(path.join(f.dir, 'harness.lock.json'), '{');
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /harness\.lock\.json is missing or unreadable/);
  fs.writeFileSync(path.join(f.dir, 'harness.lock.json'), JSON.stringify({ components: { archon: null } }));
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /its lock is malformed/);
  // A release that declares no tools carries no tool fact, so it needs no lock.
  const plain = fixture();
  assert.deepEqual(releaseFacts(plain.record, plain.dir, parser).tools, {});
});

test('refuses a recorded field the recorded builder cannot read, and accepts an absent one', () => {
  const f = fixture({ texts: { w: withSession() } });
  assert.throws(() => releaseFacts(f.record, f.dir, { checkGateRules }), /sessions for w cannot be verified .*the recorded builder cannot read them; retain its host snapshot with hb host import/);
  const plain = fixture();
  assert.doesNotThrow(() => releaseFacts(plain.record, plain.dir, { checkGateRules }));
  assert.throws(() => releaseFacts(plain.record, plain.dir, {}), /gates cannot be verified .*the recorded builder cannot parse rendered workflows; retain its host snapshot with hb host import/);
  const modeled = fixture({ texts: { w: withSession() }, release: { archon: { models: { w: { review: { provider: 'codex', model: 'gpt-5' } } } } } });
  assert.throws(() => releaseFacts(modeled.record, modeled.dir, { checkGateRules, checkSessionRules }), /archon\.models cannot be verified .*cannot read node bindings/);
});

test('refuses a rendered workflow its recorded builder cannot parse, naming the workflow and field', () => {
  const f = fixture({ texts: { w: withSession() } });
  const write = (text) => writeWorkflow(f.dir, 'w', text);
  write('name: w\nnodes:\n  - id: step\n    bash: "true"\n');
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /gates for w cannot be verified .*workflow has no # hb:gate node/);
  write(gateWorkflow(['gate'], { name: 'w' }) + node('review', { prompt: 'test' }));
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /sessions for w cannot be verified .*a prompt node must declare context/);
  write(gateWorkflow(['gate'], { name: 'w' }) + prompt('review', { provider: 'codex' }));
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /archon\.models for w cannot be verified .*node review has an incomplete provider or model binding/);
  write(gateWorkflow(['gate'], { name: 'w' }) + prompt('review-r1', { provider: 'codex', model: 'a' }) + prompt('review-r2', { provider: 'claude', model: 'b' }));
  assert.throws(() => releaseFacts(f.record, f.dir, parser), /archon\.models for w cannot be verified .*node review has conflicting round bindings/);
});

test('refuses an alternate executable whose bytes do not match the pinned tool asset', () => {
  const home = path.join(root, 'tool home');
  const dir = path.join(home, '.dev-harness/tools/archon/0.14.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'expected'), 'trusted\r\nbinary');
  fs.writeFileSync(path.join(dir, 'normalized'), 'trusted\nbinary');
  fs.writeFileSync(path.join(dir, 'different-executable'), 'different binary');
  fs.copyFileSync(path.join(dir, 'expected'), path.join(dir, 'same-bytes-alias'));
  const tools = { archon: { version: '0.14.0', bin: { [PLATFORM]: 'expected' },
    assets: { [PLATFORM]: { name: 'asset-name-independent', sha256: sha256(fs.readFileSync(path.join(dir, 'expected'))) } } } };
  const f = fixture({ tools });
  const prev = process.env.HB_HOME;
  process.env.HB_HOME = home;
  try {
    assert.doesNotThrow(() => releaseTools(f.record, f.dir));
    const alias = structuredClone(f.record);
    alias.tools.archon.bin[PLATFORM] = 'same-bytes-alias';
    assert.doesNotThrow(() => releaseTools(alias, f.dir));
    const changed = structuredClone(f.record);
    changed.tools.archon.bin[PLATFORM] = 'different-executable';
    assert.throws(() => releaseTools(changed, f.dir), /executable.*pinned|pinned.*executable/);
    changed.tools.archon.bin[PLATFORM] = 'normalized';
    assert.throws(() => releaseTools(changed, f.dir), /executable.*pinned asset bytes/);
    changed.tools.archon.bin[PLATFORM] = 'missing';
    assert.throws(() => releaseTools(changed, f.dir), /executable.*missing or unreadable/);
    const archive = structuredClone(tools);
    archive.archon.assets[PLATFORM] = { name: 'download.tar.gz', sha256: 'b'.repeat(64) };
    const archived = fixture({ tools: archive });
    assert.throws(() => releaseTools(archived.record, archived.dir), /archive digest cannot verify extracted bytes/);
    const unpinned = structuredClone(tools);
    unpinned.archon.assets = {};
    const missingDigest = fixture({ tools: unpinned });
    assert.throws(() => releaseTools(missingDigest.record, missingDigest.dir), /no pinned asset digest/);
  } finally {
    if (prev === undefined) delete process.env.HB_HOME;
    else process.env.HB_HOME = prev;
  }
});

test('a missing engine names hb tools, a changed lock names the release folder', () => {
  const asset = { name: 'archon', sha256: 'c'.repeat(64) };
  const f = fixture({ tools: { archon: { version: '0.0.0-missing', bin: { [PLATFORM]: 'archon' }, assets: { [PLATFORM]: asset } } } });
  assert.throws(() => releaseTools(f.record, f.dir), (e) => {
    assert.match(e.message, /archon executable .* is missing.*nothing was started and no receipt was written; run hb tools\b.*try again$/);
    assert.doesNotMatch(e.message, /restore/);
    return true;
  });
  assert.throws(() => releaseTools({ ...f.record, lockFingerprint: '0'.repeat(64) }, f.dir),
    (e) => e.message.endsWith(`; restore ${f.dir} from the recorded local release and retry`));
});

// DH-2816: one process remembers the engine's digest, so each change below keeps every mark but the inode or status time.
test('refuses an engine changed, replaced or removed after it was accepted', async () => {
  const home = path.join(root, 'changing home');
  const file = path.join(home, '.dev-harness/tools/archon/0.14.0/archon');
  const time = new Date('2026-01-01T00:00:00Z');
  const write = (to, text) => { fs.writeFileSync(to, text); fs.utimesSync(to, time, time); };
  // A file system stamps the status time in ticks of a few milliseconds.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 60));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  write(file, 'right');
  const f = fixture({ tools: { archon: { version: '0.14.0', bin: { [PLATFORM]: 'archon' },
    assets: { [PLATFORM]: { name: 'archon', sha256: sha256('right') } } } } });
  const previous = process.env.HB_HOME;
  process.env.HB_HOME = home;
  try {
    const accepted = () => assert.equal(releaseTools(f.record, f.dir).archon.version, '0.14.0');
    const refused = (why) => assert.throws(() => releaseTools(f.record, f.dir), why);
    accepted();
    await tick();
    write(file, 'wrong');
    refused(/does not match the pinned asset bytes/);
    await tick();
    write(file, 'right');
    accepted();
    await tick();
    write(`${file}.new`, 'wrong');
    fs.renameSync(`${file}.new`, file);
    refused(/does not match the pinned asset bytes/);
    await tick();
    write(file, 'right');
    accepted();
    fs.rmSync(file);
    refused(/missing or unreadable/);
  } finally {
    if (previous === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = previous;
  }
});
