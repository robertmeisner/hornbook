// DH-804: hb and its shipped scripts use the state folder .hornbook for a new project and still read .harness; a project
// holding both is refused; a git ref is read under either name. Every project here is a local folder with a local bare origin.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, git as gitIn } from './backlog-helpers.mjs';
import { applyProject } from '../src/apply.mjs';
import { pushState } from '../src/doctor.mjs';
import { STATE_DIRS, showState, stateName, statePath, stateRel } from '../src/names.mjs';
import { readActive } from '../src/project.mjs';
import { treeHash, walk, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const HOOK = path.join(root, 'components/core/hooks/session-start.mjs');
// The notice mark is inherited from the hb that launched this test, so it is removed; the user's homes stay out of reach.
const { HB_OLD_NAMES_NOTICED: _mark, HB_READONLY: _readonly, ...cleanEnv } = process.env;
const env = { ...cleanEnv, HB_HOME: path.join(TEST_TMP, 'home'), ARCHON_HOME: path.join(TEST_TMP, 'archon') };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const hb = (dir, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', dir], { encoding: 'utf8', windowsHide: true, env });
const node = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, env });
const everything = (dir) => treeHash(dir, walk(dir).filter((f) => !f.startsWith('.git/') && f !== '.hornbook'));
const BOTH = 'both .hornbook and .harness exist';
function guardedStateMove(text, source, dest, hook = false) {
  const vacancy = hook ? `vacant ${dest}` : `test ! -e ${dest} && test ! -L ${dest}`;
  const command = `${vacancy} && git mv -- ${source} ${dest}`;
  const before = text.slice(0, text.indexOf(command));
  assert.ok(text.includes(command), text);
  assert.match(before, /belongs to this project.*source and destination.*separate from the user store.*including through links/);
  assert.match(before, /cannot confirm separation, resolve it before moving anything/);
  assert.match(before, /Pause admissions and settle runs and launches/);
  assert.ok(before.includes(`git ls-files -- ${source}`), text);
  if (hook) {
    assert.ok(before.includes('vacant() { test ! -e "$1" && test ! -L "$1"; }'), text);
    assert.ok(text.includes(`${vacancy} && mv -- ${source} ${dest}`), text);
  }
}
let n = 0;

// A git project with a bare origin, a manifest under `manifest`, and optionally a state folder that is there before apply.
function repo(manifest, folder) {
  const dir = path.join(TEST_TMP, `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(TEST_TMP, 'init', '--bare', '-q', `${dir}.git`);
  git(dir, 'remote', 'add', 'origin', `${dir}.git`);
  writeJson(path.join(dir, manifest), {
    name: 'shop', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'components/workflows') }, include: ['.shared', 'hornbook-selftest'] },
    },
  });
  if (folder) fs.mkdirSync(path.join(dir, folder));
  return dir;
}
const apply = (dir) => applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test' });

// Each kind of project is applied once; a test that changes one works on a copy.
const applied = new Map();
const project = (kind) => {
  if (!applied.has(kind)) {
    const dir = kind === 'new' ? repo('hornbook.json') : repo('harness.json', '.harness');
    // The setup is committed and pushed, as a project does after apply: a run is cut from origin's commit that holds the
    // release, and a run base origin lacks is refused (DH-1127).
    applied.set(kind, apply(dir).then(() => { git(dir, 'add', '-A', '-f'); git(dir, 'commit', '-qm', 'hb apply'); git(dir, 'push', '-q', 'origin', 'main'); return dir; }));
  }
  return applied.get(kind);
};
const copyOf = async (kind) => {
  const to = path.join(TEST_TMP, `c${++n}`);
  fs.cpSync(await project(kind), to, { recursive: true });
  return to;
};

test('the lookup: .hornbook, else .harness when only that exists, else .hornbook; both is refused; nothing is remembered', () => {
  const dir = path.join(TEST_TMP, `lookup${++n}`);
  fs.mkdirSync(dir);
  assert.equal(stateName(dir), '.hornbook');
  assert.equal(statePath(dir, 'bin', 'task.mjs'), path.join(dir, '.hornbook', 'bin', 'task.mjs'));
  fs.mkdirSync(path.join(dir, '.harness'));
  assert.equal(stateName(dir), '.harness');
  assert.equal(stateRel(dir, 'ledger.json'), '.harness/ledger.json');
  assert.equal(stateRel(dir), '.harness');
  // The folder changes name while this process runs: the next answer follows it.
  fs.renameSync(path.join(dir, '.harness'), path.join(dir, '.hornbook'));
  assert.equal(stateName(dir), '.hornbook');
  fs.mkdirSync(path.join(dir, '.harness'));
  assert.throws(() => stateName(dir), new RegExp(`${BOTH} in ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('AC1: hb apply in a new git project creates .hornbook with active.json, releases and bin, and no .harness', async () => {
  const dir = await project('new');
  for (const f of ['active.json', 'ledger.json', '.gitignore', 'releases', 'bin/task.mjs']) assert.ok(fs.existsSync(path.join(dir, '.hornbook', f)), f);
  assert.equal(fs.existsSync(path.join(dir, '.harness')), false);
  // Every file the release owns in the state folder is recorded under the new name, and the machine-local file is excluded under it.
  const owned = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/ledger.json'), 'utf8')).files);
  assert.ok(owned.some((f) => f.startsWith('.hornbook/bin/')));
  assert.deepEqual(owned.filter((f) => f.startsWith('.harness')), []);
  const exclude = fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8');
  assert.ok(exclude.includes('**/.hornbook/local.json') && !exclude.includes('.harness'));
  assert.deepEqual(walk(dir).filter((f) => f.startsWith('.harness')), []);
});

test('AC2: in that new project the installed task script names the active release and the gate script release check passes', async () => {
  const dir = await project('new');
  const release = readActive(dir).release;
  const start = node(dir, '.hornbook/bin/task.mjs', 'start', '--as', 'claude:test', '--no-fetch', '--json');
  assert.equal(start.status, 0, start.stderr);
  assert.equal(JSON.parse(start.stdout).project.release, release);
  const yaml = fs.readFileSync(path.join(dir, '.archon/workflows/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'utf8');
  const call = yaml.match(/gate\.mjs verify (\S+) ([0-9a-f]{64})/);
  assert.equal(call[1], release);
  const gate = node(dir, '.archon/workflows/hornbook/.shared/gate.mjs', 'verify', call[1], call[2]);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, new RegExp(`harness ${release} verified`));
});

test('AC3: a project with only .harness works as before, every file lands under .harness, and the notice names the folder', async () => {
  const dir = await copyOf('old');
  const before = new Set(walk(dir));
  const line = 'hb: this project still uses harness.json, harness.lock.json and .harness; the new names are hornbook.json, hornbook.lock.json and .hornbook';
  for (const args of [['doctor', '--json'], ['task', 'list'], ['version']]) {
    const res = hb(dir, ...args);
    assert.deepEqual(res.stderr.split('\n').filter((l) => l.startsWith('hb: this project')), [line], `${args.join(' ')}: ${res.stderr}`);
    guardedStateMove(res.stderr, '.harness', '.hornbook');
    assert.ok(res.status === 0 || args[0] === 'doctor', `${args.join(' ')}: ${res.stderr}`);
  }
  // hb run reads the active release from .harness (the release pins no Archon here, so it stops at that, writing nothing).
  const run = hb(dir, 'run', 'hornbook-selftest');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Archon is not installed: the active release pins no Archon tool/);
  assert.equal(fs.existsSync(path.join(dir, '.hornbook')), false);
  assert.deepEqual(walk(dir).filter((f) => !before.has(f) && !f.startsWith('.harness/')), []);
  const start = node(dir, '.harness/bin/task.mjs', 'start', '--as', 'claude:test', '--no-fetch', '--json');
  assert.equal(JSON.parse(start.stdout).project.release, readActive(dir).release);
  assert.equal(fs.existsSync(path.join(dir, '.hornbook')), false);
});

for (const occupant of ['directory', 'dangling link', 'regular file']) test(`AC4: hb, task, gate and hook refuse both state names (${occupant})`, async () => {
  const dir = await copyOf('new');
  const live = occupant === 'directory' ? '.hornbook' : '.harness';
  if (occupant === 'directory') fs.mkdirSync(path.join(dir, '.harness'));
  else {
    fs.renameSync(path.join(dir, '.hornbook'), path.join(dir, live));
    if (occupant === 'dangling link') fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, '.hornbook'), process.platform === 'win32' ? 'junction' : 'dir');
    else fs.writeFileSync(path.join(dir, '.hornbook'), 'keep this entry');
  }
  const link = occupant === 'dangling link' && fs.readlinkSync(path.join(dir, '.hornbook'));
  const before = everything(dir);
  const call = fs.readFileSync(path.join(dir, '.archon/workflows/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'utf8').match(/gate\.mjs verify (\S+) ([0-9a-f]{64})/);
  for (const [what, res] of [
    ['hb version', hb(dir, 'version')],
    ['hb doctor', hb(dir, 'doctor')],
    ['hb task', hb(dir, 'task', 'list')],
    ['hb run', hb(dir, 'run', 'hornbook-selftest')],
    ['task script', node(dir, `${live}/bin/task.mjs`, 'list')],
    ['gate script', node(dir, '.archon/workflows/hornbook/.shared/gate.mjs', 'verify', call[1], call[2])],
  ]) {
    assert.notEqual(res.status, 0, what);
    assert.ok((res.stdout + res.stderr).includes(BOTH), `${what}: ${res.stdout}${res.stderr}`);
    guardedStateMove(res.stdout + res.stderr, '.hornbook', '.hornbook.backup');
  }
  // The hook never blocks a session: it puts the refusal into the context it hands over.
  const hook = node(dir, HOOK);
  assert.equal(hook.status, 0, hook.stderr);
  const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  assert.ok(context.includes(BOTH));
  guardedStateMove(context, '.hornbook', '.hornbook.backup', true);
  assert.equal(everything(dir), before);
  if (link) assert.equal(fs.readlinkSync(path.join(dir, '.hornbook')), link);
  if (occupant === 'regular file') assert.equal(fs.readFileSync(path.join(dir, '.hornbook'), 'utf8'), 'keep this entry');
});

for (const size of [8500, 9239, 9950]) test(`session start preserves the full collision advice with a ${size}-byte policy`, () => {
  const dir = path.join(TEST_TMP, `project-${size}-` + 'é'.repeat(90));
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, '.hornbook'), process.platform === 'win32' ? 'junction' : 'dir');
  const hookDir = path.join(TEST_TMP, 'policy-fixture/hooks');
  fs.mkdirSync(hookDir, { recursive: true });
  const hookFile = path.join(hookDir, 'session-start.mjs');
  fs.copyFileSync(HOOK, hookFile);
  const rule = 'Obtain project approval before writes.\n';
  const policy = rule + 'p'.repeat(size - rule.length);
  writeJson(path.join(hookDir, '../policy-core-parts.json'), { text: policy });
  const hook = node(dir, hookFile);
  assert.equal(hook.status, 0, hook.stderr);
  const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  if (size <= 9239) assert.ok(context.startsWith(policy));
  assert.ok(Buffer.byteLength(context) <= 10000);
  assert.ok(context.includes(BOTH));
  guardedStateMove(context, '.harness', '.harness.backup', true);
  guardedStateMove(context, '.hornbook', '.hornbook.backup', true);
  assert.match(context, /hb upgrade --bump patch .*hb doctor/);
  if (size > 9239) {
    const beforeCommands = context.slice(0, context.indexOf('vacant()'));
    assert.match(beforeCommands, /read the full policy in \.claude\/skills\/hb-core\/policy\.md before moving either entry or making any other changes to files, Git state or the backlog/i);
  }
});

// A workflow node sets HB_READONLY and needs no summary, so the hook has no reason to look at the folders at all.
test('DH-899 AC5: with HB_READONLY set, the hook in a project holding both folders adds neither the refusal nor a summary line', async () => {
  const dir = await copyOf('new');
  fs.mkdirSync(path.join(dir, '.harness'));
  const hook = spawnSync(process.execPath, [HOOK], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...env, HB_READONLY: '1' } });
  assert.equal(hook.status, 0, hook.stderr);
  const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  assert.ok(!context.includes(BOTH), context);
  assert.ok(!context.includes('summary unavailable'), context);
});

// A project whose main branch and task branch hold the ledger of `release` under `folder`, with the same release active.
function refFixture(folder, release = 'rel-1') {
  const p = fixtures.claimed();
  const { project: dir } = p;
  if (folder !== '.harness') fs.renameSync(path.join(dir, '.harness'), path.join(dir, folder));
  fs.writeFileSync(path.join(dir, folder, 'ledger.json'), `${JSON.stringify({ release, files: {} })}\n`);
  gitIn(dir, 'add', '-A', '-f');
  gitIn(dir, 'commit', '-qm', `release ${release}`);
  gitIn(dir, 'push', '-q', 'origin', 'main');
  gitIn(dir, 'push', '-q', 'origin', 'main:refs/heads/hb/task/DH-1');
  gitIn(dir, 'fetch', '-q', 'origin');
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), `${folder}/active.json\n`);
  fs.writeFileSync(path.join(dir, folder, 'active.json'), `${JSON.stringify({ release, history: [] })}\n`);
  return dir;
}

test('AC5: the release of a git ref is read from .harness/ledger.json when the ref has only that, and from .hornbook/ledger.json when it has that', () => {
  for (const folder of ['.harness', '.hornbook']) {
    const dir = refFixture(folder);
    // hb: the ledger of origin's main, and the one showState finds under either name.
    assert.equal(pushState(dir, 'rel-1'), 'pushed to origin/main', folder);
    const show = (spec) => { const res = spawnSync('git', ['show', spec], { cwd: dir, encoding: 'utf8', windowsHide: true }); return { status: res.status, stdout: res.stdout }; };
    assert.equal(JSON.parse(showState(show, 'origin/main', 'ledger.json').stdout).release, 'rel-1');
    // The task script: hb task refresh reads the release of the task branch, and finds it already on the active release.
    const refresh = node(dir, `${folder}/bin/task.mjs`, 'refresh', 'DH-1', '--as', 'codex:w1', '--json');
    assert.equal(refresh.status, 0, `${folder}: ${refresh.stdout}${refresh.stderr}`);
    assert.deepEqual([JSON.parse(refresh.stdout).outcome, JSON.parse(refresh.stdout).release], ['no-op', 'rel-1']);
  }
  // A ref that holds neither folder has no readable ledger, and says which folder it looked in.
  const bare = refFixture('.harness');
  gitIn(bare, 'rm', '-q', '--cached', '.harness/ledger.json');
  gitIn(bare, 'commit', '-qm', 'no ledger');
  gitIn(bare, 'push', '-q', 'origin', 'main');
  gitIn(bare, 'push', '-q', 'origin', 'main:refs/heads/hb/task/DH-1', '--force');
  gitIn(bare, 'fetch', '-q', 'origin');
  assert.equal(pushState(bare, 'rel-1'), 'not pushed: origin/main has no ledger');
  const refresh = node(bare, '.harness/bin/task.mjs', 'refresh', 'DH-1', '--as', 'codex:w1');
  assert.match(refresh.stderr, /has no readable \.harness\/ledger\.json/);
});

test('DH-899 AC4: a .hornbook project reads a ref that holds only .harness/ledger.json', () => {
  const dir = refFixture('.harness');
  // The project moved to .hornbook and committed it locally; nothing is pushed, so origin keeps only .harness.
  fs.renameSync(path.join(dir, '.harness'), path.join(dir, '.hornbook'));
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.hornbook/active.json\n');
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-qm', 'move the state folder to .hornbook');
  for (const ref of ['origin/main', 'origin/hb/task/DH-1']) {
    const held = git(dir, 'ls-tree', '-r', '--name-only', ref).split('\n');
    assert.ok(held.includes('.harness/ledger.json') && !held.some((f) => f.startsWith('.hornbook/')), `${ref}: ${held}`);
  }
  assert.equal(pushState(dir, 'rel-1'), 'pushed to origin/main');
  const refresh = node(dir, '.hornbook/bin/task.mjs', 'refresh', 'DH-1', '--as', 'codex:w1', '--json');
  assert.equal(refresh.status, 0, `${refresh.stdout}${refresh.stderr}`);
  assert.deepEqual([JSON.parse(refresh.stdout).outcome, JSON.parse(refresh.stdout).release], ['no-op', 'rel-1']);
});

test('DoD: the literal .harness is in code only in the names.mjs copies and the hook inline lookup', () => {
  const allowed = ['src/names.mjs', 'components/backlog/lib/names.mjs', 'components/workflows/.shared/names.mjs', 'components/core/hooks/session-start.mjs'];
  const files = ['src', 'bin', 'components'].flatMap((d) => walk(path.join(root, d)).map((f) => path.join(d, f).split(path.sep).join('/'))).filter((f) => /\.(mjs|cjs|js)$/.test(f));
  // A property such as `run.harness?.release` or `report.harnessGitConfig` is not the folder; whole-line comments are not code.
  const folder = /(?<![\w$)\]?])\.harness(?![\w?.$])/;
  const found = files.filter((f) => !allowed.includes(f) && fs.readFileSync(path.join(root, f), 'utf8').split('\n').some((l) => !/^\s*\/\//.test(l) && folder.test(l)));
  assert.deepEqual(found, []);
  // The hook holds a lookup of its own; the other three allowed files are the lookup everything else goes through.
  assert.deepEqual(STATE_DIRS, ['.hornbook', '.harness']);
  const [first, ...copies] = allowed.slice(0, 3).map((f) => fs.readFileSync(path.join(root, f)));
  for (const copy of copies) assert.ok(first.equals(copy));
});
