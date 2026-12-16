// hb validate --domain (DH-2229, issue 262): the domain tests step also runs the tracked tests of every local component
// the folder's own hornbook.json names, so a profile in profiles/<name> that ships ../../harness/skills is checked. The
// release check is stubbed and every domain extends an offline local base: no network, no Archon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { validateDomain } from '../src/domain-validate.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...IDENTITY }, windowsHide: true });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const check = async () => ({ ok: true });

const BASE = path.join(TEST_TMP, 'base');
write(path.join(BASE, 'hornbook.json'), json({
  name: 'base',
  version: '1.0.0',
  components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } } },
}));

const commit = (dir) => { git(TEST_TMP, 'init', '-q', '-b', 'main', dir); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'domain'); };
const testFile = (body) => `import test from 'node:test';\ntest('component check', () => { ${body} });\n`;

let n = 0;
// The issue's layout: profiles/demo/hornbook.json ships ../../harness/skills, whose skill holds one tracked test. The
// null entry (a removed base component) and the disabled local component must not stop or widen the step.
function issueRepo(body) {
  const repo = path.join(TEST_TMP, `repo-${++n}`);
  write(path.join(repo, 'profiles/demo/hornbook.json'), json({
    name: 'demo',
    version: '0.1.0',
    extends: BASE,
    components: {
      skills: { kind: 'skills', source: { type: 'local', path: '../../harness/skills' } },
      'shell-guard': null,
      off: { kind: 'skills', enabled: false, source: { type: 'local', path: '../../harness/off' } },
    },
  }));
  write(path.join(repo, 'harness/skills/demo-skill/SKILL.md'), '---\nname: demo-skill\ndescription: x\n---\ndemo-skill\n');
  write(path.join(repo, 'harness/skills/demo-skill/tools/check.test.mjs'), testFile(body));
  write(path.join(repo, 'harness/off/off-skill/SKILL.md'), '---\nname: off-skill\ndescription: x\n---\noff-skill\n');
  write(path.join(repo, 'harness/off/off-skill/off.test.mjs'), testFile("throw new Error('disabled component ran');"));
  commit(repo);
  return path.join(repo, 'profiles/demo');
}

const domainTests = (r) => r.results.find((x) => x.name === 'domain tests');

test('issue 262 layout with a failing component test', async () => {
  const r = await validateDomain(issueRepo("throw new Error('demo skill check broke');"), { checkRelease: check });
  assert.equal(r.ok, false);
  assert.equal(domainTests(r).ok, false, domainTests(r).detail);
  assert.match(domainTests(r).detail, /demo skill check broke/);
  assert.doesNotMatch(domainTests(r).detail, /disabled component ran/);
});

test('issue 262 layout with a passing component test', async () => {
  const r = await validateDomain(issueRepo(''), { checkRelease: check });
  assert.equal(domainTests(r).ok, true, domainTests(r).detail);
  assert.equal(domainTests(r).detail, '1 test file(s) passed');
});

test('fixture component inside the folder', async () => {
  const dir = path.join(TEST_TMP, `fixture-${++n}`);
  fs.cpSync(path.join(REPO, 'fixtures/domain-2d-game'), dir, { recursive: true });
  const file = path.join(dir, 'hornbook.json');
  write(file, json({ ...JSON.parse(fs.readFileSync(file, 'utf8')), extends: BASE }));
  commit(dir);
  const r = await validateDomain(dir, { checkRelease: check });
  assert.equal(domainTests(r).ok, true, domainTests(r).detail);
  assert.equal(domainTests(r).detail, '1 test file(s) passed');
});

test('component outside the work tree', async () => {
  const outside = path.join(TEST_TMP, `outside-${++n}`);
  write(path.join(outside, 'far-skill/SKILL.md'), '---\nname: far-skill\ndescription: x\n---\nfar-skill\n');
  write(path.join(outside, 'far-skill/far.test.mjs'), testFile("throw new Error('outside component ran');"));
  const dir = path.join(TEST_TMP, `domain-${++n}`);
  write(path.join(dir, 'hornbook.json'), json({
    name: 'far',
    version: '0.1.0',
    extends: BASE,
    components: { far: { kind: 'skills', source: { type: 'local', path: outside } } },
  }));
  commit(dir);
  const r = await validateDomain(dir, { checkRelease: check });
  const step = domainTests(r);
  assert.equal(step.ok, true, step.detail);
  assert.ok(step.detail.includes(outside), step.detail);
  assert.match(step.detail, /not run/);
  assert.doesNotMatch(step.detail, /outside component ran/);
});
