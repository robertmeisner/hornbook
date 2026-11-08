// DH-55: a task build runs only the tests its own changes can affect. Each case runs the gate in a temporary repository with
// an origin. One template repository is built per file and copied for each case.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildBatch, checksExpected, checksKey, checksProblems } from '../src/archon.mjs';
import { BUILDER_INPUTS, buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { runMessage } from '../components/backlog/lib/format.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const sha = (d) => createHash('sha256').update(d).digest('hex');
const git = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

const AFFECTED_TESTS = 'node -e "console.log(\'RAN\', process.argv.slice(1).join(\' \'))" {tests}';
const FULL = 'node -e "console.log(\'FULL\')"';
const LINT = 'node -e "console.log(\'LINT\')"';
const CHECKS = { test: FULL, lint: LINT };
const AFFECTED = { commands: { test: AFFECTED_TESTS }, tests: ['test/**/*.test.mjs'], full: ['docs/**'] };
const RELEASE = 'archon/harness/.shared';

// The fixture: a few modules, tests that reach them by import, by a literal file name, by a literal folder, and transitively.
const FILES = {
  'src/lib.mjs': 'export const v = 1;\n',
  'src/other.mjs': 'export const w = 2;\n',
  'src/orphan.mjs': 'export const o = 3;\n',
  'src/chain/a.mjs': "import { b } from './b.mjs';\nexport const a = b;\n",
  'src/chain/b.mjs': "import { v } from '../lib.mjs';\nexport const b = v;\n",
  'src/data/x.txt': 'x\n',
  'test/a.test.mjs': "import { v } from '../src/lib.mjs';\n",
  'test/b.test.mjs': "import { w } from '../src/other.mjs';\n",
  'test/c.test.mjs': "import fs from 'node:fs';\nfs.readFileSync('src/data/x.txt');\n",
  'test/d.test.mjs': "import { a } from '../src/chain/a.mjs';\n",
  'test/e.test.mjs': "const folder = 'src/data';\n",
  // A literal '.' is the root when read from the repository root, but the test's own folder when read from the file: it reaches test/.
  'test/f.test.mjs': "import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['add', '.'], { windowsHide: true });\n",
  'harness.json': '{}\n',
  'package.json': '{}\n',
};

// One origin and its clone on main, built once per file.
let template = null;
function templateRepo() {
  if (template) return template;
  const dir = tmp('affected-template-');
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', seed);
  for (const [rel, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), text);
  }
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'seed');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  template = { origin, seed, base: git(seed, 'rev-parse', 'HEAD') };
  return template;
}

const envWith = (args) => {
  const env = { ...process.env };
  if (args === null) delete env.ARGUMENTS;
  else env.ARGUMENTS = args;
  return env;
};

// A copy of the template: main at the seed commit, the gate's shared files and the release copies they must match.
function makeRepo(affected = AFFECTED) {
  const t = templateRepo();
  const dir = tmp('affected-');
  const origin = path.join(dir, 'origin.git');
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  fs.cpSync(t.origin, origin, { recursive: true });
  fs.cpSync(t.seed, repo, { recursive: true });
  fs.mkdirSync(out);
  // The copied clone names the template's origin; a rewrite of its config is cheaper than a git process. git writes the URL
  // with backslashes doubled, or with forward slashes, so each spelling is replaced; a push that missed the copy would move
  // the template's origin.
  const config = path.join(repo, '.git/config');
  const spellings = (p) => [p, p.replaceAll('\\', '\\\\'), p.replaceAll('\\', '/')];
  let text = fs.readFileSync(config, 'utf8');
  spellings(t.origin).forEach((from, i) => { text = text.replaceAll(from, spellings(origin)[i]); });
  fs.writeFileSync(config, text);
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  const r = {
    repo,
    out,
    base: t.base,
    git: (...a) => git(repo, ...a),
    write: (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), text);
    },
    // args is the run message's ARGUMENTS: null leaves it unset.
    gate: (argv, args = 'Integration: main') => spawnSync(process.execPath, [GATE, ...argv], { cwd: repo, encoding: 'utf8', windowsHide: true, env: envWith(args) }),
    entries: () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8')),
    key: (stdout) => stdout.match(/^checks key (\w+)/m)[1],
  };
  r.checks = (argv, args) => r.gate(['checks', out, ...argv], args);
  for (const [name, text] of [[`${SHARED}/checks.json`, CHECKS], [`${SHARED}/identity.json`, { release: 'r1' }], [`${SHARED}/affected.json`, affected]]) {
    r.write(name, JSON.stringify(text));
    r.write(`.harness/releases/r1/${name.replace('.archon/workflows/', 'archon/')}`, JSON.stringify(text));
  }
  return r;
}

// The task's own commit on the checkout (main): the edits given, and the files removed.
function task(r, edits, { remove = [] } = {}) {
  for (const [rel, text] of Object.entries(edits)) r.write(rel, text);
  for (const rel of remove) r.git('rm', '-q', rel);
  r.git('add', '-A');
  r.git('commit', '-qm', 'task work');
}

test('checksKey keeps the DH-69 value without an affected object, and adds the object to the key when there is one', () => {
  assert.equal(checksKey('t', { a: 1 }, 'r'), sha(JSON.stringify(['t', { a: 1 }, 'r'])).slice(0, 32));
  assert.equal(checksKey('t', { a: 1 }, 'r', null), checksKey('t', { a: 1 }, 'r'));
  assert.equal(checksKey('t', { a: 1 }, 'r', AFFECTED), sha(JSON.stringify(['t', { a: 1 }, 'r', AFFECTED])).slice(0, 32));
});

test('loadManifest accepts the affected shape and refuses each malformed one with a harness.json: affected message', () => {
  const load = (affected, checks = { test: 'x' }) => {
    const dir = tmp('affected-manifest-');
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'p', version: '1.0.0', checks, affected }));
    return loadManifest(dir);
  };
  const refused = (affected, checks) => {
    try { load(affected, checks); } catch (e) { return e.message; }
    return 'loaded';
  };
  assert.deepEqual(load({ commands: { test: 'node t {tests}' }, tests: ['t/**'] }).affected, { commands: { test: 'node t {tests}' }, tests: ['t/**'] });
  assert.equal(load(undefined).affected, undefined);
  assert.equal(refused({ commands: { nope: 'x' } }), 'harness.json: affected.commands.nope names no check in checks');
  assert.equal(refused({ commands: { test: '' } }), 'harness.json: affected.commands.test must be a non-empty command string');
  assert.equal(refused({ commands: { test: 5 } }), 'harness.json: affected.commands.test must be a non-empty command string');
  assert.equal(refused({ commands: { test: 'node t {tests}' } }), 'harness.json: affected.tests is required because a command uses {tests}');
  assert.equal(refused({ commands: { test: 'node t' }, tests: 'x' }), 'harness.json: affected.tests must be an array of non-empty glob strings');
  assert.equal(refused({ commands: { test: 'node t' }, tests: [''] }), 'harness.json: affected.tests must be an array of non-empty glob strings');
  assert.equal(refused({ commands: { test: 'node t' }, full: [1] }), 'harness.json: affected.full must be an array of non-empty glob strings');
  assert.equal(refused({ commands: { test: 'node t' }, extra: 1 }), 'harness.json: affected.extra is not a setting');
  assert.equal(refused([]), 'harness.json: affected must be an object');
  assert.equal(refused({ tests: [] }), 'harness.json: affected.commands must be an object from check names to commands');
});

test('an extending project’s affected replaces the base’s, and a project without one inherits the base’s', () => {
  const base = tmp('affected-base-');
  fs.writeFileSync(path.join(base, 'harness.json'), JSON.stringify({ name: 'base', version: '1.0.0', checks: { test: 'x', lint: 'y' }, affected: { commands: { test: 'node t {tests}' }, tests: ['t/**'] } }));
  const child = (affected) => {
    const dir = tmp('affected-child-');
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'child', version: '1.0.0', extends: base, affected }));
    return loadManifest(dir).affected;
  };
  assert.deepEqual(child({ commands: { lint: 'node l {files}' } }), { commands: { lint: 'node l {files}' } });
  assert.deepEqual(child(undefined), { commands: { test: 'node t {tests}' }, tests: ['t/**'] });
});

test('a release holds the affected object of its manifest, or null without one, and checks.json is unchanged', async () => {
  const components = (c) => path.join(root, 'components', c);
  for (const affected of [{ commands: { ok: 'node -e 0' } }, undefined]) {
    const dir = tmp('affected-builder-');
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({
      name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
      archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail'] },
      checks: { ok: 'node -e 0' }, affected,
      components: {
        core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
        'read-guard': { kind: 'plugin', source: { type: 'local', path: components('read-guard') } },
        policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
        workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'harness-selftest'] },
      },
    }));
    const { dir: rel } = await buildRelease(dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(rel, RELEASE, 'affected.json'), 'utf8')), affected ?? null);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(rel, RELEASE, 'checks.json'), 'utf8')), { ok: 'node -e 0' });
  }
});

test('an affected run runs the test files its changes reach by import, literal file name and literal folder, and records the tier, reason, tests, base and time', () => {
  const r = makeRepo();
  // src/lib.mjs is imported by test a directly and by test d through the chain; src/data/x.txt is named by c and in e's folder.
  task(r, { 'src/lib.mjs': 'export const v = 2;\n', 'src/data/x.txt': 'changed\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  const [test, lint] = r.entries();
  assert.equal(test.tier, 'affected');
  // test f names '.' from its own folder, so it reaches test/ and every test in it.
  assert.deepEqual(test.tests, ['test/a.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs', 'test/e.test.mjs', 'test/f.test.mjs']);
  assert.equal(test.reason, 'affected: 5 test file(s) for 2 changed file(s)');
  assert.equal(test.base, r.base);
  assert.equal(test.command, AFFECTED_TESTS.replace('{tests}', '"test/a.test.mjs" "test/c.test.mjs" "test/d.test.mjs" "test/e.test.mjs" "test/f.test.mjs"'));
  assert.ok(Number.isInteger(test.durationMs));
  assert.match(fs.readFileSync(test.log, 'utf8'), /^RAN test\/a\.test\.mjs test\/c\.test\.mjs test\/d\.test\.mjs test\/e\.test\.mjs test\/f\.test\.mjs$/m);
  assert.equal(lint.tier, 'full');
  assert.equal(lint.reason, 'full: no affected command for lint');
  assert.equal(lint.command, LINT);
  assert.equal(r.key(res.stdout), checksKey(r.git('rev-parse', 'HEAD^{tree}'), CHECKS, 'r1', AFFECTED));
  assert.match(res.stdout, /^pass test \(.+\)\ntest: affected: 5 test file\(s\) for 2 changed file\(s\), \d+\.\ds$/m);
});

test('the affected selection follows a chain of imports, a changed test file and a literal folder, and not the tests that reach nothing changed', () => {
  // test d reaches src/chain/b.mjs only through src/chain/a.mjs; test b is changed; test e names the folder of y.txt.
  const r = makeRepo();
  task(r, { 'src/chain/b.mjs': 'export const b = 3;\n', 'test/b.test.mjs': "import { w } from '../src/other.mjs';\n// edited\n", 'src/data/y.txt': 'y\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(r.entries()[0].tests, ['test/b.test.mjs', 'test/d.test.mjs', 'test/e.test.mjs', 'test/f.test.mjs']);
});

test('an affected run that cannot narrow runs the full command, with its reason, also with an uncommitted or untracked change', () => {
  const cases = [
    { why: 'no integration branch in the run message', args: null, dirty: true, edits: { 'src/lib.mjs': 'x\n' }, reason: 'full: no integration branch in the run message' },
    { why: 'a run message with no Integration line', args: 'Backlog task T-1', edits: { 'src/lib.mjs': 'x\n' }, reason: 'full: no integration branch in the run message' },
    { why: 'origin lacks the branch', args: 'Integration: nope', edits: { 'src/lib.mjs': 'x\n' }, reason: 'full: no merge base with origin/nope' },
    { why: 'a deleted source file', edits: {}, remove: ['src/other.mjs'], reason: 'full: src/other.mjs was deleted' },
    { why: 'a built-in full glob', dirty: true, edits: { 'package.json': '{"a":1}\n' }, reason: 'full: package.json matches **/package.json' },
    { why: 'harness.json', edits: { 'harness.json': '{"a":1}\n' }, reason: 'full: harness.json matches harness.json' },
    { why: 'a configured full glob', edits: { 'docs/x.md': 'doc\n' }, reason: 'full: docs/x.md matches docs/**' },
    { why: 'a path the shell would change', edits: { 'src/odd(1).txt': 'x\n' }, reason: 'full: src/odd(1).txt has characters the shell would change' },
    { why: 'a file no test reaches', edits: { 'src/orphan.mjs': 'export const o = 4;\n' }, reason: 'full: no test reaches src/orphan.mjs' },
    { why: 'a removed test file that selects nothing', edits: {}, remove: ['test/a.test.mjs'], reason: 'full: no tests selected' },
    { why: 'no changed files', edits: null, reason: 'full: no changed files' },
  ];
  for (const c of cases) {
    const r = makeRepo();
    if (c.edits) task(r, c.edits, { remove: c.remove ?? [] });
    // An untracked file leaves the tree unclean; scratch.txt sorts after package.json, so that case keeps its reason.
    if (c.dirty) r.write('scratch.txt', 'untracked\n');
    const res = r.checks(['implement', '--affected'], c.args === undefined ? 'Integration: main' : c.args);
    assert.equal(res.status, 0, `${c.why}: ${res.stderr}`);
    for (const e of r.entries()) {
      assert.equal(e.tier, 'full', c.why);
      assert.equal(e.tests, null, c.why);
    }
    assert.equal(r.entries()[0].reason, c.reason, c.why);
    assert.equal(r.entries()[0].command, FULL, c.why);
    // An untracked file leaves the tree unclean, so no key is recorded.
    if (c.dirty) assert.equal(r.entries()[0].key, null, `${c.why}: an untracked file leaves the key unset`);
  }
});

test('an affected command longer than 8000 characters runs the full command', () => {
  const r = makeRepo({ ...AFFECTED, commands: { test: `${AFFECTED_TESTS} ${'x'.repeat(8000)}` } });
  task(r, { 'src/lib.mjs': 'x\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'full');
  assert.equal(r.entries()[0].reason, 'full: the affected command is longer than 8000 characters');
  assert.equal(r.entries()[0].command, FULL);
});

// The fixtures below put their tests in the base, so they are not changed files; the change to what they reach selects them.
test('a selected test whose path the shell would change runs the full command', () => {
  const r = makeRepo();
  r.write('test/g$h.test.mjs', "import { v } from '../src/lib.mjs';\n");
  r.git('add', '-A');
  r.git('commit', '-qm', 'baseline');
  r.git('push', '-q', 'origin', 'main');
  task(r, { 'src/lib.mjs': 'x\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'full');
  assert.equal(r.entries()[0].reason, 'full: test/g$h.test.mjs has characters the shell would change');
});

test('a tracked test with a Git-quoted name that reaches a change runs the full command', () => {
  const r = makeRepo();
  r.write('test/é.test.mjs', "import { v } from '../src/lib.mjs';\n");
  r.git('add', '-A');
  r.git('commit', '-qm', 'baseline');
  r.git('push', '-q', 'origin', 'main');
  task(r, { 'src/lib.mjs': 'x\n' });
  const res = r.gate(['affected', r.git('merge-base', 'HEAD', 'origin/main')]);
  assert.equal(res.status, 0, res.stderr);
  const [entry] = JSON.parse(res.stdout);
  assert.equal(entry.tier, 'full');
  assert.equal(entry.reason, 'full: test/é.test.mjs has characters the shell would change');
  assert.equal(entry.command, FULL);
});

test('an incomplete repository enumeration runs the full check', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const preload = path.join(r.out, 'fail-git.mjs');
  fs.writeFileSync(preload, `import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const original = child.spawnSync;
child.spawnSync = function injectedSpawnSync(cmd, args, options) { return cmd === 'git' && args[0] === 'ls-files'
  ? { status: null, error: Object.assign(new Error('overflow'), { code: 'ENOBUFS' }), stdout: 'test/a.test.mjs\\0src/lib.mjs\\0' }
  : original.call(this, cmd, args, options); };
syncBuiltinESMExports();
`);
  const env = { ...envWith('Integration: main'), NODE_OPTIONS: `--import=${JSON.stringify(preload)}` };
  for (const argv of [['affected', r.base], ['checks', r.out, 'verify', '--affected']]) {
    const res = spawnSync(process.execPath, [GATE, ...argv], { cwd: r.repo, encoding: 'utf8', windowsHide: true, env });
    assert.equal(res.status, 0, res.stderr);
    const entry = argv[0] === 'affected' ? JSON.parse(res.stdout)[0] : r.entries()[0];
    assert.equal(entry.tier, 'full');
    assert.equal(entry.reason, 'full: cannot enumerate repository files');
    assert.equal(entry.command, FULL);
    if (argv[0] === 'checks') assert.match(fs.readFileSync(entry.log, 'utf8'), /^FULL$/m);
  }
});

test('an incomplete status runs the full check', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const preload = path.join(r.out, 'fail-git.mjs');
  fs.writeFileSync(preload, `import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const original = child.spawnSync;
child.spawnSync = function injectedSpawnSync(cmd, args, options) { return cmd === 'git' && args[0] === 'status'
  ? { status: null, error: Object.assign(new Error('overflow'), { code: 'ENOBUFS' }), stdout: '' }
  : original.call(this, cmd, args, options); };
syncBuiltinESMExports();
`);
  const env = { ...envWith('Integration: main'), NODE_OPTIONS: `--import=${JSON.stringify(preload)}` };
  for (const argv of [['affected', r.base], ['checks', r.out, 'verify', '--affected']]) {
    const res = spawnSync(process.execPath, [GATE, ...argv], { cwd: r.repo, encoding: 'utf8', windowsHide: true, env });
    assert.equal(res.status, 0, res.stderr);
    const entry = argv[0] === 'affected' ? JSON.parse(res.stdout)[0] : r.entries()[0];
    assert.equal(entry.tier, 'full');
    assert.equal(entry.reason, 'full: cannot enumerate untracked files');
    assert.equal(entry.command, FULL);
    if (argv[0] === 'checks') assert.match(fs.readFileSync(entry.log, 'utf8'), /^FULL$/m);
  }
});

test('quoted changed paths fall back safely for tracked and untracked files', () => {
  for (const tracked of [true, false]) {
    const r = makeRepo();
    if (tracked) {
      r.write('src/é.mjs', 'original\n');
      r.git('add', '-A');
      r.git('commit', '-qm', 'baseline');
      r.git('push', '-q', 'origin', 'main');
    }
    r.write('src/é.mjs', 'changed\n');
    const res = r.checks(['verify', '--affected']);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(r.entries()[0].reason, 'full: src/é.mjs has characters the shell would change');
    assert.equal(r.entries()[0].command, FULL);
  }
});

test('an escaped quote before a file literal does not hide a reaching test', () => {
  const r = makeRepo();
  r.write('test/escaped.test.mjs', String.raw`const label = "hello \" world"; const file = "src/lib.mjs";`);
  r.write('test/escaped-single.test.mjs', String.raw`const label = 'hello \' world'; const file = 'src/lib.mjs';`);
  r.write('test/escaped-template.test.mjs', "const label = `hello \\` world`; const file = `src/lib.mjs`;");
  r.git('add', 'test/escaped.test.mjs', 'test/escaped-single.test.mjs', 'test/escaped-template.test.mjs');
  r.git('commit', '-qm', 'add reaching test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(r.entries()[0].tests, ['test/a.test.mjs', 'test/d.test.mjs', 'test/escaped-single.test.mjs', 'test/escaped-template.test.mjs', 'test/escaped.test.mjs', 'test/f.test.mjs']);
});

test('a literal inside a template expression does not hide a reaching test', () => {
  const r = makeRepo();
  r.write('test/interpolated.test.mjs', 'const x = `prefix ${"src/lib.mjs"}`;');
  r.git('add', 'test/interpolated.test.mjs');
  r.git('commit', '-qm', 'add reaching test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(r.entries()[0].tests.includes('test/interpolated.test.mjs'));
});

test('a regular expression with quotes does not hide a reaching literal', () => {
  const r = makeRepo();
  r.write('test/regex.test.mjs', 'const r = /"[\\/]/; const file = "src/lib.mjs";');
  r.write('test/control-regex.test.mjs', 'if ((true)) /"/.test(x); const file = "src/lib.mjs";');
  r.write('test/comment-regex.test.mjs', 'if /* comment */ (true) /"/.test(x); const file = "src/lib.mjs";');
  r.write('test/else-regex.test.mjs', 'if (false) x(); else /"/.test(x); const file = "src/lib.mjs";');
  r.git('add', 'test/comment-regex.test.mjs', 'test/regex.test.mjs', 'test/control-regex.test.mjs', 'test/else-regex.test.mjs');
  r.git('commit', '-qm', 'add reaching test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(r.entries()[0].tests, ['test/a.test.mjs', 'test/comment-regex.test.mjs', 'test/control-regex.test.mjs', 'test/d.test.mjs', 'test/else-regex.test.mjs', 'test/f.test.mjs', 'test/regex.test.mjs']);
});

test('an ambiguous slash selects its test conservatively', () => {
  const r = makeRepo();
  r.write('test/ambiguous.test.mjs', 'const value = a / b; const file = "src/lib.mjs";');
  r.git('add', 'test/ambiguous.test.mjs');
  r.git('commit', '-qm', 'add ambiguous test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'affected');
  assert.ok(r.entries()[0].tests.includes('test/ambiguous.test.mjs'));
});

test('division after an object does not hide a reaching test', () => {
  const r = makeRepo();
  r.write('test/division.test.mjs', 'const n = {} / 2; const f = "src/lib.mjs";');
  r.git('add', 'test/division.test.mjs');
  r.git('commit', '-qm', 'add division test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'affected');
  assert.ok(r.entries()[0].tests.includes('test/division.test.mjs'));
  r.write('package.json', '{}');
  assert.equal(r.checks(['verify', '--affected']).status, 0);
  assert.equal(r.entries()[0].reason, 'full: package.json matches **/package.json');
});

test('an unrelated interpolated template does not reach every file', () => {
  const r = makeRepo();
  r.write('test/unrelated.test.mjs', 'const x = `hello ${name}`;');
  r.git('add', 'test/unrelated.test.mjs');
  r.git('commit', '-qm', 'add unrelated test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'affected');
  assert.ok(!r.entries()[0].tests.includes('test/unrelated.test.mjs'));
});

test('a template expression reaches literals and preserves full reason order', () => {
  const r = makeRepo();
  r.write('test/ambiguous.test.mjs', 'const x = `hello ${lookup("src/\\u006cib.mjs")}`;');
  r.git('add', 'test/ambiguous.test.mjs');
  r.git('commit', '-qm', 'add ambiguous test');
  r.git('update-ref', 'refs/remotes/origin/main', r.git('rev-parse', 'HEAD'));
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'affected');
  assert.ok(r.entries()[0].tests.includes('test/ambiguous.test.mjs'));

  r.write('package.json', '{"changed":true}\n');
  let preview = r.gate(['affected', r.git('rev-parse', 'HEAD')]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout)[0].reason, 'full: package.json matches **/package.json');
  r.write('package.json', FILES['package.json']);
  fs.unlinkSync(path.join(r.repo, 'src/lib.mjs'));
  preview = r.gate(['affected', r.git('rev-parse', 'HEAD')]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout)[0].reason, 'full: src/lib.mjs was deleted');
  r.write('src/lib.mjs', FILES['src/lib.mjs']);
  r.write('unsafe$.mjs', 'changed\n');
  preview = r.gate(['affected', r.git('rev-parse', 'HEAD')]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout)[0].reason, 'full: unsafe$.mjs has characters the shell would change');
});

test('a dynamic import written with a template literal that has no interpolation names its file', () => {
  const r = makeRepo();
  r.write('src/only.mjs', 'export const q = 1;\n');
  r.write('test/h.test.mjs', 'const m = await import(`../src/only.mjs`);\n');
  r.git('add', '-A');
  r.git('commit', '-qm', 'baseline');
  r.git('push', '-q', 'origin', 'main');
  task(r, { 'src/only.mjs': 'export const q = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.entries()[0].tier, 'affected');
  // test f reaches every test file, so it reaches h and, through h, src/only.mjs.
  assert.deepEqual(r.entries()[0].tests, ['test/f.test.mjs', 'test/h.test.mjs']);
});

test('extensionless imports separated by comments select every reaching test', () => {
  const r = makeRepo();
  r.write('test/b.test.mjs', "import { v } from /* comment */ '../src/lib';\n");
  r.git('add', '-A');
  r.git('commit', '-qm', 'baseline');
  const base = r.git('rev-parse', 'HEAD');
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.gate(['affected', base]);
  assert.equal(res.status, 0, res.stderr);
  const selection = JSON.parse(res.stdout)[0];
  assert.equal(selection.tier, 'affected');
  assert.deepEqual(selection.tests, ['test/a.test.mjs', 'test/b.test.mjs', 'test/d.test.mjs', 'test/f.test.mjs']);
});

test('{files} takes the quoted changed files and {base} the merge base, and a command without placeholders runs as written', () => {
  const filesCmd = "node -e \"console.log('FILES', process.argv.slice(1).join(' '), '{base}')\" {files}";
  const r = makeRepo({ commands: { test: filesCmd } });
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const base = r.base;
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  const [e] = r.entries();
  assert.equal(e.tier, 'affected');
  assert.equal(e.tests, null);
  assert.equal(e.reason, 'affected: 1 changed file(s)');
  assert.equal(e.command, filesCmd.replace('{files}', '"src/lib.mjs"').replace('{base}', base));
  assert.match(fs.readFileSync(e.log, 'utf8'), new RegExp(`^FILES src/lib\\.mjs ${base}$`, 'm'));

  const plain = makeRepo({ commands: { test: "node -e \"console.log('PLAIN')\"" } });
  task(plain, { 'src/lib.mjs': 'export const v = 2;\n' });
  assert.equal(plain.checks(['implement', '--affected']).status, 0);
  assert.equal(plain.entries()[0].command, "node -e \"console.log('PLAIN')\"");
  assert.equal(plain.entries()[0].reason, 'affected: 1 changed file(s)');
});

test('without --affected the checks run their full commands under the DH-69 key, with and without an affected config', () => {
  for (const affected of [AFFECTED, null]) {
    const r = makeRepo(affected);
    const res = r.checks(['implement']);
    assert.equal(res.status, 0, res.stderr);
    const tree = r.git('rev-parse', 'HEAD^{tree}');
    assert.equal(r.key(res.stdout), checksKey(tree, CHECKS, 'r1'));
    const [test] = r.entries();
    assert.equal(test.key, checksKey(tree, CHECKS, 'r1'));
    assert.deepEqual([test.tier, test.reason, test.tests, test.base, test.command], ['full', 'full: not an affected run', null, null, FULL]);
    assert.match(res.stdout, /^test: full: not an affected run, \d+\.\ds$/m);
    assert.match(fs.readFileSync(test.log, 'utf8'), /^FULL$/m);
  }
});

test('a failed integration refresh runs the full check even with a stale tracking ref', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const env = { ...envWith('Integration: main'), HB_INTEGRATION_FETCH_FAILED: '1' };
  const res = spawnSync(process.execPath, [GATE, 'checks', r.out, 'verify', '--affected'], { cwd: r.repo, encoding: 'utf8', windowsHide: true, env });
  assert.equal(res.status, 0, res.stderr);
  const entry = r.entries()[0];
  assert.equal(entry.tier, 'full');
  assert.equal(entry.reason, 'full: no merge base with origin/main');
  assert.equal(entry.command, FULL);
});

test('an affected result is reused only for the same key and command, and a full result covers any selection of the same tree', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  r.checks(['implement', '--affected']);
  const recorded = r.entries()[0];
  const again = r.checks(['verify', '--reuse', '--affected']);
  assert.equal(again.status, 0, again.stderr);
  const [e] = r.entries();
  assert.equal(e.reused, true);
  assert.deepEqual([e.tier, e.reason, e.tests, e.base, e.durationMs], [recorded.tier, recorded.reason, recorded.tests, recorded.base, recorded.durationMs]);
  assert.match(again.stdout, /^reused test \(/m);
  assert.ok(again.stdout.includes(`test: ${recorded.reason}, ${(recorded.durationMs / 1000).toFixed(1)}s`), again.stdout);

  // With no Integration line the same tree selects everything: the affected result is not reused for it.
  const full = r.checks(['final-gate', '--reuse', '--affected'], null);
  assert.equal(full.status, 0, full.stderr);
  assert.doesNotMatch(full.stdout, /reused test/);
  assert.equal(r.entries()[0].reused, false);
  assert.equal(r.entries()[0].tier, 'full');
  assert.equal(r.entries()[0].command, FULL);

  // That full result covers the affected selection of the same tree, so it is reused.
  const back = r.checks(['verify', '--reuse', '--affected']);
  assert.match(back.stdout, /^reused test \(/m);
  assert.equal(r.entries()[0].tier, 'full');
  assert.equal(r.entries()[0].reused, true);
});

test('a merge of a newer integration commit leaves its files out of the task’s own changes, and the tier stays affected', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  // The integration branch gets a newer commit, which the task merges; the commit's files are not the task's own.
  r.git('checkout', '-q', '-b', 'integ', r.base);
  r.write('harness.json', '{"name":"integ"}\n');
  r.write('src/other.mjs', 'export const w = 9;\n');
  r.git('add', '-A');
  r.git('commit', '-qm', 'integration');
  r.git('push', '-q', 'origin', 'integ:main');
  const integration = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--no-edit', 'integ');
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  const [e] = r.entries();
  assert.equal(e.tier, 'affected');
  assert.deepEqual(e.tests, ['test/a.test.mjs', 'test/d.test.mjs', 'test/f.test.mjs']);
  assert.equal(e.base, integration);
});

test('gate.mjs affected previews the selection and runs no check; a flag without a step, or an unknown flag, is refused', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const base = r.base;
  const res = r.gate(['affected', base]);
  assert.equal(res.status, 0, res.stderr);
  const rows = JSON.parse(res.stdout);
  assert.deepEqual(rows.map((x) => [x.name, x.tier]), [['test', 'affected'], ['lint', 'full']]);
  assert.deepEqual(rows[0].tests, ['test/a.test.mjs', 'test/d.test.mjs', 'test/f.test.mjs']);
  assert.equal(rows[1].reason, 'full: no affected command for lint');
  assert.deepEqual(fs.readdirSync(r.out), []);
  for (const argv of [['checks', r.out, '--affected'], ['checks', r.out, 'verify', '--bogus']]) {
    const bad = r.gate(argv);
    assert.notEqual(bad.status, 0, argv.join(' '));
    assert.match(bad.stderr, /GATE FAILED: usage: checks <outDir> \[<step>\] \[--reuse\] \[--affected\]/);
  }
});

test('checksExpected names the key an affected run wrote, and the reused entries of its verify agree', () => {
  const r = makeRepo();
  task(r, { 'src/lib.mjs': 'export const v = 2;\n' });
  const res = r.checks(['implement', '--affected']);
  assert.equal(res.status, 0, res.stderr);
  const key = r.key(res.stdout);
  assert.equal(checksExpected(r.repo, 'r1', r.repo, true), key);
  const reused = r.checks(['verify', '--reuse', '--affected']);
  assert.equal(reused.status, 0, reused.stderr);
  const nodes = [{ nodeId: 'verify', state: 'completed', outputPreview: reused.stdout }];
  assert.deepEqual(checksProblems(nodes, r.entries(), checksExpected(r.repo, 'r1', r.repo, true)), []);
  // A fallback run without the Integration line keeps the same affected key, since the release's affected object is unchanged.
  const fallback = r.checks(['final-gate', '--reuse', '--affected'], null);
  assert.equal(r.key(fallback.stdout), key);
  assert.equal(checksExpected(r.repo, 'r1', r.repo, true), key);
  assert.deepEqual(checksProblems([{ nodeId: 'verify', state: 'completed', outputPreview: fallback.stdout }], r.entries(), key), []);
  // The fallback's full result is then reused under the same affected key, and its reused entries agree with it too.
  const reusedFallback = r.checks(['verify', '--reuse', '--affected'], null);
  assert.match(reusedFallback.stdout, /^reused test \(/m);
  assert.deepEqual(checksProblems([{ nodeId: 'verify', state: 'completed', outputPreview: reusedFallback.stdout }], r.entries(), checksExpected(r.repo, 'r1', r.repo, true)), []);
  // Without the flag the expected key is DH-69's, and the release copy holds no object for it.
  assert.equal(checksExpected(r.repo, 'r1', r.repo), checksKey(r.git('rev-parse', 'HEAD^{tree}'), CHECKS, 'r1'));
});

test('the builder fingerprints every component the host imports', () => {
  // Host imports from components/ are read from the same tree the builder fingerprint covers (review finding 4).
  const srcDir = path.join(root, 'src');
  const imported = fs.readdirSync(srcDir).filter((f) => f.endsWith('.mjs'))
    .flatMap((f) => [...fs.readFileSync(path.join(srcDir, f), 'utf8').matchAll(/from '\.\.\/(components\/[^']+)'/g)].map((m) => path.dirname(m[1])));
  assert.ok(imported.length > 0);
  for (const dir of new Set(imported)) assert.ok(BUILDER_INPUTS.includes(dir), `${dir} is not a builder input`);
});

test('verifyRun checks a harness-task run against the affected key only', () => {
  const src = fs.readFileSync(path.join(root, 'src/archon.mjs'), 'utf8');
  assert.match(src, /checksExpected\(project, started\.id, wt, workflow === 'harness-task'\)/);
});

test('the run message names the integration branch after the batch baseline, and lists the paths after Excluded', () => {
  const sections = {
    description: 'Why.', scope: 's', excluded: 'nothing else',
    acceptance: [{ text: 'first' }], dod: [{ text: 'done' }], plan: '1. one',
  };
  const stub = { id: 'T-1', version: 'f'.repeat(64), title: 'Stub task', sections };
  const msg = runMessage(stub, { batchBaseline: 'b'.repeat(40), integration: 'hb/task/DH-2', paths: ['src/a.mjs', 'test/a.test.mjs'] });
  assert.match(msg, /\nBatch baseline: b{40}\nIntegration: hb\/task\/DH-2\nReview range: origin\/hb\/task\/DH-2\.\.\.HEAD\n/);
  assert.match(msg, /\nExcluded:\nnothing else\n\nPaths:\nsrc\/a\.mjs\ntest\/a\.test\.mjs\n\nAcceptance criteria:\n/);
  assert.match(runMessage(stub, { batchBaseline: 'b'.repeat(40), integration: 'main' }), /\nExcluded:\nnothing else\n\nPaths:\n\(none\)\n\nAcceptance criteria:\n/);
});

test('the harness-task run receipt summarises each check: tier, reason, selected test count, time and reuse', () => {
  const record = { workflow: 'harness-task', run: 'run-1234567890', baseline: 'a'.repeat(40), verdict: 'approve', provenance: { task: 'Backlog task T-1 (version abc): stub', release: 'r1' }, nodes: {} };
  const status = { claim: null, batchBaseline: 'b'.repeat(40) };
  const withChecks = tmp('affected-receipt-');
  fs.writeFileSync(path.join(withChecks, 'checks.json'), JSON.stringify([
    { name: 'test', tier: 'affected', reason: 'affected: 1 changed file(s)', tests: ['a', 'b'], durationMs: 12, reused: false, step: 'implement', command: 'x', key: 'k' },
    { name: 'lint', tier: 'full', reason: 'full: no changed files', tests: null, durationMs: 3, reused: true, step: 'implement', command: 'y', key: 'k' },
  ]));
  const { batch } = buildBatch(record, { actor: 'claude:tester', artifacts: withChecks, status, head: 'h', tree: 't' });
  const run = batch.receipts.find((x) => x.type === 'run');
  assert.deepEqual(run.checks, [
    { name: 'test', tier: 'affected', reason: 'affected: 1 changed file(s)', tests: 2, durationMs: 12, reused: false, step: 'implement' },
    { name: 'lint', tier: 'full', reason: 'full: no changed files', tests: null, durationMs: 3, reused: true, step: 'implement' },
  ]);
  const none = buildBatch(record, { actor: 'claude:tester', artifacts: tmp('affected-receipt-none-'), status, head: 'h', tree: 't' });
  assert.equal(none.batch.receipts.find((x) => x.type === 'run').checks, null);
});

test('harness-task runs its three checks with --affected, and its review names the tier and the outside-Paths rule', () => {
  const text = fs.readFileSync(path.join(root, 'components/workflows/harness-task/harness-task.yaml'), 'utf8');
  for (const s of ['checks "$ARTIFACTS_DIR" implement --affected', 'checks "$ARTIFACTS_DIR" verify --reuse --affected', 'checks "$ARTIFACTS_DIR" final-gate --reuse --affected']) {
    assert.ok(text.includes(s), s);
  }
  assert.ok(text.includes('its tier and reason'));
  assert.ok(text.includes("Each such file outside the task's Paths block is a should finding"));
});
