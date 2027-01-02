import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { task } from './backlog-helpers.mjs';
import { applyNext, applyProject, printApply, setupLines } from '../src/apply.mjs';
import { buildRelease, builderIdentity, dryRunBuild } from '../src/build.mjs';
import { printedArg, uninstall } from '../src/project.mjs';
import { doctor, doctorProbe } from '../src/doctor.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { toolPath } from '../src/tools.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { statePath } from '../src/names.mjs';
import { hourAgo, playWindows } from './later-program.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'shop');
const remote = path.join(TEST_TMP, 'remote.git');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const fakeDoctor = () => ({ manual: ['manual step'] });
const platform = `${process.platform}-${process.arch}`;
const source = { type: 'github-release', repo: 'test/rtk', constraint: '1.0.0' };
const rtk = { version: '1.0.0', bin: { [platform]: 'rtk' } };
const skill = '---\nname: sample\ndescription: Use when testing.\n---\ncontent\n';
const fakeTools = async (p, { onProvider }) => {
  assert.match(readJson(statePath(p, 'local.json')).skipped.join(), /RTK tool not installed|^$/);
  const bin = toolPath('rtk', rtk);
  writeFile(bin, 'fake tool');
  onProvider('codex');
  onProvider('claude');
  return { rtk: bin };
};

function fixture() {
  fs.mkdirSync(project, { recursive: true });
  git(TEST_TMP, 'init', '--bare', '-q', remote);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'remote', 'add', 'origin', remote);
  writeJson(path.join(project, 'harness.json'), {
    name: 'shop-api', version: '1.0.0', agents: ['claude', 'codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
      skills: { kind: 'skills', source: { type: 'local', path: 'skills' } },
      rtk: { kind: 'tool', source, assets: { [platform]: 'rtk' }, bin: rtk.bin },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
    },
  });
  writeFile(path.join(project, 'workflow-models.yaml'), 'default: claude/opus low\nreview: codex/m low\n');
  writeFile(path.join(project, 'skills/sample/SKILL.md'), skill);
  writeJson(path.join(project, 'harness.lock.json'), { components: { rtk: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40), assets: { [platform]: { name: 'rtk', sha256: 'x' } } } } });
  writeFile(path.join(TEST_TMP, 'home/.agents/skills/sample/SKILL.md'), skill);
  git(project, 'add', 'harness.json'); git(project, 'commit', '-qm', 'initial');
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
}

test('apply creates and repairs setup, refuses edits, and remembers provider progress', async () => {
  fixture();
  writeJson(statePath(project, 'ui.json'), { pid: process.pid, port: 3090 });
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };
  await assert.rejects(applyProject(project, { ...options, installTools: async (_p, { onProvider }) => {
    onProvider('codex'); throw new Error('later provider failed');
  } }), /^Error: later provider failed; once that cause is gone, running hb apply --as human:test again is enough/);
  assert.deepEqual(readJson(statePath(project, 'providers.json')).registered, ['codex']);
  const first = await applyProject(project, options);
  // The activation records the hb that made it, so a rollback by this hb is not refused as behind (src/session.mjs).
  assert.equal(readJson(statePath(project, 'active.json')).activatedBy.fingerprint, builderIdentity().fingerprint);
  assert.deepEqual(readJson(statePath(project, 'providers.json')).registered, ['codex', 'claude']);
  assert.equal(fs.readFileSync(path.join(project, '.agents/skills/sample/SKILL.md'), 'utf8'), skill);
  assert.deepEqual(readJson(statePath(project, 'ledger.json')).reused, {});
  const hook = readJson(statePath(project, 'local.json')).entries.find((e) => e.kind === 'codex-hook');
  assert.ok(hook);
  assert.match(hook.command, /rtk.*hook codex/);
  assert.match(JSON.stringify(readJson(path.join(project, '.codex/hooks.json'))), /hook codex/);
  assert.deepEqual(first.providers, ['codex', 'claude']);
  // The apply that creates the ledger names the branch it recorded as integration; a later apply does not repeat it.
  assert.equal(first.integration, 'main');
  assert.equal(first.backlog.integration, 'main');
  const lines = [];
  const say = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { printApply(first); } finally { console.log = say; }
  assert.equal(lines.filter((l) => l.startsWith('Integration branch recorded: main;')).length, 1, lines.join('\n'));
  // A person who sets the harness up is product owner and owner, and names the coordinator.
  assert.deepEqual(first.roles.recorded, { po: 'human:test', owner: 'human:test', implementer: 'pool:agents' });
  assert.match(first.restartWarning, /3090/);
  // hb apply ends with its next steps: the setup to save, commit and push when there is some, then hb doctor.
  const save = 'next: save the setup: run the commands listed under "Setup files to save", in order';
  assert.ok(first.setup.commands.length);
  const direct = applyNext(first);
  assert.deepEqual(applyNext({ setup: { commands: [] } }), ['next: hb doctor']);
  // A private route keeps its own commit and push line and gets no second one.
  const routed = applyNext({ setup: first.setup, privatePush: { alias: 'hb-private', branch: 'main' } });
  assert.equal(routed.length, 3);
  assert.equal(routed[0], save);
  assert.match(routed[1], /^next: commit the setup and push it to the private route only: /);
  // An apply never stages the setup: `staged` is an activated upgrade's report, so its section keeps the commands.
  assert.equal('staged' in first.setup, false);
  assert.ok(!setupLines(first.setup).some((line) => line.includes('is staged')));
  git(project, 'push', '-q', 'origin', 'main', 'main:hb/integration');
  git(project, 'remote', 'set-head', 'origin', 'main');
  task(project, ['set', 'integration', 'hb/integration'], { as: 'human:test' });
  git(project, 'checkout', '-qb', 'work');
  // DH-3205: a later program has the number of an ended hb ui on Windows.
  const realReader = playWindows(new Date());
  writeJson(statePath(project, 'ui.json'), { pid: process.pid, port: 3091, startedAt: hourAgo().toISOString() });
  const repeated = await applyProject(project, options);
  realReader();
  assert.equal(fs.existsSync(statePath(project, 'ui.json')), false);
  assert.equal(repeated.restartWarning, null);
  assert.equal(repeated.integration, null);
  const next = applyNext(repeated).join('\n');
  assert.match(next, /commit only the reviewed setup on work/);
  assert.match(next, /only .*setup.*origin\/hb\/integration.*hb doctor/s);
  assert.doesNotMatch(next, /git push|commit the setup and push/);
  assert.deepEqual(direct, [save, 'next: commit only the reviewed setup on main and, if authorized, run git push origin main', 'next: hb doctor']);
  // The ledger exists now, so an apply with no name writes nothing under anyone's name and is not refused.
  const { actor: _named, ...unnamed } = options;
  const savedActor = process.env.HB_ACTOR;
  delete process.env.HB_ACTOR;
  try { await applyProject(project, unnamed); } finally { if (savedActor !== undefined) process.env.HB_ACTOR = savedActor; }
  assert.match(git(project, 'show', 'origin/hb/backlog:config.yml'), /task_prefix: SA/);
  assert.ok(fs.existsSync(path.join(project, 'backlog/config.yml')));
  const local = fs.readFileSync(statePath(project, 'local.json'), 'utf8');
  const history = fs.readFileSync(statePath(project, 'active.json'), 'utf8');
  writeJson(statePath(project, 'ui.json'), { pid: 2147483647, port: 3091 });
  const second = await applyProject(project, options);
  assert.equal(fs.existsSync(statePath(project, 'ui.json')), false);
  assert.equal(second.noop, true);
  assert.equal(second.restartWarning, null);
  assert.equal(fs.readFileSync(statePath(project, 'local.json'), 'utf8'), local);
  // Doctor lists by hand only what it cannot check; a sign-in, a trust or the instruction files are next steps or
  // warnings while unmet. The Claude trust is unknown only when Claude Code's plugin list cannot be read.
  const external = { spend: () => ({}), projects: () => [] };
  // One probe for both reads: its CLI, sign-in and origin answers are read once, and only the plugin list differs.
  const probe = { ...doctorProbe(project), onPath: () => true };
  const manualWith = (plugins) => doctor(project, { external, probe: { ...probe, plugins } }).manual;
  assert.deepEqual(manualWith(() => null), ["cannot be checked from here: a person confirms once that Claude Code's workspace trust prompt was accepted in this folder"]);
  assert.deepEqual(manualWith(() => [{ id: 'hb-core@skills-dir', enabled: true }]), []);
  assert.equal(fs.readFileSync(statePath(project, 'active.json'), 'utf8'), history);
  const ledger = readJson(statePath(project, 'ledger.json'));
  const owned = Object.keys(ledger.files)[0];
  assert.ok(owned);
  const file = path.join(project, owned);
  fs.rmSync(file);
  await applyProject(project, options);
  assert.ok(fs.existsSync(file));
  writeFile(file, 'edited');
  const before = fs.readFileSync(statePath(project, 'active.json'), 'utf8');
  await assert.rejects(applyProject(project, options), /modified:.*\n.*hb apply --force replaces them/s);
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited');
  assert.equal(fs.readFileSync(statePath(project, 'active.json'), 'utf8'), before);
  // The command doctor prints for such a file works: --force puts the release's copy back, names the file and keeps the
  // edited version under .hornbook/replaced/, which git ignores.
  const forced = await applyProject(project, { ...options, force: true });
  assert.notEqual(fs.readFileSync(file, 'utf8'), 'edited');
  assert.deepEqual([forced.forced.replaced, forced.forced.removed], [[owned], []]);
  assert.match(forced.forced.kept, /^\.hornbook\/replaced\/[^/]+$/);
  assert.equal(fs.readFileSync(path.join(project, forced.forced.kept, owned), 'utf8'), 'edited');
  assert.equal(git(project, 'check-ignore', '-q', path.join(forced.forced.kept, owned)), '');
  const printed = [];
  const log = console.log;
  console.log = (...a) => printed.push(a.join(' '));
  try { printApply(forced); } finally { console.log = log; }
  assert.ok(printed.includes(`--force replaced 1 and removed 0 edited harness file(s); your versions are kept in ${forced.forced.kept}:`), printed.join('\n'));
  assert.ok(printed.includes(`  replaced ${owned}`));
  // An empty actor is refused before anything is written, never replaced by a person's name.
  await assert.rejects(applyProject(project, { ...options, actor: '' }), /the actor is empty .*give --as <host>:<name>/);
});

test('a first apply ends with its next steps, and hb changes prints the rules', () => {
  const dir = path.join(TEST_TMP, 'first-screen');
  const origin = path.join(TEST_TMP, 'first-screen.git');
  fs.mkdirSync(dir);
  git(TEST_TMP, 'init', '--bare', '-q', origin);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  writeJson(path.join(dir, 'harness.json'), { name: 'screen', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { core: { kind: 'plugin', source: { type: 'local', path: path.join(root, 'components/core') } }, policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } } });
  const hb = (...args) => execFileSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', dir], { cwd: dir, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  const rule = /^ *- Lean code/m;
  const first = hb('apply', '--as', 'claude:test');
  assert.doesNotMatch(first, rule);
  assert.match(first, /hb start --as <host>:<name>/);
  assert.match(first, /hb changes/);
  assert.match(first, /next: hb doctor\n$/);
  assert.match(hb('changes'), rule);
});

test("an agent's first apply with no name is refused before anything is written: the ledger's first commit needs one", async () => {
  const dir = path.join(TEST_TMP, 'first-apply');
  const origin = path.join(TEST_TMP, 'first-apply.git');
  fs.mkdirSync(dir);
  git(TEST_TMP, 'init', '--bare', '-q', origin);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  writeJson(path.join(dir, 'harness.json'), { name: 'first', version: '1.0.0', agents: [], checks: { test: 'true' }, archon: { provider: 'codex', model: 'm', effort: 'low' },
    components: { backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } } } });
  const before = fs.readdirSync(dir).sort();
  const savedActor = process.env.HB_ACTOR;
  delete process.env.HB_ACTOR;
  let installed = false;
  try {
    await assert.rejects(applyProject(dir, { installTools: async () => { installed = true; }, doctor: fakeDoctor }),
      /^Error: apply refused, nothing written: this apply creates the project's backlog ledger, and its first commit needs your name: give --as <host>:<name>/);
  } finally { if (savedActor !== undefined) process.env.HB_ACTOR = savedActor; }
  assert.deepEqual([fs.readdirSync(dir).sort(), installed], [before, false]);
  assert.equal(git(origin, 'branch', '--list', 'hb/backlog'), '');
});

test('a remote-tracking ref of a ledger origin no longer has does not let an unnamed first apply through', async () => {
  const dir = path.join(TEST_TMP, 'stale-ref');
  const origin = path.join(TEST_TMP, 'stale-ref.git');
  fs.mkdirSync(dir);
  git(TEST_TMP, 'init', '--bare', '-q', origin);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', origin);
  writeJson(path.join(dir, 'harness.json'), { name: 'stale', version: '1.0.0', agents: [], checks: { test: 'true' }, archon: { provider: 'codex', model: 'm', effort: 'low' },
    components: { backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } } } });
  git(dir, 'add', 'harness.json');
  git(dir, 'commit', '-qm', 'initial');
  // The local ref says origin has a ledger; origin has none (the branch was deleted there, or origin re-pointed).
  git(dir, 'update-ref', 'refs/remotes/origin/hb/backlog', 'HEAD');
  const before = fs.readdirSync(dir).sort();
  const savedActor = process.env.HB_ACTOR;
  delete process.env.HB_ACTOR;
  let installed = false;
  try {
    await assert.rejects(applyProject(dir, { installTools: async () => { installed = true; }, doctor: fakeDoctor }),
      /^Error: apply refused, nothing written: this apply creates the project's backlog ledger, and its first commit needs your name/);
  } finally { if (savedActor !== undefined) process.env.HB_ACTOR = savedActor; }
  assert.deepEqual([fs.readdirSync(dir).sort(), installed], [before, false]);
  assert.equal(git(origin, 'branch', '--list', 'hb/backlog'), '');
});

test('apply refuses missing repository, origin and checks before installation', async () => {
  const dir = path.join(TEST_TMP, 'refusals'); fs.mkdirSync(dir);
  writeJson(path.join(dir, 'harness.json'), { name: 'empty', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, components: {}, checks: {} });
  await assert.rejects(applyProject(dir), /git init.*hb init --local-remote/);
  git(dir, 'init', '-q');
  await assert.rejects(applyProject(dir), /git remote add origin/);
  git(dir, 'remote', 'add', 'origin', remote);
  await assert.rejects(applyProject(dir), /no checks were found at the project root.*"checks": \{ "test": "<command>" \}/s);
  assert.equal(fs.existsSync(statePath(dir)), false);
});

test('apply names a new check to try and an unsaved check script', async () => {
  const dir = path.join(TEST_TMP, 'texts'); fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', remote);
  for (const f of ['scripts/check links.mjs', 'scripts/held.mjs', 'scripts/spell.py', 'settings.json', '.env']) writeFile(path.join(dir, f), '');
  writeFile(path.join(dir, '.gitignore'), '.env\n');
  const manifest = (version, checks) => writeJson(path.join(dir, 'harness.json'), { name: 'texts', version, agents: ['claude'], checks,
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: { workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } }, policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } } });
  const checks = { links: 'node "scripts/check links.mjs" --env .env --config settings.json', held: 'node ./scripts/held.mjs', spell: 'python3 scripts\\spell.py docs' };
  manifest('1.0.0', checks);
  git(dir, 'add', '--', 'harness.json', '.gitignore', 'scripts/held.mjs'); git(dir, 'commit', '-qm', 'texts');
  const next = async () => applyNext(await applyProject(dir, { installTools: async () => ({}), doctor: fakeDoctor, actor: 'human:test' }));
  const about = (lines) => lines.filter((l) => /check/.test(l));
  const first = about(await next());
  const quoted = printedArg('scripts/check links.mjs');
  assert.equal(first.length, 3, first.join('\n'));
  assert.match(first[0], /run .* once now/);
  for (const [name, command] of Object.entries(checks)) assert.ok(first[0].includes(`${name}: ${command}`), first[0]);
  for (const [i, file] of [quoted, 'scripts/spell.py'].entries()) {
    assert.ok(first[i + 1].includes(`git add -- ${file}`), first[i + 1]);
    assert.ok(first[i + 1].includes(`git commit -m "Add the check script" -- ${file}`), first[i + 1]);
  }
  assert.doesNotMatch(first.slice(1).join('\n'), /held\.mjs|\.env|settings\.json|git add -f/);
  // Applied again with the scripts still unsaved: they are named again, and the known checks are not.
  assert.deepEqual(about(await next()), first.slice(1));
  // Saved, with the same checks in a new release: nothing is left to say. A changed check is named alone.
  git(dir, 'add', '--', 'scripts'); git(dir, 'commit', '-qm', 'scripts');
  manifest('1.0.1', checks);
  assert.deepEqual(about(await next()), []);
  manifest('1.0.2', { ...checks, held: 'node scripts/held.mjs --all' });
  const changed = about(await next());
  assert.equal(changed.length, 1, changed.join('\n'));
  assert.match(changed[0], /held: node scripts\/held\.mjs --all/);
  assert.doesNotMatch(changed[0], /links|spell/);
  // A download that fails after activation: the retry knows the check already, so the failed apply names it.
  manifest('1.0.3', { ...checks, held: 'node scripts/held.mjs --again' });
  const said = [];
  const { error } = console;
  console.error = (...a) => said.push(a.join(' '));
  try { await assert.rejects(applyProject(dir, { installTools: async () => { throw new Error('no network'); }, doctor: fakeDoctor, actor: 'human:test' }), /no network/); } finally { console.error = error; }
  assert.deepEqual(about(said), [changed[0].replace('--all', '--again')]);
});

test('apply refuses a bare repository even when it has an origin and checks', async () => {
  const dir = path.join(TEST_TMP, 'bare.git');
  git(TEST_TMP, 'init', '--bare', '-q', dir);
  git(dir, 'remote', 'add', 'origin', remote);
  writeJson(path.join(dir, 'harness.json'), { name: 'bare', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, components: {}, checks: { test: 'true' } });
  let installed = false;
  await assert.rejects(applyProject(dir, { installTools: async () => { installed = true; } }), /git init.*hb init --local-remote/);
  assert.equal(installed, false);
  assert.equal(fs.existsSync(statePath(dir)), false);
});


// A project with its own committed history, for the setup-path cases: an unrelated tracked file, an untracked file
// and skill names that need quoting.
function stagingFixture(name) {
  const dir = path.join(TEST_TMP, name);
  fs.mkdirSync(dir);
  const origin = path.join(TEST_TMP, `${name}.git`);
  git(TEST_TMP, 'init', '--bare', '-q', origin);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', origin);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'staging', version: '1.0.0', agents: ['claude', 'codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
      skills: { kind: 'skills', source: { type: 'local', path: 'skills' } },
      rtk: { kind: 'tool', source, assets: { [platform]: 'rtk' }, bin: rtk.bin },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: claude/opus low\nreview: codex/m low\n');
  for (const skillName of ['sample', 'spa ce $x', '-dash']) writeFile(path.join(dir, 'skills', skillName, 'SKILL.md'), skill);
  writeJson(path.join(dir, 'harness.lock.json'), { components: { rtk: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40), assets: { [platform]: { name: 'rtk', sha256: 'x' } } } } });
  writeFile(path.join(dir, 'src/app.mjs'), 'export const x = 1;\n');
  git(dir, 'add', 'harness.json', 'src/app.mjs');
  git(dir, 'commit', '-qm', 'initial');
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  return dir;
}

function applyLines(result) {
  const lines = [];
  const log = console.log;
  try { console.log = (line) => lines.push(line); printApply(result); } finally { console.log = log; }
  return lines.join('\n');
}

// The printed quote: POSIX single quotes, and double quotes on Windows (DH-2225); a literal, so Linux reads as before.
const q = process.platform === 'win32' ? '"' : "'";
function pathspecFile(dir, name) {
  const file = path.join(fs.realpathSync(dir), '.git', name);
  if (process.platform === 'win32') return `"${file}"`;
  return /^[A-Za-z0-9_./@+=,:-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`;
}

const stage = (dir, commands) => { for (const command of commands) execSync(command, { cwd: dir, stdio: 'pipe', windowsHide: true }); };

test('the repository still ignores release payloads', () => {
  assert.match(fs.readFileSync(path.join(root, '.hornbook/.gitignore'), 'utf8'), /^releases\/$/m);
  const probe = '.hornbook/releases/hb-attribute-probe/release.json';
  assert.equal(git(root, 'check-ignore', probe).trim(), probe);
});

test('apply names the setup files to stage, with removals and the ignored release payload', async () => {
  const dir = stagingFixture('staging paths');
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };
  writeFile(path.join(dir, 'notes.txt'), 'not setup\n');
  writeFile(path.join(dir, 'src/app.mjs'), 'export const x = 2;\n');

  const first = await applyProject(dir, options);
  const id = first.id;
  assert.equal(first.setup.branch, 'main');
  assert.equal(first.setup.detached, false);
  assert.equal(first.setup.release, `.hornbook/releases/${id}`);
  for (const rel of ['harness.lock.json', '.hornbook/.gitignore', '.hornbook/.gitattributes', '.hornbook/active.json', '.hornbook/ledger.json', '.agents/skills/sample/SKILL.md', '.claude/skills/sample/SKILL.md']) {
    assert.ok(first.setup.paths.includes(rel), rel);
  }
  for (const unrelated of ['notes.txt', 'src/app.mjs', '.hornbook/local.json']) assert.ok(!first.setup.paths.includes(unrelated), unrelated);
  // The release's own files Git does not track yet, all of them in the result (DH-829); the project's files are not named.
  for (const rel of ['.agents/skills/sample/SKILL.md', '.claude/skills/sample/SKILL.md']) assert.ok(first.setup.untracked.includes(rel), rel);
  assert.ok(first.setup.untracked.every((rel) => first.setup.paths.includes(rel)));
  for (const unrelated of ['notes.txt', 'src/app.mjs', 'harness.json']) assert.ok(!first.setup.untracked.includes(unrelated), unrelated);
  // Short commands any shell or wrapper passes: the paths are in a file in the git folder, one literal pathspec each.
  assert.equal(first.setup.commands[0], `git add -A --pathspec-from-file=${pathspecFile(dir, 'hb-setup-paths')} --pathspec-file-nul`);
  assert.equal(first.setup.commands[1], `git add -f -- ${q}:(literal).hornbook/releases/${id}${q}`);
  const listed = fs.readFileSync(path.join(dir, '.git/hb-setup-paths'), 'utf8').split('\0');
  assert.ok(listed.includes(':(literal).agents/skills/spa ce $x/SKILL.md') && listed.includes(':(literal).agents/skills/-dash/SKILL.md'));
  assert.ok(first.setup.commands.every((c) => c.length < 200), first.setup.commands.join('\n'));
  const firstText = applyLines(first);
  assert.match(firstText, /Setup files to save \(branch main\): \d+ path\(s\), and the release folder \.hornbook\/releases\/\S+ \(forced\); hb apply --json lists them\. Stage them with:/);
  assert.match(firstText, new RegExp(`New files Git does not track yet \\(${first.setup.untracked.length}\\): .*and ${first.setup.untracked.length - 10} more`));
  assert.ok(!firstText.includes('notes.txt'));
  assert.ok(!firstText.includes('src/app.mjs'));
  assert.ok(firstText.includes(`git add -f -- ${q}:(literal).hornbook/releases/${id}${q}`));

  // The printed commands stage only the setup paths; spaces, `$`, parentheses and a leading dash survive the shell.
  stage(dir, first.setup.commands);
  const staged = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
  assert.ok(staged.includes('.agents/skills/spa ce $x/SKILL.md'));
  assert.ok(firstText.includes(`Git total: ${staged.length} paths`), firstText);
  assert.equal(Object.keys(first.setup).includes('gitTotal'), false);
  assert.ok(staged.includes('.agents/skills/-dash/SKILL.md'));
  assert.ok(staged.includes(`.hornbook/releases/${id}/release.json`));
  for (const unrelated of ['notes.txt', 'src/app.mjs', '.hornbook/local.json']) assert.ok(!staged.includes(unrelated), unrelated);
  git(dir, 'commit', '-qm', 'setup');


  const clean = await applyProject(dir, options);
  assert.equal(clean.noop, true);
  assert.deepEqual(clean.setup.paths, []);
  assert.deepEqual(clean.setup.untracked, []);
  assert.equal(clean.setup.release, null);
  assert.deepEqual(clean.setup.commands, []);
  assert.match(applyLines(clean), /Setup files to save \(branch main\): none\./);

  // A new release that drops the sample skill removes it; a no-op apply still names that removal, staged or not.
  fs.rmSync(path.join(dir, 'skills/sample'), { recursive: true });
  writeFile(path.join(dir, 'skills/other/SKILL.md'), skill);
  const manifest = readJson(path.join(dir, 'harness.json'));
  manifest.version = '1.0.1';
  writeJson(path.join(dir, 'harness.json'), manifest);
  const next = await applyProject(dir, options);
  assert.equal(next.id, 'staging-1.0.1');
  assert.equal(next.setup.release, '.hornbook/releases/staging-1.0.1');
  assert.ok(next.setup.removals.includes('.agents/skills/sample/SKILL.md'));
  assert.ok(next.setup.removals.includes('.claude/skills/sample/SKILL.md'));
  assert.ok(next.setup.paths.includes('.agents/skills/other/SKILL.md'));
  assert.ok(next.setup.paths.includes('harness.json'));
  const nextText = applyLines(next);
  assert.match(nextText, new RegExp(`, ${next.setup.removals.length} of them removals`));
  assert.match(nextText, new RegExp(`git add -f -- ${q}:\\(literal\\)\\.hornbook\\/releases\\/staging-1\\.0\\.1${q}`));

  git(dir, 'add', '-A', '--', '.agents/skills/sample/SKILL.md', '.claude/skills/sample/SKILL.md');
  const again = await applyProject(dir, options);
  assert.equal(again.noop, true);
  assert.ok(again.setup.paths.includes('.agents/skills/sample/SKILL.md'));
  assert.ok(again.setup.removals.includes('.agents/skills/sample/SKILL.md'));
  assert.match(applyLines(again), /of them removals/);

  stage(dir, again.setup.commands);
  const restaged = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0');
  for (const unrelated of ['notes.txt', 'src/app.mjs', '.hornbook/local.json']) assert.ok(!restaged.includes(unrelated), unrelated);
  git(dir, 'commit', '-qm', 'staged removal');
  assert.ok(fs.existsSync(path.join(dir, first.setup.release, 'release.json')));
  const after = await applyProject(dir, options);
  assert.deepEqual(after.setup.paths, []);
  assert.equal(after.setup.release, null);
  assert.deepEqual(after.setup.commands, []);

  git(dir, 'checkout', '-q', '--detach');
  const detached = await applyProject(dir, options);
  assert.equal(detached.setup.detached, true);
  assert.equal(detached.setup.branch, null);
  assert.deepEqual(detached.setup.commands, []);
  assert.match(applyLines(detached), /Setup files to save \(detached HEAD\): none\./);
});

test('an activation takes the older release folders out of Git and keeps their files on disk', async () => {
  const dir = stagingFixture('staging-older-releases');
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };
  const first = await applyProject(dir, options);
  const older = `.hornbook/releases/${first.id}`;
  // Nothing older is tracked yet: no removal command, and the release folder's forced add is the one it always was.
  assert.deepEqual(first.setup.olderReleases, []);
  assert.ok(first.setup.commands.every((command) => !command.startsWith('git rm')), first.setup.commands.join('\n'));
  assert.ok(first.setup.commands.includes(`git add -f -- ${q}:(literal)${older}${q}`), first.setup.commands.join('\n'));
  stage(dir, first.setup.commands);
  git(dir, 'commit', '-qm', 'first setup');
  const oldFiles = git(dir, 'ls-files', '-z', '--', older).split('\0').filter(Boolean);
  assert.ok(oldFiles.length > 1, oldFiles.join('\n'));

  writeJson(path.join(dir, 'harness.json'), { ...readJson(path.join(dir, 'harness.json')), version: '1.0.1' });
  const next = await applyProject(dir, options);
  assert.equal(next.id, 'staging-1.0.1');
  assert.deepEqual(next.setup.olderReleases, [older]);
  assert.ok(next.setup.commands.includes(`git add -f -- ${q}:(literal).hornbook/releases/${next.id}${q}`), next.setup.commands.join('\n'));
  const removal = next.setup.commands.filter((command) => command.startsWith('git rm'));
  assert.deepEqual(removal, [next.setup.commands.at(-1)]);
  assert.equal(removal[0], `git rm -r --cached --pathspec-from-file=${pathspecFile(dir, 'hb-setup-removals')} --pathspec-file-nul`);
  assert.deepEqual(fs.readFileSync(path.join(dir, '.git', 'hb-setup-removals'), 'utf8').split('\0'), [`:(literal)${older}`]);
  const text = applyLines(next);
  assert.match(text, /and 1 older release folder\(s\) to remove from Git \(their files stay on disk\)/);
  assert.ok(text.includes(removal[0]));

  // The printed commands are the whole setup: after running them and committing, only the active folder is tracked.
  stage(dir, next.setup.commands);
  const counted = git(dir, 'diff', '--cached', '--no-renames', '--name-only', '-z').split('\0').filter(Boolean);
  assert.ok(text.includes(`Git total: ${counted.length} paths`), text);
  const again = applyLines(await applyProject(dir, options));
  assert.ok(again.includes(`Git total: ${counted.length} paths`), again);
  git(dir, 'commit', '-qm', 'only the active release in Git');
  const tracked = git(dir, 'ls-files', '-z', '.hornbook/releases').split('\0').filter(Boolean);
  assert.ok(tracked.length > 0);
  assert.ok(tracked.every((rel) => rel.startsWith(`.hornbook/releases/${next.id}/`)), tracked.slice(0, 5).join('\n'));
  assert.ok(oldFiles.every((rel) => fs.existsSync(path.join(dir, rel))), 'the older payload stays on disk');
  // Git shows the copy as generated, and the diff of an update says a file changed without a line of it (DH-3189).
  const inPayload = `.hornbook/releases/${next.id}/release.json`;
  assert.equal(git(dir, 'check-attr', 'linguist-generated', 'diff', '--', inPayload), `${inPayload}: linguist-generated: true\n${inPayload}: diff: unset\n`);
  const update = git(dir, 'diff', '--no-renames', 'HEAD~1', 'HEAD', '--', '.hornbook/releases');
  assert.match(update, /^Binary files /m);
  assert.doesNotMatch(update, /^[+-]/m);

  // With no older folder tracked the section prints no removal command, and the setup is complete.
  const after = await applyProject(dir, options);
  assert.deepEqual(after.setup.olderReleases, []);
  assert.deepEqual(after.setup.commands, []);
  assert.doesNotMatch(applyLines(after), /older release folder/);

  uninstall(dir);
  assert.equal(fs.existsSync(path.join(dir, '.hornbook/.gitattributes')), false);
});

test('the apply that creates the ledger records the roles of the first setup: an agent coordinates and is product owner', async () => {
  const dir = stagingFixture('agent-roles');
  // A person's own file beside the harness files: the short staging command must leave it alone.
  writeFile(path.join(dir, '.claude/settings.local.json'), '{"personal": true}\n');
  const first = await applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'claude:setup' });
  assert.deepEqual(first.roles.recorded, { coordinator: 'claude:setup', po: 'claude:setup', implementer: 'pool:agents' });
  const text = applyLines(first);
  assert.match(text, /\nRoles for new tasks: coordinator and product owner claude:setup, implementer pool:agents\. The owner is a person, still to be named: ask "Under what name do you accept the work\?" and record the answer: hb task role-default owner=human:<name> --channel "<their words and where>" --as claude:setup\.\n/);
  assert.match(text, /\nThen a person changes any role with one command: hb task role-default po=<value> coordinator=<value> --channel "<their words and where>" --as human:<name>\.\n/);
  const config = git(dir, 'show', 'origin/hb/backlog:config.yml');
  for (const line of ["  coordinator: 'claude:setup'", "  po: 'claude:setup'", "  implementer: 'pool:agents'"]) assert.ok(config.includes(line), config);
  assert.doesNotMatch(config, /owner:/);
  if (process.platform !== 'win32') {
    stage(dir, first.setup.commands);
    const staged = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
    assert.ok(staged.includes('.hornbook/ledger.json') && staged.includes(`.hornbook/releases/${first.id}/release.json`));
    assert.ok(!staged.includes('.claude/settings.local.json'), 'a person\'s own file is not staged');
    assert.deepEqual(staged.filter((rel) => !rel.startsWith(`.hornbook/releases/${first.id}/`)).sort(), [...first.setup.paths].filter((rel) => !first.setup.removals.includes(rel)).sort());
  }
  // An apply on the existing ledger records nothing.
  assert.equal((await applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'claude:setup' })).roles, null);
});

test('apply force-adds activation-owned files a project .gitignore hides', async () => {
  const dir = stagingFixture('staging-ignored');
  // A non-ASCII name: Git C-quotes it unless every path is read and written NUL-separated.
  writeFile(path.join(dir, 'skills', 'sämple', 'SKILL.md'), skill);
  writeFile(path.join(dir, '.gitignore'), '.claude/\n.agents/\n');
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };

  const first = await applyProject(dir, options);
  const listed = (name) => fs.readFileSync(path.join(dir, '.git', name), 'utf8').split('\0');
  for (const rel of ['.claude/skills/sample/SKILL.md', '.agents/skills/sample/SKILL.md', '.claude/skills/sämple/SKILL.md', '.agents/skills/sämple/SKILL.md']) {
    assert.ok(first.setup.paths.includes(rel), rel);
    assert.ok(first.setup.ignored.includes(rel), rel);
    assert.ok(!listed('hb-setup-paths').includes(`:(literal)${rel}`), rel);
    assert.ok(listed('hb-setup-paths-forced').includes(`:(literal)${rel}`), rel);
  }
  assert.equal(first.setup.commands[1], `git add -f --pathspec-from-file=${pathspecFile(dir, 'hb-setup-paths-forced')} --pathspec-file-nul`);
  assert.ok(listed('hb-setup-paths-forced').includes(`:(literal).hornbook/releases/${first.id}`));
  assert.match(applyLines(first), new RegExp(`, ${first.setup.ignored.length} the project's \\.gitignore hides \\(forced\\)`));

  // The force-add command stages the hidden harness files, so a clone gets them; a later no-op apply has nothing to save.
  if (process.platform !== 'win32') {
    stage(dir, first.setup.commands);
    const staged = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
    assert.ok(staged.includes('.claude/skills/sample/SKILL.md'));
    assert.ok(staged.includes('.agents/skills/sample/SKILL.md'));
    assert.ok(staged.includes('.claude/skills/sämple/SKILL.md'));
    assert.ok(staged.includes('.agents/skills/sämple/SKILL.md'));
    assert.ok(staged.includes(`.hornbook/releases/${first.id}/release.json`));
    git(dir, 'commit', '-qm', 'ignored setup');
  } else {
    git(dir, 'add', '-A'); git(dir, 'add', '-f', '.claude', '.agents', path.join('.hornbook', 'releases', first.id)); git(dir, 'commit', '-qm', 'ignored setup');
  }
  const clean = await applyProject(dir, options);
  assert.equal(clean.noop, true);
  assert.deepEqual(clean.setup.paths, []);
  assert.deepEqual(clean.setup.ignored, []);
  assert.deepEqual(clean.setup.commands, []);
  assert.match(applyLines(clean), /Setup files to save \(branch main\): none\./);
});

test('apply adopts an existing ledger and honors explicit home skill reuse', async () => {
  const dir = path.join(TEST_TMP, 'adopter');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', remote);
  const manifest = readJson(path.join(project, 'harness.json'));
  manifest.name = 'another-name';
  fs.cpSync(path.join(project, 'skills'), path.join(dir, 'skills'), { recursive: true });
  manifest.components.skills.source.path = 'skills';
  manifest.components.skills.reuse = 'user-if-identical';
  writeJson(path.join(dir, 'harness.json'), manifest);
  fs.copyFileSync(path.join(project, 'workflow-models.yaml'), path.join(dir, 'workflow-models.yaml'));
  writeJson(path.join(dir, 'harness.lock.json'), readJson(path.join(project, 'harness.lock.json')));
  git(dir, 'add', 'harness.json'); git(dir, 'commit', '-qm', 'initial');
  await applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' });
  assert.match(git(dir, 'show', 'origin/hb/backlog:config.yml'), /task_prefix: SA/);
  assert.match(fs.readFileSync(path.join(dir, 'backlog/config.yml'), 'utf8'), /task_prefix: SA/);
  assert.equal(fs.existsSync(path.join(dir, '.agents/skills/sample/SKILL.md')), false);
  assert.ok(readJson(statePath(dir, 'ledger.json')).reused['codex:sample']);
});

test('apply prints each machine-local entry it skipped, with its action, for a real first apply', async () => {
  const dir = stagingFixture('staging-skips');
  writeFile(path.join(dir, '.codex/config.toml'), 'model = "x"\n');
  git(dir, 'add', '.codex/config.toml');
  git(dir, 'commit', '-qm', 'own codex config');
  // Not fakeTools: it asserts the recorded skips hold only the RTK one, which a tracked config breaks.
  const tools = async (p, { onProvider }) => { const bin = toolPath('rtk', rtk); writeFile(bin, 'fake tool'); onProvider('codex'); return { rtk: bin }; };
  const first = await applyProject(dir, { installTools: tools, doctor: fakeDoctor, actor: 'human:test' });
  assert.ok(first.local.skipped.includes('.codex/config.toml is tracked; policy not added'));
  const text = applyLines(first);
  assert.match(text, /Skipped machine-local entries:\n {2}\.codex\/config\.toml is tracked; policy not added\n {4}Untrack \.codex\/config\.toml and run hb sync/);
  assert.ok(text.indexOf('Skipped machine-local') < text.indexOf('Setup files to save'));
});

test('apply prints the skipped entries of a result that changed nothing, one action per skip the code records', () => {
  const skipped = [
    '.codex/config.toml already sets developer_instructions; policy not added',
    '.codex/config.toml is tracked; policy not added',
    '.codex/config.toml already has a features table; omit_skill_descriptions = false not added',
    '.codex/hooks.json is tracked; machine-local RTK hook not added',
    '.codex/hooks.json is invalid JSON; hook not added',
    '.codex/hooks.json is invalid JSON or has invalid shape; hook not added',
    'RTK tool not installed; Codex hook not added (run hb tools)',
    'a skip a later release records',
  ];
  const lines = applyLines({ noop: true, local: { skipped }, setup: { branch: 'main', paths: [], commands: [] } }).split('\n');
  const at = lines.indexOf('Skipped machine-local entries:');
  assert.ok(at > 0);
  const entries = lines.slice(at + 1, lines.indexOf('Setup files to save (branch main): none.'));
  // Each known skip is followed by an indented action; an unknown one is printed alone.
  assert.equal(entries.length, 2 * (skipped.length - 1) + 1);
  skipped.forEach((skip, i) => {
    const line = entries.indexOf(`  ${skip}`);
    assert.ok(line >= 0, skip);
    if (i < skipped.length - 1) assert.match(entries[line + 1], /^ {4}\S/);
  });
  assert.match(entries.at(-1), /a skip a later release records$/);
});

test('apply prints no skipped section when there are no skips or no local field', () => {
  for (const local of [undefined, { skipped: [] }]) {
    const text = applyLines({ noop: true, local, setup: { branch: 'main', paths: [], commands: [] } });
    assert.ok(!text.includes('Skipped'), text);
  }
});

test('apply tells a person to restart any running Archon UI server when it registers a provider and no live console is recorded', async () => {
  const dir = stagingFixture('restart-warning');
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };
  const providers = statePath(dir, 'providers.json');
  const ui = statePath(dir, 'ui.json');
  // The advice names the engine home it affects (DH-1152); this release pins no Archon tool, so that is the base home.
  const home = engineHome(undefined);
  const anyServer = new RegExp(`^Restart any running Archon UI server \\(hb ui, archon serve or a service\\) for ${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to load newly registered providers \\(codex, claude\\): it keeps the list it loaded at start\\.$`);
  // No console recorded: the line names the providers, says to restart any server, and is printed once.
  const first = await applyProject(dir, options);
  assert.match(first.restartWarning, anyServer);
  assert.equal(applyLines(first).split('\n').filter((line) => line === first.restartWarning).length, 1);
  // Nothing newly registered: no warning, with none recorded and with a live console.
  assert.equal((await applyProject(dir, options)).restartWarning, null);
  writeJson(ui, { pid: process.pid, port: 3090 });
  assert.equal((await applyProject(dir, options)).restartWarning, null);
  // A console whose pid is gone is no console; a live one keeps its own line.
  fs.rmSync(providers);
  writeJson(ui, { pid: 2147483647, port: 3091 });
  assert.match((await applyProject(dir, options)).restartWarning, anyServer);
  fs.rmSync(providers);
  writeJson(ui, { pid: process.pid, port: 3090 });
  const live = await applyProject(dir, options);
  assert.equal(live.restartWarning, `Restart hb ui server pid ${process.pid} on port 3090 to load newly registered providers in ${home}.`);
  assert.equal(applyLines(live).split('\n').filter((line) => line === live.restartWarning).length, 1);
  // installTools fails after a provider was registered and no console is recorded: the warning goes to stderr, the error is rethrown.
  fs.rmSync(providers);
  fs.rmSync(ui);
  const failure = new Error('later provider failed');
  const errors = [];
  const say = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    await assert.rejects(applyProject(dir, { ...options, installTools: async (_p, { onProvider }) => { onProvider('codex'); throw failure; } }), (err) => err === failure);
  } finally { console.error = say; }
  // The build's own warnings for workflows without # hb:about lines (DH-1421) are not this test's subject.
  const warnings = errors.filter((line) => !line.includes('# hb:about'));
  assert.equal(warnings.length, 1, errors.join('\n'));
  assert.match(warnings[0], /^Restart any running Archon UI server \(hb ui, archon serve or a service\) for .* to load newly registered providers \(codex\)/);
});

test('activation keeps the owner attributes and uninstall takes out just the hb rule', async () => {
  const dir = stagingFixture('with-attributes');
  const file = statePath(dir, '.gitattributes');
  const mine = '*.txt text\r\n# end\r\n', rule = 'releases/** linguist-generated=true -diff';
  writeFile(file, mine);
  for (const version of ['1.0.0', '1.0.1']) {
    const manifest = path.join(dir, 'harness.json');
    writeJson(manifest, { ...readJson(manifest), version });
    const preview = await dryRunBuild(dir);
    await applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'claude:setup' });
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.replaceAll('\r\n', '\n'), mine.replaceAll('\r\n', '\n') + rule + '\n');
    assert.ok(text.startsWith(mine));
    const change = preview.setup.files.find(({ rel }) => rel.endsWith('/.gitattributes'));
    assert.equal(change?.bytes, Buffer.byteLength(text));
    writeFile(file, mine + rule + '\r\n' + rule + '\n');
  }
  uninstall(dir);
  assert.equal(fs.readFileSync(file, 'utf8'), mine);
});

test('building alone leaves a clean project without a new attributes file', async () => {
  const dir = stagingFixture('only-build');
  await buildRelease(dir);
  const file = statePath(dir, '.gitattributes');
  fs.rmSync(file, { force: true });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'inputs and ignore rules');
  fs.rmSync(statePath(dir, 'build'), { recursive: true });
  await buildRelease(dir);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});
