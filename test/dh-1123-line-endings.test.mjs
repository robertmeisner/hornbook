// DH-1123: hb-guide files and model guidance reach a release with LF line endings, an owned copy that differs from the
// release's only in line endings is rewritten by an activation and by a repeated apply, and doctor warns about it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { doctor, doctorProbe } from '../src/doctor.mjs';
import { GUIDE_DIR } from '../src/guide.mjs';
import { install, verify } from '../src/project.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

const policy = path.resolve(import.meta.dirname, '../components/policy');
const SEAM = { agent: '---\nname: hb-guide\ndescription: seam\n---\n# Seam\n\n{{map}}\n', guide: 'seam guide\nline two\n', topics: { 'a.md': '# A\n\nbody\n' } };
const GUIDE = '.claude/skills/hb-guide/guide.md';
const crlf = (file) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
let n = 0;

function fixture(version = '1.0.0') {
  const project = path.join(TEST_TMP, `project-${++n}`);
  writeJson(path.join(project, 'harness.json'), { name: 'fixture', version, agents: ['claude', 'codex'], components: { policy: { kind: 'policy', source: { type: 'local', path: policy } } } });
  return project;
}
const build = (project, out) => buildRelease(project, { outDir: path.join(TEST_TMP, out), guideSources: SEAM });

before(() => { process.env.HB_HOME = path.join(TEST_TMP, 'home'); });

test('a release built from CRLF guide sources holds LF hb-guide files', async () => {
  const toCrlf = (t) => t.replace(/\n/g, '\r\n');
  const guideSources = { agent: toCrlf(SEAM.agent), guide: toCrlf(SEAM.guide), topics: { 'a.md': toCrlf(SEAM.topics['a.md']) } };
  const { dir } = await buildRelease(fixture(), { outDir: path.join(TEST_TMP, 'crlf'), guideSources });
  const files = walk(path.join(dir, GUIDE_DIR));
  assert.deepEqual(files, ['SKILL.md', 'guide.md', 'guide/a.md']);
  for (const f of files) assert.equal(fs.readFileSync(path.join(dir, GUIDE_DIR, f)).includes(13), false, f);
  assert.equal(fs.readFileSync(path.join(dir, GUIDE_DIR, 'guide.md'), 'utf8'), SEAM.guide);
  assert.equal(fs.readFileSync(path.join(dir, 'model-guidance.json')).includes(13), false);
});

test('activating a newer release rewrites a line-ending-only copy', async () => {
  const project = fixture();
  install(project, (await build(project, 'v1')).dir);
  crlf(path.join(project, GUIDE));
  writeJson(path.join(project, 'harness.json'), { ...readJson(path.join(project, 'harness.json')), version: '1.0.1' });
  const next = await build(project, 'v2');
  const result = install(project, next.dir);
  assert.equal(result.forced, null);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(project, GUIDE)), fs.readFileSync(path.join(next.dir, GUIDE_DIR, 'guide.md'))), 0);
  assert.deepEqual(verify(project), []);
});

test('a repeated apply of the active release rewrites a line-ending-only copy in place', async () => {
  const project = fixture();
  const { dir } = await build(project, 'same');
  install(project, dir);
  const file = path.join(project, '.agents/skills/hb-guide/guide/a.md');
  crlf(file);
  const active = fs.readFileSync(statePath(project, 'active.json'));
  assert.equal(install(project, dir).noop, true);
  assert.equal(Buffer.compare(fs.readFileSync(file), fs.readFileSync(path.join(dir, GUIDE_DIR, 'guide/a.md'))), 0);
  assert.equal(Buffer.compare(fs.readFileSync(statePath(project, 'active.json')), active), 0);
});

test('doctor reports a line-ending-only copy as a warning, not as drift', async () => {
  const project = fixture();
  install(project, (await build(project, 'doctor')).dir);
  crlf(path.join(project, GUIDE));
  const report = doctor(project, { external: { spend: () => ({}), projects: () => [] }, probe: doctorProbe(project) });
  assert.deepEqual(report.drift, []);
  const named = report.warnings.filter((w) => w.includes(GUIDE));
  assert.equal(named.length, 1);
  assert.match(named[0], /line endings/);
  assert.match(named[0], /hb apply/);
});
