// hb validate --domain (DH-1617): the domain check runs the domain's tests, builds a release in a scratch project that
// extends the domain folder, and hands that release to the release check, stubbed here so no Archon or Claude runs.
// The domain is a copy of fixtures/domain-2d-game extending a local base folder: no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SESSION_CONTEXT_BUDGET, builderIdentity, policyCore } from '../src/build.mjs';
import { validateDomain } from '../src/domain-validate.mjs';
import { toolPath } from '../src/tools.mjs';
import { validateRelease } from '../src/validate.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const HB = path.join(REPO, 'bin', 'hb.mjs');
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...IDENTITY }, windowsHide: true });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;

// The offline base: the shipped policy component and one skill.
const BASE = path.join(TEST_TMP, 'base');
write(path.join(BASE, 'hornbook.json'), json({
  name: 'base',
  version: '1.0.0',
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } },
    base: { kind: 'skills', source: { type: 'local', path: 'skills' } },
  },
}));
write(path.join(BASE, 'skills/base-skill/SKILL.md'), '---\nname: base-skill\ndescription: x\n---\nbase-skill\n');

let n = 0;
// A committed copy of the fixture whose extends names the offline base; `change` edits the copy before the commit.
function domain(change = () => {}) {
  const dir = path.join(TEST_TMP, `domain-${++n}`);
  fs.cpSync(path.join(REPO, 'fixtures/domain-2d-game'), dir, { recursive: true });
  const file = path.join(dir, 'hornbook.json');
  const manifest = { ...JSON.parse(fs.readFileSync(file, 'utf8')), extends: BASE };
  change(dir, manifest);
  write(file, json(manifest));
  git(TEST_TMP, 'init', '-q', '-b', 'main', dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'domain');
  return dir;
}

// The stub release check: records each folder it was given and passes.
function stub() {
  const calls = [];
  const check = async (dir) => { calls.push({ dir, release: fs.existsSync(path.join(dir, 'release.json')) }); return { ok: true }; };
  return { calls, check };
}

// Runs the check and asserts it left nothing behind: no new hb- entry in the temporary folder and a clean domain copy.
async function checked(dir, check) {
  const tmp = os.tmpdir();
  const hbEntries = () => fs.readdirSync(tmp).filter((e) => e.startsWith('hb-'));
  const before = hbEntries();
  const result = await validateDomain(dir, { checkRelease: check });
  assert.deepEqual(hbEntries(), before, 'the run left an hb- entry in the temporary folder');
  assert.equal(git(dir, 'status', '--porcelain', '--ignored'), '', 'the run wrote into the domain folder');
  return result;
}

test('a passing domain: its tests pass, its release builds and the release check gets the built folder', async () => {
  const dir = domain();
  const { calls, check } = stub();
  const r = await checked(dir, check);
  assert.equal(r.ok, true, JSON.stringify(r, null, 2));
  assert.equal(r.domain, dir);
  assert.equal(r.release, '2d-game-0.1.0');
  assert.deepEqual(r.results.map((x) => [x.name, x.ok]), [['domain tests', true], ['build', true], ['release check', true], ['version tag', true]]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].release, true, 'the release check was not given a folder holding release.json');
  assert.equal(path.basename(calls[0].dir), '2d-game-0.1.0');
});

// The version tag result of a run on dir; tags and commits never change the domain folder's working tree.
async function versionTag(dir) {
  const r = await checked(dir, stub().check);
  return { ok: r.ok, step: r.results.find((x) => x.name === 'version tag') };
}
// A second commit on dir, so a tag on the first one names an earlier commit.
const commitAgain = (dir) => { write(path.join(dir, 'notes.md'), 'later\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'later'); };
const atVersion = (version) => domain((d, m) => { m.version = version; });

test('a version not raised fails the version tag step: its tag on an earlier commit, or a newer tag, is named', async () => {
  const earlier = atVersion('0.1.0');
  git(earlier, 'tag', 'v0.1.0');
  commitAgain(earlier);
  const newer = atVersion('0.1.0');
  git(newer, 'tag', '-a', 'v0.2.0', '-m', 'newer');
  for (const [dir, tag] of [[earlier, 'v0.1.0'], [newer, 'v0.2.0']]) {
    const { ok, step } = await versionTag(dir);
    assert.equal(ok, false);
    assert.equal(step.ok, false, step.detail);
    assert.match(step.detail, new RegExp(`${tag.replace(/\./g, '\\.')}\\b`));
    assert.match(step.detail, /raise version in hornbook\.json/);
  }
});

test('a raised version passes the version tag step and names the tag to make', async () => {
  const dir = atVersion('0.1.1');
  git(dir, 'tag', 'v0.1.0');
  git(dir, 'tag', 'v0.1.0-rc.1');
  git(dir, 'tag', '0.9.0');
  const { ok, step } = await versionTag(dir);
  assert.equal(ok, true, step.detail);
  assert.match(step.detail, /tag v0\.1\.1\b/);
});

test('a first release and a re-check of the tagged commit pass the version tag step', async () => {
  const first = atVersion('0.1.0');
  const tagged = atVersion('0.1.0');
  git(tagged, 'tag', '-a', 'v0.1.0', '-m', 'release');
  const results = [await versionTag(first), await versionTag(tagged)];
  for (const { ok, step } of results) assert.equal(ok, true, step.detail);
  assert.match(results[0].step.detail, /tag v0\.1\.0\b/);
  assert.match(results[1].step.detail, /v0\.1\.0 already tags the checked commit/);
});

test('a failing tracked test gives a not-ok domain-tests result with its output', async () => {
  const dir = domain((d) => write(path.join(d, 'broken.test.mjs'), "import test from 'node:test';\ntest('sprite-rule-broken', () => { throw new Error('sprite rule broke'); });\n"));
  const r = await checked(dir, stub().check);
  const tests = r.results.find((x) => x.name === 'domain tests');
  assert.equal(r.ok, false);
  assert.equal(tests.ok, false);
  assert.match(tests.detail, /sprite rule broke/);
});

test('a skills component naming a missing folder gives a not-ok build result and no release check', async () => {
  const dir = domain((d, m) => { m.components.art = { kind: 'skills', source: { type: 'local', path: 'missing-art' } }; });
  const { calls, check } = stub();
  const r = await checked(dir, check);
  const build = r.results.find((x) => x.name === 'build');
  assert.equal(r.ok, false);
  assert.equal(r.release, null);
  assert.equal(build.ok, false);
  assert.match(build.detail, /missing-art/);
  assert.equal(calls.length, 0);
  const seconds = Object.fromEntries(r.results.map((x) => [x.name, x.seconds]));
  for (const [name, s] of Object.entries(seconds)) assert.ok(s >= 0 && Number(s.toFixed(3)) === s, `${name}: ${s}`);
  assert.ok(seconds['domain tests'] > 0);
  assert.equal(seconds['release check'], 0, 'a step that was not run took no time');
});

// DH-2718 part A.
test('the result names the resolved base and the hb that ran the check, also when the build failed', async () => {
  const base = path.join(TEST_TMP, 'git-base');
  write(path.join(base, 'hornbook.json'), json({ name: 'git-base', version: '1.2.0', components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components', 'policy') } } } }));
  git(TEST_TMP, 'init', '-q', '-b', 'main', base);
  for (const tag of ['v1.2.0', 'v1.2.1']) {
    write(path.join(base, 'notes.md'), `${tag}\n`);
    git(base, 'add', '-A');
    git(base, 'commit', '-q', '-m', tag);
    git(base, 'tag', tag);
  }
  const ref = `git:${base}@1.2`;
  const bases = { [ref]: { version: '1.2.1', tag: 'v1.2.1', commit: git(base, 'rev-parse', 'v1.2.1').trim() } };
  const builder = { version: JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version, revision: builderIdentity().revision };

  let built;
  const passed = await checked(domain((d, m) => { m.extends = ref; }), async (dir) => { built = JSON.parse(fs.readFileSync(path.join(dir, 'bases.json'), 'utf8')); return { ok: true }; });
  assert.equal(passed.ok, true, JSON.stringify(passed, null, 2));
  assert.deepEqual(passed.bases, bases);
  assert.deepEqual(passed.bases, built);
  assert.deepEqual(passed.builder, builder);

  const failed = await checked(domain((d, m) => { m.extends = ref; m.components.art = { kind: 'skills', source: { type: 'local', path: 'missing-art' } }; }), stub().check);
  assert.equal(failed.results.find((x) => x.name === 'build').ok, false);
  assert.deepEqual([failed.bases, failed.builder], [bases, builder]);

  // A manifest the build refuses, the harness's own or the newest version of its base, still names the versions taken.
  const own = await checked(domain((d, m) => { m.extends = ref; m.components.art = { kind: 'nosuch', source: { type: 'local', path: 'skills' } }; }), stub().check);
  assert.match(own.results.find((x) => x.name === 'build').detail, /art: unknown kind nosuch/);
  assert.deepEqual([own.bases, own.builder], [bases, builder]);
  const upper = path.join(TEST_TMP, 'git-upper');
  git(TEST_TMP, 'init', '-q', '-b', 'main', upper);
  for (const [version, extra] of [['2.0.0', {}], ['2.0.1', { modelSet: 'nosuch' }]]) {
    write(path.join(upper, 'hornbook.json'), json({ name: 'git-upper', version, extends: ref, ...extra }));
    git(upper, 'add', '-A');
    git(upper, 'commit', '-q', '-m', version);
    git(upper, 'tag', `v${version}`);
  }
  const upperRef = `git:${upper}@2.0`;
  const refused = await checked(domain((d, m) => { m.extends = upperRef; }), stub().check);
  assert.match(refused.results.find((x) => x.name === 'build').detail, /modelSet nosuch is not a model set/);
  assert.deepEqual(refused.bases, { [upperRef]: { version: '2.0.1', tag: 'v2.0.1', commit: git(upper, 'rev-parse', 'v2.0.1').trim() }, ...bases });

  // A base that cannot be resolved leaves bases empty, and the build step says why.
  const gone = await checked(domain((d, m) => { m.extends = `git:${base}@9.9`; }), stub().check);
  assert.deepEqual([gone.bases, gone.builder], [{}, builder]);
  assert.match(gone.results.find((x) => x.name === 'build').detail, /no stable release matches 9\.9/);
});

// DH-2718 part B: the real release check on a stand-in engine that answers with `issues` for the harness's one workflow.
async function engineCheck(issues) {
  const dir = domain((d, m) => {
    write(path.join(d, 'workflows/small/small.yaml'), 'name: small\ndescription: One AI step.\nprovider: {{provider}}\nmodel: {{model}}\nnodes:\n  - id: draft\n    context: fresh\n    mutates_checkout: false\n    systemPrompt: {{policy}}\n    prompt: Write it.\n  - id: only # hb:gate\n    depends_on: [draft]\n    bash: echo only\n');
    m.archon = { provider: 'codex', model: 'gpt-x', effort: 'high' };
    m.components.flows = { kind: 'workflows', source: { type: 'local', path: 'workflows' } };
  });
  const answer = { source: dir, results: [{ workflowName: 'small', valid: issues.every((i) => i.level !== 'error'), issues }] };
  const { ok, results } = await checked(dir, (release, _, options) => {
    const tool = { version: 'dh-2718', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
    write(toolPath('archon', tool), 'stand-in');
    const file = path.join(release, 'release.json');
    write(file, json({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tools: { archon: tool } }));
    return validateRelease(release, async () => ({ ok: answer.results[0].valid, status: answer.results[0].valid ? 0 : 1, stdout: JSON.stringify(answer), stderr: '' }), options);
  });
  const step = results.find((x) => x.name === 'release check');
  assert.ok(step.detail.results, JSON.stringify(results, null, 2));
  return { ok, step, workflow: step.detail.results.find((x) => x.name === 'archon validate small') };
}
// The warning of Archon 0.20.2 and 0.21.2 for a step whose provider is not there.
const noProvider = (id) => ({ level: 'warning', field: 'provider', nodeId: 'draft', message: `Provider '${id}' is not installed. Add it with: archon provider add ${id}`, hint: 'Install the provider.' });

test('DH-2854: without Archon in the store, the check names the two ways to install it and to check again', async () => {
  const { ok, results } = await checked(domain(), (release, runCommand, options) => {
    const file = path.join(release, 'release.json');
    const tool = { version: 'dh-2854-absent', bin: { [`${process.platform}-${process.arch}`]: 'archon' } };
    write(file, json({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tools: { archon: tool } }));
    return validateRelease(release, runCommand, options);
  });
  const step = results.find((x) => x.name === 'release check');
  const detail = step.detail.results?.find((x) => x.name === 'archon validate')?.detail ?? JSON.stringify(step);
  assert.equal(ok, false);
  assert.match(detail, /hb tools --validation-only in a clone of Hornbook/);
  assert.match(detail, /hb apply in any project on this computer/);
  assert.match(detail, /run the same check again/);
});

test('a harness passes its check without the providers and names what was not checked', async () => {
  const sound = await engineCheck([noProvider('codex')]);
  assert.equal(sound.ok, true, JSON.stringify(sound.step, null, 2));
  assert.equal(sound.step.ok, true);
  assert.match(sound.workflow.detail, /codex/);
  assert.match(sound.workflow.detail, /not checked/);

  const error = { level: 'error', field: 'validation_error', message: "Node 'draft' depends_on unknown node 'nosuchnode'" };
  const faulty = await engineCheck([noProvider('codex'), error]);
  assert.equal(faulty.ok, false);
  assert.equal(faulty.workflow.ok, false);
  assert.ok(faulty.workflow.detail.includes(`ERROR [validation_error] ${error.message}`), faulty.workflow.detail);
});

// DH-2718 part C.
test('the check says how much room the startup rules leave to a project', async () => {
  const policy = fs.readFileSync(path.join(REPO, 'components/policy/policy.md'), 'utf8').replace(/\r\n/g, '\n');
  const room = async (append, agents) => {
    const dir = domain((d, m) => {
      m.policy = { append };
      if (agents) m.agents = agents;
      m.components.core = { kind: 'plugin', source: { type: 'local', path: path.join(REPO, 'components', 'core') } };
    });
    const { ok, results } = await checked(dir, stub().check);
    return { ok, step: results.find((x) => x.name === 'startup rules') };
  };
  const rule = 'Sprite files use lowercase names.';
  const { total } = policyCore(policy, [rule]);
  const n = (x) => x.toLocaleString('en-US');
  const some = await room([rule]);
  assert.ok(some.step, 'no result named startup rules');
  assert.deepEqual([some.ok, some.step.ok], [true, true]);
  assert.ok(some.step.detail.startsWith(`${n(total)} of ${n(SESSION_CONTEXT_BUDGET)} bytes used; ${n(SESSION_CONTEXT_BUDGET - total)} left`), some.step.detail);
  assert.ok(!some.step.detail.includes(rule), 'the detail shows the text of a rule');

  const full = rule.padEnd(rule.length + SESSION_CONTEXT_BUDGET - total, 'x');
  for (const [line, used] of [[full, 8500], [`${full}x`, 8501]]) {
    const { ok, step } = await room([line]);
    assert.deepEqual([ok, step.ok], [true, true]);
    assert.ok(step.detail.startsWith(`${n(used)} of 8,500 bytes used; none left`), step.detail);
  }

  assert.equal((await room([rule], ['codex'])).step, undefined, 'a harness for Codex alone has no start text');
});

test('hb validate --domain refuses a folder with no hornbook.json and one outside a Git work tree, exit 1, one line', () => {
  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'no-manifest-'));
  const loose = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
  write(path.join(loose, 'hornbook.json'), json({ name: 'loose', version: '0.1.0' }));
  // Git looks no higher than the test folder, so a repository around it cannot make the folder a work tree.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: TEST_TMP };
  for (const [folder, cause] of [[empty, /has no readable hornbook\.json/], [loose, /is not inside a Git work tree/]]) {
    const r = spawnSync(process.execPath, [HB, 'validate', '--domain', folder], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr);
    assert.match(r.stderr, cause);
    assert.match(r.stderr, new RegExp(folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
