import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { storeDir } from '../src/util.mjs';
import { projectsFile } from '../src/changes.mjs';
import { markOriented, readSession } from '../src/session.mjs';
import { acquireHeavyCheck, acquireHeavyCheckSync, storeDir as heavyStore } from '../components/workflows/.shared/heavy-checks.mjs';
import { assertStoreSeparate } from '../src/names.mjs';

const linkDir = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('store selection follows the presence of the two names', () => {
  for (const [name, current, old, selected] of [
    ['neither', false, false, '.hornbook'],
    ['current', true, false, '.hornbook'],
    ['old', false, true, '.dev-harness'],
    ['both', true, true, '.hornbook'],
  ]) {
    const home = path.join(TEST_TMP, name);
    fs.mkdirSync(home);
    if (current) fs.mkdirSync(path.join(home, '.hornbook'));
    if (old) fs.mkdirSync(path.join(home, '.dev-harness'));
    const expected = path.join(home, selected);
    assert.equal(storeDir({ HB_HOME: home }), expected);
    assert.equal(heavyStore({ HB_HOME: home }), expected);
    assert.equal(projectsFile({ HB_HOME: home }), path.join(expected, 'projects.json'));
  }
});

test('OS home is used when HB_HOME is unset', () => {
  for (const name of ['neither', 'current', 'old', 'both']) {
    const home = path.join(TEST_TMP, `os-${name}`);
    fs.mkdirSync(home);
    if (name === 'current' || name === 'both') fs.mkdirSync(path.join(home, '.hornbook'));
    if (name === 'old' || name === 'both') fs.mkdirSync(path.join(home, '.dev-harness'));
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.HB_HOME;
    const util = new URL('../src/util.mjs', import.meta.url).href;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import {storeDir} from ${JSON.stringify(util)}; console.log(storeDir())`], { env, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), path.join(home, name === 'old' ? '.dev-harness' : '.hornbook'));
  }
});

test('the session hook clears the selected store and leaves the other one untouched', () => {
  const proc = path.join(TEST_TMP, 'proc', '200');
  fs.mkdirSync(proc, { recursive: true });
  fs.writeFileSync(path.join(proc, 'cmdline'), 'claude\0');
  fs.writeFileSync(path.join(proc, 'stat'), `200 (claude) ${['S', '1', ...Array(17).fill('0'), '777'].join(' ')} 0 0`);
  const hook = path.resolve(import.meta.dirname, '../components/core/hooks/session-start.mjs');
  const project = path.join(TEST_TMP, 'hook-project');
  fs.mkdirSync(project);
  for (const [label, both] of [['hook-old', false], ['hook-both', true]]) {
    const home = path.join(TEST_TMP, label);
    const old = path.join(home, '.dev-harness', 'sessions', '200-777.json');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, 'old');
    const current = path.join(home, '.hornbook', 'sessions', '200-777.json');
    if (both) { fs.mkdirSync(path.dirname(current), { recursive: true }); fs.writeFileSync(current, 'current'); }
    const env = { ...process.env, HB_HOME: home, CLAUDE_PROJECT_DIR: project, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.dirname(proc), HB_PROC_START: '200' };
    const run = spawnSync(process.execPath, [hook, '--forget'], { env, cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.equal(fs.existsSync(old), both);
    assert.equal(fs.existsSync(current), false);
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
  }
});

test('the session hook clears its mark when the session folder is the home and holds no hb project', () => {
  const proc = path.join(TEST_TMP, 'home-proc', '200');
  fs.mkdirSync(proc, { recursive: true });
  fs.writeFileSync(path.join(proc, 'cmdline'), 'claude\0');
  fs.writeFileSync(path.join(proc, 'stat'), `200 (claude) ${['S', '1', ...Array(17).fill('0'), '777'].join(' ')} 0 0`);
  const hook = path.resolve(import.meta.dirname, '../components/core/hooks/session-start.mjs');
  const forget = (home) => {
    const env = { ...process.env, HB_HOME: home, CLAUDE_PROJECT_DIR: home, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.dirname(proc), HB_PROC_START: '200' };
    return spawnSync(process.execPath, [hook, '--forget'], { env, cwd: home, encoding: 'utf8', windowsHide: true });
  };
  for (const store of ['.dev-harness', '.hornbook']) {
    const home = path.join(TEST_TMP, `home-session${store}`), mark = path.join(home, store, 'sessions', '200-777.json');
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.writeFileSync(mark, 'mark');
    const run = forget(home);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.equal(fs.existsSync(mark), false);
  }
  // The same folder holding project state, here an active release in the folder that is also the store: the mark stays and the refusal is shown.
  const home = path.join(TEST_TMP, 'home-session-project'), mark = path.join(home, '.hornbook', 'sessions', '200-777.json');
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, 'mark');
  fs.writeFileSync(path.join(home, '.hornbook', 'active.json'), '{}');
  const run = forget(home);
  assert.equal(run.status, 0);
  assert.match(run.stderr, /overlap/);
  assert.equal(fs.readFileSync(mark, 'utf8'), 'mark');
});

test('heavy-check slots use the selected store and leave the other intact', () => {
  const project = path.join(TEST_TMP, 'slot-project');
  fs.mkdirSync(project);
  for (const both of [false, true]) {
    const home = path.join(TEST_TMP, both ? 'slot-both' : 'slot-old');
    const old = path.join(home, '.dev-harness');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'keep'), 'old');
    if (both) fs.mkdirSync(path.join(home, '.hornbook'));
    // The release waits for two clean scans of the custody process list; the real /proc churns under load, so an empty folder stands in for it.
    const proc = path.join(home, 'proc');
    fs.mkdirSync(proc);
    const holder = acquireHeavyCheckSync({ project, run: 'r', env: { HB_HOME: home, HB_TEST_PROC_ROOT: proc }, log: () => {} });
    assert.equal(holder.slot, 1);
    assert.ok(holder.file.startsWith(path.join(home, both ? '.hornbook' : '.dev-harness') + path.sep));
    assert.equal(holder.releaseSync(), true);
    assert.equal(fs.readFileSync(path.join(old, 'keep'), 'utf8'), 'old');
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
    else assert.equal(fs.existsSync(path.join(old, 'locks')), false);
  }
});

test('orientation marks use only the selected store', () => {
  const project = path.join(TEST_TMP, 'mark-project');
  fs.mkdirSync(project);
  for (const both of [false, true]) {
    const home = path.join(TEST_TMP, both ? 'mark-both' : 'mark-old');
    const old = path.join(home, '.dev-harness');
    fs.mkdirSync(old, { recursive: true });
    if (both) fs.mkdirSync(path.join(home, '.hornbook'));
    const env = { HB_HOME: home };
    const session = { pseudo: true };
    const result = markOriented(session, { project, hb: 'h', release: 'r', env });
    assert.equal(result.error, null);
    assert.ok(Object.keys(readSession(session, project, env).projects).length);
    assert.equal(fs.existsSync(path.join(old, 'sessions')), !both);
    if (!both) assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
  }
});

test('legacy projects are listed without a store notice or a new store', () => {
  const home = path.join(TEST_TMP, 'legacy-cli-home');
  const project = path.join(TEST_TMP, 'legacy-cli-project');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'hornbook.json'), '{}');
  const list = { projects: [{ path: project, identity: 'legacy', release: 'old' }] };
  fs.writeFileSync(path.join(home, '.dev-harness', 'projects.json'), JSON.stringify(list));
  const env = { ...process.env, HB_HOME: home };
  delete env.HB_OLD_NAMES_NOTICED;
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const run = spawnSync(process.execPath, [cli, 'projects', '--json'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(JSON.parse(run.stdout).projects[0].path, project);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
});

test('selected paths remain selected even when they cannot be used', () => {
  const home = path.join(TEST_TMP, 'unusable');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hornbook'), 'not a directory');
  assert.equal(storeDir({ HB_HOME: home }), path.join(home, '.hornbook'));
  assert.throws(() => fs.mkdirSync(path.join(storeDir({ HB_HOME: home }), 'tools'), { recursive: true }));
});

test('shipped source has no hard-coded old store consumers', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const namesLookup = "path.join(home, '.dev-harness')";
  const allowed = new Map([
    ['src/names.mjs', [namesLookup]],
    ['components/backlog/lib/names.mjs', [namesLookup]],
    ['components/workflows/.shared/names.mjs', [namesLookup]],
    ['components/core/hooks/session-start.mjs', ["join(home, '.dev-harness')"]],
    ['src/doctor.mjs', ["path.join(userHome(), '.dev-harness', 'test-tmp')", "path.join(os.homedir(), '.dev-harness', 'test-tmp')"]],
    ['src/groom-proof-command.mjs', [String.raw`path.join(process.env.HB_HOME??os.homedir(),\".dev-harness\",\"hosts\",fingerprint)`, 'path.join(process.env.HB_HOME??os.homedir(),".dev-harness","hosts",fingerprint)', 'path.join(home,".dev-harness")']],
  ]);
  const scan = (file, text) => {
    for (const fragment of allowed.get(file) ?? []) text = text.replace(fragment, '');
    assert.ok(!text.includes('.dev-harness'), `hard-coded legacy store: ${file}`);
  };
  const visit = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (/\.(?:mjs|js|cjs|sh|ya?ml|json)$/.test(file)) scan(file, fs.readFileSync(path.join(root, file), 'utf8'));
    }
  };
  for (const dir of ['src', 'bin', 'components', 'profiles', 'model-sets']) visit(dir);
  scan('package.json', fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.throws(() => scan('profiles/default/harness.json', '{"check":"$HOME/.dev-harness/tools"}'), /hard-coded/);
  assert.throws(() => scan('src/doctor.mjs', "path.join(userHome(), '.dev-harness', 'test-tmp'); path.join(home, '.dev-harness', 'tools')"), /hard-coded/);
});

test('overlap and a prospective store switch are refused before use', () => {
  const home = path.join(TEST_TMP, 'collision');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(home, '.dev-harness'));
  assert.throws(() => assertStoreSeparate(home, home), /overlap/);

  const legacyStateHome = path.join(TEST_TMP, 'legacy-state-home');
  fs.mkdirSync(path.join(legacyStateHome, '.harness'), { recursive: true });
  assert.throws(() => assertStoreSeparate(legacyStateHome, legacyStateHome), /overlap/);
  assert.equal(fs.existsSync(path.join(legacyStateHome, '.hornbook')), false);
  fs.mkdirSync(path.join(legacyStateHome, '.dev-harness'));
  assert.doesNotThrow(() => assertStoreSeparate(legacyStateHome, legacyStateHome));

  const project = path.join(TEST_TMP, 'linked-project');
  fs.mkdirSync(project);
  linkDir(path.join(home, '.dev-harness'), path.join(project, '.hornbook'));
  assert.throws(() => assertStoreSeparate(project, home), /overlap/);
  const separate = path.join(TEST_TMP, 'separate');
  fs.mkdirSync(separate);
  assert.doesNotThrow(() => assertStoreSeparate(separate, home));

  const inverse = path.join(TEST_TMP, 'inverse-project');
  const inverseHome = path.join(TEST_TMP, 'inverse-home');
  fs.mkdirSync(path.join(inverse, '.hornbook'), { recursive: true });
  fs.mkdirSync(inverseHome);
  linkDir(path.join(inverse, '.hornbook'), path.join(inverseHome, '.hornbook'));
  assert.throws(() => assertStoreSeparate(inverse, inverseHome), /overlap/);
  assert.throws(() => acquireHeavyCheckSync({ project: inverse, env: { HB_HOME: inverseHome } }), /overlap/);
  assert.equal(fs.existsSync(path.join(inverse, '.hornbook', 'locks')), false);
});

test('dangling legacy state links are checked before a store is created', () => {
  const project = path.join(TEST_TMP, 'dangling-project'), home = path.join(TEST_TMP, 'dangling-home');
  fs.mkdirSync(project); fs.mkdirSync(home);
  linkDir(path.join(home, '.hornbook'), path.join(project, '.harness'));
  assert.throws(() => assertStoreSeparate(project, home), /overlap/);
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, '--version'], { cwd: project, env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
});

test('relative dangling legacy state links resolve from the physical checkout', () => {
  const root = path.join(TEST_TMP, 'relative-state'), physical = path.join(root, 'physical');
  const project = path.join(physical, 'project'), alias = path.join(root, 'alias'), home = path.join(physical, 'new-home');
  fs.mkdirSync(project, { recursive: true }); fs.mkdirSync(home);
  linkDir(project, alias);
  fs.symlinkSync('../new-home/.hornbook', path.join(project, '.harness'), 'dir');
  assert.throws(() => assertStoreSeparate(alias, home), /overlap/);
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, '--version', '--project', alias], { env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
});

test('relative store links resolve from the physical home', () => {
  const root = path.join(TEST_TMP, 'relative-home'), physical = path.join(root, 'physical');
  const project = path.join(physical, 'project'), home = path.join(physical, 'home'), alias = path.join(root, 'home-alias');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true }); fs.mkdirSync(home);
  fs.symlinkSync('../project/.hornbook', path.join(home, '.hornbook'), 'dir');
  linkDir(home, alias);
  assert.throws(() => assertStoreSeparate(project, alias), /overlap/);
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, '--version', '--project', project], { env: { ...process.env, HB_HOME: alias }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.deepEqual(fs.readdirSync(path.join(project, '.hornbook')), []);
});

test('the standalone session hook refuses a relative store link through an aliased home', () => {
  const root = path.join(TEST_TMP, 'hook-relative-home'), physical = path.join(root, 'physical');
  const project = path.join(physical, 'project'), home = path.join(physical, 'home'), alias = path.join(root, 'alias');
  const mark = path.join(project, '.hornbook', 'sessions', '200-777.json');
  fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, 'keep'); fs.mkdirSync(home);
  fs.symlinkSync('../project/.hornbook', path.join(home, '.hornbook'), 'dir'); linkDir(home, alias);
  const proc = path.join(root, 'proc', '200');
  fs.mkdirSync(proc, { recursive: true });
  fs.writeFileSync(path.join(proc, 'cmdline'), 'claude\0');
  fs.writeFileSync(path.join(proc, 'stat'), `200 (claude) ${['S', '1', ...Array(17).fill('0'), '777'].join(' ')} 0 0`);
  const hook = path.resolve(import.meta.dirname, '../components/core/hooks/session-start.mjs');
  const env = { ...process.env, HB_HOME: alias, CLAUDE_PROJECT_DIR: project, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.dirname(proc), HB_PROC_START: '200' };
  const result = spawnSync(process.execPath, [hook, '--forget'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(fs.readFileSync(mark, 'utf8'), 'keep');
});

test('record deletion refuses nested store links through an alias (dot-dot on POSIX)', () => {
  const root = path.join(TEST_TMP, 'nested-dotdot'), home = path.join(root, 'home'), outside = path.join(root, 'outside');
  const project = path.join(outside, 'nested-project'), state = path.join(project, '.hornbook');
  const tools = path.join(home, '.hornbook', 'tools');
  const decoy = path.join(home, 'nested-project', '.hornbook', 'tool');
  const alias = path.join(home, 'alias');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.dirname(tools), { recursive: true });
  fs.mkdirSync(path.dirname(decoy), { recursive: true });
  fs.writeFileSync(path.join(state, 'tool'), 'keep');
  fs.writeFileSync(decoy, 'decoy');
  if (process.platform === 'win32') {
    // Windows collapses alias/.. before following the junction.
    linkDir(outside, alias);
    linkDir(path.join(alias, 'nested-project', '.hornbook'), tools);
  } else {
    fs.mkdirSync(path.join(outside, 'target'));
    linkDir(path.join(outside, 'target'), alias);
    fs.symlinkSync('../alias/../nested-project/.hornbook', tools, 'dir');
  }
  assert.equal(fs.realpathSync.native(path.join(tools, 'tool')), fs.realpathSync.native(path.join(state, 'tool')));
  assert.throws(() => assertStoreSeparate(project, home, { inspectStore: true }), { code: 'HB_STORE_OVERLAP', message: /overlap/ });
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, 'uninstall', '--remove-records', '--project', project], { env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /and project state .* overlap;/);
  assert.equal(fs.readFileSync(path.join(state, 'tool'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(decoy, 'utf8'), 'decoy');
});

test('record deletion refuses store links into project state', () => {
  const project = path.join(TEST_TMP, 'linked-record-project'), home = path.join(TEST_TMP, 'linked-record-home');
  const shared = path.join(project, '.hornbook', 'data');
  fs.mkdirSync(shared, { recursive: true });
  fs.mkdirSync(path.join(home, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(shared, 'keep'), 'tools');
  linkDir(shared, path.join(home, '.hornbook', 'tools'));
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const env = { ...process.env, HB_HOME: home };
  delete env.HB_READONLY;
  const result = spawnSync(process.execPath, [cli, 'uninstall', '--remove-records'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(fs.readFileSync(path.join(shared, 'keep'), 'utf8'), 'tools');
});

test('the record-deletion store scan checks links without entering them and refuses what it cannot read', () => {
  const root = path.join(TEST_TMP, 'scan-bounds'), home = path.join(root, 'home'), store = path.join(home, '.hornbook');
  const project = path.join(root, 'project'), state = path.join(project, '.hornbook'), outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(state, 'data'), { recursive: true }); fs.mkdirSync(path.join(store, 'real', 'deep'), { recursive: true }); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(state, 'data', 'keep'), 'records');
  const scan = () => assertStoreSeparate(project, home, { inspectStore: true });
  // A link back to its own parent ends the walk at once; a link out to a folder holding a link into state is judged
  // by its own target, so the folder it names is not entered.
  linkDir(store, path.join(store, 'real', 'up'));
  linkDir(path.join(state, 'data'), path.join(outside, 'inner'));
  linkDir(outside, path.join(store, 'out'));
  scan();
  // A folder that cannot be read is a refusal that names it, not a bare system error.
  const read = fs.readdirSync, deep = path.join(store, 'real', 'deep');
  fs.readdirSync = (dir, ...rest) => { if (String(dir) === deep) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return read(dir, ...rest); };
  try { assert.throws(scan, (e) => e.code === 'HB_STORE_UNREADABLE' && e.message.includes(`cannot read user store folder ${deep} (EACCES)`)); } finally { fs.readdirSync = read; }
  if (process.platform === 'win32') return; // a file link needs a privilege there
  // A link cycle cannot be resolved: hb says so and deletes nothing.
  fs.symlinkSync('cycle-b', path.join(store, 'cycle-a')); fs.symlinkSync('cycle-a', path.join(store, 'cycle-b'));
  assert.throws(scan, (e) => e.code === 'HB_STORE_UNREADABLE' && /^cannot resolve user store link \S+cycle-[ab] \(ELOOP\)/.test(e.message));
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, 'uninstall', '--remove-records', '--project', project], { env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^hb: cannot resolve user store link \S+cycle-[ab] \(ELOOP\)/);
  assert.equal(fs.readFileSync(path.join(state, 'data', 'keep'), 'utf8'), 'records');
});

test('unusable heavy-check storage warns without switching stores', async () => {
  const project = path.join(TEST_TMP, 'broken-slot-project');
  fs.mkdirSync(project);
  const linked = path.join(TEST_TMP, 'broken-slot-home'), file = path.join(TEST_TMP, 'file-slot-home');
  fs.mkdirSync(path.join(linked, '.dev-harness'), { recursive: true });
  linkDir(path.join(TEST_TMP, 'missing-slot-target'), path.join(linked, '.hornbook'));
  fs.writeFileSync(file, 'not a directory');
  for (const home of [linked, file]) for (const acquire of [acquireHeavyCheckSync, acquireHeavyCheck]) {
    const lines = [];
    const holder = await acquire({ project, env: { HB_HOME: home }, log: (line) => lines.push(line) });
    assert.equal(holder.fallback, true);
    assert.equal(holder.file, null);
    assert.ok(lines.some((line) => /cannot use coordination storage.*running without a slot/.test(line)), lines.join('\n'));
  }
  assert.deepEqual(fs.readdirSync(path.join(linked, '.dev-harness')), []);
});

test('hb guards the parsed project and permits global commands in an ordinary home', () => {
  const home = path.join(TEST_TMP, 'cli-global-home');
  const other = path.join(TEST_TMP, 'cli-global-other');
  fs.mkdirSync(home); fs.mkdirSync(other);
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.HB_HOME;
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8', windowsHide: true });
  for (const args of [['--version'], ['projects', '--json'], ['suggestions', '--json'], ['-h']]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
  }
  fs.writeFileSync(path.join(home, 'hornbook.json'), '{}');
  const version = run('--version');
  assert.notEqual(version.status, 0);
  assert.match(version.stderr, /overlap/);
});

test('global commands run in a home that is a git repository but holds no hb project', () => {
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  for (const [label, store] of [['old', '.dev-harness'], ['current', '.hornbook']]) {
    const home = path.join(TEST_TMP, `git-home-${label}`);
    fs.mkdirSync(path.join(home, '.git'), { recursive: true });
    fs.mkdirSync(path.join(home, store));
    const env = { ...process.env, HB_HOME: home };
    delete env.HB_OLD_NAMES_NOTICED;
    for (const args of [['--version'], ['version'], ['projects', '--json'], ['suggestions', '--json']]) {
      const result = spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, `${label} ${args}: ${result.stderr}`);
      assert.doesNotMatch(result.stderr, /overlap/);
    }
    assert.deepEqual(fs.readdirSync(home).sort(), ['.git', store].sort());
    // A command that writes state is still refused: the home would become the project.
    const build = spawnSync(process.execPath, [cli, 'build'], { cwd: home, env, encoding: 'utf8', windowsHide: true });
    assert.notEqual(build.status, 0);
    assert.match(build.stderr, /overlap/);
  }
});

test('bare help stays read-only even in an overlapping project', () => {
  const home = path.join(TEST_TMP, 'help-overlap');
  fs.mkdirSync(path.join(home, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(home, 'hornbook.json'), '{}');
  fs.writeFileSync(path.join(home, '.harness', 'active.json'), '{"release":"old"}');
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  for (const flag of ['--help', '-h']) {
    const result = spawnSync(process.execPath, [cli, flag], { cwd: home, env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^hb <command>/);
    assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
    assert.deepEqual(fs.readdirSync(path.join(home, '.harness')), ['active.json']);
  }
});

test('workflow checks warn and run without a slot when home is a file', () => {
  const base = path.join(TEST_TMP, 'gate-file-home'), project = path.join(base, 'project'), out = path.join(base, 'out'), home = path.join(base, 'home');
  const shared = path.join(project, '.archon', 'workflows', 'hornbook', '.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  fs.writeFileSync(home, 'not a directory');
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ ok: `"${process.execPath}" -e 0` }));
  const gate = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
  const result = spawnSync(process.execPath, [gate, 'checks', out], { cwd: project, env: { ...process.env, HB_HOME: home, HB_HEAVY_CHECKS: '1' }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /cannot use coordination storage.*running without a slot/);
  assert.equal(fs.readFileSync(home, 'utf8'), 'not a directory');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'))[0].exitCode, 0);
});

test('hb checks the last project argument before orientation and install', () => {
  const home = path.join(TEST_TMP, 'repeated-project-home'), other = path.join(TEST_TMP, 'repeated-project-other');
  fs.mkdirSync(home); fs.mkdirSync(other);
  fs.writeFileSync(path.join(home, 'hornbook.json'), '{}');
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const result = spawnSync(process.execPath, [cli, 'install', other, '--no-activate', '--project', other, '--project', home], { cwd: other, env: { ...process.env, HB_HOME: home }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);
});

test('hb refuses prospective state and linked store before build or record deletion', () => {
  const home = path.join(TEST_TMP, 'cli-home');
  fs.mkdirSync(path.join(home, '.dev-harness'), { recursive: true });
  const policy = path.resolve(import.meta.dirname, '../components/policy');
  fs.writeFileSync(path.join(home, 'hornbook.json'), JSON.stringify({ name: 'collision', version: '1.0.0', agents: [], components: { policy: { kind: 'policy', source: { type: 'local', path: policy } } } }));
  const env = { ...process.env, HB_HOME: home, HB_OLD_NAMES_NOTICED: '1' };
  const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
  const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', windowsHide: true });
  const build = run(home, 'build');
  assert.notEqual(build.status, 0);
  assert.match(build.stderr, /overlap/);
  assert.equal(fs.existsSync(path.join(home, '.hornbook')), false);

  const project = path.join(TEST_TMP, 'cli-project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(home, '.dev-harness', 'keep'), 'shared');
  linkDir(path.join(home, '.dev-harness'), path.join(project, '.hornbook'));
  const uninstall = run(project, 'uninstall', '--remove-records');
  assert.notEqual(uninstall.status, 0);
  assert.match(uninstall.stderr, /overlap/);
  assert.equal(fs.readFileSync(path.join(home, '.dev-harness', 'keep'), 'utf8'), 'shared');

  const task = path.resolve(import.meta.dirname, '../components/backlog/task.mjs');
  const taskResult = spawnSync(process.execPath, [task, 'list'], { cwd: project, env: { ...env, HB_PROJECT: project }, encoding: 'utf8', windowsHide: true });
  assert.notEqual(taskResult.status, 0);
  assert.match(taskResult.stderr, /overlap/);
  const gate = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
  const gateResult = spawnSync(process.execPath, [gate, 'head'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  assert.notEqual(gateResult.status, 0);
  assert.match(gateResult.stderr, /overlap/);
  assert.equal(fs.readFileSync(path.join(home, '.dev-harness', 'keep'), 'utf8'), 'shared');
});
