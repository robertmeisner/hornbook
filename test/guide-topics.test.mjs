// DH-990, DH-3173: guide topic files (docs/guide/*.md) stay with hb. A release, both skill surfaces and the ledger check hold the index,
// which names each topic by the command that prints it.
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
const TOPICS = { 'b-topic.md': '# B é — ✓\r\nline two\r\n', 'a-topic.md': '# A\n\nbody\n' };
// Non-ASCII text and CRLF: the index reaches the release and both surfaces with every CRLF replaced by LF (DH-1123). A link in a code
// example, to a place of the same page, to a picture or to a page that does not exist stays as it is written.
const GUIDE = '# Index é ✓\r\n- [`guide/a-topic.md`](guide/a-topic.md): all of A\r\n- [Part `x` of B](guide/b-topic.md#part) and [here](#here), ![p](guide/a-topic.png), [none](guide/none.md), `[t](guide/a-topic.md)`\n```\n[t](guide/a-topic.md)\n```\n';
const INSTALLED = '# Index é ✓\n- `hb guide a-topic`: all of A\n- Part `x` of B (`hb guide b-topic#part`) and [here](#here), ![p](guide/a-topic.png), [none](guide/none.md), `[t](guide/a-topic.md)`\n```\n[t](guide/a-topic.md)\n```\n';
let project;
let withTopics;

before(async () => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  project = path.join(TEST_TMP, 'project');
  writeJson(path.join(project, 'harness.json'), { name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'], components: { policy: { kind: 'policy', source: { type: 'local', path: policy } } } });
  withTopics = await buildRelease(project, { guideSources: { agent: AGENT, guide: GUIDE, topics: TOPICS } });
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

test('AC1: a release holds the index with each topic named by its command, and no topic file; the guide stays outside the content hash', async () => {
  assert.deepEqual(walk(path.join(withTopics.dir, GUIDE_DIR)), ['SKILL.md', 'guide.md']);
  assert.equal(fs.readFileSync(path.join(withTopics.dir, GUIDE_DIR, 'guide.md'), 'utf8'), INSTALLED);
  const none = await buildRelease(project, { outDir: path.join(TEST_TMP, 'none'), guideSources: { agent: AGENT, guide: 'seam guide\n' } });
  assert.equal(readJson(path.join(none.dir, 'release.json')).content, readJson(path.join(withTopics.dir, 'release.json')).content);
});

test('AC2 and AC3: hb apply puts the index on both surfaces, and the ledger check names one the ledger leaves out', () => {
  install(project, withTopics.dir);
  assert.deepEqual(verify(project), []);
  const keys = ['.claude', '.agents'].map((surface) => `${surface}/skills/hb-guide/guide.md`);
  for (const key of keys) assert.equal(fs.readFileSync(path.join(project, key), 'utf8'), INSTALLED, key);
  assert.equal(fs.existsSync(path.join(project, '.claude/skills/hb-guide/guide')), false);
  const ledger = readLedger(project);
  const found = readRelease(project, withTopics.id);
  assert.deepEqual(ledgerProblems(found.release, found.dir, ledger), []);
  const without = { ...ledger, files: Object.fromEntries(Object.entries(ledger.files).filter(([k]) => k !== keys[0])) };
  assert.deepEqual(ledgerProblems(found.release, found.dir, without), [keys[0]]);
});
