// DH-1030: a manifest's component source is semi-trusted input to a tool a person runs, so the download address, the
// component path and the commit a snapshot is made from are checked before any git use or filesystem operation.
// Offline: every remote is a local git repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, lockProject } from '../src/build.mjs';
import { checkSourceUrl, repoUrl, resolveComponent, snapshotDir } from '../src/resolve.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
let n = 0;
let up;

// A local bare repository every remote source points at; no test reaches the network.
function repository(name, files, tag = 'v1.0.0') {
  const work = path.join(TEST_TMP, `${name}-work`);
  const bare = path.join(TEST_TMP, `${name}.git`);
  fs.mkdirSync(work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  for (const [file, body] of Object.entries(files)) writeFile(path.join(work, file), body);
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'fixture');
  git(work, 'tag', tag);
  git(TEST_TMP, 'clone', '-q', '--bare', work, bare);
  return bare;
}

function project(components, extra = {}) {
  const dir = path.join(TEST_TMP, `project-${++n}`, ...(extra.sub ? [extra.sub] : []));
  writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', agents: ['claude'], components });
  return dir;
}

const gitComponent = (extra = {}) => ({ kind: 'skills', source: { type: 'git', url: up, path: 'skills', constraint: '1.0.0', ...extra } });

before(() => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  up = repository('up', { 'skills/up-skill/SKILL.md': '---\nname: up-skill\ndescription: x\n---\nup\n' });
});

// --- HIGH 1: the component download address ---

test('AC1: every documented download address passes and the repo shorthand composes an allowed https URL', () => {
  for (const url of [
    'https://github.com/owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'file:///srv/repo.git',
    path.join(TEST_TMP, 'repo.git'),
  ]) assert.doesNotThrow(() => checkSourceUrl('c', { url }), url);
  assert.equal(repoUrl({ repo: 'owner/repo' }), 'https://github.com/owner/repo');
  assert.doesNotThrow(() => checkSourceUrl('c', { url: repoUrl({ repo: 'owner/repo' }) }));
  assert.doesNotThrow(() => checkSourceUrl('c', {}), 'a repo shorthand needs no url check');
});

test('AC1: an ext:: transport is refused with the field and reason before any git command, and its sentinel is absent', async () => {
  const sentinel = path.join(TEST_TMP, 'ext-touched');
  const dir = project({ evil: { kind: 'skills', source: { type: 'git', url: `ext::sh -c 'touch ${sentinel}' %S`, constraint: '1.0.0' } } });
  await assert.rejects(lockProject(dir), /evil: source\.url uses a "::" git transport, which can run an arbitrary command/);
  assert.equal(fs.existsSync(sentinel), false, 'no shell command ran');
});

test('AC1: a leading dash and every other scheme are refused', async () => {
  const refused = [
    ['-c core.sshCommand=evil', /source\.url starts with a dash/],
    ['http://example.com/repo.git', /source\.url is not an allowed download address/],
    ['git://example.com/repo.git', /source\.url is not an allowed download address/],
    ['../relative/repo.git', /source\.url is not an allowed download address/],
  ];
  for (const [url, message] of refused) {
    const dir = project({ evil: { kind: 'skills', source: { type: 'git', url, constraint: '1.0.0' } } });
    await assert.rejects(lockProject(dir), message, url);
  }
});

test('AC1 and AC4: a scheme-less absolute path and a file:// URL resolve from the same local repository', async () => {
  const plain = await resolveComponent('plain', gitComponent());
  const filed = await resolveComponent('filed', gitComponent({ url: `file://${up}` }));
  assert.equal(plain.commit, filed.commit);
  assert.equal(plain.version, '1.0.0');
  assert.match(plain.treeSha256, /^[0-9a-f]{64}$/);
});

// Git URL rewrites map the documented network forms to the local repository, so no test reaches the network.
const withUrlRewrite = async (fn) => {
  const rewrite = {
    'https://github.com/owner/repo.git': up,
    'https://github.com/owner/repo': up,
    'ssh://git@github.com/owner/repo.git': up,
    'git@github.com:owner/repo.git': up,
  };
  const names = ['GIT_CONFIG_COUNT'];
  Object.keys(rewrite).forEach((prefix, i) => names.push(`GIT_CONFIG_KEY_${i}`, `GIT_CONFIG_VALUE_${i}`));
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.GIT_CONFIG_COUNT = String(Object.keys(rewrite).length);
  Object.entries(rewrite).forEach(([prefix, target], i) => {
    process.env[`GIT_CONFIG_KEY_${i}`] = `url.${target}.insteadOf`;
    process.env[`GIT_CONFIG_VALUE_${i}`] = prefix;
  });
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

test('AC4: https, explicit ssh, scp-like ssh and the repo shorthand resolve through a git URL rewrite', async () => {
  const base = await resolveComponent('base', gitComponent());
  const forms = [
    ['https', { url: 'https://github.com/owner/repo.git' }],
    ['ssh', { url: 'ssh://git@github.com/owner/repo.git' }],
    ['scp', { url: 'git@github.com:owner/repo.git' }],
    ['repo', { repo: 'owner/repo' }],
  ];
  await withUrlRewrite(async () => {
    for (const [name, extra] of forms) {
      const resolved = await resolveComponent(name, { kind: 'skills', source: { type: 'git', path: 'skills', constraint: '1.0.0', ...extra } });
      assert.equal(resolved.commit, base.commit, name);
      assert.equal(resolved.version, '1.0.0', name);
    }
  });
});

// --- HIGH 2: the component path ---

test('AC2: a remote source.path that is absolute or holds a dot-dot segment is refused before git runs', async () => {
  const missing = path.join(TEST_TMP, 'no-such-repository.git');
  for (const sub of [path.join(TEST_TMP, 'absolute'), '../outside', 'a/../../outside']) {
    const dir = project({ evil: { kind: 'skills', source: { type: 'git', url: missing, path: sub, constraint: '1.0.0' } } });
    // The URL does not exist, so a refusal that names source.path shows the check runs before git would fail on the URL.
    await assert.rejects(lockProject(dir), /evil: source\.path must stay inside the fetched snapshot/, sub);
  }
});

test('AC2: a local source inside its declaring project resolves, including an in-tree dot-dot', async () => {
  const dir = project({ local: { kind: 'skills', source: { type: 'local', path: './skills' } } });
  writeFile(path.join(dir, 'skills/local-skill/SKILL.md'), '---\nname: local-skill\ndescription: x\n---\nlocal\n');
  assert.equal((await lockProject(dir)).lock.components.local.source.type, 'local');

  const dotted = project({ local: { kind: 'skills', source: { type: 'local', path: 'sub/../skills' } } });
  writeFile(path.join(dotted, 'skills/local-skill/SKILL.md'), '---\nname: local-skill\ndescription: x\n---\nlocal\n');
  assert.equal((await lockProject(dotted)).lock.components.local.source.type, 'local');
});

test('AC2: a local source inside the running builder checkout resolves as before', async () => {
  const dir = project({ policy: { kind: 'policy', source: { type: 'local', path: components('policy') } } });
  assert.equal((await lockProject(dir)).lock.components.policy.source.type, 'local');
});

test('AC2: a local source resolving outside its layer root and the builder checkout is refused', async () => {
  const outside = path.join(TEST_TMP, 'outside-source');
  writeFile(path.join(outside, 's/SKILL.md'), '---\nname: s\ndescription: x\n---\ns\n');
  const dir = project({ evil: { kind: 'skills', source: { type: 'local', path: outside } } });
  await assert.rejects(lockProject(dir), /evil: source\.path resolves outside the manifest layer's root and this builder's checkout/);
});

test('AC2: the shipped profile and a git-base profile reach their local components through the layer root', async () => {
  // The shipped default profile declares its local components as ../../components/<name>.
  const shipped = path.join(TEST_TMP, 'shipped-project');
  writeJson(path.join(shipped, 'harness.json'), {
    name: 'fixture', version: '1.0.0', extends: 'hb:default',
    components: {
      archon: null, rtk: null, ponytail: null, egm: null, ds: null, shunt: null,
      workflows: { shared: {} }, 'skill-stand-ins': skillsComponent(path.join(shipped, 'skills')),
    },
  });
  const built = await buildRelease(shipped, { outDir: path.join(shipped, 'out') });
  const lock = readJson(path.join(shipped, 'harness.lock.json'));
  for (const id of ['core', 'read-guard', 'shell-guard', 'policy', 'backlog', 'delivery', 'workflows', 'authoring']) {
    assert.equal(lock.components[id].source.type, 'local', id);
  }
  assert.ok(fs.existsSync(path.join(built.dir, 'archon/harness/harness-task', 'harness-task.yaml')));

  // The documented git-base form: extends: git:<repo>@<version>//profiles/default, whose local components sit in
  // ../../components/<name> of the fetched snapshot.
  const base = repository('base', {
    'profiles/default/harness.json': `${JSON.stringify({
      name: 'domain', version: '0.1.0', agents: ['claude'],
      components: {
        policy: { kind: 'policy', source: { type: 'local', path: '../../components/policy' } },
        skills: { kind: 'skills', source: { type: 'local', path: '../../components/skills' } },
      },
    }, null, 2)}\n`,
    'components/policy/policy.md': '# Domain policy\n\n- One: a rule.\n',
    'components/skills/domain-skill/SKILL.md': '---\nname: domain-skill\ndescription: x\n---\ndomain\n',
  }, 'v0.1.0');
  const domain = path.join(TEST_TMP, 'domain-project');
  writeJson(path.join(domain, 'harness.json'), { name: 'shop', version: '1.0.0', extends: `git:${base}@0.1.0//profiles/default` });
  const release = await buildRelease(domain, { outDir: path.join(domain, 'out') });
  const meta = readJson(path.join(release.dir, 'release.json'));
  assert.equal(meta.components.policy.version.startsWith('local-'), true);
  assert.equal(meta.components.skills.version.startsWith('local-'), true);
  assert.equal(readJson(path.join(domain, 'harness.lock.json')).bases[`git:${base}@0.1.0//profiles/default`].version, '0.1.0');
});

// --- HIGH 3: the commit every snapshot is made from ---

// A sentinel folder at the path a traversal commit would name: cache/git/../evil is cache/evil.
function traversalSentinel() {
  const dir = path.join(storeDir(), 'cache', 'evil');
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'keep.txt'), 'keep');
  assert.equal(snapshotDir('../evil'), dir);
  return dir;
}

test('AC3: a non-hex commit in the on-disk lock refuses a default build and leaves the sentinel it would remove', async () => {
  const dir = project({ up: gitComponent() });
  await lockProject(dir);
  const lockFile = path.join(dir, 'harness.lock.json');
  const lock = readJson(lockFile);
  lock.components.up.commit = '../evil';
  writeJson(lockFile, lock);
  const sentinel = traversalSentinel();
  await assert.rejects(buildRelease(dir, { outDir: path.join(dir, 'out') }), /up: the lock commit is not 40 lowercase hex characters/);
  assert.ok(fs.existsSync(path.join(sentinel, 'keep.txt')), 'the recursive remove never ran');
  await assert.rejects(lockProject(dir, { locked: true }), /missing or stale external lock/);
  assert.ok(fs.existsSync(path.join(sentinel, 'keep.txt')));
});

test('AC3: a manifest-pinned traversal commit is refused at the resolve boundary and its sentinel survives', async () => {
  const sentinel = traversalSentinel();
  await assert.rejects(
    resolveComponent('up', { kind: 'skills', source: { type: 'git', url: up, commit: '../evil' } }),
    /up: source\.commit is not 40 lowercase hex characters/,
  );
  assert.ok(fs.existsSync(path.join(sentinel, 'keep.txt')));
  const valid = git(up, 'rev-parse', 'v1.0.0').trim();
  const pinned = await resolveComponent('up', { kind: 'skills', source: { type: 'git', url: up, commit: valid } });
  assert.equal(pinned.commit, valid);
});
