import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { importCommits } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { workflowPluginWarnings } from '../src/doctor.mjs';
import { install } from '../src/project.mjs';
import { parseNodes } from '../src/models.mjs';
import { readJson, storeDir, walk, writeFile, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { pinnedEngine, preparedProviderHome, requirePrepared } from './archon-fixtures.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const fixture = (...p) => path.join(import.meta.dirname, 'fixtures/plugins', ...p);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

// The test process has an isolated HOME (test/temp-root.mjs); the installed tools and Archon providers are in the account's
// own, HB_TEST_REAL_HOME (test/run-suite.mjs), which the fresh-clone reproduction points at its empty home.
const HOME = process.env.HB_TEST_REAL_HOME || os.userInfo().homedir;
const WORKFLOWS = ['hornbook-groom', 'hornbook-task', 'hornbook-adjudicate'];
const ARCHON = { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] };
const local = (p) => ({ kind: 'plugin', source: { type: 'local', path: p } });

// A project that builds the three real workflows with the real read-guard and core plugins and a second fixture plugin.
function project({ list, extra = {}, models = false, workflows = components('workflows') } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-wp-'));
  if (typeof workflows === 'function') workflows = workflows(dir);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'wp', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { ...ARCHON, ...(list !== undefined && { workflowPlugins: list }) },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      skills: skillsComponent(path.join(dir, 'skills')),
      'read-guard': local(components('hb-read-guard')),
      core: local(components('core')),
      extra: local(fixture('extra-plugin')),
      workflows: { kind: 'workflows', source: { type: 'local', path: workflows }, include: ['.shared', ...WORKFLOWS] },
      ...extra,
    },
  });
  if (models) fs.copyFileSync(fixture('workflow-models.yaml'), path.join(dir, 'workflow-models.yaml'));
  return dir;
}

const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
const rendered = (rel, w) => fs.readFileSync(path.join(rel, 'archon/hornbook', w, `${w}.yaml`), 'utf8').replace(/\r\n/g, '\n');
const released = (rel) => readJson(path.join(rel, 'release.json'));

// Every node of a rendered workflow: its provider, whether it is an AI node, and its plugins lines at its key indentation.
function nodesOf(rel, w) {
  const text = rendered(rel, w);
  const top = text.match(/^provider: (\w+)$/m)?.[1];
  const { lines, nodes } = parseNodes(text);
  return nodes.map((n) => {
    const own = n.keys.find((k) => k.name === 'provider');
    return {
      id: n.id, ai: n.ai, loop: n.loop, provider: own ? lines[own.line].split(':')[1].trim() : top,
      plugins: n.keys.filter((k) => k.name === 'plugins').map((k) => lines[k.line]),
      indent: ' '.repeat(n.keyIndent),
    };
  });
}

// Build each project once and share it across the cases that read it.
const cache = new Map();
const built = (key, make) => {
  if (!cache.has(key)) cache.set(key, build(make()));
  return cache.get(key);
};
const claude = () => built('claude', () => project({ list: ['read-guard'] }));
const mixed = () => built('mixed', () => project({ list: ['read-guard'], models: true }));

test('every Claude AI node of the three workflows loads read-guard, except the loop node, and no other node does', async () => {
  const rel = await claude();
  for (const w of WORKFLOWS) {
    const nodes = nodesOf(rel, w);
    assert.ok(nodes.some((n) => n.ai), `${w} has AI nodes`);
    for (const n of nodes) {
      // implement is a loop node: Archon ignores plugins there and warns, so criterion 8 leaves the line off it.
      const want = n.ai && !n.loop ? [`${n.indent}plugins: ["hb-read-guard@skills-dir"]`] : [];
      assert.deepEqual(n.plugins, want, `${w}: ${n.id}`);
    }
  }
  const groom = nodesOf(rel, 'hornbook-groom').map((n) => n.id);
  for (const id of ['draft-r1', 'draft-r3', 'grill-risk-r2', 'synthesize-r3']) assert.ok(groom.includes(id), `${id} is unrolled`);
  assert.ok(nodesOf(rel, 'hornbook-task').some((n) => n.id === 'review-r3' && n.plugins.length === 1));
  assert.equal(nodesOf(rel, 'hornbook-task').find((n) => n.id === 'implement').plugins.length, 0);
  assert.deepEqual(released(rel).archon.workflowPlugins, ['read-guard']);
});

test('several listed plugins render in the listed order, by plugin name and not by component id', async () => {
  const rel = await built('two', () => project({ list: ['read-guard', 'core', 'extra'] }));
  const want = 'plugins: ["hb-read-guard@skills-dir", "hb-core@skills-dir", "extra-tool@skills-dir"]';
  assert.match(rendered(rel, 'hornbook-adjudicate'), new RegExp(`^    ${want.replace(/[[\]]/g, '\\$&')}$`, 'm'));
  const reversed = await built('reversed', () => project({ list: ['core', 'read-guard'] }));
  assert.match(rendered(reversed, 'hornbook-adjudicate'), /^ {4}plugins: \["hb-core@skills-dir", "hb-read-guard@skills-dir"\]$/m);
  assert.deepEqual(released(rel).archon.workflowPlugins, ['read-guard', 'core', 'extra']);
});

test('in a mixed release only the Claude-bound AI nodes carry the line', async () => {
  const rel = await mixed();
  const seen = { claude: 0, codex: 0 };
  for (const w of WORKFLOWS) {
    for (const n of nodesOf(rel, w).filter((x) => x.ai && !x.loop)) {
      seen[n.provider] += 1;
      assert.equal(n.plugins.length, n.provider === 'claude' ? 1 : 0, `${w}: ${n.id} (${n.provider})`);
    }
    assert.ok(!nodesOf(rel, w).some((n) => !n.ai && n.plugins.length), `${w}: no bash or gate node`);
  }
  assert.ok(seen.codex >= 3 && seen.claude >= 3, JSON.stringify(seen));
  // Each workflow has at least one Codex-bound node, which is the case the validator cannot catch.
  for (const w of WORKFLOWS) assert.ok(nodesOf(rel, w).some((n) => n.provider === 'codex' && n.ai), w);
});

test('a disabled plugin component is left out of every node and out of release.json', async () => {
  const rel = await built('disabled', () => project({ list: ['read-guard', 'core'], extra: { 'read-guard': { ...local(components('hb-read-guard')), enabled: false } } }));
  for (const w of WORKFLOWS) {
    const text = rendered(rel, w);
    assert.doesNotMatch(text, /(?:hb-)?read-guard@skills-dir/, w);
    assert.match(text, /^ {4}plugins: \["hb-core@skills-dir"\]$/m);
  }
  assert.deepEqual(released(rel).archon.workflowPlugins, ['core']);
});

test('with the key absent or empty the build is byte-identical to one of sources without the plugins lines', async () => {
  const base = await built('stripped', () => project({ workflows: (dir) => {
    const stripped = path.join(dir, 'workflows');
    fs.cpSync(components('workflows'), stripped, { recursive: true });
    for (const f of walk(stripped).filter((x) => x.endsWith('.yaml'))) {
      const file = path.join(stripped, f);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^[ \t]*#hb-claude plugins:.*\r?\n/gm, ''));
    }
    return stripped;
  } }));
  const sources = fs.readFileSync(path.join(components('workflows'), 'hornbook-groom/hornbook-groom.yaml'), 'utf8');
  assert.ok(sources.includes('#hb-claude plugins: {{workflowPlugins}}'), 'the sources carry the lines');
  for (const [key, list] of [['absent', undefined], ['empty', []]]) {
    const rel = await built(key, () => project({ list }));
    // The provenance line carries a digest that covers the lock fingerprint, which names the source folder, so it is masked.
    const masked = (r, w) => rendered(r, w).replace(/(gate\.mjs verify \S+) [0-9a-f]{64}/g, '$1 <digest>');
    for (const w of WORKFLOWS) assert.equal(masked(rel, w), masked(base, w), `${key}: ${w}`);
    assert.ok(!walk(path.join(rel, 'archon/hornbook')).some((f) => fs.readFileSync(path.join(rel, 'archon/hornbook', f), 'utf8').includes('plugins:') && f.endsWith('.yaml')), key);
  }
  assert.deepEqual(released(await built('empty', () => project({ list: [] }))).archon.workflowPlugins, []);
  assert.equal('workflowPlugins' in released(await built('absent', () => project({}))).archon, false);
});

test('a listed id that is unknown or not a plugin component fails the build and names the id', async () => {
  for (const id of ['no-such-plugin', 'policy', 'skills', 'workflows']) {
    await assert.rejects(build(project({ list: [id] })), (err) => err.message.includes(id) && /workflowPlugins/.test(err.message), id);
  }
  await assert.rejects(build(project({ list: 'read-guard' })), /workflowPlugins must be an array/);
});

// lockProject resolves every component, so the remote ones are removed and the skills they supply come from a local fixture.
const make = (own = {}, drop = {}) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-wp-default-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'wp-default', version: '1.0.0', extends: 'hb:default', ...own,
    components: { ...OFFLINE_COMPONENTS, workflows: { shared: {} }, 'fixture-skills': skillsComponent(path.join(dir, 'skills')), ...drop },
  });
  return dir;
};

test('the shipped default profile lists read-guard, and a project can opt out', async () => {
  const rel = await build(make({ archon: { provider: 'claude', model: 'opus' } }));
  assert.deepEqual(released(rel).archon.workflowPlugins, ['read-guard']);
  assert.ok(released(rel).plugins.some((p) => p.id === 'read-guard'), 'read-guard is built and listed by default');
  const propose = nodesOf(rel, 'hornbook-adjudicate').find((node) => node.id === 'propose');
  assert.equal(propose.provider, 'claude');
  assert.deepEqual(propose.plugins, ['    plugins: ["hb-read-guard@skills-dir"]']);
  assert.deepEqual(released(await build(make({ archon: { workflowPlugins: [] } }))).archon.workflowPlugins, []);
});

test('an inherited default list never breaks a project that removed read-guard; its own list stays strict', async () => {
  // The inherited id is dropped, as if the default had listed nothing.
  const rel = await build(make({}, { 'read-guard': null }));
  assert.deepEqual(released(rel).archon.workflowPlugins, []);
  assert.ok(!released(rel).plugins.some((p) => p.id === 'read-guard'));
  // A list the project writes itself is still checked, so a typo or a removed plugin is named.
  await assert.rejects(build(make({ archon: { workflowPlugins: ['read-guard'] } }, { 'read-guard': null })), /"read-guard" is not a component of kind plugin/);
});

test('an inherited id that is no plugin and that the project did not remove fails the build and names it', async () => {
  // A local base lists a mistyped id beside read-guard. The project removes read-guard, so only the mistyped id stays and is refused.
  const withBase = (drop) => {
    const dir = make({ extends: './base' }, drop);
    writeJson(path.join(dir, 'base/harness.json'), { name: 'wp-base', version: '1.0.0', extends: 'hb:default', archon: { workflowPlugins: ['read-guard', 'mistyped-guard'] } });
    return dir;
  };
  await assert.rejects(build(withBase({ 'read-guard': null })), /"mistyped-guard" is not a component of kind plugin/);
  assert.deepEqual(released(await build(withBase({ 'read-guard': null, 'mistyped-guard': null }))).archon.workflowPlugins, [], 'an id the project removes with null is still dropped');
});

// --- hb doctor ---

// A project with a bare origin whose main has one commit, as test/backlog-builder.test.mjs makes one.
function repo() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-wp-git-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'AGENTS.md'), 'user\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  git(p, 'push', '-q', 'origin', 'main');
  return p;
}

test('doctor warns while a listed plugin folder is missing from the origin base branch', () => {
  const release = { archon: { provider: 'claude', workflowPlugins: ['read-guard'] }, plugins: [{ id: 'read-guard', dir: 'hb-read-guard', name: 'hb-read-guard' }] };
  const p = repo();
  const dir = '.claude/skills/hb-read-guard';
  const warning = 'Local fallback only (integration unknown): workflow plugin hb-read-guard@skills-dir is not on origin/main: verify the integration branch before including .claude/skills/hb-read-guard there. Claude steps naming it fail with "Claude plugin not installed: hb-read-guard@skills-dir"';
  writeFile(path.join(p, dir, '.claude-plugin/plugin.json'), '{"name":"hb-read-guard"}\n');
  assert.deepEqual(workflowPluginWarnings(p, release), [warning], 'not committed');
  const legacy = { ...release, plugins: [{ ...release.plugins[0], name: 'read-guard' }] };
  assert.deepEqual(workflowPluginWarnings(p, legacy), [warning.replaceAll('hb-read-guard@skills-dir', 'read-guard@skills-dir')]);
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'plugin');
  assert.deepEqual(workflowPluginWarnings(p, release), [warning], 'committed but not pushed');
  git(p, 'push', '-q', 'origin', 'main');
  assert.deepEqual(workflowPluginWarnings(p, release), [], 'committed and pushed');
  assert.deepEqual(workflowPluginWarnings(p, { ...release, archon: { workflowPlugins: [] } }), []);
});

test('doctor workflow plugin warnings follow the current origin upstream and sole-branch lookup', () => {
  const release = { archon: { provider: 'claude', workflowPlugins: ['read-guard'] }, plugins: [{ id: 'read-guard', dir: 'hb-read-guard' }] };
  const p = repo();
  git(p, 'branch', '-m', 'integration');
  git(p, 'push', '-qu', 'origin', 'integration');
  git(p, 'remote', 'set-head', 'origin', '--delete');
  git(p, 'update-ref', '-d', 'refs/remotes/origin/main');
  const warnsOnIntegration = () => assert.match(workflowPluginWarnings(p, release)[0] ?? '', /read-guard is not on origin\/integration:/);
  warnsOnIntegration();
  git(p, 'branch', '--unset-upstream');
  warnsOnIntegration();
  git(p, 'update-ref', 'refs/remotes/origin/other', 'HEAD');
  assert.deepEqual(workflowPluginWarnings(p, release), [], 'an ambiguous base remains for pushState to diagnose');
  importCommits(p, 'refs/remotes/origin/hb/backlog', [{ files: { 'hb.json': '{"integration":"hb/integration"}' } }]);
  git(p, 'update-ref', 'refs/remotes/origin/hb/integration', 'HEAD');
  importCommits(p, 'refs/remotes/origin/main', [{ files: { '.claude/skills/hb-read-guard/plugin.json': '{}' } }]);
  git(p, 'remote', 'set-head', 'origin', 'main');
  assert.match(workflowPluginWarnings(p, release)[0] ?? '', /read-guard is not on origin\/hb\/integration:/);
});

test('on a private workflow route doctor checks workflow plugins on the private integration branch, not origin (DH-1076)', () => {
  const release = { archon: { provider: 'claude', workflowPlugins: ['read-guard'] }, plugins: [{ id: 'read-guard', dir: 'hb-read-guard', name: 'hb-read-guard' }] };
  const p = repo();
  // The refs a fetch from the private remote leaves: the route ledger naming the integration branch, and that branch.
  const route = { key: 'k', alias: 'hb-private', ref: (branch) => `refs/hb/workflow/k/${branch}` };
  const input = (args, text) => execFileSync('git', args, { cwd: p, input: text, encoding: 'utf8', windowsHide: true }).trim();
  const settings = input(['hash-object', '-w', '--stdin'], '{"integration":"main"}');
  git(p, 'update-ref', route.ref('hb/backlog'), git(p, 'commit-tree', input(['mktree'], `100644 blob ${settings}\thb.json\n`), '-m', 'ledger'));
  git(p, 'update-ref', route.ref('main'), 'HEAD');
  assert.deepEqual(workflowPluginWarnings(p, release, route), ['workflow plugin hb-read-guard@skills-dir is not on hb-private/main: ask the coordinator to include .claude/skills/hb-read-guard on hb-private/main. Claude steps naming it fail with "Claude plugin not installed: hb-read-guard@skills-dir"']);
  writeFile(path.join(p, '.claude/skills/hb-read-guard/.claude-plugin/plugin.json'), '{"name":"hb-read-guard"}\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'plugin');
  git(p, 'update-ref', route.ref('main'), 'HEAD');
  assert.deepEqual(workflowPluginWarnings(p, release, route), [], 'saved to the private branch only: origin/main still lacks it');
  assert.match(workflowPluginWarnings(p, release)[0], /is not on origin\/main:/, 'the default route still reads origin');
  git(p, 'update-ref', '-d', route.ref('hb/backlog'));
  assert.deepEqual(workflowPluginWarnings(p, release, route), [], 'an unreadable route ledger is left to pushState');
});

test('doctor says nothing about workflow plugins outside a git repository or without a base branch', () => {
  const release = { archon: { provider: 'claude', workflowPlugins: ['read-guard'] }, plugins: [{ id: 'read-guard', dir: 'hb-read-guard', name: 'read-guard' }] };
  assert.deepEqual(workflowPluginWarnings(fs.mkdtempSync(path.join(TEST_TMP, 'hb-wp-plain-')), release), []);
  const local = fs.mkdtempSync(path.join(TEST_TMP, 'hb-wp-local-'));
  git(local, 'init', '-q');
  assert.deepEqual(workflowPluginWarnings(local, release), []);
});

test('doctor warns about a plugin folder only for a release with a Claude step', () => {
  const p = repo();
  const release = (archon) => ({ archon: { workflowPlugins: ['read-guard'], ...archon }, plugins: [{ id: 'read-guard', dir: 'hb-read-guard', name: 'read-guard' }] });
  const step = (provider, model) => ({ provider, model });
  const warns = (archon) => workflowPluginWarnings(p, release(archon)).length;
  // The folder is not on origin/main, so a release with a Claude step warns and one without says nothing.
  assert.equal(warns({ provider: 'codex' }), 0, 'no mapping and provider codex');
  assert.equal(warns({ provider: 'codex', models: { 'hornbook-task': { implement: step('codex', 'gpt-5'), review: step('codex', 'gpt-5') } } }), 0, 'every mapped step on Codex');
  assert.equal(warns({ provider: 'claude' }), 1, 'no mapping and provider claude');
  assert.equal(warns({ provider: 'codex', models: { 'hornbook-task': { implement: step('codex', 'gpt-5'), review: step('claude', 'opus') } } }), 1, 'one mapped Claude step');
  assert.equal(warns({ provider: 'claude', models: { 'hornbook-task': { implement: step('claude', 'deepseek-pro'), review: step('claude', 'deepseek-flash') } } }), 1, 'an all-DeepSeek release runs Claude steps');
});

// --- Archon ---

// The CLI pinned in hornbook.lock.json, from the shared tool store; a missing one fails the test below, it never skips.
function archonBin() {
  const { version, assets } = pinnedEngine();
  return path.join(storeDir({ HB_HOME: HOME }), 'tools/archon', version, assets[`${process.platform}-${process.arch}`].name);
}

// A validation of the claude and mixed releases runs in the probe's own Archon home, with the matching-tag provider
// plugins staged beside the pinned engine linked in, so nothing is registered in the person's home.
test('the pinned Archon validates every generated workflow of the claude and mixed releases without errors or warnings', async () => {
  const bin = archonBin();
  assert.ok(fs.existsSync(bin), `the Archon CLI pinned in hornbook.lock.json is not installed: ${bin} (run: hb tools)`);
  const plugins = path.join(requirePrepared(preparedProviderHome(pinnedEngine().version), 'the pinned Archon provider plugins'), 'plugins');
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'archon-home-'));
  fs.symlinkSync(plugins, path.join(home, 'plugins'), 'junction');
  const env = { ...process.env, HOME, USERPROFILE: HOME, ARCHON_HOME: home, DO_NOT_TRACK: '1' };
  const jobs = [];
  for (const [name, rel] of [['claude', await claude()], ['mixed', await mixed()]]) {
    const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'archon-cwd-'));
    git(cwd, 'init', '-q');
    install(cwd, rel);
    // Archon's start-up dominates, so the six validations run side by side.
    for (const w of WORKFLOWS) {
      jobs.push(new Promise((resolve) => {
        const child = spawn(bin, ['validate', 'workflows', w, '--cwd', cwd, '--workflow-source', cwd], { env, windowsHide: true });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        child.on('close', (code) => resolve({ name, w, ok: code === 0, out }));
      }));
    }
  }
  for (const { name, w, ok, out } of await Promise.all(jobs)) assert.ok(ok && !/ERROR|WARN/.test(out), `${name}/${w}: ${out}`);
});
