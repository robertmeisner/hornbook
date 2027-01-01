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
const recordOf = async (dir) => domainTests(await validateDomain(dir, { checkRelease: check })).tests;
const head = (dir) => git(dir, 'rev-parse', 'HEAD').trim();

test('issue 262 layout with a failing component test', async () => {
  const r = await validateDomain(issueRepo("throw new Error('demo skill check broke');"), { checkRelease: check });
  assert.equal(r.ok, false);
  assert.equal(domainTests(r).ok, false, domainTests(r).detail);
  assert.match(domainTests(r).detail, /demo skill check broke/);
  assert.doesNotMatch(domainTests(r).detail, /disabled component ran/);
  assert.equal(domainTests(r).tests?.exitCode, 1);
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
  // The whole record, so no absolute path can hide in it.
  assert.deepEqual(step.tests, {
    folder: '.', command: null, files: [], commit: head(dir), changed: false, node: process.version, exitCode: null, reason: 'no tracked *.test.mjs file', notRun: ['far'],
  });
});

// DH-3207: what a passed check covered. The third test passes from the top and fails from the profile's folder.
test('the records of the top and of a profile of one repository name their folder, files, commit and result', async () => {
  const repo = path.join(TEST_TMP, `repo-${++n}`);
  const profile = path.join(repo, 'profiles/demo');
  write(path.join(repo, 'hornbook.json'), json({ name: 'top', version: '0.1.0', extends: BASE }));
  write(path.join(profile, 'hornbook.json'), json({
    name: 'demo', version: '0.1.0', extends: BASE, components: { skills: { kind: 'skills', source: { type: 'local', path: '../../harness/skills' } } },
  }));
  write(path.join(repo, 'harness/skills/demo-skill/SKILL.md'), '---\nname: demo-skill\ndescription: x\n---\ndemo-skill\n');
  write(path.join(repo, 'harness/skills/demo-skill/check.test.mjs'), testFile("if (process.cwd().endsWith('demo')) throw new Error('ran in the profile');"));
  write(path.join(repo, 'a.test.mjs'), testFile(''));
  write(path.join(repo, 'tools/b.test.mjs'), testFile(''));
  git(TEST_TMP, 'init', '-q', '-b', 'main', repo);
  git(repo, 'add', '-A');
  const top = {
    folder: '.', command: ['node', '--test'], files: ['a.test.mjs', 'harness/skills/demo-skill/check.test.mjs', 'tools/b.test.mjs'],
    commit: null, changed: null, node: process.version, exitCode: 0, notRun: [],
  };
  assert.deepEqual(await recordOf(repo), top, 'files added but not yet committed');

  git(repo, 'commit', '-q', '-m', 'domain');
  write(path.join(repo, 'untracked.txt'), 'not seen\n');
  const committed = { ...top, commit: head(repo), changed: false };
  const inProfile = { ...committed, folder: 'profiles/demo', files: ['../../harness/skills/demo-skill/check.test.mjs'], exitCode: 1 };
  assert.deepEqual(await recordOf(repo), committed);
  assert.deepEqual(await recordOf(profile), inProfile);

  write(path.join(repo, 'tools/b.test.mjs'), testFile('/* edited */'));
  assert.deepEqual(await recordOf(repo), { ...committed, changed: true });
  assert.deepEqual(await recordOf(profile), { ...inProfile, changed: true }, 'a changed file outside the checked folder counts too');
});

test('tests cut off by the time limit or a signal, or never started, leave a record with the reason', async () => {
  const cutOff = async (body, execPath = process.execPath) => {
    const dir = path.join(TEST_TMP, `cut-${++n}`);
    write(path.join(dir, 'hornbook.json'), json({ name: 'cut', version: '0.1.0', extends: BASE, checkLimitSeconds: 2 }));
    write(path.join(dir, 'cut.test.mjs'), body);
    commit(dir);
    const node = process.execPath;
    process.execPath = execPath;
    try {
      const r = await validateDomain(dir, { checkRelease: check });
      assert.deepEqual([r.ok, domainTests(r).ok], [false, false]);
      const { command, files, exitCode, reason } = domainTests(r).tests ?? {};
      return { command, files, exitCode, reason };
    } finally {
      process.execPath = node;
    }
  };
  const record = { command: ['node', '--test'], files: ['cut.test.mjs'], exitCode: null };
  assert.deepEqual(await cutOff('setInterval(() => {}, 1000);\n'), { ...record, reason: 'time limit of 2 s reached' });
  assert.deepEqual(await cutOff('', path.join(TEST_TMP, 'no-node')), { ...record, command: null, reason: 'could not start (ENOENT)' });
  // Windows reports a killed process with an exit code.
  if (process.platform !== 'win32') assert.deepEqual(await cutOff("process.kill(process.ppid, 'SIGKILL');\n"), { ...record, reason: 'ended by SIGKILL' });
});
