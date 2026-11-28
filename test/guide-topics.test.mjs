// DH-990: guide topic files (docs/guide/*.md) travel beside guide.md: into a release, onto both skill surfaces and into the ledger check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { GUIDE_DIR, readGuideSources } from '../src/guide.mjs';
import { install, ledgerProblems, readLedger, readRelease, verify } from '../src/project.mjs';
import { readJson, walk, writeFile, writeJson } from '../src/util.mjs';

const policy = path.resolve(import.meta.dirname, '../components/policy');
const AGENT = '---\nname: hb-guide\ndescription: seam\n---\n# Seam\n\n{{map}}\n';
// Non-ASCII text and CRLF: the release and both surfaces hold each topic with every CRLF replaced by LF (DH-1123) and its
// non-ASCII bytes unchanged, so byte for byte is not the same as "looks alike".
const TOPICS = { 'b-topic.md': '# B é — ✓\r\nline two\r\n', 'a-topic.md': '# A\n\nbody\n' };
const lf = (text) => text.replace(/\r\n/g, '\n');
let project;
let withTopics;

before(async () => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  project = path.join(TEST_TMP, 'project');
  writeJson(path.join(project, 'harness.json'), { name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'], components: { policy: { kind: 'policy', source: { type: 'local', path: policy } } } });
  withTopics = await buildRelease(project, { guideSources: { agent: AGENT, guide: 'seam guide\n', topics: TOPICS } });
});

test('readGuideSources reads only the .md files directly inside docs/guide/, sorted by name, and an empty map without the folder', () => {
  const root = path.join(TEST_TMP, 'builder');
  for (const f of ['docs/agent-guide.md', 'docs/guide.md', 'docs/guide/b.md', 'docs/guide/a.md', 'docs/guide/notes.txt', 'docs/guide/sub/c.md']) writeFile(path.join(root, f), `${f}\n`);
  fs.mkdirSync(path.join(root, 'docs/guide/dir.md'));
  const { topics } = readGuideSources(root);
  assert.deepEqual(Object.entries(topics), [['a.md', 'docs/guide/a.md\n'], ['b.md', 'docs/guide/b.md\n']]);
  fs.rmSync(path.join(root, 'docs/guide'), { recursive: true });
  assert.deepEqual(readGuideSources(root).topics, {});
});

test('AC1: a release holds each topic byte for byte at skills/hb-guide/guide/<name>; with none, the folder holds what it did', async () => {
  for (const [name, text] of Object.entries(TOPICS)) {
    assert.equal(Buffer.compare(fs.readFileSync(path.join(withTopics.dir, GUIDE_DIR, 'guide', name)), Buffer.from(lf(text))), 0, name);
  }
  assert.deepEqual(walk(path.join(withTopics.dir, GUIDE_DIR)), ['SKILL.md', 'guide.md', 'guide/a-topic.md', 'guide/b-topic.md']);
  const none = await buildRelease(project, { outDir: path.join(TEST_TMP, 'none'), guideSources: { agent: AGENT, guide: 'seam guide\n' } });
  assert.deepEqual(walk(path.join(none.dir, GUIDE_DIR)), ['SKILL.md', 'guide.md']);
  // The guide stays outside the content hash, topics included.
  assert.equal(readJson(path.join(none.dir, 'release.json')).content, readJson(path.join(withTopics.dir, 'release.json')).content);
});

test('AC2 and AC3: hb apply puts each topic on both surfaces, and the ledger check names one the ledger leaves out', () => {
  install(project, withTopics.dir);
  assert.deepEqual(verify(project), []);
  const keys = [];
  for (const surface of ['.claude', '.agents']) {
    for (const [name, text] of Object.entries(TOPICS)) {
      const key = `${surface}/skills/hb-guide/guide/${name}`;
      assert.equal(Buffer.compare(fs.readFileSync(path.join(project, key)), Buffer.from(lf(text))), 0, key);
      keys.push(key);
    }
  }
  const ledger = readLedger(project);
  const found = readRelease(project, withTopics.id);
  assert.deepEqual(ledgerProblems(found.release, found.dir, ledger), []);
  const without = { ...ledger, files: Object.fromEntries(Object.entries(ledger.files).filter(([k]) => k !== keys[0])) };
  assert.deepEqual(ledgerProblems(found.release, found.dir, without), [keys[0]]);
});
